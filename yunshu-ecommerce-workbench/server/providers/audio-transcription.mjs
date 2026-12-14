import { open, readFile, mkdir, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './media-files.mjs';
import { VisionAnalysisError } from './analysis.mjs';
import { isPrivateWhisperConfigured } from './speech.mjs';

const run = promisify(execFile);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const error = (message, code = 'TRANSCRIPTION_FAILED') => new VisionAnalysisError(message, { code });

/** Extract the original soundtrack locally, then call an injected local ASR.
 * A failure is explicit. Neither fabricated dialogue nor a silent fallback is
 * returned when a soundtrack exists but the ASR service cannot process it.
 */
export class ReferenceAudioTranscriptionClient {
  constructor({ dataDir, speechClient, ffmpegPath, maxDuration = 120, timeoutMs = 180_000, runImpl = run } = {}) {
    if (typeof dataDir !== 'string' || !dataDir.trim() || !Number.isFinite(maxDuration) || maxDuration <= 0 || maxDuration > 3600 || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || typeof runImpl !== 'function') throw error('本地音轨转写配置无效', 'INVALID_INPUT');
    if (speechClient !== undefined && typeof speechClient?.transcribe !== 'function') throw error('本地语音转写客户端无效', 'INVALID_INPUT');
    this.dataDir = dataDir; this.speech = speechClient; this.ffmpegPath = ffmpegPath; this.maxDuration = maxDuration; this.timeoutMs = timeoutMs; this.run = runImpl;
  }
  info() { return { configured: isPrivateWhisperConfigured(this.speech), provider: 'whisper-local', maxDuration: this.maxDuration }; }
  async transcribe({ project, assets, signal } = {}) {
    if (!project || !Array.isArray(assets)) throw error('音轨转写缺少项目素材', 'INVALID_INPUT');
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw error('音轨转写取消信号无效', 'INVALID_INPUT');
    const controller = new AbortController(); let timedOut = false;
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs);
    let temporary; let file;
    const check = () => {
      if (!controller.signal.aborted) return;
      const aborted = error(timedOut ? '本地音轨转写超时，请重试或手动填写对白' : '本地音轨转写已取消', timedOut ? 'TIMEOUT' : 'CANCELLED');
      aborted.name = timedOut ? 'TimeoutError' : 'AbortError'; throw aborted;
    };
    const bounded = promise => {
      check();
      return new Promise((resolve, reject) => {
        const aborted = () => { controller.signal.removeEventListener('abort', aborted); try { check(); } catch (caught) { reject(caught); } };
        controller.signal.addEventListener('abort', aborted, { once: true });
        Promise.resolve(promise).then(value => { controller.signal.removeEventListener('abort', aborted); try { check(); resolve(value); } catch (caught) { reject(caught); } }, caught => { controller.signal.removeEventListener('abort', aborted); reject(caught); });
      });
    };
    try {
      check();
      const reference = assets.find(asset => asset.id === project.referenceId);
      if (!reference || reference.kind !== 'reference' || !UUID.test(reference.id) || !['video/mp4', 'video/quicktime', 'video/webm'].includes(reference.mime) || !Number.isFinite(reference.duration) || reference.duration <= 0 || reference.duration > this.maxDuration) throw error(`音轨转写需为本项目有效视频，当前最长 ${this.maxDuration} 秒`, 'INVALID_INPUT');
      const source = join(this.dataDir, 'assets', reference.id);
      file = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const details = await file.stat();
      if (!details.isFile() || !details.size || details.size > 200 * 1024 * 1024) throw error('音轨转写来源需为不超过 200 MB 的非空普通视频文件', 'INVALID_INPUT');
      await file.close(); file = undefined;
      const ffmpeg = await findFfmpeg(this.ffmpegPath);
      let metadata;
      try { metadata = (await bounded(this.run(ffmpeg, ['-nostdin', '-hide_banner', '-i', source], { signal: controller.signal, timeout: Math.min(this.timeoutMs, 10000), maxBuffer: 1024 * 1024 }))).stderr; }
      catch (caught) { check(); metadata = typeof caught.stderr === 'string' ? caught.stderr : ''; }
      // FFmpeg normally exits nonzero when probing without an output. Require a
      // decoded video stream to distinguish that expected result from failures.
      if (!/Stream #[^\n]*Video:/.test(metadata || '')) throw error('无法检查原片音轨，请核对有效视频与 FFmpeg', 'INVALID_INPUT');
      const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(metadata);
      if (durationMatch) {
        const duration = Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]);
        if (duration > this.maxDuration || Math.abs(duration - reference.duration) > 0.25) throw error('原片实际时长超出转写限制或与素材元数据不一致', 'INVALID_INPUT');
      }
      if (!/Stream #[^\n]*Audio:/.test(metadata)) return { status: 'silent', method: 'no-audio', segments: [] };
      if (!isPrivateWhisperConfigured(this.speech)) throw error('原片含有音轨，但尚未配置本地转写服务；可启动服务后重试或明确选择仅画面分析', 'NOT_CONFIGURED');
      await mkdir(join(this.dataDir, 'outputs'), { recursive: true });
      temporary = join(this.dataDir, 'outputs', `${crypto.randomUUID()}.transcription.wav`);
      await bounded(this.run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-map', '0:a:0', '-vn', '-t', String(Math.min(this.maxDuration, reference.duration)), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', temporary], { signal: controller.signal, timeout: this.timeoutMs, maxBuffer: 1024 * 1024 }));
      const bytes = await readFile(temporary, { signal: controller.signal }); check();
      if (bytes.length <= 44 || bytes.length > 20 * 1024 * 1024 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw error('提取的原片音轨无效或超过本地转写 20 MB 限制');
      const result = await bounded(this.speech.transcribe({ audio: { bytes, mime: 'audio/wav', name: 'reference-audio.wav' }, language: 'zh', signal: controller.signal }));
      if (result?.provider !== 'whisper-local' || !Array.isArray(result.segments) || result.segments.length > 1000) throw error('本地转写返回来源或分段格式无效');
      let previousEnd = 0; let totalChars = 0;
      const segments = result.segments.map(segment => {
        if (!segment || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.start < previousEnd || segment.end <= segment.start || segment.end > reference.duration || typeof segment.text !== 'string' || !segment.text.trim() || segment.text.length > 8000) throw error('本地转写分段时间、文本或范围无效');
        previousEnd = segment.end; totalChars += segment.text.length;
        return { start: segment.start, end: segment.end, text: segment.text.trim() };
      });
      if (totalChars > 60000) throw error('本地转写文本过长');
      return { status: segments.length ? 'transcribed' : 'silent', method: 'whisper-local', segments };
    } catch (caught) {
      check();
      if (caught instanceof VisionAnalysisError) throw caught;
      throw error('本地音轨转写失败，未继续提交视觉模型；请启动转写服务后重试或明确选择仅画面分析');
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', cancel);
      await file?.close().catch(() => {});
      if (temporary) await unlink(temporary).catch(() => {});
    }
  }
}
