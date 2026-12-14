package router

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Exercise the real router, controllers and session/role authentication without
// starting a database. The storage boundary accepts only the two metadata reads;
// unexpected queries and every write are recorded and rejected.
type subscriptionMetadataStore struct {
	reads      []string
	unexpected []string
}

func (s *subscriptionMetadataStore) Connect(context.Context) (driver.Conn, error) { return s, nil }
func (s *subscriptionMetadataStore) Driver() driver.Driver                        { return s }
func (s *subscriptionMetadataStore) Open(string) (driver.Conn, error)             { return s, nil }
func (s *subscriptionMetadataStore) Close() error                                 { return nil }
func (s *subscriptionMetadataStore) Prepare(query string) (driver.Stmt, error) {
	s.unexpected = append(s.unexpected, query)
	return nil, fmt.Errorf("unexpected prepared statement")
}
func (s *subscriptionMetadataStore) Begin() (driver.Tx, error) {
	s.unexpected = append(s.unexpected, "BEGIN")
	return nil, fmt.Errorf("metadata reads must not start a transaction")
}
func (s *subscriptionMetadataStore) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	if strings.HasPrefix(query, "SELECT ") && (strings.Contains(query, `FROM "subscription_plans"`) || strings.Contains(query, `FROM "user_subscriptions"`)) {
		s.reads = append(s.reads, query)
		return subscriptionMetadataRows{}, nil
	}
	s.unexpected = append(s.unexpected, query)
	return nil, fmt.Errorf("unexpected metadata query")
}
func (s *subscriptionMetadataStore) ExecContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Result, error) {
	s.unexpected = append(s.unexpected, query)
	return nil, fmt.Errorf("metadata reads must not execute writes")
}

type subscriptionMetadataRows struct{}

func (subscriptionMetadataRows) Columns() []string         { return []string{"id"} }
func (subscriptionMetadataRows) Close() error              { return nil }
func (subscriptionMetadataRows) Next([]driver.Value) error { return io.EOF }

func setupYunshuSubscriptionReadRouter(t *testing.T) (*gin.Engine, map[string]string, *subscriptionMetadataStore) {
	t.Helper()
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	t.Setenv("YUNSHU_PAYMENT_CONFIG", "")
	t.Setenv("ECOMMERCE_WALLET_KEY", "")
	t.Setenv("ECOMMERCE_OTP_KEY", "")
	previousMode := gin.Mode()
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { gin.SetMode(previousMode) })

	previousRedis, previousRedisEnabled := common.RDB, common.RedisEnabled
	previousSecret, previousRateLimit := common.SessionSecret, common.GlobalApiRateLimitEnable
	previousDB := model.DB
	previousCompliance := *operation_setting.GetPaymentSetting()
	redisServer := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: redisServer.Addr()})
	common.RDB, common.RedisEnabled = client, true
	common.SessionSecret, common.GlobalApiRateLimitEnable = "synthetic_subscription_read_test_secret", false
	store := &subscriptionMetadataStore{}
	connection := sql.OpenDB(store)
	db, err := gorm.Open(postgres.New(postgres.Config{Conn: connection, PreferSimpleProtocol: true}), &gorm.Config{
		DisableAutomaticPing: true, Logger: logger.Default.LogMode(logger.Silent),
	})
	require.NoError(t, err)
	model.DB = db
	operation_setting.GetPaymentSetting().ComplianceConfirmed = true
	operation_setting.GetPaymentSetting().ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
	t.Cleanup(func() {
		model.DB = previousDB
		common.RDB, common.RedisEnabled = previousRedis, previousRedisEnabled
		common.SessionSecret, common.GlobalApiRateLimitEnable = previousSecret, previousRateLimit
		*operation_setting.GetPaymentSetting() = previousCompliance
		assert.NoError(t, connection.Close())
		assert.NoError(t, client.Close())
		assert.Empty(t, store.unexpected, "only read-only subscription metadata may reach storage")
	})

	tokens := make(map[string]string)
	for index, actor := range []struct {
		name string
		role int
	}{{"user", common.RoleCommonUser}, {"admin", common.RoleAdminUser}, {"root", common.RoleRootUser}} {
		id := 701 + index
		sid := "synthetic-subscription-session-" + actor.name
		user := model.UserBase{Id: id, Username: actor.name, Role: actor.role, Status: common.UserStatusEnabled,
			Group: "default", Setting: "{}", AuthVersion: 1, CacheSchema: 2}
		require.NoError(t, common.RedisHSetObj(fmt.Sprintf("user:%d", id), &user, time.Minute))
		session := struct {
			SID             string
			UserID          int
			Version         int64
			UserAuthVersion int64
			Status          string
			ExpiresAt       int64
			RevokedAt       int64
			CacheSchema     int
		}{sid, id, 1, 1, model.UserSessionStatusActive, time.Now().Add(time.Hour).Unix(), 0, 1}
		cacheKey := "auth:session:" + common.GenerateHMACWithKey([]byte("user-session-cache-v1:"+common.SessionSecret), sid)
		require.NoError(t, common.RedisHSetObj(cacheKey, &session, time.Minute))
		tokens[actor.name], _, err = service.IssueAccessToken(service.AuthIdentity{
			UserID: id, SessionID: sid, UserAuthVersion: 1, SessionVersion: 1,
		})
		require.NoError(t, err)
	}
	router := gin.New()
	SetYunshuVideoRouter(router)
	SetApiRouter(router)
	return router, tokens, store
}

func subscriptionReadRequest(router http.Handler, method, route, token string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, route, nil)
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func TestYunshuSubscriptionMetadataReadsRetainAuthentication(t *testing.T) {
	router, tokens, store := setupYunshuSubscriptionReadRouter(t)
	for _, endpoint := range []struct {
		path    string
		minRole string
	}{
		{"/api/subscription/plans", "user"},
		{"/api/subscription/self", "user"},
		// These two calls feed the native common usage-log billing-source icons.
		{"/api/subscription/admin/plans", "admin"},
		{"/api/subscription/admin/users/701/subscriptions", "admin"},
		{"/api/option/", "root"},
	} {
		t.Run(endpoint.path, func(t *testing.T) {
			response := subscriptionReadRequest(router, http.MethodGet, endpoint.path, "")
			assert.Equal(t, http.StatusUnauthorized, response.Code, response.Body.String())
			assert.NotContains(t, response.Body.String(), "FEATURE_DISABLED")
			for _, actor := range []string{"user", "admin", "root"} {
				t.Run(actor, func(t *testing.T) {
					response := subscriptionReadRequest(router, http.MethodGet, endpoint.path, tokens[actor])
					forbidden := actor == "user" && endpoint.minRole != "user" || actor == "admin" && endpoint.minRole == "root"
					if forbidden {
						assert.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
					} else {
						assert.Equal(t, http.StatusOK, response.Code, response.Body.String())
						assert.Contains(t, response.Body.String(), `"success":true`)
					}
					assert.NotContains(t, response.Body.String(), "FEATURE_DISABLED")
				})
			}
		})
	}
	assert.NotEmpty(t, store.reads, "real metadata handlers must execute their SELECTs")
}

func TestYunshuSubscriptionLegacyTransactionsRemainDisabled(t *testing.T) {
	router, tokens, store := setupYunshuSubscriptionReadRouter(t)
	for _, endpoint := range []struct{ method, path string }{
		{http.MethodPut, "/api/subscription/self/preference"},
		{http.MethodPost, "/api/subscription/balance/pay"},
		{http.MethodPost, "/api/subscription/epay/pay"},
		{http.MethodPost, "/api/subscription/stripe/pay"},
		{http.MethodPost, "/api/subscription/creem/pay"},
		{http.MethodPost, "/api/subscription/waffo-pancake/pay"},
		{http.MethodPost, "/api/subscription/admin/plans"},
		{http.MethodPut, "/api/subscription/admin/plans/1"},
		{http.MethodPatch, "/api/subscription/admin/plans/1"},
		{http.MethodPost, "/api/subscription/admin/bind"},
		{http.MethodPost, "/api/subscription/admin/plans/1/subscriptions/reset"},
		{http.MethodPost, "/api/subscription/admin/users/701/subscriptions"},
		{http.MethodPost, "/api/subscription/admin/users/701/subscriptions/reset"},
		{http.MethodPost, "/api/subscription/admin/user_subscriptions/1/invalidate"},
		{http.MethodDelete, "/api/subscription/admin/user_subscriptions/1"},
		// GET callbacks can settle transactions: being a GET is not sufficient.
		{http.MethodGet, "/api/subscription/epay/notify"},
		{http.MethodPost, "/api/subscription/epay/notify"},
		{http.MethodGet, "/api/subscription/epay/return"},
		{http.MethodPost, "/api/subscription/epay/return"},
		{http.MethodPost, "/api/user/pay"},
		{http.MethodPost, "/api/user/topup"},
		{http.MethodGet, "/api/user/epay/notify"},
		{http.MethodPost, "/api/stripe/webhook"},
		{http.MethodGet, "/api/subscription/admin/plans/1/unknown"},
		{http.MethodGet, "/api/subscription/balance/pay"},
		{http.MethodHead, "/api/subscription/plans"},
	} {
		t.Run(endpoint.method+" "+endpoint.path, func(t *testing.T) {
			for _, token := range []string{"", tokens["root"]} {
				response := subscriptionReadRequest(router, endpoint.method, endpoint.path, token)
				assert.Equal(t, http.StatusNotFound, response.Code, response.Body.String())
				assert.Contains(t, response.Body.String(), `"code":"FEATURE_DISABLED"`)
				assert.Contains(t, response.Body.String(), "创作工作台")
				assert.NotContains(t, response.Body.String(), "Payments are disabled for Yunshu Video")
			}
		})
	}
	assert.Empty(t, store.reads, "disabled operations must never reach payment or subscription handlers")
}
