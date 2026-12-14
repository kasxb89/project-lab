package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	maxHello       = 64 << 10
	requestTimeout = 15 * time.Minute
	tunnelIdle     = 90 * time.Second
)

type config struct {
	HTTPListen             string   `json:"http_listen"`
	TLSListen              string   `json:"tls_listen"`
	TLSPEM                 string   `json:"tls_pem"`
	GatewayPrefix          string   `json:"gateway_prefix"`
	SelfIPs                []string `json:"self_ips"`
	SkinPathPrefixes       []string `json:"skin_path_prefixes"`
	MaxDownloadBytes       int64    `json:"max_download_bytes"`
	MaxTunnelBytes         int64    `json:"max_tunnel_bytes"`
	MaxActive              int      `json:"max_active"`
	MaxActivePerIP         int      `json:"max_active_per_ip"`
	RequestsPerMinute      float64  `json:"requests_per_minute"`
	RequestBurst           int      `json:"request_burst"`
	RequestsPerMinutePerIP float64  `json:"requests_per_minute_per_ip"`
	RequestBurstPerIP      int      `json:"request_burst_per_ip"`
}

func defaults() config {
	return config{HTTPListen: "127.0.0.1:18081", TLSListen: "127.0.0.1:8443", TLSPEM: "/etc/github-relay/tls/server.pem", GatewayPrefix: "/github-relay/", SelfIPs: []string{"192.0.2.28"}, MaxDownloadBytes: 256 << 20, MaxTunnelBytes: 512 << 20, MaxActive: 24, MaxActivePerIP: 4, RequestsPerMinute: 120, RequestBurst: 40, RequestsPerMinutePerIP: 20, RequestBurstPerIP: 10}
}

var githubHosts = map[string]bool{
	"github.com": true, "api.github.com": true, "raw.githubusercontent.com": true, "codeload.github.com": true,
	"avatars.githubusercontent.com": true, "objects.githubusercontent.com": true,
	"release-assets.githubusercontent.com": true, "github-releases.githubusercontent.com": true,
}

var blockedPrefixes = func() []netip.Prefix {
	var out []netip.Prefix
	for _, s := range []string{"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

func publicIP(ip netip.Addr, self []string) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
		return false
	}
	for _, p := range blockedPrefixes {
		if p.Contains(ip) {
			return false
		}
	}
	for _, s := range self {
		if own, err := netip.ParseAddr(s); err == nil && own.Unmap() == ip {
			return false
		}
	}
	return true
}

func safePath(u *url.URL) (string, error) {
	p := u.EscapedPath()
	if p == "" {
		p = "/"
	}
	for i := 0; i < 4; i++ {
		decoded, err := url.PathUnescape(p)
		if err != nil {
			return "", errors.New("bad path encoding")
		}
		for _, c := range decoded {
			if c < 32 || c == 127 || c == '\\' {
				return "", errors.New("unsafe path")
			}
		}
		for _, part := range strings.Split(decoded, "/") {
			if part == "." || part == ".." {
				return "", errors.New("path traversal")
			}
		}
		if decoded == p {
			return decoded, nil
		}
		p = decoded
	}
	return "", errors.New("nested path encoding")
}

func validateURL(u *url.URL, skins []string) (string, error) {
	if u == nil || u.Scheme != "https" || u.Opaque != "" || u.User != nil || u.Fragment != "" || u.Host == "" || len(u.String()) > 16384 {
		return "", errors.New("invalid target URL")
	}
	host := strings.ToLower(u.Hostname())
	if u.Host != host && u.Host != host+":443" {
		return "", errors.New("noncanonical target authority")
	}
	if p := u.Port(); p != "" && p != "443" {
		return "", errors.New("target port denied")
	}
	if net.ParseIP(host) != nil {
		return "", errors.New("IP literal denied")
	}
	p, err := safePath(u)
	if err != nil {
		return "", err
	}
	if githubHosts[host] {
		return host, nil
	}
	if host == "kingofsoysauce.github.io" {
		for _, prefix := range skins {
			if strings.HasPrefix(p, prefix) {
				return host, nil
			}
		}
	}
	return "", errors.New("target not allowed")
}

type resolver interface {
	LookupNetIP(context.Context, string, string) ([]netip.Addr, error)
}
type safeDialer struct {
	resolver resolver
	self     []string
	dial     func(context.Context, string, string) (net.Conn, error)
}

func (d *safeDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil || port != "443" || !githubHosts[host] && host != "kingofsoysauce.github.io" {
		return nil, errors.New("dial target denied")
	}
	lookupCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	ips, err := d.resolver.LookupNetIP(lookupCtx, "ip", host)
	if err != nil || len(ips) == 0 {
		return nil, errors.New("target DNS failed")
	}
	for _, ip := range ips {
		if !publicIP(ip, d.self) {
			return nil, errors.New("target DNS denied")
		}
	}
	var last error
	for _, ip := range ips {
		// Dial only a validated literal: no second DNS lookup/rebinding window.
		c, e := d.dial(lookupCtx, "tcp", net.JoinHostPort(ip.String(), port))
		if e == nil {
			return c, nil
		}
		last = e
	}
	return nil, last
}

type bucket struct {
	tokens float64
	at     time.Time
}

func (b *bucket) available(now time.Time, rate float64, burst int) bool {
	if b.at.IsZero() {
		b.tokens = float64(burst)
	} else {
		b.tokens += now.Sub(b.at).Seconds() * rate / 60
		if b.tokens > float64(burst) {
			b.tokens = float64(burst)
		}
	}
	b.at = now
	return b.tokens >= 1
}

type ipState struct {
	bucket bucket
	active int
	seen   time.Time
}
type limiter struct {
	mu      sync.Mutex
	config  config
	global  bucket
	active  int
	ips     map[string]*ipState
	cleanup time.Time
}

func (l *limiter) acquire(ip string) (func(), int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if now.Sub(l.cleanup) > time.Minute {
		for k, v := range l.ips {
			if v.active == 0 && now.Sub(v.seen) > 10*time.Minute {
				delete(l.ips, k)
			}
		}
		l.cleanup = now
	}
	s := l.ips[ip]
	if s == nil {
		if len(l.ips) >= 10000 {
			return nil, 503
		}
		s = &ipState{}
		l.ips[ip] = s
	}
	s.seen = now
	if l.active >= l.config.MaxActive || s.active >= l.config.MaxActivePerIP {
		return nil, 429
	}
	globalOK := l.global.available(now, l.config.RequestsPerMinute, l.config.RequestBurst)
	ipOK := s.bucket.available(now, l.config.RequestsPerMinutePerIP, l.config.RequestBurstPerIP)
	if !globalOK || !ipOK {
		return nil, 429
	}
	l.global.tokens--
	s.bucket.tokens--
	l.active++
	s.active++
	var once sync.Once
	return func() { once.Do(func() { l.mu.Lock(); l.active--; s.active--; s.seen = time.Now(); l.mu.Unlock() }) }, 0
}

type relay struct {
	cfg     config
	client  *http.Client
	dialer  *safeDialer
	limiter *limiter
	tunnels sync.Map
}

func newRelay(c config) *relay {
	nd := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	d := &safeDialer{resolver: net.DefaultResolver, self: c.SelfIPs, dial: nd.DialContext}
	t := &http.Transport{Proxy: nil, DialContext: d.DialContext, DisableCompression: true, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 30 * time.Second, MaxResponseHeaderBytes: 32 << 10, MaxIdleConns: 24, MaxIdleConnsPerHost: 4, IdleConnTimeout: 60 * time.Second, ForceAttemptHTTP2: true, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12}}
	r := &relay{cfg: c, dialer: d, limiter: &limiter{config: c, ips: map[string]*ipState{}}}
	r.client = &http.Client{Transport: t, Timeout: requestTimeout, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 5 {
			return errors.New("redirect limit")
		}
		_, err := validateURL(req.URL, c.SkinPathPrefixes)
		return err
	}}
	return r
}

func remoteIP(req *http.Request, behindCaddy bool) string {
	h, _, err := net.SplitHostPort(req.RemoteAddr)
	if err != nil {
		return "invalid"
	}
	peer, err := netip.ParseAddr(h)
	if err != nil {
		return "invalid"
	}
	if behindCaddy && peer.IsLoopback() {
		if ip, e := netip.ParseAddr(req.Header.Get("X-Relay-Client-IP")); e == nil {
			return ip.Unmap().String()
		}
	}
	return peer.Unmap().String()
}

func audit(method, host string, status int, result string) {
	log.Printf("method=%q host=%q status=%d result=%q", method, host, status, result)
}
func fail(w http.ResponseWriter, status int) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if status == 429 {
		w.Header().Set("Retry-After", "60")
	}
	http.Error(w, http.StatusText(status), status)
}

func (r *relay) handler(behindCaddy bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		// Apply origin protection before health, admission, method or target errors.
		// Successful CONNECT is written directly after hijacking and carries no body.
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified, Content-Disposition")
		w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
		if behindCaddy && req.URL.Path == "/healthz" {
			peer, _, _ := net.SplitHostPort(req.RemoteAddr)
			if ip := net.ParseIP(peer); ip != nil && ip.IsLoopback() && (req.Method == "GET" || req.Method == "HEAD") {
				w.Header().Set("Content-Type", "text/plain")
				if req.Method == "GET" {
					_, _ = io.WriteString(w, "ok\n")
				}
				return
			}
			fail(w, 404)
			return
		}
		release, status := r.limiter.acquire(remoteIP(req, behindCaddy))
		if status != 0 {
			fail(w, status)
			return
		}
		defer release()
		if req.Method == http.MethodConnect && !behindCaddy {
			r.connect(w, req)
			return
		}
		if req.Method != http.MethodGet && req.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			fail(w, 405)
			return
		}
		r.gateway(w, req)
	})
}

var requestHeaders = []string{"Accept", "Accept-Encoding", "Accept-Language", "Range", "If-Range", "If-None-Match", "If-Modified-Since"}
var responseHeaders = []string{"Content-Type", "Content-Length", "Content-Encoding", "Content-Disposition", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified", "Cache-Control", "Expires", "Date", "Vary"}

func copyHeaders(dst, src http.Header, keys []string) {
	hop := map[string]bool{}
	for _, line := range src.Values("Connection") {
		for _, name := range strings.Split(line, ",") {
			hop[http.CanonicalHeaderKey(strings.TrimSpace(name))] = true
		}
	}
	for _, key := range keys {
		if hop[http.CanonicalHeaderKey(key)] {
			continue
		}
		for _, value := range src.Values(key) {
			dst.Add(key, value)
		}
	}
}

func (r *relay) gateway(w http.ResponseWriter, req *http.Request) {
	path := req.URL.EscapedPath()
	if req.URL.IsAbs() || !strings.HasPrefix(path, r.cfg.GatewayPrefix) {
		fail(w, 404)
		return
	}
	target := strings.TrimPrefix(path, r.cfg.GatewayPrefix)
	if req.URL.RawQuery != "" {
		target += "?" + req.URL.RawQuery
	}
	u, err := url.Parse(target)
	if err != nil {
		fail(w, 400)
		return
	}
	host, err := validateURL(u, r.cfg.SkinPathPrefixes)
	if err != nil {
		audit(req.Method, "<denied>", 403, "target_denied")
		fail(w, 403)
		return
	}
	if req.Body != nil && req.Body != http.NoBody {
		fail(w, 400)
		return
	}
	ctx, cancel := context.WithTimeout(req.Context(), requestTimeout)
	defer cancel()
	out, err := http.NewRequestWithContext(ctx, req.Method, u.String(), nil)
	if err != nil {
		fail(w, 400)
		return
	}
	copyHeaders(out.Header, req.Header, requestHeaders)
	out.Header.Set("User-Agent", "Restricted-GitHub-Relay/1.0")
	resp, err := r.client.Do(out)
	if err != nil {
		audit(req.Method, host, 502, "upstream_failed")
		fail(w, 502)
		return
	}
	defer resp.Body.Close()
	if resp.ContentLength > r.cfg.MaxDownloadBytes {
		audit(req.Method, host, 502, "download_too_large")
		fail(w, 502)
		return
	}
	copyHeaders(w.Header(), resp.Header, responseHeaders)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(resp.StatusCode)
	if req.Method == http.MethodHead {
		audit(req.Method, host, resp.StatusCode, "head")
		return
	}
	n, err := io.CopyN(w, resp.Body, r.cfg.MaxDownloadBytes)
	if err == nil {
		var one [1]byte
		nExtra, extraErr := io.ReadFull(resp.Body, one[:])
		if nExtra != 0 {
			audit(req.Method, host, resp.StatusCode, "download_limit")
			panic(http.ErrAbortHandler)
		}
		if extraErr != nil && extraErr != io.EOF {
			audit(req.Method, host, resp.StatusCode, "stream_failed")
			panic(http.ErrAbortHandler)
		}
	}
	if err != nil && err != io.EOF {
		audit(req.Method, host, resp.StatusCode, "stream_failed")
		panic(http.ErrAbortHandler)
	}
	_ = n
	audit(req.Method, host, resp.StatusCode, "complete")
}

func connectHost(authority string) (string, error) {
	h, p, e := net.SplitHostPort(authority)
	if e != nil || p != "443" || !githubHosts[h] || authority != h+":443" {
		return "", errors.New("CONNECT target denied")
	}
	return h, nil
}

// readClientHello consumes complete TLS handshake records and preserves their
// exact bytes. It never runs a TLS server or sends bytes to the inner client.
func readClientHello(r io.Reader) ([]byte, string, error) {
	var wire, handshake []byte
	for len(wire) < maxHello {
		var hdr [5]byte
		if _, e := io.ReadFull(r, hdr[:]); e != nil {
			return nil, "", e
		}
		n := int(binary.BigEndian.Uint16(hdr[3:]))
		if hdr[0] != 22 || hdr[1] != 3 || hdr[2] > 3 || n == 0 || n > 18432 || len(wire)+5+n > maxHello {
			return nil, "", errors.New("invalid TLS handshake record")
		}
		body := make([]byte, n)
		if _, e := io.ReadFull(r, body); e != nil {
			return nil, "", e
		}
		wire = append(wire, hdr[:]...)
		wire = append(wire, body...)
		handshake = append(handshake, body...)
		if len(handshake) < 4 {
			continue
		}
		length := int(handshake[1])<<16 | int(handshake[2])<<8 | int(handshake[3])
		if handshake[0] != 1 || length+4 > maxHello || length < 38 {
			return nil, "", errors.New("invalid ClientHello")
		}
		if len(handshake) < length+4 {
			continue
		}
		host, e := clientHelloSNI(handshake[4 : length+4])
		return wire, host, e
	}
	return nil, "", errors.New("ClientHello too large")
}

func clientHelloSNI(b []byte) (string, error) {
	bad := errors.New("invalid or missing SNI")
	if len(b) < 35 {
		return "", bad
	}
	pos := 34
	session := int(b[pos])
	pos++
	if session > 32 || pos+session+2 > len(b) {
		return "", bad
	}
	pos += session
	ciphers := int(binary.BigEndian.Uint16(b[pos:]))
	pos += 2
	if ciphers < 2 || ciphers%2 != 0 || pos+ciphers+1 > len(b) {
		return "", bad
	}
	pos += ciphers
	compression := int(b[pos])
	pos++
	if compression < 1 || pos+compression+2 > len(b) {
		return "", bad
	}
	pos += compression
	extensions := int(binary.BigEndian.Uint16(b[pos:]))
	pos += 2
	if pos+extensions != len(b) {
		return "", bad
	}
	var sni string
	seen := map[uint16]bool{}
	for pos < len(b) {
		if pos+4 > len(b) {
			return "", bad
		}
		kind := binary.BigEndian.Uint16(b[pos:])
		size := int(binary.BigEndian.Uint16(b[pos+2:]))
		pos += 4
		if seen[kind] || pos+size > len(b) || kind == 0xfe0d {
			return "", bad
		}
		seen[kind] = true
		v := b[pos : pos+size]
		pos += size
		if kind != 0 {
			continue
		}
		if len(v) < 5 || int(binary.BigEndian.Uint16(v)) != len(v)-2 {
			return "", bad
		}
		for p := 2; p < len(v); {
			if p+3 > len(v) {
				return "", bad
			}
			typ := v[p]
			n := int(binary.BigEndian.Uint16(v[p+1:]))
			p += 3
			if n == 0 || p+n > len(v) || typ != 0 || sni != "" {
				return "", bad
			}
			sni = string(v[p : p+n])
			p += n
		}
	}
	if !githubHosts[sni] {
		return "", bad
	}
	return sni, nil
}

type byteBudget struct {
	mu        sync.Mutex
	remaining int64
}

func (b *byteBudget) take(n int) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	if int64(n) > b.remaining {
		n = int(b.remaining)
	}
	b.remaining -= int64(n)
	return n
}

var errQuota = errors.New("tunnel quota")

func pump(dst net.Conn, src io.Reader, budget *byteBudget, touch func()) error {
	buf := make([]byte, 32<<10)
	for {
		n, e := src.Read(buf)
		if n > 0 {
			touch()
			allowed := budget.take(n)
			if allowed > 0 {
				written, werr := dst.Write(buf[:allowed])
				touch()
				if werr != nil {
					return werr
				}
				if written != allowed {
					return io.ErrShortWrite
				}
			}
			if allowed < n {
				return errQuota
			}
		}
		if e != nil {
			if e == io.EOF {
				return nil
			}
			return e
		}
	}
}
func halfClose(c net.Conn) {
	if v, ok := c.(interface{ CloseWrite() error }); ok {
		_ = v.CloseWrite()
	}
}

func (r *relay) connect(w http.ResponseWriter, req *http.Request) {
	host, err := connectHost(req.Host)
	if err != nil || req.URL.Host != req.Host || req.ContentLength > 0 || len(req.TransferEncoding) > 0 {
		audit("CONNECT", "<denied>", 403, "target_denied")
		fail(w, 403)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		fail(w, 500)
		return
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return
	}
	defer conn.Close()
	r.tunnels.Store(conn, struct{}{})
	defer r.tunnels.Delete(conn)
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	if _, err = rw.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	if err = rw.Flush(); err != nil {
		return
	}
	hello, sni, err := readClientHello(rw.Reader)
	if err != nil || sni != host {
		audit("CONNECT", host, 403, "inner_tls_denied")
		return
	}
	ctx, cancel := context.WithTimeout(req.Context(), 10*time.Second)
	upstream, err := r.dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, "443"))
	cancel()
	if err != nil {
		audit("CONNECT", host, 502, "dial_failed")
		return
	}
	defer upstream.Close()
	hard := time.Now().Add(requestTimeout)
	touch := func() {
		deadline := time.Now().Add(tunnelIdle)
		if deadline.After(hard) {
			deadline = hard
		}
		_ = conn.SetDeadline(deadline)
		_ = upstream.SetDeadline(deadline)
	}
	touch()
	budget := &byteBudget{remaining: r.cfg.MaxTunnelBytes}
	if budget.take(len(hello)) != len(hello) {
		return
	}
	if _, err = upstream.Write(hello); err != nil {
		return
	}
	touch()
	done := make(chan error, 2)
	go func() { e := pump(upstream, rw.Reader, budget, touch); halfClose(upstream); done <- e }()
	go func() { e := pump(conn, upstream, budget, touch); halfClose(conn); done <- e }()
	first := <-done
	if first != nil {
		_ = conn.Close()
		_ = upstream.Close()
	}
	second := <-done
	if first != nil || second != nil {
		audit("CONNECT", host, 200, "tunnel_closed_or_limited")
	} else {
		audit("CONNECT", host, 200, "complete")
	}
}

type certLoader struct {
	mu       sync.Mutex
	path     string
	cert     *tls.Certificate
	modified time.Time
	size     int64
}

func (c *certLoader) get(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	usable := func(pair *tls.Certificate) bool {
		return pair != nil && pair.Leaf != nil && !time.Now().Before(pair.Leaf.NotBefore) && time.Now().Before(pair.Leaf.NotAfter)
	}
	fallback := func(err error) (*tls.Certificate, error) {
		if usable(c.cert) {
			return c.cert, nil
		}
		return nil, err
	}
	info, e := os.Stat(c.path)
	if e != nil {
		return fallback(e)
	}
	if usable(c.cert) && info.ModTime().Equal(c.modified) && info.Size() == c.size {
		return c.cert, nil
	}
	b, e := os.ReadFile(c.path)
	if e != nil {
		return fallback(e)
	}
	pair, e := tls.X509KeyPair(b, b)
	if e != nil {
		return fallback(e)
	}
	pair.Leaf, e = x509.ParseCertificate(pair.Certificate[0])
	if e != nil {
		return fallback(e)
	}
	if !usable(&pair) {
		return fallback(errors.New("TLS certificate is expired or not yet valid"))
	}
	c.cert = &pair
	c.modified = info.ModTime()
	c.size = info.Size()
	return c.cert, nil
}

type cappedListener struct {
	net.Listener
	mu     sync.Mutex
	active int
	ips    map[string]int
	perIP  int
}
type cappedConn struct {
	net.Conn
	once    sync.Once
	release func()
}

func (c *cappedConn) Close() error { e := c.Conn.Close(); c.once.Do(c.release); return e }
func (l *cappedListener) Accept() (net.Conn, error) {
	for {
		c, e := l.Listener.Accept()
		if e != nil {
			return nil, e
		}
		h, _, _ := net.SplitHostPort(c.RemoteAddr().String())
		l.mu.Lock()
		if l.ips == nil {
			l.ips = map[string]int{}
		}
		perIP := l.perIP
		if perIP == 0 {
			perIP = 8
		}
		if l.active >= 48 || l.ips[h] >= perIP {
			l.mu.Unlock()
			_ = c.Close()
			continue
		}
		l.active++
		l.ips[h]++
		l.mu.Unlock()
		return &cappedConn{Conn: c, release: func() {
			l.mu.Lock()
			l.active--
			l.ips[h]--
			if l.ips[h] == 0 {
				delete(l.ips, h)
			}
			l.mu.Unlock()
		}}, nil
	}
}

func validateConfig(c config) error {
	if c.HTTPListen == "" || c.TLSListen == "" || c.TLSPEM == "" || !strings.HasPrefix(c.GatewayPrefix, "/") || !strings.HasSuffix(c.GatewayPrefix, "/") || strings.ContainsAny(c.GatewayPrefix, "?#%") {
		return errors.New("invalid listener or prefix configuration")
	}
	h, _, e := net.SplitHostPort(c.HTTPListen)
	if e != nil || net.ParseIP(h) == nil || !net.ParseIP(h).IsLoopback() {
		return errors.New("HTTP listener must be a literal loopback address")
	}
	if c.MaxDownloadBytes <= 0 || c.MaxTunnelBytes <= maxHello || c.MaxActive < 1 || c.MaxActivePerIP < 1 || c.RequestsPerMinute <= 0 || c.RequestBurst < 1 || c.RequestsPerMinutePerIP <= 0 || c.RequestBurstPerIP < 1 {
		return errors.New("invalid limits")
	}
	for _, ip := range c.SelfIPs {
		if _, e := netip.ParseAddr(ip); e != nil {
			return errors.New("invalid self IP")
		}
	}
	for _, p := range c.SkinPathPrefixes {
		if p == "/" || !strings.HasPrefix(p, "/") || !strings.HasSuffix(p, "/") || strings.ContainsAny(p, "%?#\\") {
			return errors.New("skin prefixes must be explicit canonical directories")
		}
		if _, e := safePath(&url.URL{Path: p}); e != nil {
			return errors.New("unsafe skin prefix")
		}
	}
	return nil
}

func run() error {
	path := flag.String("config", "/etc/github-relay/config.json", "configuration file")
	flag.Parse()
	b, e := os.ReadFile(*path)
	if e != nil {
		return e
	}
	c := defaults()
	decoder := json.NewDecoder(bytes.NewReader(b))
	decoder.DisallowUnknownFields()
	if e = decoder.Decode(&c); e != nil {
		return e
	}
	if decoder.Decode(new(any)) != io.EOF {
		return errors.New("trailing configuration data")
	}
	if e = validateConfig(c); e != nil {
		return e
	}
	loader := &certLoader{path: c.TLSPEM}
	if _, e = loader.get(nil); e != nil {
		return fmt.Errorf("load TLS certificate: %w", e)
	}
	r := newRelay(c)
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: loader.get, NextProtos: []string{"http/1.1"}}
	plain := &http.Server{Addr: c.HTTPListen, Handler: r.handler(true), ReadHeaderTimeout: 10 * time.Second, WriteTimeout: requestTimeout, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 32 << 10}
	secure := &http.Server{Addr: c.TLSListen, Handler: r.handler(false), TLSConfig: tlsConfig, TLSNextProto: map[string]func(*http.Server, *tls.Conn, http.Handler){}, ReadHeaderTimeout: 10 * time.Second, WriteTimeout: requestTimeout, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 32 << 10}
	l1, e := net.Listen("tcp", c.HTTPListen)
	if e != nil {
		return e
	}
	defer l1.Close()
	l2, e := net.Listen("tcp", c.TLSListen)
	if e != nil {
		return e
	}
	defer l2.Close()
	errCh := make(chan error, 2)
	go func() { errCh <- plain.Serve(&cappedListener{Listener: l1, perIP: 48}) }()
	go func() { errCh <- secure.Serve(tls.NewListener(&cappedListener{Listener: l2}, tlsConfig)) }()
	log.Printf("restricted GitHub relay started")
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	select {
	case <-ctx.Done():
	case e = <-errCh:
	}
	r.tunnels.Range(func(k, v any) bool { _ = k.(net.Conn).Close(); return true })
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = plain.Shutdown(shutdown)
	_ = secure.Shutdown(shutdown)
	r.client.CloseIdleConnections()
	if errors.Is(e, http.ErrServerClosed) {
		return nil
	}
	return e
}

func main() {
	if e := run(); e != nil {
		log.Fatal(e)
	}
}
