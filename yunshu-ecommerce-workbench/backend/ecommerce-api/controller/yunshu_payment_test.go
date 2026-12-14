package controller

import (
	"bytes"
	"crypto"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Calcium-Ion/go-epay/epay"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type yunshuPaymentTransport func(*http.Request) (*http.Response, error)

func (f yunshuPaymentTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func yunshuPaymentTestClient() yunshuPaymentClient {
	return yunshuPaymentClient{ID: "web", Token: strings.Repeat("service_", 8), WebhookURL: "https://node.invalid/api/commerce/webhook", WebhookSecret: strings.Repeat("receipt_", 8), ReturnURL: "https://node.invalid/account"}
}

func yunshuPaymentTestOrder() yunshuPaymentOrder {
	return yunshuPaymentOrder{RequestID: "4be61d2c-0fe5-45b7-af67-aebda36d749a", OrderID: "38b05938-064e-4b15-ad4e-3dcb47228ddc", Amount: 9900, Currency: "CNY", Description: "Monthly product", PaymentMethod: "wechat_native", ExpiresAt: time.Now().UTC().Add(30 * time.Minute).Truncate(time.Second).Format(time.RFC3339)}
}

func yunshuPaymentTestJournalDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	require.NoError(t, os.Chmod(dir, 0700))
	return dir
}

func yunshuPaymentTestRouter(adapter *yunshuPaymentAdapter) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	for _, path := range []string{"/capabilities", "/orders", "/orders/:id", "/notify/:client/:provider/:binding"} {
		r.Any(yunshuPaymentBase+path, adapter.serve)
	}
	return r
}

func yunshuPaymentTestRequest(t *testing.T, router http.Handler, method, path string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()
	var raw []byte
	switch value := body.(type) {
	case nil:
	case string:
		raw = []byte(value)
	default:
		var err error
		raw, err = common.Marshal(body)
		require.NoError(t, err)
	}
	request := httptest.NewRequest(method, path, bytes.NewReader(raw))
	request.RemoteAddr = "127.0.0.1:9000"
	request.Header.Set("Content-Type", "application/json")
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func yunshuPaymentTestMerchant(t *testing.T) *rsa.PrivateKey {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	dir := t.TempDir()
	privatePath, platformPath := filepath.Join(dir, "merchant.pem"), filepath.Join(dir, "platform.pem")
	private, err := x509.MarshalPKCS8PrivateKey(key)
	require.NoError(t, err)
	public, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(privatePath, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: private}), 0600))
	require.NoError(t, os.WriteFile(platformPath, pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: public}), 0600))
	oldEnabled, oldApp, oldMch, oldAPI, oldSerial, oldPrivate, oldPlatformID, oldPlatform, oldNotify, oldBase := common.WechatPayEnabled, common.WechatAppId, common.WechatMchId, common.WechatApiV3Key, common.WechatMerchantSerial, common.WechatMerchantKeyPath, common.WechatPlatformKeyId, common.WechatPlatformKeyPath, common.WechatNotifyUrl, common.WechatApiBase
	oldCompliance := *operation_setting.GetPaymentSetting()
	oldPayAddress, oldID, oldKey, oldMethods := operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey, operation_setting.PayMethods
	t.Cleanup(func() {
		common.WechatPayEnabled, common.WechatAppId, common.WechatMchId, common.WechatApiV3Key, common.WechatMerchantSerial, common.WechatMerchantKeyPath, common.WechatPlatformKeyId, common.WechatPlatformKeyPath, common.WechatNotifyUrl, common.WechatApiBase = oldEnabled, oldApp, oldMch, oldAPI, oldSerial, oldPrivate, oldPlatformID, oldPlatform, oldNotify, oldBase
		*operation_setting.GetPaymentSetting() = oldCompliance
		operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey, operation_setting.PayMethods = oldPayAddress, oldID, oldKey, oldMethods
	})
	common.WechatPayEnabled, common.WechatAppId, common.WechatMchId, common.WechatApiV3Key = true, "test-app", "test-merchant", strings.Repeat("a", 32)
	common.WechatMerchantSerial, common.WechatMerchantKeyPath, common.WechatPlatformKeyId, common.WechatPlatformKeyPath = "merchant-serial", privatePath, "platform-serial", platformPath
	common.WechatNotifyUrl, common.WechatApiBase = "https://gateway.invalid/legacy-notify", "https://api.mch.weixin.qq.com"
	operation_setting.GetPaymentSetting().ComplianceConfirmed = true
	operation_setting.GetPaymentSetting().ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
	operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey = "https://epay.invalid", "1234", "synthetic-merchant-key"
	operation_setting.PayMethods = []map[string]string{{"type": "wxpay"}, {"type": "alipay"}}
	return key
}

func yunshuPaymentSignHeaders(t *testing.T, key *rsa.PrivateKey, raw []byte) http.Header {
	t.Helper()
	timestamp, nonce := fmt.Sprint(time.Now().Unix()), "synthetic-nonce"
	sum := sha256.Sum256([]byte(timestamp + "\n" + nonce + "\n" + string(raw) + "\n"))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
	require.NoError(t, err)
	return http.Header{"Wechatpay-Timestamp": {timestamp}, "Wechatpay-Nonce": {nonce}, "Wechatpay-Serial": {common.WechatPlatformKeyId}, "Wechatpay-Signature": {base64.StdEncoding.EncodeToString(signature)}}
}

func yunshuPaymentNativeBody(t *testing.T, transaction yunshuNativeTransaction) []byte {
	t.Helper()
	plaintext, err := common.Marshal(transaction)
	require.NoError(t, err)
	block, err := aes.NewCipher([]byte(common.WechatApiV3Key))
	require.NoError(t, err)
	gcm, err := cipher.NewGCM(block)
	require.NoError(t, err)
	nonce, associated := "123456789012", "transaction"
	ciphertext := gcm.Seal(nil, []byte(nonce), plaintext, []byte(associated))
	raw, err := common.Marshal(gin.H{"event_type": "TRANSACTION.SUCCESS", "resource": gin.H{"algorithm": "AEAD_AES_256_GCM", "nonce": nonce, "associated_data": associated, "ciphertext": base64.StdEncoding.EncodeToString(ciphertext)}})
	require.NoError(t, err)
	return raw
}

func TestYunshuPaymentConfigAndAuthentication(t *testing.T) {
	t.Setenv("YUNSHU_PAYMENT_CONFIG", "")
	_, err := loadYunshuPaymentConfig()
	require.Error(t, err)
	assert.False(t, YunshuPaymentsConfigured())
	for _, endpoint := range []string{"https://gateway.invalid/?", "https://gateway.invalid/#", "https://user:secret@gateway.invalid"} {
		_, err = yunshuPaymentURL(endpoint, false)
		assert.Error(t, err, "query/fragment delimiters and credentials must not enter signed callback URLs")
	}
	for _, qr := range []string{"weixin://wxpay/bizpayurl?pr=synthetic", "weixin://wxpay/bizpayurl/up?pr=NwY5Mz9&groupid=00", "weixin://wxpay/bizpayurl/up?pr=x&groupid=1", "weixin://wxpay/bizpayurl/up?pr=x&groupid=1234567890"} {
		assert.True(t, yunshuPaymentQRCode(qr), "official current and legacy Native QR forms are supported")
	}
	for _, qr := range []string{"https://evil.invalid", "weixin://evil/bizpayurl/up?pr=x", "weixin://wxpay/bizpayurl/up?pr=x&groupid=00&redirect=https%3A%2F%2Fevil.invalid", "weixin://wxpay/bizpayurl/up?pr=x&groupid=evil", "weixin://wxpay/bizpayurl/up?pr=x&groupid=12345678901", "weixin://wxpay/bizpayurl/up?pr=%00", "weixin://wxpay/bizpayurl/up?pr=x&pr=y"} {
		assert.False(t, yunshuPaymentQRCode(qr))
	}
	identity := yunshuPaymentTestClient()
	config := yunshuPaymentConfig{Version: 1, Enabled: true, PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity}}
	path := filepath.Join(t.TempDir(), "payment.json")
	raw, err := common.Marshal(config)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(path, raw, 0600))
	t.Setenv("YUNSHU_PAYMENT_CONFIG", path)
	_, err = loadYunshuPaymentConfig()
	require.NoError(t, err)
	badConfig := config
	badClient := identity
	badClient.WebhookURL = "http://192.168.1.10/private-webhook"
	badConfig.Clients = []yunshuPaymentClient{badClient}
	badRaw, err := common.Marshal(badConfig)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(path, badRaw, 0600))
	_, err = loadYunshuPaymentConfig()
	require.Error(t, err, "non-TLS webhook transport is restricted to loopback")
	require.NoError(t, os.WriteFile(path, raw, 0600))
	require.NoError(t, os.Chmod(path, 0644))
	_, err = loadYunshuPaymentConfig()
	require.Error(t, err)
	require.NoError(t, os.Chmod(path, 0600))
	symlink := filepath.Join(filepath.Dir(path), "link.json")
	require.NoError(t, os.Symlink(path, symlink))
	t.Setenv("YUNSHU_PAYMENT_CONFIG", symlink)
	_, err = loadYunshuPaymentConfig()
	require.Error(t, err)
	adapter := &yunshuPaymentAdapter{config: config, now: time.Now, client: &http.Client{Transport: yunshuPaymentTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("authentication must not call a provider")
		return nil, nil
	})}}
	router := yunshuPaymentTestRouter(adapter)
	assert.Equal(t, 401, yunshuPaymentTestRequest(t, router, "GET", yunshuPaymentBase+"/capabilities", nil, "").Code)
	assert.Equal(t, 401, yunshuPaymentTestRequest(t, router, "GET", yunshuPaymentBase+"/capabilities", nil, strings.Repeat("x", 32)).Code)
	assert.Equal(t, 405, yunshuPaymentTestRequest(t, router, "DELETE", yunshuPaymentBase+"/orders", nil, identity.Token).Code)
	request := httptest.NewRequest("GET", yunshuPaymentBase+"/capabilities", nil)
	request.RemoteAddr = "192.168.1.22:4000"
	request.Header.Set("Authorization", "Bearer "+identity.Token)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	assert.Equal(t, 403, response.Code)
}

func TestYunshuPaymentNativeCreationQueryAndReceipt(t *testing.T) {
	key := yunshuPaymentTestMerchant(t)
	identity, order := yunshuPaymentTestClient(), yunshuPaymentTestOrder()
	other := identity
	other.ID, other.Token, other.WebhookSecret = "miniapp", strings.Repeat("other_service_", 4), strings.Repeat("other_receipt_", 4)
	adapter := &yunshuPaymentAdapter{config: yunshuPaymentConfig{PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity, other}, presentationDir: yunshuPaymentTestJournalDir(t)}, now: time.Now}
	_, journalErr := adapter.getPresentation(&identity, order.OrderID, order.PaymentMethod)
	require.NoError(t, journalErr)
	expiry, err := time.Parse(time.RFC3339, order.ExpiresAt)
	require.NoError(t, err)
	binding := adapter.binding(&identity, "native", order, expiry.Unix())
	transaction := yunshuNativeTransaction{AppID: common.WechatAppId, MerchantID: common.WechatMchId, OutTradeNo: strings.ReplaceAll(order.OrderID, "-", ""), TransactionID: "wx-transaction-123", TradeState: "SUCCESS", Attach: binding}
	transaction.Amount.Total, transaction.Amount.Currency = order.Amount, "CNY"
	providerCalls, receipts := 0, []map[string]any{}
	unsigned, rejectReceipt := false, false
	adapter.client = &http.Client{Transport: yunshuPaymentTransport(func(request *http.Request) (*http.Response, error) {
		if request.URL.Host == "api.mch.weixin.qq.com" {
			providerCalls++
			require.NotEmpty(t, request.Header.Get("Authorization"))
			var raw []byte
			if request.Method == "POST" {
				body, err := io.ReadAll(request.Body)
				require.NoError(t, err)
				var payload map[string]any
				require.NoError(t, common.Unmarshal(body, &payload))
				assert.Equal(t, binding, payload["attach"])
				assert.Equal(t, transaction.OutTradeNo, payload["out_trade_no"])
				assert.Equal(t, order.ExpiresAt, payload["time_expire"])
				assert.Contains(t, payload["notify_url"], "/notify/web/native/"+binding)
				raw = []byte(`{"code_url":"weixin://wxpay/bizpayurl/up?pr=NwY5Mz9&groupid=00"}`)
			} else {
				assert.Equal(t, "/v3/pay/transactions/out-trade-no/"+transaction.OutTradeNo, request.URL.Path)
				raw, _ = common.Marshal(transaction)
			}
			headers := yunshuPaymentSignHeaders(t, key, raw)
			if unsigned {
				headers.Del("Wechatpay-Signature")
			}
			return &http.Response{StatusCode: 200, Header: headers, Body: io.NopCloser(bytes.NewReader(raw))}, nil
		}
		require.Equal(t, identity.WebhookURL, request.URL.String())
		body, err := io.ReadAll(request.Body)
		require.NoError(t, err)
		mac := hmac.New(sha256.New, []byte(identity.WebhookSecret))
		mac.Write([]byte(request.Header.Get("X-Commerce-Timestamp") + "."))
		mac.Write(body)
		assert.Equal(t, hex.EncodeToString(mac.Sum(nil)), request.Header.Get("X-Commerce-Signature"))
		var event map[string]any
		require.NoError(t, common.Unmarshal(body, &event))
		assert.Equal(t, order.OrderID, event["orderId"])
		assert.Equal(t, float64(order.Amount), event["amount"])
		receipts = append(receipts, event)
		status := 200
		if rejectReceipt {
			status = 503
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(`{"received":true}`))}, nil
	})}
	router := yunshuPaymentTestRouter(adapter)
	response := yunshuPaymentTestRequest(t, router, "POST", yunshuPaymentBase+"/orders", order, identity.Token)
	require.Equal(t, 200, response.Code, response.Body.String())
	var presentation struct {
		QRCodeText string `json:"qrCodeText"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &presentation))
	assert.Equal(t, "weixin://wxpay/bizpayurl/up?pr=NwY5Mz9&groupid=00", presentation.QRCodeText)
	assert.NotContains(t, response.Body.String(), identity.WebhookSecret)
	assert.Equal(t, 1, providerCalls)
	query := yunshuPaymentBase + "/orders/" + order.OrderID + "?paymentMethod=wechat_native"
	response = yunshuPaymentTestRequest(t, router, "GET", query, nil, identity.Token)
	require.Equal(t, 200, response.Code, response.Body.String())
	assert.Contains(t, response.Body.String(), `"verified":true`)
	assert.Contains(t, response.Body.String(), `"providerPaymentId":"wx-transaction-123"`)
	assert.Empty(t, receipts, "private query returns a verified fact but never grants or pushes a receipt")
	assert.Equal(t, 403, yunshuPaymentTestRequest(t, router, "GET", query, nil, other.Token).Code)
	transaction.Amount.Total++
	assert.Equal(t, 403, yunshuPaymentTestRequest(t, router, "GET", query, nil, identity.Token).Code)
	transaction.Amount.Total--
	changedIntent := order
	changedIntent.Amount++
	transaction.TradeState = "NOTPAY"
	transaction.Amount.Total++
	transaction.Attach = adapter.binding(&identity, "native", changedIntent, expiry.Unix())
	assert.Equal(t, 403, yunshuPaymentTestRequest(t, router, "GET", query, nil, identity.Token).Code, "a separately signed different fact cannot be hidden by the cached original amount")
	transaction.TradeState = "SUCCESS"
	transaction.Amount.Total--
	transaction.Attach = binding
	unsigned = true
	response = yunshuPaymentTestRequest(t, router, "GET", query, nil, identity.Token)
	assert.Equal(t, 200, response.Code)
	assert.Contains(t, response.Body.String(), `"verified":false`)
	assert.Contains(t, response.Body.String(), `"presentationVerified":true`, "an unavailable official fact may only recover the original checkout, never paid")
	unsigned = false
	callback := yunshuPaymentBase + "/notify/web/native/" + binding
	for range 2 {
		raw := yunshuPaymentNativeBody(t, transaction)
		request := httptest.NewRequest("POST", callback, bytes.NewReader(raw))
		request.Header = yunshuPaymentSignHeaders(t, key, raw)
		response = httptest.NewRecorder()
		router.ServeHTTP(response, request)
		require.Equal(t, 200, response.Code, response.Body.String())
	}
	require.Len(t, receipts, 2)
	assert.Equal(t, receipts[0]["eventId"], receipts[1]["eventId"], "duplicate vendor callbacks retain the same downstream event identity")
	rejectReceipt = true
	raw := yunshuPaymentNativeBody(t, transaction)
	request := httptest.NewRequest("POST", callback, bytes.NewReader(raw))
	request.Header = yunshuPaymentSignHeaders(t, key, raw)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, request)
	assert.Equal(t, 502, response.Code, "a Node failure must make the vendor retry")
	request = httptest.NewRequest("POST", callback, bytes.NewReader(raw))
	request.Header = yunshuPaymentSignHeaders(t, key, raw)
	request.Header.Set("Wechatpay-Signature", "invalid")
	response = httptest.NewRecorder()
	router.ServeHTTP(response, request)
	assert.Equal(t, 401, response.Code)
	assert.Len(t, receipts, 3, "invalid vendor signatures never reach Node")
	_, err = adapter.verifyBinding(&other, "native", binding)
	assert.Error(t, err, "client realms cannot reuse each other's signed intent")
	_, err = adapter.verifyBinding(&identity, "native", strings.Replace(binding, ".9900.", ".1.", 1))
	assert.Error(t, err)
	late := adapter.binding(&identity, "native", order, time.Now().Add(-time.Hour).Unix())
	transaction.Attach = late
	_, err = adapter.nativeFact(&identity, late, transaction)
	assert.NoError(t, err, "a legitimately paid late callback must survive presentation expiry")
	common.WechatPayEnabled = false
	assert.Equal(t, 200, yunshuPaymentTestRequest(t, router, "GET", query, nil, identity.Token).Code, "hiding a method must not prevent verification of an existing paid order")
	malformed, err := common.Marshal(gin.H{"event_type": "TRANSACTION.SUCCESS", "resource": gin.H{"algorithm": "AEAD_AES_256_GCM", "nonce": "bad", "ciphertext": "unused"}})
	require.NoError(t, err)
	request = httptest.NewRequest("POST", callback, bytes.NewReader(malformed))
	request.Header = yunshuPaymentSignHeaders(t, key, malformed)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, request)
	assert.Equal(t, 400, response.Code, "malformed signed GCM resources must not panic")
	assert.Len(t, receipts, 3)
}

func TestYunshuPaymentEpayFormAndCallback(t *testing.T) {
	yunshuPaymentTestMerchant(t)
	identity, order := yunshuPaymentTestClient(), yunshuPaymentTestOrder()
	order.PaymentMethod = "alipay"
	adapter := &yunshuPaymentAdapter{config: yunshuPaymentConfig{PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity}, presentationDir: yunshuPaymentTestJournalDir(t)}, now: time.Now}
	receipts, reject := 0, false
	receiptIDs := []string{}
	adapter.client = &http.Client{Transport: yunshuPaymentTransport(func(request *http.Request) (*http.Response, error) {
		require.Equal(t, identity.WebhookURL, request.URL.String(), "form creation and unsupported queries must not create upstream orders")
		body, err := io.ReadAll(request.Body)
		require.NoError(t, err)
		var event struct {
			ProviderPaymentID string `json:"providerPaymentId"`
		}
		require.NoError(t, common.Unmarshal(body, &event))
		receiptIDs = append(receiptIDs, event.ProviderPaymentID)
		receipts++
		status := 200
		if reject {
			status = 503
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(`{"received":true}`))}, nil
	})}
	router := yunshuPaymentTestRouter(adapter)
	response := yunshuPaymentTestRequest(t, router, "POST", yunshuPaymentBase+"/orders", order, identity.Token)
	require.Equal(t, 200, response.Code, response.Body.String())
	var result struct {
		ProviderOrderID string `json:"providerOrderId"`
		CheckoutForm    struct {
			Action string            `json:"action"`
			Method string            `json:"method"`
			Fields map[string]string `json:"fields"`
		} `json:"checkoutForm"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	assert.Equal(t, strings.ReplaceAll(order.OrderID, "-", ""), result.ProviderOrderID)
	assert.Equal(t, "https://epay.invalid/submit.php", result.CheckoutForm.Action)
	assert.Equal(t, "POST", result.CheckoutForm.Method)
	assert.Equal(t, "99.00", result.CheckoutForm.Fields["money"])
	assert.Equal(t, "alipay", result.CheckoutForm.Fields["type"])
	verified, err := GetEpayClient().Verify(result.CheckoutForm.Fields)
	require.NoError(t, err)
	assert.True(t, verified.VerifyStatus)
	assert.Equal(t, 0, receipts)
	cachedResponse := yunshuPaymentTestRequest(t, router, "GET", yunshuPaymentBase+"/orders/"+order.OrderID+"?paymentMethod=alipay", nil, identity.Token)
	assert.Equal(t, 200, cachedResponse.Code)
	assert.Contains(t, cachedResponse.Body.String(), `"verified":false`)
	assert.Contains(t, cachedResponse.Body.String(), `"presentationVerified":true`)
	notifyURL, err := url.Parse(result.CheckoutForm.Fields["notify_url"])
	require.NoError(t, err)
	params := map[string]string{"pid": operation_setting.EpayId, "type": "alipay", "out_trade_no": result.ProviderOrderID, "trade_no": "epay-payment-123", "trade_status": epay.StatusTradeSuccess, "money": "99.00", "sign_type": "MD5"}
	signed, err := epay.GenerateParamsWithError(params, operation_setting.EpayKey)
	require.NoError(t, err)
	values := url.Values{}
	for key, value := range signed {
		values.Set(key, value)
	}
	callback := notifyURL.Path + "?" + values.Encode()
	assert.Equal(t, 200, yunshuPaymentTestRequest(t, router, "GET", callback, nil, "").Code)
	assert.Equal(t, 1, receipts)
	values.Set("money", "1.00")
	assert.Equal(t, 403, yunshuPaymentTestRequest(t, router, "GET", notifyURL.Path+"?"+values.Encode(), nil, "").Code)
	assert.Equal(t, 1, receipts)
	values.Set("money", "99.00")
	values.Add("money", "1.00")
	assert.Equal(t, 400, yunshuPaymentTestRequest(t, router, "GET", notifyURL.Path+"?"+values.Encode(), nil, "").Code)
	reject = true
	response = yunshuPaymentTestRequest(t, router, "GET", callback, nil, "")
	assert.Equal(t, 502, response.Code)
	assert.Equal(t, "fail", response.Body.String())
	reject = false
	params["trade_no"] = strings.Repeat("z", 200)
	signed, err = epay.GenerateParamsWithError(params, operation_setting.EpayKey)
	require.NoError(t, err)
	values = url.Values{}
	for key, value := range signed {
		values.Set(key, value)
	}
	response = yunshuPaymentTestRequest(t, router, "GET", notifyURL.Path+"?"+values.Encode(), nil, "")
	require.Equal(t, 200, response.Code, "a long authentic receipt must fit the Node ledger contract")
	assert.LessOrEqual(t, len(receiptIDs[len(receiptIDs)-1]), 200)
	assert.True(t, strings.HasPrefix(receiptIDs[len(receiptIDs)-1], "epay:"+operation_setting.EpayId+":sha256:"))
}

func TestYunshuPaymentValidationAndFrozenMethods(t *testing.T) {
	yunshuPaymentTestMerchant(t)
	identity := yunshuPaymentTestClient()
	adapter := &yunshuPaymentAdapter{config: yunshuPaymentConfig{PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity}, presentationDir: yunshuPaymentTestJournalDir(t)}, now: time.Now, client: &http.Client{Transport: yunshuPaymentTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("invalid requests must not reach any provider")
		return nil, nil
	})}}
	router := yunshuPaymentTestRouter(adapter)
	order := yunshuPaymentTestOrder()
	for _, mutate := range []func(*yunshuPaymentOrder){func(o *yunshuPaymentOrder) { o.Amount = 0 }, func(o *yunshuPaymentOrder) { o.Amount = 10_000_001 }, func(o *yunshuPaymentOrder) { o.Currency = "USD" }, func(o *yunshuPaymentOrder) { o.PaymentMethod = "stripe" }, func(o *yunshuPaymentOrder) { o.OrderID = "not-uuid" }, func(o *yunshuPaymentOrder) { o.ExpiresAt = "" }, func(o *yunshuPaymentOrder) { o.ExpiresAt = time.Now().Add(-time.Minute).Format(time.RFC3339) }} {
		bad := order
		mutate(&bad)
		assert.Equal(t, 400, yunshuPaymentTestRequest(t, router, "POST", yunshuPaymentBase+"/orders", bad, identity.Token).Code)
	}
	assert.Equal(t, []string{"wechat_native", "wxpay", "alipay"}, yunshuPaymentMethods())
	common.WechatPayEnabled = false
	assert.Equal(t, []string{"wxpay", "alipay"}, yunshuPaymentMethods())
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, router, "POST", yunshuPaymentBase+"/orders", order, identity.Token).Code, "a frozen native lane must not fall back to Epay")
	operation_setting.GetPaymentSetting().ComplianceConfirmed = false
	assert.Empty(t, yunshuPaymentMethods())
	order.PaymentMethod = "alipay"
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, router, "POST", yunshuPaymentBase+"/orders", order, identity.Token).Code)
}

func TestYunshuPaymentJournalNativeRecoveryAndAmbiguousSubmission(t *testing.T) {
	for _, ambiguous := range []bool{false, true} {
		t.Run(fmt.Sprint("ambiguous=", ambiguous), func(t *testing.T) {
			key := yunshuPaymentTestMerchant(t)
			identity, order := yunshuPaymentTestClient(), yunshuPaymentTestOrder()
			config := yunshuPaymentConfig{PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity}, presentationDir: yunshuPaymentTestJournalDir(t)}
			var posts, queries atomic.Int32
			var transaction yunshuNativeTransaction
			transport := &http.Client{Transport: yunshuPaymentTransport(func(request *http.Request) (*http.Response, error) {
				require.Equal(t, "api.mch.weixin.qq.com", request.URL.Host)
				var raw []byte
				if request.Method == http.MethodPost {
					posts.Add(1)
					body, err := io.ReadAll(request.Body)
					require.NoError(t, err)
					require.NoError(t, common.Unmarshal(body, &transaction))
					transaction.TradeState = "NOTPAY"
					if ambiguous {
						return nil, fmt.Errorf("synthetic accepted merchant response was lost")
					}
					raw = []byte(`{"code_url":"weixin://wxpay/bizpayurl/up?pr=NwY5Mz9&groupid=00"}`)
				} else {
					queries.Add(1)
					raw, _ = common.Marshal(transaction)
				}
				return &http.Response{StatusCode: 200, Header: yunshuPaymentSignHeaders(t, key, raw), Body: io.NopCloser(bytes.NewReader(raw))}, nil
			})}
			adapter := &yunshuPaymentAdapter{config: config, client: transport, now: time.Now}
			first := yunshuPaymentTestRequest(t, yunshuPaymentTestRouter(adapter), http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token)
			if ambiguous {
				require.Equal(t, 502, first.Code)
			} else {
				require.Equal(t, 200, first.Code, first.Body.String())
			}
			restarted := &yunshuPaymentAdapter{config: config, client: transport, now: time.Now}
			router := yunshuPaymentTestRouter(restarted)
			replayed := yunshuPaymentTestRequest(t, router, http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token)
			if ambiguous {
				assert.Equal(t, 503, replayed.Code)
			} else {
				assert.Equal(t, 200, replayed.Code, replayed.Body.String())
				assert.Contains(t, replayed.Body.String(), `"presentationVerified":true`)
			}
			assert.EqualValues(t, 1, posts.Load(), "same original order never resubmits after a Go restart")
			for _, change := range []func(*yunshuPaymentOrder){func(o *yunshuPaymentOrder) { o.Amount++ }, func(o *yunshuPaymentOrder) { o.RequestID = "10000000-0000-4000-8000-000000000001" }, func(o *yunshuPaymentOrder) { o.Description = "Changed intent" }, func(o *yunshuPaymentOrder) { o.PaymentMethod = "alipay" }} {
				different := order
				change(&different)
				assert.Equal(t, 409, yunshuPaymentTestRequest(t, router, http.MethodPost, yunshuPaymentBase+"/orders", different, identity.Token).Code)
			}
			query := yunshuPaymentBase + "/orders/" + order.OrderID + "?paymentMethod=" + order.PaymentMethod
			recovered := yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, identity.Token)
			require.Equal(t, 200, recovered.Code, recovered.Body.String())
			assert.Contains(t, recovered.Body.String(), `"verified":true`)
			assert.Contains(t, recovered.Body.String(), `"status":"pending"`)
			if ambiguous {
				assert.NotContains(t, recovered.Body.String(), `presentationVerified`)
				assert.NotContains(t, recovered.Body.String(), `qrCodeText`)
			} else {
				assert.Contains(t, recovered.Body.String(), `"presentationVerified":true`)
				assert.Contains(t, recovered.Body.String(), `weixin://wxpay/bizpayurl/up?pr=NwY5Mz9`)
				expiry, err := time.Parse(time.RFC3339, order.ExpiresAt)
				require.NoError(t, err)
				restarted.now = func() time.Time { return expiry.Add(time.Minute) }
				expired := yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, identity.Token)
				require.Equal(t, 200, expired.Code)
				assert.Contains(t, expired.Body.String(), `"expiresAt":"`+order.ExpiresAt+`"`, "an expired original QR is retained without inventing a new expiry")
			}
			journal := filepath.Join(config.presentationDir, identity.ID, order.OrderID+".json")
			info, err := os.Lstat(journal)
			require.NoError(t, err)
			assert.Equal(t, os.FileMode(0600), info.Mode().Perm())
			restarted.now = func() time.Time { return time.Now().Add(25 * time.Hour) }
			_, err = restarted.getPresentation(&identity, order.OrderID, order.PaymentMethod)
			require.NoError(t, err)
			_, err = os.Lstat(journal)
			assert.True(t, os.IsNotExist(err), "24-hour presentation retention is separate from the original checkout expiry")
			assert.EqualValues(t, 1, posts.Load())
			assert.GreaterOrEqual(t, queries.Load(), int32(1))
		})
	}
}

func TestYunshuPaymentJournalIntegrityRealmAndQuota(t *testing.T) {
	yunshuPaymentTestMerchant(t)
	identity, order := yunshuPaymentTestClient(), yunshuPaymentTestOrder()
	order.PaymentMethod = "alipay"
	config := yunshuPaymentConfig{PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity}, presentationDir: yunshuPaymentTestJournalDir(t)}
	var providerCalls atomic.Int32
	transport := &http.Client{Transport: yunshuPaymentTransport(func(*http.Request) (*http.Response, error) {
		providerCalls.Add(1)
		return nil, fmt.Errorf("unexpected provider call")
	})}
	adapter := &yunshuPaymentAdapter{config: config, client: transport, now: time.Now}
	router := yunshuPaymentTestRouter(adapter)
	created := yunshuPaymentTestRequest(t, router, http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token)
	require.Equal(t, 200, created.Code, created.Body.String())
	journal := filepath.Join(config.presentationDir, identity.ID, order.OrderID+".json")
	original, err := os.ReadFile(journal)
	require.NoError(t, err)
	query := yunshuPaymentBase + "/orders/" + order.OrderID + "?paymentMethod=alipay"
	var envelope yunshuPresentationEnvelope
	require.NoError(t, common.Unmarshal(original, &envelope))
	envelope.Record.Order.Amount++
	tampered, err := common.Marshal(envelope)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(journal, tampered, 0600))
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, identity.Token).Code)
	require.NoError(t, os.WriteFile(journal, original, 0600))
	require.NoError(t, os.Chmod(journal, 0644))
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, identity.Token).Code)
	require.NoError(t, os.Chmod(journal, 0600))
	outside := filepath.Join(t.TempDir(), "outside.json")
	require.NoError(t, os.WriteFile(outside, original, 0600))
	require.NoError(t, os.Remove(journal))
	require.NoError(t, os.Symlink(outside, journal))
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, identity.Token).Code)
	unchanged, err := os.ReadFile(outside)
	require.NoError(t, err)
	assert.Equal(t, original, unchanged)
	require.NoError(t, os.Remove(journal))
	require.NoError(t, os.WriteFile(journal, original, 0600))
	other := identity
	other.ID = "miniapp"
	other.Token = strings.Repeat("other_", 8)
	other.WebhookSecret = strings.Repeat("receipt_other_", 4)
	adapter.config.Clients = append(adapter.config.Clients, other)
	otherRoot, err := adapter.presentationRoot(&other)
	require.NoError(t, err)
	require.NoError(t, otherRoot.WriteFile(order.OrderID+".json", original, 0600))
	otherRoot.Close()
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, other.Token).Code)
	operation_setting.EpayKey = "different-synthetic-merchant-key"
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, identity.Token).Code)
	operation_setting.EpayKey = "synthetic-merchant-key"
	assert.Equal(t, 200, yunshuPaymentTestRequest(t, router, http.MethodGet, query, nil, identity.Token).Code)
	assert.Zero(t, providerCalls.Load(), "cached Epay checkout is not a fabricated official payment query")

	// Reserve the actual16MiB boundary with valid authenticated creating
	// markers (no media, SDK requests or large payload allocation).
	quotaConfig := config
	quotaConfig.presentationDir = yunshuPaymentTestJournalDir(t)
	quota := &yunshuPaymentAdapter{config: quotaConfig, client: transport, now: time.Now}
	root, err := quota.presentationRoot(&identity)
	require.NoError(t, err)
	root.Close()
	reservedAt := quota.now().Unix()
	for index := range yunshuPresentationOwnerBytes / yunshuPresentationMaxBytes {
		reserved := order
		reserved.OrderID = fmt.Sprintf("10000000-0000-4000-8000-%012x", index)
		reserved.RequestID = reserved.OrderID
		record := yunshuPresentationRecord{Version: 1, ClientID: identity.ID, Order: reserved, Route: quota.presentationRoute(&identity, reserved.PaymentMethod), State: "creating", CreatedAt: reservedAt, RetainUntil: reservedAt + int64(yunshuPresentationTTL/time.Second)}
		mac, err := yunshuPresentationMAC(&identity, record)
		require.NoError(t, err)
		raw, err := common.Marshal(yunshuPresentationEnvelope{Record: record, MAC: mac})
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(quotaConfig.presentationDir, identity.ID, reserved.OrderID+".json"), raw, 0600))
	}
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, yunshuPaymentTestRouter(quota), http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token).Code)
	assert.Zero(t, providerCalls.Load())
	blockedConfig := config
	blockedConfig.presentationDir = filepath.Join(t.TempDir(), "not-directory")
	require.NoError(t, os.WriteFile(blockedConfig.presentationDir, []byte("blocked"), 0600))
	blocked := &yunshuPaymentAdapter{config: blockedConfig, client: transport, now: time.Now}
	assert.Equal(t, 503, yunshuPaymentTestRequest(t, yunshuPaymentTestRouter(blocked), http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token).Code)
	assert.Zero(t, providerCalls.Load())
}

func TestYunshuPaymentJournalConcurrentNativeCreation(t *testing.T) {
	key := yunshuPaymentTestMerchant(t)
	identity, order := yunshuPaymentTestClient(), yunshuPaymentTestOrder()
	started, release := make(chan struct{}), make(chan struct{})
	var posts atomic.Int32
	adapter := &yunshuPaymentAdapter{config: yunshuPaymentConfig{PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity}, presentationDir: yunshuPaymentTestJournalDir(t)}, now: time.Now, client: &http.Client{Transport: yunshuPaymentTransport(func(request *http.Request) (*http.Response, error) {
		if posts.Add(1) != 1 {
			return nil, fmt.Errorf("duplicate provider POST")
		}
		close(started)
		<-release
		raw := []byte(`{"code_url":"weixin://wxpay/bizpayurl/up?pr=concurrent&groupid=00"}`)
		return &http.Response{StatusCode: 200, Header: yunshuPaymentSignHeaders(t, key, raw), Body: io.NopCloser(bytes.NewReader(raw))}, nil
	})}}
	router := yunshuPaymentTestRouter(adapter)
	finished := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		finished <- yunshuPaymentTestRequest(t, router, http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token)
	}()
	<-started
	second := yunshuPaymentTestRequest(t, router, http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token)
	assert.Equal(t, 503, second.Code)
	assert.EqualValues(t, 1, posts.Load())
	close(release)
	first := <-finished
	require.Equal(t, 200, first.Code, first.Body.String())
	third := yunshuPaymentTestRequest(t, router, http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token)
	assert.Equal(t, 200, third.Code)
	assert.EqualValues(t, 1, posts.Load())
}

func TestYunshuPaymentJournalOSLockAndCrashScratchCollection(t *testing.T) {
	yunshuPaymentTestMerchant(t)
	identity, order := yunshuPaymentTestClient(), yunshuPaymentTestOrder()
	order.PaymentMethod = "alipay"
	adapter := &yunshuPaymentAdapter{config: yunshuPaymentConfig{PublicBaseURL: "https://gateway.invalid", Clients: []yunshuPaymentClient{identity}, presentationDir: yunshuPaymentTestJournalDir(t)}, now: time.Now}
	root, err := adapter.presentationRoot(&identity)
	require.NoError(t, err)
	defer root.Close()
	first, err := root.OpenFile(yunshuPresentationLockName, os.O_RDWR|os.O_CREATE, 0600)
	require.NoError(t, err)
	_, err = lockYunshuPresentationFile(first, false)
	require.NoError(t, err)
	second, err := root.OpenFile(yunshuPresentationLockName, os.O_RDWR, 0600)
	require.NoError(t, err)
	defer second.Close()
	_, err = lockYunshuPresentationFile(second, true)
	require.Error(t, err, "independent handles cannot own the same client quota lock concurrently")
	require.NoError(t, first.Close()) // deliberately omit unlock: FD teardown/process death releases its OS lock.
	unlocked, err := lockYunshuPresentationFile(second, true)
	require.NoError(t, err)
	require.NoError(t, unlocked())
	require.NoError(t, root.Link(yunshuPresentationLockName, "unexpected-hard-link"))
	_, err = lockYunshuPresentationRoot(root)
	require.Error(t, err)
	require.NoError(t, root.Remove("unexpected-hard-link"))
	require.NoError(t, root.Remove(yunshuPresentationLockName))
	outside := filepath.Join(t.TempDir(), "outside-lock")
	require.NoError(t, os.WriteFile(outside, []byte("untouched"), 0600))
	require.NoError(t, root.Symlink(outside, yunshuPresentationLockName))
	_, err = lockYunshuPresentationRoot(root)
	require.Error(t, err)
	unchanged, err := os.ReadFile(outside)
	require.NoError(t, err)
	assert.Equal(t, "untouched", string(unchanged))
	require.NoError(t, root.Remove(yunshuPresentationLockName))
	second.Close()

	// Reproduce1024 expired intents plus one orphaned finish tmp. Garbage
	// collection must run before logical capacity rejection, with a full scan.
	created := adapter.now().Add(-25 * time.Hour).Unix()
	for index := range yunshuPresentationMaxRecords {
		reserved := order
		reserved.OrderID = fmt.Sprintf("20000000-0000-4000-8000-%012x", index)
		reserved.RequestID = reserved.OrderID
		reserved.ExpiresAt = time.Unix(created, 0).Add(30 * time.Minute).UTC().Format(time.RFC3339)
		record := yunshuPresentationRecord{Version: 1, ClientID: identity.ID, Order: reserved, Route: adapter.presentationRoute(&identity, reserved.PaymentMethod), State: "creating", CreatedAt: created, RetainUntil: created + int64(yunshuPresentationTTL/time.Second)}
		mac, err := yunshuPresentationMAC(&identity, record)
		require.NoError(t, err)
		raw, err := common.Marshal(yunshuPresentationEnvelope{Record: record, MAC: mac})
		require.NoError(t, err)
		require.NoError(t, root.WriteFile(reserved.OrderID+".json", raw, 0600))
	}
	scratch := ".payment-" + strings.Repeat("a", 32) + ".tmp"
	require.NoError(t, root.WriteFile(scratch, []byte("stale unfinished record"), 0600))
	require.NoError(t, root.Chtimes(scratch, time.Unix(created, 0), time.Unix(created, 0)))
	response := yunshuPaymentTestRequest(t, yunshuPaymentTestRouter(adapter), http.MethodPost, yunshuPaymentBase+"/orders", order, identity.Token)
	require.Equal(t, 200, response.Code, response.Body.String())
	_, err = root.Lstat(scratch)
	assert.True(t, os.IsNotExist(err))
	_, err = root.Lstat(yunshuPresentationLockName)
	require.NoError(t, err, "passive cleanup never removes the permanent OS lock")
	dir, err := root.Open(".")
	require.NoError(t, err)
	entries, err := dir.ReadDir(-1)
	dir.Close()
	require.NoError(t, err)
	assert.Len(t, entries, 2, "only the new intent and permanent lock remain")
}
