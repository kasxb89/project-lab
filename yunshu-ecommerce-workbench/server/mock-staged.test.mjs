import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MockProvider } from './providers/mock.mjs';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile);
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-mock-stages-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets')); const ffmpeg = await findFfmpeg();
  try { await run(ffmpeg, ['-version']); } catch { t.skip('本机没有 FFmpeg，模拟阶段真实媒体测试需要安装 FFmpeg。'); return; }
  const media = new MediaFiles({ dataDir, ffmpegPath: ffmpeg, fetchImpl: () => assert.fail('模拟阶段不能访问网络') }); await media.ready();
  const reference = { id: crypto.randomUUID(), kind: 'reference', name: 'source.mp4', duration: 6 };
  await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=24', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mp4', media.path(reference)]);
  const frames = [];
  for (const time of [1, 4]) {
    const frame = { id: crypto.randomUUID(), kind: 'frame', name: `frame-${time}.png` };
    await writeFile(media.path(frame), (await media.frameAt(reference, time)).bytes); frames.push(frame);
  }
  const project = {
    id: 'project', referenceId: reference.id, assetIds: [], frameIds: frames.map(frame => frame.id), instruction: '',
    settings: { duration: 12, ratio: '1:1', resolution: '480p', audio: true, imageModel: 'image-2', videoModel: 'minimax-h3' },
    options: { preserveCamera: true, preserveMotion: true, preserveDialogue: true, removeText: true }, sceneOutputs: {},
    analysis: { mode: 'mock', summary: '示例', notes: [], scenes: frames.map((frame, index) => ({ id: `scene-${index}`, title: `示例${index}`, start: index * 6, end: (index + 1) * 6, frameId: frame.id, description: '人工填写画面', camera: '人工填写镜头', dialogue: '', replacementPrompt: '未调用替换模型' })) },
  };
  const provider = new MockProvider({ stepMs: 0, dataDir, mediaFiles: media }); const assets = [reference, ...frames]; const checkpoints = [];
  const execute = operation => provider.generate({ project: structuredClone(project), assets, operation, signal: new AbortController().signal, onProgress: async () => {},
    onCheckpoint: async value => checkpoints.push(value), onSceneOutput: async output => { project.sceneOutputs[output.sceneId] = output; } });
  const describe = async output => { try { return (await run(ffmpeg, ['-hide_banner', '-i', join(dataDir, 'outputs', output.name || output.url.split('/').at(-1))])).stderr; } catch (error) { return error.stderr; } };
  return { project, provider, media, dataDir, execute, describe, checkpoints };
}

test('mock 分阶段真媒体：原参考帧复制→原片调速镜头→12秒/360帧真拼接，始终明确mock', async t => {
  const env = await fixture(t); if (!env) return;
  await assert.rejects(env.execute({ phase: 'videos' }), /缺少.*图片/);
  const images = await env.execute({ phase: 'images' });
  assert.equal(images.result, undefined); assert.equal(images.manifest.mode, 'mock');
  assert.equal(Object.keys(images.sceneOutputs).length, 2);
  for (const output of Object.values(images.sceneOutputs)) assert.equal(output.mode, 'mock');
  const videos = await env.execute({ phase: 'videos' });
  for (const output of Object.values(videos.sceneOutputs)) {
    assert.equal(output.mode, 'mock'); assert.equal(output.duration, 6);
    assert.match(await env.describe({ url: output.videoUrl }), /Duration: 00:00:06\.00/);
  }
  const result = await env.execute({ phase: 'compose' });
  assert.equal(result.result.mode, 'mock'); assert.match(result.result.label, /未执行 AI.*替换/); assert.notEqual(result.result.videoUrl, `/api/assets/${env.project.referenceId}/file`);
  const details = await env.describe({ url: result.result.videoUrl });
  assert.match(details, /Duration: 00:00:12\.00/); assert.match(details, /Video: h264.*480x480/); assert.match(details, /Audio: aac/);
  const name = result.result.videoUrl.split('/').at(-1);
  const { stdout } = await env.media.command(['-i', join(env.dataDir, 'outputs', name), '-map', '0:v:0', '-an', '-progress', 'pipe:1', '-nostats', '-f', 'null', '-']);
  assert.equal(Number([...stdout.matchAll(/^frame=(\d+)$/gm)].at(-1)?.[1]), 360);
  assert.deepEqual(env.checkpoints.at(-1).staged.videoPending, []);
});

test('mock 单镜重生成保留其他镜头，视频过期，未绑定frame时从真实原片抽帧', async t => {
  const env = await fixture(t); if (!env) return;
  await env.execute({ phase: 'all' }); const before = structuredClone(env.project.sceneOutputs);
  const scene = env.project.analysis.scenes[0]; delete scene.frameId;
  const output = await env.execute({ phase: 'images', sceneId: scene.id });
  assert.notEqual(output.sceneOutputs[scene.id].imageUrl, before[scene.id].imageUrl);
  assert.equal(output.sceneOutputs[scene.id].videoUrl, undefined);
  assert.deepEqual(output.sceneOutputs['scene-1'], before['scene-1']);
  const bytes = await readFile(join(env.dataDir, 'outputs', output.sceneOutputs[scene.id].imageUrl.split('/').at(-1)));
  assert(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  await assert.rejects(env.execute({ phase: 'compose' }), /缺少.*视频/);
});
