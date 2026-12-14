package model

import (
	"context"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Captured by invoking the actual web buildSettingJSON with its default form
// values, not a copy of this Go projection's implementation.
const workbenchNativeDefaultSetting = `{"force_format":false,"thinking_to_content":false,"proxy":"","pass_through_body_enabled":false,"responses_websocket_enabled":false,"system_prompt":"","system_prompt_override":false}`
const workbenchNativeImageSetting = `{"task_plugin_key":"toapis-image","force_format":false,"thinking_to_content":false,"proxy":"","pass_through_body_enabled":false,"responses_websocket_enabled":false,"system_prompt":"","system_prompt_override":false}`

func TestWorkbenchControlNativeFormDefaults(t *testing.T) {
	base := "https://supplier.fixture.invalid"
	for _, test := range []struct {
		typeID         int
		model, setting string
	}{
		{1, "deepseek-v4.1-flash", workbenchNativeDefaultSetting},
		{1, "deepseek-flash", workbenchNativeDefaultSetting},
		{17, "happywan", workbenchNativeDefaultSetting},
		{17, "happywan-prime", workbenchNativeDefaultSetting},
		{17, "qwen3-tts-flash", workbenchNativeDefaultSetting},
		{61, "yunshu-internal-gpt-image-2", workbenchNativeImageSetting},
	} {
		t.Run(test.model, func(t *testing.T) {
			channel := Channel{Id: 1, Type: test.typeID, Key: "synthetic-new-form-key", BaseURL: &base, Setting: &test.setting}
			projected, ok := projectWorkbenchChannel(channel, test.model)
			require.True(t, ok)
			assert.Equal(t, "synthetic-new-form-key", projected.APIKey)
			for _, legacy := range []*string{nil, common.GetPointer("{}"), common.GetPointer("{ }"), common.GetPointer("")} {
				old := channel
				old.Setting = legacy
				_, allowed := projectWorkbenchChannel(old, test.model)
				assert.True(t, allowed, "legacy empty setting remains compatible")
			}
			for _, field := range []string{"force_format", "thinking_to_content", "pass_through_body_enabled", "responses_websocket_enabled", "system_prompt_override", "proxy", "system_prompt"} {
				t.Run(field, func(t *testing.T) {
					var values map[string]any
					require.NoError(t, common.Unmarshal([]byte(test.setting), &values))
					var invalid []any
					if field == "proxy" || field == "system_prompt" {
						invalid = []any{"nonempty", false, nil}
					} else {
						invalid = []any{true, "false", nil}
					}
					for _, value := range invalid {
						values[field] = value
						raw, err := common.Marshal(values)
						require.NoError(t, err)
						setting := string(raw)
						changed := channel
						changed.Setting = &setting
						_, allowed := projectWorkbenchChannel(changed, test.model)
						assert.False(t, allowed, "nondefault or mistyped %s must not be ignored", field)
					}
				})
			}
			for _, extra := range []string{`"unknown_default":false`, `"http_protocol":"auto"`, `"tls_insecure_skip_verify":false`} {
				setting := strings.TrimSuffix(test.setting, "}") + "," + extra + "}"
				changed := channel
				changed.Setting = &setting
				_, allowed := projectWorkbenchChannel(changed, test.model)
				assert.False(t, allowed, "unrecognized fields remain unsupported")
			}
			if test.typeID != 61 {
				for _, plugin := range []string{"toapis-image", ""} {
					var values map[string]any
					require.NoError(t, common.Unmarshal([]byte(test.setting), &values))
					values["task_plugin_key"] = plugin
					raw, err := common.Marshal(values)
					require.NoError(t, err)
					setting := string(raw)
					changed := channel
					changed.Setting = &setting
					_, allowed := projectWorkbenchChannel(changed, test.model)
					assert.False(t, allowed)
				}
			}
		})
	}
}

func TestWorkbenchControlChannelProjection(t *testing.T) {
	base := "https://toapis.cn"
	c := Channel{Id: 1, Type: 61, Key: "synthetic-secret", BaseURL: &base}
	v, ok := projectWorkbenchChannel(c, "yunshu-internal-gpt-image-2")
	require.True(t, ok)
	assert.Equal(t, "https://api.toapis.cn/v1", v.BaseURL)
	assert.Equal(t, "gpt-image-2", v.Model)
	custom := "https://supplier.fixture.invalid/my/v1"
	c.BaseURL = &custom
	v, ok = projectWorkbenchChannel(c, "yunshu-internal-gpt-image-2")
	require.True(t, ok)
	assert.Equal(t, custom, v.BaseURL)
	customRoot := "https://supplier.fixture.invalid"
	c.BaseURL = &customRoot
	v, ok = projectWorkbenchChannel(c, "yunshu-internal-gpt-image-2")
	require.True(t, ok)
	assert.Equal(t, customRoot+"/v1", v.BaseURL)
	for _, address := range []string{"http://supplier.fixture.invalid/v1", "https://user:pass@supplier.fixture.invalid/v1", "https://supplier.fixture.invalid/v1?key=x"} {
		c.BaseURL = &address
		_, ok = projectWorkbenchChannel(c, "yunshu-internal-gpt-image-2")
		assert.False(t, ok)
	}
	c.BaseURL = &base
	c.ChannelInfo.IsMultiKey = true
	_, ok = projectWorkbenchChannel(c, "yunshu-internal-gpt-image-2")
	assert.False(t, ok)
	c.ChannelInfo.IsMultiKey = false
	override := `{"Authorization":"secret"}`
	c.HeaderOverride = &override
	_, ok = projectWorkbenchChannel(c, "yunshu-internal-gpt-image-2")
	assert.False(t, ok)
	for _, id := range []string{"happywan", "happywan-prime", "qwen3-tts-flash"} {
		c = Channel{Id: 3, Type: 17, Key: "synthetic-video-key", BaseURL: &base}
		v, ok = projectWorkbenchChannel(c, id)
		require.True(t, ok)
		assert.Equal(t, "https://toapis.cn/api/v1", v.BaseURL)
	}
	c = Channel{Id: 2, Type: 1, Key: "synthetic-text-key", BaseURL: &base}
	_, ok = projectWorkbenchChannel(c, "unknown-text-model")
	assert.False(t, ok)
	mapping := `{"deepseek-v4.1-flash":"different-model"}`
	c.ModelMapping = &mapping
	_, ok = projectWorkbenchChannel(c, "deepseek-v4.1-flash")
	assert.False(t, ok)
}

func TestWorkbenchControlToApisProductionSettings(t *testing.T) {
	base := "https://toapis.cn"
	for _, test := range []struct {
		name    string
		setting string
		typeID  int
		allowed bool
	}{
		{name: "production binding with no proxy", setting: `{"task_plugin_key":"toapis-image","proxy":""}`, typeID: 61, allowed: true},
		{name: "binding with omitted default proxy", setting: `{"task_plugin_key":"toapis-image"}`, typeID: 61, allowed: true},
		{name: "nonempty proxy", setting: `{"task_plugin_key":"toapis-image","proxy":"https://proxy.fixture.invalid"}`, typeID: 61},
		{name: "proxy must be a string", setting: `{"task_plugin_key":"toapis-image","proxy":null}`, typeID: 61},
		{name: "different plugin", setting: `{"task_plugin_key":"other-image","proxy":""}`, typeID: 61},
		{name: "unknown setting", setting: `{"task_plugin_key":"toapis-image","proxy":"","extra":false}`, typeID: 61},
		{name: "unimplemented transport option", setting: `{"task_plugin_key":"toapis-image","http_protocol":"http1"}`, typeID: 61},
		{name: "invalid JSON", setting: `{"task_plugin_key":`, typeID: 61},
		{name: "binding on another channel type", setting: `{"task_plugin_key":"toapis-image","proxy":""}`, typeID: 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			channel := Channel{Id: 1, Type: test.typeID, Key: "synthetic-image-key", BaseURL: &base, Setting: &test.setting}
			projected, ok := projectWorkbenchChannel(channel, "yunshu-internal-gpt-image-2")
			assert.Equal(t, test.allowed, ok)
			if test.allowed {
				assert.Equal(t, "toapis-images", projected.Protocol)
				assert.Equal(t, "gpt-image-2", projected.Model)
				assert.Equal(t, "https://api.toapis.cn/v1", projected.BaseURL)
			}
		})
	}
}

// A fresh synthetic PostgreSQL schema only. Never fall back to a local fixture
// database, and never operate on a production-named database.
func TestWorkbenchControlPostgres(t *testing.T) {
	dsn := os.Getenv("WORKBENCH_CONTROL_TEST_DSN")
	if dsn == "" {
		t.Skip("fresh synthetic PostgreSQL DSN not configured")
	}
	db, err := gorm.Open(postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
	var name string
	require.NoError(t, db.Raw("SELECT current_database()").Scan(&name).Error)
	require.True(t, strings.HasPrefix(name, "codex_"), "only a disposable Codex test database is permitted")
	const schema = "workbench_control_form_save_bridge"
	require.NoError(t, db.Exec("CREATE SCHEMA "+schema).Error)
	t.Cleanup(func() {
		require.NoError(t, db.Exec("SET search_path TO public").Error)
		require.NoError(t, db.Exec("DROP SCHEMA "+schema+" CASCADE").Error)
	})
	require.NoError(t, db.Exec("SET search_path TO "+schema).Error)
	require.NoError(t, db.AutoMigrate(&Option{}, &Channel{}, &Ability{}))
	previousDB := DB
	DB = db
	t.Cleanup(func() { DB = previousDB })
	ctx := context.Background()
	initial, err := GetWorkbenchConcurrency(ctx)
	require.NoError(t, err)
	assert.Equal(t, 2, initial.Tasks)
	saved, err := SaveWorkbenchConcurrency(ctx, initial.Revision, 4, 3, 2)
	require.NoError(t, err)
	assert.NotEqual(t, initial.Revision, saved.Revision)
	_, err = SaveWorkbenchConcurrency(ctx, initial.Revision, 1, 1, 1)
	assert.ErrorIs(t, err, ErrWorkbenchControlConflict)
	_, err = SaveWorkbenchConcurrency(ctx, saved.Revision, 17, 1, 1)
	assert.ErrorIs(t, err, ErrWorkbenchControlInput)
	read, err := GetWorkbenchConcurrency(ctx)
	require.NoError(t, err)
	assert.Equal(t, saved, read)
	base := "https://maas.qianwenaiapi.com"
	priority := int64(1)
	channels := []Channel{{Id: 1, Type: 17, Key: "synthetic-key-a", BaseURL: &base, Models: "happywan,happywan-prime", Status: common.ChannelStatusEnabled, Priority: &priority}, {Id: 2, Type: 1, Key: "synthetic-text", BaseURL: &base, Models: "deepseek-v4.1-flash", Status: common.ChannelStatusEnabled}, {Id: 3, Type: 17, Key: "synthetic-tts", BaseURL: &base, Models: "qwen3-tts-flash", Status: common.ChannelStatusEnabled}}
	imageBase, imageSetting := "https://toapis.cn", `{"task_plugin_key":"toapis-image","proxy":""}`
	channels = append(channels, Channel{Id: 4, Type: 61, Key: "synthetic-image", BaseURL: &imageBase, Models: "yunshu-internal-gpt-image-2", Status: common.ChannelStatusEnabled, Setting: &imageSetting})
	for _, channel := range channels {
		require.NoError(t, db.Create(&channel).Error)
		for _, id := range channel.GetModels() {
			require.NoError(t, db.Create(&Ability{Group: "product", Model: id, ChannelId: channel.Id, Enabled: true}).Error)
		}
	}
	first, err := GetWorkbenchRuntimeConfig(ctx)
	require.NoError(t, err)
	assert.Len(t, first.Channels, 5)
	assert.Contains(t, first.Models, "yunshu-internal-gpt-image-2")
	assert.Equal(t, saved, first.Concurrency)
	// The real channel editor always submits Setting, even if only key/base URL
	// changed. Exercise the same Go Channel.Update persistence path for all four
	// channel types/models and preserve their enabled product abilities.
	for _, channel := range channels {
		setting := workbenchNativeDefaultSetting
		if channel.Type == 61 {
			setting = workbenchNativeImageSetting
		}
		updatedBase := "https://updated-" + strconv.Itoa(channel.Id) + ".fixture.invalid"
		channel.BaseURL = &updatedBase
		channel.Key = "synthetic-form-updated-" + strconv.Itoa(channel.Id)
		channel.Setting = &setting
		channel.Group = "product"
		require.NoError(t, channel.ValidateSettings())
		require.NoError(t, channel.Update())
	}
	afterFormSave, err := GetWorkbenchRuntimeConfig(ctx)
	require.NoError(t, err)
	assert.Equal(t, []string{"deepseek-v4.1-flash", "happywan", "happywan-prime", "qwen3-tts-flash", "yunshu-internal-gpt-image-2"}, afterFormSave.Models)
	assert.Len(t, afterFormSave.Channels, 5)
	assert.NotEqual(t, first.Revision, afterFormSave.Revision)
	for _, channel := range afterFormSave.Channels {
		assert.Equal(t, "synthetic-form-updated-"+strconv.Itoa(channel.ChannelID), channel.APIKey)
		assert.Contains(t, channel.BaseURL, "updated-"+strconv.Itoa(channel.ChannelID)+".fixture.invalid")
	}
	require.NoError(t, db.Model(&Channel{}).Where("id = ?", 1).Update("key", "synthetic-key-b").Error)
	second, err := GetWorkbenchRuntimeConfig(ctx)
	require.NoError(t, err)
	assert.NotEqual(t, first.Revision, second.Revision)
	require.NoError(t, db.Model(&Ability{}).Where("channel_id = ? AND model = ?", 1, "happywan").Update("enabled", false).Error)
	third, err := GetWorkbenchRuntimeConfig(ctx)
	require.NoError(t, err)
	assert.NotContains(t, third.Models, "happywan")
	assert.Contains(t, third.Models, "happywan-prime")
	require.NoError(t, db.Model(&Channel{}).Where("id = ?", 1).Update("status", common.ChannelStatusManuallyDisabled).Error)
	fourth, err := GetWorkbenchRuntimeConfig(ctx)
	require.NoError(t, err)
	assert.NotContains(t, fourth.Models, "happywan-prime")
}
