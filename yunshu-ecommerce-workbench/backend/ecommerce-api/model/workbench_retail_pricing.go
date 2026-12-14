package model

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const WorkbenchRetailPricesKey = "WorkbenchRetailPricing"
const MaxWorkbenchRetailBytes = 1 << 20

var ErrWorkbenchRetailInput = errors.New("Invalid workbench retail price request")
var ErrWorkbenchRetailConflict = errors.New("Workbench prices changed. Reload before saving")
var ErrWorkbenchSaleQuoteStale = errors.New("Workbench quote expired or prices changed. Quote again")
var ErrWorkbenchSaleQuoteExpired = errors.New("Workbench quote expired. Quote again")
var ErrWorkbenchSaleUnavailable = errors.New("Workbench sale price is unavailable")

//go:embed workbench_retail_seed.json
var workbenchRetailSeed []byte

type WorkbenchRetailEntry struct {
	ID         string         `json:"id"`
	Kind       string         `json:"kind"`
	ModelID    string         `json:"modelId"`
	ModelName  string         `json:"modelName,omitempty"`
	Resolution string         `json:"resolution,omitempty"`
	SpecID     string         `json:"specId,omitempty"`
	OfferID    string         `json:"offerId,omitempty"`
	Unit       string         `json:"unit"`
	PriceCNY   string         `json:"priceCny"`
	Params     map[string]any `json:"params,omitempty"`
}

type WorkbenchRetailBook struct {
	Schema   int                    `json:"schema"`
	Currency string                 `json:"currency"`
	Revision string                 `json:"revision,omitempty"`
	Entries  []WorkbenchRetailEntry `json:"entries"`
}

type WorkbenchRetailChange struct {
	ID       string `json:"id"`
	PriceCNY string `json:"priceCny"`
}

// Only prices are persisted. Deployment-owned seed metadata cannot be edited
// through the API, and new seed entries inherit their original production price.
type workbenchSavedPrices struct {
	Schema int               `json:"schema"`
	Prices map[string]string `json:"prices"`
}

func workbenchPriceQuota(value string) (int64, string, error) {
	if value == "" || len(value) > 24 || strings.TrimSpace(value) != value {
		return 0, "", ErrWorkbenchRetailInput
	}
	for _, char := range value {
		if char != '.' && (char < '0' || char > '9') {
			return 0, "", ErrWorkbenchRetailInput
		}
	}
	amount, err := decimal.NewFromString(value)
	if err != nil || !amount.IsPositive() || amount.GreaterThan(decimal.NewFromInt(1000000)) || amount.Exponent() < -5 {
		return 0, "", ErrWorkbenchRetailInput
	}
	units, err := common.WalletQuotaFromDecimalStrict(amount.Mul(decimal.NewFromInt(common.WorkbenchQuotaUnitsPerCNY)))
	if err != nil || units > common.MaxQuota {
		return 0, "", ErrWorkbenchRetailInput
	}
	return int64(units), amount.String(), nil
}

func retailDimension(value string, maximum int) bool {
	return len(value) <= maximum && strings.TrimSpace(value) == value && !strings.ContainsAny(value, "\r\n\x00\t")
}

func normalizeWorkbenchRetailBook(book WorkbenchRetailBook) (WorkbenchRetailBook, error) {
	if book.Schema != 1 || book.Currency != "CNY" || len(book.Entries) == 0 || len(book.Entries) > 2000 {
		return book, ErrWorkbenchRetailInput
	}
	ids, selectors := map[string]bool{}, map[string]bool{}
	for index := range book.Entries {
		entry := &book.Entries[index]
		if !yunshuWalletIdentifier.MatchString(entry.ID) || !validClientModelID(entry.ModelID) ||
			!retailDimension(entry.ModelName, 256) || !retailDimension(entry.Resolution, 64) ||
			!retailDimension(entry.SpecID, 256) || !retailDimension(entry.OfferID, 256) || len(entry.Params) > 64 {
			return book, ErrWorkbenchRetailInput
		}
		if entry.Kind != "image" && entry.Kind != "video" && entry.Kind != "audio" ||
			entry.Unit != "task" && !(entry.Kind == "image" && entry.Unit == "image") && !(entry.Kind == "video" && entry.Unit == "second") && !(entry.Kind == "audio" && entry.Unit == "character") {
			return book, ErrWorkbenchRetailInput
		}
		for key, value := range entry.Params {
			if key == "" || !retailDimension(key, 128) {
				return book, ErrWorkbenchRetailInput
			}
			switch scalar := value.(type) {
			case string:
				if !retailDimension(scalar, 1024) {
					return book, ErrWorkbenchRetailInput
				}
			case float64:
				if math.IsNaN(scalar) || math.IsInf(scalar, 0) {
					return book, ErrWorkbenchRetailInput
				}
			case bool:
			default:
				return book, ErrWorkbenchRetailInput
			}
		}
		_, canonical, err := workbenchPriceQuota(entry.PriceCNY)
		if err != nil {
			return book, err
		}
		entry.PriceCNY = canonical
		selector := strings.Join([]string{entry.Kind, entry.ModelID, entry.Resolution, entry.SpecID, entry.OfferID}, "\x00")
		if ids[entry.ID] || selectors[selector] {
			return book, ErrWorkbenchRetailInput
		}
		ids[entry.ID], selectors[selector] = true, true
	}
	sort.Slice(book.Entries, func(left, right int) bool { return book.Entries[left].ID < book.Entries[right].ID })
	book.Revision = ""
	encoded, err := common.Marshal(book)
	if err != nil {
		return book, err
	}
	book.Revision = fmt.Sprintf("%x", sha256.Sum256(encoded))
	return book, nil
}

func workbenchRetailBookFromSaved(raw string) (WorkbenchRetailBook, error) {
	var book WorkbenchRetailBook
	if err := common.Unmarshal(workbenchRetailSeed, &book); err != nil {
		return book, err
	}
	if raw != "" {
		var stored workbenchSavedPrices
		if len(raw) > MaxWorkbenchRetailBytes || common.UnmarshalJsonStr(raw, &stored) != nil || stored.Schema != 1 || stored.Prices == nil {
			return book, ErrWorkbenchRetailInput
		}
		for index := range book.Entries {
			if price, exists := stored.Prices[book.Entries[index].ID]; exists {
				book.Entries[index].PriceCNY = price
			}
		}
	}
	return normalizeWorkbenchRetailBook(book)
}

func GetWorkbenchRetailPrices(ctx context.Context) (WorkbenchRetailBook, error) {
	var option Option
	err := DB.WithContext(ctx).Where(&Option{Key: WorkbenchRetailPricesKey}).Take(&option).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return workbenchRetailBookFromSaved("")
	}
	if err != nil {
		return WorkbenchRetailBook{}, err
	}
	return workbenchRetailBookFromSaved(option.Value)
}

func lockedWorkbenchRetailPrices(tx *gorm.DB) (WorkbenchRetailBook, Option, error) {
	// Seed only the empty overrides envelope. Repeated startup or a newer seed
	// never overwrites an administrator's committed prices.
	empty, _ := common.Marshal(workbenchSavedPrices{Schema: 1, Prices: map[string]string{}})
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&Option{Key: WorkbenchRetailPricesKey, Value: string(empty)}).Error; err != nil {
		return WorkbenchRetailBook{}, Option{}, err
	}
	var option Option
	if err := lockForUpdate(tx).Where(&Option{Key: WorkbenchRetailPricesKey}).Take(&option).Error; err != nil {
		return WorkbenchRetailBook{}, option, err
	}
	book, err := workbenchRetailBookFromSaved(option.Value)
	return book, option, err
}

func SaveWorkbenchRetailPrices(ctx context.Context, expected string, changes []WorkbenchRetailChange) (WorkbenchRetailBook, error) {
	var result WorkbenchRetailBook
	if len(expected) != 64 || len(changes) == 0 || len(changes) > 2000 {
		return result, ErrWorkbenchRetailInput
	}
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		current, option, err := lockedWorkbenchRetailPrices(tx)
		if err != nil {
			return err
		}
		if current.Revision != expected {
			return ErrWorkbenchRetailConflict
		}
		var stored workbenchSavedPrices
		if err := common.UnmarshalJsonStr(option.Value, &stored); err != nil {
			return err
		}
		known := make(map[string]bool, len(current.Entries))
		for _, entry := range current.Entries {
			known[entry.ID] = true
		}
		prices := make(map[string]string, len(changes))
		for _, change := range changes {
			if _, exists := prices[change.ID]; exists || !known[change.ID] {
				return ErrWorkbenchRetailInput
			}
			_, price, err := workbenchPriceQuota(change.PriceCNY)
			if err != nil {
				return err
			}
			prices[change.ID] = price
		}
		for id, price := range prices {
			stored.Prices[id] = price
		}
		encoded, err := common.Marshal(stored)
		if err != nil {
			return err
		}
		updated := tx.Model(&Option{}).Where(&Option{Key: WorkbenchRetailPricesKey}).Where("value = ?", option.Value).Update("value", string(encoded))
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected != 1 {
			return ErrWorkbenchRetailConflict
		}
		result, err = workbenchRetailBookFromSaved(string(encoded))
		return err
	})
	return result, err
}
