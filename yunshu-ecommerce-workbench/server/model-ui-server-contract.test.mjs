import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelCatalog } from './provider-catalog.mjs';
import { createCreativeTools } from './creative-tools.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const key = 'fixture-model-ui-key';
const imageRoute = { protocol: 'openai-images', baseUrl: 'https://fixture.invalid/v1', apiKey: key, model: 'image-model' };
const videoRoute = { protocol: 'openai-videos', baseUrl: 'https://fixture.invalid/v1', apiKey: key, model: 'video-model' };
const config = { imageProvider: 'poryf', imageKey: key, videoKey: key, imageBaseUrl: 'https://fixture.invalid/v1', videoBaseUrl: 'https://fixture.invalid/video', imageModel: 'image-model', videoModel: 'video-model', modelRoutes: { 'lc-image-2.5-pro': imageRoute, 'seedance-2.5': videoRoute } };
const info = () => ({ mode: 'live', imageProvider: 'poryf' });

test('目录按已实现协议声明画质、格式、音频与单次输出，不把未配置模型说成已连接', () => {
  const catalog = createModelCatalog({ provider: { info }, config });
  assert.deepEqual(catalog.get('lc-image-2.5-pro').capabilities.qualities, ['low', 'medium', 'high']);
  assert.deepEqual(catalog.get('poryf-image').capabilities.qualities, ['low', 'medium', 'high']);
  assert.deepEqual(catalog.get('toapis-image').capabilities.qualities, []);
  assert.deepEqual(catalog.get('toapis-image').capabilities.outputFormats, ['png', 'jpeg', 'webp']);
  assert.equal(catalog.get('seedance-2.5').capabilities.audioControl, false);
  assert.equal(catalog.get('minimax-h3').capabilities.audioControl, true);
  assert.deepEqual(catalog.get('minimax-h3').capabilities.outputCount, { min: 1, max: 1, default: 1 });
  const missing = catalog.get('seedance-2.0');
  assert.equal(missing.executionMode, 'unavailable');
  assert.equal(missing.capabilities.audioControl, true, 'An Ark preview retains its declared protocol options without becoming connected');
  assert.equal(missing.configured, false);
});

test('仅新增展示能力不改变既有H3任务绑定指纹', () => {
  const catalog = createModelCatalog({ provider: { info }, config });
  // This is the pre-UI-hint identity shape stored by existing H3 tasks.
  const previous = { version: 1, id: 'minimax-h3', protocol: 'metaso-h3', provider: 'metaso', executionMode: 'live', baseUrl: config.videoBaseUrl, model: config.videoModel, key,
    capabilities: { ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], resolutions: ['480p', '768P', '1080p', '2K'], durations: Array.from({ length: 57 }, (_, i) => i + 4), maxImages: 9, maxVideos: 3, maxAudio: 3, maxReferenceDuration: 15, audioOnly: false } };
  assert.equal(catalog.fingerprint('minimax-h3'), createHash('sha256').update(JSON.stringify(previous)).digest('hex'));
});

function runner() {
  return createCreativeTools({ store: { assets: new Map(), async persist() {} }, provider: { info }, config, dataDir: '/unused' });
}

test('通用模型参数必须受实际能力约束，未知字段和冲突值在生成前拒绝', () => {
  const tools = runner();
  const settings = { modelId: 'lc-image-2.5-pro', ratio: '1:1', resolution: '1K', imageResolution: '1k', quality: 'low', format: 'png', count: 1,
    providerParams: { aspect_ratio: '1:1', resolution: '1K', quality: 'low', output_format: 'png', count: 1 } };
  const task = tools.validate({ tool: 'image', prompt: '商品', settings });
  assert.equal(task.settings.quality, '低');
  assert.equal(task.settings.count, 1);
  assert.deepEqual(task.settings.providerParams, { aspect_ratio: '1:1', resolution: '1k', quality: 'low', output_format: 'png', count: 1 });
  const invalid = overrides => assert.throws(() => tools.validate({ tool: 'image', prompt: '商品', settings: { ...settings, ...overrides } }), error => error.code === 'INVALID_INPUT');
  invalid({ providerParams: { ...settings.providerParams, mode: 'image-edit' } });
  invalid({ providerParams: { ...settings.providerParams, quality: 'high' } });
  invalid({ providerParams: { count: 2 } });
  invalid({ count: 2, providerParams: {} });
  invalid({ providerParams: { output_format: 'gif' } });
  invalid({ providerParams: { resolution: '0.5K' } });
  invalid({ providerParams: { seed: 42 } });
  invalid({ quality: 'toString', providerParams: {} });
  assert.throws(() => tools.validate({ tool: 'video', prompt: '商品', settings: { modelId: 'seedance-2.5', resolution: '720p', duration: 8, providerParams: { generate_audio: true } } }), /音频参数/);
});

test('原生自动时长更新参数镜像，任务二次校验不会与旧手动秒数冲突', () => {
  const tools = createCreativeTools({ store: { assets: new Map(), async persist() {} }, provider: { info }, dataDir: '/unused', config: { modelRoutes: { 'seedance-2.5': { protocol: 'ark-videos', profile: 'seedance-2.5', baseUrl: 'https://fixture.invalid/api/v3', model: 'native-model', apiKey: key } } } });
  const task = tools.validate({ tool: 'video', prompt: '商品', settings: { modelId: 'seedance-2.5', ratio: '9:16', resolution: '720p', duration: 25, native: { durationMode: 'auto' }, providerParams: { duration: 25, resolution: '720p', count: 1 } } });
  assert.equal(task.settings.duration, 30);
  assert.equal(task.settings.providerParams.duration, 30);
  assert.equal(tools.validate(task).settings.providerParams.duration, 30);
});

test('Poryf低画质真实传给图片adapter，不会被转成high', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-quality-wire-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const calls = [], store = { assets: new Map(), async persist() {} };
  const output = () => ({ name: `${crypto.randomUUID()}.png`, url: '/api/outputs/fixture.png', mime: 'image/png', bytes: png });
  const provider = { info, imageProvider: 'poryf', image: { model: 'image-model', async generate(input) { calls.push(input); return { imageBytes: png, imageProvider: 'poryf', imageModel: 'image-model' }; } }, media: { async ready() {}, async saveImageBytes() { return output(); }, async readImageOutput() { return output(); } } };
  const tools = createCreativeTools({ store, provider, dataDir, config: { ...config, modelRoutes: {} } });
  const task = tools.validate({ tool: 'image', prompt: '白色杯子', settings: { modelId: 'poryf-image', ratio: '1:1', imageResolution: '1k', quality: 'low', providerParams: { quality: 'low', count: 1 } } });
  const result = await tools.execute(task);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].quality, 'low');
  assert.equal(result.outputs.length, 1);
  assert.equal(result.metadata.qualityControl, 'provider-and-prompt');
});
