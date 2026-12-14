import { createHash } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { isTaskExecution } from './task-queue.mjs';

const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const unavailable = () => new HttpError(503, '电商-api 渠道配置读取失败，已暂停新提交', 'WORKBENCH_CONTROL_UNAVAILABLE');
const pendingChange = () => new HttpError(503, '后台渠道配置已更新，正在等待原任务结束后生效；可继续查询原任务', 'CHANNEL_CONFIGURATION_PENDING');
const identities = {
  'yunshu-internal-gpt-image-2': ['image', 'toapis-images'],
  'deepseek-v4.1-flash': ['text', 'openai-chat-completions'],
  'deepseek-flash': ['text', 'openai-chat-completions'],
  happywan: ['video', 'happywan-videos'],
  'happywan-prime': ['video', 'happywan-videos'],
  'qwen3-tts-flash': ['audio', 'qwen-tts'],
};
export function validateWorkbenchRuntime(value) {
  if (!object(value) || value.schema !== 1 || value.source !== 'ecommerce-api' || !hex(value.revision) || !Array.isArray(value.models) || !Array.isArray(value.channels) || value.channels.length > 100 || value.models.length !== value.channels.length) throw unavailable();
  const c = value.concurrency;
  if (!object(c) || c.schema !== 1 || !hex(c.revision) || !Number.isInteger(c.tasks) || c.tasks < 1 || c.tasks > 16 || !Number.isInteger(c.generation) || c.generation < 1 || c.generation > 16 || !Number.isInteger(c.localMedia) || c.localMedia < 1 || c.localMedia > 4) throw unavailable();
  const expected = createHash('sha256').update(`workbench-concurrency:1:${c.tasks}:${c.generation}:${c.localMedia}`).digest('hex');
  if (expected !== c.revision) throw unavailable();
  const seen = new Set();
  for (const channel of value.channels) {
    const known = identities[channel?.modelId];
    if (!known || seen.has(channel.modelId) || !value.models.includes(channel.modelId) || channel.kind !== known[0] || channel.protocol !== known[1] || !Number.isSafeInteger(channel.channelId) || channel.channelId < 1 || typeof channel.model !== 'string' || !/^[a-zA-Z0-9._:/-]{1,160}$/.test(channel.model) || typeof channel.apiKey !== 'string' || !/^[^\s\x00]{1,4096}$/.test(channel.apiKey)) throw unavailable();
    let base; try { base = new URL(channel.baseUrl); } catch { throw unavailable(); }
    if (base.username || base.password || base.search || base.hash || base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) throw unavailable();
    if (channel.protocol === 'happywan-videos' && (channel.model !== channel.modelId || base.pathname.replace(/\/+$/, '') !== '/api/v1')) throw unavailable();
    if (channel.protocol === 'qwen-tts' && (channel.model !== channel.modelId || base.pathname.replace(/\/+$/, '') !== '/api/v1')) throw unavailable();
    if (channel.kind === 'text' && channel.model !== channel.modelId || channel.kind === 'image' && channel.model !== 'gpt-image-2') throw unavailable();
    seen.add(channel.modelId);
  }
  if (new Set(value.models).size !== seen.size || value.models.some(id => !seen.has(id))) throw unavailable();
  // Hash only after validating, preserving the exact Go field order. The digest
  // contains no retrievable supplier credential and never enters public tasks.
  const channels = value.channels.map(({ modelId, channelId, kind, protocol, baseUrl, model, apiKey }) => ({ modelId, channelId, kind, protocol, baseUrl, model, apiKey }));
  const canonical = JSON.stringify(channels).replace(/[<>&\u2028\u2029]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4,'0')}`);
  if (createHash('sha256').update(canonical).digest('hex') !== value.revision) throw unavailable();
  return { ...value, channels, concurrency: { ...c } };
}

export function applyWorkbenchChannels(config, channels) {
  config.modelRoutes = {};
  for (const name of ['textKey', 'textApiKey', 'analysisKey', 'imageKey', 'imageFallbackKey', 'videoKey', 'speechKey']) config[name] = '';
  config.textModel = ''; config.analysisModel = ''; config.speechModel = ''; config.imageProvider = 'toapis';
  config.speechChannelRequired = true;
  config.speechProvider = 'local-http'; config.speechBaseUrl = config.asrBaseUrl || 'http://127.0.0.1:4191';
  config.speechKey = config.asrKey || '';
  for (const channel of channels) {
    if (channel.kind === 'text') {
      Object.assign(config, { textKey: channel.apiKey, textApiKey: channel.apiKey, textBaseUrl: channel.baseUrl, textModel: channel.modelId, analysisKey: channel.apiKey, analysisBaseUrl: channel.baseUrl, analysisModel: channel.model });
    } else if (channel.kind === 'image') {
      Object.assign(config, { imageBaseUrl: channel.baseUrl, imageKey: channel.apiKey, imageModel: channel.model });
    } else if (channel.kind === 'audio') {
      Object.assign(config, { speechProvider: 'qwen-tts', speechBaseUrl: channel.baseUrl, speechKey: channel.apiKey, speechModel: channel.model });
    } else {
      config.modelRoutes[channel.modelId] = { protocol: channel.protocol, baseUrl: channel.baseUrl, model: channel.model, apiKey: channel.apiKey };
    }
  }
}

/** A private, fail-closed server snapshot. Never spread this object into HTTP JSON. */
export function createWorkbenchRuntimeControl({ wallet, fetchImpl = fetch, now = Date.now, config, apply, applyLimits, busy = () => false } = {}) {
  if (!wallet?.enabled) return undefined;
  const address = new URL(`${wallet.baseUrl.replace(/\/+$/, '')}/runtime-config`);
  if (address.username || address.password || address.search || address.hash || address.protocol !== 'https:' && !(address.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname))) throw new Error('工作台控制面须使用 HTTPS 或本机回环');
  let expires = 0, inflight, current, desired, appliedLimits;
  const secrets = new Set();
  const install = value => {
    if (current?.revision === value.revision) return;
    for (const channel of value.channels) secrets.add(channel.apiKey);
    applyWorkbenchChannels(config, value.channels);
    apply?.(); current = value;
  };
  return {
    async refresh({ force = false } = {}) {
      if (current && isTaskExecution()) return;
      if (!force && expires > now()) { if (desired && !busy()) install(desired); return; }
      if (inflight) return inflight;
      inflight = (async () => {
        try {
          const response = await fetchImpl(address, { headers: { Authorization: `Bearer ${wallet.key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(5000), redirect: 'error' });
          if (!response.ok || Number(response.headers?.get?.('content-length') || 0) > 131072) throw unavailable();
          const body = await response.text(); if (Buffer.byteLength(body) > 131072) throw unavailable();
          const value = validateWorkbenchRuntime(JSON.parse(body));
          applyLimits(value.concurrency); appliedLimits = { ...value.concurrency }; desired = value;
          if (!current || current.revision === value.revision || !busy()) install(value);
          expires = now() + 5000;
        } catch { expires = 0; throw unavailable(); }
        finally { inflight = undefined; }
      })();
      return inflight;
    },
    allows(id) { return current?.models.includes(id) === true; },
    assertFresh() {
      // An already admitted task owns the unchanged private clients until the
      // queue drains. Expiry or an admin edit must not switch its account or
      // interrupt the remaining steps of that original task.
      if (current && isTaskExecution()) return;
      if (!current || expires <= now()) throw unavailable(); if (desired?.revision !== current.revision) throw pendingChange();
    },
    state() { return { applied: appliedLimits && { ...appliedLimits }, channelRevision: current?.revision || '', channelUpdatePending: Boolean(desired && current?.revision !== desired.revision) }; },
    secrets() { return [...secrets]; },
  };
}
