import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelProviderConfigFromEnv } from './provider-environment.mjs';

const fields = ['ycapi', 'modelRoutes', 'modelReferenceUpload', 'imageProvider', 'imageBaseUrl', 'imageKey', 'imageModel', 'imageFallbackBaseUrl', 'imageFallbackKey', 'imageFallbackModel', 'storyboardImageResolution', 'storyboardImageQuality', 'videoBaseUrl', 'videoKey', 'videoModel', 'analysisBaseUrl', 'analysisKey', 'analysisModel', 'analysisProvider', 'analysisMaxOutputTokens', 'directorMaxOutputTokens', 'analysisFps', 'analysisTimeoutMs', 'analysisPollMs', 'textBaseUrl', 'textKey', 'textModel', 'ffmpegPath'];

test('共享模型配置保留原入口默认值，且只包含模型字段', () => {
  const config = modelProviderConfigFromEnv();
  assert.deepEqual(Object.keys(config), fields);
  assert.deepEqual(config.ycapi, { retailOnly: false, enabled: true, baseUrl: 'https://ycapi.token6688.com', apiKey: undefined, pollMs: undefined, timeoutMs: undefined, maxWaitMs: undefined });
  assert.deepEqual(config.modelRoutes, {});
  assert.deepEqual(config.modelReferenceUpload, { baseUrl: undefined, apiKey: undefined, timeoutMs: undefined });
  assert.equal(config.storyboardImageResolution, '2k');
  assert.equal(config.storyboardImageQuality, 'medium');
  assert.equal(config.analysisProvider, 'openai-compatible');
  assert.equal(config.analysisMaxOutputTokens, 4096);
  assert.equal(config.textModel, 'kimi-k2.6');
  assert(fields.filter(name => !['ycapi', 'modelRoutes', 'modelReferenceUpload', 'storyboardImageResolution', 'storyboardImageQuality', 'analysisProvider', 'analysisMaxOutputTokens', 'textModel'].includes(name)).every(name => config[name] === undefined));
});

test('已有模型环境字段完整映射，保留独立YCAPI开关和文案配置', () => {
  const route = { protocol: 'openai-images', baseUrl: 'https://fixture.invalid/v1', apiKey: 'route-test-only', model: 'fixture-image' };
  const env = {
    YCAPI_ENABLED: '0', YCAPI_API_BASE_URL: 'https://ycapi.fixture.invalid', YCAPI_API_KEY: ' ycapi-test-only \n', YCAPI_POLL_MS: '2', YCAPI_TIMEOUT_MS: '500', YCAPI_MAX_WAIT_MS: '900',
    MODEL_ROUTES: JSON.stringify({ 'lc-image-2.5-pro': route }), MODEL_REFERENCE_UPLOAD_URL: 'https://upload.fixture.invalid', MODEL_REFERENCE_UPLOAD_KEY: 'upload-test-only', MODEL_REFERENCE_UPLOAD_TIMEOUT_MS: '3000',
    IMAGE_PROVIDER: 'poryf', IMAGE_API_BASE_URL: 'https://image.fixture.invalid', IMAGE_API_KEY: 'image-test-only', IMAGE_MODEL_ID: 'fixture-image',
    TOAPIS_IMAGE_API_BASE_URL: 'https://fallback.fixture.invalid', TOAPIS_IMAGE_API_KEY: 'fallback-test-only', TOAPIS_IMAGE_MODEL_ID: 'fixture-fallback', STORYBOARD_IMAGE_RESOLUTION: '1k', STORYBOARD_IMAGE_QUALITY: 'high',
    VIDEO_API_BASE_URL: 'https://video.fixture.invalid', VIDEO_API_KEY: 'video-test-only', VIDEO_MODEL_ID: 'fixture-video',
    ANALYSIS_API_BASE_URL: 'https://analysis.fixture.invalid', ANALYSIS_API_KEY: 'analysis-test-only', ANALYSIS_MODEL_ID: 'fixture-analysis', ANALYSIS_PROVIDER: 'gemini', ANALYSIS_MAX_OUTPUT_TOKENS: '8192', DIRECTOR_MAX_OUTPUT_TOKENS: '16384', ANALYSIS_VIDEO_FPS: '1.5', ANALYSIS_TIMEOUT_MS: '3000', ANALYSIS_POLL_MS: '250',
    TEXT_API_BASE_URL: 'https://text.fixture.invalid', TEXT_API_KEY: 'text-test-only', TEXT_MODEL_ID: 'fixture-text', FFMPEG_PATH: '/fixture/ffmpeg',
  };
  const before = structuredClone(env);
  assert.deepEqual(modelProviderConfigFromEnv(env), {
    ycapi: { retailOnly: false, enabled: false, baseUrl: env.YCAPI_API_BASE_URL, apiKey: 'ycapi-test-only', pollMs: 2, timeoutMs: 500, maxWaitMs: 900 },
    modelRoutes: { 'lc-image-2.5-pro': route }, modelReferenceUpload: { baseUrl: env.MODEL_REFERENCE_UPLOAD_URL, apiKey: 'upload-test-only', timeoutMs: 3000 },
    imageProvider: 'poryf', imageBaseUrl: env.IMAGE_API_BASE_URL, imageKey: 'image-test-only', imageModel: 'fixture-image',
    imageFallbackBaseUrl: env.TOAPIS_IMAGE_API_BASE_URL, imageFallbackKey: 'fallback-test-only', imageFallbackModel: 'fixture-fallback', storyboardImageResolution: '1k', storyboardImageQuality: 'high',
    videoBaseUrl: env.VIDEO_API_BASE_URL, videoKey: 'video-test-only', videoModel: 'fixture-video',
    analysisBaseUrl: env.ANALYSIS_API_BASE_URL, analysisKey: 'analysis-test-only', analysisModel: 'fixture-analysis', analysisProvider: 'gemini', analysisMaxOutputTokens: 8192, directorMaxOutputTokens: 16384, analysisFps: 1.5, analysisTimeoutMs: 3000, analysisPollMs: 250,
    textBaseUrl: env.TEXT_API_BASE_URL, textKey: 'text-test-only', textModel: 'fixture-text', ffmpegPath: '/fixture/ffmpeg',
  });
  assert.deepEqual(env, before);
});

test('空白可选数值保持未设置，文字接口沿用图片接口原有回退', () => {
  const config = modelProviderConfigFromEnv({ IMAGE_API_BASE_URL: 'https://fixture.invalid', IMAGE_API_KEY: 'image-test-only', TEXT_API_BASE_URL: '', TEXT_API_KEY: '', TEXT_MODEL_ID: '', ANALYSIS_MAX_OUTPUT_TOKENS: ' \t', YCAPI_POLL_MS: '' });
  assert.equal(config.textBaseUrl, 'https://fixture.invalid');
  assert.equal(config.textKey, 'image-test-only');
  assert.equal(config.textModel, 'kimi-k2.6');
  assert.equal(config.analysisMaxOutputTokens, 4096);
  assert.equal(config.ycapi.pollMs, undefined);
  assert.equal(modelProviderConfigFromEnv({ YCAPI_ENABLED: 'false' }).ycapi.enabled, true);
});

test('模型数值保留原入口的范围和整数约束，错误不包含配置值', () => {
  const ranges = [
    ['YCAPI_POLL_MS', 1, 60000, true], ['YCAPI_TIMEOUT_MS', 100, 600000, true], ['YCAPI_MAX_WAIT_MS', 100, 7200000, true],
    ['MODEL_REFERENCE_UPLOAD_TIMEOUT_MS', 1000, 600000, true], ['ANALYSIS_MAX_OUTPUT_TOKENS', 256, 32768, true], ['DIRECTOR_MAX_OUTPUT_TOKENS', 256, 32768, true],
    ['ANALYSIS_VIDEO_FPS', 0.25, 5, false], ['ANALYSIS_TIMEOUT_MS', 1000, 1800000, true], ['ANALYSIS_POLL_MS', 1, 60000, true],
  ];
  for (const [name, minimum, maximum, integer] of ranges) {
    assert.doesNotThrow(() => modelProviderConfigFromEnv({ [name]: String(minimum) }));
    assert.doesNotThrow(() => modelProviderConfigFromEnv({ [name]: String(maximum) }));
    for (const value of [String(minimum - 0.01), String(maximum + 1), 'Infinity', 'test-only-invalid-value', ...(integer ? [String(minimum + 0.5)] : [])]) {
      assert.throws(() => modelProviderConfigFromEnv({ [name]: value }), error => error.message.startsWith(name + ' 必须为 ') && !error.message.includes('test-only-invalid-value'));
    }
  }
});

test('私钥文件只从显式root解析，支持原有私有权限并优先直接凭据', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-model-env-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'ycapi.key');
  await writeFile(path, ' file-test-only \n', { mode: 0o600 });
  const fromRelative = modelProviderConfigFromEnv({ YCAPI_API_KEY_FILE: 'ycapi.key' }, { root: directory });
  assert.equal(fromRelative.ycapi.apiKey, 'file-test-only');
  assert.equal(modelProviderConfigFromEnv({ YCAPI_API_KEY_FILE: path }).ycapi.apiKey, 'file-test-only');
  await chmod(path, 0o400);
  assert.equal(modelProviderConfigFromEnv({ YCAPI_API_KEY: ' ', YCAPI_API_KEY_FILE: path }).ycapi.apiKey, 'file-test-only');
  assert.equal(modelProviderConfigFromEnv({ YCAPI_API_KEY: ' inline-test-only ', YCAPI_API_KEY_FILE: '/missing/test-only' }).ycapi.apiKey, 'inline-test-only');
});

test('公开权限、大文件、目录和不存在的私钥文件在启动前拒绝', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-model-env-invalid-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'ycapi.key');
  await writeFile(path, 'test-only', { mode: 0o600 });
  await chmod(path, 0o640);
  assert.throws(() => modelProviderConfigFromEnv({ YCAPI_API_KEY_FILE: path }), /YCAPI_API_KEY_FILE 必须为/);
  await chmod(path, 0o600);
  await writeFile(path, 'x'.repeat(4097));
  assert.throws(() => modelProviderConfigFromEnv({ YCAPI_API_KEY_FILE: path }), /YCAPI_API_KEY_FILE 必须为/);
  assert.throws(() => modelProviderConfigFromEnv({ YCAPI_API_KEY_FILE: directory }), /YCAPI_API_KEY_FILE 必须为/);
  assert.throws(() => modelProviderConfigFromEnv({ YCAPI_API_KEY_FILE: 'missing' }, { root: directory }), error => error.code === 'ENOENT');
});

test('模型路由继续严格校验，并隔离返回值以免影响调用方配置', () => {
  for (const routes of ['{', '[]', JSON.stringify({ 'unknown-model': {} }), JSON.stringify({ 'lc-image-2.5-pro': { protocol: 'openai-images', model: 'fixture', baseUrl: 'http://remote.fixture.invalid' } })]) {
    assert.throws(() => modelProviderConfigFromEnv({ MODEL_ROUTES: routes }), error => error.code === 'INVALID_MODEL_CONFIGURATION');
  }
  const routes = { 'lc-image-2.5-pro': { protocol: 'openai-images', baseUrl: 'https://fixture.invalid/v1', model: 'fixture' } };
  const config = modelProviderConfigFromEnv({ MODEL_ROUTES: routes });
  config.modelRoutes['lc-image-2.5-pro'].model = 'changed';
  assert.equal(routes['lc-image-2.5-pro'].model, 'fixture');
});

test('共享入口不读取身份、支付、发票、兑换码、角色或语音配置', () => {
  const env = Object.fromEntries(['AUTH_SECRET', 'WECHAT_MINIPROGRAM_APP_SECRET', 'WORKSPACE_SESSION_SECRET', 'PAYMENT_BRIDGE_KEY', 'INVOICE_BRIDGE_KEY', 'ROLE_REGISTRATION_BRIDGE_KEY', 'SPEECH_API_KEY', 'MEDIA_AI_PYTHON', 'SHARE_REVIEWER_OWNER'].map(name => [name, 'excluded-test-only']));
  Object.assign(env, { CREDIT_PRICES: '{invalid', REDEEM_CODES: '{invalid', CREDIT_BILLING_CREDITS_PER_CNY: '-1', ROLE_REGISTRATION_TIMEOUT_MS: '-1', SPEECH_TIMEOUT_MS: '-1', PROVIDER_MODE: 'live', AUTH_REQUIRED: '1' });
  const config = modelProviderConfigFromEnv(env);
  assert.deepEqual(Object.keys(config), fields);
  assert(!JSON.stringify(config).includes('excluded-test-only'));
  for (const name of ['commerce', 'roleRegistration', 'speechProvider', 'speechKey', 'identityConfig', 'sessionConfig', 'providerMode', 'mediaAi', 'shareReviewerOwner']) assert(!Object.hasOwn(config, name));
});

test('Web入口共享模型和商务配置，身份、角色及语音仍由其原入口读取', async () => {
  const source = await readFile(new URL('./index.mjs', import.meta.url), 'utf8');
  const commerceSource = await readFile(new URL('./commerce-environment.mjs', import.meta.url), 'utf8');
  assert.match(source, /\.\.\.modelProviderConfigFromEnv\(process\.env\)/);
  assert.match(source, /commerce:\s*commerceConfigFromEnv\(process\.env\)/);
  assert.doesNotMatch(source, /process\.env\.(?:IMAGE_API_KEY|VIDEO_API_KEY|ANALYSIS_API_KEY|YCAPI_API_KEY|TEXT_API_KEY)\b/);
  for (const name of ['AUTH_SECRET', 'ROLE_REGISTRATION_BRIDGE_KEY', 'SPEECH_API_KEY']) assert(source.includes('process.env.' + name));
  for (const name of ['PAYMENT_BRIDGE_KEY', 'INVOICE_BRIDGE_KEY']) assert(commerceSource.includes('environment.' + name));
});
