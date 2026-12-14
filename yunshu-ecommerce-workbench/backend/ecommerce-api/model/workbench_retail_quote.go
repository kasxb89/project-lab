package model

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"math"
	"os"
	"regexp"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

// A speech project can contain at most 128 provider requests of 600 codepoints.
const MaxWorkbenchSpeechCharacters = 128 * 600 * 2

var workbenchRequestHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

type WorkbenchSaleLineInput struct {
	ID           string  `json:"id"`
	Kind         string  `json:"kind"`
	ModelID      string  `json:"modelId"`
	Resolution   string  `json:"resolution,omitempty"`
	SpecID       string  `json:"specId,omitempty"`
	OfferID      string  `json:"offerId,omitempty"`
	Count        int64   `json:"count"`
	Seconds      float64 `json:"seconds"`
	Characters   int64   `json:"characters,omitempty"`
	VideoMode    string  `json:"videoMode,omitempty"`
	InputSeconds float64 `json:"inputSeconds,omitempty"`
}

type WorkbenchSaleQuoteRequest struct {
	OwnerID     string                   `json:"ownerId"`
	RequestHash string                   `json:"requestHash"`
	Lines       []WorkbenchSaleLineInput `json:"lines"`
}

type WorkbenchSaleLine struct {
	WorkbenchSaleLineInput
	EntryID     string  `json:"entryId"`
	Unit        string  `json:"unit"`
	Quantity    float64 `json:"quantity"`
	UnitQuota   int64   `json:"unitQuota"`
	Units       int64   `json:"units"`
	InputFactor float64 `json:"inputFactor,omitempty"`
}

type WorkbenchSaleQuote struct {
	Schema           int                 `json:"schema"`
	Source           string              `json:"source"`
	Revision         string              `json:"revision"`
	RequestHash      string              `json:"requestHash"`
	ExpiresAt        int64               `json:"expiresAt"`
	QuotaUnitsPerCNY int64               `json:"quotaUnitsPerCny"`
	Units            int64               `json:"units"`
	Lines            []WorkbenchSaleLine `json:"lines"`
	Signature        string              `json:"signature,omitempty"`
}

type WorkbenchSaleActualLine struct {
	ID           string  `json:"id"`
	Count        int64   `json:"count"`
	Seconds      float64 `json:"seconds"`
	Characters   int64   `json:"characters,omitempty"`
	InputSeconds float64 `json:"inputSeconds,omitempty"`
}

func workbenchInputVideoFactor(input WorkbenchSaleLineInput) (float64, error) {
	if input.VideoMode == "" && input.InputSeconds == 0 {
		return 0, nil
	}
	if input.VideoMode != "character-replacement" || input.Kind != "video" || input.Count != 1 || math.IsNaN(input.InputSeconds) || math.IsInf(input.InputSeconds, 0) || input.InputSeconds < 2 || input.InputSeconds > 45 || input.Seconds < 2 || input.Seconds > 45 || math.Abs(input.Seconds-input.InputSeconds) > 1e-9 {
		return 0, ErrWorkbenchRetailInput
	}
	switch input.ModelID {
	case "happywan":
		return 1, nil
	case "happywan-prime":
		return 0.6, nil
	default:
		return 0, ErrWorkbenchRetailInput
	}
}

func workbenchVideoQuantity(seconds, inputSeconds, factor float64) float64 {
	if inputSeconds == 0 {
		return seconds
	}
	return decimal.NewFromFloat(seconds).Add(decimal.NewFromFloat(inputSeconds).Mul(decimal.NewFromFloat(factor))).Round(9).InexactFloat64()
}

func workbenchLineUnits(unitQuota int64, quantity float64) (int64, error) {
	if unitQuota <= 0 || math.IsNaN(quantity) || math.IsInf(quantity, 0) || quantity < 0 || quantity > MaxWorkbenchSpeechCharacters {
		return 0, ErrWorkbenchRetailInput
	}
	amount := decimal.NewFromInt(unitQuota).Mul(decimal.NewFromFloat(quantity)).Ceil()
	units, err := common.WalletQuotaFromDecimalStrict(amount)
	if err != nil || units > common.MaxQuota {
		return 0, ErrWorkbenchRetailInput
	}
	return int64(units), nil
}

func workbenchSaleSignature(owner, key string, quote WorkbenchSaleQuote) (string, error) {
	if len(key) < 32 {
		return "", ErrWorkbenchRetailInput
	}
	quote.Signature = ""
	encoded, err := common.Marshal(quote)
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("workbench-sale-quote:v1\x00" + owner + "\x00"))
	mac.Write(encoded)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

func CreateWorkbenchSaleQuote(ctx context.Context, request WorkbenchSaleQuoteRequest, key string) (WorkbenchSaleQuote, error) {
	quote := WorkbenchSaleQuote{Schema: 1, Source: "ecommerce-api", RequestHash: request.RequestHash,
		ExpiresAt: time.Now().Add(5 * time.Minute).UnixMilli(), QuotaUnitsPerCNY: common.WorkbenchQuotaUnitsPerCNY,
		Lines: []WorkbenchSaleLine{}}
	if !yunshuWalletIdentifier.MatchString(request.OwnerID) || !workbenchRequestHash.MatchString(request.RequestHash) || len(request.Lines) == 0 || len(request.Lines) > 128 {
		return quote, ErrWorkbenchRetailInput
	}
	book, err := GetWorkbenchRetailPrices(ctx)
	if err != nil {
		return quote, err
	}
	quote.Revision = book.Revision
	ids := map[string]bool{}
	for _, input := range request.Lines {
		if !yunshuWalletIdentifier.MatchString(input.ID) || ids[input.ID] || !validClientModelID(input.ModelID) || input.Count < 1 || input.Count > 128 ||
			math.IsNaN(input.Seconds) || math.IsInf(input.Seconds, 0) || input.Seconds < 0 || input.Seconds > 3600 ||
			!retailDimension(input.Resolution, 64) || !retailDimension(input.SpecID, 256) || !retailDimension(input.OfferID, 256) ||
			(input.Kind != "image" && input.Kind != "video" && input.Kind != "audio") || input.Kind == "image" && input.Seconds != 0 || input.Kind == "video" && input.Seconds <= 0 ||
			input.Kind != "audio" && input.Characters != 0 || input.Kind == "audio" && (input.ModelID != "qwen3-tts-flash" || input.Count != 1 || input.Seconds != 0 || input.Characters < 1 || input.Characters > MaxWorkbenchSpeechCharacters || input.Resolution != "" || input.SpecID != "" || input.OfferID != "") {
			return quote, ErrWorkbenchRetailInput
		}
		ids[input.ID] = true
		inputFactor, err := workbenchInputVideoFactor(input)
		if err != nil {
			return quote, err
		}
		selected, specificity := -1, -1
		ambiguous := false
		for index, entry := range book.Entries {
			if entry.Kind != input.Kind || entry.ModelID != input.ModelID || entry.OfferID != input.OfferID ||
				entry.Resolution != "" && entry.Resolution != input.Resolution || entry.SpecID != "" && entry.SpecID != input.SpecID {
				continue
			}
			score := 0
			if entry.Resolution != "" {
				score++
			}
			if entry.SpecID != "" {
				score++
			}
			if score == specificity {
				ambiguous = true
			}
			if score > specificity {
				selected, specificity = index, score
				ambiguous = false
			}
		}
		if selected < 0 || ambiguous {
			return quote, ErrWorkbenchSaleUnavailable
		}
		entry := book.Entries[selected]
		unitQuota, _, err := workbenchPriceQuota(entry.PriceCNY)
		if err != nil {
			return quote, err
		}
		quantity := float64(input.Count)
		if entry.Unit == "second" {
			quantity = workbenchVideoQuantity(input.Seconds, input.InputSeconds, inputFactor)
		} else if entry.Unit == "character" {
			quantity = float64(input.Characters)
		}
		if input.VideoMode != "" && entry.Unit != "second" {
			return quote, ErrWorkbenchRetailInput
		}
		units, err := workbenchLineUnits(unitQuota, quantity)
		if err != nil || units <= 0 || quote.Units > int64(common.MaxQuota)-units {
			return quote, ErrWorkbenchRetailInput
		}
		quote.Units += units
		quote.Lines = append(quote.Lines, WorkbenchSaleLine{WorkbenchSaleLineInput: input, EntryID: entry.ID, Unit: entry.Unit, Quantity: quantity, UnitQuota: unitQuota, Units: units, InputFactor: inputFactor})
	}
	quote.Signature, err = workbenchSaleSignature(request.OwnerID, key, quote)
	return quote, err
}

func frozenWorkbenchActualUnits(quote WorkbenchSaleQuote, actual []WorkbenchSaleActualLine) (int64, error) {
	if len(actual) != len(quote.Lines) || len(actual) == 0 {
		return 0, ErrYunshuWalletConflict
	}
	facts := make(map[string]WorkbenchSaleActualLine, len(actual))
	for _, line := range actual {
		if _, duplicate := facts[line.ID]; duplicate {
			return 0, ErrYunshuWalletConflict
		}
		facts[line.ID] = line
	}
	var total int64
	for _, frozen := range quote.Lines {
		line, exists := facts[frozen.ID]
		if !exists || line.Count < 0 || line.Count > frozen.Count || math.IsNaN(line.Seconds) || math.IsInf(line.Seconds, 0) ||
			line.Seconds < 0 || line.Seconds > frozen.Seconds+1e-9 || frozen.Kind == "image" && line.Seconds != 0 || line.Count == 0 && line.Seconds != 0 || frozen.Kind == "video" && line.Count > 0 && line.Seconds <= 0 ||
			line.Characters < 0 || line.Characters > frozen.Characters || frozen.Kind != "audio" && line.Characters != 0 ||
			frozen.Kind == "audio" && (line.Seconds != 0 || line.Count == 0 && line.Characters != 0 || line.Count > 0 && line.Characters <= 0) {
			return 0, ErrYunshuWalletConflict
		}
		factor, err := workbenchInputVideoFactor(frozen.WorkbenchSaleLineInput)
		if err != nil || factor != frozen.InputFactor || math.IsNaN(line.InputSeconds) || math.IsInf(line.InputSeconds, 0) || line.InputSeconds < 0 || line.InputSeconds > frozen.InputSeconds+1e-9 || frozen.VideoMode == "" && line.InputSeconds != 0 || line.Count == 0 && line.InputSeconds != 0 || frozen.VideoMode != "" && (frozen.Unit != "second" || line.Count > 0 && line.InputSeconds <= 0) {
			return 0, ErrYunshuWalletConflict
		}
		quantity := float64(line.Count)
		if frozen.Unit == "second" {
			quantity = workbenchVideoQuantity(math.Min(line.Seconds, frozen.Seconds), math.Min(line.InputSeconds, frozen.InputSeconds), factor)
		} else if frozen.Unit == "character" {
			quantity = float64(line.Characters)
		}
		units, err := workbenchLineUnits(frozen.UnitQuota, quantity)
		if err != nil || total > quote.Units-units {
			return 0, ErrYunshuWalletConflict
		}
		total += units
	}
	return total, nil
}

// Called inside the same wallet transaction that creates the funding hold.
// Existing reservation IDs are resolved by the caller before any current-book
// or expiry check; continuing a partially completed task uses its frozen price.
func reserveWorkbenchSale(tx *gorm.DB, accountID string, input YunshuWalletInput) (string, error) {
	var history []YunshuWalletReservation
	if err := tx.Where("account_id = ? AND task_id = ?", accountID, input.TaskID).Order("created_at, id").Find(&history).Error; err != nil {
		return "", err
	}
	if len(history) > 0 {
		var paid int64
		first := history[0]
		for _, prior := range history {
			if prior.Fingerprint != input.Fingerprint || prior.ModelName != input.ModelName || prior.Status == "reserved" || prior.Status == "review" {
				return "", ErrYunshuWalletConflict
			}
			paid += prior.ActualUnits
		}
		ceiling := first.ReservedUnits
		if first.SaleSnapshot != "" {
			var quote WorkbenchSaleQuote
			if common.UnmarshalJsonStr(first.SaleSnapshot, &quote) != nil || quote.RequestHash != input.RequestHash {
				return "", ErrYunshuWalletConflict
			}
			ceiling = quote.Units
		} else if input.SaleQuote != nil {
			return "", ErrYunshuWalletConflict
		}
		if paid < 0 || input.Units != ceiling-paid {
			return "", ErrYunshuWalletConflict
		}
		return first.SaleSnapshot, nil
	}
	quote := input.SaleQuote
	if quote == nil {
		// The authenticated Node service also reserves text, speech and local
		// processing tasks. Only the five media-generation tools use this sale
		// book; keep the established billing contract for known other tools.
		var legacy struct {
			Tool string `json:"tool"`
		}
		if common.UnmarshalJsonStr(input.Quote, &legacy) != nil || input.ModelName == "qwen3-tts-flash" {
			return "", ErrWorkbenchRetailInput
		}
		switch legacy.Tool {
		case "chat", "prompt", "director", "image-plan", "workbench-analysis", "audio", "speech", "voice-clone", "voice-convert", "role-registration", "quality", "erase", "editor", "frames", "extract-audio", "face-privacy", "action-reference":
			return "", nil
		default:
			return "", ErrWorkbenchRetailInput
		}
	}
	if quote.Schema != 1 || quote.Source != "ecommerce-api" || quote.QuotaUnitsPerCNY != common.WorkbenchQuotaUnitsPerCNY ||
		quote.Units != input.Units || quote.RequestHash != input.RequestHash || !workbenchRequestHash.MatchString(input.RequestHash) || len(quote.Lines) == 0 || len(quote.Lines) > 128 {
		return "", ErrWorkbenchRetailInput
	}
	expected, err := workbenchSaleSignature(input.OwnerID, os.Getenv("ECOMMERCE_WALLET_KEY"), *quote)
	if err != nil || !hmac.Equal([]byte(expected), []byte(quote.Signature)) {
		return "", ErrWorkbenchRetailInput
	}
	if quote.ExpiresAt <= time.Now().UnixMilli() {
		return "", ErrWorkbenchSaleQuoteExpired
	}
	book, _, err := lockedWorkbenchRetailPrices(tx)
	if err != nil {
		return "", err
	}
	if book.Revision != quote.Revision {
		return "", ErrWorkbenchSaleQuoteStale
	}
	encoded, err := common.Marshal(quote)
	return string(encoded), err
}

func validateWorkbenchSaleFinish(tx *gorm.DB, row YunshuWalletReservation, input YunshuWalletInput) error {
	if row.SaleSnapshot == "" || input.Status != "settled" {
		return nil
	}
	var quote WorkbenchSaleQuote
	if err := common.UnmarshalJsonStr(row.SaleSnapshot, &quote); err != nil {
		return err
	}
	total, err := frozenWorkbenchActualUnits(quote, input.ActualLines)
	if err != nil {
		return err
	}
	var paid int64
	if err := tx.Model(&YunshuWalletReservation{}).Where("account_id = ? AND task_id = ? AND id <> ? AND status IN ?", row.AccountID, row.TaskID, row.ID, []string{"settled", "refunded"}).Select("COALESCE(SUM(actual_units), 0)").Scan(&paid).Error; err != nil {
		return err
	}
	if input.ActualUnits != max(int64(0), total-paid) {
		return ErrYunshuWalletConflict
	}
	return nil
}
