// Operator-only, independent of mainflow-live-guard and its existing ledger.
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';

export const I2I_LIMITS = Object.freeze({ image: 1, text: 2, imageUpload: 1 });
export const I2I_UPLOAD_RETRY_GRANT_ID = 'round3-known-upload-response-fakeip-failure';
const context = 'explicit-i2i-deepseek-acceptance-2026-10-21';
const locks = new Map(), ratios = new Set(['1:1','3:2','2:3','4:3','3:4','5:4','4:5','16:9','9:16','2:1','1:2','21:9','9:21']);
const hash = value => createHash('sha256').update(value).digest('hex');
export class I2ILiveGuardError extends Error {
  constructor(code, message) { super(message); this.name = 'I2ILiveGuardError'; this.code = code; }
}
function deny(code = 'I2I_REQUEST_DENIED', message = '本次验收不允许此请求；没有继续发送上游请求。') { throw new I2ILiveGuardError(code, message); }
function exclusive(path, work) {
  const operation = (locks.get(path) || Promise.resolve()).catch(() => {}).then(work);
  const settled = operation.then(() => {}, () => {}); locks.set(path, settled);
  void settled.then(() => { if (locks.get(path) === settled) locks.delete(path); }); return operation;
}
function publicAddress(address) {
  const type = isIP(address);
  if (type === 4) {
    const [a,b,c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0 || b === 2) || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113 || a >= 224);
  }
  // Public IPv6 global unicast only; reject mapped IPv4 and local/reserved ranges.
  return type === 6 && /^[23][0-9a-f]{0,3}:/i.test(address) && !/^2001:db8:/i.test(address);
}

/** Keep the URL hostname for Host, SNI and certificate verification, but never resolve it again. */
export function fetchI2IPinnedHttps(raw, options = {}, { address, family = isIP(address), requestImpl = httpsRequest, timeoutMs = 30000 } = {}) {
  const url = new URL(raw), host = url.hostname.replace(/^\[|\]$/g, '');
  const method = String(options.method || 'GET').toUpperCase(), sourceHeaders = new Headers(options.headers);
  if (url.protocol !== 'https:' || url.port && url.port !== '443' || url.username || url.password || url.hash || !publicAddress(address) || family !== isIP(address) || !['GET','HEAD'].includes(method) || ['authorization','cookie','proxy-authorization'].some(name => sourceHeaders.has(name))) deny('I2I_PUBLIC_URL_REQUIRED');
  // Anonymous output downloads do not forward arbitrary caller headers or credentials.
  const headers = { Host: url.host, 'Accept-Encoding': 'identity' };
  for (const name of ['accept','range','if-none-match','if-modified-since']) if (sourceHeaders.has(name)) headers[name] = sourceHeaders.get(name);
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  signal.throwIfAborted();
  return new Promise((resolveResponse, reject) => {
    const request = requestImpl(url, {
      method, headers, agent: false, servername: isIP(host) ? undefined : host,
      rejectUnauthorized: true, autoSelectFamily: false, signal,
      lookup(name, lookupOptions, callback) {
        if (name.replace(/^\[|\]$/g, '') !== host) return callback(new Error('Unexpected lookup host'));
        callback(null, lookupOptions?.all ? [{address,family}] : address, family);
      },
    }, response => {
      const status = response.statusCode;
      if (!Number.isInteger(status) || status < 200 || status > 599) { response.destroy(); reject(new Error('Invalid HTTPS response')); return; }
      const empty = method === 'HEAD' || [204,205,304].includes(status);
      if (empty) response.resume();
      resolveResponse(new Response(empty ? null : Readable.toWeb(response), {status,headers:response.headers}));
    });
    request.once('error', reject);
    request.end();
  });
}

/** Public DNS only: bootstrap Cloudflare over a fixed public IP with normal TLS validation. */
export async function resolveI2IPublicDns(host, { signal, requestImpl = httpsRequest } = {}) {
  if (isIP(host)) return [{address:host,family:isIP(host)}];
  if (!/^[a-z0-9.-]{1,253}$/i.test(host)) deny('I2I_PUBLIC_URL_REQUIRED');
  const answers = await Promise.all([1,28].map(async type => {
    const url = new URL('https://cloudflare-dns.com/dns-query');
    url.searchParams.set('name',host); url.searchParams.set('type',String(type));
    const response = await fetchI2IPinnedHttps(url, {headers:{accept:'application/dns-json'},signal}, {address:'1.1.1.1',family:4,requestImpl,timeoutMs:10000});
    let value;
    try { value = response.ok && await smallJson(response); }
    finally { await response.body?.cancel().catch(() => {}); }
    if (!value || value.Status !== 0 || value.TC === true || !Array.isArray(value.Question) || value.Question.length !== 1 || value.Question[0].name?.replace(/\.$/,'').toLowerCase() !== host.replace(/\.$/,'').toLowerCase() || value.Question[0].type !== type || value.Answer !== undefined && !Array.isArray(value.Answer)) deny('I2I_PUBLIC_URL_REQUIRED');
    return (value.Answer || []).filter(item => item.type === type).map(item => ({address:item.data,family:type === 1 ? 4 : 6}));
  }));
  const addresses = answers.flat();
  if (!addresses.length || addresses.some(item => isIP(item.address) !== item.family || !publicAddress(item.address))) deny('I2I_PUBLIC_URL_REQUIRED');
  return addresses;
}

function effectiveLimits(value) { return {...I2I_LIMITS,imageUpload:I2I_LIMITS.imageUpload+(value.uploadGrants?.length || 0)}; }
function urlMatches(item, url) { return typeof url === 'string' && (item.url === url || item.urlHash === hash(url)); }
function urlRecord(url) { return new URL(url).search ? {urlHash:hash(url)} : {url}; }
function checkedLedger(value, binding) {
  if (!value || value.version !== 1 || value.context !== context || !/^[a-f0-9]{64}$/.test(value.binding) || binding !== undefined && value.binding !== binding || JSON.stringify(value.limits) !== JSON.stringify(I2I_LIMITS) || !Array.isArray(value.attempts) || !Array.isArray(value.uploads) || !Array.isArray(value.tasks) || !Array.isArray(value.downloads)) deny('I2I_LEDGER_INVALID', '验收记录无效或服务配置已变更；不会重置额度。');
  if (value.uploadGrants !== undefined && (!Array.isArray(value.uploadGrants) || value.uploadGrants.length > 1 || value.uploadGrants.some(item => item.id !== I2I_UPLOAD_RETRY_GRANT_ID || item.kind !== 'imageUpload' || item.amount !== 1 || typeof item.at !== 'string'))) deny('I2I_LEDGER_INVALID');
  for (const [kind, maximum] of Object.entries(effectiveLimits(value))) if (value.attempts.filter(item => item.kind === kind).length > maximum) deny('I2I_LEDGER_INVALID');
  const validUrl = item => typeof item.url === 'string' || /^[a-f0-9]{64}$/.test(item.urlHash);
  if (value.attempts.some(item => !Object.hasOwn(I2I_LIMITS,item.kind) || typeof item.id !== 'string' || typeof item.at !== 'string' || !/^[a-f0-9]{64}$/.test(item.requestHash)) || value.uploads.some(item => !validUrl(item) || !value.attempts.some(attempt => attempt.id === item.attemptId && attempt.kind === 'imageUpload')) || value.tasks.some(item => !/^[A-Za-z0-9_-]{1,160}$/.test(item.id) || !value.attempts.some(attempt => attempt.id === item.attemptId && attempt.kind === 'image')) || value.downloads.some(item => !validUrl(item) || !value.tasks.some(task => task.id === item.taskId))) deny('I2I_LEDGER_INVALID');
  return value;
}
async function readLedger(path, binding) {
  try { return checkedLedger(JSON.parse(await readFile(path,'utf8')),binding); }
  catch (error) { if (error instanceof I2ILiveGuardError) throw error; deny('I2I_LEDGER_STORAGE', '无法读取验收记录；不会重置额度。'); }
}
async function saveLedger(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'}); await rename(temporary,path); }
  catch { deny('I2I_LEDGER_STORAGE', '验收记录无法持久化；请求已阻止。'); }
  finally { await unlink(temporary).catch(() => {}); }
}

/** Operator only, with the server stopped. Never invoked by guard startup or an HTTP route. */
export async function grantI2IUploadRetry({ledgerPath,grantId} = {}) {
  if (typeof ledgerPath !== 'string' || !ledgerPath || grantId !== I2I_UPLOAD_RETRY_GRANT_ID) deny('I2I_GRANT_DENIED');
  const path = resolve(ledgerPath);
  return exclusive(path,async () => {
    const value = await readLedger(path);
    if (value.uploadGrants?.some(item => item.id === grantId)) return {applied:false,grantId,limits:effectiveLimits(value)};
    const uploads = value.attempts.filter(item => item.kind === 'imageUpload');
    // The original pre-diagnostics ledger has no outcome. Its known failure is confirmed by
    // this operator-only grant; newer ledgers must carry the precise guard rejection.
    if (uploads.length !== 1 || value.attempts.some(item => item.kind === 'image') || value.uploads.length || value.tasks.length || uploads[0].outcome && (uploads[0].outcome.state !== 'guard-rejected' || uploads[0].outcome.code !== 'I2I_PUBLIC_URL_REQUIRED' || uploads[0].outcome.httpStatus !== 200)) deny('I2I_GRANT_DENIED','仅允许为这次已占位但未登记上传响应的失败追加一次上传。');
    value.uploadGrants = [{id:grantId,kind:'imageUpload',amount:1,at:new Date().toISOString(),reason:'operator-confirmed-known-upload-response-fakeip-failure'}];
    await saveLedger(path,value);
    return {applied:true,grantId,limits:effectiveLimits(value)};
  });
}
function provider(value, name, bases) {
  const base = value?.baseUrl?.replace(/\/+$/, '');
  if (!bases.includes(base) || typeof value?.apiKey !== 'string' || !value.apiKey.trim()) deny('I2I_CONFIGURATION', `${name}须使用本轮指定官方地址及服务端凭据。`);
  return { base, key: value.apiKey.trim() };
}
function only(value, fields) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) deny(); }
async function jsonBody(input, options) {
  const raw = options.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 8 * 1024 * 1024) deny();
  try { const value = JSON.parse(raw); if (!value || typeof value !== 'object' || Array.isArray(value)) deny(); return value; } catch { deny(); }
}
async function smallJson(response) {
  const copy = response.clone(); let size = 0; const chunks = [];
  try {
    if (Number(copy.headers.get('content-length')) > 128 * 1024) return;
    for await (const chunk of copy.body || []) { size += chunk.length; if (size > 128 * 1024) return; chunks.push(chunk); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { return; }
  finally { if (copy.body && !copy.body.locked) void copy.body.cancel().catch(() => {}); }
}

/** Single local app instance: createApp's Store lock prevents a second server on this dataDir. */
export async function createI2ILiveGuard({ ledgerPath, image, text, fetchImpl = fetch, lookupImpl = resolveI2IPublicDns, downloadImpl = fetchI2IPinnedHttps } = {}) {
  if (typeof ledgerPath !== 'string' || !ledgerPath || typeof fetchImpl !== 'function' || typeof lookupImpl !== 'function' || typeof downloadImpl !== 'function') deny('I2I_CONFIGURATION', '验收护栏配置无效。');
  const providers = { image: provider(image, '图片', ['https://toapis.cn/v1','https://toapis.com/v1']), text: provider(text, '文字', ['https://api.deepseek.com']) };
  const binding = hash(JSON.stringify(providers)), path = resolve(ledgerPath);
  async function network(input, options, transport = fetchImpl, pin) {
    try { return await transport(input, options, pin); }
    catch { options.signal?.throwIfAborted(); deny('I2I_NETWORK_ERROR','上游网络结果未确认；已有请求占位不会返还，请查询原任务。'); }
  }
  const safeUrl = async (raw, signal) => {
    let url; try { url = new URL(String(raw)); } catch { deny('I2I_PUBLIC_URL_REQUIRED'); }
    if (url.protocol !== 'https:' || url.port && url.port !== '443' || url.username || url.password || url.hash || String(raw).length > 8192 || Object.values(providers).some(item => url.href.includes(item.key) || url.href.includes(encodeURIComponent(item.key)))) deny('I2I_PUBLIC_URL_REQUIRED', '上游地址必须为不含凭据的公网 HTTPS 地址。');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let addresses;
    try { addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookupImpl(host, { all: true, verbatim: true, signal }); } catch { signal?.throwIfAborted(); deny('I2I_PUBLIC_URL_REQUIRED', '上游地址无法确认为公网地址。'); }
    if (!Array.isArray(addresses) || !addresses.length || addresses.some(item => !publicAddress(item.address))) deny('I2I_PUBLIC_URL_REQUIRED', '拒绝本地、私网或保留地址。');
    return {url:url.href,address:addresses[0].address,family:isIP(addresses[0].address)};
  };
  const load = () => readLedger(path,binding), save = value => saveLedger(path,value);
  await exclusive(path,async () => {
    await mkdir(dirname(path),{recursive:true,mode:0o700});
    try { await readFile(path); } catch (error) {
      if (error.code !== 'ENOENT') deny('I2I_LEDGER_STORAGE');
      // A durable sentinel makes deleting only the ledger fail closed on restart.
      try { await writeFile(path+'.initialized',context+'\n',{mode:0o600,flag:'wx'}); } catch { deny('I2I_LEDGER_STORAGE', '已初始化的验收记录缺失；禁止重置额度。'); }
      await save({version:1,context,binding,limits:I2I_LIMITS,monetaryBudgetCny:null,createdAt:new Date().toISOString(),attempts:[],uploads:[],tasks:[],downloads:[]});
    }
    await load();
  });
  async function recordResponse(response, kind, attemptId, taskId, signal) {
    if (!response.ok) return response;
    // Text requests already consumed exactly one durable attempt. Their body
    // has no upload/task URL to register; leave SSE unread for the app decoder.
    if (kind === 'text') return response;
    const payload = await smallJson(response); if (!payload) return response;
    if (kind === 'imageUpload' && payload.success === true) {
      const {url} = await safeUrl(payload.data?.url,signal);
      await exclusive(path,async () => { const value = await load(); if (!value.uploads.some(item => urlMatches(item,url))) value.uploads.push({...urlRecord(url),attemptId}); await save(value); });
    }
    if (kind === 'image' && /^[A-Za-z0-9_-]{1,160}$/.test(payload.id || '')) {
      taskId = payload.id;
      await exclusive(path,async () => { const value = await load(); if (!value.tasks.some(item => item.id === taskId)) value.tasks.push({id:taskId,attemptId}); await save(value); });
    }
    if (taskId && payload.id === taskId && payload.status === 'completed') {
      const output = payload.result?.data?.[0]?.url || payload.url;
      if (output) { const {url} = await safeUrl(output,signal); await exclusive(path,async () => { const value = await load(); if (!value.downloads.some(item => urlMatches(item,url))) value.downloads.push({...urlRecord(url),taskId}); await save(value); }); }
    }
    return response;
  }
  async function outcome(attemptId, state, code, httpStatus) {
    const safeCode = /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'I2I_REQUEST_FAILED';
    await exclusive(path,async () => {
      const value = await load(), attempt = value.attempts.find(item => item.id === attemptId);
      if (!attempt) deny('I2I_LEDGER_INVALID');
      attempt.outcome = {at:new Date().toISOString(),state,code:safeCode,...(Number.isInteger(httpStatus) && httpStatus >= 200 && httpStatus <= 599 ? {httpStatus} : {})};
      await save(value);
    });
  }
  return async function i2iLiveFetch(input, options = {}) {
    let url; try { url = new URL(input instanceof Request ? input.url : String(input)); } catch { deny(); }
    if (url.username || url.password || url.hash || Object.values(providers).some(item => url.href.includes(item.key) || url.href.includes(encodeURIComponent(item.key)))) deny();
    const method = String(options.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(options.headers ?? (input instanceof Request ? input.headers : undefined)), authorization = headers.get('authorization');
    if (headers.has('cookie') || headers.has('proxy-authorization')) deny();
    const signal = options.signal ?? (input instanceof Request ? input.signal : undefined);
    signal?.throwIfAborted();
    if (['GET','HEAD'].includes(method)) {
      const ledger = await load(), prefix = providers.image.base+'/images/generations/';
      const task = url.href.startsWith(prefix) && ledger.tasks.find(item => url.href === prefix+item.id);
      if (task && authorization === `Bearer ${providers.image.key}` && method === 'GET') return recordResponse(await network(input,{...options,method,headers,redirect:'error',signal}),'poll',undefined,task.id,signal);
      if (authorization || !ledger.downloads.some(item => urlMatches(item,url.href))) deny();
      let target = url.href;
      for (let hop = 0; hop <= 4; hop++) {
        const pinned = await safeUrl(target,signal); target = pinned.url; signal?.throwIfAborted();
        const response = await network(target,{...options,method,headers,redirect:'manual',signal},downloadImpl,pinned);
        if (![301,302,303,307,308].includes(response.status)) return response;
        const location = response.headers.get('location'); void response.body?.cancel().catch(() => {});
        if (!location || hop === 4) deny('I2I_REDIRECT_DENIED');
        let next; try { next = new URL(location,target).href; } catch { deny('I2I_REDIRECT_DENIED'); }
        next = (await safeUrl(next,signal)).url;
        await exclusive(path,async () => { const value = await load(), parent = value.downloads.find(item => urlMatches(item,target)); if (!parent) deny(); if (!value.downloads.some(item => urlMatches(item,next))) value.downloads.push({...urlRecord(next),taskId:parent.taskId}); await save(value); });
        target = next;
      }
    }
    if (method !== 'POST' || url.search || !authorization) deny();
    let kind, requestHash, summary;
    if (url.href === providers.image.base+'/uploads/images' && authorization === `Bearer ${providers.image.key}`) {
      const form = options.body ?? (input instanceof Request ? await input.clone().formData() : undefined);
      const file = form instanceof FormData && form.get('file');
      if (!(file instanceof Blob) || form.getAll('file').length !== 1 || [...form.keys()].some(key => key !== 'file') || file.size < 1 || file.size > 10*1024*1024 || !['image/png','image/jpeg','image/webp'].includes(file.type)) deny();
      kind = 'imageUpload'; requestHash = hash(Buffer.from(await file.arrayBuffer())); summary = {bytes:file.size,mime:file.type};
    } else if (url.href === providers.image.base+'/images/generations' && authorization === `Bearer ${providers.image.key}`) {
      const body = await jsonBody(input,options); only(body,['model','prompt','n','size','resolution','response_format','reference_images']);
      const ledger = await load();
      if (body.model !== 'gpt-image-2' || body.n !== 1 || body.resolution !== '1k' || body.response_format !== 'url' || !ratios.has(body.size) || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 32000 || !Array.isArray(body.reference_images) || body.reference_images.length !== 1 || !ledger.uploads.some(item => urlMatches(item,body.reference_images[0]))) deny();
      kind = 'image'; requestHash = hash(JSON.stringify(body)); summary = {model:body.model,n:1,resolution:'1k',referenceImages:1};
    } else if (url.href === providers.text.base+'/chat/completions' && authorization === `Bearer ${providers.text.key}`) {
      const body = await jsonBody(input,options); only(body,['model','messages','max_tokens','stream','stream_options','n','response_format','thinking','temperature']);
      const validStream = typeof body.stream === 'boolean' && (body.stream
        ? body.stream_options?.include_usage === true && Object.keys(body.stream_options).length === 1
        : body.stream_options === undefined);
      if (body.model !== 'deepseek-flash' || !Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 4096 || !validStream || body.n !== undefined && body.n !== 1 || body.thinking?.type !== 'disabled' || Object.keys(body.thinking).length !== 1 || body.response_format !== undefined && (body.response_format?.type !== 'json_object' || Object.keys(body.response_format).length !== 1) || body.temperature !== undefined && (!Number.isFinite(body.temperature) || body.temperature < 0 || body.temperature > 2) || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 30) deny();
      let images = 0, characters = 0;
      for (const message of body.messages) {
        only(message,['role','content']); if (!['system','user','assistant'].includes(message.role)) deny();
        if (typeof message.content === 'string') characters += message.content.length;
        else {
          if (message.role !== 'user' || !Array.isArray(message.content) || !message.content.length) deny();
          for (const part of message.content) {
            if (part?.type === 'text') { only(part,['type','text']); if (typeof part.text !== 'string') deny(); characters += part.text.length; }
            else { only(part,['type','image_url']); only(part.image_url,['url','detail']); if (part.type !== 'image_url' || typeof part.image_url.url !== 'string' || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(part.image_url.url) || ![undefined,'low','high','auto','original'].includes(part.image_url.detail) || ++images > 1) deny(); }
          }
        }
      }
      if (!characters || characters > 150000) deny();
      kind = 'text'; requestHash = hash(JSON.stringify(body)); summary = {model:'deepseek-flash',maxTokens:body.max_tokens,images};
    } else deny();
    let attemptId;
    await exclusive(path,async () => { const value = await load(); if (value.attempts.filter(item => item.kind === kind).length >= effectiveLimits(value)[kind]) deny('I2I_LIMIT_EXHAUSTED','本轮请求次数已占用；只能查询原任务，不能重新创建。'); signal?.throwIfAborted(); attemptId = randomUUID(); value.attempts.push({id:attemptId,at:new Date().toISOString(),kind,requestHash,...summary}); await save(value); });
    // No retry or reservation rollback, even for HTTP rejection/unknown network outcome.
    let response;
    try {
      response = await network(input,{...options,method,headers,redirect:'error',signal});
      const result = await recordResponse(response,kind,attemptId,undefined,signal);
      await outcome(attemptId,'http-response',response.ok ? 'HTTP_OK' : 'UPSTREAM_HTTP_ERROR',response.status);
      return result;
    } catch (error) {
      await outcome(attemptId,response ? 'guard-rejected' : signal?.aborted ? 'aborted' : 'network-error',signal?.aborted ? 'ABORTED' : error.code,response?.status);
      throw error;
    }
  };
}
