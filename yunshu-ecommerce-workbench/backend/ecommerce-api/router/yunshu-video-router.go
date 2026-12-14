package router

import (
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"

	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/gin-gonic/gin"
)

// SetYunshuVideoRouter enables the local video product composition explicitly.
// The existing Node service owns the Web /api contract and media orchestration.
func SetYunshuVideoRouter(router *gin.Engine) {
	if os.Getenv("YUNSHU_VIDEO_MODE") != "1" {
		return
	}
	router.Use(yunshuVideoFeatureGate())
	if err := controller.SetYunshuWalletRoutes(router); err != nil {
		panic("Yunshu wallet startup failed")
	}
	if err := controller.SetEcommerceOTPRoutes(router); err != nil {
		panic("Ecommerce OTP startup failed")
	}
	controller.SetYunshuPaymentRoutes(router.Group("", middleware.RouteTag("api"), middleware.DisableCache(), middleware.GlobalAPIRateLimit()))
	retail := router.Group("/api/yunshu-video/retail-prices", middleware.RouteTag("api"), middleware.DisableCache(), middleware.GlobalAPIRateLimit())
	retail.GET("", middleware.AdminAuth(), controller.GetWorkbenchRetailPrices)
	retail.PUT("", middleware.RootAuth(), controller.SaveWorkbenchRetailPrices)
	workbench := router.Group("/api/yunshu-video/workbench", middleware.RouteTag("api"), middleware.DisableCache(), middleware.GlobalAPIRateLimit())
	workbench.GET("/tasks", middleware.AdminAuth(), controller.GetWorkbenchTasks)
	workbench.POST("/tasks/:id/cancel", middleware.RootAuth(), controller.CancelWorkbenchTask)
	workbench.GET("/concurrency", middleware.AdminAuth(), controller.GetWorkbenchConcurrency)
	workbench.PUT("/concurrency", middleware.RootAuth(), controller.SaveWorkbenchConcurrency)
	router.GET("/api/yunshu-video/capabilities", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, gin.H{
			"product": "云枢视频", "schema": 1,
			"orchestrator": "node", "gateway": "ecommerce-api",
			"web_api": "node:/api", "model_availability": "authenticated:/v1/models",
			"image":    gin.H{"protocol": "toapis-images", "base_path": "/toapis/v1", "model": dto.ReferenceImageUploadModel, "requires_channel": true},
			"video":    gin.H{"protocol": "metaso-h3", "execution": "node-direct", "max_target_seconds": 240},
			"features": gin.H{"payments": controller.YunshuPaymentsConfigured(), "cloud_storage": os.Getenv("YUNSHU_OSS_BRIDGE_CONFIG") != "", "native_ai_video_editing": false},
			"identity": gin.H{"workspace": "node-owner", "gateway": "ecommerce-user", "automatic_account_linking": false},
		})
	})
	artifacts := router.Group("/api/yunshu-video/artifacts", middleware.DisableCache(), middleware.RootAuth())
	artifacts.GET("", controller.GetYunshuArtifacts)
	artifacts.GET("/:id/link", controller.GetYunshuArtifactLink)
	// This is a read-only mirror of the Node workbench catalog, not gateway
	// channel availability, a quote endpoint, or a second billing authority.
	catalog := router.Group("/api/yunshu-video/model-catalog", middleware.RouteTag("api"), middleware.DisableCache(), middleware.GlobalAPIRateLimit(), middleware.AdminAuth())
	catalog.GET("", controller.GetYunshuModelCatalog)
	commerce := router.Group("/api/yunshu-video/commerce-stats", middleware.RouteTag("api"), middleware.DisableCache(), middleware.GlobalAPIRateLimit(), middleware.AdminAuth(), middleware.RequirePermission(authz.OperationsRead), middleware.SearchRateLimit())
	commerce.GET("", controller.GetYunshuCommerceStats)
	commerce.GET("/records", controller.GetYunshuCommerceRecords)
	// The Web client uploads only a file. Add the fixed model field before the
	// existing bounded multipart validator; caller-supplied duplicates still fail.
	router.POST("/toapis/v1/uploads/images", middleware.RouteTag("relay"), middleware.SystemPerformanceCheck(),
		middleware.TokenAuth(), yunshuImageUploadModel(), middleware.PrepareReferenceImageUpload(),
		middleware.Distribute(), controller.UploadReferenceImage)
}

func yunshuImageUploadModel() gin.HandlerFunc {
	return func(c *gin.Context) {
		mediaType, parameters, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
		boundary := parameters["boundary"]
		if err != nil || mediaType != "multipart/form-data" || len(boundary) == 0 || len(boundary) > 70 || strings.ContainsAny(boundary, "\r\n") {
			c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": gin.H{"code": "invalid_request", "message": "A multipart image file is required"}})
			return
		}
		prefix := "--" + boundary + "\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n" + dto.ReferenceImageUploadModel + "\r\n"
		original := c.Request.Body
		c.Request.Body = struct {
			io.Reader
			io.Closer
		}{io.MultiReader(strings.NewReader(prefix), original), original}
		if c.Request.ContentLength >= 0 {
			c.Request.ContentLength += int64(len(prefix))
			c.Request.Header.Del("Content-Length")
		}
		c.Next()
	}
}

func yunshuVideoFeatureGate() gin.HandlerFunc {
	return func(c *gin.Context) {
		requestPath := path.Clean(c.Request.URL.Path)
		if os.Getenv("ECOMMERCE_WALLET_KEY") != "" && (requestPath == "/api/redemption" || strings.HasPrefix(requestPath, "/api/redemption/")) {
			c.Next()
			return
		}
		if requestPath == "/api/option/payment_compliance" && controller.YunshuPaymentAdapterEnabled() {
			// Keep the original route's RootAuth and confirmation handler. This
			// exception does not enable legacy purchases or grant any quota.
			c.Next()
			return
		}
		if c.Request.Method == http.MethodGet {
			// Usage logs and account views read subscription metadata even when
			// purchases use the workbench payment adapter. Match only registered
			// read routes; GET payment callbacks can settle transactions too.
			switch c.FullPath() {
			case "/api/subscription/plans", "/api/subscription/self",
				"/api/subscription/admin/plans", "/api/subscription/admin/users/:id/subscriptions":
				c.Next() // The original UserAuth/AdminAuth still validates access.
				return
			}
		}
		for _, prefix := range []string{
			"/api/stripe", "/api/creem", "/api/waffo", "/api/waffo-pancake", "/api/subscription", "/api/wechat",
			"/api/redemption", "/api/upstream-topup", "/api/user/topup", "/api/user/pay", "/api/user/amount",
			"/api/user/stripe", "/api/user/creem", "/api/user/waffo", "/api/user/waffo-pancake", "/api/user/wechat",
			"/api/user/epay", "/api/user/aff_transfer", "/api/option/payment_compliance", "/api/option/waffo-pancake",
		} {
			if requestPath == prefix || strings.HasPrefix(requestPath, prefix+"/") {
				c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"error": gin.H{"code": "FEATURE_DISABLED", "message": "此原生充值或订阅交易入口未开放，请到创作工作台「账户与充值」完成充值。"}})
				return
			}
		}
		c.Next()
	}
}
