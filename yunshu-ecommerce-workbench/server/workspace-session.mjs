import { createHash, createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { LOCAL_OWNER } from './tenant-context.mjs';

const hash = value => createHash('sha256').update(value).digest();
export function createWorkspaceSession({ tokens = [], anonymousOwnerId = LOCAL_OWNER, secret, secureCookie = false, allowedOrigins = [] } = {}) {
  if (!Array.isArray(tokens) || tokens.some(entry => !entry || typeof entry.token !== 'string' || entry.token.length < 24 || !/^[a-zA-Z0-9_-]{1,80}$/.test(entry.ownerId))) throw new Error('WORKSPACE_TOKENS 须为 [{ownerId, token}]；token 至少 24 字符，工作区 ID 只能含字母、数字、下划线和连字符');
  if (typeof anonymousOwnerId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(anonymousOwnerId) || (tokens.length && anonymousOwnerId !== LOCAL_OWNER)) throw new Error('匿名工作区 ID 无效，或与受控工作区配置冲突');
  if (tokens.length && (typeof secret !== 'string' || secret.length < 32)) throw new Error('受控部署须配置至少 32 字符的 WORKSPACE_SESSION_SECRET');
  if (new Set(tokens.map(item=>item.token)).size !== tokens.length) throw new Error('工作区 token 不能重复');
  const signingSecret = secret || randomBytes(32).toString('hex');
  const entries = tokens.map(entry => ({ ownerId:entry.ownerId, digest:hash(entry.token) }));
  const origins = new Set(allowedOrigins.map(value => new URL(value).origin));
  function tokenOwner(token) { const digest = hash(token); return entries.find(entry => timingSafeEqual(entry.digest,digest))?.ownerId; }
  function signature(value) { return createHmac('sha256',signingSecret).update(value).digest('base64url'); }
  function cookieOwner(request) {
    const cookie = request.headers.cookie?.split(';').map(item=>item.trim()).find(item=>item.startsWith('workspace_session='))?.slice(18);
    if (!cookie || cookie.length > 1024) return undefined;
    const [payload, signed] = cookie.split('.'); if (!payload || !signed) return undefined;
    const expected = Buffer.from(signature(payload)), received = Buffer.from(signed);
    if (received.length !== expected.length || !timingSafeEqual(expected,received)) return undefined;
    try { const value = JSON.parse(Buffer.from(payload,'base64url').toString()); return value.expires > Date.now() && entries.some(entry=>entry.ownerId===value.ownerId) ? value.ownerId : undefined; } catch { return undefined; }
  }
  return {
    enabled:entries.length > 0,
    checkOrigin(request) {
      if (!request.headers.origin) return;
      let origin; try { origin = new URL(request.headers.origin); } catch { throw new HttpError(403,'不允许此来源'); }
      const local = ['127.0.0.1','localhost','[::1]'].includes(origin.hostname) && ['http:','https:'].includes(origin.protocol);
      if (!origins.has(origin.origin) && !(origins.size===0 && local)) throw new HttpError(403,'不允许此来源');
    },
    authenticate(request) {
      if (!entries.length) return anonymousOwnerId;
      const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization || '');
      const ownerId = bearer ? tokenOwner(bearer[1]) : cookieOwner(request);
      if (!ownerId) throw new HttpError(401,'请先连接已授权的工作区','WORKSPACE_AUTH_REQUIRED');
      return ownerId;
    },
    async handle(request,response,path,method,{ readJson,json }) {
      if(path !== '/api/session') return false;
      if(method === 'POST') {
        if(!entries.length) { json(response,{ownerId:anonymousOwnerId,authentication:'local'}); return true; }
        const body = await readJson(request), ownerId = typeof body.token==='string' && tokenOwner(body.token);
        if(!ownerId) throw new HttpError(401,'工作区凭证无效','WORKSPACE_AUTH_REQUIRED');
        const payload = Buffer.from(JSON.stringify({ownerId,expires:Date.now()+24*60*60*1000})).toString('base64url');
        response.setHeader('Set-Cookie',`workspace_session=${payload}.${signature(payload)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${secureCookie?'; Secure':''}`);
        json(response,{ownerId,authentication:'workspace'}); return true;
      }
      if(method === 'DELETE') { response.setHeader('Set-Cookie',`workspace_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookie?'; Secure':''}`); json(response,{status:'disconnected'}); return true; }
      if(method === 'GET') { json(response,{ownerId:this.authenticate(request),authentication:entries.length?'workspace':'local'}); return true; }
      throw new HttpError(405,'不支持的请求方式');
    },
  };
}
