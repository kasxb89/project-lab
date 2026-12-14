package controller

import (
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

type yunshuCommerceSourceTotal struct {
	PaidOrderCount         *int64   `json:"paidOrderCount"`
	PaidAmountMinor        *int64   `json:"paidAmountMinor"`
	RechargedCredits       *float64 `json:"rechargedCredits"`
	RedeemedCredits        *float64 `json:"redeemedCredits"`
	ConsumedCredits        *float64 `json:"consumedCredits"`
	RefundedCredits        *float64 `json:"refundedCredits"`
	NetConsumedCredits     *float64 `json:"netConsumedCredits"`
	PendingReservedCredits *float64 `json:"pendingReservedCredits"`
	ReviewCredits          *float64 `json:"reviewCredits"`
	SettledConsumedCredits *float64 `json:"settledConsumedCredits"`
}

type yunshuCommerceStats struct {
	Schema         int                                  `json:"schema"`
	Scope          string                               `json:"scope"`
	LedgerSourceID string                               `json:"ledgerSourceId"`
	AsOf           string                               `json:"asOf"`
	Currency       string                               `json:"currency"`
	CreditScale    int                                  `json:"creditScale"`
	BalanceCredits *float64                             `json:"balanceCredits"`
	SourceTotals   map[string]yunshuCommerceSourceTotal `json:"sourceTotals"`
}

func validYunshuCommerceCredits(value *float64) bool {
	return value != nil && !math.IsNaN(*value) && !math.IsInf(*value, 0) && *value >= 0 && *value <= 9007199254740991.0/100
}

func writeYunshuCommerceError(c *gin.Context, status int) {
	c.JSON(status, gin.H{"success": false, "code": "COMMERCE_STATS_UNAVAILABLE", "message": "Commerce statistics are unavailable"})
}

// GetYunshuCommerceStats projects one explicitly configured Node ledger. It
// never joins Node owners to gateway users or reads/writes a gateway database.
func GetYunshuCommerceStats(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	if os.Getenv("YUNSHU_VIDEO_MODE") != "1" {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Not found"})
		return
	}
	// Browser input cannot select a ledger, owner, path, URL or bridge operation.
	if c.Request.URL.RawQuery != "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Invalid request"})
		return
	}
	configBytes, err := readYunshuArtifactPrivateFile(os.Getenv("YUNSHU_OSS_BRIDGE_CONFIG"), 16<<10)
	var config yunshuArtifactBridgeConfig
	if err != nil || common.Unmarshal(configBytes, &config) != nil || !yunshuArtifactSource.MatchString(config.SourceID) || !yunshuArtifactSource.MatchString(config.CommerceSourceID) ||
		(config.BaseURL != "http://127.0.0.1:4182" && config.BaseURL != "http://127.0.0.1:4182/") {
		writeYunshuCommerceError(c, http.StatusServiceUnavailable)
		return
	}
	tokenBytes, err := readYunshuArtifactPrivateFile(config.TokenFile, 1024)
	token := strings.TrimSpace(string(tokenBytes))
	if err != nil || !yunshuArtifactToken.MatchString(token) {
		writeYunshuCommerceError(c, http.StatusServiceUnavailable)
		return
	}
	query := url.Values{"sourceId": {config.CommerceSourceID}}
	request, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, "http://127.0.0.1:4182/commerce/stats?"+query.Encode(), nil)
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
	const limit = 32 << 10
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	var result yunshuCommerceStats
	if err != nil || len(data) > limit || common.Unmarshal(data, &result) != nil || result.Schema != 1 || result.Scope != "all-time" ||
		result.LedgerSourceID != config.CommerceSourceID || result.Currency != "CNY" || result.CreditScale != 100 || !validYunshuCommerceCredits(result.BalanceCredits) || len(result.SourceTotals) != 3 {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	if _, err := time.Parse(time.RFC3339Nano, result.AsOf); err != nil {
		writeYunshuCommerceError(c, http.StatusBadGateway)
		return
	}
	for _, source := range []string{"web", "miniapp", "unknown"} {
		total, exists := result.SourceTotals[source]
		if !exists || total.PaidOrderCount == nil || *total.PaidOrderCount < 0 || *total.PaidOrderCount > 9007199254740991 ||
			total.PaidAmountMinor == nil || *total.PaidAmountMinor < 0 || *total.PaidAmountMinor > 9007199254740991 {
			writeYunshuCommerceError(c, http.StatusBadGateway)
			return
		}
		for _, value := range []*float64{total.RechargedCredits, total.RedeemedCredits, total.ConsumedCredits, total.RefundedCredits,
			total.NetConsumedCredits, total.PendingReservedCredits, total.ReviewCredits, total.SettledConsumedCredits} {
			if !validYunshuCommerceCredits(value) {
				writeYunshuCommerceError(c, http.StatusBadGateway)
				return
			}
		}
	}
	common.ApiSuccess(c, result)
}
