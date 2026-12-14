package controller

import (
	"errors"
	"net/http"
	"os"

	"github.com/QuantumNous/new-api/common"
	yunshucatalog "github.com/QuantumNous/new-api/yunshu/catalog"
	"github.com/gin-gonic/gin"
)

var yunshuModelCatalogSnapshot, yunshuModelCatalogSnapshotError = loadYunshuModelCatalogSnapshot()

func loadYunshuModelCatalogSnapshot() (common.RawMessage, error) {
	data, err := yunshucatalog.Snapshot()
	if err != nil {
		return nil, err
	}
	var snapshot struct {
		Schema int                 `json:"schema"`
		Count  int                 `json:"count"`
		Models []common.RawMessage `json:"models"`
	}
	if err := common.Unmarshal(data, &snapshot); err != nil {
		return nil, err
	}
	if snapshot.Schema != 1 || snapshot.Count < 1 || snapshot.Count > 1000 || len(snapshot.Models) != snapshot.Count {
		return nil, errors.New("invalid embedded Yunshu model catalog")
	}
	return common.RawMessage(data), nil
}

// GetYunshuModelCatalog returns a deterministic administrator price mirror. The
// router requires an administrator browser session. Node alone owns execution,
// live quotes and markup; inclusion never implies a configured Go relay model.
func GetYunshuModelCatalog(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	if os.Getenv("YUNSHU_VIDEO_MODE") != "1" {
		c.JSON(http.StatusNotFound, gin.H{"success": false, "message": "Not found"})
		return
	}
	if yunshuModelCatalogSnapshotError != nil {
		common.ApiErrorStatus(c, http.StatusServiceUnavailable, common.NewMessage("Failed to load client model catalog"))
		return
	}
	common.ApiSuccess(c, yunshuModelCatalogSnapshot)
}
