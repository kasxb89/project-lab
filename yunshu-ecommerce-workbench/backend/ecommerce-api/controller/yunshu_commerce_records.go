package controller

import (
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

var yunshuCommerceRecordID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$`)
var yunshuCommercePaymentMethod = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`)

var yunshuCommerceOrderStates = []string{"creating", "creation_unknown", "pending", "paid", "failed", "expired", "cancelled"}
var yunshuCommerceLedgerTypes = []string{"subscription", "recharge", "redeem", "consume", "refund", "expire"}

type yunshuCommerceRecordFilters struct {
	ClientSource string `json:"clientSource"`
	Status       string `json:"status"`
	From         *int64 `json:"from,omitempty"`
	To           *int64 `json:"to,omitempty"`
	Search       string `json:"search"`
}

type yunshuCommerceRecordsQuery struct {
	Kind     string
	Page     int64
	PageSize int64
	Filters  yunshuCommerceRecordFilters
}

type yunshuCommerceRecordsSummary struct {
	PaidOrderCount     *int64   `json:"paidOrderCount"`
	PaidAmountMinor    *int64   `json:"paidAmountMinor"`
	RechargedCredits   *float64 `json:"rechargedCredits"`
	RedeemedCredits    *float64 `json:"redeemedCredits"`
	ConsumedCredits    *float64 `json:"consumedCredits"`
	RefundedCredits    *float64 `json:"refundedCredits"`
	NetConsumedCredits *float64 `json:"netConsumedCredits"`
}

type yunshuCommerceRecordsResponse struct {
	Schema         int                          `json:"schema"`
	LedgerSourceID string                       `json:"ledgerSourceId"`
	AsOf           string                       `json:"asOf"`
	Currency       string                       `json:"currency"`
	CreditScale    int                          `json:"creditScale"`
	Kind           string                       `json:"kind"`
	Filters        yunshuCommerceRecordFilters  `json:"filters"`
	Page           *int64                       `json:"page"`
	PageSize       *int64                       `json:"pageSize"`
	Total          *int64                       `json:"total"`
	Summary        yunshuCommerceRecordsSummary `json:"summary"`
	Items          []json.RawMessage            `json:"items"`
}

// No checkout presentation, payment reference, callback data or local paths
// are represented by these public record types.
type yunshuCommerceOrderRecord struct {
	ID            string   `json:"id"`
	OwnerID       string   `json:"ownerId"`
	ClientSource  string   `json:"clientSource"`
	Status        string   `json:"status"`
	AmountMinor   *int64   `json:"amountMinor"`
	Currency      string   `json:"currency"`
	PaymentMethod string   `json:"paymentMethod"`
	OfferName     *string  `json:"offerName,omitempty"`
	Credits       *float64 `json:"credits,omitempty"`
	CreatedAt     string   `json:"createdAt"`
	UpdatedAt     string   `json:"updatedAt"`
	PaidAt        *string  `json:"paidAt,omitempty"`
}

type yunshuCommerceLedgerRecord struct {
	ID           string   `json:"id"`
	OwnerID      string   `json:"ownerId"`
	ClientSource string   `json:"clientSource"`
	EntryType    string   `json:"entryType"`
	DeltaCredits *float64 `json:"deltaCredits"`
	CreatedAt    string   `json:"createdAt"`
	OrderID      *string  `json:"orderId,omitempty"`
	TaskID       *string  `json:"taskId,omitempty"`
}

func validYunshuCommerceRecordText(value string, maximum int) bool {
	if !utf8.ValidString(value) || len(utf16.Encode([]rune(value))) > maximum {
		return false
	}
	return !strings.ContainsFunc(value, func(r rune) bool { return r < 32 || r == 127 })
}

func parseYunshuCommerceRecordsQuery(raw string) (yunshuCommerceRecordsQuery, error) {
	result := yunshuCommerceRecordsQuery{Kind: "orders", Page: 1, PageSize: 20, Filters: yunshuCommerceRecordFilters{ClientSource: "all", Status: "all"}}
	query, err := url.ParseQuery(raw)
	if err != nil {
		return result, err
	}
	for key, values := range query {
		if len(values) != 1 || !slices.Contains([]string{"kind", "clientSource", "status", "from", "to", "page", "pageSize", "search"}, key) {
			return result, errors.New("invalid commerce record query")
		}
		value := values[0]
		switch key {
		case "kind":
			result.Kind = value
		case "clientSource":
			result.Filters.ClientSource = value
		case "status":
			result.Filters.Status = value
		case "search":
			if !validYunshuCommerceRecordText(value, 128) {
				return result, errors.New("invalid commerce search")
			}
			result.Filters.Search = value
		default:
			if value == "" || len(value) > 1 && value[0] == '0' || strings.ContainsFunc(value, func(r rune) bool { return r < '0' || r > '9' }) {
				return result, errors.New("invalid commerce numeric filter")
			}
			number, parseErr := strconv.ParseInt(value, 10, 64)
			if parseErr != nil {
				return result, parseErr
			}
			switch key {
			case "page":
				result.Page = number
			case "pageSize":
				result.PageSize = number
			case "from":
				result.Filters.From = &number
			case "to":
				result.Filters.To = &number
			}
		}
	}
	if !slices.Contains([]string{"orders", "ledger"}, result.Kind) || !slices.Contains([]string{"all", "web", "miniapp", "unknown"}, result.Filters.ClientSource) || result.Page < 1 || result.Page > 1_000_000 || result.PageSize < 1 || result.PageSize > 100 {
		return result, errors.New("invalid commerce filters")
	}
	states := yunshuCommerceOrderStates
	if result.Kind == "ledger" {
		states = yunshuCommerceLedgerTypes
	}
	if result.Filters.Status != "all" && !slices.Contains(states, result.Filters.Status) {
		return result, errors.New("invalid commerce status")
	}
	for _, timestamp := range []*int64{result.Filters.From, result.Filters.To} {
		if timestamp != nil && (*timestamp < 0 || *timestamp > 4_102_444_800_000) {
			return result, errors.New("invalid commerce timestamp")
		}
	}
	if result.Filters.From != nil && result.Filters.To != nil && *result.Filters.From > *result.Filters.To {
		return result, errors.New("invalid commerce time range")
	}
	return result, nil
}

func validYunshuCommerceRecordCredits(value *float64, signed bool) bool {
	if value == nil || math.IsNaN(*value) || math.IsInf(*value, 0) || math.Abs(*value) > 9007199254740991.0/100 || !signed && *value < 0 {
		return false
	}
	scaled := *value * 100
	return math.Abs(scaled-math.Round(scaled)) < 0.001
}

func sameYunshuCommerceTimestamp(left, right *int64) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func validYunshuCommerceRecordMatch(query yunshuCommerceRecordsQuery, id, owner, source, state, createdAt string) bool {
	if !yunshuCommerceRecordID.MatchString(id) || !yunshuCommerceRecordID.MatchString(owner) || !slices.Contains([]string{"web", "miniapp", "unknown"}, source) || query.Filters.ClientSource != "all" && source != query.Filters.ClientSource || query.Filters.Status != "all" && state != query.Filters.Status {
		return false
	}
	created, err := time.Parse(time.RFC3339Nano, createdAt)
	if err != nil || query.Filters.From != nil && created.UnixMilli() < *query.Filters.From || query.Filters.To != nil && created.UnixMilli() > *query.Filters.To {
		return false
	}
	search := strings.ToLower(query.Filters.Search)
	return search == "" || strings.Contains(strings.ToLower(id), search) || strings.Contains(strings.ToLower(owner), search)
}

// GetYunshuCommerceRecords reads one fixed financial authority through the
// existing operations permission group. It does not open a gateway database.
func GetYunshuCommerceRecords(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	if os.Getenv("YUNSHU_VIDEO_MODE") != "1" {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Not found"})
		return
	}
	query, err := parseYunshuCommerceRecordsQuery(c.Request.URL.RawQuery)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Invalid request"})
		return
	}
	configBytes, err := readYunshuArtifactPrivateFile(os.Getenv("YUNSHU_OSS_BRIDGE_CONFIG"), 16<<10)
	var config yunshuArtifactBridgeConfig
	if err != nil || common.Unmarshal(configBytes, &config) != nil || !yunshuArtifactSource.MatchString(config.SourceID) || !yunshuArtifactSource.MatchString(config.CommerceSourceID) || config.BaseURL != "http://127.0.0.1:4182" && config.BaseURL != "http://127.0.0.1:4182/" {
		writeYunshuCommerceError(c, http.StatusServiceUnavailable)
		return
	}
	tokenBytes, err := readYunshuArtifactPrivateFile(config.TokenFile, 1024)
	token := strings.TrimSpace(string(tokenBytes))
	if err != nil || !yunshuArtifactToken.MatchString(token) {
		writeYunshuCommerceError(c, http.StatusServiceUnavailable)
		return
	}
	parameters := url.Values{"sourceId": {config.CommerceSourceID}, "kind": {query.Kind}, "clientSource": {query.Filters.ClientSource}, "status": {query.Filters.Status}, "page": {strconv.FormatInt(query.Page, 10)}, "pageSize": {strconv.FormatInt(query.PageSize, 10)}, "search": {query.Filters.Search}}
	if query.Filters.From != nil {
		parameters.Set("from", strconv.FormatInt(*query.Filters.From, 10))
	}
	if query.Filters.To != nil {
		parameters.Set("to", strconv.FormatInt(*query.Filters.To, 10))
	}
	request, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, "http://127.0.0.1:4182/commerce/records?"+parameters.Encode(), nil)
	if err != nil {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Accept", "application/json")
	response, err := yunshuArtifactHTTPClient.Do(request)
	if err != nil {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	const limit = 256 << 10
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	var result yunshuCommerceRecordsResponse
	if err != nil || len(data) > limit || common.Unmarshal(data, &result) != nil || result.Schema != 1 || result.LedgerSourceID != config.CommerceSourceID || result.Currency != "CNY" || result.CreditScale != 100 || result.Kind != query.Kind || result.Page == nil || *result.Page != query.Page || result.PageSize == nil || *result.PageSize != query.PageSize || result.Total == nil || *result.Total < 0 || *result.Total > 100_000 || result.Items == nil || result.Filters.ClientSource != query.Filters.ClientSource || result.Filters.Status != query.Filters.Status || result.Filters.Search != query.Filters.Search || !sameYunshuCommerceTimestamp(result.Filters.From, query.Filters.From) || !sameYunshuCommerceTimestamp(result.Filters.To, query.Filters.To) {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	if _, err := time.Parse(time.RFC3339Nano, result.AsOf); err != nil {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	expected := max(int64(0), min(query.PageSize, *result.Total-(query.Page-1)*query.PageSize))
	if int64(len(result.Items)) != expected || result.Summary.PaidOrderCount == nil || *result.Summary.PaidOrderCount < 0 || *result.Summary.PaidOrderCount > *result.Total || result.Summary.PaidAmountMinor == nil || *result.Summary.PaidAmountMinor < 0 || *result.Summary.PaidAmountMinor > 9007199254740991 {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	for _, value := range []*float64{result.Summary.RechargedCredits, result.Summary.RedeemedCredits, result.Summary.ConsumedCredits, result.Summary.RefundedCredits} {
		if !validYunshuCommerceRecordCredits(value, false) {
			writeYunshuCommerceError(c, http.StatusBadGateway)
			return
		}
	}
	if !validYunshuCommerceRecordCredits(result.Summary.NetConsumedCredits, true) || math.Abs(*result.Summary.NetConsumedCredits-(*result.Summary.ConsumedCredits-*result.Summary.RefundedCredits)) > 0.001 {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	seen := map[string]bool{}
	var items any
	if query.Kind == "orders" {
		orders := make([]yunshuCommerceOrderRecord, 0, len(result.Items))
		for _, raw := range result.Items {
			var item yunshuCommerceOrderRecord
			if common.Unmarshal(raw, &item) != nil || !validYunshuCommerceRecordMatch(query, item.ID, item.OwnerID, item.ClientSource, item.Status, item.CreatedAt) || seen[item.ID] || !slices.Contains(yunshuCommerceOrderStates, item.Status) || item.AmountMinor == nil || *item.AmountMinor < 0 || *item.AmountMinor > 9007199254740991 || item.Currency != "CNY" || !yunshuCommercePaymentMethod.MatchString(item.PaymentMethod) || item.OfferName != nil && !validYunshuCommerceRecordText(*item.OfferName, 160) || item.Credits != nil && !validYunshuCommerceCredits(item.Credits) || item.Status == "paid" && item.Credits == nil {
				writeYunshuCommerceError(c, http.StatusBadGateway)
				return
			}
			if _, err := time.Parse(time.RFC3339Nano, item.UpdatedAt); err != nil {
				writeYunshuCommerceError(c, http.StatusBadGateway)
				return
			}
			if item.PaidAt != nil {
				if _, err := time.Parse(time.RFC3339Nano, *item.PaidAt); err != nil {
					writeYunshuCommerceError(c, http.StatusBadGateway)
					return
				}
			}
			seen[item.ID] = true
			orders = append(orders, item)
		}
		items = orders
	} else {
		ledger := make([]yunshuCommerceLedgerRecord, 0, len(result.Items))
		for _, raw := range result.Items {
			var item yunshuCommerceLedgerRecord
			if common.Unmarshal(raw, &item) != nil || !validYunshuCommerceRecordMatch(query, item.ID, item.OwnerID, item.ClientSource, item.EntryType, item.CreatedAt) || seen[item.ID] || !slices.Contains(yunshuCommerceLedgerTypes, item.EntryType) || !validYunshuCommerceRecordCredits(item.DeltaCredits, true) || item.OrderID != nil && !yunshuCommerceRecordID.MatchString(*item.OrderID) || item.TaskID != nil && !yunshuCommerceRecordID.MatchString(*item.TaskID) {
				writeYunshuCommerceError(c, http.StatusBadGateway)
				return
			}
			debit := item.EntryType == "consume" || item.EntryType == "expire"
			if debit && *item.DeltaCredits > 0 || !debit && *item.DeltaCredits < 0 {
				writeYunshuCommerceError(c, http.StatusBadGateway)
				return
			}
			seen[item.ID] = true
			ledger = append(ledger, item)
		}
		items = ledger
	}
	common.ApiSuccess(c, gin.H{"schema": result.Schema, "ledgerSourceId": result.LedgerSourceID, "asOf": result.AsOf, "currency": result.Currency, "creditScale": result.CreditScale, "kind": result.Kind, "filters": result.Filters, "page": result.Page, "pageSize": result.PageSize, "total": result.Total, "summary": result.Summary, "items": items})
}
