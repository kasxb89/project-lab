package controller

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestWorkbenchRetailPGDashboardAuthorization(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	require.NoError(t, db.AutoMigrate(&model.UserSession{}))
	previousSecret := common.SessionSecret
	common.SessionSecret = "synthetic-retail-auth-signing-secret-20261209"
	t.Cleanup(func() { common.SessionSecret = previousSecret })

	// This uses the same JWT issuance, persisted session checks, role lookup and
	// endpoint middleware as production. No test role is put into Gin context.
	actors := map[string]*service.AuthBundle{}
	for name, role := range map[string]int{"user": common.RoleCommonUser, "admin": common.RoleAdminUser, "root": common.RoleRootUser} {
		user := model.User{Username: "synthetic-retail-" + name, Password: "unusable-synthetic-hash", Role: role,
			Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "retail-auth-" + name}
		require.NoError(t, db.Create(&user).Error)
		bundle, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "synthetic-retail-authorization")
		require.NoError(t, err)
		actors[name] = bundle
	}
	const path = "/api/yunshu-video/retail-prices"
	engine := gin.New()
	engine.GET(path, middleware.AdminAuth(), GetWorkbenchRetailPrices)
	engine.PUT(path, middleware.RootAuth(), SaveWorkbenchRetailPrices)
	book, err := model.GetWorkbenchRetailPrices(context.Background())
	require.NoError(t, err)
	availability, err := fetchWorkbenchMediaAvailability(context.Background())
	require.NoError(t, err)
	visible := availableWorkbenchRetailBook(book, availability)
	body, err := common.Marshal(map[string]any{"expectedRevision": book.Revision, "entries": retailPriceChanges(visible, visible.Entries[0].ID, "0.47")})
	require.NoError(t, err)
	for _, scenario := range []struct {
		actor, method string
		status        int
	}{
		{"", http.MethodGet, http.StatusUnauthorized},
		{"", http.MethodPut, http.StatusUnauthorized},
		{"user", http.MethodGet, http.StatusForbidden},
		{"user", http.MethodPut, http.StatusForbidden},
		{"admin", http.MethodGet, http.StatusOK},
		{"admin", http.MethodPut, http.StatusForbidden},
		{"root", http.MethodGet, http.StatusOK},
		{"root", http.MethodPut, http.StatusOK},
	} {
		t.Run(scenario.actor+" "+scenario.method, func(t *testing.T) {
			request := httptest.NewRequest(scenario.method, path, bytes.NewReader(body))
			request.Header.Set("Content-Type", "application/json")
			if actor := actors[scenario.actor]; actor != nil {
				request.Header.Set("Authorization", "Bearer "+actor.AccessToken)
			}
			response := httptest.NewRecorder()
			engine.ServeHTTP(response, request)
			require.Equal(t, scenario.status, response.Code)
			if response.Code == http.StatusOK {
				assert.Equal(t, "no-store", response.Header().Get("Cache-Control"))
			} else {
				assert.NotContains(t, response.Body.String(), "priceCny")
			}
		})
	}
	updated, err := model.GetWorkbenchRetailPrices(context.Background())
	require.NoError(t, err)
	assert.NotEqual(t, book.Revision, updated.Revision)
	var audit []model.AuditLog
	require.NoError(t, db.Where("action = ?", "workbench.retail_pricing.update").Find(&audit).Error)
	require.Len(t, audit, 1)
	assert.Equal(t, common.RoleRootUser, audit[0].ActorRole)
	assert.Equal(t, path, audit[0].Route)
	assert.True(t, audit[0].Success)
	encodedAudit, err := common.Marshal(audit)
	require.NoError(t, err)
	for _, actor := range actors {
		assert.NotContains(t, string(encodedAudit), actor.AccessToken)
		assert.NotContains(t, string(encodedAudit), actor.RefreshToken)
	}

	// A correctly signed JWT cannot keep access once its server session closes.
	root := actors["root"]
	_, err = model.RevokeUserSession(audit[0].UserId, root.Session.SID, "synthetic-regression")
	require.NoError(t, err)
	request := httptest.NewRequest(http.MethodGet, path, nil)
	request.Header.Set("Authorization", "Bearer "+root.AccessToken)
	response := httptest.NewRecorder()
	engine.ServeHTTP(response, request)
	assert.Equal(t, http.StatusUnauthorized, response.Code)
}
