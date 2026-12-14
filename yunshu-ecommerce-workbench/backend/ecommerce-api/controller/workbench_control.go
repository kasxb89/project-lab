package controller

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

func setWorkbenchRuntimeRoute(router gin.IRouter, auth gin.HandlerFunc) {
	router.GET("/api/yunshu-video/wallet/runtime-config", auth, func(c *gin.Context) {
		result, err := model.GetWorkbenchRuntimeConfig(c.Request.Context())
		if err != nil {
			c.JSON(503, gin.H{"code": "WORKBENCH_CONTROL_UNAVAILABLE"})
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(200, result)
	})
}

// Fixed private paths only: browser input cannot become an upstream URL, owner
// selector, service credential or arbitrary JSON response from the Node service.
func callWorkbenchControl(c *gin.Context, method, path string, body []byte) ([]byte, error) {
	origin, err := workbenchInternalOrigin(os.Getenv("ECOMMERCE_WORKBENCH_INTERNAL_URL"))
	key := os.Getenv("ECOMMERCE_WALLET_KEY")
	if err != nil || len(key) < 32 {
		return nil, errors.New("workbench unavailable")
	}
	request, err := http.NewRequestWithContext(c.Request.Context(), method, origin+"/api/internal/workbench"+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+key)
	request.Header.Set("Accept", "application/json")
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		return nil, errors.New("workbench unavailable")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return nil, errors.New("workbench unavailable")
	}
	result, err := io.ReadAll(io.LimitReader(response.Body, (256<<10)+1))
	if err != nil || len(result) > 256<<10 {
		return nil, errors.New("workbench unavailable")
	}
	return result, nil
}

type workbenchTaskView struct {
	ID          string  `json:"id"`
	OwnerID     string  `json:"ownerId"`
	Collection  string  `json:"collection"`
	Tool        string  `json:"tool"`
	Status      string  `json:"status"`
	Progress    float64 `json:"progress"`
	Stage       string  `json:"stage"`
	ModelID     string  `json:"modelId"`
	Mode        string  `json:"mode"`
	CreatedAt   string  `json:"createdAt"`
	UpdatedAt   string  `json:"updatedAt"`
	OutputCount int     `json:"outputCount"`
}
type workbenchTaskPage struct {
	Schema   int                 `json:"schema"`
	Source   string              `json:"source"`
	Page     int                 `json:"page"`
	PageSize int                 `json:"pageSize"`
	Total    int                 `json:"total"`
	Items    []workbenchTaskView `json:"items"`
}

func GetWorkbenchTasks(c *gin.Context) {
	query := url.Values{}
	for key, values := range c.Request.URL.Query() {
		if len(values) != 1 {
			c.JSON(400, gin.H{"success": false, "message": "任务筛选无效"})
			return
		}
		switch key {
		case "page", "pageSize":
			n, err := strconv.Atoi(values[0])
			if err != nil || n < 1 || key == "pageSize" && n > 100 || n > 1000000 {
				c.JSON(400, gin.H{"success": false, "message": "任务分页无效"})
				return
			}
		case "status":
			if !regexp.MustCompile(`^(queued|running|succeeded|failed|cancelled)$`).MatchString(values[0]) {
				c.JSON(400, gin.H{"success": false, "message": "任务状态无效"})
				return
			}
		default:
			c.JSON(400, gin.H{"success": false, "message": "未知任务筛选"})
			return
		}
		query.Set(key, values[0])
	}
	raw, err := callWorkbenchControl(c, http.MethodGet, "/tasks?"+query.Encode(), nil)
	var result workbenchTaskPage
	if err != nil || common.Unmarshal(raw, &result) != nil || result.Schema != 1 || result.Source != "yunshu-workbench" || len(result.Items) > 100 {
		c.JSON(503, gin.H{"success": false, "message": "创作任务服务暂时不可用"})
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(200, gin.H{"success": true, "data": result})
}
func CancelWorkbenchTask(c *gin.Context) {
	id := c.Param("id")
	if !regexp.MustCompile(`^[a-f0-9-]{36}$`).MatchString(id) {
		c.JSON(400, gin.H{"success": false, "message": "任务编号无效"})
		return
	}
	raw, err := callWorkbenchControl(c, http.MethodPost, "/tasks/"+id+"/cancel", []byte("{}"))
	var result struct {
		Schema int               `json:"schema"`
		Source string            `json:"source"`
		Task   workbenchTaskView `json:"task"`
	}
	if err != nil || common.Unmarshal(raw, &result) != nil || result.Schema != 1 || result.Source != "yunshu-workbench" || result.Task.ID != id {
		c.JSON(503, gin.H{"success": false, "message": "取消失败，请刷新任务状态后核对；已提交的上游任务可能继续执行"})
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(200, gin.H{"success": true, "data": result.Task})
}

type workbenchRuntimeState struct {
	Schema               int                        `json:"schema"`
	Source               string                     `json:"source"`
	Applied              model.WorkbenchConcurrency `json:"applied"`
	ChannelRevision      string                     `json:"channelRevision"`
	ChannelUpdatePending bool                       `json:"channelUpdatePending"`
	Queue                struct {
		Concurrency int `json:"concurrency"`
		Active      int `json:"active"`
		Queued      int `json:"queued"`
	} `json:"queue"`
	Generation struct {
		Maximum        int  `json:"maximum"`
		Active         int  `json:"active"`
		Queued         int  `json:"queued"`
		Unresolved     int  `json:"unresolved"`
		CreationPaused bool `json:"creationPaused"`
	} `json:"generation"`
	LocalMedia struct {
		Maximum int `json:"maximum"`
		Active  int `json:"active"`
		Queued  int `json:"queued"`
	} `json:"localMedia"`
}

func workbenchConcurrencyReply(c *gin.Context, desired model.WorkbenchConcurrency) {
	raw, err := callWorkbenchControl(c, http.MethodGet, "/concurrency", nil)
	var runtime workbenchRuntimeState
	connected := err == nil && common.Unmarshal(raw, &runtime) == nil && runtime.Schema == 1 && runtime.Source == "yunshu-workbench"
	c.Header("Cache-Control", "no-store")
	data := gin.H{"desired": desired, "connected": connected, "pending": !connected || runtime.Applied.Revision != desired.Revision}
	if connected {
		data["runtime"] = runtime
	}
	c.JSON(200, gin.H{"success": true, "data": data})
}
func GetWorkbenchConcurrency(c *gin.Context) {
	v, err := model.GetWorkbenchConcurrency(c.Request.Context())
	if err != nil {
		c.JSON(503, gin.H{"success": false, "message": "工作台并发设置读取失败"})
		return
	}
	workbenchConcurrencyReply(c, v)
}
func SaveWorkbenchConcurrency(c *gin.Context) {
	raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
	var shape map[string]common.RawMessage
	var input struct {
		ExpectedRevision string `json:"expectedRevision"`
		Tasks            int    `json:"tasks"`
		Generation       int    `json:"generation"`
		LocalMedia       int    `json:"localMedia"`
	}
	if err != nil || c.ContentType() != "application/json" || common.Unmarshal(raw, &shape) != nil || len(shape) != 4 || shape["expectedRevision"] == nil || shape["tasks"] == nil || shape["generation"] == nil || shape["localMedia"] == nil || common.Unmarshal(raw, &input) != nil {
		c.JSON(400, gin.H{"success": false, "message": "请提交完整并发设置和当前版本"})
		return
	}
	v, err := model.SaveWorkbenchConcurrency(c.Request.Context(), input.ExpectedRevision, input.Tasks, input.Generation, input.LocalMedia)
	if err != nil {
		status := 503
		message := "并发设置保存失败"
		if errors.Is(err, model.ErrWorkbenchControlConflict) {
			status = 409
			message = "设置已由其他管理员修改，请刷新后重试"
		} else if errors.Is(err, model.ErrWorkbenchControlInput) {
			status = 400
			message = "任务和生成并发范围1–16，本地处理范围1–4"
		}
		c.JSON(status, gin.H{"success": false, "message": message})
		return
	}
	workbenchConcurrencyReply(c, v)
}
