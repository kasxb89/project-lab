import { constants } from 'node:fs';
import { chmod, mkdtemp, open, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findFfmpeg } from './providers/media-files.mjs';
import { HttpError } from './validation.mjs';

const run = promisify(execFile);
export const AUDIO_INSPECT_LIMITS = Object.freeze({ maximumBytes: 64 * 1024 * 1024, maximumDuration: 300, timeoutMs: 20_000, maximumLogBytes: 1024 * 1024 });
const inputError = () => new HttpError(400, '请选择有效的本地音频素材', 'AUDIO_INSPECT_INPUT');
const invalid = () => new HttpError(415, '音频文件无法完整解码或不包含有效音轨，请重新导入', 'AUDIO_INSPECT_INVALID');
const formats = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/aac': 'aac',
  'audio/mp4': 'mov', 'audio/x-m4a': 'mov', 'audio/webm': 'matroska',
};
function cancelled(signal) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('音频检查已取消', 'AbortError');
}
function signature(bytes, format) {
  if (format === 'wav') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE';
  if (format === 'mp3') return bytes.toString('ascii', 0, 3) === 'ID3' || bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  if (format === 'ogg') return bytes.toString('ascii', 0, 4) === 'OggS';
  if (format === 'aac') return bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
  if (format === 'mov') return bytes.toString('ascii', 4, 8) === 'ftyp';
  return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
}

/** Reads only dataDir/assets/<UUID>. Neither asset.url nor uploaded duration is trusted. */
export async function inspectUploadedAudio(asset, { dataDir, ffmpegPath, signal } = {}) {
  cancelled(signal);
  const format = typeof asset?.mime === 'string' && Object.hasOwn(formats, asset.mime) ? formats[asset.mime] : asset?.kind === 'audio' && asset?.mime === 'video/webm' ? 'matroska' : undefined;
  if (!asset || typeof asset.id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(asset.id) || !format || asset.archived || typeof dataDir !== 'string' || !dataDir) throw inputError();
  let source, output, temporary;
  try {
    try {
      source = await open(join(dataDir, 'assets', asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const details = await source.stat();
      if (!details.isFile() || details.size < 16 || details.size > AUDIO_INSPECT_LIMITS.maximumBytes) throw inputError();
      const header = Buffer.alloc(16); await source.read(header, 0, 16, 0);
      if (!signature(header, format)) throw invalid();
      temporary = await mkdtemp(join(tmpdir(), 'yunshu-audio-inspect-')); await chmod(temporary, 0o700);
      const snapshot = join(temporary, 'source');
      output = await open(snapshot, 'wx', 0o600);
      const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, details.size));
      let position = 0;
      while (position < details.size) {
        cancelled(signal);
        const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, details.size - position), position);
        if (!bytesRead) throw invalid();
        await output.writeFile(buffer.subarray(0, bytesRead)); position += bytesRead;
      }
      const after = await source.stat();
      if (after.size !== details.size || after.mtimeMs !== details.mtimeMs || (await output.stat()).size !== details.size) throw invalid();
      await output.close(); output = undefined; await source.close(); source = undefined;
    } catch (error) { cancelled(signal); if (error instanceof HttpError) throw error; throw inputError(); }
    cancelled(signal);
    const ffmpeg = await findFfmpeg(ffmpegPath);
    const args = ['-nostdin', '-hide_banner', '-v', 'error', '-xerror', '-max_alloc', '67108864',
      '-filter_threads', '1', '-filter_complex_threads', '1', '-threads', '1',
      '-protocol_whitelist', 'file,pipe', '-probesize', '1048576', '-analyzeduration', '5000000', '-max_streams', '16',
      '-err_detect', 'explode', '-f', format,
      ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
      '-i', join(temporary, 'source'), '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', 'aresample=16000,asetpts=N/SR/TB', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-threads', '1',
      '-t', String(AUDIO_INSPECT_LIMITS.maximumDuration + .1), '-progress', 'pipe:1', '-nostats', '-f', 'null', '-'];
    let result;
    try { result = await run(ffmpeg, args, { signal, timeout: AUDIO_INSPECT_LIMITS.timeoutMs, killSignal: 'SIGKILL', maxBuffer: AUDIO_INSPECT_LIMITS.maximumLogBytes }); }
    catch (error) {
      cancelled(signal);
      if (['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code)) throw new HttpError(503, '本地音频检查服务暂不可用，请检查FFmpeg安装', 'AUDIO_INSPECT_UNAVAILABLE');
      if (error.killed || error.code === 'ETIMEDOUT') throw new HttpError(504, '本地音频检查超时，请缩短音频后重试', 'AUDIO_INSPECT_TIMEOUT');
      throw invalid();
    }
    cancelled(signal);
    const values = [...result.stdout.matchAll(/^out_time_us=(-?\d+)$/gm)].map(match => Number(match[1]) / 1_000_000);
    const duration = Math.max(0, ...values);
    if (result.stderr.trim() || !Number.isFinite(duration) || duration <= 0 || !/^progress=end$/m.test(result.stdout)) throw invalid();
    if (duration > AUDIO_INSPECT_LIMITS.maximumDuration) throw new HttpError(400, '音频实际时长不能超过300秒，请先裁剪', 'AUDIO_INSPECT_TOO_LONG');
    return { duration: Math.round(duration * 1_000_000) / 1_000_000 };
  } finally { await Promise.allSettled([source?.close(), output?.close()]); if (temporary) await rm(temporary, { recursive: true, force: true }); }
}
