package controller

import (
	"errors"
	"net/http"
	"os"
	"regexp"
	"strings"
	"unicode"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

var workbenchNationalPhone = regexp.MustCompile(`^1[3-9][0-9]{9}$`)
var workbenchE164Phone = regexp.MustCompile(`^\+[1-9][0-9]{7,14}$`)
var workbenchPhoneOwner = regexp.MustCompile(`^user_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)

// Only an authenticated administrator calls this resolver. The workspace owns
// phone verification and its private HMAC key; native PhoneE164 stays separate.
func workbenchPhoneSearchOwner(c *gin.Context, keyword string) (string, error) {
	if os.Getenv("ECOMMERCE_WALLET_KEY") == "" || len(keyword) > 64 {
		return "", nil
	}
	phone := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || r == '(' || r == ')' || r == '-' {
			return -1
		}
		return r
	}, keyword)
	if workbenchNationalPhone.MatchString(phone) {
		phone = "+86" + phone
	}
	if !workbenchE164Phone.MatchString(phone) {
		return "", nil
	}
	body, err := common.Marshal(map[string]string{"channel": "phone", "destination": phone})
	if err != nil {
		return "", errors.New("workbench identity lookup unavailable")
	}
	raw, err := callWorkbenchControl(c, http.MethodPost, "/identity-lookup", body)
	var result struct {
		Schema  int    `json:"schema"`
		Source  string `json:"source"`
		Found   *bool  `json:"found"`
		OwnerID string `json:"ownerId"`
		Channel string `json:"channel"`
		Masked  string `json:"masked"`
	}
	if err != nil || common.Unmarshal(raw, &result) != nil || result.Schema != 1 || result.Source != "yunshu-workbench" || result.Found == nil {
		return "", errors.New("workbench identity lookup unavailable")
	}
	if !*result.Found {
		if result.OwnerID != "" || result.Masked != "" || result.Channel != "" && result.Channel != "phone" {
			return "", errors.New("workbench identity lookup unavailable")
		}
		return "", nil
	}
	expectedMask := phone[:len(phone)-8] + "****" + phone[len(phone)-4:]
	if !workbenchPhoneOwner.MatchString(result.OwnerID) || result.Channel != "phone" || !model.ValidWorkbenchPhoneMask(result.Masked) || result.Masked != expectedMask {
		return "", errors.New("workbench identity lookup unavailable")
	}
	return result.OwnerID, nil
}
