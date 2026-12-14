package controller

import (
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func yunshuCommerceTestBody(t *testing.T) string {
	t.Helper()
	totals := map[string]any{}
	for _, source := range []string{"web", "miniapp", "unknown"} {
		totals[source] = map[string]any{"paidOrderCount": 1, "paidAmountMinor": 100, "rechargedCredits": 2,
			"redeemedCredits": 0, "consumedCredits": 1, "refundedCredits": 0.5, "netConsumedCredits": 0.5,
			"pendingReservedCredits": 0, "reviewCredits": 0, "settledConsumedCredits": 0.5, "ownerId": "secret-owner"}
	}
	data, err := common.Marshal(map[string]any{"schema": 1, "scope": "all-time", "ledgerSourceId": "local", "asOf": "2026-10-27T00:00:00Z",
		"currency": "CNY", "creditScale": 100, "balanceCredits": 4.5, "sourceTotals": totals, "token": "private-token", "path": "/private/source"})
	require.NoError(t, err)
	return string(data)
}

func yunshuCommerceTestRouter(authenticated bool) *gin.Engine {
	router := gin.New()
	group := router.Group("/api/yunshu-video/commerce-stats", middleware.DisableCache())
	if authenticated {
		group.Use(middleware.AdminAuth(), middleware.RequirePermission(authz.OperationsRead))
	}
	group.GET("", GetYunshuCommerceStats)
	group.GET("/records", GetYunshuCommerceRecords)
	return router
}

func configureYunshuCommerceTest(t *testing.T, respond func(*http.Request) (int, string)) string {
	t.Helper()
	path := configureYunshuArtifactTest(t, respond)
	data, err := os.ReadFile(path)
	require.NoError(t, err)
	var config yunshuArtifactBridgeConfig
	require.NoError(t, common.Unmarshal(data, &config))
	// Artifact redirects may use another source. Financial reporting always
	// selects its explicitly configured authority, never an implicit fallback.
	config.SourceID, config.CommerceSourceID = "lan", "local"
	data, err = common.Marshal(config)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(path, data, 0600))
	return path
}

func TestYunshuCommerceStatsFixedLedgerAndProjection(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	calls := 0
	configureYunshuCommerceTest(t, func(request *http.Request) (int, string) {
		calls++
		require.Equal(t, http.MethodGet, request.Method)
		require.Equal(t, "/commerce/stats", request.URL.Path)
		require.Equal(t, "sourceId=local", request.URL.RawQuery)
		require.Empty(t, request.Header.Get("Cookie"))
		return 200, yunshuCommerceTestBody(t)
	})
	router := yunshuCommerceTestRouter(false)
	response := auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", "browser-secret")
	require.Equal(t, 200, response.Code)
	require.Contains(t, response.Body.String(), `"paidAmountMinor":100`)
	require.Contains(t, response.Body.String(), `"unknown"`)
	require.Equal(t, "private, no-store", response.Header().Get("Cache-Control"))
	for _, secret := range []string{"secret-owner", "private-token", "/private/source", "browser-secret"} {
		require.NotContains(t, response.Body.String(), secret)
	}
	for _, query := range []string{"sourceId=lan", "ownerId=other", "url=http://evil.test", "from=0", "sourceId=local&sourceId=lan", "sourceId=%zz"} {
		response = auditRequest(router, "GET", "/api/yunshu-video/commerce-stats?"+query, "")
		require.Equal(t, 400, response.Code)
	}
	require.Equal(t, 1, calls)
}

func TestYunshuCommerceStatsRejectMissingInvalidOrUnavailableFacts(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	status, body := 200, yunshuCommerceTestBody(t)
	configPath := configureYunshuCommerceTest(t, func(*http.Request) (int, string) { return status, body })
	router := yunshuCommerceTestRouter(false)
	valid := body
	for _, malformed := range []string{
		`{}`, strings.ReplaceAll(valid, `"paidAmountMinor":100`, `"paidAmountMinor":null`),
		strings.ReplaceAll(valid, `"consumedCredits":1`, `"consumedCredits":-1`),
		strings.ReplaceAll(valid, `"ledgerSourceId":"local"`, `"ledgerSourceId":"lan"`),
		strings.ReplaceAll(valid, `"unknown":`, `"other":`), strings.Repeat("x", 32<<10+1),
	} {
		body = malformed
		response := auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", "")
		require.Equal(t, 502, response.Code)
		require.Contains(t, response.Body.String(), "COMMERCE_STATS_UNAVAILABLE")
		require.NotContains(t, response.Body.String(), "balanceCredits")
	}
	status, body = 500, "upstream-secret /private/source"
	response := auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", "")
	require.Equal(t, 502, response.Code)
	require.NotContains(t, response.Body.String(), "upstream-secret")
	config, err := os.ReadFile(configPath)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(configPath, []byte(strings.ReplaceAll(string(config), `,"commerceSourceId":"local"`, "")), 0600))
	response = auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", "")
	require.Equal(t, 503, response.Code, "an archive source must not implicitly become the financial authority")
	require.NoError(t, os.WriteFile(configPath, []byte(strings.ReplaceAll(string(config), "127.0.0.1:4182", "evil.test:4182")), 0600))
	response = auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", "")
	require.Equal(t, 503, response.Code)
	t.Setenv("YUNSHU_OSS_BRIDGE_CONFIG", "")
	response = auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", "")
	require.Equal(t, 503, response.Code)
}

func TestYunshuCommerceStatsRequiresOperationsBrowserSession(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	admin, _ := setupAccessTokenAudit(t)
	_, session := createAccessTokenTestSession(t, admin.Id, "commerce-admin")
	require.NoError(t, authz.SetUserPermissions(admin.Id, authz.PermissionsMap{"operations": {"read": true}}))
	configureYunshuCommerceTest(t, func(*http.Request) (int, string) { return 200, yunshuCommerceTestBody(t) })
	router := yunshuCommerceTestRouter(true)
	response := auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", session)
	require.Equal(t, 200, response.Code)
	pat, _ := createScopedAccessToken(t, admin.Id, time.Now().Add(time.Hour).Unix(), "profile:read")
	response = auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", pat)
	require.Equal(t, 403, response.Code)
	require.Contains(t, response.Body.String(), "AUTH_SESSION_REQUIRED")
	require.NoError(t, authz.SetUserPermissions(admin.Id, authz.PermissionsMap{"operations": {"read": false}}))
	response = auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", session)
	require.Equal(t, 403, response.Code)
	root := &model.User{Username: "commerce-root", Password: "placeholder", Role: common.RoleRootUser, Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "commerce-root"}
	require.NoError(t, model.DB.Create(root).Error)
	_, rootSession := createAccessTokenTestSession(t, root.Id, "commerce-root-session")
	require.Equal(t, 200, auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", rootSession).Code)
	ordinary := &model.User{Username: "commerce-user", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "commerce-user"}
	require.NoError(t, model.DB.Create(ordinary).Error)
	_, ordinarySession := createAccessTokenTestSession(t, ordinary.Id, "commerce-user-session")
	require.Equal(t, 403, auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", ordinarySession).Code)
	require.Equal(t, 401, auditRequest(router, "GET", "/api/yunshu-video/commerce-stats", "").Code)
}

func TestYunshuCommerceStatsHiddenOutsideProductMode(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "0")
	response := auditRequest(yunshuCommerceTestRouter(false), "GET", "/api/yunshu-video/commerce-stats", "")
	require.Equal(t, 404, response.Code)
}

func yunshuCommerceRecordsFixture() map[string]any {
	return map[string]any{
		"schema": 1, "ledgerSourceId": "local", "asOf": "2026-10-27T00:00:00Z", "currency": "CNY", "creditScale": 100,
		"kind": "orders", "filters": map[string]any{"clientSource": "all", "status": "all", "search": ""},
		"page": 1, "pageSize": 20, "total": 1,
		"summary":      map[string]any{"paidOrderCount": 1, "paidAmountMinor": 1234, "rechargedCredits": 0, "redeemedCredits": 0, "consumedCredits": 0, "refundedCredits": 0, "netConsumedCredits": 0},
		"items":        []any{map[string]any{"id": "order-web", "ownerId": "local", "clientSource": "web", "status": "paid", "amountMinor": 1234, "currency": "CNY", "paymentMethod": "wechat_native", "offerName": "Test recharge", "credits": 12340, "createdAt": "2026-10-27T00:00:00Z", "updatedAt": "2026-10-27T00:01:00Z", "paidAt": "2026-10-27T00:01:00Z", "payment": map[string]any{"url": "https://private.example/checkout"}, "providerPaymentId": "private-payment-ref"}},
		"privateToken": "private-token",
	}
}

func TestYunshuCommerceRecordsPreservesClientAndProjectsOnlyPublicFields(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	fixture := yunshuCommerceRecordsFixture()
	fixture["filters"].(map[string]any)["clientSource"] = "web"
	configureYunshuCommerceTest(t, func(request *http.Request) (int, string) {
		assert.Equal(t, "/commerce/records", request.URL.Path)
		assert.Equal(t, "local", request.URL.Query().Get("sourceId"))
		assert.Equal(t, "web", request.URL.Query().Get("clientSource"))
		assert.Empty(t, request.Header.Get("Cookie"))
		assert.NotContains(t, request.Header.Get("Authorization"), "browser-secret")
		data, err := common.Marshal(fixture)
		require.NoError(t, err)
		return 200, string(data)
	})
	response := auditRequest(yunshuCommerceTestRouter(false), "GET", "/api/yunshu-video/commerce-stats/records?clientSource=web", "browser-secret")
	assert.Equal(t, 200, response.Code)
	assert.Contains(t, response.Body.String(), `"clientSource":"web"`, "using WeChat Pay on Web must remain attributed to Web")
	assert.Contains(t, response.Body.String(), `"paymentMethod":"wechat_native"`)
	assert.Equal(t, "private, no-store", response.Header().Get("Cache-Control"))
	for _, private := range []string{"private-token", "private-payment-ref", "private.example", "browser-secret", `"payment":`} {
		assert.NotContains(t, response.Body.String(), private)
	}
}

func TestYunshuCommerceRecordsRejectsInvalidQueriesBeforeReadingBridge(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	calls := 0
	configureYunshuCommerceTest(t, func(*http.Request) (int, string) { calls++; return 500, "unexpected bridge request" })
	for _, query := range []string{"sourceId=lan", "ownerId=other", "url=http://evil.test", "clientSource=web&clientSource=miniapp", "clientSource=wechat", "kind=payments", "kind=ledger&status=paid", "status=refund", "page=0", "page=01", "page=1000001", "pageSize=101", "pageSize=1.5", "from=-1", "from=4102444800001", "from=2&to=1", "from=%zz", "search=%00", "search=" + strings.Repeat("x", 129), "search=" + strings.Repeat("😀", 65)} {
		t.Run(query, func(t *testing.T) {
			response := auditRequest(yunshuCommerceTestRouter(false), "GET", "/api/yunshu-video/commerce-stats/records?"+query, "")
			assert.Equal(t, 400, response.Code)
		})
	}
	assert.Zero(t, calls)
}

func TestYunshuCommerceRecordsRejectsMismatchedOrAmbiguousFacts(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	var fixture map[string]any
	configureYunshuCommerceTest(t, func(*http.Request) (int, string) {
		data, err := common.Marshal(fixture)
		require.NoError(t, err)
		return 200, string(data)
	})
	for name, mutate := range map[string]func(map[string]any){
		"different authority":      func(value map[string]any) { value["ledgerSourceId"] = "lan" },
		"different source":         func(value map[string]any) { value["items"].([]any)[0].(map[string]any)["clientSource"] = "miniapp" },
		"missing mandatory cents":  func(value map[string]any) { delete(value["items"].([]any)[0].(map[string]any), "amountMinor") },
		"missing paid credits":     func(value map[string]any) { delete(value["items"].([]any)[0].(map[string]any), "credits") },
		"fractional cents":         func(value map[string]any) { value["items"].([]any)[0].(map[string]any)["amountMinor"] = 12.5 },
		"wrong currency":           func(value map[string]any) { value["items"].([]any)[0].(map[string]any)["currency"] = "USD" },
		"missing items":            func(value map[string]any) { delete(value, "items") },
		"missing summary":          func(value map[string]any) { delete(value, "summary") },
		"wrong pagination":         func(value map[string]any) { value["pageSize"] = 100 },
		"wrong source filter echo": func(value map[string]any) { value["filters"].(map[string]any)["clientSource"] = "all" },
		"unsafe owner": func(value map[string]any) {
			value["items"].([]any)[0].(map[string]any)["ownerId"] = "https://private.example/token"
		},
		"invalid time": func(value map[string]any) { value["items"].([]any)[0].(map[string]any)["createdAt"] = "yesterday" },
		"unexpected payment field": func(value map[string]any) {
			value["items"].([]any)[0].(map[string]any)["paymentMethod"] = "https://private.example"
		},
	} {
		t.Run(name, func(t *testing.T) {
			fixture = yunshuCommerceRecordsFixture()
			fixture["filters"].(map[string]any)["clientSource"] = "web"
			mutate(fixture)
			response := auditRequest(yunshuCommerceTestRouter(false), "GET", "/api/yunshu-video/commerce-stats/records?clientSource=web", "")
			assert.Equal(t, 502, response.Code)
			assert.NotContains(t, response.Body.String(), "order-web")
		})
	}
}

func TestYunshuCommerceRecordsSupportsHistoricalLedgerAndWindowedRefunds(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	fixture := yunshuCommerceRecordsFixture()
	fixture["kind"] = "ledger"
	fixture["filters"] = map[string]any{"clientSource": "unknown", "status": "refund", "search": "local", "from": 1793059200000, "to": 1793062800000}
	fixture["summary"] = map[string]any{"paidOrderCount": 0, "paidAmountMinor": 0, "rechargedCredits": 0, "redeemedCredits": 0, "consumedCredits": 0, "refundedCredits": 0.5, "netConsumedCredits": -0.5}
	fixture["items"] = []any{map[string]any{"id": "refund-1", "ownerId": "local", "clientSource": "unknown", "entryType": "refund", "deltaCredits": 0.5, "createdAt": "2026-10-27T00:00:00Z", "taskId": "task-1", "secret": "hidden"}}
	configureYunshuCommerceTest(t, func(request *http.Request) (int, string) {
		assert.Equal(t, "unknown", request.URL.Query().Get("clientSource"))
		assert.Equal(t, "local", request.URL.Query().Get("search"))
		data, err := common.Marshal(fixture)
		require.NoError(t, err)
		return 200, string(data)
	})
	response := auditRequest(yunshuCommerceTestRouter(false), "GET", "/api/yunshu-video/commerce-stats/records?kind=ledger&clientSource=unknown&status=refund&search=local&from=1793059200000&to=1793062800000", "")
	assert.Equal(t, 200, response.Code)
	assert.Contains(t, response.Body.String(), `"netConsumedCredits":-0.5`)
	assert.Contains(t, response.Body.String(), `"clientSource":"unknown"`)
	assert.NotContains(t, response.Body.String(), "hidden")
}

func TestYunshuCommerceRecordsRequiresOperationsBrowserSession(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	admin, _ := setupAccessTokenAudit(t)
	_, session := createAccessTokenTestSession(t, admin.Id, "records-admin")
	require.NoError(t, authz.SetUserPermissions(admin.Id, authz.PermissionsMap{"operations": {"read": true}}))
	configureYunshuCommerceTest(t, func(*http.Request) (int, string) {
		data, err := common.Marshal(yunshuCommerceRecordsFixture())
		require.NoError(t, err)
		return 200, string(data)
	})
	router := yunshuCommerceTestRouter(true)
	const path = "/api/yunshu-video/commerce-stats/records"
	assert.Equal(t, 200, auditRequest(router, "GET", path, session).Code)
	pat, _ := createScopedAccessToken(t, admin.Id, time.Now().Add(time.Hour).Unix(), "profile:read")
	assert.Equal(t, 403, auditRequest(router, "GET", path, pat).Code)
	require.NoError(t, authz.SetUserPermissions(admin.Id, authz.PermissionsMap{"operations": {"read": false}}))
	assert.Equal(t, 403, auditRequest(router, "GET", path, session).Code)
	assert.Equal(t, 401, auditRequest(router, "GET", path, "").Code)
	t.Setenv("YUNSHU_VIDEO_MODE", "0")
	assert.Equal(t, 404, auditRequest(yunshuCommerceTestRouter(false), "GET", path, "").Code)
}
