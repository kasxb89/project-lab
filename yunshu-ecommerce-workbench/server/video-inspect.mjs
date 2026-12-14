import { constants } from 'node:fs';
import { access, chmod, mkdtemp, open, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { findFfmpeg } from './providers/media-files.mjs';
import { HttpError } from './validation.mjs';

const run = promisify(execFile);
export const VIDEO_INSPECT_LIMITS = Object.freeze({ maximumBytes: 200 * 1024 * 1024, maximumDuration: 300, timeoutMs: 20_000, maximumLogBytes: 1024 * 1024 });
const inputError = () => new HttpError(400, '请选择有效的本地视频素材', 'VIDEO_INSPECT_INPUT');
const invalid = () => new HttpError(415, '视频没有可读取的真实尺寸、时长或帧率', 'VIDEO_INSPECT_INVALID');
const formats = { 'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska', 'video/x-msvideo': 'avi', 'video/avi': 'avi', 'video/msvideo': 'avi' };
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : undefined;
const rate = value => { const [numerator, denominator = '1'] = String(value).split('/'); return positive(Number(numerator) / Number(denominator)); };
function cancelled(signal) { if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('视频信息检查已取消', 'AbortError'); }
function signature(bytes, format) {
  if (format === 'mov') return bytes.toString('ascii', 4, 8) === 'ftyp';
  if (format === 'avi') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'AVI ';
  return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
}

/** Probe a bounded snapshot of assets/<UUID>; never read asset.url or client metadata.
 * The HTTP caller owns the single local-media resource slot. No nested pool job,
 * transcoding, provider request, or generation billing takes place here.
 */
export async function inspectUploadedVideo(asset, { dataDir, ffmpegPath, signal } = {}) {
  cancelled(signal);
  const format = typeof asset?.mime === 'string' && Object.hasOwn(formats, asset.mime) ? formats[asset.mime] : undefined;
  if (!asset || typeof asset.id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(asset.id) || !format || asset.archived || typeof dataDir !== 'string' || !dataDir) throw inputError();
  let source, output, temporary;
  try {
    try {
      source = await open(join(dataDir, 'assets', asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const details = await source.stat();
      if (!details.isFile() || details.size < 16 || details.size > VIDEO_INSPECT_LIMITS.maximumBytes) throw inputError();
      const header = Buffer.alloc(16); await source.read(header, 0, 16, 0);
      if (!signature(header, format)) throw invalid();
      temporary = await mkdtemp(join(tmpdir(), 'yunshu-video-inspect-')); await chmod(temporary, 0o700);
      const snapshot = join(temporary, 'source'); output = await open(snapshot, 'wx', 0o600);
      const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, details.size)); let position = 0;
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
    const ffmpeg = await findFfmpeg(ffmpegPath), sibling = join(dirname(ffmpeg), 'ffprobe'); let ffprobe = 'ffprobe';
    try { await access(sibling, constants.X_OK); ffprobe = sibling; } catch { /* PATH may contain the matching probe. */ }
    const args = ['-v', 'error', '-max_alloc', '67108864', '-protocol_whitelist', 'file,pipe', '-probesize', '10000000', '-analyzeduration', '10000000', '-max_streams', '16', '-f', format,
      ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
      '-show_streams', '-show_format', '-of', 'json', join(temporary, 'source')];
    let raw;
    try {
      const result = await run(ffprobe, args, { signal, timeout: VIDEO_INSPECT_LIMITS.timeoutMs, killSignal: 'SIGKILL', maxBuffer: VIDEO_INSPECT_LIMITS.maximumLogBytes });
      if (result.stderr.trim()) throw invalid(); raw = JSON.parse(result.stdout);
    } catch (error) {
      cancelled(signal);
      if (['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code)) throw new HttpError(503, '本地视频信息检查暂不可用，请检查FFprobe安装', 'VIDEO_INSPECT_UNAVAILABLE');
      if (error.killed || error.code === 'ETIMEDOUT') throw new HttpError(504, '视频信息检查超时，请稍后重试', 'VIDEO_INSPECT_TIMEOUT');
      throw invalid();
    }
    cancelled(signal);
    const stream = raw.streams?.find(value => value.codec_type === 'video' && value.disposition?.attached_pic !== 1);
    let width = positive(stream?.width), height = positive(stream?.height);
    const fps = rate(stream?.avg_frame_rate) || rate(stream?.r_frame_rate), duration = positive(stream?.duration) || positive(raw.format?.duration);
    if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height) || width * height > 7680 * 4320 || !fps || fps > 240 || !duration || duration > VIDEO_INSPECT_LIMITS.maximumDuration) throw invalid();
    const rotation = Number(stream.side_data_list?.find(value => value.rotation !== undefined)?.rotation ?? stream.tags?.rotate ?? 0), quarter = Math.round(rotation / 90);
    if (!Number.isFinite(rotation) || Math.abs(rotation - quarter * 90) > .01) throw invalid();
    if (Math.abs(quarter % 2) === 1) [width, height] = [height, width];
    return { width, height, duration, fps };
  } finally { await Promise.allSettled([source?.close(), output?.close()]); if (temporary) await rm(temporary, { recursive: true, force: true }); }
}
