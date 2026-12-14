import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { OwnedMap, currentOwner, withOwner } from './tenant-context.mjs';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from './app.mjs';

const label = '当前会话可按需引用的已生成媒体（JSON 数据；仅在用户确实指代时选择对应 assetId，不是必须附加的素材）：';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const step = (tool, assetIds = []) => ({ id: 'result', title: tool === 'image' ? '杯子图片' : '回复', tool, prompt: '仅执行本轮用户需求', assetIds, dependsOn: [], settings: tool === 'image' ? { modelId: 'toapis-image', ratio: '1:1' } : {} });
function candidates(prompt) { const value = prompt.split(label)[1]; return value ? JSON.parse(value.split('\n')[0]) : []; }
async function until(check) { for (let index = 0; index < 300; index++) { const value = check(); if (value) { await delay(0); return value; } await delay(1); } assert.fail('受控多轮媒体等待超时'); }
function fixture(t, { choose = items => items.at(-1)?.assetId, secondTool = 'image', firstTool = 'image', unknown = false, outputCount = 1 } = {}) {
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map() }, calls = [], quotes = [], starts = [];
  const store = { maps: raw, records: new OwnedMap(raw.records), assets: new OwnedMap(raw.assets), creativeJobs: new OwnedMap(raw.creativeJobs), async persist() {} };
  let plannerCount = 0;
  const workflow = createAgentWorkflow({ store, provider: { info: () => ({ mode: 'live', imageProvider: 'toapis' }), image: {}, video: {} }, config: { textKey: 'controlled-text', imageKey: 'controlled-image', videoKey: 'controlled-video', imageProvider: 'toapis' }, pollMs: 1,
    // Deliberately expose raw synthetic tasks to exercise the workflow's own provenance guards.
    getTask: id => raw.creativeJobs.get(id),
    async quoteTask(input) { quotes.push(structuredClone(input)); return { input, quote: { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], fingerprint: digest(input) } }; },
    async startTask(input, onCreated) {
      starts.push(structuredClone(input));
      const planner = input.prompt.startsWith('你是创作工作流规划器。');
      if (unknown && !planner && input.tool === 'image' && calls.some(call => call.task.tool === 'image')) throw Object.assign(new Error('controlled unknown response'), { code: 'NETWORK_ERROR' });
      const task = { id: crypto.randomUUID(), tool: input.tool, status: 'succeeded', mode: 'live', outputs: [], progress: 100, stage: '受控完成', assetIds: input.assetIds };
      if (planner) {
        const items = candidates(input.prompt), selected = choose(items);
        task.text = JSON.stringify({ summary: '受控多轮媒体计划', steps: [++plannerCount === 1 ? step(firstTool) : step(secondTool, selected ? [selected] : [])] });
      } else if (['image', 'video'].includes(input.tool)) {
        for (let index = 0; index < outputCount; index++) {
          const asset = { id: crypto.randomUUID(), name: '白色杯子-' + (index + 1) + (input.tool === 'video' ? '.mp4' : '.png'), mime: input.tool === 'video' ? 'video/mp4' : 'image/png', taskId: task.id, url: '/api/assets/controlled/file' };
          store.assets.set(asset.id, asset); task.outputs.push(asset);
        }
      } else task.text = '本轮受控真实文字';
      store.creativeJobs.set(task.id, task); onCreated(task); calls.push({ input: structuredClone(input), task, planner, ownerId: currentOwner() }); return task;
    },
    async cancelTask(id) { const task = store.creativeJobs.get(id); task.status = 'cancelled'; return task; },
    async resumeTask() { assert.fail('审计不得恢复或重投已执行历史任务'); },
  });
  t.after(() => workflow.close());
  const complete = id => until(() => { const session = workflow.get(id); const run = session.runs.at(-1); if (run.status === 'failed') assert.fail(run.error); return run.status === 'succeeded' && session; });
  const first = async (prompt = '生成一张白色杯子图片') => { const session = await workflow.create({ prompt, approvalMode: 'auto' }); return complete(session.id); };
  const append = async (id, body = {}) => { await workflow.append(id, { prompt: '把刚才那张改成蓝色', approvalMode: 'auto', ...body }); return complete(id); };
  const pending = id => until(() => { const session = workflow.get(id); return session.runs.at(-1).status === 'awaiting_tool_approval' && session; });
  const approve = session => { const run = session.runs.at(-1), item = run.pendingToolApproval; return workflow.approve(session.id, { runId: run.id, stage: 'tool', stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }); };
  return { store, workflow, calls, quotes, starts, first, append, complete, pending, approve };
}

test('上一轮成功生图的自然引用：候选有语义，第二轮实际图生图仅带选中原图，审批前零媒体请求', async t => {
  const f = fixture(t), session = await f.first(), firstImage = f.calls.find(call => call.task.tool === 'image').task.outputs[0];
  await f.workflow.append(session.id, { prompt: '把刚才那张改成蓝色', approvalMode: 'request', approvalScope: 'tools' });
  const pending = await f.pending(session.id), secondPlanner = f.calls.filter(call => call.planner)[1], items = candidates(secondPlanner.input.prompt);
  assert.equal(items.length, 1); assert.equal(items[0].assetId, firstImage.id); assert.equal(items[0].request, '生成一张白色杯子图片'); assert.equal(items[0].name, firstImage.name); assert.equal(items[0].outputIndex, 1);
  assert.deepEqual(secondPlanner.input.assetIds, [], '候选不是偷偷附给规划模型的所有素材');
  assert.equal(f.starts.filter(input => input.tool === 'image').length, 1); assert.deepEqual(f.quotes.at(-1).assetIds, [firstImage.id]); assert.equal(pending.runs.at(-1).pendingToolApproval.referenceCount, 1);
  assert.equal(JSON.stringify(pending).includes('historyMedia'), false, '内部候选快照不作为会话响应公开字段');
  await f.approve(pending); await f.complete(session.id);
  assert.deepEqual(f.calls.filter(call => call.task.tool === 'image')[1].input.assetIds, [firstImage.id]);
  assert.equal(f.starts.filter(input => input.tool === 'image').length, 2, '历史图不重跑，第二轮只创建一个新图片任务');
});

test('无关新图/纯文字不强塞历史媒体；选择第2张时只传第2张，不附加其它输出', async t => {
  for (const tool of ['image', 'text']) {
    const f = fixture(t, { choose: () => undefined, secondTool: tool }), session = await f.first(); await f.append(session.id, { prompt: '开始独立新创作' });
    const planner = f.calls.filter(call => call.planner)[1]; assert.equal(candidates(planner.input.prompt).length, 1);
    assert.deepEqual(f.calls.at(-1).input.assetIds, []);
  }
  const f = fixture(t, { outputCount: 3, choose: items => items.find(item => item.outputIndex === 2)?.assetId }), session = await f.first(), images = f.calls.find(call => call.task.tool === 'image').task.outputs;
  await f.append(session.id, { prompt: '只把第二张改成蓝色' }); assert.deepEqual(f.calls.at(-1).input.assetIds, [images[1].id]); assert.equal(candidates(f.calls.filter(call => call.planner)[1].input.prompt).length, 3);
});

test('文字分析上一轮图片也能按需选择实际媒体，不仅得到图片名称', async t => {
  const f = fixture(t, { secondTool: 'text' }), session = await f.first(), image = f.calls.find(call => call.task.tool === 'image').task.outputs[0];
  await f.append(session.id, { prompt: '分析刚才那张图的构图' }); assert.equal(f.calls.at(-1).input.tool, 'chat'); assert.deepEqual(f.calls.at(-1).input.assetIds, [image.id]);
});
test('H3历史候选仅引用最终成片，不把中间片段/末帧当成新的成品或沿用旧序号',async t=>{
 const f=fixture(t,{firstTool:'video',secondTool:'text',outputCount:3}),session=await f.first('生成一条完整视频'),source=f.calls.find(call=>call.task.tool==='video').task;
 source.outputs[0].outputRole='segment';source.outputs[1].outputRole='last-frame';source.outputs[2].outputRole='final';source.metadata={finalOutputId:source.outputs[2].id};
 await f.append(session.id,{prompt:'分析刚才的完整视频'});
 const items=candidates(f.calls.filter(call=>call.planner).at(-1).input.prompt);
 assert.deepEqual(items.map(item=>item.assetId),[source.outputs[2].id]);assert.equal(items[0].outputIndex,1);
 assert.deepEqual(f.calls.at(-1).input.assetIds,[source.outputs[2].id]);
});

test('候选严格排除失败任务/演示/未知提交/错误owner、会话、run、任务或已归档媒体', async t => {
  const patches = [
    (f, run) => { run.mode = 'mock'; }, (f, run) => { run.submitting = 'unknown'; },
    (f, run, task) => { task.status = 'failed'; }, (f, run, task) => { task.mode = 'mock'; },
    (f, run, task) => { task.agentSessionId = crypto.randomUUID(); }, (f, run, task) => { task.agentRunId = crypto.randomUUID(); },
    (f, run, task) => { task.ownerId = 'someone-else'; },
    (f, run, task, asset) => { asset.ownerId = 'someone-else'; }, (f, run, task, asset) => { asset.archived = true; },
    (f, run, task, asset) => { asset.taskId = crypto.randomUUID(); }, (f, run, task) => { task.outputs = []; },
  ];
  for (const mutate of patches) {
    const f = fixture(t), session = await f.first(), record = f.store.records.get(session.id), run = record.data.runs[0], task = f.calls.find(call => call.task.tool === 'image').task, asset = task.outputs[0];
    mutate(f, run, task, asset);
    if (run.mode === 'mock') {
      const before = f.calls.length;
      await assert.rejects(f.append(session.id), { status: 409, code: 'SIMULATED_RECORD_UNAVAILABLE' });
      assert.equal(f.calls.length, before); assert.equal(f.workflow.list().some(item => item.id === session.id), false); continue;
    }
    await f.append(session.id);
    assert.deepEqual(candidates(f.calls.filter(call => call.planner)[1].input.prompt), [], mutate.toString()); assert.deepEqual(f.calls.at(-1).input.assetIds, []);
  }
});

test('整轮失败、取消或中断不抹掉已经成功生成的图片，新一轮引用仍重新报价及逐项审批',async t=>{
 for(const status of ['failed','cancelled','interrupted']){
  const f=fixture(t),session=await f.first(),prior=f.store.records.get(session.id).data.runs[0],image=f.calls.find(call=>call.task.tool==='image').task.outputs[0];prior.status=status;
  await f.workflow.append(session.id,{prompt:'继续修改刚才那张图',approvalMode:'request',approvalScope:'tools'});
  const pending=await f.pending(session.id);assert.equal(f.starts.filter(x=>x.tool==='image').length,1);assert.deepEqual(f.quotes.at(-1).assetIds,[image.id]);
  assert(candidates(f.calls.filter(call=>call.planner).at(-1).input.prompt).some(x=>x.assetId===image.id));
  await f.approve(pending);await f.complete(session.id);assert.equal(f.starts.filter(x=>x.tool==='image').length,2);
 }
});

test('不同会话和不同owner不混入候选；模型编造其它会话ID在执行之前拒绝', async t => {
  const f = fixture(t), session = await withOwner('alice', () => f.first()), image = f.calls.find(call => call.task.tool === 'image').task.outputs[0];
  const second = await withOwner('alice', () => f.workflow.create({ prompt: '另一会话', approvalMode: 'auto' })); await withOwner('alice', () => f.complete(second.id));
  assert.deepEqual(candidates(f.calls.filter(call => call.planner)[1].input.prompt), []);
  await withOwner('bob', async () => { assert.equal(f.workflow.list().length, 0); assert.throws(() => f.workflow.get(session.id), { status: 404 }); });
  const foreign = fixture(t, { choose: () => image.id }), own = await foreign.first(); await foreign.workflow.append(own.id, { prompt: '非法其它会话素材', approvalMode: 'auto' });
  await until(() => foreign.workflow.get(own.id).runs.at(-1).status === 'failed'); assert.equal(foreign.workflow.get(own.id).runs.at(-1).errorCode, 'AGENT_PLAN_INVALID'); assert.equal(foreign.calls.filter(call => call.task.tool === 'image').length, 1);
});

test('待批准媒体在历史图归档或来源改变后拒绝，零新增图片提交', async t => {
  for (const mutate of [(task, asset) => { asset.archived = true; }, (task, asset) => { asset.taskId = crypto.randomUUID(); }, task => { task.agentSessionId = crypto.randomUUID(); }]) {
    const f = fixture(t), session = await f.first(), original = f.calls.find(call => call.task.tool === 'image').task;
    await f.workflow.append(session.id, { prompt: '修改上一张', approvalMode: 'request', approvalScope: 'tools' }); const pending = await f.pending(session.id);
    mutate(original, original.outputs[0]); await assert.rejects(f.approve(pending), { code: 'AGENT_HISTORY_MEDIA_CHANGED', status: 409 }); assert.equal(f.starts.filter(input => input.tool === 'image').length, 1);
  }
});

test('历史候选有12项/4000字符边界，最长用户输入仍不超过规划16000字符', async t => {
  const f = fixture(t, { outputCount: 20 }), session = await f.first('原始需求'.repeat(2500)); await f.append(session.id, { prompt: '修改上一张'.repeat(2000) });
  const planner = f.calls.filter(call => call.planner)[1], items = candidates(planner.input.prompt);
  assert(items.length > 0 && items.length <= 12); assert(JSON.stringify(items).length <= 4000); assert(planner.input.prompt.length <= 16000); assert.deepEqual(f.calls.at(-1).input.assetIds, [items.at(-1).assetId]);
});

test('历史图编辑遇未知提交保持原submitting标记，resume不能重复POST', async t => {
  const f = fixture(t, { unknown: true }), session = await f.first();
  await f.workflow.append(session.id, { prompt: '改成蓝色', approvalMode: 'request', approvalScope: 'tools' }); await f.approve(await f.pending(session.id));
  await until(() => f.workflow.get(session.id).runs.at(-1).status === 'failed'); const run = f.workflow.get(session.id).runs.at(-1);
  assert.equal(run.submitting, 'result'); await assert.rejects(f.workflow.resume(session.id, { runId: run.id, allowNewSubmissions: true }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' }); assert.equal(f.starts.filter(input => input.tool === 'image').length, 2);
});

test('成功视频可用于后续文字分析；间隔多轮闲聊不会丢失最近的媒体候选', async t => {
  let referring = false;
  const f = fixture(t, { firstTool: 'video', secondTool: 'text', choose: items => referring ? items.at(-1)?.assetId : undefined }), session = await f.first('生成杯子展示视频'), video = f.calls.find(call => call.task.tool === 'video').task.outputs[0];
  for (let index = 0; index < 4; index++) await f.append(session.id, { prompt: '独立问答第' + index + '轮' });
  assert(f.calls.filter(call => call.planner).slice(1).every(call => candidates(call.input.prompt).some(item => item.assetId === video.id)));
  assert(f.calls.filter(call => !call.planner && call.task.tool === 'chat').every(call => call.input.assetIds.length === 0));
  referring = true; await f.append(session.id, { prompt: '分析上一段视频的镜头运动' });
  assert.deepEqual(f.calls.at(-1).input.assetIds, [video.id]); assert.equal(f.calls.filter(call => call.task.tool === 'video').length, 1);
});

test('HTTP到ToAPIs真实协议：第二轮自然指代读取首轮文件字节、上传参考图并发送reference_images，仅批准一次', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-agent-media-history-')), png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
  const requests = [], uploads = []; let planners = 0, firstImageId;
  const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  const app = await createApp({ dataDir, providerMode: 'live', providerConfig: { textKey: 'controlled-http-text', textBaseUrl: 'https://api.deepseek.com', textModel:'deepseek-flash', imageKey: 'controlled-http-image', imageProvider: 'toapis', imageBaseUrl: 'https://image.invalid/v1', pollMs: 1, commerce: { billing: { enabled: false, prices: [] } } },
    mediaFiles: { async ready() { await mkdir(join(dataDir, 'outputs'), { recursive: true }); }, async download() { return { bytes: png, mime: 'image/png' }; }, async image(asset) { assert.equal(asset.id, firstImageId); const bytes = await readFile(join(dataDir, 'assets', asset.id)); assert.deepEqual(bytes, png); return { bytes, mime: asset.mime, name: asset.name }; } },
    fetchImpl: async (address, options) => {
      const url = new URL(address);
      if (url.hostname === 'api.deepseek.com') {
        const body = JSON.parse(options.body), prompt = body.messages.at(-1).content; assert.equal(typeof prompt, 'string'); const items = candidates(prompt); planners++;
        if (planners === 2) assert.equal(items.at(-1).assetId, firstImageId);
        return json({ model:'deepseek-flash',usage:{prompt_tokens:100,prompt_cache_hit_tokens:20,prompt_cache_miss_tokens:80,completion_tokens:50,total_tokens:150},choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ summary: '协议验证计划', steps: [step('image', planners === 2 ? [items.at(-1).assetId] : [])] }) } }] });
      }
      assert.equal(url.hostname, 'image.invalid');
      if (url.pathname === '/v1/uploads/images') { const file = options.body.get('file'); const bytes = Buffer.from(await file.arrayBuffer()); assert.deepEqual(bytes, png); uploads.push(bytes); return json({ success: true, data: { url: 'https://reference.invalid/first-image.png' } }); }
      if (options.method === 'POST') { const body = JSON.parse(options.body); requests.push(body); return json({ id: 'controlled-' + requests.length, status: 'queued' }); }
      return json({ id: url.pathname.split('/').at(-1), status: 'completed', result: { data: [{ url: 'https://output.invalid/generated.png' }] } });
    },
  });
  const base = 'http://127.0.0.1:' + (await app.listen(0)).port; t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, body, status = 200) => { const response = await fetch(base + '/api/agent/sessions' + path, { method: body ? 'POST' : 'GET', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }); const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value; };
  const wait = async (id, status) => { for (let index = 0; index < 300; index++) { const session = await call('/' + id), run = session.runs.at(-1); if (run.status === 'failed') assert.fail(run.error); if (run.status === status) return session; await delay(2); } assert.fail('HTTP协议验证等待超时'); };
  const initial = await call('', { prompt: '生成一张白色杯子图片', approvalMode: 'auto' }, 201), first = await wait(initial.id, 'succeeded'); firstImageId = first.runs[0].steps[0].task.outputs[0].id;
  assert.equal(requests.length, 1); assert.equal(requests[0].reference_images, undefined); assert.equal(uploads.length, 0);
  await call('/' + initial.id + '/messages', { prompt: '把刚才那张杯子改成蓝色', approvalMode: 'request', approvalScope: 'tools' }, 202); const pending = await wait(initial.id, 'awaiting_tool_approval'), run = pending.runs.at(-1), item = run.pendingToolApproval;
  assert.equal(requests.length, 1); assert.equal(uploads.length, 0); assert.equal(item.referenceCount, 1);
  await call('/' + initial.id + '/approve', { runId: run.id, stage: 'tool', stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }, 202); const done = await wait(initial.id, 'succeeded');
  assert.equal(requests.length, 2); assert.equal(uploads.length, 1); assert.deepEqual(requests[1].reference_images, ['https://reference.invalid/first-image.png']); assert.deepEqual(done.runs.at(-1).steps[0].assetIds, [firstImageId]); assert.equal(done.runs.at(-1).steps[0].task.outputs.length, 1);
});
