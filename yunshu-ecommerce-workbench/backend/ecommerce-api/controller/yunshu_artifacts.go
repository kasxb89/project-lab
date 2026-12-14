package controller

import (
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

const yunshuArtifactResponseLimit = 2 << 20

var (
	yunshuArtifactID         = regexp.MustCompile(`^[a-f0-9]{64}$`)
	yunshuArtifactToken      = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)
	yunshuArtifactSource     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	yunshuArtifactErrorCode  = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)
	yunshuArtifactHTTPClient = &http.Client{
		Timeout:       5 * time.Second,
		Transport:     &http.Transport{Proxy: nil, ResponseHeaderTimeout: 4 * time.Second, MaxResponseHeaderBytes: 16 << 10},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
)

type yunshuArtifactBridgeConfig struct {
	BaseURL          string `json:"baseUrl"`
	TokenFile        string `json:"tokenFile"`
	SourceID         string `json:"sourceId"`
	CommerceSourceID string `json:"commerceSourceId,omitempty"`
}

type yunshuArtifactRefs struct {
	TaskID     string `json:"taskId,omitempty"`
	ProjectID  string `json:"projectId,omitempty"`
	Tool       string `json:"tool,omitempty"`
	Collection string `json:"collection,omitempty"`
}

// Only this projection crosses the service boundary. Provider payloads,
// local paths, prompts and credentials are never forwarded from the index.
type yunshuArtifact struct {
	ID          string             `json:"id"`
	SourceID    string             `json:"sourceId"`
	OwnerID     string             `json:"ownerId"`
	Namespace   string             `json:"namespace"`
	ResourceID  string             `json:"resourceId"`
	Type        string             `json:"type"`
	Mime        string             `json:"mime"`
	Name        string             `json:"name"`
	Size        int64              `json:"size"`
	Width       *float64           `json:"width,omitempty"`
	Height      *float64           `json:"height,omitempty"`
	Duration    *float64           `json:"duration,omitempty"`
	Status      string             `json:"status"`
	SHA256      *string            `json:"sha256"`
	CreatedAt   string             `json:"createdAt"`
	UploadedAt  *string            `json:"uploadedAt"`
	Attempts    int                `json:"attempts"`
	NextRetryAt *string            `json:"nextRetryAt"`
	ErrorCode   *string            `json:"errorCode"`
	Refs        yunshuArtifactRefs `json:"refs"`
}

type yunshuArtifactList struct {
	Items    []yunshuArtifact `json:"items"`
	Total    int64            `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"pageSize"`
	Since    string           `json:"since"`
}

type yunshuArtifactLink struct {
	URL       string `json:"url"`
	ExpiresAt string `json:"expiresAt"`
}

func readYunshuArtifactPrivateFile(path string, limit int64) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("invalid private file")
	}
	before, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() || before.Mode().Perm()&0077 != 0 || before.Size() > limit {
		return nil, errors.New("invalid private file")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	after, err := file.Stat()
	if err != nil || !os.SameFile(before, after) || !after.Mode().IsRegular() || after.Mode().Perm()&0077 != 0 {
		return nil, errors.New("private file changed")
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("invalid private file")
	}
	return data, nil
}

func requestYunshuArtifactBridge(c *gin.Context, path string, query url.Values, destination any) bool {
	configBytes, err := readYunshuArtifactPrivateFile(os.Getenv("YUNSHU_OSS_BRIDGE_CONFIG"), 16<<10)
	var config yunshuArtifactBridgeConfig
	if err != nil || common.Unmarshal(configBytes, &config) != nil || !yunshuArtifactSource.MatchString(config.SourceID) ||
		(config.BaseURL != "http://127.0.0.1:4182" && config.BaseURL != "http://127.0.0.1:4182/") {
		writeYunshuArtifactError(c, http.StatusServiceUnavailable, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		return false
	}
	tokenBytes, err := readYunshuArtifactPrivateFile(config.TokenFile, 1024)
	token := strings.TrimSpace(string(tokenBytes))
	if err != nil || !yunshuArtifactToken.MatchString(token) {
		writeYunshuArtifactError(c, http.StatusServiceUnavailable, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		return false
	}
	// A fixed origin, path chosen by the handler, and no environment proxy
	// prevent browser parameters or redirects from moving the service credential.
	request, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, "http://127.0.0.1:4182"+path+"?"+query.Encode(), nil)
	if err != nil {
		writeYunshuArtifactError(c, http.StatusBadGateway, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		return false
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Accept", "application/json")
	response, err := yunshuArtifactHTTPClient.Do(request)
	if err != nil {
		writeYunshuArtifactError(c, http.StatusBadGateway, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		return false
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusNotFound {
			writeYunshuArtifactError(c, http.StatusNotFound, "ARTIFACT_NOT_READY", "Artifact is not archived yet")
		} else {
			writeYunshuArtifactError(c, http.StatusBadGateway, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		}
		return false
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, yunshuArtifactResponseLimit+1))
	if err != nil || len(data) > yunshuArtifactResponseLimit || common.Unmarshal(data, destination) != nil {
		writeYunshuArtifactError(c, http.StatusBadGateway, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		return false
	}
	return true
}

func writeYunshuArtifactError(c *gin.Context, status int, code, message string) {
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.JSON(status, gin.H{"success": false, "code": code, "message": message})
}

func GetYunshuArtifacts(c *gin.Context) {
	query := url.Values{}
	for name, fallback := range map[string]int{"page": 1, "pageSize": 25} {
		value := fallback
		if raw := c.Query(name); raw != "" {
			parsed, err := strconv.Atoi(raw)
			if err != nil {
				writeYunshuArtifactError(c, 400, "INVALID_ARTIFACT_FILTER", "Invalid artifact filters")
				return
			}
			value = parsed
		}
		if value < 1 || (name == "pageSize" && value > 100) || value > 1000000 {
			writeYunshuArtifactError(c, 400, "INVALID_ARTIFACT_FILTER", "Invalid artifact filters")
			return
		}
		query.Set(name, strconv.Itoa(value))
	}
	for name, allowed := range map[string][]string{"type": {"image", "video", "audio"}, "status": {"pending", "archiving", "failed", "archived"}} {
		if value := c.Query(name); value != "" && value != "all" {
			if !slices.Contains(allowed, value) {
				writeYunshuArtifactError(c, 400, "INVALID_ARTIFACT_FILTER", "Invalid artifact filters")
				return
			}
			query.Set(name, value)
		}
	}
	if source := c.Query("source"); source != "" && source != "all" {
		if !yunshuArtifactSource.MatchString(source) {
			writeYunshuArtifactError(c, 400, "INVALID_ARTIFACT_FILTER", "Invalid artifact filters")
			return
		}
		query.Set("source", source)
	}
	if search := c.Query("search"); search != "" {
		if len(search) > 256 || strings.ContainsAny(search, "\x00\r\n") {
			writeYunshuArtifactError(c, 400, "INVALID_ARTIFACT_FILTER", "Invalid artifact filters")
			return
		}
		query.Set("search", strings.TrimSpace(search))
	}
	var result yunshuArtifactList
	if !requestYunshuArtifactBridge(c, "/artifacts", query, &result) {
		return
	}
	if result.Items == nil {
		result.Items = []yunshuArtifact{}
	}
	if len(result.Items) > 100 || result.Total < 0 || result.Page < 1 || result.PageSize < 1 || result.PageSize > 100 {
		writeYunshuArtifactError(c, 502, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		return
	}
	for index := range result.Items {
		item := &result.Items[index]
		if !yunshuArtifactID.MatchString(item.ID) || !slices.Contains([]string{"image", "video", "audio"}, item.Type) ||
			!slices.Contains([]string{"pending", "archiving", "failed", "archived"}, item.Status) || item.Size < 0 || len(item.Name) > 1024 || len(item.Mime) > 128 {
			writeYunshuArtifactError(c, 502, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
			return
		}
		if item.ErrorCode != nil && !yunshuArtifactErrorCode.MatchString(*item.ErrorCode) {
			item.ErrorCode = nil
		}
	}
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	common.ApiSuccess(c, result)
}

func GetYunshuArtifactLink(c *gin.Context) {
	id := c.Param("id")
	download, method := c.DefaultQuery("download", "0"), c.DefaultQuery("method", "GET")
	if !yunshuArtifactID.MatchString(id) || (download != "0" && download != "1") || (method != "GET" && method != "HEAD") {
		writeYunshuArtifactError(c, 400, "INVALID_ARTIFACT_FILTER", "Invalid artifact filters")
		return
	}
	var link yunshuArtifactLink
	if !requestYunshuArtifactBridge(c, "/artifacts/"+id+"/link", url.Values{"download": {download}, "method": {method}}, &link) {
		return
	}
	parsed, err := url.Parse(link.URL)
	expires, expiryErr := time.Parse(time.RFC3339Nano, link.ExpiresAt)
	if err != nil || parsed == nil || parsed.Scheme != "https" || parsed.Host != yunshuArtifactHost() || parsed.User != nil || parsed.Fragment != "" ||
		len(link.URL) > 8192 || expiryErr != nil || !expires.After(time.Now()) || expires.After(time.Now().Add(15*time.Minute)) {
		writeYunshuArtifactError(c, 502, "ARTIFACT_LIBRARY_UNAVAILABLE", "Artifact library is unavailable")
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.Header("Referrer-Policy", "no-referrer")
	c.Header("X-Content-Type-Options", "nosniff")
	common.ApiSuccess(c, link)
}

func yunshuArtifactHost() string {
	if host := strings.TrimSpace(os.Getenv("YUNSHU_ARTIFACT_HOST")); host != "" {
		return host
	}
	return "oss.example.invalid"
}
