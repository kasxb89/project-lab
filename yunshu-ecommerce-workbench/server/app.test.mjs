import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import http from 'node:http';

const videoBytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(240, 1)]);
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
async function setup(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-test-'));
  let app = await createApp({ dataDir, providerMode: 'mock', stepMs: 12, ...options });
  let address = await app.listen(0); let base = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return {
    get app() { return app; },
    get base() { return base; },
    async call(path, { method = 'GET', body, status = 200, headers } = {}) {
      const response = await fetch(base + '/api' + path, { method, headers: body !== undefined ? { 'Content-Type': 'application/json', ...headers } : headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      const data = await response.json(); assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`); return data;
    },
    async upload(kind, { bytes = kind === 'reference' ? videoBytes : pngBytes, mime = kind === 'reference' ? 'video/mp4' : 'image/png', name = '测试素材', metadata = {}, status = 201 } = {}) {
      const form = new FormData(); form.append('file', new Blob([bytes], { type: mime }), name); form.append('kind', kind); form.append('metadata', JSON.stringify(metadata));
      const response = await fetch(base + '/api/assets', { method: 'POST', body: form });
      const data = await response.json(); assert.equal(response.status, status, JSON.stringify(data)); return data;
    },
    async wait(job) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const response = await fetch(base + '/api/jobs/' + job.id); const current = await response.json();
        if (!['queued', 'running'].includes(current.status)) return current;
        await delay(10);
      }
      assert.fail('模拟任务没有在测试期限内结束');
    },
    async restart(overrides = {}) { await app.close(); app = await createApp({ dataDir, providerMode: 'mock', stepMs: 12, ...options, ...overrides }); address = await app.listen(0); base = `http://127.0.0.1:${address.port}`; },
  };
}

async function beginSlowPost(env, path, {body={},status=202}={}) {
  const payload=JSON.stringify(body);
  const received = new Promise(resolve => env.app.server.once('request', () => setImmediate(resolve)));
  let request;
  const response = new Promise((resolve, reject) => {
    request = http.request(env.base + '/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, result => {
      const chunks = [];
      result.on('data', chunk => chunks.push(chunk));
      result.on('end', () => resolve({ status: result.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
      result.on('error', reject);
    });
    request.on('error', reject); request.write(payload.slice(0,1));
  });
  await received;
  return { async finish() { request.end(payload.slice(1)); const result = await response; assert.equal(result.status, status, JSON.stringify(result.body)); return result.body; } };
}

test('工作台报价不创建任务；确认指纹同时绑定项目输入和报价',async t=>{
  const env=await setup(t,{stepMs:1}),reference=await env.upload('reference');
  const project=await env.call('/projects',{method:'POST',body:{referenceId:reference.id,instruction:'原内容'},status:201});
  const quoted=await env.call(`/projects/${project.id}/quote`,{method:'POST',body:{kind:'analysis'}});
  assert.match(quoted.fingerprint,/^[a-f0-9]{64}$/);assert.match(quoted.confirmationFingerprint,/^[a-f0-9]{64}$/);
  assert.equal(quoted.mode,'mock');assert.equal(quoted.chargeable,false);assert.equal((await env.call('/jobs')).length,0);
  await env.call(`/projects/${project.id}`,{method:'PATCH',body:{instruction:'明确修改内容'}});
  const rejected=await env.call(`/projects/${project.id}/analyze`,{method:'POST',body:{quoteFingerprint:quoted.fingerprint,confirmationFingerprint:quoted.confirmationFingerprint},status:409});
  assert.equal(rejected.code,'WORKBENCH_QUOTE_CHANGED');assert.equal((await env.call('/jobs')).length,0);
  const fresh=await env.call(`/projects/${project.id}/quote`,{method:'POST',body:{kind:'analysis'}});
  await env.call(`/projects/${project.id}/analyze`,{method:'POST',body:{quoteFingerprint:fresh.fingerprint},status:409});
  const job=await env.call(`/projects/${project.id}/analyze`,{method:'POST',body:{quoteFingerprint:fresh.fingerprint,confirmationFingerprint:fresh.confirmationFingerprint},status:202});
  assert.equal((await env.wait(job)).status,'succeeded');
});

test('工作台报价绑定分镜与执行阶段，不能用图片阶段报价提交完整成片',async t=>{
  const env=await setup(t,{stepMs:1}),reference=await env.upload('reference');
  const project=await env.call('/projects',{method:'POST',body:{referenceId:reference.id},status:201});
  await env.wait(await env.call(`/projects/${project.id}/analyze`,{method:'POST',status:202}));
  const images=await env.call(`/projects/${project.id}/quote`,{method:'POST',body:{kind:'generation',phase:'images'}});
  await env.call(`/projects/${project.id}/quote`,{method:'POST',body:{kind:'generation',phase:'videos'},status:400});
  const complete=await env.call(`/projects/${project.id}/quote`,{method:'POST',body:{kind:'generation'}});
  assert.notEqual(images.confirmationFingerprint,complete.confirmationFingerprint);
  const result=await env.call(`/projects/${project.id}/generate`,{method:'POST',body:{quoteFingerprint:images.fingerprint,confirmationFingerprint:images.confirmationFingerprint},status:409});
  assert.equal(result.code,'WORKBENCH_QUOTE_CHANGED');assert.equal((await env.call('/jobs')).length,1);
  await env.call(`/projects/${project.id}/quote`,{method:'POST',body:{kind:'generation',phase:'images',sceneId:'missing-scene'},status:400});
  await env.call(`/projects/${project.id}/quote`,{method:'POST',body:{kind:'analysis',phase:'images'},status:400});
});

test('工作台重试单独报价并绑定原任务；仅有本地分析的取消任务不能伪称恢复',async t=>{
  const env=await setup(t,{stepMs:80}),reference=await env.upload('reference');
  const project=await env.call('/projects',{method:'POST',body:{referenceId:reference.id},status:201});
  const original=await env.call(`/projects/${project.id}/analyze`,{method:'POST',status:202});
  await env.call(`/jobs/${original.id}/cancel`,{method:'POST'});
  await env.call(`/jobs/${original.id}/quote`,{method:'POST',body:{action:'resume'},status:409});
  const quote=await env.call(`/jobs/${original.id}/quote`,{method:'POST',body:{action:'retry'}});
  const count=(await env.call('/jobs')).length;
  await env.call(`/jobs/${original.id}/retry`,{method:'POST',body:{quoteFingerprint:quote.fingerprint,confirmationFingerprint:'0'.repeat(64)},status:409});
  assert.equal((await env.call('/jobs')).length,count);
  const retry=await env.call(`/jobs/${original.id}/retry`,{method:'POST',body:{quoteFingerprint:quote.fingerprint,confirmationFingerprint:quote.confirmationFingerprint},status:202});
  assert.notEqual(retry.id,original.id);assert.equal((await env.wait(retry)).status,'succeeded');
});

test('工作台重试读取请求体期间换参考，完整读入后重新核对来源并零创建',async t=>{
  const env=await setup(t,{stepMs:80}),a=await env.upload('reference'),b=await env.upload('reference');
  const project=await env.call('/projects',{method:'POST',body:{referenceId:a.id},status:201});
  const original=await env.call(`/projects/${project.id}/analyze`,{method:'POST',status:202});await env.call(`/jobs/${original.id}/cancel`,{method:'POST'});
  const quote=await env.call(`/jobs/${original.id}/quote`,{method:'POST',body:{action:'retry'}});
  const pending=await beginSlowPost(env,`/jobs/${original.id}/retry`,{body:{quoteFingerprint:quote.fingerprint,confirmationFingerprint:quote.confirmationFingerprint},status:409});
  await env.call(`/projects/${project.id}`,{method:'PATCH',body:{referenceId:b.id}});
  const rejected=await pending.finish();assert.equal(rejected.code,'STALE_ANALYSIS_SNAPSHOT');assert.equal((await env.call('/jobs')).length,1);
});

test('分析请求读取过程中更换视频与关键帧，使用完成读取时的最新项目快照', async t => {
  const env = await setup(t, { stepMs: 1 });
  const referenceA = await env.upload('reference', { metadata: { duration: 11 } });
  const referenceB = await env.upload('reference', { metadata: { duration: 22 } });
  const frameA = await env.upload('frame'); const frameB = await env.upload('frame');
  const project = await env.call('/projects', { method: 'POST', body: { referenceId: referenceA.id, frameIds: [frameA.id] }, status: 201 });
  const pending = await beginSlowPost(env, `/projects/${project.id}/analyze`);
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { referenceId: referenceB.id, frameIds: [frameB.id], settings: { duration: 8 } } });
  const job = await pending.finish();
  assert.equal(job.snapshot.referenceId, referenceB.id); assert.deepEqual(job.snapshot.frameIds, [frameB.id]); assert.equal(job.snapshot.settings.duration, 8);
  assert.equal((await env.wait(job)).status, 'succeeded');
  const current = await env.call(`/projects/${project.id}`);
  assert.equal(current.referenceId, referenceB.id); assert.match(current.analysis.notes[1], /22 秒/);
  assert.equal(current.analysis.scenes[0].frameId, frameB.id); assert.equal(current.analysis.scenes[0].end, 8);
});

test('生成请求读取过程中编辑说明，执行及结果回写使用最新项目', async t => {
  const env = await setup(t, { stepMs: 1 }); const reference = await env.upload('reference');
  const project = await env.call('/projects', { method: 'POST', body: { referenceId: reference.id, instruction: '旧说明' }, status: 201 });
  await env.wait(await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 202 }));
  const pending = await beginSlowPost(env, `/projects/${project.id}/generate`);
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { instruction: '读取期间保存的新说明' } });
  const job = await pending.finish(); assert.equal(job.snapshot.instruction, '读取期间保存的新说明');
  assert.equal((await env.wait(job)).status, 'succeeded');
  const current = await env.call(`/projects/${project.id}`);
  assert.equal(current.status, 'completed'); assert.match(current.result.prompt, /读取期间保存的新说明/);
});

test('重启恢复的旧分析快照已与当前素材不同，结果只保留在任务历史', async t => {
  const env = await setup(t, { stepMs: 1 });
  const referenceA = await env.upload('reference', { metadata: { duration: 11 } });
  const referenceB = await env.upload('reference', { metadata: { duration: 22 } });
  const project = await env.call('/projects', { method: 'POST', body: { referenceId: referenceB.id }, status: 201 });
  const id = crypto.randomUUID(), date = new Date().toISOString();
  env.app.store.jobs.set(id, { id, projectId: project.id, kind: 'analysis', mode: 'mock', status: 'queued', progress: 0, events: [], createdAt: date, updatedAt: date, snapshot: { ...structuredClone(project), referenceId: referenceA.id } });
  await env.app.store.persist(); await env.restart();
  const completed = await env.wait({ id });
  assert.equal(completed.status, 'succeeded'); assert.match(completed.stage, /任务历史/); assert.match(completed.analysis.notes[1], /11 秒/);
  const current = await env.call(`/projects/${project.id}`);
  assert.equal(current.referenceId, referenceB.id); assert.equal(current.analysis, undefined); assert.equal(current.status, 'draft');
});

test('完整工作流：上传、分析、编辑、生成、快照、清单与持久化', async t => {
  const env = await setup(t, { stepMs: 25 });
  const info = await env.call('/providers'); assert.equal(info.mode, 'mock'); assert.equal(info.configured, false);
  const reference = await env.upload('reference', { metadata: { duration: 24, width: 1080, height: 1920 } });
  const product = await env.upload('product', { name: '先上传商品.png' });
  const product2 = await env.upload('product', { name: '后上传商品.png' });
  const frame1 = await env.upload('frame'); const frame2 = await env.upload('frame');
  const project = await env.call('/projects', { method: 'POST', body: { title: '商品替换', referenceId: reference.id, assetIds: [product2.id, product.id], frameIds: [frame1.id, frame2.id], instruction: '换成自己的商品' }, status: 201 });
  const analyze = await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 202 });
  assert.equal(analyze.mode, 'mock');
  const busy = await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 409 }); assert.equal(busy.code, 'PROJECT_BUSY');
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { title: '分析期间修改' }, status: 409 });
  const analysisJob = await env.wait(analyze); assert.equal(analysisJob.status, 'succeeded'); assert.equal(analysisJob.progress, 100);
  const review = await env.call(`/projects/${project.id}`); assert.equal(review.status, 'review');
  assert.equal(review.analysis.scenes.length, 2); assert.equal(review.analysis.scenes[0].frameId, frame1.id);
  assert.equal(review.analysis.scenes[0].start, 0); assert.equal(review.analysis.scenes[1].end, 12);
  assert.match(review.analysis.summary, /没有分析真实/); assert.match(review.analysis.notes[1], /24/);
  review.analysis.scenes[0].dialogue = '这是我们自己的产品。'; review.analysis.scenes[0].replacementPrompt = '保持构图，替换为绿色商品';
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { analysis: review.analysis, instruction: '执行时的说明' } });
  const generate = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 });
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { instruction: '任务开始后修改的草稿说明' } });
  assert.equal(generate.snapshot.instruction, '执行时的说明');
  await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 409 });
  const generated = await env.wait(generate); assert.equal(generated.status, 'succeeded'); assert.equal(generated.result.mode, 'mock');
  assert.equal(generated.result.videoUrl, reference.url); assert.match(generated.result.label, /原参考视频/);
  assert.match(generated.result.prompt, /绿色商品/); assert.match(generated.result.prompt, /执行时的说明/); assert.doesNotMatch(generated.result.prompt, /任务开始后修改/);
  assert.ok(generated.result.prompt.includes(`@商品1「后上传商品.png」(${product2.id})；@商品2「先上传商品.png」(${product.id})`));
  const manifestResponse = await fetch(env.base + generated.result.manifestUrl); assert.equal(manifestResponse.status, 200);
  assert.match(manifestResponse.headers.get('content-disposition'), /attachment/);
  const manifest = await manifestResponse.json(); assert.equal(manifest.project.instruction, '执行时的说明'); assert.equal(manifest.storyboard[0].frameUrl, frame1.url);
  await env.restart(); const persisted = await env.call(`/projects/${project.id}`);
  assert.equal(persisted.instruction, '任务开始后修改的草稿说明'); assert.equal(persisted.result, undefined);
  assert.equal((await env.call(`/jobs/${generate.id}`)).result.videoUrl, reference.url);
  assert.equal((await env.call(`/jobs/${generate.id}`)).status, 'succeeded');
  const cleared = await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { analysis: null, result: null, settings: { duration: 14 } } });
  assert.equal(cleared.status, 'draft'); assert.equal(cleared.analysis, undefined); assert.equal(cleared.result, undefined);
  await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 400 });
});

test('生成验证：缺少参考/分析、素材引用、时间轴间隙与总时长', async t => {
  const env = await setup(t);
  const empty = await env.call('/projects', { method: 'POST', body: {}, status: 201 });
  await env.call(`/projects/${empty.id}/analyze`, { method: 'POST', status: 400 });
  const ref = await env.upload('reference'); const product = await env.upload('product');
  await env.call('/projects', { method: 'POST', body: { referenceId: product.id }, status: 400 });
  await env.call(`/projects/${empty.id}`, { method: 'PATCH', body: { assetIds: ['missing'] }, status: 400 });
  await env.call(`/projects/${empty.id}`, { method: 'PATCH', body: { referenceId: ref.id, frameIds: [product.id] }, status: 400 });
  await env.call(`/projects/${empty.id}`, { method: 'PATCH', body: { referenceId: ref.id } });
  await env.call(`/projects/${empty.id}/generate`, { method: 'POST', status: 400 });
  const analyze = await env.call(`/projects/${empty.id}/analyze`, { method: 'POST', status: 202 }); await env.wait(analyze);
  const review = await env.call(`/projects/${empty.id}`); assert.equal(review.analysis.scenes.length, 6);
  const invalid = structuredClone(review.analysis); invalid.scenes[1].start += 0.2;
  await env.call(`/projects/${empty.id}`, { method: 'PATCH', body: { analysis: invalid } });
  const gap = await env.call(`/projects/${empty.id}/generate`, { method: 'POST', status: 400 }); assert.match(gap.error, /连续/);
  await env.call(`/projects/${empty.id}`, { method: 'PATCH', body: { analysis: review.analysis, settings: { duration: 13 } } });
  const mismatch = await env.call(`/projects/${empty.id}/generate`, { method: 'POST', status: 400 }); assert.match(mismatch.error, /13/);
  const wrongFrame = structuredClone(review.analysis); wrongFrame.scenes[0].frameId = product.id;
  await env.call(`/projects/${empty.id}`, { method: 'PATCH', body: { analysis: wrongFrame }, status: 400 });
  await env.call(`/projects/${empty.id}`, { method: 'PATCH', body: { referenceId: null, frameIds: [], analysis: null, result: null } });
  const reset = await env.call(`/projects/${empty.id}`); assert.equal(reset.analysis, undefined); assert.equal(reset.referenceId, undefined);
});

test('取消与重试：保留原快照、禁止重复任务、完成后不能取消或重试', async t => {
  const env = await setup(t, { stepMs: 35 }); const ref = await env.upload('reference');
  const project = await env.call('/projects', { method: 'POST', body: { referenceId: ref.id, instruction: '原始要求' }, status: 201 });
  const job = await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 202 });
  const cancelled = await env.call(`/jobs/${job.id}/cancel`, { method: 'POST' }); assert.equal(cancelled.status, 'cancelled');
  await delay(60); assert.equal((await env.call(`/jobs/${job.id}`)).status, 'cancelled');
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { instruction: '重试前的草稿改动' } });
  const retry = await env.call(`/jobs/${job.id}/retry`, { method: 'POST', status: 202 });
  assert.notEqual(retry.id, job.id); assert.equal(retry.snapshot.instruction, '原始要求');
  await env.call(`/jobs/${job.id}/retry`, { method: 'POST', status: 409 });
  const success = await env.wait(retry); assert.equal(success.status, 'succeeded');
  await env.call(`/jobs/${retry.id}/cancel`, { method: 'POST', status: 409 });
  await env.call(`/jobs/${retry.id}/retry`, { method: 'POST', status: 409 });
  assert.equal((await env.call(`/projects/${project.id}`)).instruction, '重试前的草稿改动');
  assert.equal((await env.call(`/jobs/${job.id}`)).status, 'cancelled');
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { settings: { duration: 20 }, analysis: null } });
  const stale = await env.call(`/jobs/${job.id}/retry`, { method: 'POST', status: 409 }); assert.equal(stale.code, 'STALE_ANALYSIS_SNAPSHOT');
});

test('旧生成任务不能对更换参考、素材、关键帧或输出设置的草稿重试', async t => {
  const env = await setup(t, { stepMs: 20 });
  const referenceA = await env.upload('reference'); const referenceB = await env.upload('reference');
  const productA = await env.upload('product'); const productB = await env.upload('product');
  const frameA = await env.upload('frame'); const frameB = await env.upload('frame');
  const project = await env.call('/projects', { method: 'POST', body: { referenceId: referenceA.id, assetIds: [productA.id], frameIds: [frameA.id] }, status: 201 });
  await env.wait(await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 202 }));
  const generation = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 });
  await env.call(`/jobs/${generation.id}/cancel`, { method: 'POST' });
  const validRetry = await env.call(`/jobs/${generation.id}/retry`, { method: 'POST', status: 202 });
  assert.equal((await env.wait(validRetry)).status, 'succeeded');
  const original = generation.snapshot;
  const variants = [
    { referenceId: referenceB.id }, { assetIds: [productB.id] }, { frameIds: [frameB.id] },
    { settings: { ...original.settings, duration: 15 } }, { settings: { ...original.settings, resolution: '1080p' } },
  ];
  for (const variant of variants) {
    await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { referenceId: original.referenceId, assetIds: original.assetIds, frameIds: original.frameIds, settings: original.settings, analysis: null, result: null, ...variant } });
    const rejected = await env.call(`/jobs/${generation.id}/retry`, { method: 'POST', status: 409 });
    assert.equal(rejected.code, 'STALE_GENERATION_SNAPSHOT');
    assert.equal((await env.call(`/projects/${project.id}`)).result, undefined);
  }
  const old = await env.call(`/jobs/${generation.id}`); assert.equal(old.status, 'cancelled'); assert.equal(old.snapshot.referenceId, referenceA.id);
});

test('运行中改变素材或输出设置，旧结果仅保留在任务历史；历史模式固定', async t => {
  const env = await setup(t, { stepMs: 25 }); const reference = await env.upload('reference');
  const productA = await env.upload('product'); const productB = await env.upload('product');
  const project = await env.call('/projects', { method: 'POST', body: { referenceId: reference.id, assetIds: [productA.id] }, status: 201 });
  await env.wait(await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 202 }));
  const generation = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 202 });
  await env.call(`/projects/${project.id}`, { method: 'PATCH', body: { assetIds: [productB.id], settings: { duration: 20 }, analysis: null, result: null } });
  const completed = await env.wait(generation); assert.equal(completed.status, 'succeeded'); assert.equal(completed.mode, 'mock');
  assert.equal(completed.result.videoUrl, reference.url); assert.match(completed.stage, /任务历史/);
  const draft = await env.call(`/projects/${project.id}`); assert.equal(draft.result, undefined); assert.equal(draft.status, 'draft');
  assert.deepEqual(draft.assetIds, [productB.id]); assert.equal(draft.settings.duration, 20);
  const manifest = await (await fetch(env.base + completed.result.manifestUrl)).json();
  assert.deepEqual(manifest.project.assetIds, [productA.id]); assert.equal(manifest.project.settings.duration, 12);
  await env.restart({ providerMode: 'live' }); assert.equal((await env.call('/providers')).mode, 'live');
  const historical = await env.call(`/jobs/${generation.id}`, { status: 409 }); assert.equal(historical.code, 'SIMULATED_RECORD_UNAVAILABLE');
});

test('服务重启：中断任务转为可重试失败，原素材可继续访问', async t => {
  const env = await setup(t, { stepMs: 100 }); const ref = await env.upload('reference');
  const project = await env.call('/projects', { method: 'POST', body: { referenceId: ref.id }, status: 201 });
  const job = await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 202 });
  await env.restart(); const interrupted = await env.call(`/jobs/${job.id}`);
  assert.equal(interrupted.status, 'failed'); assert.match(interrupted.error, /重启/); assert.equal((await env.call(`/projects/${project.id}`)).status, 'failed');
  const retry = await env.call(`/jobs/${job.id}/retry`, { method: 'POST', status: 202 }); assert.equal((await env.wait(retry)).status, 'succeeded');
  const response = await fetch(env.base + ref.url); assert.deepEqual(Buffer.from(await response.arrayBuffer()), videoBytes);
});

test('上传限制、路径安全、媒体 Range、下载及统一错误 JSON', async t => {
  const env = await setup(t, { maxUploadBytes: 1024 });
  await env.upload('reference', { bytes: pngBytes, mime: 'image/png', status: 415 });
  await env.upload('product', { bytes: Buffer.from('pretend png'), mime: 'image/png', status: 415 });
  await env.upload('reference', { bytes: Buffer.alloc(1100), status: 413 });
  await env.upload('frame', { metadata: { width: -1 }, status: 400 });
  const reference = await env.upload('reference', { name: '../../reference.mp4' }); assert.equal(reference.name, 'reference.mp4');
  const range = await fetch(env.base + reference.url, { headers: { Range: 'bytes=4-11' } });
  assert.equal(range.status, 206); assert.equal(range.headers.get('content-range'), `bytes 4-11/${videoBytes.length}`); assert.deepEqual(Buffer.from(await range.arrayBuffer()), videoBytes.subarray(4, 12));
  const suffix = await fetch(env.base + reference.url, { headers: { Range: 'bytes=-5' } }); assert.equal(suffix.status, 206); assert.equal((await suffix.arrayBuffer()).byteLength, 5);
  const badRange = await fetch(env.base + reference.url, { headers: { Range: 'bytes=9999-' } }); assert.equal(badRange.status, 416); assert.equal(typeof (await badRange.json()).error, 'string');
  const head = await fetch(env.base + reference.url, { method: 'HEAD' }); assert.equal(head.status, 200); assert.equal(head.headers.get('content-length'), String(videoBytes.length));
  const download = await fetch(env.base + `/api/assets/${reference.id}/download`); assert.match(download.headers.get('content-disposition'), /attachment/);
  await env.call('/assets/not-real/file', { status: 404 }); await env.call('/projects/not-real', { status: 404 });
  await env.call('/projects', { method: 'POST', body: {}, headers: { Origin: 'https://unrelated.example' }, status: 403 });
  const traversal = await fetch(env.base + '/api/assets/%2e%2e%2fstore.json/file'); assert.equal(traversal.status, 404);
  const malformed = await fetch(env.base + '/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }); assert.equal(malformed.status, 400); assert.match((await malformed.json()).error, /JSON/);
});

test('live 未配置时分析与生成均在创建任务前拒绝，不返回示例分镜', async t => {
  const env = await setup(t, { providerMode: 'live' }); const info = await env.call('/providers'); assert.equal(info.mode, 'live'); assert.equal(info.configured, false);
  const reference = await env.upload('reference'); const project = await env.call('/projects', { method: 'POST', body: { referenceId: reference.id }, status: 201 });
  const analyzed = await env.call(`/projects/${project.id}/analyze`, { method: 'POST', status: 503 });
  assert.equal(analyzed.code, 'ANALYSIS_NOT_CONFIGURED');
  assert.equal((await env.call(`/projects/${project.id}`)).analysis, undefined);
  const refused = await env.call(`/projects/${project.id}/generate`, { method: 'POST', status: 503 }); assert.equal(refused.code, 'PROVIDER_NOT_CONFIGURED');
  assert.equal((await env.call('/jobs')).length, 0);
});
