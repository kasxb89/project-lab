package controller

import "testing"

func TestWorkbenchWalletPresentation(t *testing.T) {
	for _, test := range []struct {
		name, composition, target, mode, accountURL string
	}{
		{"native retains native wallet", "", "https://studio.example/account", "native", ""},
		{"configured workbench", "1", "https://studio.example/account", "workbench", "https://studio.example/account"},
		{"missing target never opens native wallet", "1", "", "workbench", ""},
		{"reject plaintext target", "1", "http://studio.example/account", "workbench", ""},
		{"reject embedded credentials", "1", "https://user:secret@studio.example/account", "workbench", ""},
		{"reject query credentials", "1", "https://studio.example/account?token=secret", "workbench", ""},
		{"reject empty query", "1", "https://studio.example/account?", "workbench", ""},
		{"reject non-web target", "1", "javascript:alert(1)", "workbench", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("YUNSHU_VIDEO_MODE", test.composition)
			t.Setenv("ECOMMERCE_WORKBENCH_ACCOUNT_URL", test.target)
			mode, accountURL := workbenchWalletPresentation()
			if mode != test.mode || accountURL != test.accountURL {
				t.Fatalf("got (%q, %q), want (%q, %q)", mode, accountURL, test.mode, test.accountURL)
			}
		})
	}
}
