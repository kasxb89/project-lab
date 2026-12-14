package controller

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/model"
)

type workbenchMediaOffer struct {
	OfferID    string `json:"offerId"`
	SpecID     string `json:"specId"`
	Resolution string `json:"resolution,omitempty"`
}

type workbenchMediaModel struct {
	Kind        string                `json:"kind"`
	ModelID     string                `json:"modelId"`
	Resolutions []string              `json:"resolutions"`
	Offers      []workbenchMediaOffer `json:"offers"`
}

type workbenchMediaAvailability struct {
	Schema int                   `json:"schema"`
	Source string                `json:"source"`
	AsOf   string                `json:"asOf"`
	Models []workbenchMediaModel `json:"models"`
}

func workbenchInternalOrigin(raw string) (string, error) {
	parsed, err := url.Parse(raw)
	if err != nil || raw == "" || strings.TrimSpace(raw) != raw || strings.ContainsAny(raw, "?#") || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" || parsed.Opaque != "" || parsed.Path != "" && parsed.Path != "/" || parsed.RawPath != "" {
		return "", model.ErrWorkbenchSaleUnavailable
	}
	loopback := parsed.Hostname() == "localhost"
	if address := net.ParseIP(parsed.Hostname()); address != nil {
		loopback = address.IsLoopback()
	}
	if parsed.Scheme != "https" && !(parsed.Scheme == "http" && loopback) {
		return "", model.ErrWorkbenchSaleUnavailable
	}
	return parsed.Scheme + "://" + parsed.Host, nil
}

func availabilityText(value string, maximum int) bool {
	return value != "" && len(value) <= maximum && strings.TrimSpace(value) == value && !strings.ContainsAny(value, "\r\n\x00\t")
}

// Query the Node control plane before opening a pricing transaction: its model
// refresh can itself call the Go wallet's model-availability endpoint.
func fetchWorkbenchMediaAvailability(ctx context.Context) (workbenchMediaAvailability, error) {
	var result workbenchMediaAvailability
	origin, err := workbenchInternalOrigin(os.Getenv("ECOMMERCE_WORKBENCH_INTERNAL_URL"))
	key := os.Getenv("ECOMMERCE_WALLET_KEY")
	if err != nil || len(key) < 32 || strings.TrimSpace(key) != key || strings.ContainsAny(key, "\r\n\x00") {
		return result, model.ErrWorkbenchSaleUnavailable
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/api/internal/media-availability", nil)
	if err != nil {
		return result, model.ErrWorkbenchSaleUnavailable
	}
	request.Header.Set("Authorization", "Bearer "+key)
	request.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(request)
	if err != nil {
		return result, model.ErrWorkbenchSaleUnavailable
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.ContentLength > 128<<10 {
		return result, model.ErrWorkbenchSaleUnavailable
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, (128<<10)+1))
	if err != nil || len(body) > 128<<10 {
		return result, model.ErrWorkbenchSaleUnavailable
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&result) != nil || decoder.Decode(new(any)) != io.EOF || result.Schema != 1 || result.Source != "yunshu-workbench" || result.Models == nil || len(result.Models) > 1000 || !availabilityText(result.AsOf, 64) {
		return result, model.ErrWorkbenchSaleUnavailable
	}
	at, err := time.Parse(time.RFC3339Nano, result.AsOf)
	if err != nil || time.Since(at) > time.Minute || time.Until(at) > 5*time.Second {
		return result, model.ErrWorkbenchSaleUnavailable
	}
	models := map[string]bool{}
	for _, entry := range result.Models {
		id := entry.Kind + "\x00" + entry.ModelID
		if entry.Kind != "image" && entry.Kind != "video" && entry.Kind != "audio" || !availabilityText(entry.ModelID, 300) || models[id] || entry.Resolutions == nil || len(entry.Resolutions) > 32 || entry.Offers == nil || len(entry.Offers) > 2000 {
			return result, model.ErrWorkbenchSaleUnavailable
		}
		models[id] = true
		resolutions, offers := map[string]bool{}, map[string]bool{}
		for _, resolution := range entry.Resolutions {
			resolution = strings.ToLower(resolution)
			if !availabilityText(resolution, 64) || resolutions[resolution] {
				return result, model.ErrWorkbenchSaleUnavailable
			}
			resolutions[resolution] = true
		}
		for _, offer := range entry.Offers {
			id := offer.OfferID + "\x00" + offer.SpecID + "\x00" + strings.ToLower(offer.Resolution)
			if !availabilityText(offer.OfferID, 256) || !availabilityText(offer.SpecID, 256) || offer.Resolution != "" && !availabilityText(offer.Resolution, 64) || offers[id] {
				return result, model.ErrWorkbenchSaleUnavailable
			}
			offers[id] = true
		}
	}
	return result, nil
}

func availableWorkbenchRetailBook(book model.WorkbenchRetailBook, availability workbenchMediaAvailability) model.WorkbenchRetailBook {
	visible := book
	visible.Entries = make([]model.WorkbenchRetailEntry, 0)
	for _, price := range book.Entries {
		for _, runtime := range availability.Models {
			if runtime.Kind != price.Kind || runtime.ModelID != price.ModelID {
				continue
			}
			available := price.Kind == "audio" && price.ModelID == "qwen3-tts-flash" && price.Unit == "character" && price.Resolution == "" && price.SpecID == "" && price.OfferID == ""
			if price.OfferID != "" {
				for _, offer := range runtime.Offers {
					if offer.OfferID == price.OfferID && offer.SpecID == price.SpecID && strings.EqualFold(offer.Resolution, price.Resolution) {
						available = true
					}
				}
			} else {
				for _, resolution := range runtime.Resolutions {
					if strings.EqualFold(resolution, price.Resolution) {
						available = true
					}
				}
			}
			if available {
				visible.Entries = append(visible.Entries, price)
			}
		}
	}
	return visible
}
