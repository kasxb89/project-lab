import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

// These are operator-imposed request limits, not a provider price quote or a
// claim that the user approved a particular monetary budget.
export const SELF_IMPOSED_LIMITS = Object.freeze({ image: 1, video: 1, text: 6, imageUpload: 14, videoUpload: 6 });
const requestContext = 'user-requested-provider-connection-and-mainflow-run-2026-10-21';
const locks = new Map();
const imageRatios = new Set(['1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '2:1', '1:2', '21:9', '9:21']);
const videoRatios = new Set(['16:9', '9:16', '4:3', '3:4', '1:1', '21:9']);
const localOrigin = 'http://127.0.0.1:4191';

export class MainflowLiveGuardError extends Error {
  constructor(code, message) { super(message); this.name = 'MainflowLiveGuardError'; this.code = code; }
}
function reject(code = 'MAINFLOW_REQUEST_DENIED', message = '本次主流程验收不允许此请求；没有发送上游请求。') { throw new MainflowLiveGuardError(code, message); }
function exclusive(path, work) {
  const operation = (locks.get(path) || Promise.resolve()).catch(() => {}).then(work);
  const settled = operation.then(() => {}, () => {}); locks.set(path, settled);
  void settled.then(() => { if (locks.get(path) === settled) locks.delete(path); });
  return operation;
}
function provider(value, name) {
  let url;
  try { url = new URL(value?.baseUrl); } catch { reject('MAINFLOW_CONFIGURATION', `${name} 服务地址无效。`); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || typeof value.apiKey !== 'string' || !value.apiKey.trim()) reject('MAINFLOW_CONFIGURATION', `${name} 须配置 HTTPS 服务地址及服务端凭据。`);
  return { base: url.href.replace(/\/+$/, ''), origin: url.origin, key: value.apiKey.trim() };
}
function checkedLedger(value) {
  if (!value || value.version !== 1 || value.requestContext !== requestContext || JSON.stringify(value.selfImposedLimits) !== JSON.stringify(SELF_IMPOSED_LIMITS) || !Array.isArray(value.attempts)) reject('MAINFLOW_LEDGER_INVALID', '主流程限额记录无效；不会重置记录或发送请求。');
  const counts = {};
  for (const item of value.attempts) {
    if (!item || !Object.hasOwn(SELF_IMPOSED_LIMITS, item.kind) || typeof item.id !== 'string' || typeof item.at !== 'string') reject('MAINFLOW_LEDGER_INVALID', '主流程请求占位记录无效。');
    counts[item.kind] = (counts[item.kind] || 0) + 1;
    if (counts[item.kind] > SELF_IMPOSED_LIMITS[item.kind]) reject('MAINFLOW_LEDGER_INVALID', '主流程占位记录超过限额，需人工核对。');
  }
  return value;
}
async function save(path, ledger) {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(ledger, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); await rename(temporary, path); }
  catch { reject('MAINFLOW_LEDGER_STORAGE', '主流程限额无法持久化；没有发送请求。'); }
  finally { await unlink(temporary).catch(() => {}); }
}
async function load(path) {
  try { return checkedLedger(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) { if (error instanceof MainflowLiveGuardError) throw error; reject('MAINFLOW_LEDGER_STORAGE', '无法读取主流程限额记录；不会重置记录。'); }
}
async function jsonBody(input, options) {
  const raw = options.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 64 * 1024 * 1024) reject();
  let body; try { body = JSON.parse(raw); } catch { reject(); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) reject();
  return body;
}
function only(body, fields) { if (Object.keys(body).some(key => !fields.includes(key))) reject(); }
function checkImage(body) {
  only(body, ['model', 'prompt', 'n', 'size', 'resolution', 'response_format', 'reference_images']);
  if (body.model !== 'gpt-image-2' || body.n !== 1 || body.resolution !== '1k' || body.response_format !== 'url' || !imageRatios.has(body.size) || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 32000 || body.reference_images !== undefined && (!Array.isArray(body.reference_images) || body.reference_images.length > 14 || body.reference_images.some(url => typeof url !== 'string' || !url.startsWith('https://')))) reject();
  return { model: body.model, n: 1, resolution: '1k', referenceImages: body.reference_images?.length || 0 };
}
function checkVideo(body) {
  only(body, ['model', 'content', 'resolution', 'duration', 'ratio', 'fast_mode', 'context_ir_enabled']);
  if (body.model !== 'MiniMax-H3' || body.duration !== 4 || body.resolution !== '480p' || body.fast_mode !== false || body.context_ir_enabled !== false || body.ratio !== undefined && !videoRatios.has(body.ratio) || !Array.isArray(body.content) || !body.content.length) reject();
  const counts = { text: 0, image_url: 0, video_url: 0, audio_url: 0 };
  for (const item of body.content) {
    if (!item || !Object.hasOwn(counts, item.type)) reject();
    counts[item.type]++;
    if (item.type === 'text') { if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > 10000) reject(); }
    else if (typeof item[item.type]?.url !== 'string' || !/^(https:\/\/|data:|mm_file:\/\/)/.test(item[item.type].url)) reject();
  }
  if (!counts.text || counts.image_url > 9 || counts.video_url > 3 || counts.audio_url > 3 || counts.audio_url && !counts.image_url && !counts.video_url) reject();
  return { model: body.model, duration: 4, resolution: '480p', references: { images: counts.image_url, videos: counts.video_url, audio: counts.audio_url } };
}
function checkText(body) {
  only(body, ['model', 'messages', 'max_tokens', 'stream', 'n', 'response_format', 'thinking', 'temperature']);
  if (body.model !== 'kimi-k2.6' || !Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 4096 || body.stream !== undefined && body.stream !== false || body.n !== undefined && body.n !== 1 || !Array.isArray(body.messages) || !body.messages.length || body.thinking !== undefined && body.thinking?.type !== 'disabled') reject();
  return { model: body.model, maxTokens: body.max_tokens };
}
async function checkUpload(input, options, kind) {
  const form = options.body ?? (input instanceof Request ? await input.clone().formData() : undefined);
  if (!(form instanceof FormData) || form.getAll('file').length !== 1 || !(form.get('file') instanceof Blob)) reject();
  const file = form.get('file'), image = kind === 'imageUpload';
  if (!file.size || file.size > (image ? 10 : 50) * 1024 * 1024 || [...form.keys()].some(key => !['file', ...(image ? [] : ['purpose'])].includes(key)) || !image && (form.getAll('purpose').length !== 1 || form.get('purpose') !== 'video_generation_input')) reject();
  return { bytes: file.size };
}

/** One local server instance; its Store lock also prevents parallel servers on this dataDir. */
export async function createMainflowLiveGuard({ ledgerPath, image, video, text = image, analysis = text, fetchImpl = fetch } = {}) {
  if (typeof ledgerPath !== 'string' || !ledgerPath.trim() || typeof fetchImpl !== 'function') reject('MAINFLOW_CONFIGURATION', '主流程限额路径或 HTTP 实现无效。');
  const providers = { image: provider(image, '图片'), video: provider(video, '视频'), text: provider(text, '文本'), analysis: provider(analysis, '分析') };
  const path = resolve(ledgerPath);
  await exclusive(path, async () => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    try { await readFile(path); } catch (error) {
      if (error.code !== 'ENOENT') reject('MAINFLOW_LEDGER_STORAGE', '无法读取主流程限额记录。');
      await save(path, { version: 1, requestContext, selfImposedLimits: SELF_IMPOSED_LIMITS, monetaryBudgetCny: null, createdAt: new Date().toISOString(), attempts: [] });
    }
    await load(path);
  });
  return async function mainflowLiveFetch(input, options = {}) {
    let url; try { url = new URL(input instanceof Request ? input.url : String(input)); } catch { reject(); }
    if (url.username || url.password || url.hash) reject();
    if (Object.values(providers).some(item => url.href.includes(item.key) || url.href.includes(encodeURIComponent(item.key)))) reject('MAINFLOW_AUTH_TARGET', '服务端凭据不能出现在请求地址中。');
    const method = String(options.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(options.headers ?? (input instanceof Request ? input.headers : undefined));
    const authorization = headers.get('authorization');
    const services = Object.values(providers).filter(item => url.origin === item.origin && (url.href === item.base || url.href.startsWith(item.base + '/') || url.href.startsWith(item.base + '?')));
    if (url.origin === localOrigin) {
      if (authorization && Object.values(providers).some(item => authorization.includes(item.key))) reject('MAINFLOW_AUTH_TARGET', '远端凭据不能发送给本地声音服务。');
      if (!['GET', 'POST', 'DELETE'].includes(method) || !/^\/(?:health|v1\/(?:voices(?:\/[a-zA-Z0-9_-]+)?|speech|transcriptions))$/.test(url.pathname) || url.search) reject();
      return fetchImpl(input, { ...options, redirect: 'error' });
    }
    if (authorization && !services.some(item => authorization === `Bearer ${item.key}`)) reject('MAINFLOW_AUTH_TARGET', '禁止向非对应服务地址发送 Authorization。');
    if (['GET', 'HEAD'].includes(method)) {
      if (url.protocol !== 'https:' || authorization && !services.length || headers.has('cookie') || headers.has('proxy-authorization')) reject();
      // Public output URLs can redirect to a CDN. No credentials are attached;
      // authenticated polls never follow a redirect, even on the same origin.
      return fetchImpl(input, authorization ? { ...options, redirect: 'error' } : options);
    }
    if (method !== 'POST' || url.search || !authorization || headers.has('cookie') || headers.has('proxy-authorization')) reject();
    const match = (name, suffix) => url.href === providers[name].base + suffix && authorization === `Bearer ${providers[name].key}`;
    let kind, summary;
    if (match('image', '/images/generations')) { kind = 'image'; summary = checkImage(await jsonBody(input, options)); }
    else if (match('video', '/v2/video_generation')) { kind = 'video'; summary = checkVideo(await jsonBody(input, options)); }
    else if (match('text', '/chat/completions') || match('analysis', '/chat/completions')) { kind = 'text'; summary = checkText(await jsonBody(input, options)); }
    else if (match('image', '/uploads/images')) { kind = 'imageUpload'; summary = await checkUpload(input, options, kind); }
    else if (match('video', '/v1/files/upload')) { kind = 'videoUpload'; summary = await checkUpload(input, options, kind); }
    else reject();
    const signal = options.signal ?? (input instanceof Request ? input.signal : undefined);
    await exclusive(path, async () => {
      const ledger = await load(path);
      if (ledger.attempts.filter(item => item.kind === kind).length >= SELF_IMPOSED_LIMITS[kind]) reject('MAINFLOW_LIMIT_EXHAUSTED', '本次主流程请求次数已占用；请查询已提交任务，不能重新创建。');
      signal?.throwIfAborted();
      ledger.attempts.push({ id: crypto.randomUUID(), at: new Date().toISOString(), kind, path: url.pathname, ...summary });
      await save(path, ledger);
    });
    // Never roll back a reservation after the network boundary, including a
    // rejection or unreadable response. Restarting this server keeps the ledger.
    return fetchImpl(input, { ...options, redirect: 'error' });
  };
}
