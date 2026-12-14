package controller

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/Calcium-Ion/go-epay/epay"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

// This adapter reuses the existing merchant integrations, but never writes a
// gateway user, order or quota. The authenticated Node workspace owns the order
// and is the only authority that credits it after a verified payment event.
const yunshuPaymentBase = "/api/yunshu-video/payments"
const yunshuPaymentLimit = 128 * 1024

var yunshuPaymentUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
var yunshuPaymentHexID = regexp.MustCompile(`^[0-9a-f]{32}$`)
var yunshuPaymentClientID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
var yunshuPaymentMerchantID = regexp.MustCompile(`^[0-9]{1,32}$`)
var yunshuPaymentQRGroup = regexp.MustCompile(`^[0-9]{1,10}$`)
var yunshuPaymentToken = regexp.MustCompile(`^[A-Za-z0-9_-]{32,256}$`)
var yunshuPaymentMoney = regexp.MustCompile(`^(0|[1-9][0-9]{0,6})(?:\.([0-9]{1,2}))?$`)

type yunshuPaymentClient struct {
	ID            string `json:"id"`
	Token         string `json:"token"`
	WebhookURL    string `json:"webhookURL"`
	WebhookSecret string `json:"webhookSecret"`
	ReturnURL     string `json:"returnURL"`
}

type yunshuPaymentConfig struct {
	Version         int                   `json:"version"`
	Enabled         bool                  `json:"enabled"`
	PublicBaseURL   string                `json:"publicBaseURL"`
	Clients         []yunshuPaymentClient `json:"clients"`
	presentationDir string
}

type yunshuPaymentAdapter struct {
	config yunshuPaymentConfig
	client *http.Client
	now    func() time.Time
}

type yunshuPaymentOrder struct {
	RequestID     string `json:"requestId"`
	OrderID       string `json:"orderId"`
	Amount        int64  `json:"amount"`
	Currency      string `json:"currency"`
	Description   string `json:"description"`
	PaymentMethod string `json:"paymentMethod"`
	ExpiresAt     string `json:"expiresAt"`
}

type yunshuPaymentFact struct {
	OrderID           string `json:"orderId"`
	ProviderOrderID   string `json:"providerOrderId"`
	PaymentMethod     string `json:"paymentMethod"`
	Status            string `json:"status"`
	Amount            int64  `json:"amount"`
	Currency          string `json:"currency"`
	Verified          bool   `json:"verified"`
	ProviderPaymentID string `json:"providerPaymentId,omitempty"`
}

type yunshuNativeTransaction struct {
	AppID         string `json:"appid"`
	MerchantID    string `json:"mchid"`
	OutTradeNo    string `json:"out_trade_no"`
	TransactionID string `json:"transaction_id"`
	TradeState    string `json:"trade_state"`
	Attach        string `json:"attach"`
	Amount        struct {
		Total    int64  `json:"total"`
		Currency string `json:"currency"`
	} `json:"amount"`
}

func yunshuPaymentURL(raw string, loopback bool) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || strings.ContainsAny(raw, "\r\n\t?#") {
		return nil, errors.New("invalid payment endpoint")
	}
	local := net.ParseIP(u.Hostname())
	if u.Scheme != "https" && !(loopback && u.Scheme == "http" && local != nil && local.IsLoopback()) {
		return nil, errors.New("payment endpoint requires HTTPS")
	}
	return u, nil
}

func loadYunshuPaymentConfig() (yunshuPaymentConfig, error) {
	var config yunshuPaymentConfig
	path := os.Getenv("YUNSHU_PAYMENT_CONFIG")
	if path == "" {
		return config, errors.New("payment adapter disabled")
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 64*1024 {
		return config, errors.New("invalid payment configuration file")
	}
	file, err := os.Open(path)
	if err != nil {
		return config, errors.New("payment configuration unavailable")
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return config, errors.New("payment configuration changed")
	}
	raw, err := io.ReadAll(io.LimitReader(file, 64*1024+1))
	if err != nil || len(raw) > 64*1024 || common.Unmarshal(raw, &config) != nil {
		return config, errors.New("invalid payment configuration")
	}
	if config.Version != 1 || !config.Enabled || len(config.Clients) < 1 || len(config.Clients) > 16 {
		return config, errors.New("payment adapter disabled")
	}
	if _, err = yunshuPaymentURL(config.PublicBaseURL, false); err != nil {
		return config, err
	}
	config.PublicBaseURL = strings.TrimRight(config.PublicBaseURL, "/")
	absolute, err := filepath.Abs(path)
	if err != nil {
		return config, err
	}
	config.presentationDir = filepath.Join(filepath.Dir(absolute), "payment-presentations")
	ids, tokens, secrets := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, client := range config.Clients {
		if !yunshuPaymentClientID.MatchString(client.ID) || !yunshuPaymentToken.MatchString(client.Token) || !yunshuPaymentToken.MatchString(client.WebhookSecret) || client.Token == client.WebhookSecret || ids[client.ID] || tokens[client.Token] || secrets[client.WebhookSecret] || tokens[client.WebhookSecret] || secrets[client.Token] {
			return config, errors.New("invalid payment client configuration")
		}
		if _, err = yunshuPaymentURL(client.WebhookURL, true); err != nil {
			return config, err
		}
		if _, err = yunshuPaymentURL(client.ReturnURL, false); err != nil {
			return config, err
		}
		if len(config.PublicBaseURL+yunshuPaymentBase+"/notify/"+client.ID+"/native/")+93 > 256 {
			return config, errors.New("payment callback URL is too long")
		}
		ids[client.ID], tokens[client.Token], secrets[client.WebhookSecret] = true, true, true
	}
	return config, nil
}

func yunshuPaymentMethods() []string {
	methods := []string{}
	if !operation_setting.IsPaymentComplianceConfirmed() {
		return methods
	}
	if common.WechatPayEnabled && common.WechatPayConfigured() {
		if _, err := yunshuPaymentURL(common.WechatApiBase, false); err == nil {
			methods = append(methods, "wechat_native")
		}
	}
	if isEpayWebhookConfigured() && yunshuPaymentMerchantID.MatchString(operation_setting.EpayId) {
		if _, err := yunshuPaymentURL(operation_setting.PayAddress, false); err == nil {
			for _, method := range []string{"wxpay", "alipay"} {
				if operation_setting.ContainsPayMethod(method) {
					methods = append(methods, method)
				}
			}
		}
	}
	return methods
}

// YunshuPaymentsConfigured exposes only readiness, never a merchant credential.
func YunshuPaymentsConfigured() bool {
	return YunshuPaymentAdapterEnabled() && len(yunshuPaymentMethods()) > 0
}

// The existing RootAuth compliance confirmation remains available only after
// the operator explicitly configures this adapter; this never confirms it.
func YunshuPaymentAdapterEnabled() bool {
	_, err := loadYunshuPaymentConfig()
	return err == nil
}

func SetYunshuPaymentRoutes(router gin.IRouter) {
	router.Any(yunshuPaymentBase+"/capabilities", handleYunshuPayment)
	router.Any(yunshuPaymentBase+"/orders", handleYunshuPayment)
	router.Any(yunshuPaymentBase+"/orders/:id", handleYunshuPayment)
	router.Any(yunshuPaymentBase+"/notify/:client/:provider/:binding", handleYunshuPayment)
}

func handleYunshuPayment(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	config, err := loadYunshuPaymentConfig()
	if err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"code": "PAYMENT_NOT_CONFIGURED", "message": "Payment adapter is not configured"}})
		return
	}
	a := yunshuPaymentAdapter{config: config, now: time.Now, client: &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}
	a.serve(c)
}

func (a *yunshuPaymentAdapter) serve(c *gin.Context) {
	if strings.Contains(c.FullPath(), "/notify/") {
		if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodPost {
			c.Status(http.StatusMethodNotAllowed)
			return
		}
		a.notify(c)
		return
	}
	remote, _, _ := net.SplitHostPort(c.Request.RemoteAddr)
	if c.Request.TLS == nil && (net.ParseIP(remote) == nil || !net.ParseIP(remote).IsLoopback()) {
		c.JSON(http.StatusForbidden, gin.H{"error": gin.H{"code": "HTTPS_REQUIRED"}})
		return
	}
	auth := c.GetHeader("Authorization")
	var identity *yunshuPaymentClient
	for i := range a.config.Clients {
		client := &a.config.Clients[i]
		if subtle.ConstantTimeCompare([]byte(auth), []byte("Bearer "+client.Token)) == 1 {
			identity = client
		}
	}
	if identity == nil {
		c.Header("WWW-Authenticate", "Bearer")
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "UNAUTHORIZED"}})
		return
	}
	switch {
	case c.FullPath() == yunshuPaymentBase+"/capabilities" && c.Request.Method == http.MethodGet:
		methods := yunshuPaymentMethods()
		c.JSON(http.StatusOK, gin.H{"schema": 1, "configured": len(methods) > 0, "paymentMethods": methods})
	case c.FullPath() == yunshuPaymentBase+"/orders" && c.Request.Method == http.MethodPost:
		a.create(c, identity)
	case c.FullPath() == yunshuPaymentBase+"/orders/:id" && c.Request.Method == http.MethodGet:
		a.query(c, identity)
	default:
		c.Status(http.StatusMethodNotAllowed)
	}
}

func yunshuPaymentProvider(method string) string {
	switch method {
	case "wechat", "wechat_native":
		return "native"
	case "wxpay", "alipay":
		return "epay"
	default:
		return ""
	}
}

func (a *yunshuPaymentAdapter) binding(client *yunshuPaymentClient, provider string, order yunshuPaymentOrder, expiry int64) string {
	value := strings.Join([]string{"v1", strings.ReplaceAll(order.OrderID, "-", ""), strconv.FormatInt(order.Amount, 10), order.PaymentMethod, strconv.FormatInt(expiry, 10)}, ".")
	mac := hmac.New(sha256.New, []byte(client.WebhookSecret))
	mac.Write([]byte("yunshu-payment-binding\n" + client.ID + "\n" + provider + "\n" + value))
	return value + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)[:16])
}

func (a *yunshuPaymentAdapter) verifyBinding(client *yunshuPaymentClient, provider, token string) (yunshuPaymentOrder, error) {
	var order yunshuPaymentOrder
	parts := strings.Split(token, ".")
	if len(parts) != 6 || parts[0] != "v1" || !yunshuPaymentHexID.MatchString(parts[1]) {
		return order, errors.New("invalid payment binding")
	}
	order.OrderID = parts[1][:8] + "-" + parts[1][8:12] + "-" + parts[1][12:16] + "-" + parts[1][16:20] + "-" + parts[1][20:]
	order.Amount, _ = strconv.ParseInt(parts[2], 10, 64)
	order.PaymentMethod = parts[3]
	expiry, err := strconv.ParseInt(parts[4], 10, 64)
	if err != nil || expiry < 0 || order.Amount < 1 || order.Amount > 10_000_000 || yunshuPaymentProvider(order.PaymentMethod) != provider || !hmac.Equal([]byte(token), []byte(a.binding(client, provider, order, expiry))) {
		return order, errors.New("invalid payment binding")
	}
	order.Currency = "CNY"
	return order, nil
}

func (a *yunshuPaymentAdapter) create(c *gin.Context, identity *yunshuPaymentClient) {
	mediaType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || mediaType != "application/json" {
		c.Status(http.StatusUnsupportedMediaType)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, 4097))
	var order yunshuPaymentOrder
	var fields map[string]common.RawMessage
	if err != nil || len(raw) > 4096 || common.Unmarshal(raw, &order) != nil || common.Unmarshal(raw, &fields) != nil {
		c.Status(http.StatusBadRequest)
		return
	}
	for field := range fields {
		switch field {
		case "requestId", "orderId", "amount", "currency", "description", "paymentMethod", "expiresAt":
		default:
			c.Status(http.StatusBadRequest)
			return
		}
	}
	provider := yunshuPaymentProvider(order.PaymentMethod)
	if !yunshuPaymentUUID.MatchString(order.OrderID) || !yunshuPaymentUUID.MatchString(order.RequestID) || order.Currency != "CNY" || order.Amount < 1 || order.Amount > 10_000_000 || provider == "" || strings.TrimSpace(order.Description) == "" || len(order.Description) > 120 || strings.ContainsAny(order.Description, "\r\n\x00") {
		c.Status(http.StatusBadRequest)
		return
	}
	// The journal owns the original request identity. Reusing it never creates
	// a second merchant order, including after an ambiguous response/restart.
	if cached, err := a.getPresentation(identity, order.OrderID, order.PaymentMethod); err != nil && !errors.Is(err, errYunshuPresentationUnknown) {
		status := http.StatusServiceUnavailable
		if errors.Is(err, errYunshuPresentationConflict) {
			status = http.StatusConflict
		}
		c.JSON(status, gin.H{"error": gin.H{"code": "PAYMENT_PRESENTATION_UNAVAILABLE"}})
		return
	} else if cached != nil {
		original, err := a.beginPresentation(identity, order)
		if err != nil {
			c.JSON(http.StatusConflict, gin.H{"error": gin.H{"code": "PAYMENT_INTENT_CONFLICT"}})
			return
		}
		c.JSON(http.StatusOK, original)
		return
	}
	availableMethod := order.PaymentMethod
	if availableMethod == "wechat" {
		availableMethod = "wechat_native"
	}
	if !slices.Contains(yunshuPaymentMethods(), availableMethod) {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"code": "PAYMENT_NOT_CONFIGURED"}})
		return
	}
	var expires time.Time
	if order.ExpiresAt != "" {
		expires, err = time.Parse(time.RFC3339, order.ExpiresAt)
		if err != nil || !expires.After(a.now()) || expires.After(a.now().Add(24*time.Hour)) {
			c.Status(http.StatusBadRequest)
			return
		}
	}
	if provider == "native" && expires.IsZero() {
		c.Status(http.StatusBadRequest)
		return
	}
	expiry := int64(0)
	if provider == "native" {
		expiry = expires.Unix()
	}
	binding := a.binding(identity, provider, order, expiry)
	callback := a.config.PublicBaseURL + yunshuPaymentBase + "/notify/" + identity.ID + "/" + provider + "/" + binding
	if provider == "native" && (len(callback) > 256 || len(binding) > 128) {
		c.Status(http.StatusServiceUnavailable)
		return
	}
	if cached, err := a.beginPresentation(identity, order); err != nil {
		code, status := "PAYMENT_PRESENTATION_UNAVAILABLE", http.StatusServiceUnavailable
		if errors.Is(err, errYunshuPresentationConflict) {
			code, status = "PAYMENT_INTENT_CONFLICT", http.StatusConflict
		}
		if errors.Is(err, errYunshuPresentationUnknown) {
			code = "PAYMENT_CREATION_UNKNOWN"
		}
		c.JSON(status, gin.H{"error": gin.H{"code": code}})
		return
	} else if cached != nil {
		c.JSON(http.StatusOK, cached)
		return
	}
	providerID := strings.ReplaceAll(order.OrderID, "-", "")
	result := gin.H{"orderId": order.OrderID, "providerOrderId": providerID, "status": "pending", "amount": order.Amount, "currency": "CNY", "paymentMethod": order.PaymentMethod}
	if provider == "native" {
		payload := gin.H{"appid": common.WechatAppId, "mchid": common.WechatMchId, "description": order.Description, "out_trade_no": providerID, "notify_url": callback, "attach": binding, "time_expire": expires.UTC().Format(time.RFC3339), "amount": gin.H{"total": order.Amount, "currency": "CNY"}}
		body, _ := common.Marshal(payload)
		raw, err := a.wechatRequest(c.Request.Context(), http.MethodPost, "/v3/pay/transactions/native", body)
		var reply struct {
			CodeURL string `json:"code_url"`
		}
		if err != nil || common.Unmarshal(raw, &reply) != nil || !yunshuPaymentQRCode(reply.CodeURL) {
			c.JSON(http.StatusBadGateway, gin.H{"error": gin.H{"code": "PAYMENT_PROVIDER_FAILED"}})
			return
		}
		result["qrCodeText"], result["expiresAt"] = reply.CodeURL, expires.UTC().Format(time.RFC3339)
	} else {
		if _, err := yunshuPaymentURL(operation_setting.PayAddress, false); err != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		client := GetEpayClient()
		if client == nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		notifyURL, _ := url.Parse(callback)
		returnURL, _ := url.Parse(identity.ReturnURL)
		action, params, err := client.Purchase(&epay.PurchaseArgs{Type: order.PaymentMethod, ServiceTradeNo: providerID, Name: order.Description, Money: fmt.Sprintf("%d.%02d", order.Amount/100, order.Amount%100), Device: epay.PC, NotifyUrl: notifyURL, ReturnUrl: returnURL})
		if err != nil {
			c.Status(http.StatusBadGateway)
			return
		}
		result["checkoutForm"] = gin.H{"action": action, "method": http.MethodPost, "fields": params}
	}
	if err := a.finishPresentation(identity, order, result); err != nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"code": "PAYMENT_CREATION_UNKNOWN"}})
		return
	}
	c.JSON(http.StatusOK, result)
}

func yunshuPaymentQRCode(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || u.Scheme != "weixin" || u.Host != "wxpay" || u.Path != "/bizpayurl" && u.Path != "/bizpayurl/up" || u.User != nil || u.Fragment != "" || strings.ContainsFunc(raw, unicode.IsControl) {
		return false
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil || len(query) < 1 || len(query) > 2 || len(query["pr"]) != 1 || strings.TrimSpace(query.Get("pr")) == "" || strings.ContainsFunc(query.Get("pr"), unicode.IsControl) {
		return false
	}
	for key, values := range query {
		if key != "pr" && (key != "groupid" || len(values) != 1 || !yunshuPaymentQRGroup.MatchString(values[0])) {
			return false
		}
	}
	return true
}

func (a *yunshuPaymentAdapter) wechatRequest(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	base, err := yunshuPaymentURL(common.WechatApiBase, false)
	if err != nil {
		return nil, err
	}
	authorization, err := common.WechatPayAuthorization(method, path, string(body))
	if err != nil {
		return nil, errors.New("merchant authorization unavailable")
	}
	request, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(base.String(), "/")+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Authorization", authorization)
	response, err := a.client.Do(request)
	if err != nil {
		return nil, errors.New("payment provider unavailable")
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, yunshuPaymentLimit+1))
	if err != nil || len(raw) > yunshuPaymentLimit || response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, errors.New("payment provider failed")
	}
	if !common.WechatNotificationSerialMatches(response.Header.Get("Wechatpay-Serial")) || !common.WechatNotificationTimestampFresh(response.Header.Get("Wechatpay-Timestamp")) || common.VerifyWechatNotification(response.Header.Get("Wechatpay-Timestamp"), response.Header.Get("Wechatpay-Nonce"), string(raw), response.Header.Get("Wechatpay-Signature")) != nil {
		return nil, errors.New("unverified payment provider response")
	}
	return raw, nil
}

func (a *yunshuPaymentAdapter) nativeFact(identity *yunshuPaymentClient, token string, transaction yunshuNativeTransaction) (yunshuPaymentFact, error) {
	var fact yunshuPaymentFact
	order, err := a.verifyBinding(identity, "native", token)
	if err != nil || token != transaction.Attach || transaction.AppID != common.WechatAppId || transaction.MerchantID != common.WechatMchId || transaction.OutTradeNo != strings.ReplaceAll(order.OrderID, "-", "") || transaction.Amount.Total != order.Amount || transaction.Amount.Currency != "CNY" {
		return fact, errors.New("payment fact does not match signed intent")
	}
	fact = yunshuPaymentFact{OrderID: order.OrderID, ProviderOrderID: transaction.OutTradeNo, PaymentMethod: order.PaymentMethod, Amount: order.Amount, Currency: "CNY", Verified: true, Status: "pending"}
	switch transaction.TradeState {
	case "SUCCESS":
		if strings.TrimSpace(transaction.TransactionID) == "" || len(transaction.TransactionID) > 200 {
			return fact, errors.New("payment transaction identity missing")
		}
		fact.Status, fact.ProviderPaymentID = "paid", transaction.TransactionID
	case "CLOSED", "REVOKED":
		fact.Status = "cancelled"
	case "PAYERROR":
		fact.Status = "failed"
	case "NOTPAY", "USERPAYING", "ACCEPT":
	default:
		return fact, errors.New("unsupported payment state")
	}
	return fact, nil
}

func (a *yunshuPaymentAdapter) query(c *gin.Context, identity *yunshuPaymentClient) {
	orderID, method := c.Param("id"), c.Query("paymentMethod")
	if !yunshuPaymentUUID.MatchString(orderID) || yunshuPaymentProvider(method) == "" || len(c.Request.URL.Query()) != 1 || len(c.Request.URL.Query()["paymentMethod"]) != 1 {
		c.Status(http.StatusBadRequest)
		return
	}
	cached, cacheErr := a.getPresentation(identity, orderID, method)
	if yunshuPaymentProvider(method) != "native" {
		if cacheErr == nil && cached != nil {
			c.JSON(http.StatusOK, cached)
			return
		}
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": gin.H{"code": "PAYMENT_QUERY_UNSUPPORTED", "message": "This merchant integration confirms payment by signed callback"}})
		return
	}
	if !common.WechatPayConfigured() {
		if cacheErr == nil && cached != nil {
			c.JSON(http.StatusOK, cached)
			return
		}
		c.Status(http.StatusServiceUnavailable)
		return
	}
	providerID := strings.ReplaceAll(orderID, "-", "")
	raw, err := a.wechatRequest(c.Request.Context(), http.MethodGet, "/v3/pay/transactions/out-trade-no/"+providerID+"?mchid="+url.QueryEscape(common.WechatMchId), nil)
	var transaction yunshuNativeTransaction
	if err != nil || common.Unmarshal(raw, &transaction) != nil {
		if cacheErr == nil && cached != nil {
			c.JSON(http.StatusOK, cached)
			return
		}
		c.Status(http.StatusBadGateway)
		return
	}
	fact, err := a.nativeFact(identity, transaction.Attach, transaction)
	if err != nil || fact.OrderID != orderID || fact.PaymentMethod != method {
		c.Status(http.StatusForbidden)
		return
	}
	if fact.Status == "pending" && cacheErr == nil && cached != nil {
		if cached["providerOrderId"] != fact.ProviderOrderID || cached["amount"] != float64(fact.Amount) || cached["currency"] != fact.Currency {
			c.Status(http.StatusForbidden)
			return
		}
		cached["verified"] = true
		c.JSON(http.StatusOK, cached)
		return
	}
	c.JSON(http.StatusOK, fact)
}

func (a *yunshuPaymentAdapter) notify(c *gin.Context) {
	var identity *yunshuPaymentClient
	for i := range a.config.Clients {
		if a.config.Clients[i].ID == c.Param("client") {
			identity = &a.config.Clients[i]
		}
	}
	provider, token := c.Param("provider"), c.Param("binding")
	if identity == nil || provider != "native" && provider != "epay" {
		c.Status(http.StatusNotFound)
		return
	}
	order, err := a.verifyBinding(identity, provider, token)
	if err != nil {
		c.Status(http.StatusForbidden)
		return
	}
	var fact yunshuPaymentFact
	if provider == "native" {
		if c.Request.Method != http.MethodPost || !common.WechatPayConfigured() {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		raw, err := io.ReadAll(io.LimitReader(c.Request.Body, yunshuPaymentLimit+1))
		if err != nil || len(raw) > yunshuPaymentLimit || !common.WechatNotificationTimestampFresh(c.GetHeader("Wechatpay-Timestamp")) || !common.WechatNotificationSerialMatches(c.GetHeader("Wechatpay-Serial")) || common.VerifyWechatNotification(c.GetHeader("Wechatpay-Timestamp"), c.GetHeader("Wechatpay-Nonce"), string(raw), c.GetHeader("Wechatpay-Signature")) != nil {
			c.Status(http.StatusUnauthorized)
			return
		}
		var notification wechatNotification
		if common.Unmarshal(raw, &notification) != nil || notification.EventType != "TRANSACTION.SUCCESS" || notification.Resource.Algorithm != "AEAD_AES_256_GCM" || len(notification.Resource.Nonce) != 12 {
			c.Status(http.StatusBadRequest)
			return
		}
		plaintext, err := common.DecryptWechatResource(notification.Resource.Ciphertext, notification.Resource.Nonce, notification.Resource.AssociatedData)
		var transaction yunshuNativeTransaction
		if err != nil || common.Unmarshal(plaintext, &transaction) != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		fact, err = a.nativeFact(identity, token, transaction)
		if err != nil || fact.Status != "paid" {
			c.Status(http.StatusForbidden)
			return
		}
	} else {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, yunshuPaymentLimit)
		if err := c.Request.ParseForm(); err != nil {
			c.String(http.StatusBadRequest, "fail")
			return
		}
		values := c.Request.URL.Query()
		if c.Request.Method == http.MethodPost {
			values = c.Request.PostForm
		}
		params := map[string]string{}
		for key, values := range values {
			if len(values) != 1 {
				c.String(http.StatusBadRequest, "fail")
				return
			}
			params[key] = values[0]
		}
		client := GetEpayClient()
		if client == nil {
			c.String(http.StatusServiceUnavailable, "fail")
			return
		}
		verified, err := client.Verify(params)
		amount, moneyErr := yunshuPaymentFen(params["money"])
		if err != nil || !verified.VerifyStatus || verified.TradeStatus != epay.StatusTradeSuccess || params["pid"] != operation_setting.EpayId || params["sign_type"] != "MD5" || verified.ServiceTradeNo != strings.ReplaceAll(order.OrderID, "-", "") || verified.Type != order.PaymentMethod || moneyErr != nil || amount != order.Amount || strings.TrimSpace(verified.TradeNo) == "" || len(verified.TradeNo) > 200 {
			c.String(http.StatusForbidden, "fail")
			return
		}
		paymentID := "epay:" + operation_setting.EpayId + ":" + verified.TradeNo
		if len(paymentID) > 200 {
			// Preserve a collision-resistant, merchant-scoped identity without
			// exceeding the receiving ledger's 200-byte receipt bound.
			digest := sha256.Sum256([]byte(verified.TradeNo))
			paymentID = "epay:" + operation_setting.EpayId + ":sha256:" + hex.EncodeToString(digest[:])
		}
		fact = yunshuPaymentFact{OrderID: order.OrderID, ProviderOrderID: verified.ServiceTradeNo, PaymentMethod: order.PaymentMethod, Amount: order.Amount, Currency: "CNY", Status: "paid", Verified: true, ProviderPaymentID: paymentID}
	}
	if err := a.deliver(c.Request.Context(), identity, fact); err != nil {
		if provider == "epay" {
			c.String(http.StatusBadGateway, "fail")
		} else {
			c.JSON(http.StatusBadGateway, gin.H{"code": "FAIL", "message": "Payment receipt delivery failed"})
		}
		return
	}
	if provider == "epay" {
		c.String(http.StatusOK, "success")
	} else {
		c.JSON(http.StatusOK, gin.H{"code": "SUCCESS", "message": ""})
	}
}

func yunshuPaymentFen(raw string) (int64, error) {
	parts := yunshuPaymentMoney.FindStringSubmatch(raw)
	if parts == nil {
		return 0, errors.New("invalid payment money")
	}
	whole, _ := strconv.ParseInt(parts[1], 10, 64)
	fraction := parts[2] + "00"
	cents, _ := strconv.ParseInt(fraction[:2], 10, 64)
	amount := whole*100 + cents
	if amount < 1 || amount > 10_000_000 {
		return 0, errors.New("invalid payment money")
	}
	return amount, nil
}

func (a *yunshuPaymentAdapter) deliver(ctx context.Context, client *yunshuPaymentClient, fact yunshuPaymentFact) error {
	identifier := sha256.Sum256([]byte(fact.ProviderOrderID + "\n" + fact.ProviderPaymentID + "\n" + fact.Status))
	event := gin.H{"kind": "payment", "eventId": "harnes-" + hex.EncodeToString(identifier[:]), "orderId": fact.OrderID, "providerOrderId": fact.ProviderOrderID, "providerPaymentId": fact.ProviderPaymentID, "status": fact.Status, "amount": fact.Amount, "currency": fact.Currency}
	body, err := common.Marshal(event)
	if err != nil {
		return err
	}
	timestamp := strconv.FormatInt(a.now().Unix(), 10)
	mac := hmac.New(sha256.New, []byte(client.WebhookSecret))
	mac.Write([]byte(timestamp + "."))
	mac.Write(body)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, client.WebhookURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Commerce-Timestamp", timestamp)
	request.Header.Set("X-Commerce-Signature", hex.EncodeToString(mac.Sum(nil)))
	response, err := a.client.Do(request)
	if err != nil {
		return errors.New("payment receipt delivery failed")
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 4097))
	var ack struct {
		Received bool `json:"received"`
	}
	if err != nil || len(raw) > 4096 || response.StatusCode < 200 || response.StatusCode >= 300 || common.Unmarshal(raw, &ack) != nil || !ack.Received {
		return errors.New("payment receipt delivery not acknowledged")
	}
	return nil
}
