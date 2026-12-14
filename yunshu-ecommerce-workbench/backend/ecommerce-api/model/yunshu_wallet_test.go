package model

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"gorm.io/gorm/schema"
)

func TestYunshuWalletDatabase(t *testing.T) {
	kind := os.Getenv("TEST_WALLET_FUNDING_DIALECT")
	if kind == "" {
		kind = "sqlite"
	}
	var driver gorm.Dialector
	switch kind {
	case "sqlite":
		driver = sqlite.Open(filepath.Join(t.TempDir(), "wallet.db") + "?_pragma=busy_timeout(30000)&_txlock=immediate")
	case "mysql":
		require.NotEmpty(t, os.Getenv("TEST_MYSQL_DSN"))
		driver = mysql.Open(os.Getenv("TEST_MYSQL_DSN"))
	case "postgres":
		require.NotEmpty(t, os.Getenv("TEST_POSTGRES_DSN"))
		driver = postgres.New(postgres.Config{DSN: os.Getenv("TEST_POSTGRES_DSN"), PreferSimpleProtocol: true})
	default:
		t.Fatal("unsupported fixture dialect")
	}
	prefix := fmt.Sprintf("yw_%d_", time.Now().UnixNano())
	db, err := gorm.Open(driver, &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: prefix}, Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(4)
	oldDB, oldLog, oldType, oldRedis, oldBatch := DB, LOG_DB, common.MainDatabaseType(), common.RedisEnabled, common.BatchUpdateEnabled
	DB, LOG_DB, common.RedisEnabled, common.BatchUpdateEnabled = db, db, false, false
	common.SetMainDatabaseType(common.DatabaseType(kind))
	initCol()
	models := append([]any{&User{}, &Log{}, &Redemption{}}, WalletFundingModels()...)
	models = append(models, YunshuWalletModels()...)
	t.Cleanup(func() {
		for i := len(models) - 1; i >= 0; i-- {
			require.NoError(t, db.Migrator().DropTable(models[i]))
		}
		DB, LOG_DB, common.RedisEnabled, common.BatchUpdateEnabled = oldDB, oldLog, oldRedis, oldBatch
		common.SetMainDatabaseType(oldType)
		initCol()
		require.NoError(t, sqlDB.Close())
	})
	// Upgrade a populated released users schema, then run startup twice.
	require.NoError(t, db.AutoMigrate(&User{}))
	legacy := User{Username: "legacy-user", Password: "fixture-unusable", Quota: 123, AffCode: "legacy-aff"}
	require.NoError(t, db.Create(&legacy).Error)
	require.NoError(t, db.AutoMigrate(models...))
	require.NoError(t, ensureUserQuotaColumns(db, common.DatabaseType(kind)))
	require.NoError(t, InitYunshuWallet())
	require.NoError(t, InitYunshuWallet())
	var preserved User
	require.NoError(t, db.First(&preserved, legacy.Id).Error)
	assert.Equal(t, 123, preserved.Quota)
	var version string
	query := "SELECT version()"
	if kind == "sqlite" {
		query = "SELECT sqlite_version()"
	}
	require.NoError(t, db.Raw(query).Scan(&version).Error)
	t.Logf("%s; table prefix %s", version, prefix)
	fingerprint := strings.Repeat("a", 64)
	opening := YunshuWalletInput{OwnerID: "fixture-owner", MigrationHash: strings.Repeat("b", 64), Units: 10000, Grants: []YunshuWalletGrantInput{{ID: "remaining-grant", Units: 10000, ExpiresAt: time.Now().Add(24 * time.Hour).UnixMilli(), Bucket: "recharge"}}, Entries: []YunshuWalletEntry{{ID: "old-grant", Type: "redeem", Units: 12000, Source: "unknown", Data: `{"description":"historical grant"}`}, {ID: "old-charge", Type: "consume", Units: -2000, Source: "web", Data: `{"description":"historical consumption"}`}}}
	value, err := ExecuteYunshuWallet("migrate", opening)
	require.NoError(t, err)
	summary := value.(map[string]any)
	userID := summary["gatewayUserId"].(int)
	assert.Equal(t, 10000, summary["balanceUnits"])
	_, err = ExecuteYunshuWallet("migrate", opening)
	require.NoError(t, err)
	changed := opening
	changed.MigrationHash = strings.Repeat("c", 64)
	_, err = ExecuteYunshuWallet("migrate", changed)
	require.ErrorIs(t, err, ErrYunshuWalletConflict)
	reserve := YunshuWalletInput{OwnerID: opening.OwnerID, ReservationID: "reservation-one", TaskID: "task-one", ModelName: "fixture-model", Source: "web", Fingerprint: fingerprint, Units: 6000, Quote: `{"credits":60}`}
	_, err = ExecuteYunshuWallet("reserve", reserve)
	require.NoError(t, err)
	_, err = ExecuteYunshuWallet("reserve", reserve)
	require.NoError(t, err)
	check := func(want int) {
		var user User
		require.NoError(t, db.First(&user, userID).Error)
		assert.Equal(t, want, user.Quota)
		var remaining int64
		require.NoError(t, db.Model(&WalletFundingLot{}).Where("user_id = ?", userID).Select("COALESCE(SUM(remaining_quota),0)").Scan(&remaining).Error)
		assert.Equal(t, int64(want), remaining)
	}
	check(4000)
	oversized := reserve
	oversized.ReservationID = "overflow"
	oversized.Units = math.MaxInt64
	_, err = ExecuteYunshuWallet("reserve", oversized)
	require.ErrorIs(t, err, ErrYunshuWalletInput)
	check(4000)
	bad := reserve
	bad.ReservationID = "too-expensive"
	_, err = ExecuteYunshuWallet("reserve", bad)
	require.ErrorIs(t, err, ErrInsufficientWalletFunding)
	check(4000)
	settle := reserve
	settle.Status = "settled"
	settle.ActualUnits = 2000
	_, err = ExecuteYunshuWallet("finish", settle)
	require.NoError(t, err)
	_, err = ExecuteYunshuWallet("finish", settle)
	require.NoError(t, err)
	check(8000)
	var count int64
	require.NoError(t, db.Model(&Log{}).Where("user_id = ? AND type = ?", userID, LogTypeConsume).Count(&count).Error)
	assert.Equal(t, int64(2), count)
	settle.ActualUnits = 1000
	_, err = ExecuteYunshuWallet("finish", settle)
	require.ErrorIs(t, err, ErrYunshuWalletConflict)
	check(8000)
	// Two devices race for funds that cover exactly one request.
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for i := range 2 {
		wg.Go(func() {
			request := reserve
			request.ReservationID = fmt.Sprintf("race-%d", i)
			request.TaskID = request.ReservationID
			_, err := ExecuteYunshuWallet("reserve", request)
			results <- err
		})
	}
	wg.Wait()
	close(results)
	success := 0
	for err := range results {
		if err == nil {
			success++
		} else {
			require.ErrorIs(t, err, ErrInsufficientWalletFunding)
		}
	}
	assert.Equal(t, 1, success)
	check(2000)
	var winner YunshuWalletReservation
	require.NoError(t, db.Where("account_id = ? AND status = ?", yunshuWalletHash("yunshu-video\x00"+opening.OwnerID), "reserved").First(&winner).Error)
	refund := reserve
	refund.ReservationID = winner.ExternalID
	refund.TaskID = winner.TaskID
	refund.Status = "refunded"
	refund.ActualUnits = 0
	_, err = ExecuteYunshuWallet("finish", refund)
	require.NoError(t, err)
	_, err = ExecuteYunshuWallet("finish", refund)
	require.NoError(t, err)
	check(8000)
	other := reserve
	other.OwnerID = "other-owner"
	_, err = ExecuteYunshuWallet("reservation", other)
	require.ErrorIs(t, err, gorm.ErrRecordNotFound)
	// Native admin funding and native redemption appear in the same wallet.
	require.NoError(t, CreditUserGiftQuota(userID, 1000, "fixture-admin-grant"))
	check(9000)
	redemption := Redemption{Key: "0123456789abcdef0123456789abcdef", Status: common.RedemptionCodeStatusEnabled, Name: "synthetic only", Quota: 500}
	require.NoError(t, db.Create(&redemption).Error)
	_, err = ExecuteYunshuWallet("redeem", YunshuWalletInput{OwnerID: opening.OwnerID, Code: redemption.Key})
	require.NoError(t, err)
	check(9500)
	_, err = ExecuteYunshuWallet("redeem", YunshuWalletInput{OwnerID: opening.OwnerID, Code: redemption.Key})
	require.Error(t, err)
	check(9500)
	ledger, err := ExecuteYunshuWallet("ledger", YunshuWalletInput{OwnerID: opening.OwnerID})
	require.NoError(t, err)
	assert.GreaterOrEqual(t, len(ledger.([]YunshuWalletLedger)), 6)
	// Existing grant expiry survives migration and does not remove later native funds.
	expiring := reserve
	expiring.ReservationID = "expires-while-reserved"
	expiring.TaskID = expiring.ReservationID
	expiring.Units = 1000
	_, err = ExecuteYunshuWallet("reserve", expiring)
	require.NoError(t, err)
	require.NoError(t, db.Model(&YunshuWalletGrant{}).Where("account_id = ?", yunshuWalletHash("yunshu-video\x00"+opening.OwnerID)).Update("expires_at", time.Now().Add(-time.Minute).UnixMilli()).Error)
	_, err = ExecuteYunshuWallet("summary", YunshuWalletInput{OwnerID: opening.OwnerID})
	require.NoError(t, err)
	check(1500)
	expiring.Status = "refunded"
	expiring.ActualUnits = 0
	_, err = ExecuteYunshuWallet("finish", expiring)
	require.NoError(t, err)
	_, err = ExecuteYunshuWallet("summary", YunshuWalletInput{OwnerID: opening.OwnerID})
	require.NoError(t, err)
	check(1500)
	credit := YunshuWalletInput{OwnerID: opening.OwnerID, EventID: "synthetic-paid-order", Units: 100000, PaidAmountMinor: 100, ProviderPaymentID: "synthetic-provider-payment", Description: "controlled paid fact", Source: "web"}
	credit.ExpiresAt = time.Now().Add(24 * time.Hour).UnixMilli()
	_, err = ExecuteYunshuWallet("credit", credit)
	require.NoError(t, err)
	_, err = ExecuteYunshuWallet("credit", credit)
	require.NoError(t, err)
	check(101500)
	conflict := credit
	conflict.PaidAmountMinor = 200
	_, err = ExecuteYunshuWallet("credit", conflict)
	require.ErrorIs(t, err, ErrYunshuWalletConflict)
	check(101500)
	otherCredit := credit
	otherCredit.OwnerID = "other-owner"
	otherCredit.EventID = "another-order"
	_, err = ExecuteYunshuWallet("credit", otherCredit)
	require.Error(t, err)
	require.NoError(t, db.Model(&User{}).Where("id = ?", userID).Update("status", common.UserStatusDisabled).Error)
	_, err = ExecuteYunshuWallet("summary", YunshuWalletInput{OwnerID: opening.OwnerID})
	require.ErrorIs(t, err, ErrYunshuWalletDisabled)
	check(101500)
}
