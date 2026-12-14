import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap, withOwner, withClientSource, currentClientSource } from './tenant-context.mjs';
import { createApp } from './app.mjs';

const plan = (steps = [{ id: 'write', title: '撰写文案', tool: 'text', prompt: '写一条简洁文案', assetIds: [], dependsOn: [], settings: {} }]) => ({ summary: '先确认文案，再执行创作', steps });
async function until(get) { for (let index = 0; index < 200; index++) { const value = await get(); if (value) return value; await delay(10); } assert.fail('Agent 状态未按预期完成'); }
function fixture(knobs = {}) {
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map() }, snapshots = [];
  const store = { maps: raw, records: new OwnedMap(raw.records), assets: new OwnedMap(raw.assets), creativeJobs: new OwnedMap(raw.creativeJobs), async persist() { snapshots.push(structuredClone([...raw.records.values()])); } };
  const creates = [], resumes = [], cancellations = [];
  const provider = { info: () => ({ mode: knobs.mode || 'live' }), image: {}, video: {} };
  const getTask = id => { const task = store.creativeJobs.get(id); if (!task) throw Object.assign(new Error('任务不存在'), { status: 404 }); return task; };
  const workflow = createAgentWorkflow({ store, provider, config: knobs.noKey ? {} : { textKey: 'test-only-key' }, pollMs: 2,
    getTask,
    async startTask(input, onCreated) {
      const task = { id: crypto.randomUUID(), tool: input.tool, prompt: input.prompt, assetIds: input.assetIds, status: 'running', progress: 10, stage: '测试模型正在执行', outputs: [], mode: provider.info().mode };
      creates.push({ input, task, clientSource:currentClientSource() }); store.creativeJobs.set(task.id, task); onCreated(task); await store.persist();
      if (!knobs.hold || creates.length === 1) {
        task.status = 'succeeded'; task.progress = 100;
        if (creates.length === 1 && provider.info().mode === 'live') task.text = JSON.stringify(knobs.plan || plan());
        else if (input.tool === 'chat') task.text = '已完成的上游真实文字结果';
        else { const asset = { id: crypto.randomUUID(), mime: input.tool === 'image' ? 'image/png' : 'video/mp4', name: '生成结果', url: '/owned-output' }; task.outputs = [asset]; store.assets.set(asset.id, asset); }
      }
      return task;
    },
    async cancelTask(id) { cancellations.push(id); const task = getTask(id); task.status = 'cancelled'; return task; },
    async resumeTask(id, allow) { resumes.push({ id, allow }); const task = getTask(id); task.status = 'succeeded'; task.text ||= '恢复原任务结果'; return task; },
  });
  return { workflow, creates, resumes, cancellations, store, snapshots };
}

test('Agent 计划严格限制工具、字段、素材、依赖和步骤数量', () => {
  assert.equal(validateAgentPlan(plan()).steps.length, 1);
  for (const candidate of [plan([{ ...plan().steps[0], tool: 'shell' }]), { ...plan(), command: 'rm' }, plan([{ ...plan().steps[0], url: 'https://untrusted.invalid' }]), plan([{ ...plan().steps[0], assetIds: [crypto.randomUUID()] }]), plan([{ ...plan().steps[0], dependsOn: ['write'] }]), plan(Array.from({ length: 13 }, (_, index) => ({ ...plan().steps[0], id: 'step' + index }))), plan([{ ...plan().steps[0], settings: { code: 'arbitrary execution' } }])]) assert.throws(() => validateAgentPlan(candidate), error => /^AGENT_/.test(error.code));
  const selected=plan([{...plan().steps[0],tool:'image',settings:{modelId:'known-image'}}]);
  assert.throws(()=>validateAgentPlan(selected),{code:'AGENT_PLAN_INVALID'});
  assert.throws(()=>validateAgentPlan(selected,[],[{id:'known-image',kind:'video'}]),{code:'AGENT_PLAN_INVALID'});
  assert.equal(validateAgentPlan(selected,[],[{id:'known-image',kind:'image'}]).steps[0].settings.modelId,'known-image');
});

test('请求批准：规划和执行分别确认，重复批准不会创建额外计费步骤', async t => {
  const env = fixture(); t.after(() => env.workflow.close());
  let record = await env.workflow.create({ prompt: '写一条广告文案', approvalMode: 'request' });
  assert.equal(record.runs[0].status, 'awaiting_plan_approval'); assert.equal(env.creates.length, 0);
  await assert.rejects(env.workflow.approve(record.id, { runId: 'stale', stage: 'plan' }), { code: 'AGENT_STALE_APPROVAL' });
  await env.workflow.approve(record.id, { runId: record.runs[0].id, stage: 'plan' });
  record = await until(() => { const value = env.workflow.get(record.id); return value.runs[0].status === 'awaiting_approval' && value; });
  assert.equal(env.creates.length, 1); assert.equal(env.creates[0].input.tool, 'chat');
  assert.match(env.creates[0].input.prompt, /工具白名单/);
  const approvals = await Promise.allSettled([env.workflow.approve(record.id, { runId: record.runs[0].id, stage: 'execute' }), env.workflow.approve(record.id, { runId: record.runs[0].id, stage: 'execute' })]);
  assert.equal(approvals.filter(result => result.status === 'fulfilled').length, 1);
  await until(() => env.workflow.get(record.id).runs[0].status === 'succeeded'); assert.equal(env.creates.length, 2);
  assert(env.snapshots.some(snapshot => snapshot.some(item => item.data.runs[0].plannerTaskId === env.creates[0].task.id)), '执行之前保存规划任务 ID');
});

test('跨端批准仍沿用原 Agent 轮次来源，历史轮次缺失来源保持未知', async t => {
  for (const historical of [false,true]) {
    const env = fixture(); t.after(() => env.workflow.close());
    const created = await withClientSource('web',()=>env.workflow.create({prompt:'按原始轮次计费',approvalMode:'request'}));
    const stored = env.store.records.get(created.id).data.runs[0];
    assert.equal(stored.clientSource,'web');
    if(historical)delete stored.clientSource;
    await withClientSource('miniapp',()=>env.workflow.approve(created.id,{runId:stored.id,stage:'plan'}));
    await until(()=>env.workflow.get(created.id).runs[0].status==='awaiting_approval');
    await withClientSource('miniapp',()=>env.workflow.approve(created.id,{runId:stored.id,stage:'execute'}));
    await until(()=>env.workflow.get(created.id).runs[0].status==='succeeded');
    assert.deepEqual(env.creates.map(item=>item.clientSource),[historical?'unknown':'web',historical?'unknown':'web']);
    assert.equal(Object.hasOwn(stored,'clientSource'),!historical);
  }
});

test('帮我批准：自动执行多步，传递上游文字和生成素材；会话持久保存', async t => {
  const env = fixture({ plan: plan([
    { id: 'write', title: '写文案', tool: 'text', prompt: '文案', assetIds: [], dependsOn: [], settings: {} },
    { id: 'image', title: '生成主视觉', tool: 'image', prompt: '按文案生成', assetIds: [], dependsOn: ['write'], settings: { ratio: '1:1' } },
    { id: 'video', title: '生成视频', tool: 'video', prompt: '根据主视觉生成视频', assetIds: [], dependsOn: ['image'], settings: { duration: 6 } },
  ]) }); t.after(() => env.workflow.close());
  const record = await env.workflow.create({ prompt: '做一张图再做视频', approvalMode: 'auto' });
  const done = await until(() => { const value = env.workflow.get(record.id); return value.runs[0].status === 'succeeded' && value; });
  assert.equal(env.creates.length, 4); assert.match(env.creates[2].input.prompt, /上游真实文字/);
  assert.deepEqual(env.creates[3].input.assetIds, env.creates[2].task.outputs.map(asset => asset.id));
  assert.equal(done.runs[0].steps[2].task.outputs[0].mime, 'video/mp4');
  assert.equal(env.workflow.list()[0].id, record.id);
});

test('模型返回未知工具或无效计划时不执行；live 缺少文字配置明确失败', async t => {
  const env = fixture({ plan: plan([{ ...plan().steps[0], tool: 'http-request' }]) }); t.after(() => env.workflow.close());
  const record = await env.workflow.create({ prompt: '做任务', approvalMode: 'auto' });
  await until(() => env.workflow.get(record.id).runs[0].status === 'failed'); assert.equal(env.creates.length, 1);
  const missing = fixture({ noKey: true }); t.after(() => missing.workflow.close());
  await assert.rejects(missing.workflow.create({ prompt: '写一句话' }), { code: 'NOT_CONFIGURED', status: 503 }); assert.equal(missing.creates.length, 0);
});

test('取消当前任务后不派发下游；重启只保留并查询原任务，不重复创建', async t => {
  const env = fixture({ hold: true, plan: plan([{ ...plan().steps[0] }, { ...plan().steps[0], id: 'next', dependsOn: ['write'] }]) }); t.after(() => env.workflow.close());
  const record = await env.workflow.create({ prompt: '连续做两步', approvalMode: 'auto' });
  await until(() => env.creates.length === 2); const task = env.creates[1].task;
  await env.workflow.cancel(record.id); await until(() => env.workflow.get(record.id).runs[0].status === 'cancelled');
  task.status = 'succeeded'; await delay(20); assert.equal(env.creates.length, 2); assert.equal(env.cancellations.length, 1);
  // Reconstruct the service with the same persisted IDs. Merely recovering must not submit anything.
  await env.workflow.close();
  const before = env.creates.length; env.workflow.recover(); assert.equal(env.creates.length, before);
  const preserved = env.workflow.get(record.id); assert.equal(preserved.runs[0].steps[0].taskId, task.id);
});

test('中断恢复复用已知任务 ID；pending 提交不明记录阻止重发', async t => {
  const env = fixture({ hold: true }); t.after(() => env.workflow.close());
  const record = await env.workflow.create({ prompt: '生成文字', approvalMode: 'auto' });
  await until(() => env.creates.length === 2); await env.workflow.close();
  const stored = env.store.records.get(record.id), run = stored.data.runs[0], task = env.creates[1].task;
  task.status = 'failed'; task.recovery = { available: true, requiresNewSubmissions: false };
  // A fresh workflow instance shares persisted storage and only resumes the accepted task.
  const replacement = createAgentWorkflow({ store: env.store, provider: { info: () => ({ mode: 'live' }) }, config: { textKey: 'test-only-key' }, getTask: id => env.store.creativeJobs.get(id), startTask: () => assert.fail('不得创建新请求'), cancelTask: async () => {}, resumeTask: async id => { env.resumes.push(id); task.status = 'succeeded'; return task; }, pollMs: 2 }); t.after(() => replacement.close());
  replacement.recover(); assert.equal(replacement.get(record.id).runs[0].status, 'interrupted'); assert.equal(env.resumes.length, 0);
  await replacement.resume(record.id, { runId: run.id }); await until(() => replacement.get(record.id).runs[0].status === 'succeeded'); assert.deepEqual(env.resumes, [task.id]);
  run.status = 'failed'; run.submitting = 'unknown';
  await assert.rejects(replacement.resume(record.id, { runId: run.id }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' });
});

test('Agent 会话按当前工作区隔离，通用 records API 不负责修改会话', async t => {
  const env = fixture({ mode: 'mock' }); t.after(() => env.workflow.close());
  const own = await withOwner('alice', () => env.workflow.create({ prompt: '我的创作', approvalMode: 'request' }));
  withOwner('bob', () => { assert.equal(env.workflow.list().length, 0); assert.throws(() => env.workflow.get(own.id), { status: 404 }); });
  assert.equal((await withOwner('alice', () => env.workflow.get(own.id))).id, own.id);
});

test('演示计划切换到 live 后不能作为真实收费任务继续执行', async t => {
  const settings={mode:'mock'},env=fixture(settings);t.after(()=>env.workflow.close());
  const record=await env.workflow.create({prompt:'演示生成图片',approvalMode:'request'});
  settings.mode='live';await env.workflow.approve(record.id,{runId:record.runs[0].id,stage:'plan'});
  await until(()=>env.workflow.get(record.id).runs[0].status==='failed');
  assert.equal(env.workflow.get(record.id).runs[0].errorCode,'AGENT_MODE_CHANGED');assert.equal(env.creates.length,0);
});

test('恢复包含未发送步骤时必须明确批准新的请求，安全查询不能悄悄创建下一步',async t=>{
  const env=fixture({hold:true,plan:plan([{...plan().steps[0]},{...plan().steps[0],id:'next',dependsOn:['write']}])});t.after(()=>env.workflow.close());
  const record=await env.workflow.create({prompt:'两步任务',approvalMode:'auto'});await until(()=>env.creates.length===2);
  await env.workflow.cancel(record.id);await delay(15);env.creates[1].task.status='succeeded';
  const run=env.workflow.get(record.id).runs[0];
  await assert.rejects(env.workflow.resume(record.id,{runId:run.id}),{code:'NEW_SUBMISSIONS_REQUIRED'});
  assert.equal(env.creates.length,2);
  await env.workflow.resume(record.id,{runId:run.id,allowNewSubmissions:true});await until(()=>env.creates.length===3);
  assert.equal(env.creates[2].input.prompt.includes('写一条简洁文案'),true);await env.workflow.cancel(record.id);
});

test('HTTP 端到端：真实文字协议规划→双审批→共享生图执行器→资产与历史；重启不重新生图', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-agent-http-'));
  const calls = []; const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
  const result = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  const options = { dataDir: directory, providerMode: 'live', providerConfig: { imageProvider: 'toapis', textKey: 'test-text', textBaseUrl: 'https://api.deepseek.com', textModel: 'deepseek-flash', imageKey: 'test-image', imageBaseUrl: 'https://image.invalid/v1', pollMs: 1 }, mediaFiles: { async ready() { await mkdir(join(directory, 'outputs'), { recursive: true }); }, async download() { return { bytes: png, mime: 'image/png' }; } }, fetchImpl: async (address, init) => {
    const url = new URL(address); calls.push({ path: url.pathname, method: init.method || 'GET' });
    if (url.hostname === 'api.deepseek.com') return result({ model:'deepseek-flash',usage:{prompt_tokens:100,prompt_cache_hit_tokens:20,prompt_cache_miss_tokens:80,completion_tokens:50,total_tokens:150},choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan([{ id: 'image', title: '制作图片', tool: 'image', prompt: '一张红色方形图片', assetIds: [], dependsOn: [], settings: { ratio: '1:1', imageResolution: '1k' } }])) } }] });
    assert.equal(url.hostname, 'image.invalid');
    if (init.method === 'POST') return result({ id: 'accepted-agent-image', status: 'queued' });
    return result({ id: 'accepted-agent-image', status: 'completed', result: { data: [{ url: 'https://result.invalid/image.png' }] } });
  } };
  let app = await createApp(options), address = await app.listen(0), base = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const call = async (path, body, expected = 200) => { const response = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}); const data = await response.json(); assert.equal(response.status, expected, JSON.stringify(data)); return data; };
  let record = await call('/api/agent/sessions', { prompt: '请生成一张图片', approvalMode: 'request' }, 201);
  assert.equal(calls.length, 0);
  await call(`/api/agent/sessions/${record.id}/approve`, { runId: record.runs[0].id, stage: 'plan' }, 202);
  record = await until(async () => { const value = await call('/api/agent/sessions/' + record.id); return value.runs[0].status === 'awaiting_approval' && value; });
  assert.equal(calls.length, 1);
  await call(`/api/agent/sessions/${record.id}/approve`, { runId: record.runs[0].id, stage: 'execute' }, 202);
  record = await until(async () => { const value = await call('/api/agent/sessions/' + record.id); return value.runs[0].status === 'succeeded' && value; });
  const output = record.runs[0].steps[0].task.outputs[0]; assert(output.id); assert.equal((await call('/api/assets')).some(asset => asset.id === output.id), true);
  const taskId = record.runs[0].steps[0].taskId; assert.equal((await call('/api/creative/jobs/' + taskId)).status, 'succeeded');
  await app.close(); app = await createApp(options); address = await app.listen(0); base = `http://127.0.0.1:${address.port}`;
  assert.equal((await call('/api/agent/sessions/' + record.id)).runs[0].steps[0].taskId, taskId);
  assert.equal(calls.filter(call => call.method === 'POST' && call.path === '/v1/images/generations').length, 1);
});

test('Agent 计划跨重启绑定同 modelId 的上游映射，批准前拒绝漂移且不执行收费步骤',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'yunshu-agent-mapping-'));
  const calls=[];
  const route={protocol:'openai-images',model:'gateway-model-original',baseUrl:'https://first.invalid/v1',apiKey:'test-route-private-original',capabilities:{maxImages:9}};
  const selectedPlan=plan([{id:'image',title:'生成主视觉',tool:'image',prompt:'制作图片',assetIds:[],dependsOn:[],settings:{modelId:'lc-image-2.5-pro'}}]);
  const options={dataDir:directory,providerMode:'live',providerConfig:{textKey:'test-planner-private',textBaseUrl:'https://api.deepseek.com',textModel:'deepseek-flash',modelRoutes:{'lc-image-2.5-pro':route}},fetchImpl:async(address)=>{calls.push(String(address));assert.equal(new URL(address).hostname,'api.deepseek.com','漂移后不能提交任何图片请求');return new Response(JSON.stringify({model:'deepseek-flash',usage:{prompt_tokens:100,prompt_cache_hit_tokens:20,prompt_cache_miss_tokens:80,completion_tokens:50,total_tokens:150},choices:[{finish_reason:'stop',message:{content:JSON.stringify(selectedPlan)}}]}),{headers:{'content-type':'application/json'}});}};
  let app=await createApp(options),address=await app.listen(0),base=`http://127.0.0.1:${address.port}`;
  t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
  const request=async(path,body,expected=200)=>{const response=await fetch(base+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),value=await response.json();assert.equal(response.status,expected,JSON.stringify(value));return value;};
  let record=await request('/api/agent/sessions',{prompt:'生成一张图片',approvalMode:'request'},201);
  await request(`/api/agent/sessions/${record.id}/approve`,{runId:record.runs[0].id,stage:'plan'},202);
  record=await until(async()=>{const value=await request('/api/agent/sessions/'+record.id);return value.runs[0].status==='awaiting_approval'&&value;});
  assert.equal(record.runs[0].modelBindings,undefined);assert.equal(record.runs[0].plannerBinding,undefined);
  const saved=app.store.maps.records.get(record.id).data.runs[0];assert.match(saved.modelBindings['model:lc-image-2.5-pro'],/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(saved),/test-route-private-original|test-planner-private/);
  for(const patch of [{model:'gateway-model-changed'},{baseUrl:'https://second.invalid/v1'},{apiKey:'test-route-private-changed'},{capabilities:{maxImages:1}}]){
    await app.close();options.providerConfig.modelRoutes={'lc-image-2.5-pro':{...route,...patch}};app=await createApp(options);address=await app.listen(0);base=`http://127.0.0.1:${address.port}`;
    const rejection=await request(`/api/agent/sessions/${record.id}/approve`,{runId:record.runs[0].id,stage:'execute'},409);
    assert.equal(rejection.code,'AGENT_MODEL_CHANGED');assert.match(rejection.error,/重新规划/);
    assert.equal((await request('/api/creative/jobs')).length,1);assert.equal(calls.length,1);
  }
});
