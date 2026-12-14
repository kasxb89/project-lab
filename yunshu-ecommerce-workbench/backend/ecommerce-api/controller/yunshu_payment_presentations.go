package controller

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

// These files preserve only an original checkout presentation. They are not a
// payment database, provider receipt or second quota/credit authority.
const yunshuPresentationMaxBytes = 32 * 1024
const yunshuPresentationMaxRecords = 1024
const yunshuPresentationOwnerBytes = 16 * 1024 * 1024
const yunshuPresentationTTL = 24 * time.Hour
const yunshuPresentationLockName = ".quota.lock"

var yunshuPresentationMu sync.Mutex
var errYunshuPresentationConflict = errors.New("payment presentation intent conflict")
var errYunshuPresentationUnknown = errors.New("payment creation outcome unknown; query original order only")

type yunshuPresentationRecord struct {
	Version      int                `json:"version"`
	ClientID     string             `json:"clientId"`
	Order        yunshuPaymentOrder `json:"order"`
	Route        string             `json:"route"`
	State        string             `json:"state"`
	CreatedAt    int64              `json:"createdAt"`
	RetainUntil  int64              `json:"retainUntil"`
	Presentation common.RawMessage  `json:"presentation,omitempty"`
}

type yunshuPresentationEnvelope struct {
	Record yunshuPresentationRecord `json:"record"`
	MAC    string                   `json:"mac"`
}

func (a *yunshuPaymentAdapter) presentationRoute(client *yunshuPaymentClient, method string) string {
	values := []string{yunshuPaymentProvider(method), method, a.config.PublicBaseURL, client.ReturnURL}
	if yunshuPaymentProvider(method) == "native" {
		values = append(values, common.WechatApiBase, common.WechatAppId, common.WechatMchId, common.WechatMerchantSerial, common.WechatMerchantKeyPath, common.WechatPlatformKeyId)
	} else {
		values = append(values, operation_setting.PayAddress, operation_setting.EpayId, operation_setting.EpayKey)
	}
	raw, _ := common.Marshal(values)
	mac := hmac.New(sha256.New, []byte(client.WebhookSecret))
	mac.Write([]byte("yunshu-payment-presentation-route\n"))
	mac.Write(raw)
	return hex.EncodeToString(mac.Sum(nil))
}

func yunshuPresentationMAC(client *yunshuPaymentClient, record yunshuPresentationRecord) (string, error) {
	raw, err := common.Marshal(record)
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, []byte(client.WebhookSecret))
	mac.Write([]byte("yunshu-payment-presentation-v1\n"))
	mac.Write(raw)
	return hex.EncodeToString(mac.Sum(nil)), nil
}

func (a *yunshuPaymentAdapter) presentationRoot(client *yunshuPaymentClient) (*os.Root, error) {
	if a.config.presentationDir == "" || !filepath.IsAbs(a.config.presentationDir) || !yunshuPaymentClientID.MatchString(client.ID) {
		return nil, errors.New("payment journal is not configured")
	}
	if err := os.MkdirAll(a.config.presentationDir, 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(a.config.presentationDir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm() != 0700 {
		return nil, errors.New("payment journal directory is not private")
	}
	root, err := os.OpenRoot(a.config.presentationDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if err = root.Mkdir(client.ID, 0700); err != nil && !os.IsExist(err) {
		return nil, err
	}
	info, err = root.Lstat(client.ID)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm() != 0700 {
		return nil, errors.New("payment client journal directory is not private")
	}
	return root.OpenRoot(client.ID)
}

func (a *yunshuPaymentAdapter) readPresentation(root *os.Root, client *yunshuPaymentClient, id string) (*yunshuPresentationRecord, error) {
	if !yunshuPaymentUUID.MatchString(id) {
		return nil, errors.New("invalid journal order identity")
	}
	name := id + ".json"
	info, err := root.Lstat(name)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() < 1 || info.Size() > yunshuPresentationMaxBytes {
		return nil, errors.New("invalid private payment journal file")
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, errors.New("payment journal changed while opening")
	}
	raw, err := io.ReadAll(io.LimitReader(file, yunshuPresentationMaxBytes+1))
	after, statErr := file.Stat()
	if err != nil || statErr != nil || len(raw) != int(info.Size()) || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return nil, errors.New("payment journal changed while reading")
	}
	var envelope yunshuPresentationEnvelope
	if common.Unmarshal(raw, &envelope) != nil {
		return nil, errors.New("invalid payment journal JSON")
	}
	record := &envelope.Record
	mac, err := yunshuPresentationMAC(client, *record)
	if err != nil || !hmac.Equal([]byte(mac), []byte(envelope.MAC)) || record.Version != 1 || record.ClientID != client.ID || record.Order.OrderID != id || !yunshuPaymentUUID.MatchString(record.Order.RequestID) || record.Order.Amount < 1 || record.Order.Amount > 10_000_000 || record.Order.Currency != "CNY" || yunshuPaymentProvider(record.Order.PaymentMethod) == "" || record.CreatedAt < 1 || record.CreatedAt > a.now().Unix()+60 || record.RetainUntil != record.CreatedAt+int64(yunshuPresentationTTL/time.Second) || record.State != "creating" && record.State != "prepared" || record.State == "creating" && len(record.Presentation) != 0 || record.State == "prepared" && len(record.Presentation) == 0 {
		return nil, errors.New("payment journal integrity or binding failed")
	}
	return record, nil
}

func yunshuPresentationSync(root *os.Root) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

// Open through the already anchored directory; never follow an absolute path
// which could create a file outside the journal after a directory replacement.
func lockYunshuPresentationRoot(root *os.Root) (func(), error) {
	before, err := root.Lstat(yunshuPresentationLockName)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	if before != nil && (!before.Mode().IsRegular() || before.Mode().Perm() != 0600) {
		return nil, errors.New("invalid private journal lock")
	}
	file, err := root.OpenFile(yunshuPresentationLockName, os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		return nil, err
	}
	validate := func() error {
		opened, err := file.Stat()
		if err != nil {
			return err
		}
		current, err := root.Lstat(yunshuPresentationLockName)
		if err != nil || !current.Mode().IsRegular() || current.Mode().Perm() != 0600 || !os.SameFile(current, opened) || (before != nil && !os.SameFile(before, opened)) {
			return errors.New("journal lock identity changed")
		}
		links, err := yunshuPresentationFileLinks(file)
		if err != nil || links != 1 {
			return errors.New("journal lock has unexpected hard links")
		}
		return nil
	}
	if err = validate(); err != nil {
		file.Close()
		return nil, err
	}
	unlock, err := lockYunshuPresentationFile(file, false)
	if err != nil {
		file.Close()
		return nil, err
	}
	if err = validate(); err != nil {
		unlock()
		file.Close()
		return nil, err
	}
	return func() { unlock(); file.Close() }, nil
}

func writeYunshuPresentation(root *os.Root, client *yunshuPaymentClient, record yunshuPresentationRecord, exclusive bool) error {
	mac, err := yunshuPresentationMAC(client, record)
	if err != nil {
		return err
	}
	raw, err := common.Marshal(yunshuPresentationEnvelope{Record: record, MAC: mac})
	if err != nil || len(raw) > yunshuPresentationMaxBytes {
		return errors.New("payment journal record exceeds its reserved limit")
	}
	random := make([]byte, 16)
	if _, err = rand.Read(random); err != nil {
		return err
	}
	temporary := ".payment-" + hex.EncodeToString(random) + ".tmp"
	file, err := root.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(temporary)
	written, writeErr := file.Write(raw)
	if writeErr == nil && written != len(raw) {
		writeErr = io.ErrShortWrite
	}
	if writeErr == nil {
		writeErr = file.Sync()
	}
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	if exclusive {
		err = root.Link(temporary, record.Order.OrderID+".json")
	} else {
		err = root.Rename(temporary, record.Order.OrderID+".json")
	}
	if err != nil {
		return err
	}
	return yunshuPresentationSync(root)
}

func (a *yunshuPaymentAdapter) presentationCapacity(root *os.Root, client *yunshuPaymentClient) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	// Include bounded scratch headroom, then prove that this is the complete
	// directory before deleting expired entries or computing live capacity.
	scanLimit := 2*yunshuPresentationMaxRecords + 64
	entries, err := dir.ReadDir(scanLimit + 1)
	if err != nil && err != io.EOF || len(entries) > scanLimit {
		dir.Close()
		return errors.New("payment presentation journal is full")
	}
	extra, endErr := dir.ReadDir(1)
	dir.Close()
	if len(extra) != 0 || endErr != io.EOF {
		return errors.New("payment journal scan was incomplete")
	}
	count, bytes := 0, int64(0)
	for _, entry := range entries {
		name := entry.Name()
		if name == yunshuPresentationLockName {
			info, err := root.Lstat(name)
			if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
				return errors.New("invalid private journal lock file")
			}
			continue
		}
		if strings.HasPrefix(name, ".payment-") && strings.HasSuffix(name, ".tmp") && yunshuPaymentHexID.MatchString(strings.TrimSuffix(strings.TrimPrefix(name, ".payment-"), ".tmp")) {
			info, err := root.Lstat(name)
			if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > yunshuPresentationMaxBytes {
				return errors.New("invalid temporary payment journal file")
			}
			if info.ModTime().Unix() <= a.now().Unix()-60 {
				if err = root.Remove(name); err != nil {
					return err
				}
			} else {
				count++
				bytes += yunshuPresentationMaxBytes
			}
			continue
		}
		if !strings.HasSuffix(name, ".json") || !yunshuPaymentUUID.MatchString(strings.TrimSuffix(name, ".json")) {
			return errors.New("unexpected private journal file")
		}
		record, err := a.readPresentation(root, client, strings.TrimSuffix(name, ".json"))
		if err != nil || record == nil {
			return errors.New("cannot verify payment journal capacity")
		}
		if record.RetainUntil <= a.now().Unix() {
			if err = root.Remove(name); err != nil {
				return err
			}
			continue
		}
		info, err := root.Lstat(name)
		if err != nil {
			return err
		}
		count++
		if record.State == "creating" {
			bytes += yunshuPresentationMaxBytes
		} else {
			bytes += info.Size()
		}
	}
	if count >= yunshuPresentationMaxRecords || bytes+yunshuPresentationMaxBytes > yunshuPresentationOwnerBytes {
		return errors.New("payment presentation journal quota exhausted")
	}
	return nil
}

func (a *yunshuPaymentAdapter) cachedPresentation(client *yunshuPaymentClient, record *yunshuPresentationRecord) (gin.H, error) {
	if record == nil {
		return nil, nil
	}
	if record.Route != a.presentationRoute(client, record.Order.PaymentMethod) {
		return nil, errYunshuPresentationConflict
	}
	if record.State != "prepared" {
		return nil, errYunshuPresentationUnknown
	}
	var result gin.H
	if common.Unmarshal(record.Presentation, &result) != nil || result["orderId"] != record.Order.OrderID || result["providerOrderId"] != strings.ReplaceAll(record.Order.OrderID, "-", "") || result["status"] != "pending" || result["currency"] != "CNY" || result["amount"] != float64(record.Order.Amount) || result["paymentMethod"] != record.Order.PaymentMethod {
		return nil, errors.New("payment journal presentation identity changed")
	}
	result["presentationVerified"], result["verified"] = true, false
	return result, nil
}

// An exclusive durable marker is published before any merchant POST. A crash or
// ambiguous merchant response leaves it query-only, even after a Go restart.
func (a *yunshuPaymentAdapter) beginPresentation(client *yunshuPaymentClient, order yunshuPaymentOrder) (gin.H, error) {
	yunshuPresentationMu.Lock()
	defer yunshuPresentationMu.Unlock()
	root, err := a.presentationRoot(client)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	unlock, err := lockYunshuPresentationRoot(root)
	if err != nil {
		return nil, err
	}
	defer unlock()
	record, err := a.readPresentation(root, client, order.OrderID)
	if err != nil {
		return nil, err
	}
	if record != nil {
		if record.Order != order {
			return nil, errYunshuPresentationConflict
		}
		if record.RetainUntil <= a.now().Unix() {
			return nil, errYunshuPresentationUnknown
		}
		return a.cachedPresentation(client, record)
	}
	if err = a.presentationCapacity(root, client); err != nil {
		return nil, err
	}
	created := a.now().Unix()
	record = &yunshuPresentationRecord{Version: 1, ClientID: client.ID, Order: order, Route: a.presentationRoute(client, order.PaymentMethod), State: "creating", CreatedAt: created, RetainUntil: created + int64(yunshuPresentationTTL/time.Second)}
	if err = writeYunshuPresentation(root, client, *record, true); err != nil {
		return nil, err
	}
	return nil, nil
}

func (a *yunshuPaymentAdapter) finishPresentation(client *yunshuPaymentClient, order yunshuPaymentOrder, result gin.H) error {
	yunshuPresentationMu.Lock()
	defer yunshuPresentationMu.Unlock()
	root, err := a.presentationRoot(client)
	if err != nil {
		return err
	}
	defer root.Close()
	unlock, err := lockYunshuPresentationRoot(root)
	if err != nil {
		return err
	}
	defer unlock()
	record, err := a.readPresentation(root, client, order.OrderID)
	if err != nil || record == nil || record.Order != order || record.Route != a.presentationRoute(client, order.PaymentMethod) || record.State != "creating" {
		return errors.New("original payment journal marker is unavailable")
	}
	raw, err := common.Marshal(result)
	if err != nil {
		return err
	}
	secrets := []string{client.Token, client.WebhookSecret}
	if yunshuPaymentProvider(order.PaymentMethod) == "epay" {
		secrets = append(secrets, operation_setting.EpayKey)
	} else {
		secrets = append(secrets, common.WechatApiV3Key)
	}
	for _, secret := range secrets {
		if secret != "" && strings.Contains(string(raw), secret) {
			return errors.New("payment presentation contains private merchant data")
		}
	}
	record.State, record.Presentation = "prepared", raw
	return writeYunshuPresentation(root, client, *record, false)
}

func (a *yunshuPaymentAdapter) getPresentation(client *yunshuPaymentClient, id, method string) (gin.H, error) {
	yunshuPresentationMu.Lock()
	defer yunshuPresentationMu.Unlock()
	root, err := a.presentationRoot(client)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	unlock, err := lockYunshuPresentationRoot(root)
	if err != nil {
		return nil, err
	}
	defer unlock()
	record, err := a.readPresentation(root, client, id)
	if err != nil || record == nil {
		return nil, err
	}
	if record.Order.PaymentMethod != method {
		return nil, errYunshuPresentationConflict
	}
	if record.RetainUntil <= a.now().Unix() {
		if err = root.Remove(id + ".json"); err != nil {
			return nil, err
		}
		return nil, nil
	}
	return a.cachedPresentation(client, record)
}
