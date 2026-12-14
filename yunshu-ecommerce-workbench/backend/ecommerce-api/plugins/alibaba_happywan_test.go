package plugins_test

import (
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	builtinplugins "github.com/QuantumNous/new-api/plugins"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestAlibabaHappyWan(t *testing.T) {
	source, err := builtinplugins.Source("alibaba")
	require.NoError(t, err)
	registry := jsplugin.NewRegistry()
	plugin, err := registry.RegisterFactory(source, jsplugin.Options{Key: "alibaba"})
	require.NoError(t, err)
	call := func(hook string, args ...any) (map[string]any, error) {
		value, callErr := plugin.Engine.Call(t.Context(), hook, args...)
		if callErr != nil {
			return nil, callErr
		}
		encoded, marshalErr := common.Marshal(value)
		require.NoError(t, marshalErr)
		var result map[string]any
		require.NoError(t, common.Unmarshal(encoded, &result))
		return result, nil
	}
	context := func(model string, body map[string]any) map[string]any {
		return map[string]any{"model": model, "upstreamModel": model, "baseUrl": "https://cn-beijing.maas.qianwenaiapi.com", "apiKey": "fixture-only", "requestBody": body}
	}

	t.Run("models are routed and submit the documented async contract", func(t *testing.T) {
		for _, model := range []string{"happywan", "happywan-prime"} {
			_, found := registry.Generation().LookupEndpoint("POST", "/v1/videos", model)
			require.True(t, found, model)
			result, callErr := call("buildSubmitRequest", context(model, map[string]any{"model": model, "prompt": "a cat", "duration": 45, "ratio": "21:9", "resolution": "720P"}))
			require.NoError(t, callErr)
			assert.Equal(t, "https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/video-generation/video-synthesis", result["url"])
			assert.Equal(t, "enable", result["headers"].(map[string]any)["X-DashScope-Async"])
			body := result["body"].(map[string]any)
			parameters := body["parameters"].(map[string]any)
			assert.Equal(t, model, body["model"])
			assert.Equal(t, "auto", parameters["reference_task_type"])
			assert.Equal(t, float64(45), parameters["duration"])
			assert.NotContains(t, parameters, "prompt_extend")
		}
	})
	t.Run("last-frame-only generation is accepted without weakening Wan3", func(t *testing.T) {
		body := map[string]any{"model": "happywan", "last_frame_url": "https://assets.example.test/end.png", "duration": 2}
		result, callErr := call("buildSubmitRequest", context("happywan", body))
		require.NoError(t, callErr)
		media := result["body"].(map[string]any)["input"].(map[string]any)["media"].([]any)
		assert.Equal(t, "last_frame", media[0].(map[string]any)["type"])
		_, callErr = call("buildSubmitRequest", context("wan3.0-video", body))
		require.Error(t, callErr)
	})
	t.Run("reference limits and incompatible modes fail before submission", func(t *testing.T) {
		media := make([]any, 50)
		for i := range media {
			media[i] = map[string]any{"type": "reference_image", "url": "https://assets.example.test/reference.png"}
		}
		body := map[string]any{"model": "happywan", "media": media, "duration": 5}
		result, callErr := call("buildSubmitRequest", context("happywan", body))
		require.NoError(t, callErr)
		assert.Equal(t, "reference", result["body"].(map[string]any)["parameters"].(map[string]any)["reference_task_type"])
		body["media"] = append(media, media[0])
		_, callErr = call("buildSubmitRequest", context("happywan", body))
		require.Error(t, callErr)
		for _, invalid := range []map[string]any{
			{"prompt": "cat", "duration": 46},
			{"prompt": "cat", "duration": 5, "reference_task_type": "reference"},
			{"prompt": "cat", "duration": 5, "seed": 1},
			{"prompt": "cat", "duration": 5, "return_last_frame": "true"},
			{"prompt": "cat", "duration": 5, "media": []any{map[string]any{"type": "first_frame", "url": "https://assets.example.test/a.png"}, map[string]any{"type": "reference_image", "url": "https://assets.example.test/b.png"}}},
		} {
			_, callErr = call("buildSubmitRequest", context("happywan", invalid))
			require.Error(t, callErr)
		}
	})
	t.Run("edit and extension retain explicit task semantics", func(t *testing.T) {
		media := []any{map[string]any{"type": "reference_video", "url": "https://assets.example.test/source.mp4"}}
		for _, taskType := range []string{"edit", "extend"} {
			body := map[string]any{"prompt": "extend the story", "media": media, "auto_duration": true, "reference_task_type": taskType, "ratio": "adaptive", "return_last_frame": true, "output_format": "mov"}
			result, callErr := call("buildSubmitRequest", context("happywan", body))
			require.NoError(t, callErr)
			parameters := result["body"].(map[string]any)["parameters"].(map[string]any)
			assert.Equal(t, taskType, parameters["reference_task_type"])
			assert.Equal(t, float64(-1), parameters["duration"])
			assert.Equal(t, true, parameters["return_last_frame"])
		}
	})
	t.Run("reservation covers video input and prime settlement uses its actual input rate", func(t *testing.T) {
		media := []any{map[string]any{"type": "reference_video", "url": "https://assets.example.test/source.mp4"}}
		for model, expected := range map[string]float64{"happywan": 90, "happywan-prime": 72} {
			result, callErr := call("extractUsage", context(model, map[string]any{"model": model, "prompt": "cat", "media": media, "auto_duration": true}))
			require.NoError(t, callErr)
			assert.Equal(t, expected, result["seconds"])
		}
		result, callErr := call("extractUsageOnComplete", map[string]any{"model": "happywan-prime"}, nil, map[string]any{"usage": map[string]any{"input_video_duration": 10, "output_video_duration": 15, "SR": 720}})
		require.NoError(t, callErr)
		assert.Equal(t, float64(21), result["seconds"])
		assert.Equal(t, "720P", result["resolution"])
		result, callErr = call("extractUsageOnComplete", map[string]any{"model": "happywan-prime"}, nil, map[string]any{"usage": map[string]any{"input_video_duration": 2, "output_video_duration": 1.8}})
		require.NoError(t, callErr)
		assert.InDelta(t, 3.0, result["seconds"], 1e-9, "editing may produce a fractionally shorter clip")
		result, callErr = call("extractUsageOnComplete", map[string]any{"model": "happywan-prime"}, nil, map[string]any{"usage": map[string]any{"duration": 25, "output_video_duration": 15}})
		require.NoError(t, callErr)
		assert.NotContains(t, result, "seconds", "missing actual input usage must not be inferred as zero")
	})
}
