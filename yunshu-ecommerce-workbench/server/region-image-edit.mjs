import { open, mkdir, writeFile, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { currentOwner } from './tenant-context.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
export const REGION_IMAGE_LIMITS = Object.freeze({ maxSide: 4096, maxPixels: 4096 * 4096, maxFileBytes: 20 * 1024 * 1024 });
const fail = (message, code = 'REGION_EDIT_INVALID', status = 400) => { const error = new Error(message); error.code = code; error.status = status; throw error; };
const owned = value => value && (!value.ownerId || value.ownerId === currentOwner());
const image = asset => owned(asset) && !asset.archived && asset.mime?.startsWith('image/');
const authentic = value => value && (value.composited === true && UUID.test(value.maskId) && UUID.test(value.guideId) || value.composited === false && value.wholeImage === true && !value.maskId && !value.guideId);

// Only server-created task outputs extend a session's attachment provenance.
export function validateRegionEdit(value, { store, assetIds, tool }) {
  if (value === undefined) return undefined;
  if (tool !== 'image' || !value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['sourceId', 'maskId', 'guideId', 'sessionId'].includes(key))) fail('图片精修参数无效');
  const result = {};
  for (const key of ['sourceId', 'maskId', 'guideId', 'sessionId']) if (value[key] !== undefined) { if (typeof value[key] !== 'string' || !UUID.test(value[key])) fail('图片精修引用 ID 无效'); result[key] = value[key]; }
  if (!result.sourceId || Boolean(result.maskId) !== Boolean(result.guideId)) fail('局部精修需要同时提供遮罩与标注图');
  const ids = [result.sourceId, result.maskId, result.guideId].filter(Boolean);
  if (new Set(ids).size !== ids.length || ids.some(id => !assetIds.includes(id) || !image(store.assets.get(id)))) fail('精修原图、遮罩和标注必须是本账户已选择的不同有效图片');
  if (result.maskId && store.assets.get(result.maskId).mime !== 'image/png') fail('局部精修遮罩必须为透明 PNG');
  if (result.sessionId) {
    const record = store.records.get(result.sessionId);
    if (!owned(record) || record.type !== 'agent-session' || record.archived) fail('精修会话不存在', 'REGION_SESSION_NOT_FOUND', 404);
    const roots = new Set();
    for (const run of record.data?.runs || []) {
      for (const id of run.assetIds || []) if (image(store.assets.get(id))) roots.add(id);
      for (const step of run.steps || []) {
        const task = store.creativeJobs.get(step.taskId);
        if (!owned(task) || task.status !== 'succeeded' || !['live', 'local'].includes(task.mode) || task.agentSessionId !== record.id || task.agentRunId !== run.id) continue;
        for (const output of task.outputs || []) { const asset = store.assets.get(output.id); if (image(asset) && asset.taskId === task.id) roots.add(asset.id); }
      }
    }
    const jobs = [...store.creativeJobs.values()].filter(task => owned(task) && task.tool === 'image' && task.status === 'succeeded' && ['live', 'local'].includes(task.mode) && authentic(task.metadata?.regionEdit) && task.metadata.regionEdit.sessionId === record.id && task.assetIds?.includes(task.metadata.regionEdit.sourceId));
    for (let changed = true; changed;) { changed = false; for (const task of jobs) if (roots.has(task.metadata.regionEdit.sourceId)) for (const output of task.outputs || []) { const asset = store.assets.get(output.id); if (image(asset) && asset.taskId === task.id && !roots.has(asset.id)) { roots.add(asset.id); changed = true; } } }
    if (!roots.has(result.sourceId)) fail('精修原图不属于此会话的附件或真实成功产物', 'REGION_SESSION_SOURCE_MISMATCH', 409);
  }
  return result;
}

function run(ffmpeg, args, { signal, input, limit = 72 * 1024 * 1024 } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = []; let size = 0, settled = false;
    const finish = error => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); if (error) reject(error); else resolve(Buffer.concat(chunks)); };
    const abort = () => { child.kill('SIGKILL'); finish(signal.reason || new Error('已取消')); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); const error = new Error('图片精修本地解码超时'); error.code = 'REGION_MEDIA_TIMEOUT'; finish(error); }, 60000);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => { size += chunk.length; if (size > limit) { child.kill('SIGKILL'); const error = new Error('精修图片解码超过容量上限'); error.code = 'REGION_MEDIA_LIMIT'; finish(error); } else chunks.push(chunk); });
    child.stderr.resume(); child.on('error', () => { const error = new Error('无法运行图片精修解码器'); error.code = 'REGION_MEDIA_ERROR'; finish(error); });
    child.on('close', code => { if (code !== 0) { const error = new Error('精修图片不能被完整解码，请重新上传有效图片'); error.code = 'REGION_MEDIA_ERROR'; error.status = 400; finish(error); } else finish(); });
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
}
async function safeRead(path, limit, signal) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)).catch(() => fail('精修图片无法读取', 'REGION_MEDIA_ERROR'));
  try { const stat = await handle.stat(); if (!stat.isFile() || !stat.size || stat.size > limit) fail('每张精修图片必须是小于等于20MiB的普通文件'); const bytes = await handle.readFile({ signal }); if (bytes.length > limit) fail('精修图片超过容量上限'); return bytes; } finally { await handle.close(); }
}
const pngSize = bytes => {
  if (!bytes.subarray(0, 8).equals(PNG) || bytes.length < 33) fail('精修图片解码结果无效');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > REGION_IMAGE_LIMITS.maxSide || height > REGION_IMAGE_LIMITS.maxSide || width * height > REGION_IMAGE_LIMITS.maxPixels) fail('精修图片每边最多4096像素，总像素最多16777216');
  return { width, height };
};
const raster = bytes => bytes.subarray(0, 8).equals(PNG) || bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 || bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' || /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString()) || bytes.subarray(4, 8).toString() === 'ftyp' && /avif|avis/.test(bytes.subarray(8, 32).toString());
function pngAlpha(bytes) {
  if (!bytes.subarray(0, 8).equals(PNG) || bytes.length < 33) return false;
  if ([4, 6].includes(bytes[25])) return true;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset), type = bytes.subarray(offset + 4, offset + 8).toString();
    if (offset + 12 + length > bytes.length || type === 'IEND') return false;
    if (type === 'tRNS' && length > 0) return true;
    offset += 12 + length;
  }
  return false;
}
const decodeArgs = path => ['-protocol_whitelist', 'file,pipe', '-max_pixels', String(REGION_IMAGE_LIMITS.maxPixels), '-i', path, '-frames:v', '1'];

export async function prepareRegionImages({ regionEdit, dataDir, ffmpegPath, signal }) {
  const ffmpeg = await findFfmpeg(ffmpegPath), directory = join(dataDir, 'outputs'), files = [];
  await mkdir(directory, { recursive: true });
  const prepared = { version: 1, ...regionEdit };
  try {
    for (const key of ['sourceId', 'maskId', 'guideId']) {
      if (!regionEdit[key]) continue;
      const bytes = await safeRead(join(dataDir, 'assets', regionEdit[key]), REGION_IMAGE_LIMITS.maxFileBytes, signal);
      if (!raster(bytes)) fail('精修只接受可解码的栅格图片');
      if (key === 'maskId' && !pngAlpha(bytes)) fail('遮罩必须是带透明通道的 PNG');
      const inputName = `${crypto.randomUUID()}.input`, inputPath = join(directory, inputName); files.push(inputName);
      await writeFile(inputPath, bytes, { flag: 'wx', mode: 0o600, signal });
      const decoded = await run(ffmpeg, [...decodeArgs(inputPath), '-pix_fmt', 'rgba', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], { signal });
      const size = pngSize(decoded);
      if (prepared.width && (prepared.width !== size.width || prepared.height !== size.height)) fail('原图、遮罩与标注图实际像素尺寸必须一致');
      Object.assign(prepared, size);
      const name = `${crypto.randomUUID()}.png`; files.push(name); await writeFile(join(directory, name), decoded, { flag: 'wx', mode: 0o600, signal }); prepared[key.replace('Id', 'Name')] = name;
      if (key === 'maskId') {
        const raw = await run(ffmpeg, [...decodeArgs(join(directory, name)), '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], { signal });
        if (raw.length !== size.width * size.height * 4 || !raw.some((value, index) => index % 4 === 3 && value > 0)) fail('请先涂抹需要修改的区域，遮罩不能为空');
      }
      await unlink(inputPath); files.splice(files.indexOf(inputName), 1);
    }
    return prepared;
  } catch (error) { await Promise.all(files.map(name => unlink(join(directory, name)).catch(() => {}))); throw error; }
}
export async function cleanupRegionImages(prepared, dataDir) { await Promise.all(['sourceName', 'maskName', 'guideName'].map(key => prepared?.[key] && unlink(join(dataDir, 'outputs', prepared[key])).catch(() => {}))); }
const preparedPath = (prepared, key, dataDir) => { const name = prepared?.[key]; if (typeof name !== 'string' || !/^[a-f0-9-]{36}\.png$/i.test(name)) fail('缺少已保存的精修原图快照', 'REGION_SNAPSHOT_MISSING', 409); return join(dataDir, 'outputs', name); };
export async function regionReferenceFile(prepared, key, { dataDir, media, signal }) {
  const path = preparedPath(prepared, key, dataDir);
  for (const maximum of [4096, 2048, 1600, 1280]) {
    const bytes = await media.converted({}, 'png', ['-frames:v', '1', '-vf', `scale=w=min(${maximum}\\,iw):h=min(${maximum}\\,ih):force_original_aspect_ratio=decrease,format=rgba`, '-compression_level', '9'], signal, path);
    if (bytes.length && bytes.length <= 10 * 1024 * 1024) return { bytes, mime: 'image/png', name: `${key}.png` };
  }
  fail('精修参考图无法压缩到模型输入上限');
}
export async function compositeRegionImage({ prepared, generated, dataDir, ffmpegPath, signal }) {
  const ffmpeg = await findFfmpeg(ffmpegPath), sourcePath = preparedPath(prepared, 'sourceName', dataDir), maskPath = preparedPath(prepared, 'maskName', dataDir);
  if (!Number.isInteger(prepared.width) || !Number.isInteger(prepared.height) || prepared.width < 1 || prepared.height < 1 || prepared.width > 4096 || prepared.height > 4096) fail('精修快照尺寸无效', 'REGION_SNAPSHOT_MISSING', 409);
  let path;
  if (generated?.bytes instanceof Uint8Array) { path = join(dataDir, 'outputs', `${crypto.randomUUID()}.input`); await writeFile(path, generated.bytes, { flag: 'wx', mode: 0o600, signal }); }
  else { if (!/^[a-f0-9-]{36}\.(png|jpg|jpeg|webp)$/i.test(generated?.name || '')) fail('生成图片缓存无效', 'REGION_RESULT_MISSING', 409); path = join(dataDir, 'outputs', generated.name); }
  try {
    const raw = input => run(ffmpeg, [...decodeArgs(input), '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], { signal });
    const original = await raw(sourcePath), mask = await raw(maskPath);
    const replacement = await run(ffmpeg, [...decodeArgs(path), '-vf', `scale=${prepared.width}:${prepared.height}:flags=lanczos`, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], { signal });
    const length = prepared.width * prepared.height * 4;
    if ([original, mask, replacement].some(bytes => bytes.length !== length)) fail('精修快照解码尺寸已改变', 'REGION_SNAPSHOT_MISSING', 409);
    // Blend decoded RGBA bytes directly: alpha=0 copies the original exactly,
    // without a YUV round trip changing pixels outside the user's selection.
    const combined = Buffer.from(original);
    for (let offset = 0; offset < length; offset += 4) { const alpha = mask[offset + 3] / 255; if (alpha) for (let channel = 0; channel < 4; channel++) combined[offset + channel] = Math.round(original[offset + channel] * (1 - alpha) + replacement[offset + channel] * alpha); }
    const bytes = await run(ffmpeg, ['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${prepared.width}x${prepared.height}`, '-i', 'pipe:0', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'], { signal, input: combined });
    return { bytes, mime: 'image/png', width: prepared.width, height: prepared.height };
  } finally { if (generated?.bytes instanceof Uint8Array) await unlink(path).catch(() => {}); }
}
