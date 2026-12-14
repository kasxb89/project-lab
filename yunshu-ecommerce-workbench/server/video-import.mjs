import { constants } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './providers/media-files.mjs';
import { HttpError } from './validation.mjs';

const execute = promisify(execFile);
export const VIDEO_IMPORT_LIMITS = Object.freeze({ inputBytes: 100 * 1024 * 1024, preparedInputBytes: 200 * 1024 * 1024, outputBytes: 200 * 1024 * 1024, maxDuration: 300, maxSourcePixels: 7680 * 4320, eraseMaxSide: 2048, timeoutMs: 120000 });
const invalid = message => new HttpError(400, message, 'VIDEO_IMPORT_INPUT');
export const isAviSignature = bytes => bytes?.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'AVI ';
const isMp4 = bytes => bytes?.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';

export function eraseVideoDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width * height > VIDEO_IMPORT_LIMITS.maxSourcePixels) throw invalid('视频实际尺寸无效或超过8K像素上限');
  const factor = Math.min(1, VIDEO_IMPORT_LIMITS.eraseMaxSide / Math.max(width, height));
  if (factor === 1) return { width, height, changed: false };
  return { width: Math.max(2, Math.floor(width * factor / 2) * 2), height: Math.max(2, Math.floor(height * factor / 2) * 2), changed: true };
}

function headerInfo(stderr) {
  const line = stderr.split('\n').find(value => /Stream #[^\n]*Video:/.test(value));
  const size = line && /\b(\d{2,5})x(\d{2,5})\b/.exec(line);
  const codec = line && /Video:\s*([^\s,(]+)/.exec(line)?.[1];
  if (!size) throw invalid('文件没有可解码的视频画面');
  let width = Number(size[1]), height = Number(size[2]);
  const rotation = Number(/rotation of (-?[\d.]+) degrees/.exec(stderr)?.[1] || 0);
  if (Math.abs(Math.round(rotation / 90)) % 2 === 1) [width, height] = [height, width];
  const fps = Number(/([\d.]+) fps/.exec(line)?.[1] || 30);
  const duration = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const containerDuration = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : undefined;
  const audioCodec = /Stream #[^\n]*Audio:\s*([^\s,(]+)/.exec(stderr)?.[1];
  if (width < 2 || height < 2 || width * height > VIDEO_IMPORT_LIMITS.maxSourcePixels || !Number.isFinite(fps) || fps <= 0 || fps > 240) throw invalid('视频实际尺寸或帧率超出本地导入上限');
  if (containerDuration !== undefined && (!Number.isFinite(containerDuration) || containerDuration < 1 || containerDuration > VIDEO_IMPORT_LIMITS.maxDuration)) throw invalid('视频实际时长需在1–300秒之间');
  return { width, height, fps, codec, audio: Boolean(audioCodec), audioCodec, containerDuration };
}

async function command(ffmpeg, args, context, { probe = false } = {}) {
  context.signal?.throwIfAborted();
  try {
    return await (context.execute || execute)(ffmpeg, ['-nostdin', '-hide_banner', ...args], { signal: context.signal, timeout: VIDEO_IMPORT_LIMITS.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    context.signal?.throwIfAborted();
    if (probe && error.code === 1 && typeof error.stderr === 'string') return { stdout: '', stderr: error.stderr };
    if (error.killed || error.code === 'ETIMEDOUT') throw new HttpError(504, '视频准备超时，请缩短视频后重试', 'VIDEO_IMPORT_TIMEOUT');
    throw invalid('视频文件无法完整解码或转码失败，请检查源文件');
  }
}

async function inspectPath(ffmpeg, path, context, maxDuration = VIDEO_IMPORT_LIMITS.maxDuration) {
  const { stderr } = await command(ffmpeg, ['-i', path], context, { probe: true });
  const info = headerInfo(stderr);
  if (info.containerDuration > maxDuration) throw invalid('擦除工具支持30秒以内视频，请先裁剪');
  const decoded = await command(ffmpeg, ['-v', 'error', '-i', path, '-map', '0:v:0', '-map', '0:a:0?', '-t', String(maxDuration + 1), '-threads', '2', '-progress', 'pipe:1', '-nostats', '-f', 'null', '-'], context);
  const frames = [...decoded.stdout.matchAll(/^frame=(\d+)/gm)].map(value => Number(value[1]));
  const times = [...decoded.stdout.matchAll(/^out_time_us=(-?\d+)/gm)].map(value => Number(value[1]) / 1000000);
  const duration = Math.max(0, ...times);
  if (decoded.stderr.trim() || !frames.some(value => value > 0) || duration < 1 || duration > maxDuration) throw invalid(`视频无法完整解码，或实际时长不在1–${maxDuration}秒之间`);
  if (info.containerDuration !== undefined && Math.abs(duration - info.containerDuration) > Math.max(.3, 2 / info.fps)) throw invalid('视频容器时长与实际画面或音轨不一致，请修复源文件后上传');
  return { ...info, duration };
}

async function withSnapshot(bytes, suffix, context, work) {
  context.signal?.throwIfAborted();
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > (context.maxInputBytes || VIDEO_IMPORT_LIMITS.inputBytes)) throw invalid('视频文件为空或超过本地大小上限');
  const root = join(context.dataDir, 'outputs'); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'video-import-')); await chmod(directory, 0o700);
  try {
    const path = join(directory, 'source.' + suffix);
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx', signal: context.signal });
    const ffmpeg = await findFfmpeg(context.ffmpegPath);
    return await work({ path, ffmpeg, directory });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function convert(ffmpeg, path, directory, source, target, context) {
  const output = join(directory, 'prepared.mp4');
  await command(ffmpeg, ['-v', 'error', '-n', '-i', path, '-map', '0:v:0', '-map', '0:a:0?', ...(target ? ['-vf', `scale=${target.width}:${target.height}`] : []), '-c:v', 'libx264', '-threads', '2', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-metadata:s:v:0', 'rotate=0', '-movflags', '+faststart', '-fs', String(VIDEO_IMPORT_LIMITS.outputBytes + 1), output], context);
  const file = await stat(output);
  if (!file.isFile() || !file.size || file.size > VIDEO_IMPORT_LIMITS.outputBytes) throw invalid('转换后视频超过200MB，请缩短视频');
  const bytes = await readFile(output, { signal: context.signal });
  if (!isMp4(bytes)) throw invalid('转换后文件不是有效的MP4视频');
  const actual = await inspectPath(ffmpeg, output, context);
  if (actual.codec !== 'h264' || actual.audio !== source.audio || source.audio && actual.audioCodec !== 'aac' || Math.abs(actual.duration - source.duration) > Math.max(.15, 1 / source.fps + .03) || target && (actual.width !== target.width || actual.height !== target.height)) throw invalid('转换后视频画幅、时长或音轨校验失败');
  return { bytes, metadata: { width: actual.width, height: actual.height, duration: actual.duration }, sourceMetadata: { width: source.width, height: source.height, duration: source.duration }, mime: 'video/mp4' };
}

export async function inspectAviVideo(bytes, context) {
  if (!isAviSignature(bytes)) throw new HttpError(415, 'AVI文件签名与实际内容不匹配', 'VIDEO_IMPORT_SIGNATURE');
  return withSnapshot(bytes, 'avi', context, async ({ path, ffmpeg }) => {
    const info = await inspectPath(ffmpeg, path, context);
    return { width: info.width, height: info.height, duration: info.duration };
  });
}

export async function importAviVideo(bytes, context) {
  if (!isAviSignature(bytes)) throw new HttpError(415, 'AVI文件签名与实际内容不匹配', 'VIDEO_IMPORT_SIGNATURE');
  return withSnapshot(bytes, 'avi', context, async ({ path, ffmpeg, directory }) => {
    const source = await inspectPath(ffmpeg, path, context);
    const target = { width: source.width + source.width % 2, height: source.height + source.height % 2 };
    return convert(ffmpeg, path, directory, source, target, context);
  });
}

export async function prepareEraseVideo(asset, context) {
  if (!asset?.mime?.startsWith('video/') || !/^[a-f0-9-]{36}$/.test(asset.id) || asset.archived) throw invalid('请选择当前工作区中未归档的视频');
  let handle;
  try {
    handle = await open(join(context.dataDir, 'assets', asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const file = await handle.stat();
    if (!file.isFile() || !file.size || file.size > VIDEO_IMPORT_LIMITS.preparedInputBytes) throw invalid('视频不是有效普通文件或超过200MB');
    const bytes = await handle.readFile({ signal: context.signal });
    return await withSnapshot(bytes, 'input', { ...context, maxInputBytes: VIDEO_IMPORT_LIMITS.preparedInputBytes }, async ({ path, ffmpeg, directory }) => {
      const source = await inspectPath(ffmpeg, path, context, 30);
      if (source.duration > 30) throw invalid('擦除工具支持30秒以内视频，请先裁剪');
      const target = eraseVideoDimensions(source.width, source.height);
      if (!target.changed) return { changed: false, metadata: { width: source.width, height: source.height, duration: source.duration } };
      return { changed: true, ...await convert(ffmpeg, path, directory, source, target, context) };
    });
  } catch (error) {
    context.signal?.throwIfAborted();
    if (error instanceof HttpError) throw error;
    throw invalid('无法读取当前视频素材，请重新上传');
  } finally { await handle?.close(); }
}
