package controller

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type yunshuArtifactTestTransport func(*http.Request) (*http.Response, error)

func (transport yunshuArtifactTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func configureYunshuArtifactTest(t *testing.T, respond func(*http.Request) (int, string)) string {
	t.Helper()
	dir := t.TempDir()
	token := strings.Repeat("service-test-token_", 3)
	tokenPath := filepath.Join(dir, "service.token")
	require.NoError(t, os.WriteFile(tokenPath, []byte(token), 0600))
	configPath := filepath.Join(dir, "bridge.json")
	config, err := common.Marshal(yunshuArtifactBridgeConfig{BaseURL: "http://127.0.0.1:4182", TokenFile: tokenPath, SourceID: "local"})
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(configPath, config, 0600))
	t.Setenv("YUNSHU_OSS_BRIDGE_CONFIG", configPath)
	original := yunshuArtifactHTTPClient
	yunshuArtifactHTTPClient = &http.Client{Transport: yunshuArtifactTestTransport(func(request *http.Request) (*http.Response, error) {
		require.Equal(t, "http://127.0.0.1:4182", request.URL.Scheme+"://"+request.URL.Host)
		require.Equal(t, "Bearer "+token, request.Header.Get("Authorization"))
		status, body := respond(request)
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
	}), CheckRedirect: original.CheckRedirect}
	t.Cleanup(func() { yunshuArtifactHTTPClient = original })
	return configPath
}

func yunshuArtifactTestRouter(authenticated bool) *gin.Engine {
	router := gin.New()
	group := router.Group("/api/yunshu-video/artifacts")
	if authenticated {
		group.Use(middleware.DisableCache(), middleware.RootAuth())
	}
	group.GET("", GetYunshuArtifacts)
	group.GET("/:id/link", GetYunshuArtifactLink)
	return router
}

func TestYunshuArtifactsRequireRootBrowserSession(t *testing.T) {
	user, _ := setupAccessTokenAudit(t)
	_, adminJWT := createAccessTokenTestSession(t, user.Id, "artifact-admin-session")
	router := yunshuArtifactTestRouter(true)
	response := auditRequest(router, "GET", "/api/yunshu-video/artifacts", adminJWT)
	require.Equal(t, http.StatusForbidden, response.Code)
	// A second root user avoids cached role state from the admin denial above.
	root := &model.User{Username: "artifact-root", Password: "placeholder", Role: common.RoleRootUser, Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "artifact-root"}
	require.NoError(t, model.DB.Create(root).Error)
	_, rootJWT := createAccessTokenTestSession(t, root.Id, "artifact-root-session")
	pat, _ := createScopedAccessToken(t, root.Id, time.Now().Add(time.Hour).Unix(), "profile:read")
	configureYunshuArtifactTest(t, func(*http.Request) (int, string) {
		return 200, `{"items":[],"total":0,"page":1,"pageSize":25,"since":"2026-10-27T00:00:00Z"}`
	})
	for _, path := range []string{"/api/yunshu-video/artifacts", "/api/yunshu-video/artifacts/" + strings.Repeat("a", 64) + "/link"} {
		response = auditRequest(router, "GET", path, pat)
		require.Equal(t, http.StatusForbidden, response.Code)
		require.Contains(t, response.Body.String(), "AUTH_SESSION_REQUIRED")
		response = auditRequest(router, "GET", path, "")
		require.Equal(t, http.StatusUnauthorized, response.Code)
	}
	response = auditRequest(router, "GET", "/api/yunshu-video/artifacts", rootJWT)
	require.Equal(t, 200, response.Code)
	require.Equal(t, "private, no-store", response.Header().Get("Cache-Control"))
}

func TestYunshuArtifactsProjectMetadataAndWhitelistFilters(t *testing.T) {
	calls := 0
	configureYunshuArtifactTest(t, func(request *http.Request) (int, string) {
		calls++
		require.Equal(t, "/artifacts", request.URL.Path)
		require.Equal(t, "2", request.URL.Query().Get("page"))
		require.Equal(t, "image", request.URL.Query().Get("type"))
		require.Equal(t, "archived", request.URL.Query().Get("status"))
		require.Equal(t, "shot", request.URL.Query().Get("search"))
		require.Empty(t, request.URL.Query().Get("url"))
		return 200, `{"items":[{"id":"` + strings.Repeat("a", 64) + `","sourceId":"local","ownerId":"owner-a","namespace":"outputs","resourceId":"sample.png","type":"image","mime":"image/png","name":"shot.png","size":123,"status":"archived","createdAt":"2026-10-27T00:00:00Z","refs":{"taskId":"task-a"},"apiKey":"must-not-leak","path":"/private/source","prompt":"private prompt","url":"https://secret"}],"total":1,"page":2,"pageSize":25,"since":"2026-10-27T00:00:00Z","credential":"must-not-leak"}`
	})
	router := yunshuArtifactTestRouter(false)
	response := auditRequest(router, "GET", "/api/yunshu-video/artifacts?page=2&type=image&status=archived&search=shot&url=http://evil.test", "browser-must-not-forward")
	require.Equal(t, 200, response.Code)
	require.Contains(t, response.Body.String(), "task-a")
	for _, secret := range []string{"must-not-leak", "/private/source", "private prompt", "https://secret", "browser-must-not-forward"} {
		require.NotContains(t, response.Body.String(), secret)
	}
	for _, query := range []string{"page=0", "pageSize=101", "type=html", "status=secret", "source=../../private", "search=%0Asecret"} {
		response = auditRequest(router, "GET", "/api/yunshu-video/artifacts?"+query, "")
		require.Equal(t, 400, response.Code, query)
	}
	require.Equal(t, 1, calls)
}

func TestYunshuArtifactLinkOnlyReturnsShortLivedAllowedOrigin(t *testing.T) {
	id := strings.Repeat("b", 64)
	linkURL := "https://oss.example.invalid/generated/file.mp4?Expires=123&Signature=temporary"
	expires := time.Now().Add(5 * time.Minute).UTC().Format(time.RFC3339)
	configureYunshuArtifactTest(t, func(request *http.Request) (int, string) {
		require.Equal(t, "/artifacts/"+id+"/link", request.URL.Path)
		require.Equal(t, "1", request.URL.Query().Get("download"))
		require.Equal(t, "HEAD", request.URL.Query().Get("method"))
		data, err := common.Marshal(map[string]string{"url": linkURL, "expiresAt": expires, "token": "must-not-leak"})
		require.NoError(t, err)
		return 200, string(data)
	})
	router := yunshuArtifactTestRouter(false)
	path := "/api/yunshu-video/artifacts/" + id + "/link?download=1&method=HEAD"
	response := auditRequest(router, "GET", path, "")
	require.Equal(t, 200, response.Code)
	require.Contains(t, response.Body.String(), "Signature=temporary")
	require.NotContains(t, response.Body.String(), "must-not-leak")
	for _, invalid := range []string{"http://127.0.0.1/private", "https://evil.test/file", "https://user:secret@oss.example.invalid/file", "https://oss.example.invalid:8443/file", "https://oss.example.invalid/file#fragment"} {
		linkURL = invalid
		response = auditRequest(router, "GET", path, "")
		require.Equal(t, 502, response.Code, invalid)
		require.NotContains(t, response.Body.String(), invalid)
	}
	linkURL = "https://oss.example.invalid/file"
	expires = time.Now().Add(-time.Minute).UTC().Format(time.RFC3339)
	require.Equal(t, 502, auditRequest(router, "GET", path, "").Code)
	expires = time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	require.Equal(t, 502, auditRequest(router, "GET", path, "").Code)
	for _, query := range []string{"method=POST", "download=true"} {
		require.Equal(t, 400, auditRequest(router, "GET", "/api/yunshu-video/artifacts/"+id+"/link?"+query, "").Code)
	}
}

func TestYunshuArtifactsRejectUnsafeConfigAndHideUpstreamFailure(t *testing.T) {
	calls := 0
	configPath := configureYunshuArtifactTest(t, func(*http.Request) (int, string) { calls++; return 500, `{"error":"provider secret must-not-leak"}` })
	router := yunshuArtifactTestRouter(false)
	response := auditRequest(router, "GET", "/api/yunshu-video/artifacts", "")
	require.Equal(t, 502, response.Code)
	require.NotContains(t, response.Body.String(), "must-not-leak")
	require.NoError(t, os.Chmod(configPath, 0644))
	require.Equal(t, 503, auditRequest(router, "GET", "/api/yunshu-video/artifacts", "").Code)
	require.NoError(t, os.Chmod(configPath, 0600))
	tokenPath := filepath.Join(filepath.Dir(configPath), "service.token")
	require.NoError(t, os.Chmod(tokenPath, 0644))
	require.Equal(t, 503, auditRequest(router, "GET", "/api/yunshu-video/artifacts", "").Code)
	require.NoError(t, os.Chmod(tokenPath, 0600))
	linkPath := filepath.Join(filepath.Dir(configPath), "linked.json")
	require.NoError(t, os.Symlink(configPath, linkPath))
	t.Setenv("YUNSHU_OSS_BRIDGE_CONFIG", linkPath)
	require.Equal(t, 503, auditRequest(router, "GET", "/api/yunshu-video/artifacts", "").Code)
	t.Setenv("YUNSHU_OSS_BRIDGE_CONFIG", configPath)
	config, err := common.Marshal(yunshuArtifactBridgeConfig{BaseURL: "http://evil.test:4182", TokenFile: filepath.Join(filepath.Dir(configPath), "service.token"), SourceID: "local"})
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(configPath, config, 0600))
	require.Equal(t, 503, auditRequest(router, "GET", "/api/yunshu-video/artifacts", "").Code)
	require.Equal(t, 1, calls)
}

func TestYunshuArtifactsRejectRedirectAndOversizedResponse(t *testing.T) {
	calls := 0
	configureYunshuArtifactTest(t, func(*http.Request) (int, string) {
		calls++
		return 302, ""
	})
	transport := yunshuArtifactHTTPClient.Transport
	yunshuArtifactHTTPClient.Transport = yunshuArtifactTestTransport(func(request *http.Request) (*http.Response, error) {
		response, err := transport.RoundTrip(request)
		if response != nil {
			response.Header.Set("Location", "https://evil.test/steal-token")
		}
		return response, err
	})
	router := yunshuArtifactTestRouter(false)
	response := auditRequest(router, "GET", "/api/yunshu-video/artifacts", "")
	require.Equal(t, 502, response.Code)
	require.Equal(t, 1, calls, "service credentials must not follow redirects")
	require.NotContains(t, response.Body.String(), "evil.test")
	yunshuArtifactHTTPClient.Transport = yunshuArtifactTestTransport(func(request *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(strings.Repeat(" ", yunshuArtifactResponseLimit+1))), Request: request}, nil
	})
	require.Equal(t, 502, auditRequest(router, "GET", "/api/yunshu-video/artifacts", "").Code)
}
