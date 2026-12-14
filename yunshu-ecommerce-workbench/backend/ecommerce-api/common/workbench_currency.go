package common

import "os"

// WorkbenchQuotaUnitsPerCNY follows 1000 product credits per yuan, with 100
// native quota units per credit. It is a presentation scale, not supplier FX.
const WorkbenchQuotaUnitsPerCNY = 100000

func IsWorkbenchQuotaCNY() bool {
	return os.Getenv("YUNSHU_VIDEO_MODE") == "1"
}

// QuotaCNYDisplayRate converts a normalized quota amount to its CNY value.
// The real supplier exchange rate and all stored quota remain unchanged.
func QuotaCNYDisplayRate(realUSDtoCNY float64) float64 {
	if IsWorkbenchQuotaCNY() {
		return QuotaPerUnit / WorkbenchQuotaUnitsPerCNY
	}
	return realUSDtoCNY
}
