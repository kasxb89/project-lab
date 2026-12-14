import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { processingTaskSettings } from '../src/processing-task-settings.mjs';
import { validateMediaTask } from './media-processing.mjs';
import { createApp } from './app.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile);
const videoId = 'dcd22241-3e40-48bf-b73c-05065cfc6888';
const region = { unit: 'normalized', x: .25, y: .25, width: .25, height: .25 };
const store = { assets: new Map([[videoId, { id: videoId, mime: 'video/mp4' }]]) };
const shared = Object.freeze({ resolution: 'original', ratio: 'original', fps: 'original', audio: true,
  denoise: true, sharpen: true, interpolation: false, neuralFrameInterpolation: false,
  category: 'AIGC', version: 'standard', processingMethod: 'basic', autoDetectFaces: false,
  regions: [region], audioTracks: [{ id: videoId, start: .1, end: .5, offset: .2, speed: 1.5, volume: .7 }],
});
const task = (tool, settings = shared) => ({ tool, assetIds: [videoId], settings,
  ...(tool === 'editor' ? { clips: [{ id: videoId, start: .1, end: .9, speed: 2, volume: .4 }] } : {}),
});

test('共享草稿中的画质字段不会阻断剪辑、擦除及隐私任务，音轨和框选参数保留', () => {
  for (const tool of ['editor', 'erase', 'face-privacy']) {
    assert.throws(() => validateMediaTask(task(tool), store), /神经插帧设置/);
    const settings = processingTaskSettings(tool, shared);
    const value = validateMediaTask(task(tool, settings), store);
    assert.equal(value.tool, tool);
    assert.equal(value.settings.audio, true);
    assert.equal(Object.hasOwn(settings, 'neuralFrameInterpolation'), false);
    if (tool === 'editor') {
      assert.equal(Object.hasOwn(settings, 'processingMethod'), false);
      assert.deepEqual(value.clips, task(tool).clips);
      assert.deepEqual(value.settings.audioTracks, shared.audioTracks);
    } else {
      assert.deepEqual(value.settings.regions, [region]);
      assert.equal(Object.hasOwn(settings, 'audioTracks'), false);
      if (tool === 'erase') assert.equal(value.settings.processingMethod, 'basic');
      else {
        assert.equal(Object.hasOwn(settings, 'processingMethod'), false);
        assert.equal(value.settings.autoDetectFaces, false);
      }
    }
  }
  assert.equal(shared.neuralFrameInterpolation, false);
  assert.equal(shared.processingMethod, 'basic');
});

test('专业画质、AI擦除、自动人脸及字幕专属参数均不会被请求适配丢弃', () => {
  const professional = processingTaskSettings('quality', { ...shared, version: 'professional', processingMethod: 'ai', fps: 60, neuralFrameInterpolation: true, category: '老电影' });
  const quality = validateMediaTask(task('quality', professional), store).settings;
  for (const [key, value] of Object.entries({ version: 'professional', processingMethod: 'ai', fps: 60, neuralFrameInterpolation: true, category: '老电影', denoise: true, sharpen: true, interpolation: false })) assert.equal(quality[key], value);
  assert.equal(Object.hasOwn(professional, 'regions'), false);
  assert.equal(Object.hasOwn(professional, 'audioTracks'), false);
  const erase = validateMediaTask(task('erase', processingTaskSettings('erase', { ...shared, processingMethod: 'ai', removeSubtitles: true, subtitleRegion: region })), store);
  assert.equal(erase.settings.processingMethod, 'ai');
  assert.deepEqual(erase.settings.regions, [region, region]);
  const detected = validateMediaTask(task('face-privacy', processingTaskSettings('face-privacy', { ...shared, autoDetectFaces: true, regions: [] })), store);
  assert.equal(detected.settings.autoDetectFaces, true);
  assert.deepEqual(detected.settings.regions, []);
  for (const tool of ['erase', 'face-privacy']) {
    const settings = processingTaskSettings(tool, { ...shared, regions: undefined, rectangles: [region] });
    assert.deepEqual(validateMediaTask(task(tool, settings), store).settings.regions, [region]);
  }
});

test('擦除类别经请求适配和后端校验持久保留，不依赖被清空的prompt',()=>{
  for(const eraseCategory of ['subtitle','watermark']){
    const value=validateMediaTask({...task('erase',processingTaskSettings('erase',{...shared,eraseCategory})),prompt:'仅作为前端标题'},store);
    assert.equal(value.prompt,'');assert.equal(value.settings.eraseCategory,eraseCategory);
  }
  assert.throws(()=>validateMediaTask(task('erase',processingTaskSettings('erase',{...shared,eraseCategory:'unknown'})),store),/擦除类型/);
  assert.equal(Object.hasOwn(processingTaskSettings('quality',{...shared,eraseCategory:'subtitle'}),'eraseCategory'),false);
});

test('适配器不修正非法用户值，后端仍拒绝非法区域、音轨及神经插帧配置', () => {
  const invalid = [
    ['editor', { ...shared, audioTracks: [{ id: videoId, volume: 3 }] }, /音频音量/],
    ['quality', { ...shared, neuralFrameInterpolation: true }, /神经插帧需选择/],
    ['quality', { ...shared, neuralFrameInterpolation: 'false' }, /神经插帧设置/],
    ['erase', { ...shared, regions: [{ ...region, x: .9 }] }, /矩形区域超出/],
    ['erase', { ...shared, processingMethod: 'unsupported' }, /处理方式/],
    ['face-privacy', { ...shared, autoDetectFaces: 'true' }, /自动人脸识别/],
  ];
  for (const [tool, settings, message] of invalid) assert.throws(() => validateMediaTask(task(tool, processingTaskSettings(tool, settings)), store), message);
  assert.throws(() => processingTaskSettings('unknown', shared), /不支持的处理工具/);
  assert.throws(() => processingTaskSettings('editor', null), /媒体设置必须为对象/);
});

test('HTTP真实处理：共享默认草稿可完成剪辑、画质、字幕/水印擦除和隐私保护并下载有效MP4', { timeout: 60000 }, async t => {
  const ffmpeg = await findFfmpeg();
  try { await run(ffmpeg, ['-version']); } catch { t.skip('本机没有 FFmpeg'); return; }
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-processing-settings-'));
  let app;
  t.after(async () => { await app?.close(); await rm(directory, { recursive: true, force: true }); });
  const sourcePath = join(directory, 'source.mp4');
  await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:size=160x120:rate=24:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-vf', 'drawbox=x=40:y=30:w=40:h=30:color=white:t=fill',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-t', '1', sourcePath], { timeout: 10000 });
  let providerRequests = 0;
  app = await createApp({ dataDir: join(directory, 'data'), providerMode: 'mock', providerConfig: { ffmpegPath: ffmpeg }, fetchImpl: async () => { providerRequests++; throw new Error('本地处理不能调用收费接口'); } });
  const base = 'http://127.0.0.1:' + (await app.listen(0)).port;
  const form = new FormData();
  form.append('file', new Blob([await readFile(sourcePath)], { type: 'video/mp4' }), 'source.mp4');
  form.append('kind', 'reference');
  form.append('metadata', JSON.stringify({ width: 160, height: 120, duration: 1 }));
  const uploaded = await fetch(base + '/api/assets', { method: 'POST', body: form });
  assert.equal(uploaded.status, 201);
  const source = await uploaded.json();
  const call = async (path, body) => {
    const response = await fetch(base + path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const value = await response.json();
    return { response, value };
  };
  const cases = [
    { tool: 'editor', clips: [{ id: source.id, start: .1, end: .9, speed: 2, volume: .4 }] },
    { tool: 'quality' },
    { tool: 'erase' },
    { tool: 'erase', subtitle: true },
    { tool: 'face-privacy' },
  ];
  for (const input of cases) {
    await t.test(input.tool + (input.subtitle ? ' subtitle' : ''), async () => {
      const raw = { ...shared, audioTracks: shared.audioTracks.map(track => ({ ...track, id: source.id })),
        ...(input.tool==='erase'?{eraseCategory:input.subtitle?'subtitle':'watermark'}:{}),
        ...(input.subtitle ? { regions: [], removeSubtitles: true, subtitleRegion: region } : {}) };
      const settings = processingTaskSettings(input.tool, raw);
      const submitted = await call('/api/creative/jobs', { tool: input.tool, assetIds: [source.id], settings, ...(input.clips ? { clips: input.clips } : {}) });
      assert.equal(submitted.response.status, 202, JSON.stringify(submitted.value));
      let job = submitted.value;
      const deadline = Date.now() + 15000;
      while (['queued', 'running'].includes(job.status) && Date.now() < deadline) { await delay(25); job = (await call('/api/creative/jobs/' + job.id)).value; }
      if(input.tool==='erase'){assert.equal(job.prompt,'');assert.equal(job.settings.eraseCategory,input.subtitle?'subtitle':'watermark');}
      assert.equal(job.status, 'succeeded', JSON.stringify(job));
      assert.equal(job.mode, 'local');
      assert.equal(job.outputs.length, 1);
      const output = job.outputs[0];
      assert.equal(output.mime, 'video/mp4');
      assert.equal(output.processing.method, 'ffmpeg-local');
      const downloaded = await fetch(base + output.url + '?download=1');
      assert.equal(downloaded.status, 200);
      assert.match(downloaded.headers.get('content-type'), /video\/mp4/);
      assert.match(Buffer.from(await downloaded.arrayBuffer()).subarray(4, 12).toString(), /ftyp/);
      assert(output.duration > 0);
      if (input.tool === 'editor') {
        assert(Math.abs(output.duration - .4) < .1);
        assert.equal(job.settings.audioTracks.length, 1);
        assert.equal(job.settings.audioTracks[0].offset, .2);
      }
    });
  }
  assert.equal(providerRequests, 0);
});
