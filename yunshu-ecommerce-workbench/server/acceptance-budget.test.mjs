import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAcceptanceBudgetFetch } from './acceptance-budget.mjs';

const endpoints = {
  analysis: 'https://vision.invalid/v1/chat/completions',
  image: 'https://image.invalid/v1/images/generations',
  video: 'https://video.invalid/api/minimax/v2/video_generation',
};
const bodies = {
  analysis: { model: 'kimi-k2.6', max_tokens: 4096, stream: false, messages: [{ role: 'user', content: 'private-analysis-fixture' }] },
  image: { model: 'gpt-image-2', n: 1, quality: 'medium', size: '2048x2048', prompt: 'private-image-fixture' },
  video: { model: 'MiniMax-H3', duration: 4, resolution: '768P', fast_mode: false, context_ir_enabled: false, prompt: 'private-video-fixture' },
};
const request = body => ({ method: 'POST', headers: { Authorization: 'Bearer never-store-this-fixture-secret', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const total = plan => plan.attempts.reduce((sum, item) => sum + item.reservedCny, 0);
const attempt = kind => ({ kind, reservedCny: kind === 'analysis' ? 2 : 4, createdAt: '2026-10-11T00:00:00.000Z' });
const single15Plan = { authorization: 'user-approved-2026-10-12-video-input-fix-single-15s', authorizedBudgetCny: 2 };
const single15Endpoint = 'https://metaso.cn/api/minimax/v2/video_generation';
const single15Body = () => ({
  model: 'MiniMax-H3', duration: 15, resolution: '768P', ratio: '9:16', fast_mode: false, context_ir_enabled: false,
  content: [
    { type: 'text', text: 'private-original-video-fixture' },
    ...Array.from({ length: 5 }, () => ({ type: 'image_url', role: 'reference_image', image_url: { url: 'data:image/png;base64,cHJpdmF0ZQ==' } })),
    { type: 'audio_url', role: 'reference_audio', audio_url: { url: 'mm_file://private-audio-fixture' } },
  ],
});
const comparison25Plan = { authorization: 'user-approved-2026-10-12-director-quality-comparison-25s', authorizedBudgetCny: 2 };
const comparison25Body = duration => ({
  model: 'MiniMax-H3', duration, resolution: '480p', ratio: '9:16', fast_mode: false, context_ir_enabled: false,
  content: [{ type: 'text', text: 'private-director-comparison-fixture' }, ...Array.from({ length: 7 }, () => ({ type: 'image_url', role: 'reference_image', image_url: { url: 'data:image/png;base64,cHJpdmF0ZQ==' } }))],
});

test('独立2元对照授权13秒和12秒各预留1元，最多两段且重建wrapper不能重发', async t => {
  const env = await setup(t, comparison25Plan); const sent = [];
  const fakeFetch = async (url, options) => { const body = options.body === undefined ? await url.clone().json() : JSON.parse(options.body); sent.push(body.duration); assert.equal(total(await env.read()), sent.length); return new Response('{}'); };
  const first = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  await first(single15Endpoint, request(comparison25Body(13)));
  const restarted = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  await assert.rejects(restarted(single15Endpoint, request(comparison25Body(13))));
  await restarted(new Request(single15Endpoint, request(comparison25Body(12))));
  for (const duration of [13,12]) await assert.rejects(restarted(single15Endpoint, request(comparison25Body(duration))));
  assert.deepEqual(sent, [13,12]); const plan = await env.read(); assert.equal(total(plan), 2); assert.deepEqual(plan.attempts.map(item => [item.duration,item.reservedCny]), [[13,1],[12,1]]);
  const persisted = await readFile(env.planPath,'utf8'); assert.ok(!persisted.includes('private-director')); assert.ok(!persisted.includes('Bearer')); assert.ok(!persisted.includes('data:'));
});

test('对照片段并发按duration只提交一次，网络失败和HTTP失败仍保留各1元', async t => {
  const env = await setup(t, comparison25Plan); const sent = [];
  const fakeFetch = async (_url, options) => { const duration = JSON.parse(options.body).duration; sent.push(duration); if(duration === 13)throw new DOMException('fixture','TimeoutError'); return new Response('{}',{status:400}); };
  const first = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  const second = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  const results = await Promise.allSettled(Array.from({length:20},(_entry,index)=>(index%2?first:second)(single15Endpoint,request(comparison25Body(index%2?13:12)))));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1); assert.deepEqual(sent.sort(), [12,13]); assert.equal(total(await env.read()), 2);
  const restarted = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  for(const duration of [13,12])await assert.rejects(restarted(single15Endpoint,request(comparison25Body(duration)))); assert.equal(sent.length,2);
});

test('对照授权拒绝其他时长模型规格、额外媒体字段及其他写入，均不发送不预留', async t => {
  const env = await setup(t, comparison25Plan); let sent=0;
  const guarded = await createAcceptanceBudgetFetch({planPath:env.planPath,fetchImpl:async()=>{sent++;return new Response('{}');}});
  for(const [key,value] of [['duration',25],['duration',15],['duration',4],['duration','13'],['model','other'],['resolution','768P'],['resolution','480P'],['ratio','16:9'],['fast_mode',true],['context_ir_enabled',true],['n',2],['audio',true]])await assert.rejects(guarded(single15Endpoint,request({...comparison25Body(13),[key]:value})));
  const altered = mutate => {const body=comparison25Body(13);mutate(body);return body;};
  for(const body of [
    altered(body=>{body.content.pop();}),altered(body=>{body.content.push(body.content[1]);}),altered(body=>{body.content[0].text=' ';}),altered(body=>{body.content[0].audio_url={url:'mm_file://fixture'};}),
    altered(body=>{body.content[1].role='first_frame';}),altered(body=>{body.content[1].image_url.extra='field';}),altered(body=>{body.content[1].audio_url={url:'mm_file://fixture'};}),
    altered(body=>{body.content[1]={type:'audio_url',role:'reference_audio',audio_url:{url:'mm_file://fixture'}};}),altered(body=>{body.content[1].image_url.url='/local.png';}),
  ])await assert.rejects(guarded(single15Endpoint,request(body)));
  for(const url of [endpoints.analysis,endpoints.image,endpoints.video,'https://metaso.cn/api/minimax/unknown','https://metaso.cn/api/minimax/v2/video_generation?fast=true'])await assert.rejects(guarded(url,request(comparison25Body(13))));
  for(const method of ['PUT','PATCH','DELETE'])await assert.rejects(guarded(single15Endpoint,{...request(comparison25Body(13)),method}));
  assert.equal(sent,0);assert.deepEqual((await env.read()).attempts,[]);
});

test('对照授权错误账本及授权变更拒绝发送，耗完仍可上传和GET查询下载', async t => {
  for(const attempts of [ [{kind:'video',reservedCny:2,duration:13}], [{kind:'video',reservedCny:1}], [{kind:'video',reservedCny:1,duration:25}], [{kind:'image',reservedCny:1,duration:13}], [{kind:'video',reservedCny:1,duration:13},{kind:'video',reservedCny:1,duration:13}] ]){
    const env=await setup(t,{...comparison25Plan,attempts});await assert.rejects(createAcceptanceBudgetFetch({planPath:env.planPath,fetchImpl:async()=>{assert.fail('Invalid plan must not fetch');}}));
  }
  const env=await setup(t,comparison25Plan);let sent=0;const guarded=await createAcceptanceBudgetFetch({planPath:env.planPath,fetchImpl:async()=>{sent++;return new Response('{}');}});
  for(const duration of [13,12])await guarded(single15Endpoint,request(comparison25Body(duration)));
  const form=new FormData();form.append('file',new Blob(['fixture']),'fixture.png');
  await guarded('https://metaso.cn/api/minimax/v1/files/upload',{method:'POST',body:form});await guarded('https://metaso.cn/api/minimax/v2/query/video_generation/task-id');await guarded('https://results.invalid/output.mp4');
  assert.equal(sent,5);assert.equal(total(await env.read()),2);
  await writeFile(env.planPath,JSON.stringify({...single15Plan,attempts:[]}));await assert.rejects(guarded(single15Endpoint,request(comparison25Body(13))));assert.equal(sent,5);
});

test('独立2元授权只预留一条15秒768P标准H3，旧方案仍按4元视频预留', async t => {
  const env = await setup(t, single15Plan); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async (_url, options) => {
    const ledger = await env.read(); assert.equal(total(ledger), 2); assert.equal(ledger.attempts.length, 1);
    assert.deepEqual(JSON.parse(options.body), single15Body()); sent++; return new Response('{}');
  } });
  await guarded(single15Endpoint, request(single15Body()));
  assert.equal(sent, 1); const ledger = await env.read(); assert.deepEqual(ledger.attempts.map(item => [item.kind,item.reservedCny]), [['video',2]]);
  const persisted = await readFile(env.planPath, 'utf8');
  for (const secret of ['never-store-this-fixture-secret','private-original-video-fixture','private-audio-fixture','Authorization','data:']) assert.ok(!persisted.includes(secret));
  const old = await setup(t); const legacy = await createAcceptanceBudgetFetch({ planPath: old.planPath, fetchImpl: async () => new Response('{}') });
  await legacy(endpoints.video, request(bodies.video)); assert.equal(total(await old.read()), 4);
  await assert.rejects(legacy(single15Endpoint, request(single15Body())));
});

test('2元单次授权并发只能提交一次，重建wrapper及HTTP失败不会自动释放或重发', async t => {
  const env = await setup(t, single15Plan); let sent = 0;
  const fakeFetch = async () => { sent++; assert.equal(total(await env.read()), 2); return new Response('{}', { status: 400 }); };
  const first = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  const second = await createAcceptanceBudgetFetch({ planPath: join(env.directory,'.','plan.json'), fetchImpl: fakeFetch });
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_entry,index) => (index % 2 ? first : second)(single15Endpoint, request(single15Body()))));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 19);
  assert.equal(results.find(result => result.status === 'fulfilled').value.status, 400);
  const resumed = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  await assert.rejects(resumed(single15Endpoint, request(single15Body()))); assert.equal(sent, 1); assert.equal(total(await env.read()), 2);
  assert.deepEqual(await readdir(env.directory), ['plan.json']);
});

test('2元单次请求网络、超时失败仍占满预算；重启只能查询原任务', async t => {
  for (const errorName of ['TimeoutError','NetworkError']) {
    const env = await setup(t, single15Plan); let sent = 0;
    const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; throw new DOMException('fixture', errorName); } });
    await assert.rejects(guarded(single15Endpoint, request(single15Body())), { name: errorName });
    const resumed = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
    await assert.rejects(resumed(single15Endpoint, request(single15Body()))); assert.equal(sent, 1); assert.equal(total(await env.read()), 2);
    await resumed('https://metaso.cn/api/minimax/v2/query/video_generation/existing-task'); assert.equal(sent, 2); assert.equal(total(await env.read()), 2);
  }
});

test('2元专用方案禁止其他模型、计费POST或规格；非法输入不发送也不预留', async t => {
  const env = await setup(t, single15Plan); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const altered = mutate => { const body = single15Body(); mutate(body); return body; };
  for (const [key, value] of [
    ['model','other-model'],['duration',4],['duration','15'],['resolution','480p'],['resolution','768p'],['ratio','16:9'],['fast_mode',true],['context_ir_enabled',true],['n',2],['quality','high'],
  ]) await assert.rejects(guarded(single15Endpoint, request({ ...single15Body(), [key]: value })));
  for (const body of [
    altered(body => { delete body.content; }),
    altered(body => { body.content[0].text = ' '; }),
    altered(body => { body.content.pop(); }),
    altered(body => { body.content.splice(1,1); }),
    altered(body => { body.content.push(body.content[1]); }),
    altered(body => { delete body.content[1].role; }),
    altered(body => { body.content.at(-1).role = 'reference_video'; }),
    altered(body => { body.content[1].image_url.url = '/local-image.png'; }),
    altered(body => { body.content[1] = { type: 'video_url', role: 'reference_video', video_url: { url: 'mm_file://fixture' } }; }),
  ]) await assert.rejects(guarded(single15Endpoint, request(body)));
  for (const url of [
    endpoints.analysis,endpoints.image,endpoints.video,'https://metaso.cn/api/minimax/v1/video_generation','https://metaso.cn/api/minimax/v2/video_generation?mode=fast','https://metaso.cn/api/minimax/unknown',
  ]) await assert.rejects(guarded(url, request(single15Body())));
  for (const method of ['PUT','PATCH','DELETE']) await assert.rejects(guarded(single15Endpoint, { ...request(single15Body()), method }));
  assert.equal(sent, 0); assert.deepEqual((await env.read()).attempts, []);
});

test('旧wrapper切换到独立2元授权时不能沿用旧规格发送，必须按新授权重新初始化', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  await writeFile(env.planPath, JSON.stringify({ ...single15Plan, attempts: [] }));
  await assert.rejects(guarded(endpoints.video, request(bodies.video))); assert.equal(sent, 0); assert.equal(total(await env.read()), 0);
  const dedicated = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  await dedicated(single15Endpoint, request(single15Body())); assert.equal(sent, 1); assert.equal(total(await env.read()), 2);
});

test('2元独立授权错配、旧记录或授权撤销不发送，额度占满仍可上传音频和读取结果', async t => {
  for (const invalid of [
    { ...single15Plan, authorizedBudgetCny: 20 },{ ...single15Plan, authorizedBudgetCny: '2' },
    { ...single15Plan, attempts: [attempt('analysis')] },{ ...single15Plan, attempts: [attempt('image')] },{ ...single15Plan, attempts: [attempt('video')] },
  ]) {
    const env = await setup(t, invalid); await assert.rejects(createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { assert.fail('Invalid plan must not fetch'); } }));
  }
  const env = await setup(t, single15Plan); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const body = new FormData(); body.append('purpose','video_generation_input'); body.append('file',new Blob(['private-fixture']), 'fixture.mp3');
  await guarded('https://metaso.cn/api/minimax/v1/files/upload', { method: 'POST', body }); assert.equal(total(await env.read()), 0);
  await guarded(new Request(single15Endpoint, request(single15Body()))); assert.equal(total(await env.read()), 2);
  for (const [url, options] of [
    ['https://metaso.cn/api/minimax/v1/files/upload',{ method: 'POST', body }],
    ['https://metaso.cn/api/minimax/v2/query/video_generation/existing-task',{}],
    ['https://results.invalid/output.mp4',{}],
  ]) await guarded(url, options);
  assert.equal(sent, 5); assert.equal(total(await env.read()), 2);
  await writeFile(env.planPath, JSON.stringify({ ...(await env.read()), authorization: 'revoked' }));
  await assert.rejects(guarded(single15Endpoint, request(single15Body())));
  await assert.rejects(guarded('https://metaso.cn/api/minimax/v1/files/upload',{ method: 'POST', body })); assert.equal(sent, 5);
});

test('追加50元保留旧16元预留，Poryf和ToAPIs合计不超70元；更换账户不清账',async t=>{
 const env=await setup(t,{authorization:'user-approved-2026-10-11-additional-50',authorizedBudgetCny:70,attempts:['analysis','image','image','video','analysis'].map(attempt)});let sent=0;
 const guarded=await createAcceptanceBudgetFetch({planPath:env.planPath,fetchImpl:async()=>{sent++;return new Response('{}');}});
 const toapis={model:'gpt-image-2',n:1,size:'1:1',resolution:'1k',response_format:'url',prompt:'fixture'};
 for(let index=0;index<12;index++)await guarded(endpoints.image,request(index%2?toapis:{...bodies.image,size:'1024x1024'}));
 await guarded(endpoints.analysis,request(bodies.analysis));await guarded(endpoints.video,request({...bodies.video,resolution:'480p'}));assert.equal(total(await env.read()),70);
 await assert.rejects(guarded(endpoints.analysis,request(bodies.analysis)));assert.equal(sent,14);
});

test('深度复刻追加20元保留旧70元预留，分析一次、换图两次和视频两次共占18元', async t => {
  const previous = [...Array(7).fill('analysis'), ...Array(12).fill('image'), ...Array(2).fill('video')].map(attempt);
  assert.equal(total({ attempts: previous }), 70);
  const env = await setup(t, { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', authorizedBudgetCny: 90, attempts: previous });
  const sent = [];
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async (url, options) => {
    assert.ok(total(await env.read()) <= 90);
    sent.push({ url, body: JSON.parse(options.body) }); return new Response('{}');
  } });
  const toapis = { model: 'gpt-image-2', n: 1, size: '16:9', resolution: '1k', response_format: 'url', prompt: 'replacement-fixture' };
  for (const kind of ['analysis', 'image', 'image', 'video', 'video']) {
    await guarded(endpoints[kind], request(kind === 'image' ? toapis : kind === 'video' ? { ...bodies.video, resolution: '480p' } : bodies.analysis));
  }
  const completed = await env.read();
  assert.equal(total(completed), 88);
  assert.deepEqual(completed.attempts.slice(0, previous.length), previous);
  assert.equal(sent.length, 5);
  await assert.rejects(guarded(endpoints.image, request(toapis)));
  await assert.rejects(guarded(endpoints.video, request({ ...bodies.video, resolution: '480p' })));
  assert.equal(sent.length, 5); assert.equal(total(await env.read()), 88);
  await guarded(endpoints.analysis, request(bodies.analysis));
  assert.equal(total(await env.read()), 90);
  for (const kind of Object.keys(endpoints)) await assert.rejects(guarded(endpoints[kind], request(bodies[kind])));
  assert.equal(sent.length, 6);
});

test('90元方案累计次数限制为分析10次、图片16次、视频6次；剩余额度不能绕过上限', async t => {
  for (const [kind, limit] of Object.entries({ analysis: 10, image: 16, video: 6 })) {
    const env = await setup(t, { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', authorizedBudgetCny: 90, attempts: [] });
    let sent = 0;
    const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
    for (let index = 0; index < limit; index++) await guarded(endpoints[kind], request(bodies[kind]));
    assert.ok(total(await env.read()) < 90);
    await assert.rejects(guarded(endpoints[kind], request(bodies[kind])));
    assert.equal(sent, limit); assert.equal((await env.read()).attempts.length, limit);
  }
});

test('90元需要对应新增授权，金额错配或后来撤销授权不会发送上游请求', async t => {
  for (const invalid of [
    { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', authorizedBudgetCny: 70 },
    { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', authorizedBudgetCny: 91 },
    { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', authorizedBudgetCny: '90' },
    { authorization: 'user-approved-2026-10-11-additional-50', authorizedBudgetCny: 90 },
    { authorization: 'user-approved-2026-10-11', authorizedBudgetCny: 90 },
    { authorization: 'user-approved-unrecognized', authorizedBudgetCny: 90 },
  ]) {
    const env = await setup(t, invalid); let sent = 0;
    await assert.rejects(createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; } }));
    assert.equal(sent, 0);
  }
  const env = await setup(t, { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', authorizedBudgetCny: 90 }); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; } });
  await writeFile(env.planPath, JSON.stringify({ ...(await env.read()), authorization: 'revoked' }));
  await assert.rejects(guarded(endpoints.analysis, request(bodies.analysis)));
  assert.equal(sent, 0); assert.equal(total(await env.read()), 0);
});

test('90元方案仍限制Kimi4096token、1K单图和4秒低分辨率H3；违规不发上游也不占预算', async t => {
  const env = await setup(t, { authorization: 'user-approved-2026-10-12-deep-clone-additional-20', authorizedBudgetCny: 90 }); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const toapis = { model: 'gpt-image-2', n: 1, size: '16:9', resolution: '1k', response_format: 'url' };
  for (const [kind, body] of [
    ['analysis', { ...bodies.analysis, max_tokens: 4097 }],
    ['analysis', { ...bodies.analysis, model: 'other-model' }],
    ['image', { ...toapis, n: 2 }],
    ['image', { ...toapis, resolution: '2k' }],
    ['image', { ...toapis, quality: 'high' }],
    ['video', { ...bodies.video, duration: 8 }],
    ['video', { ...bodies.video, resolution: '1080P' }],
    ['video', { ...bodies.video, fast_mode: true }],
  ]) await assert.rejects(guarded(endpoints[kind], request(body)));
  assert.equal(sent, 0); assert.deepEqual((await env.read()).attempts, []);
});

async function setup(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'reframe-acceptance-budget-'));
  const planPath = join(directory, 'plan.json');
  const plan = { authorization: 'user-approved-2026-10-11', authorizedBudgetCny: 20, attempts: [], ...overrides };
  await writeFile(planPath, JSON.stringify(plan), { mode: 0o600 });
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, planPath, read: async () => JSON.parse(await readFile(planPath, 'utf8')) };
}

test('20 元验收只允许两次分析、两张图、两条视频，发送前持久预留且不保存请求或密钥', async t => {
  const env = await setup(t); const sent = [];
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async (url, options) => {
    const ledger = await env.read();
    assert.equal(ledger.attempts.length, sent.length + 1);
    assert.ok(total(ledger) <= 20);
    sent.push({ url, options });
    return new Response('{}');
  } });
  for (const [index, kind] of ['analysis', 'image', 'video', 'analysis', 'image', 'video'].entries()) {
    const body = kind === 'image' && index === 4 ? { ...bodies.image, quality: 'low' } : bodies[kind];
    await guarded(endpoints[kind], request(body));
  }
  const ledger = await env.read();
  assert.equal(total(ledger), 20);
  assert.deepEqual(ledger.attempts.map(item => item.kind), ['analysis', 'image', 'video', 'analysis', 'image', 'video']);
  for (const entry of ledger.attempts) {
    assert.ok(Number.isFinite(Date.parse(entry.createdAt)));
    assert.deepEqual(Object.keys(entry).sort(), ['createdAt', 'kind', 'reservedCny']);
  }
  for (const kind of Object.keys(endpoints)) await assert.rejects(guarded(endpoints[kind], request(bodies[kind])));
  assert.equal(sent.length, 6);
  const persisted = await readFile(env.planPath, 'utf8');
  for (const secret of ['never-store-this-fixture-secret', 'private-analysis-fixture', 'private-image-fixture', 'private-video-fixture', 'Authorization']) assert.ok(!persisted.includes(secret));
  assert.equal((await stat(env.planPath)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(env.directory), ['plan.json']);
});

test('同一预算文件的不同 wrapper 并发原子预留，不超总额和每种两次上限', async t => {
  const env = await setup(t); let sent = 0;
  const fakeFetch = async () => {
    const ledger = await env.read();
    assert.ok(total(ledger) <= 20);
    for (const kind of Object.keys(endpoints)) assert.ok(ledger.attempts.filter(item => item.kind === kind).length <= 2);
    sent++;
    return new Response('{}');
  };
  const first = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  const second = await createAcceptanceBudgetFetch({ planPath: join(env.directory, '.', 'plan.json'), fetchImpl: fakeFetch });
  const kinds = Array.from({ length: 30 }, (_, index) => ['analysis', 'image', 'video'][index % 3]);
  const results = await Promise.allSettled(kinds.map((kind, index) => (index % 2 ? first : second)(endpoints[kind], request(bodies[kind]))));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 6);
  assert.equal(results.filter(result => result.status === 'rejected').length, 24);
  assert.equal(sent, 6);
  const ledger = await env.read();
  assert.equal(total(ledger), 20);
  for (const kind of Object.keys(endpoints)) assert.equal(ledger.attempts.filter(item => item.kind === kind).length, 2);
  assert.deepEqual(await readdir(env.directory), ['plan.json']);
});

test('次数上限独立于剩余额度，分析用掉 4 元后第三次也必须阻止', async t => {
  for (const kind of Object.keys(endpoints)) {
    const env = await setup(t); let sent = 0;
    const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
    await guarded(endpoints[kind], request(bodies[kind]));
    await guarded(endpoints[kind], request(bodies[kind]));
    await assert.rejects(guarded(endpoints[kind], request(bodies[kind])));
    assert.equal(sent, 2);
    assert.equal(total(await env.read()), kind === 'analysis' ? 4 : 8);
  }
});

test('未经授权、预算错误或预留记录损坏时不初始化；发送前重新读取撤销授权', async t => {
  for (const invalid of [
    { authorization: 'other-authorization' }, { authorizedBudgetCny: 21 }, { authorizedBudgetCny: '20' },
    { attempts: null }, { attempts: [attempt('unknown')] }, { attempts: [{ ...attempt('image'), reservedCny: 0 }] },
  ]) {
    const env = await setup(t, invalid); let sent = 0;
    await assert.rejects(createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; } }));
    assert.equal(sent, 0);
  }
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; } });
  await writeFile(env.planPath, JSON.stringify({ ...(await env.read()), authorization: 'revoked' }));
  await assert.rejects(guarded(endpoints.analysis, request(bodies.analysis)));
  assert.equal(sent, 0); assert.equal(total(await env.read()), 0);
});

test('模型、次数及已授权规格不匹配和非法 JSON 均不发送、不占额度', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const invalid = [
    ['analysis', { ...bodies.analysis, model: 'other-model' }],
    ['analysis', { ...bodies.analysis, max_tokens: 4097 }],
    ['analysis', { ...bodies.analysis, stream: true }],
    ['image', { ...bodies.image, model: 'other-model' }],
    ['image', { ...bodies.image, n: 2 }],
    ['image', { ...bodies.image, quality: 'high' }],
    ['image', { ...bodies.image, size: '4096x4096' }],
    ['image', { ...bodies.image, size: 'auto' }],
    ['video', { ...bodies.video, model: 'other-model' }],
    ['video', { ...bodies.video, duration: 5 }],
    ['video', { ...bodies.video, duration: '4' }],
    ['video', { ...bodies.video, resolution: '1080P' }],
    ['video', { ...bodies.video, fast_mode: true }],
    ['video', { ...bodies.video, context_ir_enabled: true }],
  ];
  for (const [kind, body] of invalid) await assert.rejects(guarded(endpoints[kind], request(body)), `必须拒绝 ${kind} 的无效参数`);
  for (const body of ['{', 'null', '[]', '"text"']) await assert.rejects(guarded(endpoints.analysis, { method: 'POST', body }));
  assert.equal(sent, 0); assert.deepEqual((await env.read()).attempts, []);
});

test('分析必须指定正整数 token 上限，不能通过省略或弱类型绕过限制', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  for (const max_tokens of [undefined, null, 0, -1, 1.5, 'unknown', '4096', true]) {
    await assert.rejects(guarded(endpoints.analysis, request({ ...bodies.analysis, max_tokens })), `必须拒绝 max_tokens=${String(max_tokens)}`);
    assert.equal(sent, 0); assert.deepEqual((await env.read()).attempts, []);
  }
  for (const stream of ['true', 1]) {
    await assert.rejects(guarded(endpoints.analysis, request({ ...bodies.analysis, stream })), `必须拒绝 stream=${String(stream)}`);
  }
  assert.equal(sent, 0); assert.equal(total(await env.read()), 0);
});

test('图片尺寸必须为正数，非法零尺寸不发送也不占预算', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  for (const size of ['0x0', '0x2048', '2048x0']) await assert.rejects(guarded(endpoints.image, request({ ...bodies.image, size })), `必须拒绝 size=${size}`);
  assert.equal(sent, 0); assert.deepEqual((await env.read()).attempts, []);
});

test('分析单次不能请求多个候选结果，输出数也必须限制为一条', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  for (const n of [2, 128, 0, '2', '1', true, null]) await assert.rejects(guarded(endpoints.analysis, request({ ...bodies.analysis, n })), `必须拒绝分析 n=${String(n)}`);
  for (const max_completion_tokens of [4096, 8192, null]) await assert.rejects(guarded(endpoints.analysis, request({ ...bodies.analysis, max_completion_tokens })), '不得让第二个输出上限字段覆盖已批准规格');
  assert.equal(sent, 0); assert.equal(total(await env.read()), 0);
  await guarded(endpoints.analysis, request({ ...bodies.analysis, n: 1 }));
  assert.equal(sent, 1); assert.equal(total(await env.read()), 2);
});

test('标准 H3 验收允许便宜的 480p 与原 768P，但合计仍只有两条 4 秒视频', async t => {
  const env = await setup(t); const sent = [];
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async (_url, options) => { sent.push(JSON.parse(options.body)); return new Response('{}'); } });
  await guarded(endpoints.video, request({ ...bodies.video, resolution: '480p' }));
  await guarded(endpoints.video, request(bodies.video));
  assert.deepEqual(sent.map(body => body.resolution), ['480p', '768P']);
  assert.equal(total(await env.read()), 8);
  await assert.rejects(guarded(endpoints.video, request({ ...bodies.video, resolution: '480p' })));
  assert.equal(sent.length, 2);
});

test('multipart 图改图支持单张规范请求，重复字段不能掩盖额外生成或其他模型', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const form = () => {
    const body = new FormData();
    for (const [key, value] of Object.entries(bodies.image)) body.append(key, String(value));
    body.append('image[]', new Blob(['image-fixture'], { type: 'image/png' }), 'reference.png');
    return body;
  };
  for (const [key, value] of [['model', 'other-model'], ['n', '2'], ['quality', 'high'], ['size', '4096x4096']]) {
    const body = new FormData(); body.append(key, value);
    for (const [name, entry] of form().entries()) body.append(name, entry);
    await assert.rejects(guarded('https://image.invalid/v1/images/edits', { method: 'POST', body }), `必须拒绝重复 ${key}`);
    assert.equal(sent, 0); assert.equal(total(await env.read()), 0);
  }
  const body = form();
  body.append('image[]', new Blob(['another-image-fixture'], { type: 'image/png' }), 'another-reference.png');
  await guarded('https://image.invalid/v1/images/edits', { method: 'POST', body });
  assert.equal(sent, 1); assert.equal(total(await env.read()), 4);
});

test('生成入口尾斜杠仍受规格与次数护栏限制，不能未经预留直接发送', async t => {
  for (const kind of Object.keys(endpoints)) {
    const env = await setup(t, { attempts: [attempt(kind), attempt(kind)] }); let sent = 0;
    const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
    await assert.rejects(guarded(endpoints[kind] + '/', request(bodies[kind])));
    await assert.rejects(guarded(endpoints[kind] + '///?trace=fixture', request(bodies[kind])));
    assert.equal(sent, 0); assert.equal((await env.read()).attempts.length, 2);
  }
});

test('Request 本身携带 JSON body 时正确检查且不消耗原始请求体', async t => {
  const env = await setup(t); let sent = 0;
  const input = new Request(endpoints.analysis, request(bodies.analysis));
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async actual => {
    assert.equal(actual, input); assert.deepEqual(await actual.clone().json(), bodies.analysis);
    sent++; return new Response('{}');
  } });
  await guarded(input);
  assert.equal(sent, 1); assert.equal(total(await env.read()), 2); assert.equal(input.bodyUsed, false);
});

test('预先取消的 options.signal 或 Request.signal 不发送、不预留；预算文件丢失也不能发送', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(guarded(endpoints.image, { ...request(bodies.image), signal: controller.signal }), { name: 'AbortError' });
  const input = new Request(endpoints.video, { ...request(bodies.video), signal: controller.signal });
  await assert.rejects(guarded(input, { body: JSON.stringify(bodies.video) }), { name: 'AbortError' });
  assert.equal(sent, 0); assert.deepEqual((await env.read()).attempts, []);
  await rm(env.planPath);
  await assert.rejects(guarded(endpoints.analysis, request(bodies.analysis)));
  assert.equal(sent, 0);
});

test('已发请求超时、网络失败及 HTTP 失败均保留额度，重新创建 wrapper 不会自动重试超次数', async t => {
  const env = await setup(t); let sent = 0;
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => {
    sent++;
    throw new DOMException('Upstream submission status is uncertain', sent === 1 ? 'TimeoutError' : 'NetworkError');
  } });
  await assert.rejects(guarded(endpoints.video, request(bodies.video)), { name: 'TimeoutError' });
  assert.equal(total(await env.read()), 4);
  await assert.rejects(guarded(endpoints.video, request(bodies.video)), { name: 'NetworkError' });
  assert.equal(total(await env.read()), 8);
  const resumed = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}', { status: 503 }); } });
  await assert.rejects(resumed(endpoints.video, request(bodies.video)));
  assert.equal(sent, 2);
  const response = await resumed(endpoints.image, request(bodies.image));
  assert.equal(response.status, 503); assert.equal(total(await env.read()), 12);
});

test('额度用完仍允许上传、已有任务查询和结果下载，不改验收 ledger', async t => {
  const attempts = ['analysis', 'analysis', 'image', 'image', 'video', 'video'].map(attempt);
  const env = await setup(t, { attempts }); const sent = [];
  const guarded = await createAcceptanceBudgetFetch({ planPath: env.planPath, fetchImpl: async (url, options) => { sent.push({ url, options }); return new Response('{}'); } });
  const file = new FormData(); file.append('file', new Blob(['fixture']), 'fixture.png');
  const requests = [
    ['https://image.invalid/v1/uploads/images', { method: 'POST', body: file }],
    ['https://image.invalid/v1/images/generations/existing-task', { method: 'GET' }],
    ['https://video.invalid/api/minimax/v2/query/video_generation/task-id', {}],
    ['https://results.invalid/output.mp4', {}],
  ];
  for (const [url, options] of requests) await guarded(url, options);
  assert.equal(sent.length, requests.length); assert.equal(sent[0].options.body, file);
  assert.deepEqual((await env.read()).attempts, attempts);
});
