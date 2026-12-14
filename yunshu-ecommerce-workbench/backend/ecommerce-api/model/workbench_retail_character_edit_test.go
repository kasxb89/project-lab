package model

import (
	"math"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestWorkbenchCharacterEditQuantityAndFrozenSettlement(t *testing.T) {
	for _, tc := range []struct {
		model    string
		factor   float64
		reserved int64
		actual   int64
	}{{"happywan", 1, 165000, 162000}, {"happywan-prime", 0.6, 132000, 129200}} {
		t.Run(tc.model, func(t *testing.T) {
			input := WorkbenchSaleLineInput{ID: "0", Kind: "video", ModelID: tc.model, Resolution: "480p", Count: 1, Seconds: 4.125, VideoMode: "character-replacement", InputSeconds: 4.125}
			factor, err := workbenchInputVideoFactor(input)
			require.NoError(t, err)
			assert.Equal(t, tc.factor, factor)
			quantity := workbenchVideoQuantity(input.Seconds, input.InputSeconds, factor)
			units, err := workbenchLineUnits(20000, quantity)
			require.NoError(t, err)
			assert.Equal(t, tc.reserved, units)
			quote := WorkbenchSaleQuote{Schema: 1, Source: "ecommerce-api", Units: units, Lines: []WorkbenchSaleLine{{WorkbenchSaleLineInput: input, Unit: "second", UnitQuota: 20000, Quantity: quantity, Units: units, InputFactor: factor}}}
			actual := []WorkbenchSaleActualLine{{ID: "0", Count: 1, Seconds: 4, InputSeconds: 4.1}}
			settled, err := frozenWorkbenchActualUnits(quote, actual)
			require.NoError(t, err)
			assert.Equal(t, tc.actual, settled)
			for _, bad := range []WorkbenchSaleActualLine{{ID: "0", Count: 1, Seconds: 4}, {ID: "0", Count: 1, Seconds: 4, InputSeconds: 4.2}, {ID: "0", Count: 0, Seconds: 0, InputSeconds: 4.1}, {ID: "0", Count: 1, Seconds: 4, InputSeconds: math.NaN()}} {
				_, err := frozenWorkbenchActualUnits(quote, []WorkbenchSaleActualLine{bad})
				assert.ErrorIs(t, err, ErrYunshuWalletConflict)
			}
			quote.Lines[0].InputFactor = 0
			_, err = frozenWorkbenchActualUnits(quote, actual)
			assert.ErrorIs(t, err, ErrYunshuWalletConflict)
		})
	}
}

func TestWorkbenchCharacterEditInputValidation(t *testing.T) {
	valid := WorkbenchSaleLineInput{Kind: "video", ModelID: "happywan-prime", Count: 1, Seconds: 4.125, InputSeconds: 4.125, VideoMode: "character-replacement"}
	for _, change := range []func(*WorkbenchSaleLineInput){
		func(v *WorkbenchSaleLineInput) { v.ModelID = "other" },
		func(v *WorkbenchSaleLineInput) { v.Kind = "image" },
		func(v *WorkbenchSaleLineInput) { v.Count = 2 },
		func(v *WorkbenchSaleLineInput) { v.InputSeconds = 0 },
		func(v *WorkbenchSaleLineInput) { v.InputSeconds = 46; v.Seconds = 46 },
		func(v *WorkbenchSaleLineInput) { v.InputSeconds = 4 },
		func(v *WorkbenchSaleLineInput) { v.VideoMode = "reference" },
		func(v *WorkbenchSaleLineInput) { v.VideoMode = "" },
	} {
		input := valid
		change(&input)
		_, err := workbenchInputVideoFactor(input)
		assert.ErrorIs(t, err, ErrWorkbenchRetailInput)
	}
	ordinary := WorkbenchSaleLineInput{Kind: "video", ModelID: "happywan", Count: 1, Seconds: 4.125}
	factor, err := workbenchInputVideoFactor(ordinary)
	require.NoError(t, err)
	assert.Zero(t, factor)
	assert.Equal(t, 4.125, workbenchVideoQuantity(4.125, 0, factor))
	assert.Equal(t, 6.72, workbenchVideoQuantity(4.2, 4.2, 0.6))
}

func TestWorkbenchCharacterEditSignatureBindsInputFacts(t *testing.T) {
	key := "synthetic-character-edit-quote-test-key"
	quote := WorkbenchSaleQuote{Schema: 1, Source: "ecommerce-api", Units: 132000, Lines: []WorkbenchSaleLine{{WorkbenchSaleLineInput: WorkbenchSaleLineInput{ID: "0", Kind: "video", ModelID: "happywan-prime", Count: 1, Seconds: 4.125, InputSeconds: 4.125, VideoMode: "character-replacement"}, Unit: "second", UnitQuota: 20000, InputFactor: 0.6}}}
	signature, err := workbenchSaleSignature("synthetic-owner", key, quote)
	require.NoError(t, err)
	for _, change := range []func(*WorkbenchSaleLine){
		func(v *WorkbenchSaleLine) { v.InputFactor = 1 },
		func(v *WorkbenchSaleLine) { v.InputSeconds = 4 },
		func(v *WorkbenchSaleLine) { v.VideoMode = "" },
	} {
		mutated := quote
		mutated.Lines = append([]WorkbenchSaleLine(nil), quote.Lines...)
		change(&mutated.Lines[0])
		other, err := workbenchSaleSignature("synthetic-owner", key, mutated)
		require.NoError(t, err)
		assert.NotEqual(t, signature, other)
	}
}
