import { open, mkdir, writeFile, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { SpeechError } from './speech-errors.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_AUDIO = 20 * 1024 * 1024;
const MAX_RESPONSE = 42 * 1024 * 1024;
const languageNames = new Set(['Auto', 'Chinese', 'English', 'Japanese', 'Korean', 'German', 'French', 'Russian', 'Portuguese', 'Spanish', 'Italian']);
const invalid = message => new SpeechError(message, { code: 'INVALID_INPUT' });
const responseError = message => new SpeechError(message, { code: 'INVALID_RESPONSE' });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkedText(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw invalid(`${label}需为 1–${limit} 字`);
  return value.trim();
}
function checkedId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid('音色 ID 无效');
  return value;
}
function checkedLanguage(value = 'Chinese') {
  if (typeof value !== 'string') throw invalid('配音语言无效');
  const result = value[0]?.toUpperCase() + value.slice(1).toLowerCase();
  if (!languageNames.has(result)) throw invalid('配音语言无效');
  return result;
}
function wavInfo(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 44 || bytes.length > MAX_AUDIO) throw invalid('音频需为不超过 20 MB 的有效 WAV');
  bytes = Buffer.from(bytes);
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw invalid('云端克隆需要经 FFmpeg 转换的 WAV 录音');
  let byteRate = 0; let sampleRate = 0; let dataBytes = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4); const end = offset + 8 + size;
    if (end > bytes.length) throw invalid('WAV 录音数据被截断');
    const type = bytes.toString('ascii', offset, offset + 4);
    if (type === 'fmt ' && size >= 16) { byteRate = bytes.readUInt32LE(offset + 16); sampleRate = bytes.readUInt32LE(offset + 12); }
    if (type === 'data') dataBytes += size;
    offset = end + (size % 2);
  }
  if (!byteRate || !sampleRate || !dataBytes) throw invalid('WAV 录音缺少有效音轨');
  return { duration: dataBytes / byteRate, sampleRate };
}

/**
 * Official MiniMax upload → voice_clone → t2a_v2 → delete_voice protocol.
 * https://platform.minimaxi.com/docs/api-reference/voice-cloning-clone
 * https://platform.minimaxi.com/docs/api-reference/speech-t2a-http
 * This adapter never probes or submits paid requests during construction.
 */
export class MiniMaxSpeechClient {
  #key; #fetch;
  constructor({ baseUrl = 'https://api.minimax.cn', apiKey, model = 'speech-2.8-hd', dataDir, timeoutMs = 180_000, fetchImpl = fetch } = {}) {
    let base; try { base = new URL(baseUrl); } catch { throw invalid('MiniMax 声音地址无效'); }
    if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))) || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw invalid('MiniMax 声音需为 HTTPS 根地址或本机测试地址');
    if (apiKey !== undefined && (typeof apiKey !== 'string' || /[\x00-\x20\x7f]/.test(apiKey))) throw invalid('MiniMax 声音密钥无效');
    if (!/^speech-(?:2\.[68]|0[12])-(?:hd|turbo)$/.test(model)) throw invalid('MiniMax 语音模型无效');
    if (dataDir !== undefined && (typeof dataDir !== 'string' || !dataDir)) throw invalid('MiniMax 音色持久化目录无效');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600_000 || typeof fetchImpl !== 'function') throw invalid('MiniMax 声音请求配置无效');
    this.baseUrl = base.origin; this.#key = apiKey || ''; this.model = model; this.dataDir = dataDir; this.timeoutMs = timeoutMs; this.#fetch = fetchImpl;
  }
  get configured() { return Boolean(this.#key && this.dataDir); }
  info() { return { provider: 'minimax', model: this.model, endpoint: this.baseUrl, configured: this.configured, missing: [!this.#key && 'SPEECH_API_KEY', !this.dataDir && 'SPEECH_DATA_DIR'].filter(Boolean), capabilities: { clone: true, generate: true, delete: true, transcribe: false }, limits: { cloneMinSeconds: 10, cloneMaxSeconds: 300, maxAudioBytes: MAX_AUDIO, maxTextCharacters: 1000 }, paid: true }; }
  async health() {
    if (!this.configured) throw new SpeechError('MiniMax 声音接口尚未配置独立密钥和音色目录', { code: 'NOT_CONFIGURED' });
    // No billable request or misleading vendor availability assertion.
    return { status: 'configured', provider: 'minimax', cloud: true, verified: false, tts: { installed: null, loaded: null, model: this.model }, asr: { supported: false }, capabilities: this.info().capabilities };
  }
  async #request(path, { body, form, signal, numericFileId } = {}) {
    if (!this.configured) throw new SpeechError('MiniMax 声音接口尚未配置独立密钥和音色目录', { code: 'NOT_CONFIGURED' });
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw invalid('声音取消信号无效');
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(this.timeoutMs); const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const headers = { Authorization: `Bearer ${this.#key}` };
    let encoded;
    if (form) encoded = form;
    else {
      headers['Content-Type'] = 'application/json'; encoded = JSON.stringify(body);
      // Preserve the vendor's int64 ID without silently rounding in JavaScript.
      if (numericFileId) encoded = encoded.replace(`"file_id":"${numericFileId}"`, `"file_id":${numericFileId}`);
    }
    try {
      const response = await this.#fetch(`${this.baseUrl}${path}`, { method: 'POST', headers, body: encoded, signal: combined });
      if (Number(response.headers.get('content-length')) > MAX_RESPONSE) { await response.body?.cancel(); throw responseError('MiniMax 声音结果超过保存上限'); }
      const reader = response.body.getReader(); const chunks = []; let length = 0;
      try {
        while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > MAX_RESPONSE) { await reader.cancel(); throw responseError('MiniMax 声音结果超过保存上限'); } chunks.push(Buffer.from(value)); }
      } finally { reader.releaseLock(); }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!response.ok || !object(payload.base_resp) || payload.base_resp.status_code !== 0) throw new SpeechError(`MiniMax 声音请求失败（HTTP ${response.status}，状态 ${Number.isInteger(payload.base_resp?.status_code) ? payload.base_resp.status_code : '未知'}）；请核对上游日志后再重试`, { code: 'UPSTREAM_ERROR', status: response.status });
      combined.throwIfAborted(); return payload;
    } catch (error) {
      if (combined.aborted) throw new SpeechError(timeout.aborted && !signal?.aborted ? '云端声音等待超时；请求可能已经计费，请先核对上游日志' : '已停止等待云端声音；上游请求可能继续执行', { code: timeout.aborted && !signal?.aborted ? 'TIMEOUT' : 'CANCELLED' });
      if (error instanceof SpeechError) throw error;
      throw new SpeechError('MiniMax 声音连接或结果解析失败；请先核对上游日志再重试', { code: 'UNAVAILABLE' });
    }
  }
  #path(id) { return join(this.dataDir, 'speech-minimax', `${checkedId(id)}.json`); }
  async #saved(id) {
    if (!this.dataDir) throw new SpeechError('MiniMax 音色目录未配置', { code: 'NOT_CONFIGURED' });
    let file;
    try {
      file = await open(this.#path(id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = await file.stat(); if (!stat.isFile() || stat.size > 16000) throw responseError('云端音色档案无效');
      const payload = JSON.parse(await file.readFile('utf8'));
      if (payload.id !== id || payload.provider !== 'minimax' || !/^rf[a-f0-9-]{36}$/.test(payload.upstreamVoiceId)) throw responseError('云端音色档案无效');
      return payload;
    } catch (error) { if (error instanceof SpeechError) throw error; throw new SpeechError('云端音色档案不存在，请重新创建', { code: 'VOICE_NOT_FOUND' }); }
    finally { await file?.close(); }
  }
  #public(value) { const { upstreamVoiceId, ...result } = value; return result; }
  async createVoice({ name, reference, referenceText, language = 'Chinese', authorizationConfirmed, signal } = {}) {
    if (authorizationConfirmed !== true) throw invalid('请先确认有权使用参考录音');
    name = checkedText(name, 100, '音色名称'); referenceText = checkedText(referenceText, 2000, '录音逐字稿'); const lang = checkedLanguage(language);
    if (reference?.mime !== 'audio/wav') throw invalid('MiniMax 克隆请先将录音转换为 WAV');
    const details = wavInfo(reference.bytes);
    if (details.duration < 10 || details.duration > 300) throw invalid('MiniMax 克隆录音需为 10 秒–5 分钟');
    const form = new FormData(); form.append('purpose', 'voice_clone'); form.append('file', new Blob([reference.bytes], { type: 'audio/wav' }), 'reference.wav');
    const upload = await this.#request('/v1/files/upload', { form, signal });
    const rawId = upload.file?.file_id;
    if ((typeof rawId !== 'string' || !/^\d{1,20}$/.test(rawId)) && !(Number.isSafeInteger(rawId) && rawId > 0)) throw responseError('MiniMax 上传未返回可安全使用的文件 ID');
    const fileId = String(rawId); const id = crypto.randomUUID(); const upstreamVoiceId = `rf${id}`;
    const body = { file_id: fileId, voice_id: upstreamVoiceId, language_boost: lang === 'Auto' ? 'auto' : lang, need_noise_reduction: false, need_volume_normalization: false, ...(referenceText.length <= 200 ? { text_validation: referenceText, accuracy: 0.7 } : {}) };
    const cloned = await this.#request('/v1/voice_clone', { body, numericFileId: fileId, signal });
    if (cloned.input_sensitive === true) throw new SpeechError('MiniMax 拒绝了此参考录音', { code: 'UPSTREAM_REJECTED' });
    const metadata = { id, upstreamVoiceId, name, provider: 'minimax', model: this.model, language: lang, referenceDuration: details.duration, status: 'ready', method: 'provider-voice-id', createdAt: new Date().toISOString(), unusedExpiryDays: 7 };
    await mkdir(join(this.dataDir, 'speech-minimax'), { recursive: true, mode: 0o700 });
    const path = this.#path(id); const temporary = `${path}.${crypto.randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(metadata), { mode: 0o600 }); await rename(temporary, path); }
    finally { await unlink(temporary).catch(() => {}); }
    return this.#public(metadata);
  }
  async getVoice(id) { return this.#public(await this.#saved(id)); }
  async deleteVoice(id, { signal } = {}) {
    const saved = await this.#saved(id);
    await this.#request('/v1/delete_voice', { body: { voice_type: 'voice_cloning', voice_id: saved.upstreamVoiceId }, signal });
    await unlink(this.#path(id)); return { id, deleted: true };
  }
  async generate({ voiceId, text, language = 'Chinese', signal } = {}) {
    const content = checkedText(text, 1000, '口播文案'); const lang = checkedLanguage(language); const saved = await this.#saved(voiceId);
    const payload = await this.#request('/v1/t2a_v2', { body: { model: this.model, text: content, stream: false, output_format: 'hex', language_boost: lang === 'Auto' ? 'auto' : lang, voice_setting: { voice_id: saved.upstreamVoiceId, speed: 1, vol: 1, pitch: 0 }, audio_setting: { sample_rate: 24000, format: 'wav', channel: 1 } }, signal });
    const hex = payload.data?.audio;
    if (payload.data?.status !== 2 || typeof hex !== 'string' || !hex.length || hex.length % 2 || hex.length > MAX_AUDIO * 2 || !/^[a-f0-9]+$/i.test(hex)) throw responseError('MiniMax 没有返回完成的有效音频');
    const bytes = Buffer.from(hex, 'hex'); let details;
    try { details = wavInfo(bytes); } catch { throw responseError('MiniMax 返回的音频不是有效 WAV'); }
    if (details.duration <= 0 || details.duration > 120) throw responseError('MiniMax 生成音频时长无效或超过 120 秒');
    return { bytes, mime: 'audio/wav', name: `${crypto.randomUUID()}.wav`, sampleRate: details.sampleRate, duration: details.duration, provider: 'minimax', model: this.model, voiceId, usage: { characters: payload.extra_info?.usage_characters } };
  }
  async transcribe() { throw new SpeechError('MiniMax 语音合成适配器不提供视频对白转写，请配置本地 Whisper 或其他 ASR', { code: 'ASR_NOT_CONFIGURED' }); }
}
