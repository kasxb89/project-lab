import { createHash, timingSafeEqual } from 'node:crypto';
import { createEcommerceWallet } from './ecommerce-wallet.mjs';
import { withContext } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';

const PATH = '/api/internal/workbench/identity-lookup';
const digest = value => createHash('sha256').update(value).digest();
const owner = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
const maskedPhone = value => typeof value === 'string' && /^\+(?:[1-9][0-9]{0,6})?\*{4}[0-9]{4}$/.test(value);
const invalid = () => new HttpError(400, '身份查询参数无效', 'IDENTITY_LOOKUP_INPUT');

/** Only verified identity records may call this server-owned projection. */
export function createWorkspaceIdentitySync({ wallet: config, fetchImpl = fetch } = {}) {
  const wallet = createEcommerceWallet(config, fetchImpl);
  if (!wallet) return undefined;
  return async projection => {
    if (!owner(projection?.ownerId) || projection.channel !== 'phone' || !maskedPhone(projection.masked)) throw new Error('Invalid verified identity projection');
    const result = await withContext({ ownerId: projection.ownerId, clientSource: 'web' }, () => wallet.request('identity', {
      identityChannel: 'phone', identityMasked: projection.masked,
    }));
    if (result?.schema !== 1 || result.source !== 'ecommerce-api' || result.ownerId !== projection.ownerId
      || !Number.isSafeInteger(result.gatewayUserId) || result.gatewayUserId < 1
      || result.identityChannel !== 'phone' || result.identityMasked !== projection.masked) throw new Error('Identity projection not acknowledged');
  };
}

/** Exact phone lookup for the authenticated Go admin, never a public auth API. */
export function createWorkspaceIdentityBridge({ wallet, identity } = {}) {
  const enabled = wallet?.enabled === true && typeof wallet.key === 'string' && wallet.key.length >= 32;
  const expected = enabled ? digest(wallet.key) : undefined;
  return {
    async handle(request, response, url) {
      if (url.pathname !== PATH) return false;
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      if (!enabled) throw new HttpError(404, '资源不存在', 'NOT_FOUND');
      const remote = request.socket?.remoteAddress?.replace(/^::ffff:/, '');
      if (request.headers.origin !== undefined || !request.socket?.encrypted && !['127.0.0.1', '::1'].includes(remote)) throw new HttpError(403, '此接口仅供受信服务使用', 'SERVICE_FORBIDDEN');
      const match = /^Bearer ([^\s]{1,4096})$/.exec(request.headers.authorization || '');
      if (!match || !timingSafeEqual(expected, digest(match[1]))) throw new HttpError(401, '服务凭证无效', 'SERVICE_UNAUTHORIZED');
      if (request.method !== 'POST') throw new HttpError(405, '不支持的请求方式', 'METHOD_NOT_ALLOWED');
      if (url.search || !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) throw invalid();
      const length = request.headers['content-length'];
      if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > 4096)) throw invalid();
      const chunks = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 4096) throw invalid(); chunks.push(chunk); }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw invalid(); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2
        || body.channel !== 'phone' || typeof body.destination !== 'string' || body.destination.length > 254) throw invalid();
      let result;
      try { result = identity.lookupVerifiedPhone(body); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(503, '身份查询暂不可用', 'IDENTITY_LOOKUP_UNAVAILABLE'); }
      if (typeof result?.found !== 'boolean' || result.found && (!owner(result.ownerId) || result.channel !== 'phone' || !maskedPhone(result.masked))) throw new HttpError(503, '身份查询暂不可用', 'IDENTITY_LOOKUP_UNAVAILABLE');
      const output = { schema: 1, source: 'yunshu-workbench', found: result.found,
        ...(result.found ? { ownerId: result.ownerId, channel: 'phone', masked: result.masked } : {}) };
      const bytes = JSON.stringify(output);
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(bytes), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.end(bytes); return true;
    },
  };
}
