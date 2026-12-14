package router

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestYunshuVideoModeContract(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	t.Setenv("YUNSHU_PAYMENT_CONFIG", "")
	router := gin.New()
	SetYunshuVideoRouter(router)
	router.Any("/api/user/self", func(c *gin.Context) { c.Status(http.StatusUnauthorized) })
	for _, requestPath := range []string{"/api/user/pay", "/api/user/topup", "/api/stripe/webhook", "/api/subscription/epay/notify", "/api/wechat/reconcile", "/api/option/waffo-pancake/subscription-product", "/api/user/epay/notify/"} {
		t.Run(requestPath, func(t *testing.T) {
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, requestPath, nil))
			assert.Equal(t, http.StatusNotFound, response.Code)
			assert.Contains(t, response.Body.String(), "FEATURE_DISABLED")
		})
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/yunshu-video/capabilities", nil))
	require.Equal(t, http.StatusOK, response.Code)
	assert.Contains(t, response.Body.String(), `"payments":false`)
	assert.Contains(t, response.Body.String(), `"execution":"node-direct"`)
	assert.Contains(t, response.Body.String(), `"automatic_account_linking":false`)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/user/self", nil))
	assert.Equal(t, http.StatusUnauthorized, response.Code)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/toapis/v1/uploads/images", nil))
	assert.Equal(t, http.StatusUnauthorized, response.Code, "the alias must retain gateway authentication")

	t.Setenv("YUNSHU_VIDEO_MODE", "")
	originalRouter := gin.New()
	SetYunshuVideoRouter(originalRouter)
	originalRouter.POST("/api/user/pay", func(c *gin.Context) { c.Status(http.StatusAccepted) })
	response = httptest.NewRecorder()
	originalRouter.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/user/pay", nil))
	assert.Equal(t, http.StatusAccepted, response.Code, "the standalone fork mode is opt-in")
}

func TestYunshuPaymentComplianceRetainsRootAuthentication(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	t.Setenv("YUNSHU_PAYMENT_CONFIG", "")
	router := gin.New()
	SetYunshuVideoRouter(router)
	router.POST("/api/option/payment_compliance", middleware.RootAuth(), func(c *gin.Context) { c.Status(http.StatusNoContent) })
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/option/payment_compliance", nil))
	assert.Equal(t, http.StatusNotFound, response.Code)
	config, err := common.Marshal(map[string]any{"version": 1, "enabled": true, "publicBaseURL": "https://gateway.invalid", "clients": []map[string]string{{"id": "web", "token": "synthetic_service_token_with_32_characters", "webhookURL": "https://node.invalid/api/commerce/webhook", "webhookSecret": "synthetic_receipt_secret_with_32_characters", "returnURL": "https://node.invalid/account"}}})
	require.NoError(t, err)
	configPath := filepath.Join(t.TempDir(), "payments.json")
	require.NoError(t, os.WriteFile(configPath, config, 0600))
	t.Setenv("YUNSHU_PAYMENT_CONFIG", configPath)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/option/payment_compliance", nil))
	assert.Equal(t, http.StatusUnauthorized, response.Code, "the adapter only opens the gate; it never bypasses the original RootAuth")
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/user/pay", nil))
	assert.Equal(t, http.StatusNotFound, response.Code, "legacy wallet purchase paths remain disabled")
}

func TestYunshuImageUploadPreservesBytesAndPinsModel(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	file, err := writer.CreateFormFile("file", "reference.png")
	require.NoError(t, err)
	payload := []byte{0, 1, 255, 13, 10, 0, 128}
	_, err = file.Write(payload)
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	router := gin.New()
	router.POST("/upload", yunshuImageUploadModel(), func(c *gin.Context) {
		require.NoError(t, c.Request.ParseMultipartForm(1024))
		form := c.Request.MultipartForm
		t.Cleanup(func() { _ = form.RemoveAll() })
		assert.Equal(t, []string{dto.ReferenceImageUploadModel}, c.Request.MultipartForm.Value["model"])
		upload, _, openErr := c.Request.FormFile("file")
		require.NoError(t, openErr)
		defer upload.Close()
		data, readErr := io.ReadAll(upload)
		require.NoError(t, readErr)
		assert.Equal(t, payload, data)
		c.Status(http.StatusNoContent)
	})
	request := httptest.NewRequest(http.MethodPost, "/upload", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	assert.Equal(t, http.StatusNoContent, response.Code)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/upload", nil))
	assert.Equal(t, http.StatusBadRequest, response.Code)
}
