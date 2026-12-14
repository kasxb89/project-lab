package controller

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestWorkbenchControlProxyProjection(t *testing.T) {
	const key = "synthetic-private-workbench-service-key-32"
	seen := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen++
		assert.Equal(t, "Bearer "+key, r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("Origin"))
		assert.Equal(t, "/api/internal/workbench/tasks", r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		_, err := w.Write([]byte(`{"schema":1,"source":"yunshu-workbench","page":1,"pageSize":20,"total":1,"apiKey":"do-not-leak","items":[{"id":"10000000-0000-4000-8000-000000000001","ownerId":"owner-one","collection":"creativeJobs","tool":"video","status":"running","apiKey":"do-not-leak","checkpoint":{"secret":"do-not-leak"}}]}`))
		require.NoError(t, err)
	}))
	defer upstream.Close()
	t.Setenv("ECOMMERCE_WORKBENCH_INTERNAL_URL", upstream.URL)
	t.Setenv("ECOMMERCE_WALLET_KEY", key)
	router := gin.New()
	router.GET("/tasks", GetWorkbenchTasks)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tasks?page=1&pageSize=20", nil))
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Contains(t, w.Body.String(), "owner-one")
	assert.NotContains(t, w.Body.String(), "do-not-leak")
	assert.NotContains(t, w.Body.String(), "checkpoint")
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/tasks?ownerId=another-owner", nil))
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Equal(t, 1, seen)
}
func TestWorkbenchControlRejectsInvalidMutationBeforeCallingService(t *testing.T) {
	router := gin.New()
	router.POST("/tasks/:id/cancel", CancelWorkbenchTask)
	router.PUT("/concurrency", SaveWorkbenchConcurrency)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/tasks/invalid/cancel", nil))
	assert.Equal(t, http.StatusBadRequest, w.Code)
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodPut, "/concurrency", nil))
	assert.Equal(t, http.StatusBadRequest, w.Code)
}

func TestWorkbenchPhoneIdentityPrivateSearch(t *testing.T) {
	const key = "synthetic-identity-service-key-over-32-bytes"
	const owner = "user_10000000-0000-4000-8000-000000000001"
	for _, test := range []struct {
		name, keyword, response, want string
		status                        int
		wantError                     bool
	}{
		{name: "national phone", keyword: "13800000001", response: `{"schema":1,"source":"yunshu-workbench","found":true,"ownerId":"` + owner + `","channel":"phone","masked":"+86138****0001"}`, want: owner},
		{name: "formatted E164", keyword: " +86 (138) 0000-0001 ", response: `{"schema":1,"source":"yunshu-workbench","found":false}`},
		{name: "wrong masked identity", keyword: "13800000001", response: `{"schema":1,"source":"yunshu-workbench","found":true,"ownerId":"` + owner + `","channel":"phone","masked":"+86138****0002"}`, wantError: true},
		{name: "native root is not a workspace owner", keyword: "13800000001", response: `{"schema":1,"source":"yunshu-workbench","found":true,"ownerId":"root","channel":"phone","masked":"+86138****0001"}`, wantError: true},
		{name: "not found cannot contain an owner", keyword: "13800000001", response: `{"schema":1,"source":"yunshu-workbench","found":false,"ownerId":"` + owner + `"}`, wantError: true},
		{name: "missing found", keyword: "13800000001", response: `{"schema":1,"source":"yunshu-workbench"}`, wantError: true},
		{name: "wrong service", keyword: "13800000001", response: `{"schema":1,"source":"another-workbench","found":false}`, wantError: true},
		{name: "private service unavailable", keyword: "13800000001", status: http.StatusServiceUnavailable, wantError: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			seen := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				seen++
				assert.Equal(t, http.MethodPost, r.Method)
				assert.Equal(t, "/api/internal/workbench/identity-lookup", r.URL.Path)
				assert.Empty(t, r.URL.RawQuery)
				assert.Equal(t, "Bearer "+key, r.Header.Get("Authorization"))
				assert.Empty(t, r.Header.Get("Origin"))
				body, err := io.ReadAll(r.Body)
				require.NoError(t, err)
				var request map[string]string
				require.NoError(t, common.Unmarshal(body, &request))
				assert.Equal(t, map[string]string{"channel": "phone", "destination": "+8613800000001"}, request)
				if test.status != 0 {
					w.WriteHeader(test.status)
				}
				_, err = w.Write([]byte(test.response))
				require.NoError(t, err)
			}))
			defer upstream.Close()
			t.Setenv("ECOMMERCE_WORKBENCH_INTERNAL_URL", upstream.URL)
			t.Setenv("ECOMMERCE_WALLET_KEY", key)
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodGet, "/api/user/search", nil)
			got, err := workbenchPhoneSearchOwner(c, test.keyword)
			assert.Equal(t, test.wantError, err != nil)
			assert.Equal(t, test.want, got)
			assert.Equal(t, 1, seen)
		})
	}
	t.Run("ordinary keywords do not query identities", func(t *testing.T) {
		t.Setenv("ECOMMERCE_WALLET_KEY", key)
		t.Setenv("ECOMMERCE_WORKBENCH_INTERNAL_URL", "http://external.invalid")
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodGet, "/api/user/search", nil)
		for _, keyword := range []string{"root", "138****0001", "1380000000", "+86138****0001"} {
			owner, err := workbenchPhoneSearchOwner(c, keyword)
			assert.NoError(t, err)
			assert.Empty(t, owner)
		}
		_, err := workbenchPhoneSearchOwner(c, "13800000001")
		assert.Error(t, err, "non-TLS off-host control URLs must not receive phone queries")
		w := httptest.NewRecorder()
		c, _ = gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/user/search?keyword=13800000001", nil)
		SearchUsers(c)
		assert.Equal(t, http.StatusServiceUnavailable, w.Code, "a failed identity lookup cannot be reported as an empty user list")
		assert.NotContains(t, w.Body.String(), "13800000001")
		t.Setenv("ECOMMERCE_WALLET_KEY", "")
		owner, err := workbenchPhoneSearchOwner(c, "13800000001")
		assert.NoError(t, err)
		assert.Empty(t, owner, "other products without this wallet integration retain native search")
	})
}
