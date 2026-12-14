package controller

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func yunshuModelCatalogResponse(t *testing.T) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	router := gin.New()
	router.GET("/api/yunshu-video/model-catalog", GetYunshuModelCatalog)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/yunshu-video/model-catalog", nil))
	var payload map[string]any
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &payload))
	return response, payload
}

func TestYunshuModelCatalogDisabledOutsideVideoMode(t *testing.T) {
	for _, mode := range []string{"", "0", "true"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("YUNSHU_VIDEO_MODE", mode)
			response, payload := yunshuModelCatalogResponse(t)
			require.Equal(t, http.StatusNotFound, response.Code)
			assert.Equal(t, false, payload["success"])
			assert.NotContains(t, payload, "data")
		})
	}
}

func TestYunshuModelCatalogIsMetadataOnlyAndNodeOwnsPricing(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	response, payload := yunshuModelCatalogResponse(t)
	require.Equal(t, http.StatusOK, response.Code)
	require.Equal(t, true, payload["success"])
	assert.Equal(t, "private, no-store", response.Header().Get("Cache-Control"))
	assert.Equal(t, "nosniff", response.Header().Get("X-Content-Type-Options"))
	data := payload["data"].(map[string]any)
	assert.Equal(t, float64(1), data["schema"])
	assert.Equal(t, float64(66), data["count"])
	execution := data["execution"].(map[string]any)
	assert.Equal(t, "node", execution["owner"])
	assert.Equal(t, "not-implied-by-catalog", execution["gatewayAvailability"])
	assert.Equal(t, false, execution["quoteAvailableHere"])
	assert.Equal(t, false, execution["submitAvailableHere"])
	pricing := data["pricing"].(map[string]any)
	assert.Equal(t, "node", pricing["authority"])
	assert.Equal(t, false, pricing["applyMarkupHere"])
	assert.Equal(t, "CNY", pricing["currency"])
	assert.Equal(t, 0.1, pricing["markupPerImage"])
	assert.Equal(t, 0.1, pricing["markupPerOutputSecond"])
	assert.Contains(t, pricing["nativeCreditConversion"], "no implicit")
	verification := data["verification"].(map[string]any)
	assert.Equal(t, "unknown", verification["currentAccountAvailability"])
	assert.Contains(t, verification["generationVerification"], "no new paid generation")
	assert.Equal(t, false, verification["paidGenerationAllModelsVerified"])
	assert.Zero(t, verification["generationCallsThisSync"])
	assert.IsType(t, []any{}, verification["knownIssues"])
	assert.NotContains(t, response.Body.String(), "accountScopeVerified")
}

func TestYunshuModelCatalogRetainsAllSourceSchemasNamesAndCounterpartIDs(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	_, payload := yunshuModelCatalogResponse(t)
	data := payload["data"].(map[string]any)
	sourceRoot := filepath.Join("..", "yunshu", "catalog", "source-snapshots")
	catalogBytes, err := os.ReadFile(filepath.Join(sourceRoot, "ycapi-catalog.json"))
	require.NoError(t, err)
	contractBytes, err := os.ReadFile(filepath.Join(sourceRoot, "ycapi-web-contract.json"))
	require.NoError(t, err)
	var catalog, contract map[string]any
	require.NoError(t, common.Unmarshal(catalogBytes, &catalog))
	require.NoError(t, common.Unmarshal(contractBytes, &contract))
	metadata := catalog["metadata"].(map[string]any)
	source := data["source"].(map[string]any)
	catalogSource := source["catalog"].(map[string]any)
	assert.Equal(t, fmt.Sprintf("%x", sha256.Sum256(catalogBytes)), catalogSource["sha256"])
	assert.Equal(t, metadata["version"], catalogSource["version"])
	assert.Equal(t, metadata["sha256"], catalogSource["upstreamSha256"])
	assert.Equal(t, metadata["checkedAt"], catalogSource["checkedAt"])
	contractSource := source["contract"].(map[string]any)
	assert.Equal(t, fmt.Sprintf("%x", sha256.Sum256(contractBytes)), contractSource["sha256"])
	assert.Equal(t, contract["version"], contractSource["version"])
	assert.Equal(t, contract["updatedAt"], contractSource["updatedAt"])

	originals := map[string]map[string]any{}
	for _, item := range catalog["models"].([]any) {
		model := item.(map[string]any)
		originals[model["id"].(string)] = model
	}
	counterparts := map[string]map[string]any{}
	for _, item := range contract["catalog"].(map[string]any)["models"].([]any) {
		model := item.(map[string]any)
		counterparts[model["upstreamModelId"].(string)] = model
	}
	models := data["models"].([]any)
	require.Len(t, models, 66)
	require.Len(t, originals, 66)
	require.Len(t, counterparts, 66)
	seen := map[string]bool{}
	kinds := map[string]int{}
	previousID := ""
	for _, item := range models {
		model := item.(map[string]any)
		upstreamID := model["upstreamModelId"].(string)
		original, exists := originals[upstreamID]
		require.True(t, exists, upstreamID)
		counterpart := counterparts[upstreamID]
		id := model["id"].(string)
		assert.False(t, seen[id], id)
		seen[id] = true
		assert.Greater(t, id, previousID)
		previousID = id
		assert.Equal(t, "ycapi-"+upstreamID, id)
		assert.Equal(t, counterpart["id"], id)
		assert.Equal(t, counterpart["name"], model["name"])
		assert.Equal(t, counterpart["kind"], model["kind"])
		assert.Equal(t, original["param_schema"], model["paramSchema"], upstreamID)
		assert.Equal(t, original["display_name"], model["catalogName"])
		for destination, key := range map[string]string{
			"upstreamPublicId": "public_id", "nameEn": "display_name_en", "nameZh": "display_name_zh", "provider": "provider",
			"description": "description", "descriptionEn": "description_en", "descriptionZh": "description_zh", "inputHintZh": "input_hint_zh",
			"catalogBillingMode": "billing_mode", "catalogBillingUnit": "billing_unit", "iconKey": "icon_key", "tags": "tags", "capabilities": "capabilities",
			"maxPromptChars": "max_prompt_chars", "frameReferenceExclusive": "frame_reference_exclusive",
		} {
			assert.Equal(t, original[key], model[destination], upstreamID+":"+destination)
		}
		linkages := original["linkages"]
		if linkages == nil {
			linkages = []any{}
		}
		assert.Equal(t, linkages, model["linkages"], upstreamID)
		assert.NotContains(t, model, "billingMode")
		assert.NotContains(t, model, "billingUnit")
		kinds[model["kind"].(string)]++
	}
	assert.Equal(t, map[string]int{"text": 40, "image": 10, "video": 13, "audio": 3}, kinds)
	verification := data["verification"].(map[string]any)
	assert.Equal(t, contract["checks"], verification["sourceChecks"])
	assert.Equal(t, metadata["integrationChecks"], verification["catalogIntegrationChecks"])
	execution := data["execution"].(map[string]any)
	assert.Equal(t, contract["mjBlendTransport"], execution["mjBlendTransport"])
	if value, exists := metadata["integrationChecks"]; exists {
		checks, ok := value.(map[string]any)
		require.True(t, ok)
		mjBlend, ok := checks["mjBlend"].(map[string]any)
		require.True(t, ok)
		assert.Equal(t, false, mjBlend["paidGenerationVerified"])
		assert.Equal(t, "free-quote-verified", mjBlend["status"])
		assert.Contains(t, mjBlend["referenceTransport"], "quote params.attachments + image_count")
		assert.Contains(t, mjBlend["referenceTransport"], "invoke outer attachments")
		quoteEvidence, ok := contract["checks"].(map[string]any)["mjBlend"].(map[string]any)
		require.True(t, ok)
		assert.Equal(t, false, quoteEvidence["paidBlendArtifactVerified"])
		assert.Zero(t, quoteEvidence["generationCallsThisRound"])
		assert.Equal(t, float64(2), quoteEvidence["referenceCount"])
		assert.Equal(t, float64(2), quoteEvidence["pricingReferenceImages"])
	}
	if value, exists := contract["mjBlendTransport"]; exists {
		transport, ok := value.(map[string]any)
		require.True(t, ok)
		assert.Contains(t, transport["canonical"], "count = output count")
		assert.Contains(t, transport["quote"], "image_count = distinct real reference count")
		assert.Contains(t, transport["invoke"], "outer attachments:string[]")
		assert.Contains(t, transport["invoke"], "no image_count")
		assert.Contains(t, transport["retail"], "image_count is reference count only; markup uses output images")
	}
	issues, ok := verification["knownIssues"].([]any)
	require.True(t, ok, "knownIssues must remain an array even when every known issue is resolved")
	catalogIssues, ok := metadata["knownIssues"].([]any)
	require.True(t, ok)
	contractIssues, ok := contract["checks"].(map[string]any)["knownIssues"].([]any)
	require.True(t, ok)
	expectedIssues := []any{}
	for _, source := range []struct {
		name   string
		issues []any
	}{{"catalog", catalogIssues}, {"contract", contractIssues}} {
		for _, item := range source.issues {
			original, ok := item.(map[string]any)
			require.True(t, ok)
			expected := make(map[string]any, len(original)+1)
			for key, value := range original {
				expected[key] = value
			}
			expected["evidenceSource"] = source.name
			expectedIssues = append(expectedIssues, expected)
		}
	}
	assert.Len(t, issues, len(catalogIssues)+len(contractIssues))
	assert.Equal(t, expectedIssues, issues)
}
