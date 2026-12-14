package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestTargetValidation(t *testing.T) {
	skins := []string{"/dsh-skin-market/skin-media/"}
	allowed := []string{
		"https://github.com/owner/repo/releases/download/v1/file.tar.gz?signature=abc",
		"https://api.github.com/repos/owner/repo/releases/latest",
		"https://raw.githubusercontent.com/a/b/main/a%20b.json?q=%2Ffoo",
		"https://codeload.github.com:443/owner/repo/tar.gz/0123",
		"https://kingofsoysauce.github.io/dsh-skin-market/skin-media/v1/x.webp",
	}
	denied := []string{
		"http://github.com/x", "https://github.com:444/x", "https://github.com:0443/x",
		"https://github.com./x", "https://GITHUB.COM/x", "https://github.com.evil.test/x",
		"https://github.com@127.0.0.1/x", "https://user:pass@github.com/x", "https://127.0.0.1/x",
		"https://[::1]/x", "https://github.com/x#fragment", "https://api.github.com.evil.test/x",
		"https://sub.api.github.com/x", "https://api.github.com:8443/x", "http://api.github.com/x",
		"https://kingofsoysauce.github.io/other/x", "https://kingofsoysauce.github.io/dsh-skin-market/skin-media-evil/x",
		"https://kingofsoysauce.github.io/dsh-skin-market/skin-media/../secret",
		"https://kingofsoysauce.github.io/dsh-skin-market/skin-media/%2e%2e/secret",
		"https://kingofsoysauce.github.io/dsh-skin-market/skin-media/%252e%252e%252fsecret",
		"https://kingofsoysauce.github.io/dsh-skin-market/skin-media/%5c..%5csecret",
		"https://github.com/%00test", "https://github.com/%2525252525252e",
	}
	for _, s := range allowed {
		u, e := url.Parse(s)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = validateURL(u, skins); e != nil {
			t.Errorf("allowed %q: %v", s, e)
		}
	}
	for _, s := range denied {
		u, e := url.Parse(s)
		if e == nil {
			_, e = validateURL(u, skins)
		}
		if e == nil {
			t.Errorf("accepted %q", s)
		}
	}
	u, _ := url.Parse("https://kingofsoysauce.github.io/dsh-skin-market/skin-media/v1/x.webp")
	if _, e := validateURL(u, nil); e == nil {
		t.Fatal("unconfigured skin host accepted")
	}
	for _, s := range []string{"kingofsoysauce.github.io:443", "github.com:80", "github.com:0443", "github.com", "127.0.0.1:443", "github.com:443@evil.test:443", "api.github.com:80", "api.github.com:8443", "api.github.com.evil.test:443", "sub.api.github.com:443"} {
		if _, e := connectHost(s); e == nil {
			t.Errorf("CONNECT accepted %q", s)
		}
	}
	if h, e := connectHost("github.com:443"); e != nil || h != "github.com" {
		t.Fatal(h, e)
	}
}

func TestExactGitHubHostSet(t *testing.T) {
	want := []string{"github.com", "api.github.com", "raw.githubusercontent.com", "codeload.github.com", "avatars.githubusercontent.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "github-releases.githubusercontent.com"}
	if len(githubHosts) != len(want) {
		t.Fatalf("unexpected GitHub allowlist size: got %d, want %d", len(githubHosts), len(want))
	}
	for _, host := range want {
		if !githubHosts[host] {
			t.Errorf("missing required exact host %q", host)
		}
		u, _ := url.Parse("https://" + host + "/resource")
		if got, e := validateURL(u, nil); e != nil || got != host {
			t.Errorf("GET denied %q: %v", host, e)
		}
		if got, e := connectHost(host + ":443"); e != nil || got != host {
			t.Errorf("CONNECT denied %q: %v", host, e)
		}
		if _, got, e := readClientHello(bytes.NewReader(helloPacket(host, false))); e != nil || got != host {
			t.Errorf("inner TLS SNI denied %q: %v", host, e)
		}
	}
}

func TestPublicIPPolicy(t *testing.T) {
	for _, s := range []string{"0.0.0.0", "10.1.2.3", "127.0.0.1", "100.100.100.100", "169.254.169.254", "172.16.0.1", "192.168.1.1", "192.0.2.5", "198.18.0.1", "198.51.100.2", "203.0.113.2", "224.1.2.3", "240.0.0.1", "192.0.2.28", "::", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "2001:db8::1", "64:ff9b::a00:1", "2002:7f00:1::1"} {
		if publicIP(netip.MustParseAddr(s), []string{"192.0.2.28"}) {
			t.Errorf("accepted non-public/self %s", s)
		}
	}
	for _, s := range []string{"140.82.113.3", "185.199.108.133", "2606:50c0:8000::154"} {
		if !publicIP(netip.MustParseAddr(s), nil) {
			t.Errorf("public rejected %s", s)
		}
	}
}

type fakeResolver struct {
	ips   []netip.Addr
	calls int
}

func (r *fakeResolver) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	r.calls++
	return r.ips, nil
}

func TestDNSPinningAndMixedAnswers(t *testing.T) {
	resolver := &fakeResolver{ips: []netip.Addr{netip.MustParseAddr("140.82.113.3"), netip.MustParseAddr("127.0.0.1")}}
	dials := 0
	d := &safeDialer{resolver: resolver, dial: func(context.Context, string, string) (net.Conn, error) { dials++; return nil, errors.New("test stop") }}
	if _, e := d.DialContext(context.Background(), "tcp", "github.com:443"); e == nil || dials != 0 {
		t.Fatal("mixed DNS answer reached dial")
	}
	resolver.ips = []netip.Addr{netip.MustParseAddr("140.82.113.3")}
	resolver.calls = 0
	d.dial = func(_ context.Context, network, addr string) (net.Conn, error) {
		dials++
		if network != "tcp" || addr != "140.82.113.3:443" {
			t.Errorf("un-pinned dial: %s %s", network, addr)
		}
		return nil, errors.New("test stop")
	}
	_, _ = d.DialContext(context.Background(), "tcp", "github.com:443")
	if resolver.calls != 1 || dials != 1 {
		t.Fatal("unexpected DNS/dial count", resolver.calls, dials)
	}
	for _, s := range []string{"evil.test:443", "127.0.0.1:443", "github.com:80"} {
		_, _ = d.DialContext(context.Background(), "tcp", s)
	}
	if dials != 1 {
		t.Fatal("denied target dialed")
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestGatewayPreservesCompressedBytesRangeQueryAndStripsCredentials(t *testing.T) {
	cfg := defaults()
	relay := newRelay(cfg)
	var compressed bytes.Buffer
	z := gzip.NewWriter(&compressed)
	_, _ = z.Write(bytes.Repeat([]byte("byte-preserving download\n"), 100))
	_ = z.Close()
	want := append([]byte(nil), compressed.Bytes()...)
	relay.client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() != "https://raw.githubusercontent.com/owner/repo/main/a%20b.json?signature=a%2Fb" {
			t.Errorf("changed target URL: %s", req.URL.String())
		}
		for _, h := range []string{"Authorization", "Proxy-Authorization", "Cookie", "X-Forwarded-For", "X-Relay-Client-IP"} {
			if req.Header.Get(h) != "" {
				t.Errorf("leaked %s", h)
			}
		}
		if req.Header.Get("Range") != "bytes=0-99" || req.Header.Get("If-Range") != "abc" || req.Header.Get("Accept-Encoding") != "gzip" {
			t.Error("lost conditional/range/encoding headers")
		}
		return &http.Response{StatusCode: 206, Header: http.Header{"Content-Type": {"application/octet-stream"}, "Content-Encoding": {"gzip"}, "Content-Range": {"bytes 0-99/1000"}, "Accept-Ranges": {"bytes"}, "Etag": {"abc"}, "Set-Cookie": {"secret=value"}, "Alt-Svc": {"h3=:443"}, "Refresh": {"0;url=https://evil.test"}, "Link": {"</secret>;rel=preload"}}, Body: io.NopCloser(bytes.NewReader(want)), ContentLength: int64(len(want)), Request: req}, nil
	})
	req := httptest.NewRequest("GET", "/github-relay/https://raw.githubusercontent.com/owner/repo/main/a%20b.json?signature=a%2Fb", nil)
	for _, h := range []string{"Authorization", "Proxy-Authorization", "Cookie", "X-Forwarded-For", "X-Relay-Client-IP"} {
		req.Header.Set(h, "secret")
	}
	req.Header.Set("Range", "bytes=0-99")
	req.Header.Set("If-Range", "abc")
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	relay.handler(true).ServeHTTP(w, req)
	if w.Code != 206 || sha256.Sum256(w.Body.Bytes()) != sha256.Sum256(want) {
		t.Fatal("status/body changed", w.Code)
	}
	for _, h := range []string{"Set-Cookie", "Alt-Svc", "Refresh", "Link"} {
		if w.Header().Get(h) != "" {
			t.Errorf("unsafe response header %s", h)
		}
	}
	for _, h := range []string{"Content-Encoding", "Content-Range", "Accept-Ranges", "ETag", "Content-Security-Policy", "Cross-Origin-Resource-Policy"} {
		if w.Header().Get(h) == "" {
			t.Errorf("missing %s", h)
		}
	}
	if w.Header().Get("Access-Control-Allow-Origin") != "*" || w.Header().Get("Access-Control-Allow-Credentials") != "" {
		t.Error("unsafe CORS")
	}
}

func TestRedirectPolicy(t *testing.T) {
	for _, location := range []string{"http://github.com/file", "https://evil.test/file", "https://127.0.0.1/file", "https://user:pw@github.com/file", "https://kingofsoysauce.github.io/private/file"} {
		t.Run(location, func(t *testing.T) {
			r := newRelay(defaults())
			calls := 0
			r.client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				return &http.Response{StatusCode: 302, Header: http.Header{"Location": {location}}, Body: io.NopCloser(strings.NewReader("redirect")), Request: req}, nil
			})
			w := httptest.NewRecorder()
			r.handler(true).ServeHTTP(w, httptest.NewRequest("GET", "/github-relay/https://github.com/repo/release", nil))
			if calls != 1 || w.Code != 502 {
				t.Error("redirect escape", calls, w.Code)
			}
		})
	}
	r := newRelay(defaults())
	calls := 0
	r.client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Header.Get("Range") != "bytes=2-5" {
			t.Error("redirect lost Range")
		}
		if calls == 1 {
			return &http.Response{StatusCode: 302, Header: http.Header{"Location": {"https://release-assets.githubusercontent.com/file?sig=opaque"}}, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		}
		return &http.Response{StatusCode: 206, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("abcd")), ContentLength: 4, Request: req}, nil
	})
	w := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/github-relay/https://github.com/a/b/releases/file", nil)
	req.Header.Set("Range", "bytes=2-5")
	r.handler(true).ServeHTTP(w, req)
	if calls != 2 || w.Code != 206 || w.Body.String() != "abcd" {
		t.Fatal("allowed release redirect failed", calls, w.Code, w.Body.String())
	}
	r = newRelay(defaults())
	calls = 0
	r.client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": {"https://github.com/loop"}}, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
	})
	w = httptest.NewRecorder()
	r.handler(true).ServeHTTP(w, httptest.NewRequest("GET", "/github-relay/https://github.com/loop", nil))
	if calls != 6 || w.Code != 502 {
		t.Fatal("redirect count unbounded", calls, w.Code)
	}
}

func TestHTTPMethodsHealthAndHeaderSafety(t *testing.T) {
	r := newRelay(defaults())
	calls := 0
	r.client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
	})
	for _, method := range []string{"POST", "PUT", "DELETE", "PATCH", "CONNECT"} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/github-relay/https://github.com/test", nil)
		r.handler(true).ServeHTTP(w, req)
		if w.Code != 405 {
			t.Error(method, w.Code)
		}
		if !strings.HasPrefix(w.Header().Get("Content-Security-Policy"), "sandbox;") || w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Cross-Origin-Resource-Policy") != "cross-origin" {
			t.Errorf("missing origin protection on method error %s: %v", method, w.Header())
		}
	}
	if calls != 0 {
		t.Fatal("invalid method fetched upstream")
	}
	w := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/healthz", nil)
	req.RemoteAddr = "127.0.0.1:1234"
	r.handler(true).ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatal("local health failed")
	}
	w = httptest.NewRecorder()
	r.handler(false).ServeHTTP(w, req)
	if w.Code != 404 {
		t.Fatal("public health exposed")
	}
	if !strings.HasPrefix(w.Header().Get("Content-Security-Policy"), "sandbox;") {
		t.Fatal("missing CSP on not-found response")
	}
	w = httptest.NewRecorder()
	r.handler(false).ServeHTTP(w, httptest.NewRequest("CONNECT", "evil.test:443", nil))
	if w.Code != 403 || !strings.HasPrefix(w.Header().Get("Content-Security-Policy"), "sandbox;") {
		t.Fatal("missing CSP on CONNECT rejection")
	}
	dst := http.Header{}
	src := http.Header{"Connection": {"Range, Content-Type"}, "Range": {"bytes=1-2"}, "Content-Type": {"text/html"}, "Cookie": {"private"}, "Etag": {"abc"}}
	copyHeaders(dst, src, append(requestHeaders, responseHeaders...))
	if dst.Get("Range") != "" || dst.Get("Content-Type") != "" || dst.Get("Cookie") != "" || dst.Get("ETag") != "abc" {
		t.Fatal("hop-by-hop or credential copy", dst)
	}
}

func TestClientIPTrustAndLimits(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "127.0.0.1:443"
	r.Header.Set("X-Forwarded-For", "1.1.1.1")
	r.Header.Set("X-Relay-Client-IP", "8.8.8.8")
	if remoteIP(r, true) != "8.8.8.8" || remoteIP(r, false) != "127.0.0.1" {
		t.Fatal("client trust failed")
	}
	r.RemoteAddr = "9.9.9.9:443"
	if remoteIP(r, true) != "9.9.9.9" {
		t.Fatal("public header spoof trusted")
	}
	r.RemoteAddr = "127.0.0.1:443"
	r.Header.Del("X-Relay-Client-IP")
	if remoteIP(r, true) != "127.0.0.1" {
		t.Fatal("untrusted XFF used")
	}
	c := defaults()
	c.MaxActive = 2
	c.MaxActivePerIP = 1
	c.RequestBurstPerIP = 2
	l := &limiter{config: c, ips: map[string]*ipState{}}
	a, status := l.acquire("a")
	if status != 0 {
		t.Fatal(status)
	}
	if _, status = l.acquire("a"); status != 429 {
		t.Fatal("per-IP concurrency missing")
	}
	b, status := l.acquire("b")
	if status != 0 {
		t.Fatal(status)
	}
	if _, status = l.acquire("c"); status != 429 {
		t.Fatal("global concurrency missing")
	}
	a()
	a()
	b()
	a, status = l.acquire("a")
	if status != 0 {
		t.Fatal(status)
	}
	a()
	if _, status = l.acquire("a"); status != 429 {
		t.Fatal("per-IP request burst missing")
	}
}

func helloPacket(host string, ech bool) []byte {
	name := []byte(host)
	names := append([]byte{0, byte(len(name) >> 8), byte(len(name))}, name...)
	sni := append([]byte{byte(len(names) >> 8), byte(len(names))}, names...)
	ext := append([]byte{0, 0, byte(len(sni) >> 8), byte(len(sni))}, sni...)
	if ech {
		ext = append(ext, 0xfe, 0x0d, 0, 0)
	}
	b := append([]byte{3, 3}, make([]byte, 32)...)
	b = append(b, 0, 0, 2, 0x13, 1, 1, 0, byte(len(ext)>>8), byte(len(ext)))
	b = append(b, ext...)
	h := append([]byte{1, byte(len(b) >> 16), byte(len(b) >> 8), byte(len(b))}, b...)
	packet := append([]byte{22, 3, 1, byte(len(h) >> 8), byte(len(h))}, h...)
	return packet
}

func TestTLSClientHelloParser(t *testing.T) {
	packet := helloPacket("github.com", false)
	for _, wire := range [][]byte{packet, append(append([]byte{22, 3, 1, 0, 2}, packet[5:7]...), append([]byte{22, 3, 3, byte((len(packet) - 7) >> 8), byte(len(packet) - 7)}, packet[7:]...)...)} {
		got, host, e := readClientHello(bytes.NewReader(wire))
		if e != nil || host != "github.com" || !bytes.Equal(got, wire) {
			t.Fatal("valid/fragmented hello rejected", host, e)
		}
	}
	for _, packet := range [][]byte{helloPacket("evil.test", false), helloPacket("github.com", true), helloPacket("", false), {23, 3, 3, 0, 1, 0}, {22, 3, 3, 255, 255}, packet[:len(packet)-1], make([]byte, 100)} {
		if _, _, e := readClientHello(bytes.NewReader(packet)); e == nil {
			t.Fatal("malformed hello accepted")
		}
	}
	for n := 0; n < len(packet); n++ {
		if _, _, e := readClientHello(bytes.NewReader(packet[:n])); e == nil {
			t.Fatalf("truncated hello accepted at %d", n)
		}
	}
}

func testCertificate(t *testing.T, serial int64) (tls.Certificate, *x509.CertPool, []byte) {
	t.Helper()
	key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(serial), Subject: pkix.Name{CommonName: "github.com"}, DNSNames: []string{"github.com"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, BasicConstraintsValid: true, IsCA: true}
	der, e := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if e != nil {
		t.Fatal(e)
	}
	private, e := x509.MarshalPKCS8PrivateKey(key)
	if e != nil {
		t.Fatal(e)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: private})
	pair, e := tls.X509KeyPair(certPEM, keyPEM)
	if e != nil {
		t.Fatal(e)
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(certPEM)
	return pair, pool, append(certPEM, keyPEM...)
}

func TestCONNECTEndToEndTLSAndSNIRestriction(t *testing.T) {
	pair, pool, _ := testCertificate(t, 1)
	r := newRelay(defaults())
	var dials atomic.Int32
	r.dialer.resolver = &fakeResolver{ips: []netip.Addr{netip.MustParseAddr("140.82.113.3")}}
	r.dialer.dial = func(_ context.Context, _, addr string) (net.Conn, error) {
		dials.Add(1)
		if addr != "140.82.113.3:443" {
			t.Errorf("wrong pinned target %s", addr)
		}
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			conn := tls.Server(server, &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12})
			_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
			if e := conn.Handshake(); e != nil {
				return
			}
			req, e := http.ReadRequest(bufio.NewReader(conn))
			if e != nil {
				return
			}
			_ = req.Body.Close()
			_, _ = io.WriteString(conn, "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello")
			_ = conn.Close()
		}()
		return client, nil
	}
	server := httptest.NewServer(r.handler(false))
	defer server.Close()
	proxyAddr := strings.TrimPrefix(server.URL, "http://")
	for _, name := range []string{"github.com", "raw.githubusercontent.com", "evil.test"} {
		conn, e := net.DialTimeout("tcp", proxyAddr, time.Second)
		if e != nil {
			t.Fatal(e)
		}
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		_, _ = io.WriteString(conn, "CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\n\r\n")
		resp, e := http.ReadResponse(bufio.NewReader(conn), nil)
		if e != nil || resp.StatusCode != 200 {
			t.Fatal("CONNECT failed", e)
		}
		secure := tls.Client(conn, &tls.Config{RootCAs: pool, ServerName: name, MinVersion: tls.VersionTLS12})
		e = secure.Handshake()
		if name != "github.com" {
			if e == nil {
				t.Fatal("mismatched SNI accepted")
			}
			_ = conn.Close()
			continue
		}
		if e != nil {
			t.Fatal("inner TLS failed", e)
		}
		_, _ = io.WriteString(secure, "GET /owner/repo.git/info/refs?service=git-upload-pack HTTP/1.1\r\nHost: github.com\r\nConnection: close\r\n\r\n")
		result, e := http.ReadResponse(bufio.NewReader(secure), nil)
		if e != nil {
			t.Fatal(e)
		}
		body, e := io.ReadAll(result.Body)
		if e != nil || string(body) != "hello" {
			t.Fatal("tunnel changed bytes", string(body), e)
		}
		_ = secure.Close()
	}
	if dials.Load() != 1 {
		t.Fatal("SNI mismatch reached upstream", dials.Load())
	}
}

func TestCertificateHotReloadAtomicCombinedPEM(t *testing.T) {
	_, _, pem1 := testCertificate(t, 1)
	_, _, pem2 := testCertificate(t, 2)
	path := filepath.Join(t.TempDir(), "server.pem")
	if e := os.WriteFile(path, pem1, 0600); e != nil {
		t.Fatal(e)
	}
	l := &certLoader{path: path}
	first, e := l.get(nil)
	if e != nil {
		t.Fatal(e)
	}
	tmp := path + ".new"
	if e = os.WriteFile(tmp, pem2, 0600); e != nil {
		t.Fatal(e)
	}
	now := time.Now().Add(time.Second)
	_ = os.Chtimes(tmp, now, now)
	if e = os.Rename(tmp, path); e != nil {
		t.Fatal(e)
	}
	second, e := l.get(nil)
	if e != nil {
		t.Fatal(e)
	}
	if bytes.Equal(first.Certificate[0], second.Certificate[0]) {
		t.Fatal("certificate did not reload")
	}
	if e = os.WriteFile(path, []byte("bad file"), 0600); e != nil {
		t.Fatal(e)
	}
	now = now.Add(time.Second)
	_ = os.Chtimes(path, now, now)
	fallback, e := l.get(nil)
	if e != nil || fallback != second {
		t.Fatal("transient bad PEM lost valid cached certificate", e)
	}
	second.Leaf.NotAfter = time.Now().Add(-time.Second)
	if _, e = l.get(nil); e == nil {
		t.Fatal("expired cached certificate accepted")
	}
}

func TestDownloadAndTunnelByteLimits(t *testing.T) {
	c := defaults()
	c.MaxDownloadBytes = 4
	r := newRelay(c)
	r.client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("12345")), ContentLength: 5, Request: req}, nil
	})
	w := httptest.NewRecorder()
	r.handler(true).ServeHTTP(w, httptest.NewRequest("GET", "/github-relay/https://github.com/file", nil))
	if w.Code != 502 {
		t.Fatal("oversized Content-Length allowed")
	}
	r.client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("12345")), ContentLength: -1, Request: req}, nil
	})
	w = httptest.NewRecorder()
	func() {
		defer func() {
			if recover() != http.ErrAbortHandler {
				t.Error("unknown size overflow not aborted")
			}
		}()
		r.handler(true).ServeHTTP(w, httptest.NewRequest("GET", "/github-relay/https://github.com/file", nil))
	}()
	if w.Body.String() != "1234" {
		t.Fatal("byte quota leaked extra data", w.Body.String())
	}
	b := &byteBudget{remaining: 10}
	if b.take(7) != 7 || b.take(7) != 3 || b.take(1) != 0 {
		t.Fatal("tunnel aggregate byte budget failed")
	}
}

func FuzzClientHello(f *testing.F) {
	f.Add(helloPacket("github.com", false))
	f.Add([]byte{22, 3, 3, 0, 0})
	f.Add(helloPacket("evil.test", true))
	f.Fuzz(func(t *testing.T, b []byte) {
		if len(b) > maxHello+10 {
			return
		}
		wire, host, e := readClientHello(bytes.NewReader(b))
		if e == nil && (len(wire) > maxHello || !githubHosts[host]) {
			t.Fatal("unsafe successful parse")
		}
	})
}

func TestMalformedClientHelloExtensionLengths(t *testing.T) {
	b := helloPacket("github.com", false)
	for i := 5; i < len(b)-1; i++ {
		changed := append([]byte(nil), b...)
		binary.BigEndian.PutUint16(changed[i:i+2], 65535)
		_, _, _ = readClientHello(bytes.NewReader(changed))
	}
}
