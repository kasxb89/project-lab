import { resolve } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { parseModelRoutes } from './provider-catalog.mjs';

/** Server-only model configuration. Callers choose the environment explicitly. */
export function modelProviderConfigFromEnv(env = {}, { root = process.cwd() } = {}) {
  function optionalNumber(name, minimum, maximum, integer = false) {
    const raw = env[name]; if (raw === undefined || raw.trim() === '') return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < minimum || value > maximum || (integer && !Number.isInteger(value))) throw new Error(`${name} 必须为 ${minimum}–${maximum} 之间的${integer ? '整数' : '数值'}`);
    return value;
  }
  function privateKey(name) {
    if (env[name]?.trim()) return env[name].trim();
    const path = env[`${name}_FILE`];
    if (!path) return undefined;
    const absolutePath = resolve(root, path);
    const stat = statSync(absolutePath);
    if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077)) throw new Error(`${name}_FILE 必须为仅当前用户可读的小型凭据文件`);
    return readFileSync(absolutePath, 'utf8').trim();
  }
  return {
    ycapi: { retailOnly: env.YCAPI_RETAIL_ONLY === '1', enabled: env.YCAPI_ENABLED !== '0', baseUrl: env.YCAPI_API_BASE_URL || 'https://ycapi.token6688.com', apiKey: privateKey('YCAPI_API_KEY'), pollMs: optionalNumber('YCAPI_POLL_MS', 1, 60000, true), timeoutMs: optionalNumber('YCAPI_TIMEOUT_MS', 100, 600000, true), maxWaitMs: optionalNumber('YCAPI_MAX_WAIT_MS', 100, 7200000, true) },
    modelRoutes: parseModelRoutes(env.MODEL_ROUTES || '{}'),
    modelReferenceUpload: { baseUrl: env.MODEL_REFERENCE_UPLOAD_URL, apiKey: env.MODEL_REFERENCE_UPLOAD_KEY, timeoutMs: optionalNumber('MODEL_REFERENCE_UPLOAD_TIMEOUT_MS', 1000, 600000, true) },
    imageProvider: env.IMAGE_PROVIDER,
    imageBaseUrl: env.IMAGE_API_BASE_URL,
    imageKey: env.IMAGE_API_KEY,
    imageModel: env.IMAGE_MODEL_ID,
    imageFallbackBaseUrl: env.TOAPIS_IMAGE_API_BASE_URL,
    imageFallbackKey: env.TOAPIS_IMAGE_API_KEY,
    imageFallbackModel: env.TOAPIS_IMAGE_MODEL_ID,
    storyboardImageResolution: env.STORYBOARD_IMAGE_RESOLUTION || '2k',
    storyboardImageQuality: env.STORYBOARD_IMAGE_QUALITY || 'medium',
    videoBaseUrl: env.VIDEO_API_BASE_URL,
    videoKey: env.VIDEO_API_KEY,
    videoModel: env.VIDEO_MODEL_ID,
    analysisBaseUrl: env.ANALYSIS_API_BASE_URL,
    analysisKey: env.ANALYSIS_API_KEY,
    analysisModel: env.ANALYSIS_MODEL_ID,
    analysisProvider: env.ANALYSIS_PROVIDER || 'openai-compatible',
    analysisMaxOutputTokens: optionalNumber('ANALYSIS_MAX_OUTPUT_TOKENS', 256, 32768, true) ?? 4096,
    directorMaxOutputTokens: optionalNumber('DIRECTOR_MAX_OUTPUT_TOKENS', 256, 32768, true),
    analysisFps: optionalNumber('ANALYSIS_VIDEO_FPS', 0.25, 5),
    analysisTimeoutMs: optionalNumber('ANALYSIS_TIMEOUT_MS', 1000, 1800000, true),
    analysisPollMs: optionalNumber('ANALYSIS_POLL_MS', 1, 60000, true),
    textBaseUrl: env.TEXT_API_BASE_URL || env.IMAGE_API_BASE_URL,
    textKey: env.TEXT_API_KEY || env.IMAGE_API_KEY,
    textModel: env.TEXT_MODEL_ID || 'kimi-k2.6',
    ffmpegPath: env.FFMPEG_PATH,
  };
}
