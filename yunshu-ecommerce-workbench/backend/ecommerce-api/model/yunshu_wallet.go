package model

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// One native quota unit represents one hundredth of a product point. The
// product uses a CUSTOM points display; these units are never supplier USD.
type YunshuWalletAccount struct {
	ID            string `gorm:"type:varchar(64);primaryKey"`
	OwnerID       string `gorm:"type:varchar(128);not null"`
	UserID        *int   `gorm:"uniqueIndex"`
	MigrationHash string `gorm:"type:varchar(64)"`
	CreatedAt     int64
}
type YunshuWalletReservation struct {
	ID            string `gorm:"type:varchar(64);primaryKey"`
	AccountID     string `gorm:"type:varchar(64);index;not null"`
	ExternalID    string `gorm:"type:varchar(64);not null"`
	TaskID        string `gorm:"type:varchar(64);index;not null"`
	ModelName     string `gorm:"type:varchar(255)"`
	Source        string `gorm:"type:varchar(16)"`
	Status        string `gorm:"type:varchar(24)"`
	Fingerprint   string `gorm:"type:varchar(64)"`
	ReservedUnits int64
	ActualUnits   int64
	Quote         string `gorm:"type:text"`
	Pricing       string `gorm:"type:text"`
	SaleSnapshot  string `gorm:"type:text"`
	Reason        string `gorm:"type:varchar(128)"`
	CreatedAt     int64
	UpdatedAt     int64
}

// This is the customer-facing projection of native wallet funding events.
// User.Quota and WalletFundingLot remain the only available-money authority.
type YunshuWalletLedger struct {
	ID            string `gorm:"type:varchar(64);primaryKey"`
	AccountID     string `gorm:"type:varchar(64);index;not null"`
	ExternalID    string `gorm:"type:varchar(128)"`
	Type          string `gorm:"type:varchar(24)"`
	DeltaUnits    int64
	Source        string `gorm:"type:varchar(16)"`
	Data          string `gorm:"type:text"`
	CreatedAt     int64
	PaymentID     *string `gorm:"type:varchar(191);uniqueIndex"`
	ReferenceHash string  `gorm:"type:varchar(64)"`
}
type YunshuWalletGrant struct {
	ID        string `gorm:"type:varchar(64);primaryKey"`
	AccountID string `gorm:"type:varchar(64);index;not null"`
	LotID     int64  `gorm:"index"`
	ExpiresAt int64
	Bucket    string `gorm:"type:varchar(16)"`
}
type YunshuWalletEntry struct {
	ID        string `json:"id"`
	Type      string `json:"type"`
	Units     int64  `json:"units"`
	Source    string `json:"clientSource"`
	Data      string `json:"data"`
	CreatedAt int64  `json:"createdAtMs"`
}
type YunshuWalletGrantInput struct {
	ID        string `json:"id"`
	Units     int64  `json:"units"`
	ExpiresAt int64  `json:"expiresAtMs"`
	Bucket    string `json:"bucket"`
}
type YunshuWalletInput struct {
	OwnerID           string                    `json:"ownerId"`
	IdentityChannel   string                    `json:"identityChannel"`
	IdentityMasked    string                    `json:"identityMasked"`
	ReservationID     string                    `json:"reservationId"`
	TaskID            string                    `json:"taskId"`
	ModelName         string                    `json:"modelId"`
	Source            string                    `json:"clientSource"`
	Fingerprint       string                    `json:"fingerprint"`
	Units             int64                     `json:"units"`
	ActualUnits       int64                     `json:"actualUnits"`
	Status            string                    `json:"status"`
	Reason            string                    `json:"reason"`
	Quote             string                    `json:"quote"`
	Pricing           string                    `json:"pricing"`
	EventID           string                    `json:"eventId"`
	Description       string                    `json:"description"`
	PaidAmountMinor   int64                     `json:"paidAmountMinor"`
	ProviderPaymentID string                    `json:"providerPaymentId"`
	ExpiresAt         int64                     `json:"expiresAtMs"`
	Code              string                    `json:"code"`
	MigrationHash     string                    `json:"migrationHash"`
	Entries           []YunshuWalletEntry       `json:"entries"`
	Grants            []YunshuWalletGrantInput  `json:"grants"`
	RequestHash       string                    `json:"requestHash"`
	SaleQuote         *WorkbenchSaleQuote       `json:"saleQuote,omitempty"`
	ActualLines       []WorkbenchSaleActualLine `json:"actualLines,omitempty"`
}

var ErrYunshuWalletConflict = errors.New("wallet operation conflict")
var ErrYunshuWalletInput = errors.New("invalid wallet request")
var ErrYunshuWalletDisabled = errors.New("wallet user is disabled")
var yunshuWalletIdentifier = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$`)
var workbenchPhoneMask = regexp.MustCompile(`^\+(?:[1-9][0-9]{0,6})?\*{4}[0-9]{4}$`)

// This is display metadata from an authenticated workspace, never a native
// phone-login binding. In particular, it must not be written to PhoneE164.
func ValidWorkbenchPhoneMask(masked string) bool { return workbenchPhoneMask.MatchString(masked) }

func YunshuWalletModels() []any {
	return []any{&YunshuWalletAccount{}, &YunshuWalletReservation{}, &YunshuWalletLedger{}, &YunshuWalletGrant{}}
}
func InitYunshuWallet() error { return DB.AutoMigrate(YunshuWalletModels()...) }
func yunshuWalletHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}
func yunshuWalletLogContent(key string) string {
	data, _ := common.Marshal([]*common.Message{common.NewMessage(key)})
	return string(data)
}
func yunshuWalletQuota(units int64) (int, error) {
	if units < 0 {
		return 0, ErrYunshuWalletInput
	}
	return common.WalletQuotaFromDecimalStrict(decimal.NewFromInt(units))
}
func yunshuWalletAccount(tx *gorm.DB, owner string) (*YunshuWalletAccount, error) {
	id := yunshuWalletHash("yunshu-video\x00" + owner)
	account := YunshuWalletAccount{ID: id, OwnerID: owner, CreatedAt: time.Now().UnixMilli()}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&account).Error; err != nil {
		return nil, err
	}
	if err := lockForUpdate(tx).First(&account, "id = ?", id).Error; err != nil {
		return nil, err
	}
	if account.UserID == nil {
		secret := make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			return nil, err
		}
		password, err := common.Password2Hash(hex.EncodeToString(secret))
		if err != nil {
			return nil, err
		}
		user := User{Username: "ys_" + id[:16], Password: password, DisplayName: "云枢创作用户", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AffCode: id[:16]}
		if err := tx.Create(&user).Error; err != nil {
			return nil, err
		}
		account.UserID = &user.Id
		if err := tx.Model(&account).Update("user_id", user.Id).Error; err != nil {
			return nil, err
		}
	}
	return &account, nil
}
func yunshuWalletLedger(tx *gorm.DB, account *YunshuWalletAccount, entry YunshuWalletEntry) error {
	if !yunshuWalletIdentifier.MatchString(entry.ID) || len(entry.Data) > 65536 {
		return ErrYunshuWalletInput
	}
	row := YunshuWalletLedger{ID: yunshuWalletHash(account.ID + "\x00" + entry.ID), AccountID: account.ID, ExternalID: entry.ID, Type: entry.Type, DeltaUnits: entry.Units, Source: entry.Source, Data: entry.Data, CreatedAt: entry.CreatedAt}
	if row.CreatedAt == 0 {
		row.CreatedAt = time.Now().UnixMilli()
	}
	return tx.Create(&row).Error
}
func yunshuWalletExpire(tx *gorm.DB, account *YunshuWalletAccount) error {
	var grants []YunshuWalletGrant
	if err := tx.Where("account_id = ? AND expires_at > 0 AND expires_at <= ?", account.ID, time.Now().UnixMilli()).Find(&grants).Error; err != nil {
		return err
	}
	for _, grant := range grants {
		user, err := walletFundingUserForUpdate(tx, *account.UserID)
		if err != nil {
			return err
		}
		var lot WalletFundingLot
		if err := lockForUpdate(tx).First(&lot, grant.LotID).Error; err != nil {
			return err
		}
		if lot.RemainingQuota <= 0 {
			continue
		}
		if lot.RemainingQuota > int64(user.Quota) {
			return ErrWalletFundingInvariant
		}
		delta := lot.RemainingQuota
		if err := tx.Model(&lot).Updates(map[string]any{"remaining_quota": 0, "remaining_cash_cny": "0"}).Error; err != nil {
			return err
		}
		if err := tx.Model(user).Update("quota", int64(user.Quota)-delta).Error; err != nil {
			return err
		}
		event := WalletFundingEvent{UserID: user.Id, RequestID: "ys-expire:" + grant.ID, Purpose: "balance_adjustment", Operation: "expire", DeltaQuota: delta, UnknownQuota: delta, CashUnknownQuota: delta, KnownCashRevenueCNY: "0", CreatedAt: time.Now().Unix()}
		if lot.Source == WalletFundingPaid {
			event.UnknownQuota = 0
			event.PaidQuota = delta
		} else if lot.Source == WalletFundingGift {
			event.UnknownQuota = 0
			event.GiftQuota = delta
		}
		if lot.CashKnown {
			event.CashUnknownQuota = 0
		}
		if err := tx.Create(&event).Error; err != nil {
			return err
		}
		data, _ := common.Marshal(map[string]any{"description": "积分到期", "bucket": grant.Bucket})
		if err := yunshuWalletLedger(tx, account, YunshuWalletEntry{ID: fmt.Sprintf("expire-%s-%d", grant.ID[:32], event.ID), Type: "expire", Units: -delta, Source: "unknown", Data: string(data)}); err != nil {
			return err
		}
	}
	return nil
}
func yunshuWalletSummary(tx *gorm.DB, account *YunshuWalletAccount) (map[string]any, error) {
	var user User
	if err := tx.First(&user, *account.UserID).Error; err != nil {
		return nil, err
	}
	var reservations []YunshuWalletReservation
	if err := tx.Where("account_id = ? AND status IN ?", account.ID, []string{"reserved", "review"}).Find(&reservations).Error; err != nil {
		return nil, err
	}
	var held, review int64
	for _, r := range reservations {
		held += r.ReservedUnits
		if r.Status == "review" {
			review += r.ReservedUnits
		}
	}
	return map[string]any{"ownerId": account.OwnerID, "gatewayUserId": user.Id, "balanceUnits": user.Quota, "reservedUnits": held, "reviewUnits": review, "authority": "ecommerce-api", "unitScale": 100, "creditsPerCny": 1000}, nil
}
func yunshuWalletReservationView(r YunshuWalletReservation) map[string]any {
	return map[string]any{"id": r.ExternalID, "taskId": r.TaskID, "clientSource": r.Source, "status": r.Status, "reservedUnits": r.ReservedUnits, "actualUnits": r.ActualUnits, "fingerprint": r.Fingerprint, "quote": r.Quote, "pricing": r.Pricing, "reason": r.Reason}
}

// ExecuteYunshuWallet shares the existing new-api user wallet/funding transaction.
// The client is an authenticated orchestrator; browser identities never select user IDs.
func ExecuteYunshuWallet(action string, input YunshuWalletInput) (any, error) {
	if !yunshuWalletIdentifier.MatchString(input.OwnerID) {
		return nil, ErrYunshuWalletInput
	}
	if input.Source != "" && input.Source != "web" && input.Source != "miniapp" && input.Source != "unknown" {
		return nil, ErrYunshuWalletInput
	}
	if action == "identity" {
		if input.IdentityChannel != "phone" || !ValidWorkbenchPhoneMask(input.IdentityMasked) {
			return nil, ErrYunshuWalletInput
		}
		var result any
		err := DB.Transaction(func(tx *gorm.DB) error {
			account, err := yunshuWalletAccount(tx, input.OwnerID)
			if err != nil {
				return err
			}
			var user User
			if err := lockForUpdate(tx).First(&user, *account.UserID).Error; err != nil {
				return err
			}
			if user.Status != common.UserStatusEnabled {
				return ErrYunshuWalletDisabled
			}
			if user.Role != common.RoleCommonUser {
				return ErrYunshuWalletConflict
			}
			if user.DisplayName == "云枢创作用户" {
				phone := strings.TrimPrefix(input.IdentityMasked, "+86")
				phone = strings.TrimPrefix(phone, "+")
				user.DisplayName = "手机用户 " + phone
				if err := tx.Model(&User{}).Where("id = ? AND display_name = ?", user.Id, "云枢创作用户").UpdateColumn("display_name", user.DisplayName).Error; err != nil {
					return err
				}
			}
			result = map[string]any{"schema": 1, "source": "ecommerce-api", "ownerId": input.OwnerID,
				"gatewayUserId": user.Id, "identityChannel": "phone", "identityMasked": input.IdentityMasked}
			return nil
		})
		// Identity projection intentionally skips expiry, funding, quota and auth
		// cache publication: this operation changes only a default display name.
		return result, err
	}
	if action == "redeem" {
		if len(input.Code) < 1 || len(input.Code) > 128 {
			return nil, ErrYunshuWalletInput
		}
		var account *YunshuWalletAccount
		if err := DB.Transaction(func(tx *gorm.DB) error {
			var err error
			account, err = yunshuWalletAccount(tx, input.OwnerID)
			if err != nil {
				return err
			}
			user, err := walletFundingUserForUpdate(tx, *account.UserID)
			if err != nil {
				return err
			}
			if user.Status != common.UserStatusEnabled {
				return ErrYunshuWalletDisabled
			}
			return nil
		}); err != nil {
			return nil, err
		}
		quota, err := Redeem(input.Code, *account.UserID)
		if err != nil {
			return nil, ErrYunshuWalletInput
		}
		var user User
		if err := DB.First(&user, *account.UserID).Error; err != nil {
			return nil, err
		}
		return map[string]any{"credits": float64(quota) / 100, "balance": float64(user.Quota) / 100, "duplicate": false}, nil
	}
	var result any
	var userID int
	err := DB.Transaction(func(tx *gorm.DB) error {
		account, err := yunshuWalletAccount(tx, input.OwnerID)
		if err != nil {
			return err
		}
		userID = *account.UserID
		user, err := walletFundingUserForUpdate(tx, userID)
		if err != nil {
			return err
		}
		if user.Status != common.UserStatusEnabled {
			return ErrYunshuWalletDisabled
		}
		if err := yunshuWalletExpire(tx, account); err != nil {
			return err
		}
		switch action {
		case "summary":
			result, err = yunshuWalletSummary(tx, account)
			return err
		case "ledger":
			rows := []YunshuWalletLedger{}
			if err := tx.Where("account_id = ?", account.ID).Order("created_at DESC, id DESC").Limit(100000).Find(&rows).Error; err != nil {
				return err
			}
			var native []WalletFundingEvent
			query := tx.Where("user_id = ?", userID)
			for _, prefix := range []string{"ys:%", "ys-import:%", "ys-payment:%", "ys-expire:%"} {
				query = query.Where("request_id NOT LIKE ?", prefix)
			}
			if err := query.Order("id DESC").Limit(100000).Find(&native).Error; err != nil {
				return err
			}
			for _, event := range native {
				kind := "consume"
				if event.DeltaQuota < 0 {
					kind = "recharge"
				}
				data, _ := common.Marshal(map[string]any{"description": "new-api 钱包变动", "bucket": "recharge"})
				rows = append(rows, YunshuWalletLedger{ExternalID: fmt.Sprintf("native-%d", event.ID), Type: kind, DeltaUnits: -event.DeltaQuota, Source: "unknown", Data: string(data), CreatedAt: event.CreatedAt * 1000})
			}
			result = rows
			return nil
		case "reservation":
			var row YunshuWalletReservation
			if err := tx.First(&row, "id = ? AND account_id = ?", yunshuWalletHash(account.ID+":"+input.ReservationID), account.ID).Error; err != nil {
				return err
			}
			result = yunshuWalletReservationView(row)
			return nil
		case "migrate":
			if len(input.MigrationHash) != 64 || len(input.Entries) > 100000 || len(input.Grants) > 10000 {
				return ErrYunshuWalletInput
			}
			if account.MigrationHash != "" {
				if account.MigrationHash != input.MigrationHash {
					return ErrYunshuWalletConflict
				}
				result, err = yunshuWalletSummary(tx, account)
				return err
			}
			var user User
			if err := tx.First(&user, userID).Error; err != nil {
				return err
			}
			if user.Quota != 0 {
				return ErrYunshuWalletConflict
			}
			var total int64
			for _, grant := range input.Grants {
				amount, err := yunshuWalletQuota(grant.Units)
				if err != nil {
					return err
				}
				if grant.ExpiresAt > 0 && grant.ExpiresAt <= time.Now().UnixMilli() {
					if amount != 0 {
						return ErrYunshuWalletConflict
					}
					continue
				}
				if amount == 0 {
					continue
				}
				total += grant.Units
				if total > common.MaxWalletQuota {
					return ErrInvalidTopUpQuota
				}
				key := "ys-import:" + yunshuWalletHash(account.ID+grant.ID)
				if err := CreditWalletFundingWithTx(tx, userID, amount, WalletFundingUnknown, key, nil); err != nil {
					return err
				}
				var lot WalletFundingLot
				if err := tx.Where("user_id = ? AND source_key = ?", userID, key).First(&lot).Error; err != nil {
					return err
				}
				row := YunshuWalletGrant{ID: yunshuWalletHash(key), AccountID: account.ID, LotID: lot.ID, ExpiresAt: grant.ExpiresAt, Bucket: grant.Bucket}
				if err := tx.Create(&row).Error; err != nil {
					return err
				}
			}
			var ledgerBalance int64
			for _, entry := range input.Entries {
				if entry.Units > common.MaxWalletQuota || entry.Units < -common.MaxWalletQuota || entry.Units > 0 && ledgerBalance > common.MaxWalletQuota-entry.Units || entry.Units < 0 && ledgerBalance < -common.MaxWalletQuota-entry.Units {
					return ErrYunshuWalletInput
				}
				ledgerBalance += entry.Units
				if err := yunshuWalletLedger(tx, account, entry); err != nil {
					return err
				}
			}
			if ledgerBalance != total || total != input.Units {
				return ErrYunshuWalletConflict
			}
			var historicalUsed int64
			taskIDs := map[string]bool{}
			for _, entry := range input.Entries {
				if entry.Type == "consume" || entry.Type == "refund" {
					if entry.Units < 0 && historicalUsed > common.MaxWalletQuota+entry.Units || entry.Units > 0 && historicalUsed < -common.MaxWalletQuota+entry.Units {
						return ErrYunshuWalletInput
					}
					historicalUsed -= entry.Units
				}
				var facts struct {
					ModelID string `json:"modelId"`
					TaskID  string `json:"taskId"`
				}
				if entry.Data != "" {
					if err := common.UnmarshalJsonStr(entry.Data, &facts); err != nil {
						return ErrYunshuWalletInput
					}
				}
				kind := LogTypeManage
				if entry.Type == "consume" {
					kind = LogTypeConsume
					if facts.TaskID != "" {
						taskIDs[facts.TaskID] = true
					}
				} else if entry.Type == "refund" {
					kind = LogTypeRefund
				}
				amount := entry.Units
				if amount < 0 {
					amount = -amount
				}
				quota, err := yunshuWalletQuota(amount)
				if err != nil {
					return err
				}
				info, _ := common.Marshal(map[string]any{"client_source": entry.Source, "yunshu_task_id": facts.TaskID, "wallet_authority": "ecommerce-api", "historical_import": true, "cash_attribution": "unverified"})
				log := Log{UserId: userID, Username: user.Username, Group: user.Group, CreatedAt: entry.CreatedAt / 1000, Type: kind, ModelName: facts.ModelID, Quota: quota, RequestId: "ys_history_" + yunshuWalletHash(entry.ID)[:50], Content: yunshuWalletLogContent("Historical product points ledger; no new charge"), Other: string(info)}
				if err := tx.Create(&log).Error; err != nil {
					return err
				}
			}
			used, err := yunshuWalletQuota(historicalUsed)
			if err != nil {
				return err
			}
			if err := tx.Model(&User{}).Where("id = ?", userID).Updates(map[string]any{"used_quota": used, "request_count": len(taskIDs)}).Error; err != nil {
				return err
			}
			if err := tx.Model(account).Update("migration_hash", input.MigrationHash).Error; err != nil {
				return err
			}
			result, err = yunshuWalletSummary(tx, account)
			return err
		case "reserve":
			if !yunshuWalletIdentifier.MatchString(input.ReservationID) || !yunshuWalletIdentifier.MatchString(input.TaskID) || len(input.Fingerprint) != 64 || input.Units <= 0 || input.Units > 2147483647 || len(input.Quote) > 65536 || len(input.Pricing) > 65536 || len(input.ModelName) > 255 {
				return ErrYunshuWalletInput
			}
			id := yunshuWalletHash(account.ID + ":" + input.ReservationID)
			var prior YunshuWalletReservation
			err := tx.First(&prior, "id = ?", id).Error
			if err == nil {
				if prior.TaskID != input.TaskID || prior.Fingerprint != input.Fingerprint || prior.ReservedUnits != input.Units {
					return ErrYunshuWalletConflict
				}
				result = yunshuWalletReservationView(prior)
				return nil
			}
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			saleSnapshot, err := reserveWorkbenchSale(tx, account.ID, input)
			if err != nil {
				return err
			}
			quota, err := yunshuWalletQuota(input.Units)
			if err != nil {
				return err
			}
			if _, err := ApplyWalletFundingTargetWithTx(tx, userID, "ys:"+id, "yunshu_creation", quota, true); err != nil {
				return err
			}
			funding, err := walletFundingRequestForUpdate(tx, userID, "ys:"+id, "yunshu_creation")
			if err != nil {
				return err
			}
			if err := tx.Model(funding).Updates(map[string]any{"model_name": input.ModelName, "initial_model_name": input.ModelName}).Error; err != nil {
				return err
			}
			row := YunshuWalletReservation{ID: id, AccountID: account.ID, ExternalID: input.ReservationID, TaskID: input.TaskID, ModelName: input.ModelName, Source: input.Source, Status: "reserved", Fingerprint: input.Fingerprint, ReservedUnits: input.Units, Quote: input.Quote, Pricing: input.Pricing, SaleSnapshot: saleSnapshot, CreatedAt: time.Now().UnixMilli(), UpdatedAt: time.Now().UnixMilli()}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
			data, _ := common.Marshal(map[string]any{"description": "任务积分预占", "taskId": row.TaskID, "reservationId": row.ExternalID, "bucket": "recharge"})
			if err := yunshuWalletLedger(tx, account, YunshuWalletEntry{ID: "reserve-" + row.ID, Type: "consume", Units: -input.Units, Source: row.Source, Data: string(data)}); err != nil {
				return err
			}
			result = yunshuWalletReservationView(row)
			return nil
		case "finish":
			var row YunshuWalletReservation
			if err := lockForUpdate(tx).First(&row, "id = ? AND account_id = ?", yunshuWalletHash(account.ID+":"+input.ReservationID), account.ID).Error; err != nil {
				return err
			}
			if input.TaskID != row.TaskID || input.Fingerprint != row.Fingerprint || input.ActualUnits < 0 || input.ActualUnits > row.ReservedUnits {
				return ErrYunshuWalletConflict
			}
			if input.Status != "settled" && input.Status != "refunded" && input.Status != "review" {
				return ErrYunshuWalletInput
			}
			if input.Status == "refunded" && input.ActualUnits != 0 || len(input.Reason) > 128 || len(input.Pricing) > 65536 {
				return ErrYunshuWalletInput
			}
			if row.Status == "settled" || row.Status == "refunded" {
				if row.ActualUnits != input.ActualUnits || row.Status != input.Status {
					return ErrYunshuWalletConflict
				}
				result = yunshuWalletReservationView(row)
				return nil
			}
			if err := validateWorkbenchSaleFinish(tx, row, input); err != nil {
				return err
			}
			if input.Status != "review" {
				quota, err := yunshuWalletQuota(input.ActualUnits)
				if err != nil {
					return err
				}
				if _, err := ApplyWalletFundingTargetWithTx(tx, userID, "ys:"+row.ID, "yunshu_creation", quota, true); err != nil {
					return err
				}
				difference := row.ReservedUnits - input.ActualUnits
				if difference > 0 {
					data, _ := common.Marshal(map[string]any{"description": "任务未消费的预占积分退回", "taskId": row.TaskID, "reservationId": row.ExternalID, "bucket": "recharge"})
					if err := yunshuWalletLedger(tx, account, YunshuWalletEntry{ID: "refund-" + row.ID, Type: "refund", Units: difference, Source: row.Source, Data: string(data)}); err != nil {
						return err
					}
				}
				if err := tx.Model(&User{}).Where("id = ?", userID).Updates(map[string]any{"used_quota": gorm.Expr("used_quota + ?", quota), "request_count": gorm.Expr("request_count + 1")}).Error; err != nil {
					return err
				}
				info, _ := common.Marshal(map[string]any{"client_source": row.Source, "yunshu_task_id": row.TaskID, "wallet_authority": "ecommerce-api", "product_credit_scale": 100})
				log := Log{UserId: userID, Username: user.Username, Group: user.Group, Type: LogTypeConsume, CreatedAt: time.Now().Unix(), ModelName: row.ModelName, Quota: quota, Content: yunshuWalletLogContent("Yunshu creative task"), RequestId: "ys_" + row.ID[:60], Other: string(info)}
				if err := tx.Create(&log).Error; err != nil {
					return err
				}
			}
			row.Status = input.Status
			row.ActualUnits = input.ActualUnits
			row.Reason = input.Reason
			row.UpdatedAt = time.Now().UnixMilli()
			if input.Pricing != "" {
				row.Pricing = input.Pricing
			}
			if err := tx.Save(&row).Error; err != nil {
				return err
			}
			result = yunshuWalletReservationView(row)
			return nil
		case "credit":
			if !yunshuWalletIdentifier.MatchString(input.EventID) || input.Units <= 0 || input.PaidAmountMinor <= 0 || input.PaidAmountMinor > 100000000 || !yunshuWalletIdentifier.MatchString(input.ProviderPaymentID) || len(input.Description) > 300 {
				return ErrYunshuWalletInput
			}
			id := yunshuWalletHash(account.ID + "\x00" + input.EventID)
			proof, _ := common.Marshal(map[string]any{"event": input.EventID, "payment": input.ProviderPaymentID, "units": input.Units, "amountMinor": input.PaidAmountMinor})
			reference := yunshuWalletHash(string(proof))
			var old YunshuWalletLedger
			if err := tx.First(&old, "id = ?", id).Error; err == nil {
				if old.DeltaUnits != input.Units || old.ReferenceHash != reference {
					return ErrYunshuWalletConflict
				}
				result, err = yunshuWalletSummary(tx, account)
				return err
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			quota, err := yunshuWalletQuota(input.Units)
			if err != nil {
				return err
			}
			if input.ExpiresAt <= time.Now().UnixMilli() || input.ExpiresAt > time.Now().AddDate(20, 0, 0).UnixMilli() {
				return ErrYunshuWalletInput
			}
			// The authenticated orchestrator submits only a verified payment event.
			// Unknown cash attribution is retained until the merchant amount is supplied.
			cash := decimal.NewFromInt(input.PaidAmountMinor).Div(decimal.NewFromInt(100))
			if err := CreditWalletFundingWithTx(tx, userID, quota, WalletFundingPaid, "ys-payment:"+id, &cash); err != nil {
				return err
			}
			var lot WalletFundingLot
			if err := tx.Where("user_id = ? AND source_key = ?", userID, "ys-payment:"+id).First(&lot).Error; err != nil {
				return err
			}
			if err := tx.Create(&YunshuWalletGrant{ID: id, AccountID: account.ID, LotID: lot.ID, ExpiresAt: input.ExpiresAt, Bucket: "recharge"}).Error; err != nil {
				return err
			}
			data, _ := common.Marshal(map[string]any{"description": input.Description, "orderId": input.EventID, "bucket": "recharge"})
			if err := yunshuWalletLedger(tx, account, YunshuWalletEntry{ID: input.EventID, Type: "recharge", Units: input.Units, Source: input.Source, Data: string(data)}); err != nil {
				return err
			}
			if err := tx.Model(&YunshuWalletLedger{}).Where("id = ?", id).Updates(map[string]any{"payment_id": input.ProviderPaymentID, "reference_hash": reference}).Error; err != nil {
				return err
			}
			info, _ := common.Marshal(map[string]any{"client_source": input.Source, "wallet_authority": "ecommerce-api", "payment_id": input.ProviderPaymentID, "amount_minor": input.PaidAmountMinor, "currency": "CNY"})
			log := Log{UserId: userID, Username: user.Username, Group: user.Group, Type: LogTypeTopup, Quota: quota, CreatedAt: time.Now().Unix(), RequestId: "ys_pay_" + id[:55], Content: yunshuWalletLogContent("Yunshu verified recharge"), Other: string(info)}
			if err := tx.Create(&log).Error; err != nil {
				return err
			}
			result, err = yunshuWalletSummary(tx, account)
			return err
		default:
			return fmt.Errorf("%w: action", ErrYunshuWalletInput)
		}
	})
	if err == nil && userID > 0 {
		InvalidateWalletFundingCache(userID)
	}
	return result, err
}
