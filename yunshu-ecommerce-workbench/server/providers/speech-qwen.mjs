import { isIP } from 'node:net';
import { SpeechError } from './speech-errors.mjs';

const MAX_AUDIO = 20 * 1024 * 1024;
const languages = new Set(['Auto', 'Chinese', 'English', 'German', 'Italian', 'Portuguese', 'Spanish', 'Japanese', 'Korean', 'French', 'Russian']);
const presets = [
  { id: 'Cherry', name: '芊悦', description: '阳光自然女声' },
  { id: 'Serena', name: '苏瑶', description: '温柔女声' },
  { id: 'Ethan', name: '晨煦', description: '阳光温暖男声' },
];
const invalid = message => new SpeechError(message, { code: 'INVALID_INPUT' });
const malformed = message => new SpeechError(message, { code: 'INVALID_RESPONSE' });
function checkedLanguage(value = 'Chinese') {
  if (typeof value !== 'string') throw invalid('配音语言无效');
  const result = value[0]?.toUpperCase() + value.slice(1).toLowerCase();
  if (!languages.has(result)) throw invalid('配音语言无效');
  return result;
}
async function bytesOf(response, maximum, signal) {
  if (!response?.body || Number(response.headers.get('content-length')) > maximum) { await response?.body?.cancel(); throw malformed('声音结果为空或超过上限'); }
  const parts = []; let length = 0;
  try {
    for await (const part of response.body) {
      signal.throwIfAborted(); length += part.length;
      if (length > maximum) throw malformed('声音结果超过保存上限');
      parts.push(part);
    }
  } catch (error) { await response.body.cancel().catch(() => {}); throw error; }
  return Buffer.concat(parts);
}
function normalizeQwenWav(bytes) {
  // Confirmed Qwen streaming WAV: a 44-byte PCM header with this exact pair
  // of unknown-length placeholders. The HTTP body is already fully bounded
  // and finish_reason is stop. Only describe the PCM samples actually received;
  // never allocate, pad or invent audio from the placeholder lengths.
  if (bytes.length < 44 || bytes.length > MAX_AUDIO || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw malformed('声音服务没有返回完整 WAV');
  if (bytes.readUInt32LE(4) !== 0x7fffffbf || bytes.toString('ascii', 36, 40) !== 'data' || bytes.readUInt32LE(40) !== 0x7fffff9b) return bytes;
  const pcmBytes = bytes.length - 44;
  if (bytes.toString('ascii', 12, 16) !== 'fmt ' || bytes.readUInt32LE(16) !== 16 || bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 || bytes.readUInt32LE(24) !== 24000 || bytes.readUInt32LE(28) !== 48000 || bytes.readUInt16LE(32) !== 2 || bytes.readUInt16LE(34) !== 16 || pcmBytes <= 0 || pcmBytes % 2 !== 0 || pcmBytes / 48000 > 120) throw malformed('千问流式 WAV 的真实 PCM 格式、采样帧或时长无效');
  const normalized = Buffer.from(bytes);
  normalized.writeUInt32LE(normalized.length - 8, 4);
  normalized.writeUInt32LE(pcmBytes, 40);
  return normalized;
}
function wavInfo(bytes) {
  if (bytes.length < 44 || bytes.length > MAX_AUDIO || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw malformed('声音服务没有返回完整 WAV');
  let rate, byteRate, data = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4), end = offset + 8 + size;
    if (end > bytes.length) throw malformed('声音 WAV 数据被截断');
    const type = bytes.toString('ascii', offset, offset + 4);
    if (type === 'fmt ' && size >= 16) { rate = bytes.readUInt32LE(offset + 12); byteRate = bytes.readUInt32LE(offset + 16); }
    if (type === 'data') data += size;
    offset = end + size % 2;
  }
  const duration = data / byteRate;
  if (!Number.isFinite(rate) || rate < 16000 || rate > 96000 || !Number.isFinite(duration) || duration <= 0 || duration > 120) throw malformed('声音 WAV 的采样率或时长无效');
  return { sampleRate: rate, duration };
}

/** Official non-streaming Qwen-TTS protocol, using only the configured provider.
 * https://help.aliyun.com/zh/model-studio/qwen-tts-api
 * Preset voices are not cloned voices. No paid probe, retries or local fallback.
 */
export class QwenSpeechClient {
  #key; #fetch; #verified = false;
  constructor({ baseUrl, apiKey, model = 'qwen3-tts-flash', timeoutMs = 180000, fetchImpl = fetch } = {}) {
    let url; try { url = new URL(baseUrl); } catch { throw invalid('千问语音接口地址无效'); }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (!(url.protocol === 'https:' || url.protocol === 'http:' && loopback) || url.username || url.password || url.search || url.hash || !['', '/', '/api/v1', '/api/v1/', '/compatible-mode/v1', '/compatible-mode/v1/'].includes(url.pathname)) throw invalid('千问语音须使用 HTTPS 服务根地址或原生 /api/v1 接口');
    if (typeof apiKey !== 'string' || !apiKey.trim() || /[\x00-\x20\x7f]/.test(apiKey)) throw invalid('千问语音凭据无效');
    if (!/^qwen3-tts-flash(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) throw invalid('千问语音模型未实现此 HTTP 协议');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 600000 || typeof fetchImpl !== 'function') throw invalid('千问语音请求配置无效');
    this.baseUrl = url.origin + '/api/v1'; this.model = model; this.timeoutMs = timeoutMs; this.#key = apiKey.trim(); this.#fetch = fetchImpl;
  }
  get configured() { return Boolean(this.#key); }
  info() { return { provider: 'qwen-tts', model: this.model, configured: this.configured, paid: true, cloud: true, verified: this.#verified, capabilities: { synthesis: true, generate: true, voiceCloning: false, clone: false, presetVoices: true, delete: true, transcribe: false }, voices: structuredClone(presets), limits: { maxTextCharacters: 600, maxAudioBytes: MAX_AUDIO } }; }
  async health() { return { status: 'configured', provider: 'qwen-tts', cloud: true, verified: this.#verified, tts: { supported: true, installed: null, loaded: null, model: this.model, verified: this.#verified, voiceCloning: false }, asr: { supported: false }, capabilities: this.info().capabilities }; }
  selectVoice({ presetVoiceId, name, language = 'Chinese' } = {}) {
    const preset = presets.find(voice => voice.id === presetVoiceId);
    if (!preset) throw invalid('请选择服务支持的系统音色');
    return { id: preset.id, name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : preset.name, provider: 'qwen-tts', model: this.model, language: checkedLanguage(language), method: 'system-voice', status: 'ready', createdAt: new Date().toISOString() };
  }
  async createVoice() { throw new SpeechError('当前千问模型支持系统音色，未接入个人音色克隆', { code: 'VOICE_CLONING_UNAVAILABLE' }); }
  async getVoice(id) { return this.selectVoice({ presetVoiceId: id }); }
  async deleteVoice(id) { this.selectVoice({ presetVoiceId: id }); return { id, deleted: true }; }
  async generate({ voiceId, text, language = 'Chinese', signal } = {}) {
    this.selectVoice({ presetVoiceId: voiceId });
    if (typeof text !== 'string' || !text.trim() || Array.from(text.trim()).length > 600) throw invalid('口播文案需为 1–600 字');
    const content = text.trim(), lang = checkedLanguage(language);
    signal?.throwIfAborted();
    const combined = AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)].filter(Boolean));
    let confirmedUsage;
    try {
      const response = await this.#fetch(this.baseUrl + '/services/aigc/multimodal-generation/generation', { method: 'POST', headers: { Authorization: `Bearer ${this.#key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: this.model, input: { text: content, voice: voiceId, language_type: lang } }), redirect: 'error', signal: combined });
      if (!response.ok) { await response.body?.cancel(); throw new SpeechError(`千问声音调用失败（HTTP ${response.status}），请核对渠道与原调用记录`, { code: 'UPSTREAM_ERROR', status: response.status }); }
      let payload; try { payload = JSON.parse((await bytesOf(response, 29 * 1024 * 1024, combined)).toString('utf8')); } catch (error) { if (error instanceof SpeechError) throw error; throw malformed('千问声音返回内容无效'); }
      if (payload.code || payload.status_code !== undefined && payload.status_code !== 200 || payload.output?.finish_reason !== 'stop') throw malformed('千问声音未返回完成状态，请核对原请求');
      const characters = payload.usage?.characters;
      if (!Number.isInteger(characters) || characters <= 0 || characters > 1200) throw malformed('千问声音未返回有效的真实计费字符用量，请核对原请求');
      confirmedUsage = { characters, provider: 'qwen-tts', model: this.model, ...(typeof payload.request_id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(payload.request_id) && !payload.request_id.includes(this.#key) ? { requestId: payload.request_id } : {}) };
      const audio = payload.output.audio; let bytes;
      if (audio?.data) {
        if (typeof audio.data !== 'string' || audio.data.length > Math.ceil(MAX_AUDIO / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio.data)) throw malformed('千问声音音频编码无效');
        bytes = Buffer.from(audio.data, 'base64'); if (bytes.toString('base64') !== audio.data) throw malformed('千问声音音频编码无效');
      } else {
        let url; try { url = new URL(audio?.url); } catch { throw malformed('千问声音未返回有效音频地址'); }
        // The provider returns signed OSS URLs. Never forward the channel key,
        // follow redirects or allow an upstream response to target private hosts.
        const host = url.hostname.toLowerCase(), trusted = host.endsWith('.aliyuncs.com') || host === new URL(this.baseUrl).hostname || host.endsWith('.qianwenaiapi.com');
        if (url.protocol === 'http:' && host.endsWith('.aliyuncs.com')) url.protocol = 'https:';
        if (url.protocol !== 'https:' || !trusted || isIP(host) || !host.includes('.') || url.username || url.password || url.hash || url.href.includes(this.#key)) throw malformed('千问声音输出不属于已配置服务的公开媒体地址');
        const result = await this.#fetch(url.href, { method: 'GET', redirect: 'error', signal: combined });
        if (!result.ok) { await result.body?.cancel(); throw malformed('千问声音已生成，但音频下载失败，请核对原调用记录'); }
        bytes = await bytesOf(result, MAX_AUDIO, combined);
      }
      bytes = normalizeQwenWav(bytes);
      const details = wavInfo(bytes); this.#verified = true;
      return { bytes, mime: 'audio/wav', name: `${crypto.randomUUID()}.wav`, ...details, provider: 'qwen-tts', model: this.model, voiceId, usage: { characters }, ...(typeof payload.request_id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(payload.request_id) && !payload.request_id.includes(this.#key) ? { requestId: payload.request_id } : {}) };
    } catch (error) {
      let failure;
      if (combined.aborted) failure = new SpeechError(signal?.aborted ? '已停止等待云端配音；上游可能仍在生成，请核对原调用' : '云端配音等待超时；上游可能已计费，请核对原调用', { code: signal?.aborted ? 'CANCELLED' : 'TIMEOUT' });
      else failure = error instanceof SpeechError ? error : new SpeechError('千问语音连接或结果读取失败；请核对原调用，系统未重复提交', { code: 'UNAVAILABLE' });
      if (confirmedUsage) failure.speechUsage = confirmedUsage;
      throw failure;
    }
  }
}
