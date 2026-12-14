import http from 'node:http';
import { pathToFileURL } from 'node:url';

const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function loopbackOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Backend origins must be HTTP loopback origins without paths or credentials');
  }
  return url;
}

export function routeRequest(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//') || /[\x00-\x20\x7f\\#]/.test(rawUrl)) throw new Error('Invalid request path');
  const pathname = rawUrl.split('?')[0];
  let decoded = pathname;
  for (let i = 0; i < 5; i++) {
    if (/%(?:2f|5c)/i.test(decoded)) throw new Error('Encoded path separators are not allowed');
    const next = decodeURIComponent(decoded);
    if (next === decoded) break;
    decoded = next;
    if (i === 4) throw new Error('Nested path encoding is not allowed');
  }
  if (/[\\\x00-\x20\x7f?#]/.test(decoded) || decoded.split('/').some(part => part === '.' || part === '..')) throw new Error('Ambiguous request path');
  const namespace = decoded.split('/')[1];
  if (namespace !== pathname.split('/')[1]) throw new Error('Encoded route prefixes are not allowed');
  return ['v1', 'toapis'].includes(namespace) ? 'gateway' : 'web';
}

function proxyHeaders(headers, gateway, response = false) {
  const blocked = new Set(HOP_HEADERS);
  for (const name of String(headers.connection || '').split(',')) blocked.add(name.trim().toLowerCase());
  const result = {};
  for (const [name, value] of Object.entries(headers)) {
    if (blocked.has(name) || name === 'host' || name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'x-real-ip') continue;
    if (gateway && ['cookie', 'set-cookie'].includes(name)) continue;
    if (response && ['authorization', 'proxy-authorization'].includes(name)) continue;
    if (!gateway && !response && name === 'cookie') {
      // Cookies are scoped by hostname, not port; do not leak gateway admin sessions to Node.
      const cookies = value.split(';').map(part => part.trim()).filter(part => !['new_api_refresh', 'new_api_has_session'].includes(part.split('=')[0]));
      if (cookies.length) result[name] = cookies.join('; ');
      continue;
    }
    result[name] = value;
  }
  return result;
}

function reject(response, status, code) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ error: { code } }));
}

export function createRuntime({ webOrigin = 'http://127.0.0.1:4174', gatewayOrigin = 'http://127.0.0.1:4181', allowGatewayWrites = false } = {}) {
  const origins = { web: loopbackOrigin(webOrigin), gateway: loopbackOrigin(gatewayOrigin) };
  const server = http.createServer((request, response) => {
    let validHost = false;
    try {
      const host = new URL(`http://${request.headers.host}`);
      validHost = ['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) && Number(host.port || 80) === server.address().port && !host.username && !host.password && host.pathname === '/' && !host.search && !host.hash;
    } catch { /* Reject malformed hosts and DNS rebinding hostnames. */ }
    if (!validHost) { reject(response, 400, 'HOST_REJECTED'); request.resume(); return; }
    let target;
    try { target = routeRequest(request.url); } catch { reject(response, 400, 'INVALID_PATH'); request.resume(); return; }
    const gateway = target === 'gateway';
    if (gateway && !allowGatewayWrites && !READ_METHODS.has(request.method)) {
      reject(response, 503, 'GATEWAY_WRITES_DISABLED'); request.resume(); return;
    }
    // A browser must not turn a local facade into a credentialed cross-origin relay.
    if (request.headers.origin) {
      let sameOrigin = false;
      try { sameOrigin = new URL(request.headers.origin).origin === `http://${request.headers.host}`; } catch { /* Reject invalid origins. */ }
      if (!sameOrigin) { reject(response, 403, 'ORIGIN_REJECTED'); request.resume(); return; }
    }
    const origin = origins[target];
    if (Number(origin.port || 80) === server.address().port) { reject(response, 502, 'BACKEND_LOOP_REJECTED'); request.resume(); return; }
    const headers = proxyHeaders(request.headers, gateway);
    headers.host = gateway ? origin.host : request.headers.host;
    // One incoming request always creates at most one upstream request. Never retry.
    const upstream = http.request(origin, { method: request.method, path: request.url, headers, agent: false }, incoming => {
      response.writeHead(incoming.statusCode, incoming.statusMessage, proxyHeaders(incoming.headers, gateway, true));
      response.flushHeaders();
      incoming.on('error', () => response.destroy());
      incoming.pipe(response);
    });
    upstream.on('error', () => {
      if (!response.headersSent && !response.destroyed) reject(response, 502, 'BACKEND_UNAVAILABLE');
      else response.destroy();
    });
    request.on('aborted', () => upstream.destroy());
    request.on('error', () => upstream.destroy());
    response.on('close', () => { if (!response.writableFinished) upstream.destroy(); });
    request.pipe(upstream);
  });
  server.headersTimeout = 60_000;
  server.requestTimeout = 0; // Media uploads and SSE retain the existing application's lifetime.
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.YUNSHU_RUNTIME_PORT || 4180);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [4174, 4175, 4181, 5173].includes(port)) throw new Error('Invalid independent runtime port');
  const allowGatewayWrites = process.env.YUNSHU_ALLOW_GATEWAY_WRITES === '1';
  const server = createRuntime({ webOrigin: process.env.YUNSHU_WEB_ORIGIN, gatewayOrigin: process.env.YUNSHU_GATEWAY_ORIGIN, allowGatewayWrites });
  server.listen(port, '127.0.0.1', () => process.stdout.write(`云枢视频组合入口 http://127.0.0.1:${port}；网关写入=${allowGatewayWrites ? 'enabled' : 'disabled'}\n`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}
