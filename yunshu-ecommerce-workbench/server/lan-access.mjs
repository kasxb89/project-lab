import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export function anonymousLanOwner({ enabled = false, host, port, tokens, identityRequired, allowedOrigins = [], interfaces = networkInterfaces() }) {
  if (!enabled) return undefined;
  const privateHost = typeof host === 'string' && isIPv4(host) && (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host));
  const assigned = Object.values(interfaces).flat().some(entry => entry && !entry.internal && entry.family === 'IPv4' && entry.address === host);
  const origin = `http://${host}:${port}`;
  if (!privateHost || !assigned || identityRequired || !Array.isArray(tokens) || tokens.length || allowedOrigins.length !== 1 || allowedOrigins[0] !== origin) {
    throw new Error('免访问码测试仅可绑定本机私网 IPv4，使用独立测试工作区及精确局域网来源，且不可同时启用其他登录方式');
  }
  return 'lan_test';
}
