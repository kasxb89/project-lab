package controller

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const workbenchRetailTestKey = "synthetic-workbench-retail-wallet-key-20261209"

// The caller supplies the one task-owned synthetic database. Each fixture uses
// a new schema, never a database copy or a production table.
func setupWorkbenchRetailPG(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("ECOMMERCE_RETAIL_TEST_DSN")
	if dsn == "" {
		t.Skip("set ECOMMERCE_RETAIL_TEST_DSN to the task-owned PostgreSQL database")
	}
	require.Contains(t, dsn, "host=/tmp")
	admin, err := gorm.Open(postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	adminSQL, err := admin.DB()
	require.NoError(t, err)
	var database, owner, version string
	require.NoError(t, admin.Raw("SELECT current_database()").Scan(&database).Error)
	require.NoError(t, admin.Raw("SELECT current_user").Scan(&owner).Error)
	require.NoError(t, admin.Raw("SELECT version()").Scan(&version).Error)
	require.True(t, strings.HasPrefix(database, "codex_ecommerce_price_link_"), "only a disposable retail test database is permitted")
	schema := fmt.Sprintf("retail_%x", time.Now().UnixNano())
	require.NoError(t, admin.Exec("CREATE SCHEMA "+schema).Error)
	var schemaOID uint32
	require.NoError(t, admin.Raw("SELECT oid FROM pg_namespace WHERE nspname = ?", schema).Scan(&schemaOID).Error)
	t.Logf("%s; synthetic schema=%s oid=%d", version, schema, schemaOID)
	query := url.Values{"host": {"/tmp"}, "sslmode": {"disable"}, "search_path": {schema}}
	isolated := (&url.URL{Scheme: "postgresql", User: url.User(owner), Path: "/" + database, RawQuery: query.Encode()}).String()
	initial, err := gorm.Open(postgres.New(postgres.Config{DSN: isolated, PreferSimpleProtocol: true}), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	require.NoError(t, err)
	require.NoError(t, initial.AutoMigrate(&model.Option{}))
	initialSQL, err := initial.DB()
	require.NoError(t, err)
	require.NoError(t, initialSQL.Close())
	oldDB, oldLog := model.DB, model.LOG_DB
	oldMain, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
	oldMaster, oldRedis, oldMemory, oldBatch := common.IsMasterNode, common.RedisEnabled, common.MemoryCacheEnabled, common.BatchUpdateEnabled
	common.IsMasterNode, common.RedisEnabled, common.MemoryCacheEnabled, common.BatchUpdateEnabled = false, false, false, false
	t.Setenv("SQL_DSN", isolated)
	t.Setenv("LOG_SQL_DSN", "")
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	t.Setenv("ECOMMERCE_WALLET_KEY", workbenchRetailTestKey)
	require.NoError(t, model.InitDB())
	db := model.DB
	db.Logger = logger.Default.LogMode(logger.Silent)
	model.LOG_DB = db
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(8)
	models := append([]any{&model.Option{}, &model.User{}, &model.Log{}, &model.AuditLog{}, &model.Redemption{}}, model.WalletFundingModels()...)
	models = append(models, model.YunshuWalletModels()...)
	require.NoError(t, db.AutoMigrate(models...))
	t.Cleanup(func() {
		require.NoError(t, sqlDB.Close())
		model.DB, model.LOG_DB = oldDB, oldLog
		common.IsMasterNode, common.RedisEnabled, common.MemoryCacheEnabled, common.BatchUpdateEnabled = oldMaster, oldRedis, oldMemory, oldBatch
		common.SetDatabaseTypes(oldMain, oldLogType)
		var currentOID uint32
		require.NoError(t, admin.Raw("SELECT oid FROM pg_namespace WHERE nspname = ?", schema).Scan(&currentOID).Error)
		require.Equal(t, schemaOID, currentOID)
		require.NoError(t, admin.Exec("DROP SCHEMA "+schema+" CASCADE").Error)
		require.NoError(t, adminSQL.Close())
	})
	require.NoError(t, model.InitYunshuWallet())
	require.NoError(t, model.InitYunshuWallet(), "fresh schema migrations are repeatable")
	setupWorkbenchRetailAvailability(t)
	return db
}

func writeWorkbenchTextRateOption(t *testing.T, db *gorm.DB, key string, value any) {
	t.Helper()
	encoded, err := common.Marshal(value)
	require.NoError(t, err)
	require.NoError(t, db.Where("key = ?", key).Delete(&model.Option{}).Error)
	require.NoError(t, db.Create(&model.Option{Key: key, Value: string(encoded)}).Error)
}

func setupWorkbenchTextRatesPG(t *testing.T, db *gorm.DB) {
	t.Helper()
	require.NoError(t, db.AutoMigrate(&model.Channel{}, &model.Ability{}))
	const name = "deepseek-v4.1-flash"
	require.NoError(t, db.Create(&model.Channel{Id: 7, Type: 1, Name: "synthetic-text-rate", Key: "unused-synthetic-key", Status: common.ChannelStatusEnabled, Models: name, Group: "product"}).Error)
	require.NoError(t, db.Create(&model.Ability{Group: "product", Model: name, ChannelId: 7, Enabled: true}).Error)
	for key, value := range map[string]map[string]float64{
		"ModelRatio": {name: 0.1}, "CompletionRatio": {name: 4}, "CacheRatio": {name: 0.02}, "GroupRatio": {"product": 1},
	} {
		writeWorkbenchTextRateOption(t, db, key, value)
	}
}

func TestWorkbenchTextRatesPGAuthority(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	setupWorkbenchTextRatesPG(t, db)
	const owner = "synthetic-text-rate-owner"
	const name = "deepseek-v4.1-flash"
	_, err := model.ExecuteYunshuWallet("summary", model.YunshuWalletInput{OwnerID: owner})
	require.NoError(t, err)
	writeOption := func(key string, value any) {
		t.Helper()
		writeWorkbenchTextRateOption(t, db, key, value)
	}
	input := model.WorkbenchTextRatesInput{OwnerID: owner, ModelID: name}
	rates, err := model.GetWorkbenchTextRates(context.Background(), input)
	require.NoError(t, err)
	assert.Equal(t, model.WorkbenchTokenRates{Input: 1, CacheHit: 0.02, Output: 4}, rates.RatesPerMillionTokens)
	assert.Equal(t, "retail", rates.PriceType)
	assert.Equal(t, common.WorkbenchQuotaUnitsPerCNY, rates.QuotaUnitsPerCNY)
	assert.Len(t, rates.Revision, 64)
	firstRevision := rates.Revision
	writeOption("GroupGroupRatio", map[string]map[string]float64{"default": {"product": 0.8}})
	rates, err = model.GetWorkbenchTextRates(context.Background(), input)
	require.NoError(t, err)
	assert.Equal(t, model.WorkbenchTokenRates{Input: 0.8, CacheHit: 0.016, Output: 3.2}, rates.RatesPerMillionTokens)
	assert.NotEqual(t, firstRevision, rates.Revision)
	writeOption("ModelRatio", map[string]float64{name: 0.2})
	updated, err := model.GetWorkbenchTextRates(context.Background(), input)
	require.NoError(t, err)
	assert.Equal(t, 1.6, updated.RatesPerMillionTokens.Input)
	assert.Equal(t, 0.8, rates.RatesPerMillionTokens.Input, "old tariff remains a frozen value")
	assert.NotEqual(t, rates.Revision, updated.Revision)
	engine := gin.New()
	require.NoError(t, SetYunshuWalletRoutes(engine))
	body, err := common.Marshal(input)
	require.NoError(t, err)
	for _, scenario := range []struct {
		name, key, remote, origin string
		status                    int
	}{
		{"missing credential", "", "127.0.0.1:1234", "", http.StatusUnauthorized},
		{"wrong credential", "wrong-synthetic-key", "127.0.0.1:1234", "", http.StatusUnauthorized},
		{"browser origin", workbenchRetailTestKey, "127.0.0.1:1234", "https://example.invalid", http.StatusForbidden},
		{"remote plaintext", workbenchRetailTestKey, "192.0.2.1:1234", "", http.StatusForbidden},
		{"trusted service", workbenchRetailTestKey, "127.0.0.1:1234", "", http.StatusOK},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "/api/yunshu-video/wallet/text-rates", bytes.NewReader(body))
			request.RemoteAddr = scenario.remote
			request.Header.Set("Content-Type", "application/json")
			if scenario.key != "" {
				request.Header.Set("Authorization", "Bearer "+scenario.key)
			}
			if scenario.origin != "" {
				request.Header.Set("Origin", scenario.origin)
			}
			response := httptest.NewRecorder()
			engine.ServeHTTP(response, request)
			require.Equal(t, scenario.status, response.Code)
			assert.NotContains(t, response.Body.String(), owner)
			assert.NotContains(t, response.Body.String(), "unused-synthetic-key")
			if response.Code == http.StatusOK {
				assert.Equal(t, "no-store", response.Header().Get("Cache-Control"))
			} else {
				assert.NotContains(t, response.Body.String(), "ratesPerMillionTokens")
			}
		})
	}
	for _, scenario := range []struct {
		name, key string
		value     any
	}{
		{"missing explicit model", "ModelRatio", map[string]float64{}},
		{"fixed price", "ModelPrice", map[string]float64{name: 0.2}},
		{"tiered expression", "billing_setting.billing_mode", map[string]string{name: "tiered_expr"}},
		{"plugin expression", "billing_setting.plugin_billing_expr", map[string]string{"synthetic::" + name: "unsupported"}},
		{"nonuniform vision pricing", "ImageRatio", map[string]float64{name: 2}},
		{"unknown execution group", "GroupRatio", map[string]float64{"default": 1}},
		{"zero execution group", "GroupRatio", map[string]float64{"product": 0}},
		{"invalid group ratio", "GroupGroupRatio", map[string]map[string]float64{"default": {"product": -1}}},
		{"unsupported precision", "ModelRatio", map[string]float64{name: 0.100000001}},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			var original model.Option
			err := db.Where("key = ?", scenario.key).First(&original).Error
			require.True(t, err == nil || errors.Is(err, gorm.ErrRecordNotFound))
			writeOption(scenario.key, scenario.value)
			_, err = model.GetWorkbenchTextRates(context.Background(), input)
			assert.ErrorIs(t, err, model.ErrWorkbenchSaleUnavailable)
			require.NoError(t, db.Where("key = ?", scenario.key).Delete(&model.Option{}).Error)
			if original.Key != "" {
				require.NoError(t, db.Create(&original).Error)
			}
		})
	}
	var beforeAccounts, afterAccounts int64
	require.NoError(t, db.Model(&model.YunshuWalletAccount{}).Count(&beforeAccounts).Error)
	_, err = model.GetWorkbenchTextRates(context.Background(), model.WorkbenchTextRatesInput{OwnerID: "unknown-owner", ModelID: name})
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleUnavailable)
	require.NoError(t, db.Model(&model.YunshuWalletAccount{}).Count(&afterAccounts).Error)
	assert.Equal(t, beforeAccounts, afterAccounts, "rate reads cannot create unknown wallet accounts")
	_, err = model.GetWorkbenchTextRates(context.Background(), model.WorkbenchTextRatesInput{OwnerID: owner, ModelID: "unverified-text-model"})
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleUnavailable)
	require.NoError(t, db.Model(&model.Ability{}).Where("channel_id = ?", 7).Update("enabled", false).Error)
	_, err = model.GetWorkbenchTextRates(context.Background(), input)
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleUnavailable)
	require.NoError(t, db.Model(&model.Ability{}).Where("channel_id = ?", 7).Update("enabled", true).Error)
	require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 7).Update("status", common.ChannelStatusManuallyDisabled).Error)
	_, err = model.GetWorkbenchTextRates(context.Background(), input)
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleUnavailable, "an enabled ability cannot bypass its disabled channel")
}

func retailPriceChanges(book model.WorkbenchRetailBook, id, price string) []model.WorkbenchRetailChange {
	changes := make([]model.WorkbenchRetailChange, 0, len(book.Entries))
	for _, entry := range book.Entries {
		value := entry.PriceCNY
		if entry.ID == id {
			value = price
		}
		changes = append(changes, model.WorkbenchRetailChange{ID: entry.ID, PriceCNY: value})
	}
	return changes
}

func retailQuote(t *testing.T, task string, seconds float64) model.WorkbenchSaleQuote {
	t.Helper()
	request := model.WorkbenchSaleQuoteRequest{OwnerID: "retail-fixture-owner", RequestHash: fmt.Sprintf("%x", sha256.Sum256([]byte(task))),
		Lines: []model.WorkbenchSaleLineInput{{ID: "video", Kind: "video", ModelID: "happywan", Resolution: "480p", Count: 1, Seconds: seconds}}}
	quote, err := model.CreateWorkbenchSaleQuote(context.Background(), request, workbenchRetailTestKey)
	require.NoError(t, err)
	return quote
}

func retailReserve(task, id string, quote model.WorkbenchSaleQuote) model.YunshuWalletInput {
	return model.YunshuWalletInput{OwnerID: "retail-fixture-owner", ReservationID: id, TaskID: task, ModelName: "happywan", Source: "web",
		Fingerprint: fmt.Sprintf("%x", sha256.Sum256([]byte(task+quote.Revision))), Units: quote.Units, Quote: `{}`, RequestHash: quote.RequestHash, SaleQuote: &quote}
}

func TestWorkbenchRetailPGPriceAuthority(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	ctx := context.Background()
	book, err := model.GetWorkbenchRetailPrices(ctx)
	require.NoError(t, err)
	require.Len(t, book.Entries, 84)
	var optionCount int64
	require.NoError(t, db.Model(&model.Option{}).Where("key = ?", model.WorkbenchRetailPricesKey).Count(&optionCount).Error)
	assert.Zero(t, optionCount, "reading seed must not mutate configuration")
	var target string
	for _, entry := range book.Entries {
		if entry.Kind == "video" && entry.ModelID == "happywan" && entry.Resolution == "480p" {
			target = entry.ID
		}
	}
	require.NotEmpty(t, target)
	// An older deployment can have prices for only a subset of the new seed.
	// New specifications inherit their seed price; removed IDs stay preserved
	// in storage so deploying an expanded book never erases a committed price.
	older, err := common.Marshal(map[string]any{"schema": 1, "prices": map[string]string{target: "0.45", "retired-synthetic-spec": "19"}})
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.Option{Key: model.WorkbenchRetailPricesKey, Value: string(older)}).Error)
	book, err = model.GetWorkbenchRetailPrices(ctx)
	require.NoError(t, err)
	require.Len(t, book.Entries, 84)
	assert.Equal(t, int64(45000), retailQuote(t, "upgraded-seed", 1).Units)
	_, err = model.SaveWorkbenchRetailPrices(ctx, book.Revision, retailPriceChanges(book, target, "0"))
	assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput)
	_, err = model.SaveWorkbenchRetailPrices(ctx, book.Revision, retailPriceChanges(book, target, "21474.83648"))
	assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput)
	_, err = model.SaveWorkbenchRetailPrices(ctx, book.Revision, retailPriceChanges(book, target, "0.123456"))
	assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput)
	_, err = model.SaveWorkbenchRetailPrices(ctx, book.Revision, []model.WorkbenchRetailChange{{ID: "unknown-synthetic-id", PriceCNY: ".5"}})
	assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput)
	first, err := model.SaveWorkbenchRetailPrices(ctx, book.Revision, retailPriceChanges(book, target, "0.5"))
	require.NoError(t, err)
	second, err := model.GetWorkbenchRetailPrices(ctx)
	require.NoError(t, err)
	assert.Equal(t, first.Revision, second.Revision, "seed reload must preserve committed overrides")
	assert.Equal(t, int64(50000), retailQuote(t, "seed-read", 1).Units)
	assert.Equal(t, int64(1), retailQuote(t, "fractional-usage", 0.00001).Units, "round each fractional line up to one raw quota unit")
	var stored model.Option
	require.NoError(t, db.Where("key = ?", model.WorkbenchRetailPricesKey).First(&stored).Error)
	var saved struct {
		Prices map[string]string `json:"prices"`
	}
	require.NoError(t, common.UnmarshalJsonStr(stored.Value, &saved))
	assert.Equal(t, "19", saved.Prices["retired-synthetic-spec"])
	var group sync.WaitGroup
	results := make(chan error, 2)
	for _, price := range []string{"0.6", "0.7"} {
		group.Go(func() {
			_, err := model.SaveWorkbenchRetailPrices(ctx, first.Revision, retailPriceChanges(first, target, price))
			results <- err
		})
	}
	group.Wait()
	close(results)
	committed, conflicts := 0, 0
	for err := range results {
		if err == nil {
			committed++
		} else if errors.Is(err, model.ErrWorkbenchRetailConflict) {
			conflicts++
		} else {
			t.Fatal(err)
		}
	}
	assert.Equal(t, 1, committed)
	assert.Equal(t, 1, conflicts)
	current, err := model.GetWorkbenchRetailPrices(ctx)
	require.NoError(t, err)
	before := current.Entries[0]
	request := httptest.NewRequest(http.MethodPut, "/api/yunshu-video/retail-prices", strings.NewReader(`{"expectedRevision":"`+current.Revision+`","entries":[{"id":"`+before.ID+`","priceCny":"1","modelId":"tampered"}]}`))
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	controller, _ := gin.CreateTestContext(recorder)
	controller.Request = request
	SaveWorkbenchRetailPrices(controller)
	assert.Equal(t, http.StatusBadRequest, recorder.Code)
	after, err := model.GetWorkbenchRetailPrices(ctx)
	require.NoError(t, err)
	assert.Equal(t, current.Revision, after.Revision)
}

func TestWorkbenchRetailPGQuoteReservationLifecycle(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	ctx := context.Background()
	opening := model.YunshuWalletInput{OwnerID: "retail-fixture-owner", EventID: "fixture-paid", Units: 1000000, PaidAmountMinor: 1000,
		ProviderPaymentID: "synthetic-paid-fact", Description: "synthetic funding only", Source: "web", ExpiresAt: time.Now().Add(time.Hour).UnixMilli()}
	_, err := model.ExecuteYunshuWallet("credit", opening)
	require.NoError(t, err)
	quote := retailQuote(t, "old-reserved", 2)
	stale := retailQuote(t, "not-reserved", 2)
	input := retailReserve("old-reserved", "reservation-1", quote)
	_, err = model.ExecuteYunshuWallet("reserve", input)
	require.NoError(t, err)
	book, err := model.GetWorkbenchRetailPrices(ctx)
	require.NoError(t, err)
	_, err = model.SaveWorkbenchRetailPrices(ctx, book.Revision, retailPriceChanges(book, quote.Lines[0].EntryID, "0.8"))
	require.NoError(t, err)
	_, err = model.ExecuteYunshuWallet("reserve", retailReserve("not-reserved", "stale-1", stale))
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleQuoteStale)
	_, err = model.ExecuteYunshuWallet("reserve", input)
	require.NoError(t, err, "old reservation retry ignores current prices")
	settle := input
	settle.Status, settle.ActualUnits = "settled", quote.Lines[0].UnitQuota
	settle.ActualLines = []model.WorkbenchSaleActualLine{{ID: "video", Count: 1, Seconds: 1}}
	invalid := settle
	invalid.ActualUnits++
	_, err = model.ExecuteYunshuWallet("finish", invalid)
	assert.ErrorIs(t, err, model.ErrYunshuWalletConflict, "Node must not override frozen amounts")
	invalid = settle
	invalid.ActualLines = nil
	_, err = model.ExecuteYunshuWallet("finish", invalid)
	assert.ErrorIs(t, err, model.ErrYunshuWalletConflict, "a media settlement requires measured output facts")
	_, err = model.ExecuteYunshuWallet("finish", settle)
	require.NoError(t, err)
	_, err = model.ExecuteYunshuWallet("finish", settle)
	require.NoError(t, err)
	continuation := input
	continuation.ReservationID, continuation.Units = "reservation-2", quote.Units-settle.ActualUnits
	_, err = model.ExecuteYunshuWallet("reserve", continuation)
	require.NoError(t, err, "continuation retains the first price after repricing")
	continuation.Status, continuation.ActualUnits = "settled", quote.Lines[0].UnitQuota
	continuation.ActualLines = []model.WorkbenchSaleActualLine{{ID: "video", Count: 1, Seconds: 2}}
	_, err = model.ExecuteYunshuWallet("finish", continuation)
	require.NoError(t, err)
	fresh := retailQuote(t, "new-price", 1)
	assert.Equal(t, int64(80000), fresh.Units)
	refunded := retailReserve("new-price", "refund-1", fresh)
	_, err = model.ExecuteYunshuWallet("reserve", refunded)
	require.NoError(t, err)
	refunded.Status, refunded.ActualUnits = "refunded", 0
	_, err = model.ExecuteYunshuWallet("finish", refunded)
	require.NoError(t, err)
	_, err = model.ExecuteYunshuWallet("finish", refunded)
	require.NoError(t, err)
	var account model.YunshuWalletAccount
	require.NoError(t, db.Where("owner_id = ?", opening.OwnerID).First(&account).Error)
	var user model.User
	require.NoError(t, db.First(&user, *account.UserID).Error)
	assert.Equal(t, int64(1000000)-quote.Units, int64(user.Quota))
	var snapshots int64
	require.NoError(t, db.Model(&model.YunshuWalletReservation{}).Where("sale_snapshot <> ?", "").Count(&snapshots).Error)
	assert.Equal(t, int64(3), snapshots)
}

func TestWorkbenchRetailPGNonMediaCompatibility(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	const owner = "existing-nonmedia-owner"
	_, err := model.ExecuteYunshuWallet("summary", model.YunshuWalletInput{OwnerID: owner})
	require.NoError(t, err)
	var account model.YunshuWalletAccount
	require.NoError(t, db.Where("owner_id = ?", owner).First(&account).Error)
	require.NoError(t, model.CreditUserGiftQuota(*account.UserID, 10000, "synthetic-nonmedia-opening"))
	// Text, voice and processing each keep their existing amount contract.
	for _, tool := range []string{"chat", "speech", "quality"} {
		input := model.YunshuWalletInput{OwnerID: owner, ReservationID: tool, TaskID: tool, ModelName: "existing-" + tool,
			Source: "web", Fingerprint: fmt.Sprintf("%x", sha256.Sum256([]byte(tool))), Units: 1000, Quote: `{"tool":"` + tool + `"}`}
		_, err := model.ExecuteYunshuWallet("reserve", input)
		require.NoError(t, err)
		input.Status, input.ActualUnits = "settled", 600
		_, err = model.ExecuteYunshuWallet("finish", input)
		require.NoError(t, err)
		_, err = model.ExecuteYunshuWallet("finish", input)
		require.NoError(t, err)
	}
	for _, tool := range []string{"image", "image-set", "video", "clone", "workbench-generation", "unknown", ""} {
		input := model.YunshuWalletInput{OwnerID: owner, ReservationID: "rejected-" + tool, TaskID: "rejected-" + tool,
			ModelName: "not-authority", Source: "web", Fingerprint: strings.Repeat("f", 64), Units: 1000, Quote: `{"tool":"` + tool + `"}`}
		_, err := model.ExecuteYunshuWallet("reserve", input)
		assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput, "new tool %q must not bypass the sale authority", tool)
	}
	var user model.User
	require.NoError(t, db.First(&user, *account.UserID).Error)
	assert.Equal(t, 8200, user.Quota)
	var reservations int64
	require.NoError(t, db.Model(&model.YunshuWalletReservation{}).Count(&reservations).Error)
	assert.Equal(t, int64(3), reservations)
	var priceRows int64
	require.NoError(t, db.Model(&model.Option{}).Where("key = ?", model.WorkbenchRetailPricesKey).Count(&priceRows).Error)
	assert.Zero(t, priceRows, "other billing tools must not initialize or read a new sale policy")
}

func TestWorkbenchRetailPGLegacySnapshotUpgrade(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	_, err := model.ExecuteYunshuWallet("summary", model.YunshuWalletInput{OwnerID: "legacy-retail-owner"})
	require.NoError(t, err)
	var account model.YunshuWalletAccount
	require.NoError(t, db.Where("owner_id = ?", "legacy-retail-owner").First(&account).Error)
	require.NoError(t, model.CreditUserGiftQuota(*account.UserID, 10000, "synthetic-legacy-opening"))
	legacyID := fmt.Sprintf("%x", sha256.Sum256([]byte(account.ID+":legacy-reservation")))
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		_, err := model.ApplyWalletFundingTargetWithTx(tx, *account.UserID, "ys:"+legacyID, "yunshu_creation", 1234, true)
		return err
	}))
	require.NoError(t, db.Migrator().DropColumn(&model.YunshuWalletReservation{}, "SaleSnapshot"))
	row := map[string]any{"id": legacyID, "account_id": account.ID, "external_id": "legacy-reservation", "task_id": "legacy-task", "model_name": "happywan", "source": "web", "status": "reserved", "fingerprint": strings.Repeat("a", 64), "reserved_units": 1234, "actual_units": 0, "quote": "{}", "pricing": "{}", "created_at": 1, "updated_at": 1}
	require.NoError(t, db.Table("yunshu_wallet_reservations").Create(row).Error)
	require.NoError(t, model.InitYunshuWallet())
	require.NoError(t, model.InitYunshuWallet())
	var restored model.YunshuWalletReservation
	require.NoError(t, db.First(&restored, "id = ?", legacyID).Error)
	assert.Equal(t, int64(1234), restored.ReservedUnits)
	assert.Equal(t, "{}", restored.Pricing)
	assert.Empty(t, restored.SaleSnapshot)
	finish := model.YunshuWalletInput{OwnerID: "legacy-retail-owner", ReservationID: "legacy-reservation", TaskID: "legacy-task", Fingerprint: strings.Repeat("a", 64), Status: "settled", ActualUnits: 1000}
	_, err = model.ExecuteYunshuWallet("finish", finish)
	require.NoError(t, err, "a released reservation without a sale snapshot retains its original settlement path")
	_, err = model.ExecuteYunshuWallet("finish", finish)
	require.NoError(t, err)
	var user model.User
	require.NoError(t, db.First(&user, *account.UserID).Error)
	assert.Equal(t, 9000, user.Quota)
}

func TestWorkbenchRetailPGAuthenticationExpiryAndAudit(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	engine := gin.New()
	require.NoError(t, SetYunshuWalletRoutes(engine))
	for _, test := range []struct {
		name, key, origin string
		status            int
	}{
		{"no private service key", "", "", http.StatusUnauthorized},
		{"incorrect service key", "synthetic-incorrect", "", http.StatusUnauthorized},
		{"browser origin is forbidden", workbenchRetailTestKey, "https://example.invalid", http.StatusForbidden},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "/api/yunshu-video/wallet/sale-prices", nil)
			request.RemoteAddr = "127.0.0.1:12345"
			request.Header.Set("Authorization", "Bearer "+test.key)
			if test.origin != "" {
				request.Header.Set("Origin", test.origin)
			}
			response := httptest.NewRecorder()
			engine.ServeHTTP(response, request)
			assert.Equal(t, test.status, response.Code)
			assert.NotContains(t, response.Body.String(), "priceCny")
		})
	}
	quote := retailQuote(t, "expired-quote", 1)
	tampered := quote
	tampered.Units++
	_, err := model.ExecuteYunshuWallet("reserve", retailReserve("tampered-quote", "tampered-reservation", tampered))
	assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput, "a modified amount must not produce a funding hold")
	quote.ExpiresAt = time.Now().Add(-time.Minute).UnixMilli()
	quote.Signature = ""
	encoded, err := common.Marshal(quote)
	require.NoError(t, err)
	mac := hmac.New(sha256.New, []byte(workbenchRetailTestKey))
	mac.Write([]byte("workbench-sale-quote:v1\x00retail-fixture-owner\x00"))
	mac.Write(encoded)
	quote.Signature = base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	_, err = model.ExecuteYunshuWallet("reserve", retailReserve("expired-quote", "expired-reservation", quote))
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleQuoteExpired)
	admin := model.User{Username: "synthetic-price-admin", Password: "synthetic-unusable-hash", Role: common.RoleRootUser, Status: common.UserStatusEnabled, AffCode: "synthetic-admin"}
	require.NoError(t, db.Create(&admin).Error)
	book, err := model.GetWorkbenchRetailPrices(context.Background())
	require.NoError(t, err)
	availability, err := fetchWorkbenchMediaAvailability(context.Background())
	require.NoError(t, err)
	visible := availableWorkbenchRetailBook(book, availability)
	body, err := common.Marshal(map[string]any{"expectedRevision": book.Revision, "entries": []model.WorkbenchRetailChange{{ID: visible.Entries[0].ID, PriceCNY: "0.45"}}})
	require.NoError(t, err)
	response := httptest.NewRecorder()
	controller, _ := gin.CreateTestContext(response)
	controller.Request = httptest.NewRequest(http.MethodPut, "/api/yunshu-video/retail-prices", strings.NewReader(string(body)))
	controller.Request.Header.Set("Content-Type", "application/json")
	controller.Set("id", admin.Id)
	controller.Set("role", common.RoleRootUser)
	SaveWorkbenchRetailPrices(controller)
	assert.Equal(t, http.StatusOK, response.Code)
	assert.Equal(t, "no-store", response.Header().Get("Cache-Control"))
	var auditCount int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ? AND user_id = ?", "workbench.retail_pricing.update", admin.Id).Count(&auditCount).Error)
	assert.Equal(t, int64(1), auditCount)
}
