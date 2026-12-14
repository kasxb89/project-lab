import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from './app.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
import { IMAGE_SET_MODULES } from './creative-tools.mjs';

// Only localhost receives real HTTP requests. Every model request is intercepted
// here, including failures after an upstream has accepted a billable submission.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
const reply = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const active = task => ['queued', 'running'].includes(task.status);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(check) {
  for (let attempt = 0; attempt < 300; attempt++) { const value = await check(); if (value) return value; await delay(10); }
  assert.fail('本地测试条件没有在期限内完成');
}
function fakeUpstream(knobs = {}) {
  const state = { creates: [], uploads: [], polls: [], downloads: [], releases: [], hold: false, failPoll: knobs.failPoll, failDownload: knobs.failDownload, videoCreates: [], videoPolls: [], videoFailPoll: knobs.videoFailPoll, failCompose: knobs.failCompose };
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address));
    if (url.hostname === 'video.invalid') {
      options.signal?.throwIfAborted();assert.equal(new Headers(options.headers).get('Authorization'),'Bearer fake-video-key');
      if (url.pathname === '/v2/video_generation' && options.method === 'POST') { state.videoCreates.push(JSON.parse(options.body));return reply({task_id:`video-${state.videoCreates.length}`}); }
      const match=/^\/v2\/query\/video_generation\/(video-\d+)$/.exec(url.pathname);
      if(match&&(!options.method||options.method==='GET')){state.videoPolls.push(match[1]);if(state.videoFailPoll===match[1]){state.videoFailPoll=undefined;throw new Error('测试：已提交视频轮询断网');}return reply({task:{status:'success',content:{url:`https://results.invalid/${match[1]}.mp4`}}});}
      assert.fail('未实现的假视频上游请求');
    }
    assert.equal(url.hostname, 'image.invalid', '禁止测试绕过假上游');
    options.signal?.throwIfAborted();
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer fake-image-key');
    if (url.pathname === '/v1/uploads/images' && options.method === 'POST') {
      state.uploads.push(options.body.get('file').name); return reply({ success: true, data: { url: 'https://uploads.invalid/reference.png' } });
    }
    if (url.pathname === '/v1/images/generations' && options.method === 'POST') {
      state.creates.push(JSON.parse(options.body));
      if (knobs.ambiguous) throw new Error('测试：上游接受请求后连接断开');
      return reply({ id: `image-${state.creates.length}`, status: 'queued' });
    }
    const match = /^\/v1\/images\/generations\/(image-\d+)$/.exec(url.pathname);
    if (match && (!options.method || options.method === 'GET')) {
      const id = match[1]; state.polls.push(id);
      if (state.failPoll === id) { state.failPoll=undefined;throw new Error('测试：已提交生图轮询断网'); }
      if (knobs.failFirst && id === 'image-1') return reply({ id, status: 'failed', error: { code: 'GENERATION_FAILED', message: '明确远端失败 fake-image-key' } });
      if (state.hold) {
        const pending = deferred(); state.releases.push(() => pending.resolve(reply({ id, status: 'completed', result: { data: [{ url: `https://results.invalid/${id}.png` }] } })));
        // Ignore abort deliberately: a late remote success must not publish locally.
        return pending.promise;
      }
      return reply({ id, status: 'completed', result: { data: [{ url: `https://results.invalid/${id}.png` }] } });
    }
    assert.fail(`没有实现的假上游请求：${options.method || 'GET'} ${url.pathname}`);
  };
  return { state, fetchImpl };
}
async function setup(t, knobs = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-workspace-http-'));
  const { state, fetchImpl } = fakeUpstream(knobs);
  const mediaFiles = {
    async ready(signal) { signal?.throwIfAborted(); await mkdir(join(dataDir, 'outputs'), { recursive: true }); },
    async image(asset, signal) { signal?.throwIfAborted(); return { bytes: await readFile(join(dataDir, 'assets', asset.id)), name: `${asset.id}.png`, mime: 'image/png' }; },
    async download(address, type, signal) { signal?.throwIfAborted(); assert.equal(new URL(address).hostname, 'results.invalid'); state.downloads.push(address);if(state.failDownload){state.failDownload=false;throw new Error('测试：结果下载断开');}return { bytes: type==='video'?mp4:png, mime: type==='video'?'video/mp4':'image/png' }; },
    async normalizeClip(output, settings) { return { ...output, duration: settings.duration }; },
    async composeClips(clips, settings) { if(state.failCompose)throw new Error('测试：本地合成失败');return { bytes:mp4,duration:settings.duration }; },
  };
  const options = { dataDir, providerMode: 'live', providerConfig: { imageProvider: 'toapis', imageKey: 'fake-image-key', imageBaseUrl: 'https://image.invalid/v1', pollMs: 1, timeoutMs: 1500, ...knobs.config }, fetchImpl, mediaFiles };
  let app = await createApp(options), address = await app.listen(0), base = `http://127.0.0.1:${address.port}`;
  t.after(async () => { state.hold = false; state.releases.forEach(release => release()); await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200 } = {}) => {
    const response = await fetch(base + '/api' + path, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    const value = await response.json(); assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(value)}`); return value;
  };
  return {
    state, dataDir, call, get app() { return app; }, get base() { return base; },
    async upload({ bytes = png, kind = 'product', mime = 'image/png', name = '商品.png', metadata = {} } = {}) {
      const form = new FormData(); form.append('file', new Blob([bytes], { type: mime }), name); form.append('kind', kind); form.append('metadata', JSON.stringify(metadata));
      const response = await fetch(base + '/api/assets', { method: 'POST', body: form }); const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value;
    },
    async wait(id) { return until(async () => { const task = await call(`/creative/jobs/${id}`); return active(task) ? undefined : task; }); },
    async restart() { await app.close(); app = await createApp(options); address = await app.listen(0); base = `http://127.0.0.1:${address.port}`; },
  };
}
const imageInput = assetIds => ({ tool: 'image', prompt: '保持商品包装，生成白色背景主图', assetIds, settings: { ratio: '1:1', imageResolution: '1k', format: 'png' } });

test('records HTTP：隔离类型、修改、归档与恢复，非法 PATCH 原子性和重启持久化', async t => {
  const env = await setup(t);
  const library = await env.call('/records/library', { method: 'POST', body: { title: '产品资产', data: { description: '说明', items: [1, 2] } }, status: 201 });
  const title = await env.call('/records/invoice-title', { method: 'POST', body: { title: '企业抬头', data: { company: '测试企业', taxId: 'TEST123' } }, status: 201 });
  assert.equal((await env.call('/records/library')).length, 1); assert.equal((await env.call('/records/invoice-title'))[0].id, title.id);
  await env.call(`/records/prompt/${library.id}`, { status: 404 });
  await env.call('/records/unsupported', { status: 400 });
  await env.call(`/records/library/${library.id}`, { method: 'PATCH', body: { title: '不应部分保存', data: [] }, status: 400 });
  assert.equal((await env.call(`/records/library/${library.id}`)).title, '产品资产');
  await env.call(`/records/library/${library.id}`, { method: 'PATCH', body: { title: '也不应保存', archived: 'yes' }, status: 400 });
  assert.equal((await env.call(`/records/library/${library.id}`)).title, '产品资产');
  const updated = await env.call(`/records/library/${library.id}`, { method: 'PATCH', body: { title: '新名称', data: { description: '新说明' } } });
  assert.deepEqual(updated.data, { description: '新说明' });
  await env.call(`/records/library/${library.id}`, { method: 'DELETE' });
  assert.deepEqual(await env.call('/records/library'), []); assert.equal((await env.call('/records/library?archived=1'))[0].archived, true);
  await env.call(`/records/library/${library.id}`, { method: 'PATCH', body: { archived: false } });
  await env.restart(); assert.equal((await env.call('/records/library'))[0].title, '新名称'); assert.equal((await env.call('/records/invoice-title'))[0].data.taxId, 'TEST123');
});

test('资产档案 HTTP：库归属、重命名与归档持久化，别名/来源不允许覆盖', async t => {
  const env = await setup(t), asset = await env.upload();
  const library = await env.call('/records/library', { method: 'POST', body: { title: '资产库' }, status: 201 });
  const prompt = await env.call('/records/prompt', { method: 'POST', body: { title: '不是资产库' }, status: 201 });
  await env.call(`/assets/${asset.id}`, { method: 'PATCH', body: { name: '不应保存', libraryId: prompt.id }, status: 400 });
  assert.equal((await env.call('/assets'))[0].name, asset.name);
  await env.call(`/assets/${asset.id}`, { method: 'PATCH', body: { name: '同样不应保存', archived: 1 }, status: 400 });
  assert.equal((await env.call('/assets'))[0].name, asset.name);
  const changed = await env.call(`/assets/${asset.id}`, { method: 'PATCH', body: { name: '新商品.png', libraryId: library.id, archived: true, alias: '@篡改', source: 'generated', url: 'https://invalid.example' } });
  assert.equal(changed.alias, asset.alias); assert.equal(changed.source, 'upload'); assert.equal(changed.url, asset.url); assert.equal(changed.libraryId, library.id);
  await env.call(`/records/library/${library.id}`, { method: 'DELETE' });
  await env.call(`/assets/${asset.id}`, { method: 'PATCH', body: { libraryId: library.id }, status: 400 });
  await env.call(`/assets/${asset.id}`, { method: 'PATCH', body: { libraryId: null, archived: false } });
  await env.restart(); const saved = (await env.call('/assets')).find(item => item.id === asset.id);
  assert.equal(saved.name, '新商品.png'); assert.equal(saved.archived, false); assert.equal(saved.libraryId, null); assert.equal(saved.alias, asset.alias);
});

test('creative HTTP：假上游真实协议、不可注入 checkpoint，结果资产与任务持久化', async t => {
  const env = await setup(t), asset = await env.upload();
  const task = await env.call('/creative/jobs', { method: 'POST', body: { ...imageInput([asset.id]), id: crypto.randomUUID(), status: 'succeeded', outputs: [asset], checkpoint: { startedAt: 'spoof' } }, status: 202 });
  const result = await env.wait(task.id);
  assert.equal(result.status, 'succeeded'); assert.equal(result.outputs.length, 1); assert.equal(env.state.creates.length, 1);
  assert.equal(env.state.uploads.length, 1); assert.match(env.state.creates[0].prompt, new RegExp(asset.alias));
  assert.equal(result.checkpoint.taskIds['image:0:0'], 'image-1'); assert.equal(result.checkpoint.completed['image:0:0'], true);
  const output = result.outputs[0]; assert.equal(output.source, 'generated'); assert.equal(output.taskId, task.id);
  const file = await fetch(env.base + output.url); assert.equal(file.status, 200); assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
  assert.equal((await env.call('/assets')).filter(item => item.id === output.id).length, 1);
  await env.call(`/creative/jobs/${task.id}/cancel`, { method: 'POST', status: 409 });
  await env.call(`/creative/jobs/${task.id}/retry`, { method: 'POST', status: 409 });
  await env.restart(); assert.equal((await env.call(`/creative/jobs/${task.id}`)).status, 'succeeded'); assert.equal((await env.call('/creative/jobs'))[0].outputs[0].id, output.id);
  assert.equal(env.state.creates.length, 1);
});

test('creative HTTP：输入错误返回400且不会建立任务或提交上游', async t => {
  const env = await setup(t);
  await env.call('/creative/jobs', { method: 'POST', body: { tool: 'image', prompt: '' }, status: 400 });
  await env.call('/creative/jobs', { method: 'POST', body: imageInput([crypto.randomUUID()]), status: 400 });
  await env.call('/creative/jobs', { method: 'POST', body: { tool: 'frames', assetIds: [] }, status: 400 });
  assert.deepEqual(await env.call('/creative/jobs'), []); assert.equal(env.state.creates.length, 0);
});

test('creative HTTP：已确认远端失败可以新任务重生成；并发重试只接受一次', async t => {
  const env = await setup(t, { failFirst: true });
  const original = await env.call('/creative/jobs', { method: 'POST', body: imageInput([]), status: 202 });
  const failed = await env.wait(original.id); assert.equal(failed.status, 'failed'); assert.equal(failed.checkpoint.taskIds['image:0:0'], 'image-1');
  assert.doesNotMatch(failed.error, /fake-image-key/); env.state.hold = true;
  const requests = await Promise.all([0, 1].map(async () => { const response = await fetch(env.base + `/api/creative/jobs/${original.id}/retry`, { method: 'POST' }); return { status: response.status, body: await response.json() }; }));
  assert.deepEqual(requests.map(item => item.status).sort(), [202, 409]);
  const retry = requests.find(item => item.status === 202).body;
  assert.notEqual(retry.id, original.id); assert.equal(retry.retryOf, original.id); assert.equal(retry.checkpoint, undefined);
  await until(() => env.state.releases.length); assert.equal(env.state.creates.length, 2);
  env.state.hold = false; env.state.releases.forEach(release => release());
  assert.equal((await env.wait(retry.id)).status, 'succeeded'); assert.equal((await env.call(`/creative/jobs/${original.id}`)).status, 'failed');
});

test('creative HTTP：提交响应丢失后禁止自动重试，重启仍保留核账 checkpoint', async t => {
  const env = await setup(t, { ambiguous: true });
  const task = await env.call('/creative/jobs', { method: 'POST', body: imageInput([]), status: 202 });
  const failed = await env.wait(task.id); assert.equal(failed.status, 'failed'); assert.equal(failed.checkpoint.pending['image:0:0'], true); assert.equal(failed.checkpoint.taskIds['image:0:0'], undefined);
  const retry = await env.call(`/creative/jobs/${task.id}/retry`, { method: 'POST', status: 409 }); assert.equal(retry.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
  await env.restart(); await env.call(`/creative/jobs/${task.id}/retry`, { method: 'POST', status: 409 });
  assert.equal(env.state.creates.length, 1); assert.equal((await env.call('/creative/jobs')).length, 1);
  for(const allowNewSubmissions of [false,true]){const blocked=await env.call(`/creative/jobs/${task.id}/resume`,{method:'POST',body:{allowNewSubmissions},status:409});assert.equal(blocked.code,'AMBIGUOUS_UPSTREAM_SUBMISSION');}
  assert.equal((await env.call(`/creative/jobs/${task.id}`)).recovery.available,false);assert.equal(env.state.creates.length,1);
});

test('creative resume HTTP：已知ID跨重启只查询原生图任务，并发恢复只接受一次',async t=>{
 const env=await setup(t,{failPoll:'image-1'}),asset=await env.upload();
 const original=await env.call('/creative/jobs',{method:'POST',body:imageInput([asset.id]),status:202});const failed=await env.wait(original.id);assert.equal(failed.status,'failed');assert.deepEqual(failed.recovery,{available:true,requiresNewSubmissions:false,unsubmittedSteps:[]});
 await env.restart();env.state.hold=true;
 const responses=await Promise.all([0,1].map(async()=>{const response=await fetch(env.base+`/api/creative/jobs/${original.id}/resume`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});return{status:response.status,task:await response.json()};}));assert.deepEqual(responses.map(x=>x.status).sort(),[202,409]);assert.equal(responses.find(x=>x.status===202).task.id,original.id);
 await until(()=>env.state.releases.length);assert.equal(env.state.creates.length,1);assert.equal(env.state.uploads.length,1);env.state.hold=false;env.state.releases.forEach(release=>release());
 const result=await env.wait(original.id);assert.equal(result.status,'succeeded');assert.equal(result.outputs.length,1);assert.equal(env.state.creates.length,1);assert.equal(env.state.uploads.length,1);assert.equal((await env.call('/creative/jobs')).length,1);
 await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{},status:409});
});

test('creative resume HTTP：取消已提交任务后可继续查询同一ID，不重新计费',async t=>{
 const env=await setup(t);env.state.hold=true;const original=await env.call('/creative/jobs',{method:'POST',body:imageInput([]),status:202});await until(()=>env.state.releases.length);
 const cancelled=await env.call(`/creative/jobs/${original.id}/cancel`,{method:'POST',body:{}});assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.recovery.available,true);
 env.state.hold=false;env.state.releases.forEach(release=>release());await env.restart();await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{},status:202});const done=await env.wait(original.id);assert.equal(done.status,'succeeded');assert.equal(env.state.creates.length,1);assert.equal(done.checkpoint.taskIds['image:0:0'],'image-1');assert.equal(done.outputs.length,1);
});

test('creative resume HTTP：未提交后续套图需明确允许收费，已完成图与已知ID不重发',async t=>{
 const env=await setup(t,{failPoll:'image-2'}),product=await env.upload();const input={...imageInput([product.id]),tool:'image-set',modules:[3,0,0,0,0,0,0,0,0],planConfirmed:true,imagePlan:{productName:'测试商品',productDescription:'参考商品包装',sellingPoints:['依据实物外观'],audience:'普通消费者',visualStyle:'白色背景自然光',identityConstraints:'保持包装文字和结构',modules:IMAGE_SET_MODULES.map(name=>({name,prompt:'保持商品身份，按模块构图'}))}};
 const original=await env.call('/creative/jobs',{method:'POST',body:input,status:202});const failed=await env.wait(original.id);assert.equal(failed.outputs.length,1);assert.deepEqual(failed.recovery,{available:true,requiresNewSubmissions:true,unsubmittedSteps:['image:0:2']});const first=failed.outputs[0].id;
 const blocked=await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{},status:409});assert.equal(blocked.code,'NEW_SUBMISSIONS_REQUIRED');assert.equal(env.state.creates.length,2);
 await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{allowNewSubmissions:'yes'},status:400});await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{allowNewSubmissions:true,checkpoint:{}},status:400});
 await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{allowNewSubmissions:true},status:202});const done=await env.wait(original.id);assert.equal(done.status,'succeeded');assert.equal(done.outputs.length,3);assert.equal(done.outputs[0].id,first);assert.equal(env.state.creates.length,3);assert.deepEqual(env.state.polls,['image-1','image-2','image-2','image-3']);
});

test('creative video resume HTTP：60秒第二段已知ID恢复，只查询缺失段再合成最终成片',async t=>{
 const env=await setup(t,{videoFailPoll:'video-2',config:{videoKey:'fake-video-key',videoBaseUrl:'https://video.invalid'}});
 const original=await env.call('/creative/jobs',{method:'POST',body:{tool:'video',prompt:'60秒商品广告',settings:{duration:60,resolution:'768P',ratio:'9:16',audio:false}},status:202});const failed=await env.wait(original.id);assert.equal(failed.status,'failed');assert.equal(failed.outputs.length,1);assert.equal(failed.outputs[0].outputRole,'segment');assert.equal(failed.metadata.finalOutputId,null);assert.equal(failed.recovery.requiresNewSubmissions,false);const first=failed.outputs[0].id;
 await env.restart();await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{},status:202});const done=await env.wait(original.id);assert.equal(done.status,'succeeded');assert.equal(done.outputs.length,3);assert.equal(done.outputs[0].outputRole,'final');assert.equal(done.outputs[1].id,first);assert.equal(done.metadata.finalOutputId,done.outputs[0].id);assert.equal(env.state.videoCreates.length,2);assert.deepEqual(env.state.videoPolls,['video-1','video-2','video-2']);
});

test('creative video compose resume HTTP：只有本地合成失败，恢复零上游请求并保留片段来源',async t=>{
 const env=await setup(t,{failCompose:true,config:{videoKey:'fake-video-key',videoBaseUrl:'https://video.invalid'}});
 const original=await env.call('/creative/jobs',{method:'POST',body:{tool:'video',prompt:'60秒商品广告',settings:{duration:60}},status:202});const failed=await env.wait(original.id);assert.equal(failed.outputs.length,2);assert(failed.outputs.every(asset=>asset.outputRole==='segment'));assert.equal(failed.metadata.finalOutputId,null);const ids=failed.outputs.map(a=>a.id),queries=env.state.videoPolls.length;
 env.state.failCompose=false;await env.restart();await env.call(`/creative/jobs/${original.id}/resume`,{method:'POST',body:{},status:202});const done=await env.wait(original.id);assert.equal(done.status,'succeeded');assert.deepEqual(done.outputs.slice(1).map(a=>a.id),ids);assert.equal(done.outputs[0].outputRole,'final');assert.equal(env.state.videoCreates.length,2);assert.equal(env.state.videoPolls.length,queries);
});

test('creative HTTP：取消运行任务后迟到成功不会发成品或改变终态', async t => {
  const env = await setup(t); env.state.hold = true;
  const task = await env.call('/creative/jobs', { method: 'POST', body: imageInput([]), status: 202 });
  await until(() => env.state.releases.length);
  await env.call(`/creative/jobs/${task.id}/cancel`, { method: 'POST' });
  env.state.hold = false; env.state.releases.forEach(release => release()); await delay(40);
  const cancelled = await env.call(`/creative/jobs/${task.id}`); assert.equal(cancelled.status, 'cancelled'); assert.deepEqual(cancelled.outputs, []);
  assert.deepEqual(await env.call('/assets'), []); assert.equal(env.state.downloads.length, 0); assert.equal(env.state.creates.length, 1);
});

test('creative HTTP：排队持久化期间取消，尚未安装controller也不得提交上游', async t => {
  const env = await setup(t), entered = deferred(), release = deferred();
  const persist = env.app.store.persist.bind(env.app.store); let blocked = false;
  env.app.store.persist = async () => {
    if (!blocked && [...env.app.store.creativeJobs.values()].some(item => item.status === 'queued')) { blocked = true; entered.resolve(); await release.promise; }
    return persist();
  };
  t.after(() => release.resolve());
  const posting = env.call('/creative/jobs', { method: 'POST', body: imageInput([]), status: 202 });
  await entered.promise;
  const task = (await env.call('/creative/jobs'))[0]; assert.equal(task.status, 'queued');
  await env.call(`/creative/jobs/${task.id}/cancel`, { method: 'POST' }); release.resolve(); await posting; await delay(30);
  assert.equal((await env.call(`/creative/jobs/${task.id}`)).status, 'cancelled'); assert.equal(env.state.creates.length, 0);
});

test('local media HTTP：真实逐秒抽帧保存来源与时间戳，重启后文件仍可读取', async t => {
  const ffmpeg = await findFfmpeg(), run = promisify(execFile);
  try { await run(ffmpeg, ['-version']); } catch { t.skip('FFmpeg 未安装'); return; }
  const env = await setup(t, { config: { ffmpegPath: ffmpeg } });
  const fixture = join(env.dataDir, 'source.mp4');
  await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:size=160x120:rate=24', '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', fixture], { timeout: 20000 });
  const source = await env.upload({ bytes: await readFile(fixture), kind: 'reference', mime: 'video/mp4', name: '真实源.mp4', metadata: { duration: 999 } });
  const task = await env.call('/creative/jobs', { method: 'POST', body: { tool: 'frames', assetIds: [source.id], settings: { mode: 'per-second', interval: 1 } }, status: 202 });
  const result = await env.wait(task.id); assert.equal(result.status, 'succeeded', result.error); assert.equal(result.mode, 'local');
  assert.deepEqual(result.outputs.map(output => output.timestamp), [0, 1, 2]); assert.equal(env.state.creates.length, 0);
  for (const output of result.outputs) { assert.equal(output.source, 'generated'); assert.equal(output.kind, 'frame'); assert.equal(output.processing.method, 'ffmpeg-local'); assert.deepEqual(output.processing.sourceAssetIds, [source.id]); assert.equal(output.processing.taskId, task.id); }
  assert.equal((await env.call('/assets')).length, 4); await env.restart();
  const saved = await env.call(`/creative/jobs/${task.id}`); assert.equal(saved.mode, 'local');
  const file = await fetch(env.base + saved.outputs[1].url); assert.equal(file.status, 200); assert.equal(file.headers.get('content-type'), 'image/png'); assert.deepEqual(Buffer.from(await file.arrayBuffer()).subarray(0, 8), png.subarray(0, 8));
});

test('local editor HTTP：独立音频上传、延时变速混轨和来源持久化，未配置模型也能导出', async t => {
  const ffmpeg = await findFfmpeg(), run = promisify(execFile);
  try { await run(ffmpeg, ['-version']); } catch { t.skip('FFmpeg 未安装'); return; }
  const env = await setup(t, { config: { ffmpegPath: ffmpeg, imageKey: undefined, videoKey: undefined } });
  const videoFile = join(env.dataDir, 'silent.mp4'), audioFile = join(env.dataDir, 'tone.wav');
  await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:size=160x120:rate=24', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', videoFile], { timeout: 20000 });
  await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2', '-c:a', 'pcm_s16le', audioFile], { timeout: 20000 });
  const video = await env.upload({ bytes: await readFile(videoFile), kind: 'reference', mime: 'video/mp4', name: '静音源.mp4' });
  const audio = await env.upload({ bytes: await readFile(audioFile), kind: 'audio', mime: 'audio/wav', name: '真实音频.wav', metadata: { duration: 999 } });
  assert.equal(audio.kind, 'audio'); assert.equal(audio.alias, '@音频1');
  const settings = { ratio: '1:1', resolution: '480p', fps: 30, audio: true, audioTracks: [{ id: audio.id, start: 0, end: 2, offset: 0.5, speed: 2, volume: 0.5 }] };
  const input = { tool: 'editor', clips: [{ id: video.id, start: 0, end: 2 }], settings };
  await env.call('/creative/jobs', { method: 'POST', body: { ...input, settings: { ...settings, audioTracks: [{ ...settings.audioTracks[0], offset: -1 }] } }, status: 400 });
  assert.deepEqual(await env.call('/creative/jobs'), []);
  const task = await env.call('/creative/jobs', { method: 'POST', body: input, status: 202 });
  const result = await env.wait(task.id); assert.equal(result.status, 'succeeded', result.error); assert.equal(result.mode, 'local');
  assert.deepEqual(result.settings.audioTracks, settings.audioTracks); assert.deepEqual([...result.assetIds].sort(), [audio.id, video.id].sort());
  const output = result.outputs[0]; assert(Math.abs(output.duration - 2) < 0.04); assert.equal(output.width, 480); assert.equal(output.height, 480);
  assert.deepEqual([...output.processing.sourceAssetIds].sort(), [audio.id, video.id].sort()); assert.equal(output.processing.method, 'ffmpeg-local');
  const response = await fetch(env.base + output.url); assert.equal(response.status, 200); const renderedFile = join(env.dataDir, 'rendered.mp4'); await writeFile(renderedFile, Buffer.from(await response.arrayBuffer()));
  const pcm = (await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', renderedFile, '-map', '0:a:0', '-f', 's16le', '-ac', '1', '-ar', '48000', 'pipe:1'], { encoding: 'buffer', timeout: 20000 })).stdout;
  const rms = (start, end) => { let sum = 0, count = 0; for (let position = Math.round(start * 48000) * 2; position < Math.min(pcm.length, Math.round(end * 48000) * 2); position += 2) { sum += pcm.readInt16LE(position) ** 2; count++; } return Math.sqrt(sum / count); };
  assert(rms(0.1, 0.4) < 5); assert(rms(0.7, 1.2) > 600); assert(rms(1.7, 1.9) < 5);
  assert.equal(env.state.creates.length, 0); assert.equal(env.state.uploads.length, 0);
  await env.restart(); const saved = await env.call(`/creative/jobs/${task.id}`); assert.deepEqual(saved.settings.audioTracks, settings.audioTracks);
  assert.equal((await env.call('/assets')).find(asset => asset.id === output.id).processing.tool, 'editor'); assert.equal((await fetch(env.base + output.url)).status, 200);
});
