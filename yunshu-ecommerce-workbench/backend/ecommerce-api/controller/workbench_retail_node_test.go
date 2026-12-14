package controller

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestWorkbenchRetailNodeIntegrationPG(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	setupWorkbenchTextRatesPG(t, db)
	const key = "synthetic-retail-http-service-key-20261209"
	t.Setenv("ECOMMERCE_WALLET_KEY", key)
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	router := gin.New()
	require.NoError(t, SetYunshuWalletRoutes(router))
	// Authentication regressions exercise the production middleware separately.
	// This fixture supplies a synthetic privileged actor only to test the actual
	// price controller, Go PG wallet and Node commerce together over HTTP.
	admin := router.Group("/api/yunshu-video/retail-prices", func(c *gin.Context) {
		if c.GetHeader("Authorization") != "Bearer "+key {
			c.AbortWithStatus(http.StatusUnauthorized)
			return
		}
		c.Set("id", 1)
		c.Set("role", 100)
		c.Set("username", "synthetic-retail-admin")
		c.Next()
	})
	admin.GET("", GetWorkbenchRetailPrices)
	admin.PUT("", SaveWorkbenchRetailPrices)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	root, err := filepath.Abs("../../..")
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", "--test", "server/ecommerce-retail-integration.test.mjs")
	command.Dir = root
	command.Env = append(os.Environ(), "ECOMMERCE_RETAIL_TEST_SERVER="+server.URL, "ECOMMERCE_RETAIL_TEST_KEY="+key)
	output, err := command.CombinedOutput()
	require.NoError(t, err, "%s", output)
	t.Logf("%s", output)
	var account model.YunshuWalletAccount
	require.NoError(t, db.Where("owner_id = ?", "synthetic-retail-http-owner").First(&account).Error)
	var user model.User
	require.NoError(t, db.First(&user, *account.UserID).Error)
	require.Equal(t, 9_769_321, user.Quota)
	var logs []model.Log
	require.NoError(t, db.Where("type = ?", model.LogTypeConsume).Order("id").Find(&logs).Error)
	// A never-submitted refund retains a zero-charge audit row.
	require.Len(t, logs, 5)
	require.Equal(t, []int{20_000, 30_000, 0, 180_675, 4}, []int{logs[0].Quota, logs[1].Quota, logs[2].Quota, logs[3].Quota, logs[4].Quota})
	var reservations int64
	require.NoError(t, db.Model(&model.YunshuWalletReservation{}).Count(&reservations).Error)
	require.Equal(t, int64(5), reservations)
}
