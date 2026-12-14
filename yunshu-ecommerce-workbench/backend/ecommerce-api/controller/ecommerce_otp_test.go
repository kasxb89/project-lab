package controller

import (
	"crypto/tls"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const ecommerceOTPTestKey = "synthetic-ecommerce-delivery-key-000001"
const ecommerceOTPTestBody = `{"channel":"phone","destination":"+8613800138000","code":"001234","expiresIn":300,"purpose":"sign-in"}`

func TestEcommerceOTPDeliversOnlySuppliedCodeAndPurpose(t *testing.T) {
	for _, purpose := range []string{"sign-in", "link-account"} {
		t.Run(purpose, func(t *testing.T) {
			router := gin.New()
			calls := 0
			require.NoError(t, setEcommerceOTPRoutes(router, ecommerceOTPTestKey, func(phone, code string) error {
				calls++
				assert.Equal(t, "+8613800138000", phone)
				assert.Equal(t, "001234", code)
				return nil
			}))
			request := httptest.NewRequest(http.MethodPost, "/api/yunshu-video/otp/send", strings.NewReader(strings.Replace(ecommerceOTPTestBody, "sign-in", purpose, 1)))
			request.RemoteAddr = "127.0.0.1:4000"
			request.Header.Set("Authorization", "Bearer "+ecommerceOTPTestKey)
			request.Header.Set("Content-Type", "application/json; charset=utf-8")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			require.Equal(t, http.StatusOK, response.Code)
			assert.JSONEq(t, `{"ok":true}`, response.Body.String())
			assert.Equal(t, "no-store", response.Header().Get("Cache-Control"))
			assert.Equal(t, 1, calls)
		})
	}
}

func TestEcommerceOTPTransportAndAuthenticationRejectBeforeSending(t *testing.T) {
	origin, emptyOrigin := "https://studio.example", ""
	for _, test := range []struct {
		name   string
		remote string
		auth   string
		origin *string
		tls    bool
		status int
	}{
		{name: "missing credential", remote: "127.0.0.1:4000", status: 401},
		{name: "wrong credential", remote: "127.0.0.1:4000", auth: "Bearer wrong", status: 401},
		{name: "browser origin", remote: "127.0.0.1:4000", auth: "Bearer " + ecommerceOTPTestKey, origin: &origin, status: 403},
		{name: "empty origin header", remote: "127.0.0.1:4000", auth: "Bearer " + ecommerceOTPTestKey, origin: &emptyOrigin, status: 403},
		{name: "untrusted HTTP peer", remote: "192.0.2.1:4000", auth: "Bearer " + ecommerceOTPTestKey, status: 403},
		{name: "malformed peer", remote: "127.0.0.1", auth: "Bearer " + ecommerceOTPTestKey, status: 403},
		{name: "forwarded TLS is not proof", remote: "192.0.2.1:4000", auth: "Bearer " + ecommerceOTPTestKey, status: 403},
		{name: "IPv6 loopback", remote: "[::1]:4000", auth: "Bearer " + ecommerceOTPTestKey, status: 200},
		{name: "actual cross-server TLS", remote: "192.0.2.1:4000", auth: "Bearer " + ecommerceOTPTestKey, tls: true, status: 200},
	} {
		t.Run(test.name, func(t *testing.T) {
			router := gin.New()
			calls := 0
			require.NoError(t, setEcommerceOTPRoutes(router, ecommerceOTPTestKey, func(string, string) error { calls++; return nil }))
			request := httptest.NewRequest(http.MethodPost, "/api/yunshu-video/otp/send", strings.NewReader(ecommerceOTPTestBody))
			request.RemoteAddr = test.remote
			request.Header.Set("Authorization", test.auth)
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("X-Forwarded-Proto", "https")
			if test.origin != nil {
				request.Header.Set("Origin", *test.origin)
			}
			if test.tls {
				request.TLS = &tls.ConnectionState{}
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assert.Equal(t, test.status, response.Code)
			if test.status == 200 {
				assert.Equal(t, 1, calls)
			} else {
				assert.Zero(t, calls)
				assert.NotContains(t, response.Body.String(), ecommerceOTPTestKey)
				assert.NotContains(t, response.Body.String(), "001234")
			}
		})
	}
}

func TestEcommerceOTPRejectsInvalidInputBeforeSending(t *testing.T) {
	for _, test := range []struct {
		name string
		body string
	}{
		{name: "email is not SMS", body: strings.Replace(ecommerceOTPTestBody, `"phone"`, `"email"`, 1)},
		{name: "number missing country", body: strings.Replace(ecommerceOTPTestBody, "+8613800138000", "13800138000", 1)},
		{name: "foreign number", body: strings.Replace(ecommerceOTPTestBody, "+8613800138000", "+12025550123", 1)},
		{name: "code must preserve six numeric characters", body: strings.Replace(ecommerceOTPTestBody, `"001234"`, `1234`, 1)},
		{name: "code cannot inject template", body: strings.Replace(ecommerceOTPTestBody, "001234", "12x456", 1)},
		{name: "wrong expiry", body: strings.Replace(ecommerceOTPTestBody, "300", "301", 1)},
		{name: "missing purpose", body: strings.Replace(ecommerceOTPTestBody, `,"purpose":"sign-in"`, "", 1)},
		{name: "unsupported purpose", body: strings.Replace(ecommerceOTPTestBody, "sign-in", "reset-password", 1)},
		{name: "unknown field", body: strings.TrimSuffix(ecommerceOTPTestBody, "}") + `,"template":"forged"}`},
		{name: "null", body: "null"},
		{name: "second JSON document", body: ecommerceOTPTestBody + "{}"},
	} {
		t.Run(test.name, func(t *testing.T) {
			router := gin.New()
			require.NoError(t, setEcommerceOTPRoutes(router, ecommerceOTPTestKey, func(string, string) error { t.Fatal("invalid input reached SMS provider"); return nil }))
			request := httptest.NewRequest(http.MethodPost, "/api/yunshu-video/otp/send", strings.NewReader(test.body))
			request.RemoteAddr = "127.0.0.1:4000"
			request.Header.Set("Authorization", "Bearer "+ecommerceOTPTestKey)
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assert.Equal(t, http.StatusBadRequest, response.Code)
		})
	}
}

func TestEcommerceOTPBodyLimitAndSupplierFailure(t *testing.T) {
	for _, test := range []struct {
		name        string
		body        string
		contentType string
		status      int
		calls       int
	}{
		{name: "bounded body", body: ecommerceOTPTestBody + strings.Repeat(" ", 4096), contentType: "application/json", status: 413},
		{name: "JSON required", body: ecommerceOTPTestBody, contentType: "text/plain", status: 415},
		{name: "supplier failure is fixed and never retried", body: ecommerceOTPTestBody, contentType: "application/json", status: 503, calls: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			router := gin.New()
			calls := 0
			require.NoError(t, setEcommerceOTPRoutes(router, ecommerceOTPTestKey, func(string, string) error {
				calls++
				return errors.New("private-provider-credential 001234 +8613800138000")
			}))
			request := httptest.NewRequest(http.MethodPost, "/api/yunshu-video/otp/send", strings.NewReader(test.body))
			request.RemoteAddr = "127.0.0.1:4000"
			request.Header.Set("Authorization", "Bearer "+ecommerceOTPTestKey)
			request.Header.Set("Content-Type", test.contentType)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assert.Equal(t, test.status, response.Code)
			assert.Equal(t, test.calls, calls)
			assert.NotContains(t, response.Body.String(), "private-provider")
			assert.NotContains(t, response.Body.String(), "001234")
			assert.NotContains(t, response.Body.String(), "+8613800138000")
		})
	}
}

func TestEcommerceOTPConfigurationIsOptIn(t *testing.T) {
	t.Setenv("ECOMMERCE_OTP_KEY", "")
	router := gin.New()
	require.NoError(t, SetEcommerceOTPRoutes(router))
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/yunshu-video/otp/send", strings.NewReader(ecommerceOTPTestBody)))
	assert.Equal(t, http.StatusNotFound, response.Code)
	for _, key := range []string{"short", strings.Repeat("a", 257), strings.Repeat("a", 32) + "\n"} {
		t.Setenv("ECOMMERCE_OTP_KEY", key)
		err := SetEcommerceOTPRoutes(gin.New())
		require.Error(t, err)
		assert.NotContains(t, err.Error(), key)
	}
	assert.Error(t, setEcommerceOTPRoutes(gin.New(), ecommerceOTPTestKey, nil))
}
