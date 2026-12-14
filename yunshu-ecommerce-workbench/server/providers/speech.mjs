import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { SpeechError } from './speech-errors.mjs';
import { MiniMaxSpeechClient } from './speech-minimax.mjs';
import { QwenSpeechClient } from './speech-qwen.mjs';
import { runLocalMedia } from '../media-concurrency.mjs';
export { SpeechError } from './speech-errors.mjs';
export { MiniMaxSpeechClient } from './speech-minimax.mjs';
export { QwenSpeechClient } from './speech-qwen.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_AUDIO = 20 * 1024 * 1024;
const MAX_RESPONSE = 29 * 1024 * 1024;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const languageNames = new Set(['auto', 'chinese', 'english', 'japanese', 'korean', 'german', 'french', 'russian', 'portuguese', 'spanish', 'italian']);
const audioMimes = new Set(['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/webm', 'video/webm', 'video/mp4', 'audio/ogg', 'audio/flac']);

const invalid = message => new SpeechError(message, { code: 'INVALID_INPUT' });
const responseError = message => new SpeechError(message, { code: 'INVALID_RESPONSE' });

function text(value, maximum, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw invalid(`${label}需为 1–${maximum} 字`);
  return value.trim();
}
function voiceId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid('音色 ID 无效');
  return value;
}
function language(value = 'Chinese') {
  if (typeof value !== 'string' || !languageNames.has(value.toLowerCase())) throw invalid('语音语言无效');
  return value;
}
function encodeAudio(value) {
  if (!object(value) || !(value.bytes instanceof Uint8Array) || !value.bytes.length || value.bytes.length > MAX_AUDIO) throw invalid('参考录音需为不超过 20 MB 的有效字节');
  const mime = typeof value.mime === 'string' ? value.mime.toLowerCase().split(';')[0].trim() : '';
  if (!audioMimes.has(mime)) throw invalid('参考录音格式不受支持');
  return { data: Buffer.from(value.bytes).toString('base64'), mime, name: text(value.name || 'reference.wav', 200, '录音名称') };
}
function decodeBase64(value) {
  if (typeof value !== 'string' || !value || value.length > Math.ceil(MAX_AUDIO / 3) * 4 || value.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw responseError('声音服务返回了无效音频编码');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > MAX_AUDIO || bytes.toString('base64') !== value) throw responseError('声音服务音频编码或大小无效');
  return bytes;
}
function voiceOutput(value) {
  if (!object(value) || typeof value.id !== 'string' || !UUID.test(value.id) || value.provider !== 'qwen-local' || typeof value.model !== 'string' || !value.model || typeof value.name !== 'string' || !value.name || value.status !== 'ready' || !Number.isFinite(value.referenceDuration) || value.referenceDuration < 3 || value.referenceDuration > 30.01) throw responseError('声音服务音色档案无效');
  // Do not forward untrusted service properties, transcripts, or internal paths.
  return { id: value.id, name: value.name, provider: value.provider, model: value.model, status: value.status, language: value.language, referenceDuration: value.referenceDuration, createdAt: value.createdAt, method: value.method || 'reference-audio-and-transcript' };
}

/** Private worker adapter: no retries, no mock fallback, credentials stay in Node. */
export class LocalSpeechClient {
  #key; #fetch; #tokenFile;
  constructor({ baseUrl = 'http://127.0.0.1:4191', apiKey, tokenFile, timeoutMs = 600_000, fetchImpl = fetch } = {}) {
    let base;
    try { base = new URL(baseUrl); } catch { throw invalid('声音服务地址无效'); }
    const privateIp = isIP(base.hostname) === 4 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(base.hostname);
    const local = ['127.0.0.1', 'localhost', '[::1]', 'voice-worker'].includes(base.hostname) || base.hostname.endsWith('.internal') || privateIp;
    if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw invalid('声音服务需为 HTTPS 或本机/私网 HTTP 根地址，不能含凭据或查询参数');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 1_800_000 || typeof fetchImpl !== 'function') throw invalid('声音服务超时或请求配置无效');
    if (apiKey !== undefined && (typeof apiKey !== 'string' || /[\x00-\x1f\x7f]/.test(apiKey))) throw invalid('声音服务凭据格式无效');
    if (tokenFile !== undefined && (typeof tokenFile !== 'string' || !tokenFile)) throw invalid('声音服务凭据文件配置无效');
    this.baseUrl = base.origin; this.#key = typeof apiKey === 'string' ? apiKey.trim() : ''; this.#tokenFile = tokenFile;
    this.timeoutMs = timeoutMs; this.#fetch = fetchImpl;
  }
  get configured() { return Boolean(this.#key || this.#tokenFile); }
  info() {
    return { provider: 'qwen-local', configured: this.configured, endpoint: this.baseUrl, authConfigured: this.configured, asr: { provider: 'whisper-local', protocol: 'private-whisper-http', configured: this.configured }, limits: { maxAudioBytes: MAX_AUDIO, cloneMinSeconds: 3, cloneMaxSeconds: 30, maxTextCharacters: 1000, transcriptionMaxSeconds: 120 }, missing: this.configured ? [] : ['VOICE_SERVICE_TOKEN or VOICE_SERVICE_TOKEN_FILE'] };
  }
  async transcriptionIdentity() {
    let credential; try { credential = await this.#credential(); } catch { credential = 'unavailable'; }
    return { provider: 'whisper-local', fingerprint: createHash('sha256').update(JSON.stringify({ protocol: 'private-whisper-http', baseUrl: this.baseUrl, credential })).digest('hex') };
  }
  async #credential() {
    if (this.#key) return this.#key;
    if (!this.#tokenFile) throw new SpeechError('本地声音服务尚未配置内部凭据', { code: 'NOT_CONFIGURED' });
    let handle;
    try {
      handle = await open(this.#tokenFile, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || !stat.size || stat.size > 1024) throw new Error('Invalid credential file');
      const key = (await handle.readFile('utf8')).trim();
      if (key.length < 24 || /[\x00-\x20\x7f]/.test(key)) throw new Error('Invalid credential');
      return key;
    } catch { throw new SpeechError('本地声音服务尚未启动或内部凭据不可读，请先运行声音服务', { code: 'NOT_CONFIGURED' }); }
    finally { await handle?.close(); }
  }
  async #request(path, { method = 'GET', body, signal } = {}) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw invalid('声音服务取消信号无效');
    signal?.throwIfAborted();
    const key = await this.#credential();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await this.#fetch(`${this.baseUrl}${path}`, { method, headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: combined });
      if (!response || typeof response.ok !== 'boolean') throw responseError('声音服务 HTTP 响应无效');
      if (Number(response.headers?.get('content-length')) > MAX_RESPONSE) { await response.body?.cancel(); throw responseError('声音服务响应超过上限'); }
      let payload;
      if (response.body?.getReader) {
        const reader = response.body.getReader(); const chunks = []; let length = 0;
        try {
          while (true) {
            const item = await reader.read(); if (item.done) break;
            length += item.value.length;
            if (length > MAX_RESPONSE) { await reader.cancel(); throw responseError('声音服务响应超过上限'); }
            chunks.push(Buffer.from(item.value));
          }
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } finally { reader.releaseLock(); }
      } else payload = await response.json();
      if (!response.ok) {
        const code = typeof payload?.error?.code === 'string' && /^[A-Z_]{1,50}$/.test(payload.error.code) ? payload.error.code : 'UPSTREAM_ERROR';
        const messages = { UNAUTHORIZED: '声音服务内部凭据不匹配，请检查配置', BUSY: '声音服务任务队列已满，请稍后重试', VOICE_NOT_FOUND: '此音色在声音服务中不存在，请重新创建', INVALID_DURATION: '克隆录音需为 3–30 秒，转写音频需不超过 120 秒', SILENT_AUDIO: '录音没有可辨认的声音，请重新录制', INVALID_AUDIO: '录音无法解码或没有有效音轨', AUTHORIZATION_REQUIRED: '请确认你有权使用参考录音', ASR_NOT_CONFIGURED: '当前声音服务没有配置本地转写模型', DEPENDENCY_MISSING: '声音服务缺少必要依赖，请检查 FFmpeg 和模型安装' };
        throw new SpeechError(messages[code] || `声音服务处理失败（HTTP ${response.status}）`, { code, status: response.status });
      }
      combined.throwIfAborted();
      return payload;
    } catch (error) {
      if (combined.aborted) {
        const timedOut = timeout.aborted && !signal?.aborted;
        throw new SpeechError(timedOut ? '声音生成等待超时；服务端可能仍在生成，请确认结果后再重试' : '已停止等待声音任务；服务端可能仍在生成', { code: timedOut ? 'TIMEOUT' : 'CANCELLED' });
      }
      if (error instanceof SpeechError) throw error;
      throw new SpeechError('无法连接本地声音服务或返回内容无效，请检查服务是否运行', { code: 'UNAVAILABLE' });
    }
  }
  async health({ signal } = {}) {
    const payload = await this.#request('/health', { signal });
    if (!object(payload) || payload.status !== 'ok' || payload.provider !== 'qwen-local' || !object(payload.tts) || !object(payload.asr)) throw responseError('声音服务健康响应无效');
    return { status: payload.status, provider: payload.provider, backend: payload.backend, tts: payload.tts, asr: payload.asr, activeOrQueued: payload.activeOrQueued, limits: payload.limits };
  }
  async createVoice({ name, reference, referenceText, language: lang = 'Chinese', authorizationConfirmed, signal } = {}) {
    if (authorizationConfirmed !== true) throw invalid('请先确认有权使用参考录音');
    return voiceOutput(await this.#request('/v1/voices', { method: 'POST', body: { name: text(name, 100, '音色名称'), reference: encodeAudio(reference), referenceText: text(referenceText, 2000, '录音逐字稿'), language: language(lang), authorizationConfirmed: true }, signal }));
  }
  async getVoice(id, { signal } = {}) { return voiceOutput(await this.#request(`/v1/voices/${voiceId(id)}`, { signal })); }
  async deleteVoice(id, { signal } = {}) {
    const payload = await this.#request(`/v1/voices/${voiceId(id)}`, { method: 'DELETE', signal });
    if (!object(payload) || payload.deleted !== true || payload.id !== id) throw responseError('声音服务删除响应无效');
    return { deleted: true, id };
  }
  async generate({ voiceId: id, text: content, language: lang = 'Chinese', signal } = {}) {
    const checkedId = voiceId(id);
    const payload = await this.#request('/v1/speech', { method: 'POST', body: { voiceId: checkedId, text: text(content, 1000, '口播文案'), language: language(lang) }, signal });
    if (!object(payload) || payload.provider !== 'qwen-local' || payload.voiceId !== checkedId || payload.audio?.mime !== 'audio/wav' || !Number.isFinite(payload.sampleRate) || payload.sampleRate < 16000 || payload.sampleRate > 96000 || !Number.isFinite(payload.duration) || payload.duration <= 0 || payload.duration > 180 || typeof payload.model !== 'string' || !payload.model) throw responseError('声音服务生成响应无效');
    const bytes = decodeBase64(payload.audio.data);
    if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw responseError('声音服务结果不是有效的 WAV 文件');
    const metrics = object(payload.metrics) ? Object.fromEntries(['elapsedSeconds', 'peakMemoryMB'].filter(key => Number.isFinite(payload.metrics[key]) && payload.metrics[key] >= 0).map(key => [key, payload.metrics[key]])) : undefined;
    return { bytes, mime: 'audio/wav', name: `${typeof payload.id === 'string' && UUID.test(payload.id) ? payload.id : crypto.randomUUID()}.wav`, sampleRate: payload.sampleRate, duration: payload.duration, provider: payload.provider, model: payload.model, voiceId: checkedId, metrics };
  }
  async transcribe({ audio, language: lang = 'zh', signal } = {}) {
    if (lang !== null && !['zh', 'en', 'ja', 'ko', 'de', 'fr', 'ru', 'pt', 'es', 'it'].includes(lang)) throw invalid('转写语言无效');
    const transcribe = () => this.#request('/v1/transcriptions', { method: 'POST', body: { audio: encodeAudio(audio), language: lang }, signal });
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(this.baseUrl).hostname);
    const payload = await (local ? runLocalMedia(transcribe, { signal }) : transcribe());
    if (!object(payload) || payload.provider !== 'whisper-local' || typeof payload.text !== 'string' || payload.text.length > 60000 || !Number.isFinite(payload.duration) || payload.duration <= 0 || payload.duration > 120.01 || !Array.isArray(payload.segments) || payload.segments.length > 1000 || typeof payload.model !== 'string' || !payload.model) throw responseError('本地转写结果无效');
    let previousEnd = 0;
    const segments = payload.segments.map(value => {
      if (!object(value) || !Number.isFinite(value.start) || !Number.isFinite(value.end) || value.start < previousEnd || value.end <= value.start || value.end > payload.duration + 0.001 || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 8000) throw responseError('本地转写分段时间或文本无效');
      previousEnd = value.end;
      return { start: value.start, end: value.end, text: value.text.trim() };
    });
    return { text: payload.text, language: payload.language, segments, duration: payload.duration, provider: payload.provider, model: payload.model };
  }
}

/** Synthesis and recognition have independent credentials and availability. */
class SpeechWithLocalRecognition {
  constructor(synthesis, recognition) { this.synthesis = synthesis; this.recognition = recognition; }
  info() { const asr = this.recognition.info().asr; return { ...this.synthesis.info(), asr, capabilities: { ...this.synthesis.info().capabilities, transcribe: asr.configured } }; }
  async health({ signal } = {}) {
    const tts = await this.synthesis.health({ signal });
    let asr; try { asr = (await this.recognition.health({ signal })).asr; } catch { asr = { supported: false, installed: false, error: 'ASR_UNAVAILABLE' }; }
    return { ...tts, asr, capabilities: this.info().capabilities };
  }
  selectVoice(input) { return this.synthesis.selectVoice(input); }
  createVoice(input) { return this.synthesis.createVoice(input); }
  getVoice(...input) { return this.synthesis.getVoice(...input); }
  deleteVoice(...input) { return this.synthesis.deleteVoice(...input); }
  generate(input) { return this.synthesis.generate(input); }
  transcribe(input) { return this.recognition.transcribe(input); }
  transcriptionIdentity() { return this.recognition.transcriptionIdentity(); }
}

export function isPrivateWhisperConfigured(client) {
  const info = client?.info?.(), asr = info?.asr;
  return asr?.provider === 'whisper-local' && asr.protocol === 'private-whisper-http' && asr.configured === true && typeof client.transcribe === 'function';
}

export function createSpeechClient({ provider = 'local', asr, ...options } = {}) {
  if (['local', 'local-http', 'qwen-local'].includes(provider)) return new LocalSpeechClient(options);
  if (provider === 'minimax') return new MiniMaxSpeechClient(options);
  if (provider === 'qwen-tts') return new SpeechWithLocalRecognition(new QwenSpeechClient(options), new LocalSpeechClient({ ...asr, fetchImpl: options.fetchImpl }));
  throw new SpeechError('此声音供应商尚未接入；请使用本地 Qwen 声音服务', { code: 'NOT_CONFIGURED' });
}
