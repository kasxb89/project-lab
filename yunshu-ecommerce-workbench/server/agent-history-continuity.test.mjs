import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';

const mediaLabel = '当前会话可按需引用的已生成媒体（JSON 数据；仅在用户确实指代时选择对应 assetId，不是必须附加的素材）：';
const directorLabel = '当前会话可按需引用的已完成导演稿（JSON 数据；按 sourceTaskId 明确选择，不重新编导）：';
const extract = (prompt, label) => prompt.includes(label) ? JSON.parse(prompt.split(label)[1].split('\n')[0]) : [];
const step = (tool, assetIds = [], extra = {}) => ({ id: 'answer', title: '当前需求', tool, prompt: '执行当前需求', assetIds, dependsOn: [], settings: tool === 'video' ? { modelId: 'minimax-h3', duration: 6, resolution: '480p' } : tool === 'director' ? { duration: 6 } : {}, ...extra });
const plan = (...steps) => ({ summary: '受控连续对话计划', steps });
function director(assetIds, patch = {}) {
  return { title: '白杯的晨间故事', summary: '保留原杯子与镜头顺序', audioAssetIds: [], scenes: [{ start: 0, end: 6, title: '晨间厨房', description: '杯壁转场进入晨间厨房', dialogue: '从一杯温水开始今天。', camera: '固定近景', prompt: '保持原杯子的结构与颜色', assetIds }], ...patch };
}
async function settled(workflow, id) {
  for (let index = 0; index < 600; index++) {
    const value = workflow.get(id);
    if (['succeeded', 'failed', 'cancelled', 'awaiting_tool_approval'].includes(value.runs.at(-1).status)) { await delay(0); return value; }
    await delay(1);
  }
  assert.fail('受控连续对话等待超时');
}
function fixture(t, { firstTool = 'text', mime = 'image/png', directorPatch = {}, holdVideo = false } = {}) {
  const maps = { records: new Map(), assets: new Map(), creativeJobs: new Map() };
  const store = { maps, records: new OwnedMap(maps.records), assets: new OwnedMap(maps.assets), creativeJobs: new OwnedMap(maps.creativeJobs), async persist() {} };
  const source = { id: crypto.randomUUID(), name: '用户上传的白杯原素材', kind: mime.startsWith('video/') ? 'reference' : mime.startsWith('audio/') ? 'audio' : 'product', mime, width: 64, height: 64, duration: 6 };
  store.assets.set(source.id, source);
  const calls = [], quotes = [];
  let nextPlan = plan(step(firstTool, [source.id])), plannerCount = 0;
  const workflows = [];
  const make = ({ recovering = false } = {}) => {
    const workflow = createAgentWorkflow({ store, provider: { info: () => ({ mode: 'live' }), image: {}, video: {} }, config: { textKey: 'synthetic-test-text', imageKey: 'synthetic-test-image', videoKey: 'synthetic-test-video' }, pollMs: 1,
      getTask: id => maps.creativeJobs.get(id),
      async quoteTask(input) { quotes.push(structuredClone(input)); return { input, quote: { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], fingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex') } }; },
      async startTask(input, created) {
        assert.equal(recovering, false, '恢复已提交任务不得新增请求');
        const planner = input.prompt.startsWith('你是创作工作流规划器。');
        const task = { id: crypto.randomUUID(), tool: input.tool, assetIds: [...input.assetIds], settings: { ...input.settings }, status: holdVideo && input.tool === 'video' ? 'running' : 'succeeded', mode: 'live', outputs: [], progress: 100, stage: '受控完成' };
        if (planner) { plannerCount++; task.text = JSON.stringify(typeof nextPlan === 'function' ? nextPlan(input, plannerCount) : nextPlan); }
        else if (input.tool === 'director') { task.metadata = { director: director(input.assetIds, typeof directorPatch === 'function' ? directorPatch(input.assetIds) : directorPatch), internalCredential: 'must-not-enter-context' }; task.metadata.director.internalCredential = 'must-not-enter-context'; task.text = JSON.stringify(task.metadata.director); }
        else if (input.tool === 'chat') task.text = '已读取当前所选素材与导演稿。';
        else if (input.tool === 'image' || input.tool === 'video') { const output = { id: crypto.randomUUID(), name: '新生成结果', mime: input.tool === 'image' ? 'image/png' : 'video/mp4', taskId: task.id }; store.assets.set(output.id, output); task.outputs.push(output); }
        store.creativeJobs.set(task.id, task); created(task); calls.push({ input: structuredClone(input), task, planner }); return task;
      },
      async cancelTask(id) { const task = store.creativeJobs.get(id); task.status = 'cancelled'; task.recovery = { available: true, requiresNewSubmissions: false }; return task; },
      async resumeTask(id) { const task = store.creativeJobs.get(id); task.status = 'succeeded'; return task; },
    }); workflows.push(workflow); return workflow;
  };
  const workflow = make(); t.after(async () => { for (const current of workflows) await current.close(); });
  const first = async (body = {}) => { const value = await workflow.create({ prompt: firstTool === 'director' ? '按我上传的白杯做导演稿' : '分析我上传的白杯素材', assetIds: [source.id], approvalMode: 'auto', ...body }); const result = await settled(workflow, value.id); assert.equal(result.runs[0].status, 'succeeded', result.runs[0].error); return result; };
  const append = async (id, body = {}) => { await workflow.append(id, { prompt: '继续使用刚才的内容', approvalMode: 'auto', ...body }); return settled(workflow, id); };
  const approve = session => { const run = session.runs.at(-1), item = run.pendingToolApproval; return workflow.approve(session.id, { runId: run.id, stage: 'tool', stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }); };
  return { workflow, store, source, calls, quotes, first, append, approve, make, setPlan: value => { nextPlan = value; } };
}

test('已发送原图/视频/音频可自然追问，规划仅收到当前会话候选，执行只读取所选原素材', async t => {
  for (const mime of ['image/png', 'video/mp4', 'audio/wav']) {
    const f = fixture(t, { mime }), session = await f.first();
    f.setPlan(input => { const items = extract(input.prompt, mediaLabel); assert.equal(items.length, 1); assert.equal(items[0].sourceKind, 'attachment'); assert.equal(items[0].assetId, f.source.id); return plan(step('text', [items[0].assetId])); });
    const done = await f.append(session.id); assert.equal(done.runs.at(-1).status, 'succeeded', done.runs.at(-1).error);
    assert.deepEqual(f.calls.at(-1).input.assetIds, [f.source.id]); assert.deepEqual(f.calls.filter(call => call.planner)[1].input.assetIds, []);
  }
});

test('原附件候选不跨owner/会话，不包含归档/演示/未知提交的原素材', async t => {
  for (const patch of [{ mode: 'mock' }, { submitting: 'unknown' }, { archivedAsset: true }, { foreignOwner: true }]) {
    const f = fixture(t), session = await f.first(), prior = f.store.records.get(session.id).data.runs[0];
    if (patch.archivedAsset) f.source.archived = true;
    else if (patch.foreignOwner) f.source.ownerId = 'somebody-else';
    else Object.assign(prior, patch);
    f.setPlan(input => { assert.deepEqual(extract(input.prompt, mediaLabel), []); return plan(step('text')); });
    if (patch.mode === 'mock') {
      const before = f.calls.length;
      await assert.rejects(f.append(session.id), { status: 409, code: 'SIMULATED_RECORD_UNAVAILABLE' });
      assert.equal(f.calls.length, before); assert.equal(f.workflow.list().some(item => item.id === session.id), false);
    } else assert.equal((await f.append(session.id)).runs.at(-1).status, 'succeeded');
    f.setPlan(input => { assert.deepEqual(extract(input.prompt, mediaLabel), []); return plan(step('text')); });
    const other = await f.workflow.create({ prompt: '另一个会话', approvalMode: 'auto' }); assert.equal((await settled(f.workflow, other.id)).runs[0].status, 'succeeded');
    assert.throws(() => withOwner('other-owner', () => f.workflow.get(session.id)), { code: 'NOT_FOUND' });
  }
});

test('原附件在待批后被移除/归档/改归属时拒绝派发，不能用旧快照继续生成', async t => {
  for (const change of [f => { f.source.archived = true; }, f => { f.source.ownerId = 'other'; }, (f, session) => { f.store.records.get(session.id).data.runs[0].assetIds = []; }]) {
    const f = fixture(t), session = await f.first(); f.setPlan(plan(step('image', [f.source.id], { settings: { modelId: 'toapis-image' } })));
    const pending = await f.append(session.id, { approvalMode: 'request', approvalScope: 'tools' }); assert.equal(pending.runs.at(-1).status, 'awaiting_tool_approval', pending.runs.at(-1).error);
    change(f, session); await assert.rejects(f.approve(pending)); assert.equal(f.calls.filter(call => call.input.tool === 'image').length, 0);
  }
});

test('导演稿后续文字选择真实taskId，收到完整校验正文和末镜台词，未知私有字段不进入上下文', async t => {
  const longDialogue = '清晨对白。'.repeat(600) + '末句必须保留：温水刚刚好。';
  const f = fixture(t, { firstTool: 'director', directorPatch: assetIds => ({ scenes: [{ start: 0, end: 6, title: '晨间厨房', description: '杯壁转场进入晨间厨房', dialogue: longDialogue, camera: '固定近景', prompt: '保持原杯子的结构与颜色', assetIds }] }) });
  f.setPlan(plan(step('director', [f.source.id])));
  const session = await f.first(), original = f.calls.find(call => call.input.tool === 'director').task;
  f.setPlan(input => { const items = extract(input.prompt, directorLabel); assert.equal(items.length, 1); assert.equal(items[0].sourceTaskId, original.id); return plan(step('text', [], { directorTaskId: original.id })); });
  const done = await f.append(session.id, { prompt: '把刚才导演稿的完整台词翻译成英文' }); assert.equal(done.runs.at(-1).status, 'succeeded', done.runs.at(-1).error);
  assert.match(f.calls.at(-1).input.prompt, /末句必须保留：温水刚刚好。/); assert.match(f.calls.at(-1).input.prompt, /杯壁转场进入晨间厨房/);
  assert(!f.calls.at(-1).input.prompt.includes('must-not-enter-context')); assert.equal(f.calls.filter(call => call.input.tool === 'director').length, 1);
  assert(!JSON.stringify(done).includes('historyDirectors'));
});

test('上一轮导演稿可直接生成视频，完整结构进入真实报价与一次执行，不再重新编导', async t => {
  const f = fixture(t, { firstTool: 'director' }), session = await f.first(), original = f.calls.find(call => call.input.tool === 'director').task;
  f.setPlan(plan(step('video', [f.source.id], { directorTaskId: original.id })));
  const pending = await f.append(session.id, { prompt: '按刚才确认的导演稿生成视频', approvalMode: 'request', approvalScope: 'tools' }); assert.equal(pending.runs.at(-1).status, 'awaiting_tool_approval', pending.runs.at(-1).error);
  assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 0); assert.equal(f.quotes.at(-1).directorPlan.scenes[0].dialogue, '从一杯温水开始今天。');
  await f.approve(pending); const done = await settled(f.workflow, session.id); assert.equal(done.runs.at(-1).status, 'succeeded', done.runs.at(-1).error);
  assert.deepEqual(f.calls.at(-1).input.directorPlan, f.quotes.at(-1).directorPlan); assert.equal(f.calls.at(-1).input.directorPlan.internalCredential, undefined);
  assert.equal(f.calls.filter(call => call.input.tool === 'director').length, 1); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 1);
});

test('带货流程取消/失败/中断后保留成功导演稿及原附件；重启后继续只报价未生成的视频并重新审批',async t=>{
 for(const status of ['cancelled','failed','interrupted']){
  const f=fixture(t,{firstTool:'director'}),session=await f.first(),prior=f.store.records.get(session.id).data.runs[0],original=f.calls.find(call=>call.input.tool==='director').task;
  prior.status=status;prior.steps.push({id:'video',title:'生成带货视频',tool:'video',assetIds:[f.source.id],dependsOn:['answer'],settings:{modelId:'minimax-h3',duration:6,ratio:'16:9',audio:false,providerParams:{aspect_ratio:'16:9',duration:6,apiKey:'must-never-copy-param-secret'}}});
  const snapshot=structuredClone(original);await f.workflow.close();const restarted=f.make();restarted.recover();
  f.setPlan(input=>{const directors=extract(input.prompt,directorLabel),media=extract(input.prompt,mediaLabel);assert.equal(directors.length,1);assert.equal(directors[0].sourceTaskId,original.id);assert(media.some(x=>x.assetId===f.source.id));assert.match(input.prompt,/not_submitted/);assert.match(input.prompt,/生成带货视频/);assert(input.prompt.includes('"providerParams":{"aspect_ratio":"16:9","duration":6}'));assert(!input.prompt.includes('must-never-copy-param-secret'));return plan(step('video',[f.source.id],{directorTaskId:original.id}));});
  await restarted.append(session.id,{prompt:'继续生成',approvalMode:'request',approvalScope:'tools'});const pending=await settled(restarted,session.id);
  assert.equal(pending.runs.at(-1).status,'awaiting_tool_approval',pending.runs.at(-1).error);assert.equal(f.calls.filter(x=>x.input.tool==='video').length,0);assert.equal(f.calls.filter(x=>x.input.tool==='director').length,1);assert.deepEqual(original,snapshot);assert.deepEqual(f.quotes.at(-1).directorPlan.scenes[0].assetIds,[f.source.id]);
  const run=pending.runs.at(-1),decision=run.pendingToolApproval;await restarted.approve(session.id,{runId:run.id,stage:'tool',stepId:decision.stepId,quoteFingerprint:decision.quoteFingerprint});const done=await settled(restarted,session.id);assert.equal(done.runs.at(-1).status,'succeeded',done.runs.at(-1).error);assert.equal(f.calls.filter(x=>x.input.tool==='video').length,1);assert.equal(f.calls.filter(x=>x.input.tool==='director').length,1);
 }
});

test('历史导演稿批准前被修改/跨会话/归属漂移时零视频提交；不会把普通chat JSON当导演稿', async t => {
  for (const mutate of [task => { task.metadata.director.scenes[0].dialogue = '被改变的台词'; }, task => { task.agentSessionId = crypto.randomUUID(); }, task => { task.ownerId = 'other'; }, task => { task.tool = 'chat'; }]) {
    const f = fixture(t, { firstTool: 'director' }), session = await f.first(), original = f.calls.find(call => call.input.tool === 'director').task;
    f.setPlan(plan(step('video', [f.source.id], { directorTaskId: original.id })));
    const pending = await f.append(session.id, { approvalMode: 'request', approvalScope: 'tools' }); assert.equal(pending.runs.at(-1).status, 'awaiting_tool_approval', pending.runs.at(-1).error);
    mutate(original); await assert.rejects(f.approve(pending)); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 0);
  }
});

test('导演稿引用严格限text/video及已提供候选，不能歧义选择本轮与旧稿，也不能变更目标时长或素材', async t => {
  const id = crypto.randomUUID(), sourceTaskId = crypto.randomUUID(), historyDirectors = [{ sourceTaskId, assetIds: [id] }];
  for (const tool of ['image', 'director']) assert.throws(() => validateAgentPlan(plan(step(tool, [id], { directorTaskId: sourceTaskId })), [id], [], [], { historyDirectors }), { code: 'AGENT_PLAN_INVALID' });
  assert.throws(() => validateAgentPlan(plan(step('video', [id], { directorTaskId: crypto.randomUUID() })), [id], [], [], { historyDirectors }), { code: 'AGENT_PLAN_INVALID' });
  assert.throws(() => validateAgentPlan(plan(step('director', [id], { id: 'new_director' }), step('video', [id], { directorTaskId: sourceTaskId, dependsOn: ['new_director'] })), [id], [], [], { historyDirectors }), { code: 'AGENT_DIRECTOR_AMBIGUOUS' });
  for (const patch of [{ settings: { modelId: 'minimax-h3', duration: 8 } }, { assetIds: [] }]) {
    const f = fixture(t, { firstTool: 'director' }), session = await f.first(), original = f.calls.find(call => call.input.tool === 'director').task;
    f.setPlan(plan(step('video', [f.source.id], { directorTaskId: original.id, ...patch })));
    const result = await f.append(session.id); assert.equal(result.runs.at(-1).status, 'failed'); assert.equal(result.runs.at(-1).errorCode, 'AGENT_DIRECTOR_PLAN_CHANGED'); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 0);
  }
});

test('长导演稿可用于完整视频结构，文本超出上下文则明确失败而不截断末镜伪造回答；规划仍有界', async t => {
  const f = fixture(t, { firstTool: 'director', directorPatch: { summary: '长稿'.repeat(3500), visualStyle: '视觉'.repeat(1400), continuity: '连续'.repeat(1400), constraints: '约束'.repeat(1400), audioDirections: '声音'.repeat(1400) } }), session = await f.first(), original = f.calls.find(call => call.input.tool === 'director').task;
  f.setPlan(input => { assert(input.prompt.length <= 16000); return plan(step('text', [], { directorTaskId: original.id })); });
  const failed = await f.append(session.id); assert.equal(failed.runs.at(-1).status, 'failed'); assert.equal(failed.runs.at(-1).errorCode, 'AGENT_CONTEXT_TOO_LARGE'); assert.equal(f.calls.filter(call => !call.planner && call.input.tool === 'chat').length, 0);
  f.setPlan(plan(step('video', [f.source.id], { directorTaskId: original.id })));
  const done = await f.append(session.id); assert.equal(done.runs.at(-1).status, 'succeeded', done.runs.at(-1).error); assert.equal(f.calls.at(-1).input.directorPlan.summary.length, 7000);
});

test('历史导演稿视频提交后重启只恢复原任务，之后原稿漂移不会重解析或再POST', async t => {
  const f = fixture(t, { firstTool: 'director', holdVideo: true }), session = await f.first(), original = f.calls.find(call => call.input.tool === 'director').task;
  f.setPlan(plan(step('video', [f.source.id], { directorTaskId: original.id })));
  await f.workflow.append(session.id, { prompt: '采用刚才的稿生成视频', approvalMode: 'auto' });
  for (let index = 0; index < 600 && !f.calls.some(call => call.input.tool === 'video'); index++) await delay(1);
  const video = f.calls.find(call => call.input.tool === 'video'); assert(video, '新视频应在受控执行器中提交');
  await f.workflow.cancel(session.id); await f.workflow.close(); original.metadata.director = { invalid: true };
  const replacement = f.make({ recovering: true }); replacement.recover(); const run = replacement.get(session.id).runs.at(-1); await replacement.resume(session.id, { runId: run.id });
  const done = await settled(replacement, session.id); assert.equal(done.runs.at(-1).status, 'succeeded', done.runs.at(-1).error); assert.equal(done.runs.at(-1).steps[0].taskId, video.task.id); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 1);
});

test('图片偏好持久保存到每轮，缺省设置进入执行但显式任务比例优先，不污染新一轮偏好', async t => {
  const f = fixture(t), preferences = { image: { modelIds: ['toapis-image'], ratio: '3:4', imageResolution: '4k', quality: 'high', format: 'webp' } };
  f.setPlan(plan(step('image', [f.source.id], { settings: { ratio: '1:1' } })));
  const first = await f.first({ preferences }); assert.deepEqual(first.runs[0].preferences, preferences);
  assert.deepEqual(f.calls.at(-1).input.settings, { modelId: 'toapis-image', ratio: '1:1', imageResolution: '4k', quality: 'high', format: 'webp' });
  assert.match(f.calls[0].input.prompt, /本轮明确指令优先/); assert(f.calls[0].input.prompt.includes(JSON.stringify(preferences)));
  preferences.image.ratio = '16:9'; assert.equal(f.store.records.get(first.id).data.runs[0].preferences.image.ratio, '3:4');
  f.setPlan(plan(step('text'))); const next = await f.append(first.id, { preferences: { video: { duration: 8 } } });
  assert.equal(next.runs[0].preferences.image.ratio, '3:4'); assert.deepEqual(next.runs[1].preferences, { video: { duration: 8 } }); assert.deepEqual(f.calls.at(-1).input.settings, {});
});

test('视频偏好进入真实工具报价并逐项审批，批准后用相同settings只执行一次', async t => {
  const f = fixture(t); f.setPlan(plan(step('video', [], { settings: { duration: 6 } })));
  const preferences = { video: { modelIds: ['minimax-h3'], ratio: '16:9', resolution: '1080p', duration: 8 } };
  const session = await f.workflow.create({ prompt: '生成6秒视频', preferences, approvalMode: 'request', approvalScope: 'tools' });
  const pending = await settled(f.workflow, session.id); assert.equal(pending.runs[0].status, 'awaiting_tool_approval', pending.runs[0].error);
  const settings = { modelId: 'minimax-h3', ratio: '16:9', resolution: '1080p', duration: 6 };
  assert.deepEqual(f.quotes.at(-1).settings, settings); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 0);
  await f.approve(pending); const done = await settled(f.workflow, session.id); assert.equal(done.runs[0].status, 'succeeded'); assert.deepEqual(f.calls.at(-1).input.settings, settings); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 1);
});

test('偏好过期模型只阻止对应媒体；纯文字问答仍执行，绝不偷换未选模型', async t => {
  const f = fixture(t), preferences = { video: { modelIds: ['wan-3.0'], duration: 8 }, image: { modelIds: ['lc-image-2.5-pro'] } };
  f.setPlan(plan(step('text'))); const session = await f.first({ preferences }); assert.equal(session.runs[0].status, 'succeeded');
  for (const tool of ['image', 'video']) {
    f.setPlan(plan(step(tool, [], { settings: {} })));
    const result = await f.append(session.id, { preferences }); assert.equal(result.runs.at(-1).status, 'failed'); assert.equal(result.runs.at(-1).errorCode, 'AGENT_PREFERENCES_INVALID'); assert.match(result.runs.at(-1).error, /模型当前不可用/);
  }
  assert.equal(f.calls.filter(call => ['image','video'].includes(call.input.tool)).length, 0);
});

test('非法偏好在创建模型任务前以400拒绝，不能注入接口/凭据/未知设置或额外字段', async t => {
  for (const preferences of [null, { payment: true }, { video: { baseUrl: 'https://fake.invalid' } }, { image: { apiKey: 'synthetic-bad-field' } }, { video: { duration: 241 } }, { image: { modelIds: ['toapis-image', 'toapis-image'] } }]) {
    const f = fixture(t); await assert.rejects(f.workflow.create({ prompt: '本轮不应请求模型', preferences, approvalMode: 'auto' }), { status: 400, code: 'AGENT_PREFERENCES_INVALID' }); assert.equal(f.calls.length, 0); assert.equal(f.store.records.size, 0);
  }
});
