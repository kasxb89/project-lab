import test from 'node:test';
import assert from 'node:assert/strict';
import { stagedGenerate, stageValidate } from './providers/staged-generation.mjs';
import { sceneFingerprint } from './scene-state.mjs';
import { MetasoVideoClient } from './providers/metaso.mjs';
import { setTimeout as delay } from 'node:timers/promises';

function fixture(knobs = {}) {
  const assets = [
    { id: 'reference', kind: 'reference', name: 'original.mp4', duration: 20 },
    { id: 'frame-a', kind: 'frame', name: 'a.png' }, { id: 'frame-b', kind: 'frame', name: 'b.png' },
    { id: 'product-a', kind: 'product', name: 'Product A', alias: '@商品9' }, { id: 'product-b', kind: 'product', name: 'Product B', alias: '@商品4' },
  ];
  const project = {
    id: 'project', referenceId: 'reference', assetIds: ['product-a', 'product-b'], frameIds: ['frame-a', 'frame-b'], instruction: '保持质感',
    options: { preserveCamera: true, preserveMotion: true, preserveDialogue: true, removeText: true },
    settings: { duration: 4, ratio: '9:16', resolution: '768P', audio: false, imageModel: 'gpt-image-2', videoModel: 'MiniMax-H3' },
    analysis: { mode: 'live', summary: 'observed', notes: [], scenes: [
      { id: 'a', title: 'A', start: 0, end: 2, frameId: 'frame-a', assetIds: ['product-a'], description: '近景展示A', camera: '缓慢推进', dialogue: '', replacementPrompt: '只替换A' },
      { id: 'b', title: 'B', start: 2, end: 4, frameId: 'frame-b', assetIds: ['product-b'], description: '远景展示B', camera: '横移', dialogue: '', replacementPrompt: '只替换B' },
    ] }, sceneOutputs: {},
  };
  const state = { imageCreates: [], imageQueries: [], videoCreates: [], videoQueries: [], imageUploads: [], videoUploads: [], references: [], normalized: [], compositions: [], checkpoints: [], published: [], progress: [] };
  const local = new Map();
  const file = kind => { const name = `${crypto.randomUUID()}.${kind === 'image' ? 'png' : 'mp4'}`; const output = { name, url: `/api/outputs/${name}`, bytes: Buffer.from(kind), mime: kind === 'image' ? 'image/png' : 'video/mp4' }; local.set(output.url, output); return output; };
  const provider = {
    imageProvider: knobs.imageProvider || 'toapis', info: () => ({ imageModel: 'gpt-image-2', videoModel: 'MiniMax-H3' }),
    image: {
      async upload(input) { state.imageUploads.push(input); return `https://images.invalid/${input.name}`; },
      async generate(input) {
        state.imageCreates.push(input); const taskId = `image-${state.imageCreates.length}`;
        if (knobs.ambiguousImage) throw new Error('图片提交结果不明');
        if (provider.imageProvider === 'toapis') await input.onSubmitted(taskId);
        if (knobs.failImageOnce) { knobs.failImageOnce = false; throw new Error('图片轮询中断'); }
        return { ...(provider.imageProvider === 'toapis' ? { taskId } : {}), imageUrl: `https://results.invalid/${taskId}.png` };
      },
      async waitForTask({ taskId }) { state.imageQueries.push(taskId); return { taskId, imageUrl: `https://results.invalid/${taskId}.png` }; },
    },
    video: {
      async upload(input) { state.videoUploads.push(input); return `mm_file://${state.videoUploads.length}`; },
      async generate(input) {
        state.videoCreates.push(input); const taskId = `video-${state.videoCreates.length}`;
        if (knobs.ambiguousVideo) throw new Error('视频提交结果不明');
        await input.onSubmitted(taskId);
        if (knobs.failVideoOnce) { knobs.failVideoOnce = false; throw new Error('视频轮询中断'); }
        return { taskId, videoUrl: `https://results.invalid/${taskId}.mp4` };
      },
      async waitForTask({ taskId }) { state.videoQueries.push(taskId); return { taskId, videoUrl: `https://results.invalid/${taskId}.mp4` }; },
    },
    media: {
      async ready() {}, async duration() { return knobs.sourceDuration || 20; },
      async image(asset) { return { name: `${asset.id}.png`, bytes: Buffer.from(asset.id), mime: 'image/png' }; },
      async audio(asset) { return { name: `${asset.id}.mp3`, bytes: Buffer.from(asset.id), mime: 'audio/mpeg', duration: asset.duration }; },
      async referenceClip(asset, range) { state.references.push({ assetId: asset.id, ...range }); if (range.end - range.start > 15) throw new Error('来源超过15秒，请拆分'); return { name: `${asset.id}.mp4`, bytes: Buffer.from('reference'), mime: 'video/mp4', duration: Math.max(2, range.end - range.start) }; },
      async download(url, kind) { if (knobs.failImageDownloadOnce && kind === 'image') { knobs.failImageDownloadOnce = false; throw new Error('图片下载失败'); } return file(kind); },
      async readImageOutput(url) { assert.ok(local.has(url)); return local.get(url); },
      async readVideoOutput(url) { assert.ok(local.has(url)); return local.get(url); },
      async normalizeClip(output, settings) { state.normalized.push(settings); if (knobs.failNormalizeOnce) { knobs.failNormalizeOnce = false; throw new Error('转换中断'); } return file('video'); },
      async composeClips(clips, settings) { state.compositions.push({ clips, settings }); return file('video'); },
    },
  };
  function saved(scene, video = false) {
    const output = { sceneId: scene.id, fingerprint: sceneFingerprint(project, scene), imageUrl: file('image').url, mode: 'live', updatedAt: new Date().toISOString() };
    if (video) Object.assign(output, { videoUrl: file('video').url, duration: scene.end - scene.start });
    return output;
  }
  const execute = (operation, resume = {}) => stagedGenerate(provider, {
    project, assets, operation, resume, signal: new AbortController().signal,
    onProgress: async(value,stage)=>state.progress.push({value,stage}), onCheckpoint: async checkpoint => state.checkpoints.push(structuredClone(checkpoint)),
    onSceneOutput: async output => { state.published.push(output); project.sceneOutputs[output.sceneId] = output; },
  });
  return { project, assets, state, provider, saved, execute, file, checkpoint: () => state.checkpoints.at(-1) };
}

test('分阶段图片：逐镜素材与稳定别名正确，仅生成图片并持久化每镜结果', async () => {
  const env = fixture({ imageProvider: 'poryf' });
  const output = await env.execute({ phase: 'images' });
  assert.equal(env.state.imageCreates.length, 2); assert.equal(env.state.videoCreates.length, 0); assert.equal(env.state.compositions.length, 0);
  assert.deepEqual(env.state.imageCreates[0].referenceFiles.map(file => file.name), ['frame-a.png', 'product-a.png']);
  assert.deepEqual(env.state.imageCreates[1].referenceFiles.map(file => file.name), ['frame-b.png', 'product-b.png']);
  assert.match(env.state.imageCreates[0].prompt, /@商品9/); assert.doesNotMatch(env.state.imageCreates[0].prompt, /Product B/);
  assert.equal(output.result, undefined); assert.equal(env.state.published.length, 2);
  assert.deepEqual(Object.keys(env.checkpoint().staged.imageOutputs), ['a', 'b']);
  assert.deepEqual(env.checkpoint().staged.imagePending, []);
});

test('分阶段复用与单镜重生成：只重提指定镜头，清除该镜视频且保留另一镜', async () => {
  const env = fixture();
  for (const scene of env.project.analysis.scenes) env.project.sceneOutputs[scene.id] = env.saved(scene, true);
  const old = structuredClone(env.project.sceneOutputs);
  await env.execute({ phase: 'images' }); assert.equal(env.state.imageCreates.length, 0);
  const result = await env.execute({ phase: 'images', sceneId: 'a' });
  assert.equal(env.state.imageCreates.length, 1); assert.notEqual(result.sceneOutputs.a.imageUrl, old.a.imageUrl);
  assert.equal(result.sceneOutputs.a.videoUrl, undefined); assert.deepEqual(result.sceneOutputs.b, old.b);
});

test('分阶段视频：要求当前图片，不自动生图；每镜四秒生成后裁至二秒', async () => {
  const env = fixture();
  await assert.rejects(env.execute({ phase: 'videos' }), /缺少.*图片/); assert.equal(env.state.imageCreates.length, 0);
  for (const scene of env.project.analysis.scenes) env.project.sceneOutputs[scene.id] = env.saved(scene);
  env.project.analysis.scenes[0].sourceStart = 1; env.project.analysis.scenes[0].sourceEnd = 3;
  env.project.sceneOutputs.a = env.saved(env.project.analysis.scenes[0]);
  const output = await env.execute({ phase: 'videos' });
  assert.equal(env.state.imageCreates.length, 0); assert.equal(env.state.videoCreates.length, 2);
  assert.deepEqual(env.state.videoCreates.map(input => input.duration), [4, 4]);
  assert.deepEqual(env.state.normalized.map(input => input.duration), [2, 2]);
  assert.deepEqual(env.state.references.map(item => [item.start, item.end]), [[1, 3], [10, 20]]);
  assert.ok(output.sceneOutputs.a.videoUrl); assert.equal(output.result, undefined);
});

test('分阶段合成：只读取当前镜头并本地合成，不需要密钥或调用任何上游', async () => {
  const env = fixture();
  for (const scene of env.project.analysis.scenes) env.project.sceneOutputs[scene.id] = env.saved(scene, true);
  delete env.provider.image; delete env.provider.video;
  const output = await env.execute({ phase: 'compose' });
  assert.equal(env.state.imageCreates.length, 0); assert.equal(env.state.videoUploads.length, 0);
  assert.deepEqual(env.state.compositions[0].clips.map(clip => clip.sceneId), ['a', 'b']);
  assert.equal(output.result.mode, 'live'); assert.equal(output.manifest.workflow, 'staged');
});

test('分阶段全链路：两镜图、两镜视频及本地合成；长来源在付费创建前拒绝', async () => {
  const env = fixture(); const result = await env.execute({ phase: 'all' });
  assert.equal(env.state.imageCreates.length, 2); assert.equal(env.state.videoCreates.length, 2); assert.equal(env.state.compositions.length, 1);
  assert.ok(result.result.videoUrl); assert.deepEqual(Object.keys(result.manifest.upstream.videoTasks), ['a', 'b']);
  const bad = fixture({ sourceDuration: 120 });
  await assert.rejects(bad.execute({ phase: 'all' }), /拆分/); assert.equal(bad.state.imageCreates.length, 0); assert.equal(bad.state.videoCreates.length, 0);
});

test('分阶段图片断点：提交ID保存后中断，恢复只查询原任务且不重复生图', async () => {
  const env = fixture({ failImageOnce: true }); const operation = { phase: 'images', sceneId: 'a' };
  await assert.rejects(env.execute(operation), /轮询中断/);
  assert.equal(env.checkpoint().staged.imageTasks.a, 'image-1');
  const result = await env.execute(operation, env.checkpoint());
  assert.equal(env.state.imageCreates.length, 1); assert.deepEqual(env.state.imageQueries, ['image-1']); assert.ok(result.sceneOutputs.a.imageUrl);
});

test('分阶段视频断点：本地转换中断后复用图片和原视频ID，不重复收费', async () => {
  const env = fixture({ failNormalizeOnce: true }); const operation = { phase: 'all' };
  await assert.rejects(env.execute(operation), /转换中断/);
  const result = await env.execute(operation, env.checkpoint());
  assert.equal(env.state.imageCreates.length, 2); assert.equal(env.state.videoCreates.length, 2);
  assert.deepEqual(env.state.videoQueries, ['video-1']); assert.ok(result.result.videoUrl);
});

test('分阶段模糊提交：无确认ID的图片/视频以及同步图片下载失败均禁止自动重提', async () => {
  for (const knobs of [{ ambiguousImage: true }, { imageProvider: 'poryf', failImageDownloadOnce: true }, { ambiguousVideo: true }]) {
    const env = fixture(knobs); const operation = { phase: knobs.ambiguousVideo ? 'all' : 'images' };
    await assert.rejects(env.execute(operation));
    const creates = env.state.imageCreates.length + env.state.videoCreates.length;
    await assert.rejects(env.execute(operation, env.checkpoint()), /提交结果尚未确认/);
    assert.equal(env.state.imageCreates.length + env.state.videoCreates.length, creates);
  }
});

test('分阶段输入更改：旧图/视频及旧checkpoint均不可冒充当前镜头', async () => {
  const env = fixture(); await env.execute({ phase: 'images' });
  const resume = env.checkpoint(); env.project.analysis.scenes[0].replacementPrompt = '不同商品';
  assert.throws(() => stageValidate(env.provider, env.project, env.assets, { phase: 'videos' }), /缺少.*匹配/);
  await assert.rejects(env.execute({ phase: 'images' }, resume), /输入已改变/);
  const bad = fixture(); bad.project.analysis.scenes[0].end = 16;
  assert.throws(() => stageValidate(bad.provider, bad.project, bad.assets, { phase: 'all' }), /单镜 15 秒.*拆分/);
});

test('分阶段秘塔明确拒绝：持久化清除未确认标记，手动恢复仅提交被拒镜头并复用已完成片段', async () => {
  const env = fixture();
  for (const scene of env.project.analysis.scenes) env.project.sceneOutputs[scene.id] = env.saved(scene);
  let posts = 0; const queries = [];
  const adapter = new MetasoVideoClient({ apiKey: 'test-video-secret', pollMs: 0, fetchImpl: async (url, input) => {
    if (input.method === 'POST') {
      posts++;
      return new Response(JSON.stringify(posts === 2 ? { error: { message: 'Invalid duration' } } : { task_id: `task-${posts}` }), { status: posts === 2 ? 400 : 200 });
    }
    queries.push(url); return new Response(JSON.stringify({ task: { status: 'success', content: { url: 'https://results.invalid/accepted.mp4' } } }));
  } });
  adapter.upload = env.provider.video.upload;
  env.provider.video = adapter;
  const operation = { phase: 'videos' };
  await assert.rejects(env.execute(operation), { code: 'UPSTREAM_REQUEST_REJECTED' });
  const checkpoint = JSON.parse(JSON.stringify(env.checkpoint()));
  assert.deepEqual(checkpoint.staged.videoPending, []); assert.equal(checkpoint.staged.videoTasks.b, undefined);
  assert.equal(checkpoint.staged.videoTasks.a, 'task-1'); assert.ok(checkpoint.staged.videoOutputs.a.videoUrl);
  assert.equal(posts, 2); assert.equal(queries.length, 1);
  const result = await env.execute(operation, checkpoint);
  assert.equal(posts, 3); assert.equal(queries.length, 2); assert.equal(env.state.imageCreates.length, 0);
  assert.ok(result.sceneOutputs.a.videoUrl); assert.ok(result.sceneOutputs.b.videoUrl);
});

test('分阶段秘塔混合400：有上游task证据的错误仍保留pending，恢复不重复提交', async () => {
  const env = fixture();
  for (const scene of env.project.analysis.scenes) env.project.sceneOutputs[scene.id] = env.saved(scene);
  let posts = 0;
  const adapter = new MetasoVideoClient({ apiKey: 'test-video-secret', pollMs: 0, fetchImpl: async () => {
    posts++; return new Response(JSON.stringify({ error: { message: 'Invalid duration' }, task_id: 'possibly-accepted' }), { status: 400 });
  } });
  adapter.upload = env.provider.video.upload; env.provider.video = adapter;
  const operation = { phase: 'videos' };
  await assert.rejects(env.execute(operation), /HTTP 400/);
  assert.deepEqual(env.checkpoint().staged.videoPending, ['a','b'], '并行已启动的两个镜头都保留不确定提交记录');
  await assert.rejects(env.execute(operation, env.checkpoint()), /提交结果尚未确认/);
  assert.equal(posts, 2, '恢复不再次提交任一不确定镜头');
});

test('四分钟旧分镜工作台：图/视频独立镜头最多16并行，乱序完成仍按确认场景顺序拼接',async()=>{
  const env=fixture(),template=env.project.analysis.scenes[0];env.project.settings.duration=240;
  env.project.analysis.scenes=Array.from({length:16},(_,i)=>({...template,id:'shot-'+i,title:'镜头'+i,start:i*15,end:(i+1)*15}));
  let active=0,maximum=0;const peaks={};
  for(const kind of['image','video']){const generate=env.provider[kind].generate;env.provider[kind].generate=async input=>{maximum=Math.max(maximum,++active);const result=await generate(input);await delay(20-(Number(result.taskId?.split('-').at(-1))||1));active--;peaks[kind]=maximum;return result;};}
  const result=await env.execute({phase:'all'});assert.equal(result.result.mode,'live');assert.equal(env.state.imageCreates.length,16);assert.equal(env.state.videoCreates.length,16);assert.equal(peaks.image,16);assert.equal(peaks.video,16);assert.equal(active,0);
  assert.deepEqual(env.state.compositions[0].clips.map(clip=>clip.sceneId),env.project.analysis.scenes.map(scene=>scene.id));assert(env.state.videoCreates.every(input=>input.duration===15));
  const images=env.state.progress.filter(item=>/^分镜图片.*已保存$/.test(item.stage));assert.equal(images[0].value,5+35/16);assert.equal(images.at(-1).value,40);assert(env.state.progress.every((item,index)=>!index||item.value>=env.state.progress[index-1].value));
  env.project.settings.videoModel='Wan 3.0';await assert.rejects(env.execute({phase:'all'}),/超过60秒仅支持H3/);assert.equal(env.state.videoCreates.length,16);
});
