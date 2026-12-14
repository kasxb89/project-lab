package logger

import (
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/stretchr/testify/assert"
)

// FormatQuota 是日志与提示里唯一把配额转成货币的地方，两位小数是它对用户的承诺。
func TestFormatQuotaMoneyDisplay(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "")
	originalType := operation_setting.GetGeneralSetting().QuotaDisplayType
	originalRate := operation_setting.USDExchangeRate
	originalUnit := common.QuotaPerUnit
	t.Cleanup(func() {
		operation_setting.GetGeneralSetting().QuotaDisplayType = originalType
		operation_setting.USDExchangeRate = originalRate
		common.QuotaPerUnit = originalUnit
	})
	operation_setting.USDExchangeRate = 7.3
	common.QuotaPerUnit = 500000

	cases := []struct {
		name    string
		display string
		quota   int
		want    string
	}{
		// 1 元按 500000/7.3 入账取整成 68493，换算回来是 0.99999778：
		// 六位小数会显示成 ¥0.999998，两位小数才是用户付的那个 ¥1.00。
		{"整元入账不露出小数尾巴", operation_setting.QuotaDisplayTypeCNY, 68493, "¥1.00"},
		{"普通金额两位小数", operation_setting.QuotaDisplayTypeCNY, 500000, "¥7.30"},
		{"非零小额不被舍成 0.00", operation_setting.QuotaDisplayTypeCNY, 1, "¥0.000015"},
		{"零", operation_setting.QuotaDisplayTypeCNY, 0, "¥0.00"},
		{"代币口径仍然是整数", operation_setting.QuotaDisplayTypeTokens, 68493, "68493"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			operation_setting.GetGeneralSetting().QuotaDisplayType = tc.display
			assert.Equal(t, tc.want, FormatQuota(tc.quota))
		})
	}
}

func TestWorkbenchQuotaCurrencyPresentation(t *testing.T) {
	t.Setenv("YUNSHU_VIDEO_MODE", "1")
	previous := *operation_setting.GetGeneralSetting()
	previousRate, previousUnit := operation_setting.USDExchangeRate, common.QuotaPerUnit
	t.Cleanup(func() {
		*operation_setting.GetGeneralSetting() = previous
		operation_setting.USDExchangeRate, common.QuotaPerUnit = previousRate, previousUnit
	})
	operation_setting.USDExchangeRate, common.QuotaPerUnit = 7.3, 500000
	for _, test := range []struct {
		name, display, formatted, logged string
		quota                            int
	}{
		{"image credit value", operation_setting.QuotaDisplayTypeUSD, "¥0.20", "¥0.200000", 20000},
		{"video value despite old token setting", operation_setting.QuotaDisplayTypeTokens, "¥1.75", "¥1.752000", 175200},
		{"nonzero sub-cent value", operation_setting.QuotaDisplayTypeUSD, "¥0.000010", "¥0.000010", 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			operation_setting.GetGeneralSetting().QuotaDisplayType = test.display
			assert.Equal(t, test.formatted, FormatQuota(test.quota))
			assert.Contains(t, LogQuota(test.quota), test.logged)
			assert.Equal(t, 7.3, operation_setting.USDExchangeRate)
		})
	}
}
