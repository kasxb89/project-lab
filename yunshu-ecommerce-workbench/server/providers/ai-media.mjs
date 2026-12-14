import { constants, existsSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { validateMediaTask } from '../media-processing.mjs';
import { findFfmpeg } from './media-files.mjs';
import { HttpError } from '../validation.mjs';
import { runLocalMedia } from '../media-concurrency.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workerPath = join(root, 'media-ai-service', 'worker.py');
const specifications = {
  quality: { file: 'realesr-general-x4v3.onnx', size: 4866428, sha256: 'a946f7a9397021b9b6b7e71df3d2821b04cc09ff244423b7ca79cb191ce4a00e', name: 'Real-ESRGAN General x4v3', license: 'BSD-3-Clause' },
  erase: { file: 'lama-fp32.onnx', size: 208044816, sha256: '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6', name: 'LaMa FP32', license: 'Apache-2.0' },
};
const labels = { image: '图片', product: '商品', person: '人物', background: '背景', reference: '参考视频', frame: '关键帧' };
const descriptions = {
  quality: 'Real-ESRGAN 本地 AI 清晰修复与超分，可能生成推测细节，未执行 AI 运动插帧。',
  erase: 'LaMa 本地 AI 区域补绘，逐帧擦除所选水印或字幕区域；缺少时序约束，可能出现闪烁。',
};
const errors = {
  MODEL_NOT_READY: '本地 AI 模型未安装，请完成模型安装后重试。',
  MODEL_INTEGRITY_FAILED: '本地 AI 模型校验失败，请重新安装模型。',
  INVALID_MODEL_OUTPUT: '本地 AI 模型输出异常，未保存结果。',
  INVALID_REGIONS: '处理区域需至少 4×4 像素并完整位于画面内。',
  MASK_TOO_LARGE: '擦除区域超过画面的 60%，请缩小区域。',
  INVALID_SOURCE: '素材无法解码为有效图片或视频。',
  SOURCE_TOO_LARGE: '源画面超过本地 AI 的像素上限，请先缩小素材。',
  OUTPUT_TOO_LARGE: '目标画面超过本地 AI 的像素上限，请降低分辨率或调整画幅。',
  SOURCE_TOO_LONG: '视频实际时长或帧率超过本地 AI 上限，请先裁剪。',
  TOO_MANY_FRAMES: '视频总帧数超过本地 AI 上限，请缩短片段或降低帧率。',
  ENCODING_FAILED: 'AI 处理后的视频编码失败，未保存结果。',
  INVALID_ENCODED_OUTPUT: 'AI 视频的实际时长、画幅或音轨验证失败，未保存结果。',
  INFERENCE_FAILED: '本地 AI 推理失败，未返回替代或模拟结果。',
  CANCELLED: '本地 AI 媒体任务已停止。',
};

function settings(config = {}) {
  const bounded = (value, fallback, min, max, integer = false) => Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value)) ? value : fallback;
  return {
    pythonPath: resolve(config.pythonPath || join(root, '.venv-media', 'bin', 'python')),
    modelDir: resolve(config.modelDir || join(root, '.models', 'media-ai')),
    ffmpegPath: config.ffmpegPath,
    timeoutMs: bounded(config.timeoutMs, 7200000, 1000, 86400000, true),
    threads: bounded(config.threads, 2, 1, 4, true),
    eraseMaxSourcePixels: bounded(config.eraseMaxSourcePixels, config.maxSourcePixels === undefined ? 2560 * 1440 : bounded(config.maxSourcePixels, 1920 * 1080, 16, 1920 * 1080, true), 16, 2560 * 1440, true),
    limits: {
      maxDuration: bounded(config.maxDuration, 300, 0.05, 300),
      maxFrames: bounded(config.maxFrames, 18000, 1, 36000, true),
      maxSourcePixels: bounded(config.maxSourcePixels, 1920 * 1080, 16, 1920 * 1080, true),
      maxOutputPixels: bounded(config.maxOutputPixels, 3840 * 2160, 16, 3840 * 2160, true),
      maxBytes: 200 * 1024 * 1024,
    },
  };
}
export function mediaAiLimits(operation, config = {}) {
  const selected = settings(config);
  return { ...selected.limits,
    ...(operation === 'erase' ? { maxSourcePixels: selected.eraseMaxSourcePixels } : {}),
    maxTotalSourcePixels: selected.limits.maxSourcePixels * selected.limits.maxFrames };
}
function regularFile(path, size) {
  try { const value = statSync(path); return value.isFile() && (size === undefined || value.size === size); } catch { return false; }
}

/** A configuration snapshot. Every actual inference additionally verifies model SHA256. */
export function aiMediaInfo(config = {}) {
  const selected = settings(config);
  const runtimeReady = regularFile(selected.pythonPath) && existsSync(workerPath);
  const models = Object.fromEntries(Object.entries(specifications).map(([operation, model]) => [operation, { name: model.name, license: model.license, ready: runtimeReady && regularFile(join(selected.modelDir, model.file), model.size) }]));
  const missing = [...(!runtimeReady ? ['runtime'] : []), ...Object.keys(models).filter(operation => !models[operation].ready)];
  return { provider: 'onnx-cpu', configured: runtimeReady && Object.values(models).every(model => model.ready), models, limits: selected.limits, toolLimits: { quality: mediaAiLimits('quality', config), erase: mediaAiLimits('erase', config) }, missing,
    limitations: { quality: descriptions.quality, erase: descriptions.erase, temporalModel: false, neuralFrameInterpolation: false } };
}

function cancelled() { return new HttpError(499, errors.CANCELLED, 'CANCELLED'); }
function checkSignal(signal) { if (signal?.aborted) throw cancelled(); }
function jobError(code) {
  const value = Object.hasOwn(errors, code) ? code : 'INFERENCE_FAILED';
  return new HttpError(value === 'CANCELLED' ? 499 : ['INVALID_REGIONS', 'MASK_TOO_LARGE', 'INVALID_SOURCE', 'SOURCE_TOO_LARGE', 'OUTPUT_TOO_LARGE', 'SOURCE_TOO_LONG', 'TOO_MANY_FRAMES'].includes(value) ? 400 : 503, errors[value], value);
}

/** Private process protocol; paths and source files never leave this machine. */
async function runWorker(job, selected, signal, onProgress) {
  checkSignal(signal);
  let child;
  try { child = spawn(selected.pythonPath, [workerPath], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', OMP_NUM_THREADS: String(selected.threads) } }); }
  catch { throw jobError('INFERENCE_FAILED'); }
  let pending = '', outputLength = 0, result, failure, stopped = false, lastProgress = 0;
  let progress = Promise.resolve();
  let killTimer;
  const kill = () => {
    if (stopped) return;
    stopped = true;
    const send = name => {
      if (!child.pid) return;
      try { process.platform === 'win32' ? child.kill(name) : process.kill(-child.pid, name); } catch { /* Already finished. */ }
    };
    send('SIGTERM');
    killTimer = setTimeout(() => send('SIGKILL'), 1000);
    killTimer.unref();
  };
  const abort = () => { failure = cancelled(); kill(); };
  const timer = setTimeout(() => { failure = new HttpError(504, '本地 AI 媒体任务超时，请缩短片段后重试。', 'MEDIA_AI_TIMEOUT'); kill(); }, selected.timeoutMs);
  timer.unref();
  signal?.addEventListener('abort', abort, { once: true });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    outputLength += Buffer.byteLength(chunk);
    if (outputLength > 1024 * 1024) { failure ||= jobError('INVALID_MODEL_OUTPUT'); kill(); return; }
    pending += chunk;
    while (pending.includes('\n')) {
      const end = pending.indexOf('\n'), line = pending.slice(0, end); pending = pending.slice(end + 1);
      if (!line) continue;
      let value;
      try { value = JSON.parse(line); } catch { failure ||= jobError('INVALID_MODEL_OUTPUT'); kill(); return; }
      if (value.type === 'progress' && Number.isFinite(value.progress) && value.progress >= lastProgress && value.progress <= 95 && typeof value.message === 'string' && value.message.length <= 200) {
        lastProgress = value.progress;
        progress = progress.then(() => onProgress(value.progress, value.message)).catch(error => { failure ||= error; kill(); });
      } else if (value.type === 'result' && !result && value.result && typeof value.result === 'object') result = value.result;
      else if (value.type === 'error') failure ||= jobError(value.code);
      else { failure ||= jobError('INVALID_MODEL_OUTPUT'); kill(); }
    }
  });
  // Model/runtime diagnostics can include paths. Drain without exposing them.
  child.stderr.resume();
  try {
    const exit = new Promise(resolveExit => { child.once('error', () => resolveExit(null)); child.once('close', code => resolveExit(code)); });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(job));
    const code = await exit;
    await progress;
    checkSignal(signal);
    if (failure) throw failure;
    if (code !== 0 || !result || pending.trim()) throw jobError('INFERENCE_FAILED');
    return result;
  } finally {
    clearTimeout(timer); clearTimeout(killTimer);
    signal?.removeEventListener('abort', abort);
  }
}

function validResult(value, operation, mediaType, limits) {
  const specification = specifications[operation];
  if (value?.method !== 'onnx-cpu' || value.model !== specification.name || value.modelSha256 !== specification.sha256 || value.license !== specification.license ||
    !Number.isInteger(value.width) || !Number.isInteger(value.height) || value.width < 1 || value.height < 1 || value.width * value.height > limits.maxOutputPixels ||
    !Number.isInteger(value.frames) || value.frames < 1 || value.frames > limits.maxFrames || typeof value.audio !== 'boolean' ||
    !Number.isFinite(value.elapsedSeconds) || value.elapsedSeconds < 0 ||
    (mediaType === 'video' ? !Number.isFinite(value.duration) || value.duration <= 0 || value.duration > limits.maxDuration + 0.1 || !Number.isFinite(value.fps) || value.fps <= 0 || value.fps > 120 : value.duration !== null || value.frames !== 1 || value.audio !== false)) throw jobError('INVALID_MODEL_OUTPUT');
  const timings = {};
  for (const key of ['modelLoadSeconds', 'inferenceSeconds', 'processingSeconds']) {
    if (value[key] === undefined) continue;
    if (!Number.isFinite(value[key]) || value[key] < 0 || value[key] > value.elapsedSeconds + 0.01) throw jobError('INVALID_MODEL_OUTPUT');
    timings[key] = value[key];
  }
  const frameCounts = {};
  if (value.inferredFrames !== undefined || value.reusedFrames !== undefined) {
    if (operation !== 'erase' || !Number.isInteger(value.inferredFrames) || value.inferredFrames < 1 || !Number.isInteger(value.reusedFrames) || value.reusedFrames < 0 || value.inferredFrames + value.reusedFrames !== value.frames) throw jobError('INVALID_MODEL_OUTPUT');
    frameCounts.inferredFrames = value.inferredFrames;
    frameCounts.reusedFrames = value.reusedFrames;
  }
  return { width: value.width, height: value.height, frames: value.frames, audio: value.audio, elapsedSeconds: value.elapsedSeconds, ...timings, ...frameCounts,
    ...(mediaType === 'video' ? { duration: value.duration, fps: value.fps, sourceDuration: value.sourceDuration } : {}),
    model: specification.name, modelSha256: specification.sha256, license: specification.license, method: value.method };
}

/** Genuine offline inference; a missing or failed model never falls back to filters. */
export async function executeAiMediaTask(task, { store, dataDir, signal, onProgress = async () => {}, onOutput = async () => {}, config = {}, runImpl = runWorker }) {
  const input = validateMediaTask(task, store);
  if (!Object.hasOwn(specifications, input.tool)) throw new HttpError(400, '本地 AI 媒体仅支持清晰修复和区域擦除。', 'MEDIA_AI_INPUT');
  const selected = settings(config), info = aiMediaInfo(config);
  const limits = mediaAiLimits(input.tool, config);
  if (!info.models[input.tool].ready) throw jobError('MODEL_NOT_READY');
  checkSignal(signal);
  const source = store.assets.get(input.assetIds[0]);
  const mediaType = source.mime.startsWith('video/') ? 'video' : 'image';
  const sourcePath = join(resolve(dataDir), 'assets', source.id);
  let handle;
  try {
    handle = await open(sourcePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const actual = await handle.stat();
    if (!actual.isFile() || !actual.size || actual.size > selected.limits.maxBytes) throw jobError('INVALID_SOURCE');
  } catch (error) { if (error instanceof HttpError) throw error; throw jobError('INVALID_SOURCE'); }
  finally { await handle?.close(); }
  const outputRoot = join(resolve(dataDir), 'outputs');
  await mkdir(outputRoot, { recursive: true });
  const directory = await mkdtemp(join(outputRoot, 'ai-media-'));
  await chmod(directory, 0o700);
  const suffix = mediaType === 'video' ? 'mp4' : 'png';
  const temporary = join(directory, `result.${suffix}`);
  let publishedPath, publishedId;
  try {
    await onProgress(2, '检查本地 AI 媒体任务');
    const ffmpegPath = mediaType === 'video' ? await findFfmpeg(selected.ffmpegPath) : selected.ffmpegPath;
    const raw = await runLocalMedia(() => runImpl({ operation: input.tool, inputPath: sourcePath, outputPath: temporary, mediaType, modelDir: selected.modelDir, ffmpegPath,
      threads: selected.threads, settings: input.settings, limits }, selected, signal, onProgress), { signal });
    const actual = validResult(raw, input.tool, mediaType, limits);
    checkSignal(signal);
    const bytesInfo = await stat(temporary);
    if (!bytesInfo.isFile() || !bytesInfo.size || bytesInfo.size > selected.limits.maxBytes) throw jobError('INVALID_MODEL_OUTPUT');
    const bytes = await readFile(temporary, { signal });
    const png = bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const mp4 = bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
    if (mediaType === 'video' ? !mp4 : !png || bytes.readUInt32BE(16) !== actual.width || bytes.readUInt32BE(20) !== actual.height) throw jobError('INVALID_MODEL_OUTPUT');
    const id = crypto.randomUUID(), kind = mediaType === 'video' ? 'reference' : source.kind;
    const number = Math.max(0, ...[...store.assets.values()].filter(asset => asset.kind === kind).map(asset => Number(asset.alias?.match(/(\d+)$/)?.[1]) || 0)) + 1;
    const output = { id, kind, mime: mediaType === 'video' ? 'video/mp4' : 'image/png', name: `ai-${input.tool}-${source.name.replace(/\.[^.]+$/, '')}.${suffix}`,
      size: bytes.length, createdAt: new Date().toISOString(), url: `/api/assets/${id}/file`, alias: `@${labels[kind] || '素材'}${number}`, source: 'generated',
      width: actual.width, height: actual.height, ...(mediaType === 'video' ? { duration: actual.duration } : {}),
      processing: { tool: input.tool, taskId: task.id, method: 'onnx-local', sourceAssetIds: input.assetIds, label: descriptions[input.tool], model: actual.model, modelSha256: actual.modelSha256 } };
    publishedPath = join(resolve(dataDir), 'assets', id);
    await writeFile(publishedPath, bytes, { mode: 0o600, flag: 'wx' });
    checkSignal(signal);
    store.assets.set(id, output); publishedId = id;
    await store.persist();
    await onOutput(output);
    await onProgress(98, '本地 AI 处理完成，已保存真实结果');
    return { outputs: [output], mode: 'local', executionMode: 'local', label: descriptions[input.tool], summary: descriptions[input.tool],
      metadata: { provider: 'onnx-cpu', neural: true, tool: input.tool, ...actual, temporalModel: false, neuralFrameInterpolation: false,
        ...(input.tool==='quality'?{version:'professional',category:input.settings.category,denoise:input.settings.denoise,sharpen:input.settings.sharpen,qualityProfile:raw.qualityProfile}:{}),
        limitations: descriptions[input.tool], sourceAssetIds: input.assetIds } };
  } catch (error) {
    if (publishedId) { store.assets.delete(publishedId); await store.persist().catch(() => {}); }
    if (publishedPath) await rm(publishedPath, { force: true }).catch(() => {});
    checkSignal(signal);
    throw error;
  } finally { await rm(directory, { recursive: true, force: true }); }
}
