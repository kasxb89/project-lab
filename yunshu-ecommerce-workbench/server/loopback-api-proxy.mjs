import http from 'node:http';

const hops = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
function headersOf(headers) {
  const blocked = new Set([...hops, ...String(headers.connection || '').split(',').map(value => value.trim().toLowerCase())]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !blocked.has(name) && name !== 'forwarded' && name !== 'x-real-ip' && !name.startsWith('x-forwarded-')));
}
function validPath(raw, method) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || /[\x00-\x20\x7f\\#]/.test(raw)) return false;
  let path = raw.split('?')[0];
  try { for (let i = 0; i < 5; i++) { if (/%(?:2f|5c)/i.test(path)) return false; const next = decodeURIComponent(path); if (next === path) break; path = next; if (i === 4) return false; } } catch { return false; }
  if (/[\x00-\x20\x7f\\?#]/.test(path) || path.split('/').some(value => value === '.' || value === '..')) return false;
  if (path.startsWith('/api/')) return true;
  // The mini-program also renders existing public case covers and previews.
  // Keep that separate from workspace media and never expose arbitrary files,
  // JSON/config documents, redirects to another host, or source writes.
  return ['GET', 'HEAD'].includes(method) && raw === path
    && /^\/source\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp|gif|avif|svg|mp4|mov|webm|mp3|wav|m4a|ogg)$/i.test(path);
}
const reject = (response, status, code) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify({ error: status === 502 ? '统一后台暂时无法连接，请核对原请求，勿重复提交' : '本地兼容入口请求无效', code })); };

/** Fixed loopback transport for API and read-only public media; no Store/retries. */
export function createLoopbackApiProxy({ requestImpl = http.request } = {}) {
  const server = http.createServer((request, response) => {
    let host;
    try { host = new URL('http://' + request.headers.host); } catch { /* Invalid Host. */ }
    if (!host || !['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) || Number(host.port || 80) !== server.address()?.port || host.pathname !== '/' || host.username || host.password || host.search || host.hash || !validPath(request.url, request.method)) { reject(response, 400, 'LOCAL_PROXY_REQUEST_INVALID'); request.resume(); return; }
    const upstream = requestImpl({ hostname: '127.0.0.1', port: 4174, method: request.method, path: request.url, headers: headersOf(request.headers), agent: false }, incoming => {
      response.writeHead(incoming.statusCode, incoming.statusMessage, headersOf(incoming.headers));
      response.flushHeaders(); incoming.on('error', () => response.destroy()); incoming.pipe(response);
    });
    upstream.on('error', () => { if (!response.headersSent && !response.destroyed) reject(response, 502, 'LOCAL_BACKEND_UNAVAILABLE'); else response.destroy(); });
    request.on('aborted', () => upstream.destroy()); request.on('error', () => upstream.destroy());
    response.on('close', () => { if (!response.writableFinished) upstream.destroy(); });
    request.pipe(upstream);
  });
  server.requestTimeout = 0; server.headersTimeout = 60000;
  server.on('upgrade', (_request, socket) => { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); });
  return server;
}
