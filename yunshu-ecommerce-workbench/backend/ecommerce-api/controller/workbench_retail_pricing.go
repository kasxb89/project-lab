package controller

import (
	"errors"
	"io"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

func writeWorkbenchRetailError(c *gin.Context, err error) {
	status, code := http.StatusServiceUnavailable, "SALE_PRICE_UNAVAILABLE"
	switch {
	case errors.Is(err, model.ErrWorkbenchSaleQuoteExpired):
		status, code = http.StatusConflict, "SALE_QUOTE_EXPIRED"
	case errors.Is(err, model.ErrWorkbenchSaleQuoteStale), errors.Is(err, model.ErrWorkbenchRetailConflict):
		status, code = http.StatusConflict, "SALE_PRICE_CHANGED"
	case errors.Is(err, model.ErrWorkbenchRetailInput):
		status, code = http.StatusBadRequest, "SALE_QUOTE_INVALID"
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(status, gin.H{"success": false, "code": code, "message": code})
}

func GetWorkbenchRetailPrices(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	availability, err := fetchWorkbenchMediaAvailability(c.Request.Context())
	if err != nil {
		writeWorkbenchRetailError(c, err)
		return
	}
	book, err := model.GetWorkbenchRetailPrices(c.Request.Context())
	if err != nil {
		writeWorkbenchRetailError(c, err)
		return
	}
	common.ApiSuccess(c, availableWorkbenchRetailBook(book, availability))
}

func SaveWorkbenchRetailPrices(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if c.ContentType() != "application/json" {
		writeWorkbenchRetailError(c, model.ErrWorkbenchRetailInput)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, model.MaxWorkbenchRetailBytes))
	var shape map[string]common.RawMessage
	var request struct {
		ExpectedRevision string                        `json:"expectedRevision"`
		Entries          []model.WorkbenchRetailChange `json:"entries"`
	}
	if err != nil || common.Unmarshal(body, &shape) != nil || len(shape) != 2 || shape["expectedRevision"] == nil || shape["entries"] == nil || common.Unmarshal(body, &request) != nil {
		writeWorkbenchRetailError(c, model.ErrWorkbenchRetailInput)
		return
	}
	var entries []map[string]common.RawMessage
	if common.Unmarshal(shape["entries"], &entries) != nil {
		writeWorkbenchRetailError(c, model.ErrWorkbenchRetailInput)
		return
	}
	for _, entry := range entries {
		if len(entry) != 2 || entry["id"] == nil || entry["priceCny"] == nil {
			writeWorkbenchRetailError(c, model.ErrWorkbenchRetailInput)
			return
		}
	}
	availability, err := fetchWorkbenchMediaAvailability(c.Request.Context())
	if err != nil {
		writeWorkbenchRetailError(c, err)
		return
	}
	current, err := model.GetWorkbenchRetailPrices(c.Request.Context())
	if err != nil {
		writeWorkbenchRetailError(c, err)
		return
	}
	allowed := make(map[string]bool)
	for _, entry := range availableWorkbenchRetailBook(current, availability).Entries {
		allowed[entry.ID] = true
	}
	for _, entry := range request.Entries {
		if !allowed[entry.ID] {
			writeWorkbenchRetailError(c, model.ErrWorkbenchRetailInput)
			return
		}
	}
	book, err := model.SaveWorkbenchRetailPrices(c.Request.Context(), request.ExpectedRevision, request.Entries)
	if err != nil {
		writeWorkbenchRetailError(c, err)
		return
	}
	ids := make([]string, 0, len(request.Entries))
	for _, entry := range request.Entries {
		ids = append(ids, entry.ID)
	}
	recordManageAudit(c, "workbench.retail_pricing.update", map[string]any{"previous_revision": request.ExpectedRevision, "revision": book.Revision, "entry_ids": ids})
	common.ApiSuccess(c, availableWorkbenchRetailBook(book, availability))
}
