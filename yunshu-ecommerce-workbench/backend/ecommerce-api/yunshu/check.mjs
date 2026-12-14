import { pathToFileURL } from 'node:url';
import { loopbackOrigin } from './runtime.mjs';

export async function checkBackend({ webOrigin = 'http://127.0.0.1:4174', gatewayOrigin = 'http://127.0.0.1:4181' } = {}) {
  const result = { product: '云枢视频', web: 'unavailable', gateway: 'unavailable', gatewayInitialized: false, modelConnectivity: 'not_verified', paidGeneration: 'not_tested' };
  for (const [name, raw, path] of [['web', webOrigin, '/api/health'], ['gateway', gatewayOrigin, '/api/status']]) {
    const origin = loopbackOrigin(raw);
    try {
      const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(3000), redirect: 'error' });
      const body = await response.json();
      if (response.ok && (name === 'web' ? body.status === 'ok' : body.success === true)) result[name] = 'ready';
    } catch { /* Report readiness without response bodies or credentials. */ }
  }
  if (result.gateway === 'ready') {
    try {
      const response = await fetch(new URL('/api/setup', loopbackOrigin(gatewayOrigin)), { signal: AbortSignal.timeout(3000), redirect: 'error' });
      const body = await response.json();
      result.gatewayInitialized = response.ok && body.success === true && body.data?.status === true;
    } catch { /* Unknown setup stays false. */ }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkBackend({ webOrigin: process.env.YUNSHU_WEB_ORIGIN, gatewayOrigin: process.env.YUNSHU_GATEWAY_ORIGIN });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.web !== 'ready' || result.gateway !== 'ready') process.exitCode = 1;
}
