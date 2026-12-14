package controller

import (
	"crypto/subtle"
	"errors"
	"io"
	"net"
	"net/http"
	"os"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func SetYunshuWalletRoutes(router gin.IRouter) error {
	key := os.Getenv("ECOMMERCE_WALLET_KEY")
	if key == "" {
		return nil
	}
	if len(key) < 32 {
		return errors.New("invalid wallet service key")
	}
	if err := model.InitYunshuWallet(); err != nil {
		return err
	}
	serviceAuth := func(c *gin.Context) {
		remote, _, _ := net.SplitHostPort(c.Request.RemoteAddr)
		_, originPresent := c.Request.Header["Origin"]
		if originPresent || c.Request.TLS == nil && (net.ParseIP(remote) == nil || !net.ParseIP(remote).IsLoopback()) {
			c.Status(http.StatusForbidden)
			c.Abort()
			return
		}
		if subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")), []byte("Bearer "+key)) != 1 {
			c.Status(http.StatusUnauthorized)
			c.Abort()
			return
		}
	}
	setWorkbenchRuntimeRoute(router, serviceAuth)
	// Availability is channel-derived metadata. Credentials and supplier URLs
	// remain private to their configured server, including across deployments.
	router.POST("/api/yunshu-video/wallet/text-rates", serviceAuth, func(c *gin.Context) {
		body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
		var shape map[string]common.RawMessage
		var input model.WorkbenchTextRatesInput
		if err != nil || c.ContentType() != "application/json" || common.Unmarshal(body, &shape) != nil || len(shape) != 2 || shape["ownerId"] == nil || shape["modelId"] == nil || common.Unmarshal(body, &input) != nil {
			writeWorkbenchRetailError(c, model.ErrWorkbenchRetailInput)
			return
		}
		rates, err := model.GetWorkbenchTextRates(c.Request.Context(), input)
		if err != nil {
			writeWorkbenchRetailError(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, rates)
	})
	router.GET("/api/yunshu-video/wallet/sale-prices", serviceAuth, func(c *gin.Context) {
		book, err := model.GetWorkbenchRetailPrices(c.Request.Context())
		if err != nil {
			writeWorkbenchRetailError(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, book)
	})
	router.POST("/api/yunshu-video/wallet/sale-quote", serviceAuth, func(c *gin.Context) {
		var request model.WorkbenchSaleQuoteRequest
		body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10))
		if err != nil || common.Unmarshal(body, &request) != nil {
			writeWorkbenchRetailError(c, model.ErrWorkbenchRetailInput)
			return
		}
		quote, err := model.CreateWorkbenchSaleQuote(c.Request.Context(), request, key)
		if err != nil {
			writeWorkbenchRetailError(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, quote)
	})
	router.GET("/api/yunshu-video/wallet/models", serviceAuth, func(c *gin.Context) {
		models := []string{}
		err := model.DB.Table("abilities").
			Joins("JOIN channels ON channels.id = abilities.channel_id").
			Where("abilities.\"group\" = ? AND abilities.enabled = ? AND channels.status = ?", "product", true, common.ChannelStatusEnabled).
			Distinct("abilities.model").Order("abilities.model").Pluck("abilities.model", &models).Error
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": "MODEL_AVAILABILITY_UNAVAILABLE"})
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, gin.H{"schema": 1, "source": "ecommerce-api", "models": models})
	})
	router.POST("/api/yunshu-video/wallet/:action", serviceAuth, func(c *gin.Context) {
		body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 4<<20))
		var input model.YunshuWalletInput
		if err != nil || common.Unmarshal(body, &input) != nil {
			c.JSON(400, gin.H{"code": "WALLET_INPUT"})
			return
		}
		result, err := model.ExecuteYunshuWallet(c.Param("action"), input)
		if err != nil {
			if errors.Is(err, model.ErrWorkbenchRetailInput) || errors.Is(err, model.ErrWorkbenchSaleQuoteStale) || errors.Is(err, model.ErrWorkbenchSaleQuoteExpired) || errors.Is(err, model.ErrWorkbenchSaleUnavailable) {
				writeWorkbenchRetailError(c, err)
				return
			}
			status, code := 503, "WALLET_UNAVAILABLE"
			switch {
			case errors.Is(err, model.ErrYunshuWalletInput):
				status, code = 400, "WALLET_INPUT"
			case errors.Is(err, model.ErrYunshuWalletDisabled):
				status, code = 403, "WALLET_DISABLED"
			case errors.Is(err, model.ErrYunshuWalletConflict):
				status, code = 409, "WALLET_CONFLICT"
			case errors.Is(err, model.ErrInsufficientWalletFunding):
				status, code = 402, "INSUFFICIENT_CREDITS"
			case errors.Is(err, gorm.ErrRecordNotFound):
				status, code = 404, "NOT_FOUND"
			}
			c.JSON(status, gin.H{"code": code})
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, result)
	})
	return nil
}
