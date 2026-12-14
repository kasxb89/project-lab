package controller

import (
	"net/url"
	"os"
	"strings"
)

// workbenchWalletPresentation follows the same composition flag that disables
// native purchases. A missing target must never fall back to another wallet.
func workbenchWalletPresentation() (mode, accountURL string) {
	if os.Getenv("YUNSHU_VIDEO_MODE") != "1" {
		return "native", ""
	}
	raw := strings.TrimSpace(os.Getenv("ECOMMERCE_WORKBENCH_ACCOUNT_URL"))
	target, err := url.Parse(raw)
	if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil || target.RawQuery != "" || target.ForceQuery || target.Fragment != "" {
		return "workbench", ""
	}
	return "workbench", target.String()
}
