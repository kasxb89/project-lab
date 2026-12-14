package model

import (
	"context"
	"database/sql"
	"math"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type WorkbenchTextRatesInput struct {
	OwnerID string `json:"ownerId"`
	ModelID string `json:"modelId"`
}

type WorkbenchTokenRates struct {
	Input    float64 `json:"input"`
	CacheHit float64 `json:"cacheHit"`
	Output   float64 `json:"output"`
}

// This is the administrator's retail tariff, not the supplier's cost or USD
// price. Only the verified compatible token model is covered by this bridge.
type WorkbenchTextRates struct {
	Schema                int                 `json:"schema"`
	Source                string              `json:"source"`
	Currency              string              `json:"currency"`
	PriceType             string              `json:"priceType"`
	ModelID               string              `json:"modelId"`
	Group                 string              `json:"group"`
	Revision              string              `json:"revision"`
	QuotaUnitsPerCNY      int                 `json:"quotaUnitsPerCny"`
	RatesPerMillionTokens WorkbenchTokenRates `json:"ratesPerMillionTokens"`
}

func GetWorkbenchTextRates(ctx context.Context, input WorkbenchTextRatesInput) (WorkbenchTextRates, error) {
	var result WorkbenchTextRates
	if !yunshuWalletIdentifier.MatchString(input.OwnerID) || !validClientModelID(input.ModelID) {
		return result, ErrWorkbenchRetailInput
	}
	if input.ModelID != "deepseek-v4.1-flash" && input.ModelID != "deepseek-flash" {
		return result, ErrWorkbenchSaleUnavailable
	}
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var identity struct {
			Group  string
			Status int
		}
		err := tx.Table("yunshu_wallet_accounts").Select("users.\"group\", users.status").
			Joins("JOIN users ON users.id = yunshu_wallet_accounts.user_id").
			Where("yunshu_wallet_accounts.id = ? AND yunshu_wallet_accounts.owner_id = ? AND users.deleted_at IS NULL", yunshuWalletHash("yunshu-video\x00"+input.OwnerID), input.OwnerID).
			Take(&identity).Error
		if err != nil || identity.Status != common.UserStatusEnabled || identity.Group == "" {
			return ErrWorkbenchSaleUnavailable
		}
		var channels int64
		if err := tx.Table("abilities").Joins("JOIN channels ON channels.id = abilities.channel_id").
			Where("abilities.\"group\" = ? AND abilities.model = ? AND abilities.enabled = ? AND channels.status = ?", "product", input.ModelID, true, common.ChannelStatusEnabled).
			Count(&channels).Error; err != nil {
			return err
		}
		if channels == 0 {
			return ErrWorkbenchSaleUnavailable
		}
		maps, existing, duplicates, err := readModelPricingMaps(tx)
		if err != nil || len(duplicates) > 0 {
			return ErrWorkbenchSaleUnavailable
		}
		// Defaults, wildcard models, expression/fixed-price billing and special
		// usage lanes cannot accidentally become a plain token tariff.
		for _, key := range []string{"ModelRatio", "CompletionRatio", "CacheRatio"} {
			if _, present := maps[key][input.ModelID]; !existing[key] || !present {
				return ErrWorkbenchSaleUnavailable
			}
		}
		effective := effectiveModelPricing(maps, input.ModelID)
		for key := range effective {
			switch key {
			case "ModelRatio", "CompletionRatio", "CacheRatio", "CreateCacheRatio", "ImageRatio":
			case "billing_setting.billing_mode":
				if effective[key] != "ratio" {
					return ErrWorkbenchSaleUnavailable
				}
			default:
				return ErrWorkbenchSaleUnavailable
			}
		}
		if effective["ImageRatio"] != float64(1) {
			return ErrWorkbenchSaleUnavailable
		}
		ratio, ok := effective["ModelRatio"].(float64)
		completion, outputOK := effective["CompletionRatio"].(float64)
		cache, cacheOK := effective["CacheRatio"].(float64)
		if !ok || !outputOK || !cacheOK || !workbenchPositiveTokenRate(ratio) || !workbenchPositiveTokenRate(completion) || math.IsNaN(cache) || math.IsInf(cache, 0) || cache < 0 || cache > 1 {
			return ErrWorkbenchSaleUnavailable
		}
		groupKeys := []string{"GroupRatio", "GroupGroupRatio", "group_ratio_setting.group_ratio", "group_ratio_setting.group_group_ratio"}
		var rows []Option
		if err := tx.Where(commonKeyCol+" IN ?", groupKeys).Find(&rows).Error; err != nil {
			return err
		}
		options := map[string]map[string]any{}
		for _, row := range rows {
			var value map[string]any
			if _, duplicate := options[row.Key]; duplicate || common.UnmarshalJsonStr(row.Value, &value) != nil || value == nil {
				return ErrWorkbenchSaleUnavailable
			}
			options[row.Key] = value
		}
		groupRatio := float64(-1)
		for _, key := range []string{"GroupRatio", "group_ratio_setting.group_ratio"} {
			if value, present := options[key]["product"]; present {
				value, ok := value.(float64)
				if !ok || !workbenchPositiveTokenRate(value) || groupRatio != -1 && groupRatio != value {
					return ErrWorkbenchSaleUnavailable
				}
				groupRatio = value
			}
		}
		if groupRatio == -1 {
			return ErrWorkbenchSaleUnavailable
		}
		special := float64(-1)
		for _, key := range []string{"GroupGroupRatio", "group_ratio_setting.group_group_ratio"} {
			if raw, present := options[key][identity.Group]; present {
				entries, ok := raw.(map[string]any)
				if !ok {
					return ErrWorkbenchSaleUnavailable
				}
				if value, present := entries["product"]; present {
					value, ok := value.(float64)
					if !ok || !workbenchPositiveTokenRate(value) || special != -1 && special != value {
						return ErrWorkbenchSaleUnavailable
					}
					special = value
				}
			}
		}
		if special != -1 {
			groupRatio = special
		}
		// Native legacy token settlement is tokens * modelRatio * groupRatio.
		// Convert those raw quota units with the product's fixed CNY scale only.
		base := decimal.NewFromFloat(ratio).Mul(decimal.NewFromFloat(groupRatio)).Mul(decimal.NewFromInt(1_000_000)).Div(decimal.NewFromInt(common.WorkbenchQuotaUnitsPerCNY))
		amounts := []decimal.Decimal{base, base.Mul(decimal.NewFromFloat(cache)), base.Mul(decimal.NewFromFloat(completion))}
		values := make([]float64, len(amounts))
		for i, amount := range amounts {
			if amount.IsNegative() || amount.GreaterThan(decimal.NewFromInt(1_000_000)) || !amount.Equal(amount.Round(6)) {
				return ErrWorkbenchSaleUnavailable
			}
			values[i] = amount.InexactFloat64()
		}
		result = WorkbenchTextRates{Schema: 1, Source: "ecommerce-api", Currency: "CNY", PriceType: "retail", ModelID: input.ModelID, Group: "product", QuotaUnitsPerCNY: common.WorkbenchQuotaUnitsPerCNY,
			RatesPerMillionTokens: WorkbenchTokenRates{Input: values[0], CacheHit: values[1], Output: values[2]}}
		result.Revision = ModelPricingVersion(PricingValues{"modelId": input.ModelID, "userGroup": identity.Group, "group": "product", "groupRatio": groupRatio, "pricing": effective})
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	return result, err
}

func workbenchPositiveTokenRate(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value > 0
}
