package controller

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func workbenchSpeechQuote(t *testing.T, task string, characters int64) model.WorkbenchSaleQuote {
	t.Helper()
	quote, err := model.CreateWorkbenchSaleQuote(context.Background(), model.WorkbenchSaleQuoteRequest{
		OwnerID: "retail-fixture-owner", RequestHash: fmt.Sprintf("%x", sha256.Sum256([]byte(task))),
		Lines: []model.WorkbenchSaleLineInput{{ID: "speech", Kind: "audio", ModelID: "qwen3-tts-flash", Count: 1, Characters: characters}},
	}, workbenchRetailTestKey)
	require.NoError(t, err)
	return quote
}

func workbenchSpeechReserve(task, id string, quote model.WorkbenchSaleQuote) model.YunshuWalletInput {
	input := retailReserve(task, id, quote)
	input.ModelName, input.Quote = "qwen3-tts-flash", `{"tool":"speech"}`
	return input
}

func TestWorkbenchSpeechPGCharacterAuthorityAndFrozenRates(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	ctx := context.Background()
	_, err := model.ExecuteYunshuWallet("summary", model.YunshuWalletInput{OwnerID: "retail-fixture-owner"})
	require.NoError(t, err)
	var account model.YunshuWalletAccount
	require.NoError(t, db.Where("owner_id = ?", "retail-fixture-owner").First(&account).Error)
	require.NoError(t, model.CreditUserGiftQuota(*account.UserID, 100000, "synthetic-character-opening"))
	book, err := model.GetWorkbenchRetailPrices(ctx)
	require.NoError(t, err)
	videoBefore := retailQuote(t, "video-before-audio-reprice", 1)
	quote, stale := workbenchSpeechQuote(t, "frozen-speech", 14), workbenchSpeechQuote(t, "unreserved-speech", 14)
	require.Len(t, quote.Lines, 1)
	assert.Equal(t, "character", quote.Lines[0].Unit)
	assert.Equal(t, int64(8), quote.Lines[0].UnitQuota)
	assert.Equal(t, float64(14), quote.Lines[0].Quantity)
	assert.Equal(t, int64(112), quote.Units, "14 characters reserve 14×8 raw quota, not 14 seconds or 14 whole CNY")
	input := workbenchSpeechReserve("frozen-speech", "speech-hold", quote)
	_, err = model.ExecuteYunshuWallet("reserve", input)
	require.NoError(t, err)
	_, err = model.ExecuteYunshuWallet("reserve", input)
	require.NoError(t, err, "duplicate reserve must not create a second hold")
	pending := input
	pending.Status, pending.ActualUnits = "review", 0
	_, err = model.ExecuteYunshuWallet("finish", pending)
	require.NoError(t, err, "missing provider usage stays held for review")
	var user model.User
	require.NoError(t, db.First(&user, *account.UserID).Error)
	assert.Equal(t, 100000-112, user.Quota)
	assert.Zero(t, user.UsedQuota)
	var row model.YunshuWalletReservation
	require.NoError(t, db.Where("external_id = ?", input.ReservationID).First(&row).Error)
	assert.Equal(t, "review", row.Status)
	assert.NotEmpty(t, row.SaleSnapshot)
	for _, scenario := range []struct {
		name   string
		facts  []model.WorkbenchSaleActualLine
		actual int64
	}{
		{"missing receipt", nil, 104},
		{"above reserved characters", []model.WorkbenchSaleActualLine{{ID: "speech", Count: 1, Characters: 15}}, 104},
		{"negative characters", []model.WorkbenchSaleActualLine{{ID: "speech", Count: 1, Characters: -1}}, 0},
		{"zero billable character count", []model.WorkbenchSaleActualLine{{ID: "speech", Count: 1}}, 0},
		{"zero output with positive characters", []model.WorkbenchSaleActualLine{{ID: "speech", Count: 0, Characters: 13}}, 104},
		{"extra output count", []model.WorkbenchSaleActualLine{{ID: "speech", Count: 2, Characters: 13}}, 104},
		{"seconds cannot stand in for characters", []model.WorkbenchSaleActualLine{{ID: "speech", Count: 1, Characters: 13, Seconds: 1}}, 104},
		{"unknown line", []model.WorkbenchSaleActualLine{{ID: "other", Count: 1, Characters: 13}}, 104},
		{"amount differs from signed rate", []model.WorkbenchSaleActualLine{{ID: "speech", Count: 1, Characters: 13}}, 105},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			finish := input
			finish.Status, finish.ActualUnits, finish.ActualLines = "settled", scenario.actual, scenario.facts
			_, err := model.ExecuteYunshuWallet("finish", finish)
			assert.ErrorIs(t, err, model.ErrYunshuWalletConflict)
		})
	}
	updated, err := model.SaveWorkbenchRetailPrices(ctx, book.Revision, []model.WorkbenchRetailChange{{ID: quote.Lines[0].EntryID, PriceCNY: "0.00016"}})
	require.NoError(t, err)
	assert.NotEqual(t, book.Revision, updated.Revision)
	for _, old := range book.Entries {
		if old.Kind == "audio" {
			continue
		}
		for _, after := range updated.Entries {
			if after.ID == old.ID {
				assert.Equal(t, old, after, "audio repricing must preserve image/video price metadata")
			}
		}
	}
	_, err = model.ExecuteYunshuWallet("reserve", workbenchSpeechReserve("unreserved-speech", "stale-speech-hold", stale))
	assert.ErrorIs(t, err, model.ErrWorkbenchSaleQuoteStale)
	_, err = model.ExecuteYunshuWallet("reserve", input)
	require.NoError(t, err, "already reserved work retains its original signed tariff")
	finish := input
	finish.Status, finish.ActualUnits = "settled", 104
	finish.ActualLines = []model.WorkbenchSaleActualLine{{ID: "speech", Count: 1, Characters: 13}}
	_, err = model.ExecuteYunshuWallet("finish", finish)
	require.NoError(t, err)
	_, err = model.ExecuteYunshuWallet("finish", finish)
	require.NoError(t, err, "duplicate callback does not charge twice")
	require.NoError(t, db.First(&user, *account.UserID).Error)
	assert.Equal(t, 100000-104, user.Quota)
	assert.Equal(t, 104, user.UsedQuota)
	fresh := workbenchSpeechQuote(t, "new-character-tariff", 14)
	assert.Equal(t, int64(224), fresh.Units)
	assert.Equal(t, int64(16), fresh.Lines[0].UnitQuota)
	assert.Equal(t, updated.Revision, fresh.Revision)
	zero := workbenchSpeechReserve("new-character-tariff", "zero-output-hold", fresh)
	_, err = model.ExecuteYunshuWallet("reserve", zero)
	require.NoError(t, err)
	zero.Status, zero.ActualUnits = "settled", 0
	zero.ActualLines = []model.WorkbenchSaleActualLine{{ID: "speech", Count: 0, Characters: 0}}
	_, err = model.ExecuteYunshuWallet("finish", zero)
	require.NoError(t, err, "a verified zero-output fact returns the complete hold")
	require.NoError(t, db.First(&user, *account.UserID).Error)
	assert.Equal(t, 100000-104, user.Quota)
	assert.Equal(t, videoBefore.Units, retailQuote(t, "video-after-audio-reprice", 1).Units)
	var consumeLogs int64
	require.NoError(t, db.Model(&model.Log{}).Where("user_id = ? AND type = ? AND model_name = ? AND quota > 0", *account.UserID, model.LogTypeConsume, "qwen3-tts-flash").Count(&consumeLogs).Error)
	assert.Equal(t, int64(1), consumeLogs)
}

func TestWorkbenchSpeechPGRejectsUnsignedAndInvalidFacts(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	_, err := model.ExecuteYunshuWallet("summary", model.YunshuWalletInput{OwnerID: "retail-fixture-owner"})
	require.NoError(t, err)
	var account model.YunshuWalletAccount
	require.NoError(t, db.Where("owner_id = ?", "retail-fixture-owner").First(&account).Error)
	require.NoError(t, model.CreditUserGiftQuota(*account.UserID, 100000, "synthetic-no-unsigned-opening"))
	quote := workbenchSpeechQuote(t, "signed-only-speech", 14)
	for _, tool := range []string{"speech", "audio", "chat", "director", "quality", "role-registration"} {
		input := workbenchSpeechReserve("unsigned-"+tool, "unsigned-hold-"+tool, quote)
		input.SaleQuote, input.Quote = nil, `{"tool":"`+tool+`"}`
		_, err := model.ExecuteYunshuWallet("reserve", input)
		assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput, "a renamed tool cannot bypass Qwen character pricing")
	}
	for _, characters := range []int64{-1, 0, model.MaxWorkbenchSpeechCharacters + 1} {
		_, err := model.CreateWorkbenchSaleQuote(context.Background(), model.WorkbenchSaleQuoteRequest{OwnerID: "retail-fixture-owner", RequestHash: quote.RequestHash,
			Lines: []model.WorkbenchSaleLineInput{{ID: "speech", Kind: "audio", ModelID: "qwen3-tts-flash", Count: 1, Characters: characters}}}, workbenchRetailTestKey)
		assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput)
	}
	for _, line := range []model.WorkbenchSaleLineInput{
		{ID: "speech", Kind: "audio", ModelID: "qwen3-tts-flash", Count: 2, Characters: 14},
		{ID: "speech", Kind: "audio", ModelID: "qwen3-tts-flash", Count: 1, Characters: 14, Seconds: 1},
		{ID: "speech", Kind: "audio", ModelID: "not-enabled-tts", Count: 1, Characters: 14},
		{ID: "speech", Kind: "audio", ModelID: "qwen3-tts-flash", Count: 1, Characters: 14, Resolution: "480p"},
		{ID: "video", Kind: "video", ModelID: "happywan", Count: 1, Seconds: 4, Characters: 14},
		{ID: "image", Kind: "image", ModelID: "gpt-image-2", Count: 1, Characters: 14},
	} {
		_, err := model.CreateWorkbenchSaleQuote(context.Background(), model.WorkbenchSaleQuoteRequest{OwnerID: "retail-fixture-owner", RequestHash: quote.RequestHash, Lines: []model.WorkbenchSaleLineInput{line}}, workbenchRetailTestKey)
		assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput)
	}
	tampered := quote
	tampered.Lines = append([]model.WorkbenchSaleLine(nil), quote.Lines...)
	tampered.Lines[0].Characters = 13
	_, err = model.ExecuteYunshuWallet("reserve", workbenchSpeechReserve("signed-only-speech", "tampered-hold", tampered))
	assert.ErrorIs(t, err, model.ErrWorkbenchRetailInput, "character counts are inside the signed payload")
	var holds int64
	require.NoError(t, db.Model(&model.YunshuWalletReservation{}).Count(&holds).Error)
	assert.Zero(t, holds)
	var user model.User
	require.NoError(t, db.First(&user, *account.UserID).Error)
	assert.Equal(t, 100000, user.Quota)
}

func TestWorkbenchSpeechPGPreservesLegacyVideoSignature(t *testing.T) {
	db := setupWorkbenchRetailPG(t)
	quote := retailQuote(t, "legacy-video-encoding", 1)
	type oldLineInput struct {
		ID         string  `json:"id"`
		Kind       string  `json:"kind"`
		ModelID    string  `json:"modelId"`
		Resolution string  `json:"resolution,omitempty"`
		SpecID     string  `json:"specId,omitempty"`
		OfferID    string  `json:"offerId,omitempty"`
		Count      int64   `json:"count"`
		Seconds    float64 `json:"seconds"`
	}
	type oldLine struct {
		oldLineInput
		EntryID   string  `json:"entryId"`
		Unit      string  `json:"unit"`
		Quantity  float64 `json:"quantity"`
		UnitQuota int64   `json:"unitQuota"`
		Units     int64   `json:"units"`
	}
	legacy := struct {
		Schema           int       `json:"schema"`
		Source           string    `json:"source"`
		Revision         string    `json:"revision"`
		RequestHash      string    `json:"requestHash"`
		ExpiresAt        int64     `json:"expiresAt"`
		QuotaUnitsPerCNY int64     `json:"quotaUnitsPerCny"`
		Units            int64     `json:"units"`
		Lines            []oldLine `json:"lines"`
		Signature        string    `json:"signature,omitempty"`
	}{Schema: quote.Schema, Source: quote.Source, Revision: quote.Revision, RequestHash: quote.RequestHash, ExpiresAt: quote.ExpiresAt, QuotaUnitsPerCNY: quote.QuotaUnitsPerCNY, Units: quote.Units, Lines: []oldLine{}}
	for _, line := range quote.Lines {
		legacy.Lines = append(legacy.Lines, oldLine{oldLineInput: oldLineInput{ID: line.ID, Kind: line.Kind, ModelID: line.ModelID, Resolution: line.Resolution, SpecID: line.SpecID, OfferID: line.OfferID, Count: line.Count, Seconds: line.Seconds}, EntryID: line.EntryID, Unit: line.Unit, Quantity: line.Quantity, UnitQuota: line.UnitQuota, Units: line.Units})
	}
	oldBytes, err := common.Marshal(legacy)
	require.NoError(t, err)
	unsigned := quote
	unsigned.Signature = ""
	newBytes, err := common.Marshal(unsigned)
	require.NoError(t, err)
	assert.Equal(t, string(oldBytes), string(newBytes), "omitted zero character fields preserve the complete old canonical JSON")
	assert.NotContains(t, string(newBytes), "characters")
	mac := hmac.New(sha256.New, []byte(workbenchRetailTestKey))
	mac.Write([]byte("workbench-sale-quote:v1\x00retail-fixture-owner\x00"))
	mac.Write(oldBytes)
	assert.Equal(t, base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), quote.Signature)
	_, err = model.ExecuteYunshuWallet("summary", model.YunshuWalletInput{OwnerID: "retail-fixture-owner"})
	require.NoError(t, err)
	var account model.YunshuWalletAccount
	require.NoError(t, db.Where("owner_id = ?", "retail-fixture-owner").First(&account).Error)
	require.NoError(t, model.CreditUserGiftQuota(*account.UserID, 100000, "synthetic-old-signature-opening"))
	_, err = model.ExecuteYunshuWallet("reserve", retailReserve("legacy-video-encoding", "legacy-video-hold", quote))
	require.NoError(t, err, "the old-format signature remains accepted by the real PostgreSQL reservation transaction")
}
