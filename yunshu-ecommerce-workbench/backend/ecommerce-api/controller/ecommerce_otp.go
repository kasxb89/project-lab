package controller

import (
	"crypto/subtle"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"regexp"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

var ecommerceOTPServiceKey = regexp.MustCompile(`^[A-Za-z0-9_-]{32,256}$`)
var ecommerceOTPPhone = regexp.MustCompile(`^\+861[3-9][0-9]{9}$`)
var ecommerceOTPCode = regexp.MustCompile(`^[0-9]{6}$`)

type ecommerceOTPDelivery struct {
	Channel     string `json:"channel"`
	Destination string `json:"destination"`
	Code        string `json:"code"`
	ExpiresIn   int    `json:"expiresIn"`
	Purpose     string `json:"purpose"`
}

// SetEcommerceOTPRoutes enables delivery for Node-owned verification challenges.
// It does not create a gateway account, challenge or session, and never retries
// a possibly delivered message. Node retains expiry, cooldown and verification.
func SetEcommerceOTPRoutes(router gin.IRouter) error {
	return setEcommerceOTPRoutes(router, os.Getenv("ECOMMERCE_OTP_KEY"), common.SendSmsCode)
}

func setEcommerceOTPRoutes(router gin.IRouter, key string, send func(string, string) error) error {
	if key == "" {
		return nil
	}
	if !ecommerceOTPServiceKey.MatchString(key) || send == nil {
		return errors.New("invalid ecommerce OTP service configuration")
	}
	router.POST("/api/yunshu-video/otp/send", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		remote, _, err := net.SplitHostPort(c.Request.RemoteAddr)
		ip := net.ParseIP(remote)
		if len(c.Request.Header.Values("Origin")) != 0 || c.Request.TLS == nil && (err != nil || ip == nil || !ip.IsLoopback()) {
			c.JSON(http.StatusForbidden, gin.H{"ok": false, "code": "OTP_SERVICE_FORBIDDEN"})
			return
		}
		if subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")), []byte("Bearer "+key)) != 1 {
			c.JSON(http.StatusUnauthorized, gin.H{"ok": false, "code": "OTP_SERVICE_UNAUTHORIZED"})
			return
		}
		mediaType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
		if err != nil || mediaType != "application/json" {
			c.JSON(http.StatusUnsupportedMediaType, gin.H{"ok": false, "code": "OTP_DELIVERY_INPUT"})
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"ok": false, "code": "OTP_DELIVERY_INPUT"})
			return
		}
		var fields map[string]common.RawMessage
		var input ecommerceOTPDelivery
		if err != nil || common.Unmarshal(body, &fields) != nil || len(fields) != 5 || common.Unmarshal(body, &input) != nil {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "code": "OTP_DELIVERY_INPUT"})
			return
		}
		for field := range fields {
			switch field {
			case "channel", "destination", "code", "expiresIn", "purpose":
			default:
				c.JSON(http.StatusBadRequest, gin.H{"ok": false, "code": "OTP_DELIVERY_INPUT"})
				return
			}
		}
		if input.Channel != "phone" || !ecommerceOTPPhone.MatchString(input.Destination) || !ecommerceOTPCode.MatchString(input.Code) || input.ExpiresIn != 300 || input.Purpose != "sign-in" && input.Purpose != "link-account" {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "code": "OTP_DELIVERY_INPUT"})
			return
		}
		if err := send(input.Destination, input.Code); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"ok": false, "code": "OTP_DELIVERY_UNAVAILABLE"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})
	return nil
}
