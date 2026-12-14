package controller

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupWorkbenchRetailAvailability(t *testing.T) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/internal/media-availability" || r.Header.Get("Origin") != "" || r.Header.Get("Authorization") != "Bearer "+os.Getenv("ECOMMERCE_WALLET_KEY") {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		body, err := common.Marshal(workbenchMediaAvailability{Schema: 1, Source: "yunshu-workbench", AsOf: time.Now().UTC().Format(time.RFC3339Nano), Models: []workbenchMediaModel{
			{Kind: "image", ModelID: "toapis-image", Resolutions: []string{"1K", "2k", "4K"}, Offers: []workbenchMediaOffer{}},
			{Kind: "video", ModelID: "happywan", Resolutions: []string{"480P", "720p", "1080P"}, Offers: []workbenchMediaOffer{}},
			{Kind: "video", ModelID: "happywan-prime", Resolutions: []string{"480p", "720p", "1080p"}, Offers: []workbenchMediaOffer{}},
		}})
		require.NoError(t, err)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(body)
	}))
	t.Cleanup(server.Close)
	t.Setenv("ECOMMERCE_WORKBENCH_INTERNAL_URL", server.URL)
}

func TestWorkbenchRetailAvailabilityEndpointValidation(t *testing.T) {
	for _, origin := range []string{"", "http://example.com", "https://user:pass@example.com", "https://example.com/path", "https://example.com?key=value", "https://example.com?", "https://example.com#", "ftp://127.0.0.1", "https://example.com/%2F", " https://example.com"} {
		_, err := workbenchInternalOrigin(origin)
		assert.ErrorIs(t, err, model.ErrWorkbenchSaleUnavailable)
	}
	for _, origin := range []string{"https://example.com", "https://example.com/", "http://127.0.0.1:4374", "http://[::1]:4374", "http://localhost:4374"} {
		_, err := workbenchInternalOrigin(origin)
		assert.NoError(t, err)
	}
	t.Setenv("ECOMMERCE_WORKBENCH_INTERNAL_URL", "http://127.0.0.1:4374")
	t.Setenv("ECOMMERCE_WALLET_KEY", "")
	_, err := fetchWorkbenchMediaAvailability(context.Background())
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleUnavailable)
}

func TestWorkbenchRetailAvailabilityRejectsUnsafeResponses(t *testing.T) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	valid := `{"schema":1,"source":"yunshu-workbench","asOf":"` + now + `","models":[]}`
	for _, scenario := range []struct {
		name, body string
		status     int
	}{
		{"upstream failure", valid, http.StatusServiceUnavailable},
		{"redirect", valid, http.StatusFound},
		{"unknown field", strings.TrimSuffix(valid, "}") + `,"privateKey":"must-not-be-forwarded"}`, http.StatusOK},
		{"null models", strings.Replace(valid, `"models":[]`, `"models":null`, 1), http.StatusOK},
		{"duplicate model", strings.Replace(valid, `"models":[]`, `"models":[{"kind":"image","modelId":"x","resolutions":[],"offers":[]},{"kind":"image","modelId":"x","resolutions":[],"offers":[]}]`, 1), http.StatusOK},
		{"stale", strings.Replace(valid, now, "2020-01-01T00:00:00Z", 1), http.StatusOK},
		{"oversized", strings.Repeat(" ", 128<<10) + valid, http.StatusOK},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Location", "http://example.invalid/not-followed")
				w.WriteHeader(scenario.status)
				_, _ = w.Write([]byte(scenario.body))
			}))
			t.Cleanup(server.Close)
			t.Setenv("ECOMMERCE_WORKBENCH_INTERNAL_URL", server.URL)
			t.Setenv("ECOMMERCE_WALLET_KEY", workbenchRetailTestKey)
			response := httptest.NewRecorder()
			controller, _ := gin.CreateTestContext(response)
			controller.Request = httptest.NewRequest(http.MethodGet, "/api/yunshu-video/retail-prices", nil)
			GetWorkbenchRetailPrices(controller)
			assert.Equal(t, http.StatusServiceUnavailable, response.Code)
			assert.NotContains(t, response.Body.String(), "priceCny")
			assert.NotContains(t, response.Body.String(), "privateKey")
		})
	}
}

func TestWorkbenchRetailPGAvailableSubsetPreservesHiddenPrices(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	full, err := model.GetWorkbenchRetailPrices(context.Background())
	require.NoError(t, err)
	availability, err := fetchWorkbenchMediaAvailability(context.Background())
	require.NoError(t, err)
	visible := availableWorkbenchRetailBook(full, availability)
	require.Len(t, visible.Entries, 9)
	assert.Equal(t, full.Revision, visible.Revision)
	var hidden model.WorkbenchRetailEntry
	for _, entry := range full.Entries {
		if entry.OfferID != "" {
			hidden = entry
			break
		}
	}
	require.NotEmpty(t, hidden.ID)
	full, err = model.SaveWorkbenchRetailPrices(context.Background(), full.Revision, []model.WorkbenchRetailChange{{ID: hidden.ID, PriceCNY: "0.77"}})
	require.NoError(t, err)
	hidden.PriceCNY = "0.77"
	visible = availableWorkbenchRetailBook(full, availability)
	admin := model.User{Username: "synthetic-visible-price-admin", Password: "unusable-synthetic-hash", Role: common.RoleRootUser, Status: common.UserStatusEnabled, AuthVersion: 1, AffCode: "visible-price-admin"}
	require.NoError(t, db.Create(&admin).Error)
	for _, scenario := range []struct {
		id, revision string
		status       int
	}{
		{hidden.ID, full.Revision, http.StatusBadRequest},
		{visible.Entries[0].ID, full.Revision, http.StatusOK},
		{visible.Entries[1].ID, full.Revision, http.StatusConflict},
	} {
		body, err := common.Marshal(map[string]any{"expectedRevision": scenario.revision, "entries": []model.WorkbenchRetailChange{{ID: scenario.id, PriceCNY: "0.49"}}})
		require.NoError(t, err)
		response := httptest.NewRecorder()
		controller, _ := gin.CreateTestContext(response)
		controller.Request = httptest.NewRequest(http.MethodPut, "/api/yunshu-video/retail-prices", bytes.NewReader(body))
		controller.Request.Header.Set("Content-Type", "application/json")
		controller.Set("id", admin.Id)
		controller.Set("role", admin.Role)
		controller.Set("username", admin.Username)
		SaveWorkbenchRetailPrices(controller)
		assert.Equal(t, scenario.status, response.Code)
		if scenario.status == http.StatusOK {
			var result struct {
				Data model.WorkbenchRetailBook `json:"data"`
			}
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
			assert.Len(t, result.Data.Entries, 9)
		}
	}
	updated, err := model.GetWorkbenchRetailPrices(context.Background())
	require.NoError(t, err)
	require.Len(t, updated.Entries, 84)
	for _, entry := range updated.Entries {
		if entry.ID == hidden.ID {
			assert.Equal(t, hidden.PriceCNY, entry.PriceCNY)
		}
	}
	var count int64
	require.NoError(t, db.Model(&model.Option{}).Where("key = ?", model.WorkbenchRetailPricesKey).Count(&count).Error)
	assert.Equal(t, int64(1), count)
	assert.Empty(t, availableWorkbenchRetailBook(updated, workbenchMediaAvailability{Models: []workbenchMediaModel{}}).Entries)
	// An exact YCAPI offer/spec pair can become visible without changing or
	// deleting its stored price. A different spec on the same model cannot.
	available := workbenchMediaAvailability{Models: []workbenchMediaModel{{Kind: hidden.Kind, ModelID: hidden.ModelID,
		Resolutions: []string{}, Offers: []workbenchMediaOffer{{OfferID: hidden.OfferID, SpecID: hidden.SpecID, Resolution: hidden.Resolution}}}}}
	assert.Len(t, availableWorkbenchRetailBook(updated, available).Entries, 1)
	available.Models[0].Offers[0].SpecID = "different-spec"
	assert.Empty(t, availableWorkbenchRetailBook(updated, available).Entries)
	// A healthy runtime with no callable media is an empty book, not an error
	// and never the embedded seed as a fallback.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := common.Marshal(workbenchMediaAvailability{Schema: 1, Source: "yunshu-workbench", AsOf: time.Now().UTC().Format(time.RFC3339Nano), Models: []workbenchMediaModel{}})
		_, _ = w.Write(body)
	}))
	t.Cleanup(server.Close)
	t.Setenv("ECOMMERCE_WORKBENCH_INTERNAL_URL", server.URL)
	response := httptest.NewRecorder()
	controller, _ := gin.CreateTestContext(response)
	controller.Request = httptest.NewRequest(http.MethodGet, "/api/yunshu-video/retail-prices", nil)
	GetWorkbenchRetailPrices(controller)
	require.Equal(t, http.StatusOK, response.Code)
	var empty struct {
		Data model.WorkbenchRetailBook `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &empty))
	assert.NotNil(t, empty.Data.Entries)
	assert.Empty(t, empty.Data.Entries)
	assert.Equal(t, updated.Revision, empty.Data.Revision)
}
