package controller

import (
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/stretchr/testify/assert"
)

func TestBillingDisplayAmountRespectsWorkbenchCurrency(t *testing.T) {
	previous := *operation_setting.GetGeneralSetting()
	previousRate, previousUnit := operation_setting.USDExchangeRate, common.QuotaPerUnit
	t.Cleanup(func() {
		*operation_setting.GetGeneralSetting() = previous
		operation_setting.USDExchangeRate, common.QuotaPerUnit = previousRate, previousUnit
	})
	operation_setting.USDExchangeRate, common.QuotaPerUnit = 7.3, 500000
	for _, test := range []struct {
		name, mode, display string
		quota               int
		want                float64
	}{
		{"workbench image", "1", operation_setting.QuotaDisplayTypeUSD, 20000, .2},
		{"workbench video despite token preference", "1", operation_setting.QuotaDisplayTypeTokens, 175200, 1.752},
		{"native USD", "", operation_setting.QuotaDisplayTypeUSD, 20000, .04},
		{"native CNY", "", operation_setting.QuotaDisplayTypeCNY, 20000, .292},
		{"native tokens", "", operation_setting.QuotaDisplayTypeTokens, 20000, 20000},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("YUNSHU_VIDEO_MODE", test.mode)
			operation_setting.GetGeneralSetting().QuotaDisplayType = test.display
			assert.InDelta(t, test.want, billingDisplayAmount(test.quota), 1e-12)
			assert.Equal(t, 7.3, operation_setting.USDExchangeRate)
		})
	}
}
