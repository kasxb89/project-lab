import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir, truncate } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { aiMediaInfo, executeAiMediaTask } from './providers/ai-media.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile);
const python = resolve('.venv-media/bin/python');
const createImage = `
import sys
from PIL import Image,ImageDraw
im=Image.new('RGB',(120,120))
d=ImageDraw.Draw(im)
for x in range(120):d.line((x,0,x,119),fill=(80+x,150+x//2,170+x//3))
d.rectangle((39,20,79,109),fill=(33,90,167));d.rectangle((43,50,75,78),fill=(240,232,210));d.text((46,58),'TEST',fill=(15,52,92))
im.save(sys.argv[1],'PNG')
d.rectangle((10,94,35,108),fill=(15,15,15));im.save(sys.argv[2],'PNG')
`;
async function fixture(t) {
  if (!aiMediaInfo().configured) { t.skip('Real-ESRGAN/LaMa CPU 模型及运行时尚未安装'); return; }
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-neural-media-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  const ffmpeg = await findFfmpeg();
  try { await run(ffmpeg, ['-version']); } catch { t.skip('未安装 FFmpeg'); return; }
  const image = { id: crypto.randomUUID(), kind: 'product', mime: 'image/png', name: 'source.png' };
  const marked = { id: crypto.randomUUID(), kind: 'product', mime: 'image/png', name: 'marked.png' };
  await run(python, ['-c', createImage, join(dataDir, 'assets', image.id), join(dataDir, 'assets', marked.id)]);
  const store = { assets: new Map([[image.id, image], [marked.id, marked]]), saves: 0, async persist() { this.saves++; } };
  const task = (tool, source = marked, settings = {}) => ({ id: crypto.randomUUID(), tool, assetIds: [source.id], settings: { processingMethod: 'ai', resolution: 'original', fps: 'original', audio: true, regions: [{ unit: 'pixels', x: 10, y: 94, width: 26, height: 15 }], ...settings } });
  const execute = (input, extra = {}) => executeAiMediaTask(input, { store, dataDir, config: { ffmpegPath: ffmpeg }, ...extra });
  const sourceVideo = async () => {
    const video = { id: crypto.randomUUID(), kind: 'reference', mime: 'video/mp4', name: 'marked.mp4', duration: 9999 };
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-n', '-loop', '1', '-framerate', '4', '-i', join(dataDir, 'assets', marked.id), '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-f', 'mp4', join(dataDir, 'assets', video.id)], { timeout: 20000 });
    store.assets.set(video.id, video); return video;
  };
  return { dataDir, ffmpeg, store, image, marked, task, execute, sourceVideo };
}

test('AI 媒体配置：仅文件齐备标为可用，明确时序和插帧能力边界', () => {
  const info = aiMediaInfo({ modelDir: '/nonexistent/media-model-directory' });
  assert.equal(info.configured, false);
  assert.deepEqual(info.missing.slice(-2), ['quality', 'erase']);
  assert.equal(info.provider, 'onnx-cpu');
  assert.equal(info.limits.maxDuration, 300); assert.equal(info.limits.maxFrames, 18000);
  assert.equal(info.limitations.temporalModel, false); assert.equal(info.limitations.neuralFrameInterpolation, false);
  assert.equal(info.models.quality.license, 'BSD-3-Clause'); assert.equal(info.models.erase.license, 'Apache-2.0');
});

test('缺失模型不调用基础滤镜，也不登记模拟结果', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-neural-missing-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const id = crypto.randomUUID(), store = { assets: new Map([[id, { id, kind: 'product', mime: 'image/png', name: 'image.png' }]]), async persist() { throw new Error('不应持久化'); } };
  await assert.rejects(executeAiMediaTask({ tool: 'quality', assetIds: [id] }, { store, dataDir, config: { modelDir: dataDir } }), error => error.code === 'MODEL_NOT_READY');
  assert.equal(store.assets.size, 1);
  await assert.rejects(executeAiMediaTask({ tool: 'frames', assetIds: [id] }, { store, dataDir }), /此工具需要视频素材/);
});

test('真实 Real-ESRGAN 超分：PNG像素与Lanczos不同，持久化模型来源并保持原图', async t => {
  const env = await fixture(t); if (!env) return;
  const original = await readFile(join(env.dataDir, 'assets', env.image.id));
  const published = [], progress = [];
  const result = await env.execute(env.task('quality', env.image, { resolution: '480p', ratio: '1:1' }), { onOutput: async value => published.push(value), onProgress: async (value, message) => progress.push([value, message]) });
  const output = result.outputs[0];
  assert.equal(output.width, 480); assert.equal(output.height, 480); assert.equal(output.processing.method, 'onnx-local');
  assert.equal(result.metadata.neural, true); assert.match(result.metadata.model, /Real-ESRGAN/); assert.equal(result.metadata.modelSha256.length, 64);
  assert.equal(result.metadata.frames, 1); assert.deepEqual(result.outputs, published); assert.equal(env.store.assets.get(output.id), output);
  const script = `import sys,json,numpy as np\nfrom PIL import Image\na=Image.open(sys.argv[1]);b=np.array(Image.open(sys.argv[2]));baseline=np.array(a.resize((480,480),Image.Resampling.LANCZOS));print(json.dumps({'difference':float(np.abs(b.astype(float)-baseline.astype(float)).mean())}))`;
  const metric = JSON.parse((await run(python, ['-c', script, join(env.dataDir, 'assets', env.image.id), join(env.dataDir, 'assets', output.id)])).stdout);
  assert(metric.difference > 0.5, `神经输出不能等同普通插值：${metric.difference}`);
  assert.deepEqual(await readFile(join(env.dataDir, 'assets', env.image.id)), original);
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
  assert(progress.every(([value], index) => !index || value >= progress[index - 1][0]));
});

test('真实 LaMa 补绘：遮挡像素恢复、选区外像素保持、清楚标注逐帧限制', async t => {
  const env = await fixture(t); if (!env) return;
  const result = await env.execute(env.task('erase'));
  const output = result.outputs[0];
  const script = `import sys,json,numpy as np\nfrom PIL import Image\ns,m,e=[np.array(Image.open(x)) for x in sys.argv[1:]]\nmask=np.zeros((120,120),bool);mask[94:109,10:36]=True\nprint(json.dumps({'outsideEqual':bool(np.array_equal(m[~mask],e[~mask])),'before':float(np.abs(m[mask].astype(float)-s[mask]).mean()),'after':float(np.abs(e[mask].astype(float)-s[mask]).mean())}))`;
  const metric = JSON.parse((await run(python, ['-c', script, join(env.dataDir, 'assets', env.image.id), join(env.dataDir, 'assets', env.marked.id), join(env.dataDir, 'assets', output.id)])).stdout);
  assert(metric.outsideEqual); assert(metric.after < metric.before * 0.15, `合成测试底色应恢复：${JSON.stringify(metric)}`);
  assert.equal(result.metadata.model, 'LaMa FP32'); assert.equal(result.metadata.temporalModel, false);
  assert.match(result.label, /逐帧/); assert.match(result.label, /闪烁/); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('专业增强场景真正作用于神经输出，降噪与锐化开关保存执行配置',async t=>{
  const env=await fixture(t);if(!env)return;
  const aigc=await env.execute(env.task('quality',env.image,{category:'AIGC',resolution:'original',denoise:true,sharpen:true}));
  const old=await env.execute(env.task('quality',env.image,{category:'老电影',resolution:'original',denoise:true,sharpen:false}));
  assert.equal(old.metadata.version,'professional');assert.equal(old.metadata.category,'老电影');assert.equal(old.metadata.sharpen,false);
  assert.equal(old.metadata.qualityProfile.denoiseBlend,0.48);assert.equal(old.metadata.qualityProfile.saturation,0.97);
  assert.equal(aigc.metadata.qualityProfile.denoiseBlend,0.12);assert(aigc.metadata.neural);assert(old.metadata.neural);
  assert.notDeepEqual(await readFile(join(env.dataDir,'assets',aigc.outputs[0].id)),await readFile(join(env.dataDir,'assets',old.outputs[0].id)),'场景调整必须落在实际神经输出图片');
});

test('专业AI增强处理完整5分钟：逐帧真实推理且完整保留画面时长和音轨',async t=>{
  const env=await fixture(t);if(!env)return;
  const source={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'five-minute-neural.mp4'};
  await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-f','lavfi','-i','testsrc2=size=32x24:rate=1:duration=300',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=300','-t','300','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-f','mp4',join(env.dataDir,'assets',source.id)],{timeout:20000});
  env.store.assets.set(source.id,source);
  const result=await env.execute(env.task('quality',source,{resolution:'original',category:'UGC',version:'professional'}));
  assert.equal(result.metadata.frames,300);assert.equal(result.metadata.audio,true);assert.equal(result.metadata.fps,1);assert.equal(result.metadata.neural,true);assert.equal(result.metadata.category,'UGC');
  assert(Math.abs(result.outputs[0].duration-300)<0.1);assert.equal(result.outputs[0].width,32);assert.equal(result.outputs[0].height,24);
  const {stdout}=await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',join(env.dataDir,'assets',result.outputs[0].id),'-map','0:v:0','-an','-progress','pipe:1','-nostats','-f','null','-']);
  assert.equal(Number([...stdout.matchAll(/^frame=(\d+)$/gm)].at(-1)?.[1]),300);assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});

test('真实 AI 视频超分及擦除：全部帧推理，解码检查实际时长和非静音音轨', async t => {
  const env = await fixture(t); if (!env) return;
  const source = await env.sourceVideo();
  for (const tool of ['quality', 'erase']) {
    const result = await env.execute(env.task(tool, source, tool === 'quality' ? { resolution: '480p', ratio: '1:1' } : {}));
    const output = result.outputs[0];
    assert.equal(result.metadata.frames, 4); assert.equal(result.metadata.fps, 4); assert.equal(result.metadata.audio, true);
    assert(Math.abs(output.duration - 1) < 0.04); assert.equal(output.height, tool === 'quality' ? 480 : 120);
    const { stdout } = await run(env.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', join(env.dataDir, 'assets', output.id), '-map', '0:v:0', '-an', '-progress', 'pipe:1', '-nostats', '-f', 'null', '-']);
    assert.equal(Number([...stdout.matchAll(/^frame=(\d+)$/gm)].at(-1)?.[1]), 4);
    const pcm = (await run(env.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', join(env.dataDir, 'assets', output.id), '-map', '0:a:0', '-f', 's16le', '-ar', '48000', '-ac', '1', 'pipe:1'], { encoding: 'buffer' })).stdout;
    let energy = 0; for (let offset = 0; offset < pcm.length - 1; offset += 2) energy += pcm.readInt16LE(offset) ** 2;
    assert(Math.sqrt(energy / (pcm.length / 2)) > 500, '必须保留真实有声波形');
    assert(pcm.length >= 48000 * 2 * 0.95, '原声不能被提前截断');
  }
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('超时长、超帧数、越界/过大区域和被篡改模型明确失败，不发布结果', async t => {
  const env = await fixture(t); if (!env) return;
  const source = await env.sourceVideo();
  const start = env.store.assets.size;
  await assert.rejects(env.execute(env.task('quality', source), { config: { maxDuration: 0.25 } }), error => error.code === 'SOURCE_TOO_LONG');
  await assert.rejects(env.execute(env.task('quality', source), { config: { maxFrames: 2 } }), error => error.code === 'TOO_MANY_FRAMES');
  await assert.rejects(env.execute(env.task('erase', env.marked, { regions: [{ unit: 'pixels', x: 110, y: 10, width: 20, height: 20 }] })), error => error.code === 'INVALID_REGIONS');
  await assert.rejects(env.execute(env.task('erase', env.marked, { regions: [{ x: 0, y: 0, width: 0.8, height: 0.8 }] })), error => error.code === 'MASK_TOO_LARGE');
  const directory = join(env.dataDir, 'bad-model'); await mkdir(directory);
  const bad = join(directory, 'realesr-general-x4v3.onnx'); await writeFile(bad, 'bad'); await truncate(bad, 4866428);
  await assert.rejects(env.execute(env.task('quality'), { config: { modelDir: directory } }), error => error.code === 'MODEL_INTEGRITY_FAILED');
  assert.equal(env.store.assets.size, start); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('本地神经任务取消或超时会停止子进程，并清理未完成结果', async t => {
  const env = await fixture(t); if (!env) return;
  const controller = new AbortController(); const start = env.store.assets.size;
  await assert.rejects(env.execute(env.task('erase'), { signal: controller.signal, onProgress: async value => { if (value === 5) controller.abort(); } }), error => error.code === 'CANCELLED');
  const source = await env.sourceVideo();
  await assert.rejects(env.execute(env.task('erase', source), { config: { timeoutMs: 1000 } }), error => error.code === 'MEDIA_AI_TIMEOUT');
  assert.equal(env.store.assets.size, start + 1); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});
