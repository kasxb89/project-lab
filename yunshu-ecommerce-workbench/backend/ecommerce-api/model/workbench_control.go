package model

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"net/url"
	"sort"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const workbenchControlOption = "WorkbenchRuntimeControl"

var ErrWorkbenchControlInput = errors.New("invalid workbench control")
var ErrWorkbenchControlConflict = errors.New("workbench control changed")

type WorkbenchConcurrency struct {
	Schema     int    `json:"schema"`
	Revision   string `json:"revision"`
	Tasks      int    `json:"tasks"`
	Generation int    `json:"generation"`
	LocalMedia int    `json:"localMedia"`
}

func (v WorkbenchConcurrency) valid() bool {
	return v.Schema == 1 && v.Tasks >= 1 && v.Tasks <= 16 && v.Generation >= 1 && v.Generation <= 16 && v.LocalMedia >= 1 && v.LocalMedia <= 4 && v.Revision == v.revision()
}
func (v WorkbenchConcurrency) revision() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("workbench-concurrency:1:%d:%d:%d", v.Tasks, v.Generation, v.LocalMedia))))
}
func defaultWorkbenchConcurrency() WorkbenchConcurrency {
	v := WorkbenchConcurrency{Schema: 1, Tasks: 2, Generation: 2, LocalMedia: 1}
	v.Revision = v.revision()
	return v
}
func GetWorkbenchConcurrency(ctx context.Context) (WorkbenchConcurrency, error) {
	v := defaultWorkbenchConcurrency()
	raw, err := common.Marshal(v)
	if err != nil {
		return v, err
	}
	if err = DB.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&Option{Key: workbenchControlOption, Value: string(raw)}).Error; err != nil {
		return v, err
	}
	var option Option
	if err = DB.WithContext(ctx).Where("key = ?", workbenchControlOption).Take(&option).Error; err != nil {
		return v, err
	}
	if common.Unmarshal([]byte(option.Value), &v) != nil || !v.valid() {
		return v, ErrWorkbenchControlInput
	}
	return v, nil
}
func SaveWorkbenchConcurrency(ctx context.Context, expected string, tasks, generation, localMedia int) (WorkbenchConcurrency, error) {
	v := WorkbenchConcurrency{Schema: 1, Tasks: tasks, Generation: generation, LocalMedia: localMedia}
	v.Revision = v.revision()
	if !v.valid() || len(expected) != 64 {
		return v, ErrWorkbenchControlInput
	}
	if _, err := GetWorkbenchConcurrency(ctx); err != nil {
		return v, err
	}
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var option Option
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("key = ?", workbenchControlOption).Take(&option).Error; err != nil {
			return err
		}
		var previous WorkbenchConcurrency
		if common.Unmarshal([]byte(option.Value), &previous) != nil || !previous.valid() {
			return ErrWorkbenchControlInput
		}
		if previous.Revision != expected {
			return ErrWorkbenchControlConflict
		}
		raw, err := common.Marshal(v)
		if err != nil {
			return err
		}
		return tx.Model(&Option{}).Where("key = ?", workbenchControlOption).Update("value", string(raw)).Error
	})
	return v, err
}

// WorkbenchChannel is a server-only projection, never an administrator/browser DTO.
// Credentials are used only by the private authenticated runtime endpoint.
type WorkbenchChannel struct {
	ModelID   string `json:"modelId"`
	ChannelID int    `json:"channelId"`
	Kind      string `json:"kind"`
	Protocol  string `json:"protocol"`
	BaseURL   string `json:"baseUrl"`
	Model     string `json:"model"`
	APIKey    string `json:"apiKey"`
}
type WorkbenchRuntimeConfig struct {
	Schema      int                  `json:"schema"`
	Source      string               `json:"source"`
	Revision    string               `json:"revision"`
	Models      []string             `json:"models"`
	Channels    []WorkbenchChannel   `json:"channels"`
	Concurrency WorkbenchConcurrency `json:"concurrency"`
}

func emptyWorkbenchOverride(value *string) bool {
	return value == nil || strings.TrimSpace(*value) == "" || strings.TrimSpace(*value) == "{}" || strings.TrimSpace(*value) == "null"
}
func supportedWorkbenchSetting(channel Channel, id string) bool {
	if emptyWorkbenchOverride(channel.Setting) {
		return true
	}
	// The real channel editor serializes these explicit defaults on every save,
	// including key/base-only edits. Accept only their exact no-op values. A
	// configured proxy, rewrite, transport change or unknown field is not ignored.
	var settings map[string]any
	if common.Unmarshal([]byte(*channel.Setting), &settings) != nil || len(settings) > 8 {
		return false
	}
	if len(settings) == 0 {
		return true
	}
	toApis := channel.Type == 61 && id == "yunshu-internal-gpt-image-2"
	bound := false
	for key, value := range settings {
		switch key {
		case "task_plugin_key":
			plugin, ok := value.(string)
			if !toApis || !ok || plugin != "toapis-image" {
				return false
			}
			bound = true
		case "force_format", "thinking_to_content", "pass_through_body_enabled", "responses_websocket_enabled", "system_prompt_override":
			enabled, ok := value.(bool)
			if !ok || enabled {
				return false
			}
		case "proxy", "system_prompt":
			text, ok := value.(string)
			if !ok || text != "" {
				return false
			}
		default:
			return false
		}
	}
	return !toApis || bound
}
func projectWorkbenchChannel(channel Channel, id string) (WorkbenchChannel, bool) {
	v := WorkbenchChannel{ModelID: id, ChannelID: channel.Id, Model: id, APIKey: strings.TrimSpace(channel.Key)}
	if channel.ChannelInfo.IsMultiKey || v.APIKey == "" || len(v.APIKey) > 4096 || strings.ContainsAny(v.APIKey, "\r\n\x00\t ") || !emptyWorkbenchOverride(channel.ParamOverride) || !emptyWorkbenchOverride(channel.HeaderOverride) || !supportedWorkbenchSetting(channel, id) {
		return v, false
	}
	if channel.ModelMapping != nil && strings.TrimSpace(*channel.ModelMapping) != "" {
		var mapping map[string]string
		if common.Unmarshal([]byte(*channel.ModelMapping), &mapping) != nil {
			return v, false
		}
		if mapped := mapping[id]; mapped != "" {
			v.Model = mapped
		}
	}
	switch id {
	case "yunshu-internal-gpt-image-2":
		if channel.Type != 61 {
			return v, false
		}
		v.Kind = "image"
		v.Protocol = "toapis-images"
		if v.Model == id {
			v.Model = "gpt-image-2"
		}
		if v.Model != "gpt-image-2" {
			return v, false
		}
	case "deepseek-v4.1-flash", "deepseek-flash":
		if channel.Type != 1 || v.Model != id {
			return v, false
		}
		v.Kind = "text"
		v.Protocol = "openai-chat-completions"
	case "happywan", "happywan-prime":
		if channel.Type != 17 || v.Model != id {
			return v, false
		}
		v.Kind = "video"
		v.Protocol = "happywan-videos"
	case "qwen3-tts-flash":
		if channel.Type != 1 && channel.Type != 17 || v.Model != id {
			return v, false
		}
		v.Kind = "audio"
		v.Protocol = "qwen-tts"
	default:
		return v, false
	}
	if len(v.Model) > 160 || strings.ContainsAny(v.Model, " \r\n\t\x00") {
		return v, false
	}
	base := channel.GetBaseURL()
	parsed, err := url.Parse(base)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Opaque != "" || strings.TrimSpace(base) != base {
		return v, false
	}
	loopback := parsed.Hostname() == "localhost"
	if ip := net.ParseIP(parsed.Hostname()); ip != nil {
		loopback = ip.IsLoopback()
	}
	if parsed.Scheme != "https" && !(parsed.Scheme == "http" && loopback) {
		return v, false
	}
	path := strings.TrimRight(parsed.Path, "/")
	if path == "" && (v.Protocol == "toapis-images" || v.Protocol == "openai-chat-completions") {
		path = "/v1"
	}
	if v.Protocol == "toapis-images" && (parsed.Hostname() == "toapis.cn" || parsed.Hostname() == "api.toapis.cn") && (path == "" || path == "/v1") {
		parsed.Host = "api.toapis.cn"
		path = "/v1"
	}
	if v.Protocol == "happywan-videos" {
		if path == "" || path == "/compatible-mode/v1" {
			path = "/api/v1"
		}
		if path != "/api/v1" {
			return v, false
		}
	}
	if v.Protocol == "qwen-tts" {
		if path == "" || path == "/compatible-mode/v1" {
			path = "/api/v1"
		}
		if path != "/api/v1" {
			return v, false
		}
	}
	parsed.Path = path
	parsed.RawPath = ""
	v.BaseURL = strings.TrimRight(parsed.String(), "/")
	return v, true
}
func GetWorkbenchRuntimeConfig(ctx context.Context) (WorkbenchRuntimeConfig, error) {
	result := WorkbenchRuntimeConfig{Schema: 1, Source: "ecommerce-api", Models: []string{}, Channels: []WorkbenchChannel{}}
	var err error
	result.Concurrency, err = GetWorkbenchConcurrency(ctx)
	if err != nil {
		return result, err
	}
	var channels []Channel
	// Ability membership, channel status and deterministic channel priority are
	// evaluated together. Unsupported selected overrides fail closed.
	err = DB.WithContext(ctx).Table("channels").Where("status = ?", common.ChannelStatusEnabled).Where("id IN (?)", DB.Table("abilities").Select("channel_id").Where("\"group\" = ? AND enabled = ?", "product", true)).Order("COALESCE(priority,0) DESC").Order("id ASC").Find(&channels).Error
	if err != nil {
		return result, err
	}
	seen := map[string]bool{}
	for _, channel := range channels {
		for _, id := range channel.GetModels() {
			if seen[id] {
				continue
			}
			var count int64
			if err = DB.WithContext(ctx).Table("abilities").Where("channel_id = ? AND model = ? AND \"group\" = ? AND enabled = ?", channel.Id, id, "product", true).Count(&count).Error; err != nil {
				return result, err
			}
			if count == 0 {
				continue
			}
			seen[id] = true
			if projected, ok := projectWorkbenchChannel(channel, id); ok {
				result.Channels = append(result.Channels, projected)
				result.Models = append(result.Models, id)
			}
		}
	}
	sort.Strings(result.Models)
	sort.Slice(result.Channels, func(i, j int) bool { return result.Channels[i].ModelID < result.Channels[j].ModelID })
	raw, err := common.Marshal(result.Channels)
	if err != nil {
		return result, err
	}
	result.Revision = fmt.Sprintf("%x", sha256.Sum256(raw))
	return result, nil
}
