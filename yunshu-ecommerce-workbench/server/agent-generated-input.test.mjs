import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap } from './tenant-context.mjs';

const limits = { maxSourcePixels: 1920 * 1080, maxOutputPixels: 3840 * 2160, maxDuration: 300, maxFrames: 18000, maxTotalSourcePixels: 1920 * 1080 * 18000, maxBytes: 200 * 1024 * 1024 };
const localTools = [{ tool: 'quality', engines: [{ id: 'local-ffmpeg-quality', name: 'FFmpeg 标准增强', method: 'basic' }, { id: 'local-realesrgan-quality', name: 'Real-ESRGAN', method: 'ai' }], limits, interpolation: { configured: false } }];
const step = (id, tool, patch = {}) => ({ id, title: id, tool, prompt: '执行用户当前需求', assetIds: [], dependsOn: [], settings: tool === 'video' || tool === 'director' ? { duration: 6 } : {}, ...patch });
const local = (patch = {}) => step('enhance', 'quality', { sourceStepId: 'generate', outputIndex: 1, dependsOn: ['generate'], settings: { resolution: '720p', fps: 'original', ratio: 'original', processingMethod: 'basic' }, ...patch });
const plan = (...steps) => ({ summary: '先生成所需成品，再增强指定成品', steps });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function waitFor(check) {
  for (let index = 0; index < 800; index++) { const result = check(); if (result) { await delay(0); return result; } await delay(1); }
  assert.fail('受控生成到本地处理链等待超时');
}
function fixture(t, knobs = {}) {
  const maps = { records: new Map(), assets: new Map(), creativeJobs: new Map() }, store = { maps, records: new OwnedMap(maps.records), assets: new OwnedMap(maps.assets), creativeJobs: new OwnedMap(maps.creativeJobs), async persist() {} };
  const calls = [], quotes = [], resumed = [], workflows = [], source = { id: crypto.randomUUID(), name: '当前上传原素材.png', kind: 'product', mime: 'image/png', width: 64, height: 64, size: 1000 };
  store.assets.set(source.id, source);
  let planned = plan(step('generate', knobs.firstTool || 'video'), local()), priceVersion = 1, releaseQuote;
  const make = ({ recovering = false } = {}) => {
    const workflow = createAgentWorkflow({ store, provider: { info: () => ({ mode: 'live' }), image: {}, video: {} }, config: { textKey: 'synthetic-text', imageKey: 'synthetic-image', videoKey: 'synthetic-video' }, getLocalTools: () => localTools, pollMs: 1,
      getTask: id => maps.creativeJobs.get(id),
      async quoteTask(input) {
        quotes.push(structuredClone(input));
        if (knobs.deferQualityQuote && input.tool === 'quality') await new Promise(resolve => { releaseQuote = resolve; });
        return { input: structuredClone(input), quote: { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], fingerprint: digest({ input, priceVersion }) } };
      },
      async startTask(input, created) {
        assert(!recovering, '恢复原任务不允许创建新请求');
        const planner = input.prompt.startsWith('你是创作工作流规划器。');
        calls.push({ input: structuredClone(input), planner, task: null });
        const call = calls.at(-1);
        if (knobs.unknownLocal && input.tool === 'quality') throw Object.assign(new Error('受控本地创建响应不确定'), { code: 'NETWORK_ERROR' });
        const task = { id: crypto.randomUUID(), tool: input.tool, mode: input.tool === 'quality' ? 'local' : 'live', status: knobs.holdGenerated && ['image','video'].includes(input.tool) || knobs.holdLocal && input.tool === 'quality' ? 'running' : 'succeeded', assetIds: [...input.assetIds], settings: { ...input.settings }, outputs: [], progress: 100, stage: '受控完成' };
        if (planner) task.text = JSON.stringify(planned);
        else if (input.tool === 'chat') { task.text = '已分析指定生成结果。'; if (knobs.textSidecar) { const asset = { id: crypto.randomUUID(), name: '不可替换源的分析附带文件.mp4', mime: 'video/mp4', taskId: task.id }; store.assets.set(asset.id, asset); task.outputs.push(asset); } }
        else if (input.tool === 'director') {
          task.metadata = { director: { title: '4秒单镜头', summary: '展示原素材', audioAssetIds: [], scenes: [{ start: 0, end: input.settings.duration, title: '展示', description: '展示商品', dialogue: '', camera: '近景', prompt: '保持商品外观', assetIds: input.assetIds }] } }; task.text = JSON.stringify(task.metadata.director);
        } else {
          const isVideo = input.tool === 'video' || input.tool === 'quality' && store.assets.get(input.assetIds[0])?.mime.startsWith('video/');
          const count = input.tool === 'quality' ? 1 : knobs.outputCount || 1;
          const add = (patch = {}) => { const asset = { id: crypto.randomUUID(), name: '真实任务的受控产物', kind: isVideo ? 'reference' : 'product', mime: isVideo ? 'video/mp4' : 'image/png', width: 64, height: 64, duration: isVideo ? 6 : undefined, fps: isVideo ? 2 : undefined, size: 1000, ...(input.tool === 'quality' ? { processing: { taskId: task.id, tool: input.tool, sourceAssetIds: input.assetIds } } : { taskId: task.id }), ...patch }; store.assets.set(asset.id, asset); task.outputs.push(asset); return asset; };
          if (knobs.intermediates && input.tool === 'video') add({ outputRole: 'segment', duration: 3 });
          for (let index = 0; index < count; index++) add(input.tool === 'video' ? { outputRole: 'final' } : {});
          if (knobs.intermediates && input.tool === 'video') add({ outputRole: 'last-frame', mime: 'image/png' });
        }
        store.creativeJobs.set(task.id, task); created(task); call.task = task;
        if (['image','video'].includes(input.tool)) knobs.changeGenerated?.(task, store);
        return task;
      },
      async cancelTask(id) { const task = store.creativeJobs.get(id); task.status = 'cancelled'; task.recovery = { available: true, requiresNewSubmissions: false }; return task; },
      async resumeTask(id) { resumed.push(id); const task = store.creativeJobs.get(id); task.status = 'succeeded'; return task; },
    }); workflows.push(workflow); return workflow;
  };
  const workflow = make(); t.after(async () => { releaseQuote?.(); for (const current of workflows) await current.close(); });
  const create = body => workflow.create({ prompt: '生成视频后增强画质', approvalMode: 'request', approvalScope: 'tools', ...body });
  const settled = id => waitFor(() => { const value = workflow.get(id); return ['failed','succeeded','cancelled','awaiting_tool_approval'].includes(value.runs.at(-1).status) && value; });
  const approve = (value, current = workflow) => { const run = value.runs.at(-1), item = run.pendingToolApproval; return current.approve(value.id, { runId: run.id, stage: 'tool', stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }); };
  const generate = async () => { const session = await create(), pending = await settled(session.id); assert.equal(pending.runs[0].status, 'awaiting_tool_approval', pending.runs[0].error); assert.equal(pending.runs[0].pendingToolApproval.tool, knobs.firstTool || 'video'); await approve(pending); return settled(session.id); };
  return { store, workflow, source, calls, quotes, resumed, create, settled, approve, generate, make, setPlan: value => { planned = value; }, changePrice: () => { priceVersion++; }, releaseQuote: () => { releaseQuote?.(); } };
}

test('显式生成源结构允许quality绑定前序成品；拒绝自引用/未知步骤/错误工具/混用原资产/缺失或非法序号', () => {
  const valid = validateAgentPlan(plan(step('generate','image'), local()), [], [], [], { localTools }); assert.equal(valid.steps[1].sourceStepId, 'generate'); assert.equal(valid.steps[1].outputIndex, 1); assert.deepEqual(valid.steps[1].assetIds, []);
  for (const patch of [{ sourceStepId: 'unknown' }, { sourceStepId: 'enhance' }, { dependsOn: [] }, { outputIndex: undefined }, { outputIndex: 0 }, { outputIndex: -1 }, { outputIndex: 1.5 }, { outputIndex: 31 }, { sourceStepId: undefined }, { tool: 'text' }, { tool: 'erase' }, { assetIds: [crypto.randomUUID()] }]) assert.throws(() => validateAgentPlan(plan(step('generate','image'), local(patch)), [], [], [], { localTools }));
  assert.throws(() => validateAgentPlan(plan(step('generate','text'), local()), [], [], [], { localTools }));
});

test('视频完成后才对指定成品做增强预检/报价；生成和增强分别逐项批准，各执行一次', async t => {
  const f = fixture(t), created = await f.create(), generation = await f.settled(created.id); assert.equal(generation.runs[0].status, 'awaiting_tool_approval', generation.runs[0].error);
  assert.equal(f.quotes.filter(input => input.tool === 'quality').length, 0); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 0);
  await f.approve(generation); const quality = await f.settled(created.id); assert.equal(quality.runs[0].pendingToolApproval?.tool, 'quality', quality.runs[0].error); assert.equal(quality.runs[0].pendingToolApproval.sourceKind, 'video');
  const output = f.calls.find(call => call.input.tool === 'video').task.outputs[0]; assert.deepEqual(f.quotes.at(-1).assetIds, [output.id]); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 0);
  await f.approve(quality); const done = await f.settled(created.id); assert.equal(done.runs[0].status, 'succeeded', done.runs[0].error); assert.deepEqual(f.calls.at(-1).input.assetIds, [output.id]); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 1); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 1); assert.equal(done.runs[0].steps[1].task.mode, 'local');
});

test('多张生成图按1起始序号精确选择第2张；视频成品序号排除中间片段及末帧', async t => {
  const image = fixture(t, { firstTool: 'image', outputCount: 2 }); image.setPlan(plan(step('generate','image'), local({ outputIndex: 2 })));
  const pending = await image.generate(); assert.equal(pending.runs[0].pendingToolApproval?.tool, 'quality', pending.runs[0].error); assert.equal(pending.runs[0].pendingToolApproval.sourceKind, 'image'); const outputs = image.calls.find(call => call.input.tool === 'image').task.outputs; assert.deepEqual(image.quotes.at(-1).assetIds, [outputs[1].id]); await image.approve(pending); assert.equal((await image.settled(pending.id)).runs[0].status, 'succeeded');
  const video = fixture(t, { intermediates: true }), waiting = await video.generate(), source = video.calls.find(call => call.input.tool === 'video').task.outputs; assert.equal(waiting.runs[0].pendingToolApproval?.tool, 'quality', waiting.runs[0].error); assert.deepEqual(video.quotes.at(-1).assetIds, [source[1].id]); assert.equal(source[1].outputRole, 'final');
});

test('生成源必须是本owner/session/run的真实成功产物；错误归属、类型、来源、归档与无输出均不报价增强', async t => {
  for (const changeGenerated of [task => { task.ownerId = 'other'; }, task => { task.agentSessionId = crypto.randomUUID(); }, task => { task.agentRunId = crypto.randomUUID(); }, task => { task.mode = 'mock'; }, task => { task.tool = 'chat'; }, task => { task.outputs = []; }, (task, store) => { store.assets.get(task.outputs[0].id).archived = true; }, (task, store) => { store.assets.get(task.outputs[0].id).ownerId = 'other'; }, (task, store) => { store.assets.get(task.outputs[0].id).taskId = crypto.randomUUID(); }, (task, store) => { store.assets.get(task.outputs[0].id).mime = 'audio/wav'; }]) {
    const f = fixture(t, { changeGenerated }), result = await f.generate(); assert.equal(result.runs[0].status, 'failed'); assert.equal(f.quotes.filter(input => input.tool === 'quality').length, 0); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 0);
  }
});

test('增强批准前源成品或元数据变化不能替换已绑定源；价格变化需新指纹再次允许', async t => {
  for (const change of [(task, f) => { f.store.assets.get(task.outputs[0].id).width = 128; }, task => { task.outputs.reverse(); }, (task, f) => { f.store.assets.get(task.outputs[0].id).archived = true; }]) {
    const f = fixture(t, { firstTool: 'image', outputCount: 2 }), pending = await f.generate(); assert.equal(pending.runs[0].pendingToolApproval?.tool, 'quality', pending.runs[0].error); change(f.calls.find(call => call.input.tool === 'image').task, f); await assert.rejects(f.approve(pending)); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 0);
  }
  const f = fixture(t), pending = await f.generate(); f.changePrice(); await assert.rejects(f.approve(pending), { code: 'AGENT_TOOL_QUOTE_CHANGED' }); const renewed = await f.settled(pending.id); assert.notEqual(renewed.runs[0].pendingToolApproval.quoteFingerprint, pending.runs[0].pendingToolApproval.quoteFingerprint); await f.approve(renewed); assert.equal((await f.settled(pending.id)).runs[0].status, 'succeeded');
});

test('生成后AI源/目标限额在增强报价前校验；不能偷偷降级标准滤镜', async t => {
  const f = fixture(t, { changeGenerated: (task, store) => { store.assets.get(task.outputs[0].id).width = 3840; store.assets.get(task.outputs[0].id).height = 2160; } });
  f.setPlan(plan(step('generate','video'), local({ settings: { resolution: '1080p', processingMethod: 'ai', version: 'professional' } })));
  const result = await f.generate(); assert.equal(result.runs[0].status, 'failed'); assert.match(result.runs[0].error, /像素上限/); assert.equal(f.quotes.filter(input => input.tool === 'quality').length, 0); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 0);
});

test('拒绝增强、等待生成时停止或增强报价中停止，都不会创建本地处理任务', async t => {
  const rejected = fixture(t), pending = await rejected.generate(), run = pending.runs[0], item = run.pendingToolApproval; assert.equal(item?.tool, 'quality', run.error); await rejected.workflow.reject(pending.id, { runId: run.id, stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }); assert.equal(rejected.calls.filter(call => call.input.tool === 'quality').length, 0);
  const running = fixture(t, { holdGenerated: true }), created = await running.create(), first = await running.settled(created.id); assert.equal(first.runs[0].status, 'awaiting_tool_approval', first.runs[0].error); await running.approve(first); await waitFor(() => running.calls.some(call => call.input.tool === 'video')); await running.workflow.cancel(created.id); assert.equal(running.quotes.filter(input => input.tool === 'quality').length, 0);
  const quoting = fixture(t, { deferQualityQuote: true }), initial = await quoting.create(), generation = await quoting.settled(initial.id); assert.equal(generation.runs[0].status, 'awaiting_tool_approval', generation.runs[0].error); await quoting.approve(generation); await waitFor(() => quoting.quotes.some(input => input.tool === 'quality')); await quoting.workflow.cancel(initial.id); quoting.releaseQuote(); await delay(5); assert.equal(quoting.workflow.get(initial.id).runs[0].status, 'cancelled'); assert.equal(quoting.calls.filter(call => call.input.tool === 'quality').length, 0);
});

test('待增强批准重启保留生成task与绑定源，明确批准后只处理一次，不重新生成', async t => {
  const f = fixture(t), pending = await f.generate(); assert.equal(pending.runs[0].pendingToolApproval?.tool, 'quality', pending.runs[0].error); await f.workflow.close();
  // A restart uses the same stored records and trusted task IDs; only the local step may be new.
  const count = f.calls.length, replacement = f.make(); replacement.recover(); const restored = replacement.get(pending.id); assert.equal(restored.runs[0].status, 'awaiting_tool_approval'); assert.equal(f.calls.length, count); await f.approve(restored, replacement);
  const done = await waitFor(() => { const value = replacement.get(pending.id); return ['succeeded','failed'].includes(value.runs[0].status) && value; }); assert.equal(done.runs[0].status, 'succeeded', done.runs[0].error); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 1); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 1);
});

test('增强已提交后重启只恢复原本地task，源后续改变不会重新增强或重新生成', async t => {
  const f = fixture(t, { holdLocal: true }), pending = await f.generate(); assert.equal(pending.runs[0].pendingToolApproval?.tool, 'quality', pending.runs[0].error); await f.approve(pending); await waitFor(() => f.calls.some(call => call.input.tool === 'quality')); const submitted = f.calls.find(call => call.input.tool === 'quality').task; await f.workflow.cancel(pending.id); await f.workflow.close();
  f.calls.find(call => call.input.tool === 'video').task.outputs = []; const replacement = f.make({ recovering: true }); replacement.recover(); const run = replacement.get(pending.id).runs[0]; await replacement.resume(pending.id, { runId: run.id });
  const done = await waitFor(() => { const value = replacement.get(pending.id); return ['succeeded','failed'].includes(value.runs[0].status) && value; }); assert.equal(done.runs[0].status, 'succeeded', done.runs[0].error); assert.equal(done.runs[0].steps[1].taskId, submitted.id); assert.deepEqual(f.resumed, [submitted.id]); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 1);
});

test('增强创建响应不确定保留原submitting，resume不能重复POST或重新生成', async t => {
  const f = fixture(t, { unknownLocal: true }), pending = await f.generate(); assert.equal(pending.runs[0].pendingToolApproval?.tool, 'quality', pending.runs[0].error); await f.approve(pending); const failed = await f.settled(pending.id), run = failed.runs[0]; assert.equal(run.status, 'failed'); assert.equal(run.submitting, 'enhance'); await assert.rejects(f.workflow.resume(pending.id, { runId: run.id, allowNewSubmissions: true }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' }); assert.equal(f.calls.filter(call => call.input.tool === 'video').length, 1); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 1);
});

test('普通原素材处理与生成后分析链并存；text附带文件不能替换显式生成源', async t => {
  const f = fixture(t, { firstTool: 'image', textSidecar: true }); f.setPlan(plan(step('generate','image'), step('analyze','text', { dependsOn: ['generate'] }), local({ dependsOn: ['generate','analyze'] })));
  const pending = await f.generate(); assert.equal(pending.runs[0].pendingToolApproval?.tool, 'quality', pending.runs[0].error); const output = f.calls.find(call => call.input.tool === 'image').task.outputs[0]; assert(f.calls.find(call => !call.planner && call.input.tool === 'chat').task.outputs.length); assert.deepEqual(f.quotes.at(-1).assetIds, [output.id]); await f.approve(pending); assert.equal((await f.settled(pending.id)).runs[0].status, 'succeeded');
  const legacy = fixture(t); legacy.setPlan(plan(step('explain','text'), step('enhance','quality', { assetIds: [legacy.source.id], dependsOn: ['explain'], settings: { resolution: '720p' } })));
  const initial = await legacy.create({ assetIds: [legacy.source.id] }), original = await legacy.settled(initial.id); assert.equal(original.runs[0].pendingToolApproval?.tool, 'quality', original.runs[0].error); assert.deepEqual(legacy.quotes.at(-1).assetIds, [legacy.source.id]);
});

test('本轮已完成本地增强成品可再次明确绑定处理，逐次审批保留准确sourceAssetIds', async t => {
  const f = fixture(t, { firstTool: 'image' }); f.setPlan(plan(step('generate','image'), local(), local({ id: 'enhance_again', sourceStepId: 'enhance', dependsOn: ['enhance'] })));
  const pending = await f.generate(); assert.equal(pending.runs[0].pendingToolApproval?.stepId, 'enhance', pending.runs[0].error); await f.approve(pending);
  const second = await f.settled(pending.id); assert.equal(second.runs[0].pendingToolApproval?.stepId, 'enhance_again', second.runs[0].error); const firstOutput = f.calls.find(call => call.input.tool === 'quality').task.outputs[0]; assert.deepEqual(f.quotes.at(-1).assetIds, [firstOutput.id]); await f.approve(second);
  const done = await f.settled(pending.id); assert.equal(done.runs[0].status, 'succeeded', done.runs[0].error); assert.equal(f.calls.filter(call => call.input.tool === 'quality').length, 2); assert.deepEqual(f.calls.at(-1).input.assetIds, [firstOutput.id]);
});

test('4秒导演稿必须结构化传递duration=4；缺失duration在导演稿模型请求前明确拒绝', async t => {
  const f = fixture(t); f.setPlan(plan(step('script','director', { assetIds: [f.source.id], settings: { duration: 4 } })));
  const created = await f.create({ prompt: '根据这张图写4秒单镜头导演稿', assetIds: [f.source.id], approvalMode: 'auto' }), done = await f.settled(created.id); assert.equal(done.runs[0].status, 'succeeded', done.runs[0].error); const task = f.calls.find(call => call.input.tool === 'director'); assert.equal(task.input.settings.duration, 4); assert.equal(task.task.metadata.director.scenes[0].end, 4); assert.match(f.calls[0].input.prompt, /director.*settings.duration/);
  const missing = fixture(t); missing.setPlan(plan(step('script','director', { assetIds: [missing.source.id], settings: {} })));
  const session = await missing.create({ prompt: '4秒单镜头', assetIds: [missing.source.id], approvalMode: 'auto' }), failed = await missing.settled(session.id); assert.equal(failed.runs[0].status, 'failed'); assert.equal(failed.runs[0].errorCode, 'AGENT_DIRECTOR_DURATION_REQUIRED'); assert.equal(missing.calls.filter(call => call.input.tool === 'director').length, 0);
});

test('真实会话DTO输出净化导演稿供结果卡使用，不泄露其他metadata；非法旧稿不崩会话', async t => {
  const f = fixture(t); f.setPlan(plan(step('script','director', { assetIds: [f.source.id], settings: { duration: 4 } })));
  const created = await f.create({ assetIds: [f.source.id], approvalMode: 'auto' }); await f.settled(created.id); const raw = f.calls.find(call => call.input.tool === 'director').task;
  raw.metadata.privateCheckpoint = { credential: 'must-not-expose-checkpoint' }; raw.metadata.director.internal = 'must-strip-plan-extension'; raw.text = JSON.stringify(raw.metadata.director);
  const view = f.workflow.get(created.id), dto = view.runs[0].steps[0].task;
  assert.deepEqual(Object.keys(dto.metadata), ['director']); assert.equal(dto.metadata.director.scenes[0].end, 4); assert.equal(dto.metadata.director.internal, undefined); assert(!JSON.stringify(dto).includes('must-not-expose-checkpoint')); assert(!JSON.stringify(dto).includes('must-strip-plan-extension')); assert.equal(raw.metadata.director.internal, 'must-strip-plan-extension', '读取不能修改任务原记录');
  delete raw.metadata.director.scenes; const malformed = f.workflow.get(created.id); assert.equal(malformed.runs[0].status, 'succeeded'); assert.equal(malformed.runs[0].steps[0].task.metadata, undefined);
});

test('导演稿DTO只认可当前成功真实任务及有效素材归属，规划器/错owner/session/run均无metadata', async t => {
  for (const change of [task => { task.status = 'failed'; }, task => { task.mode = 'mock'; }, task => { task.ownerId = 'other'; }, task => { task.agentSessionId = crypto.randomUUID(); }, task => { task.agentRunId = crypto.randomUUID(); }, (task,f) => { f.source.archived = true; }, (task,f) => { f.source.ownerId = 'other'; }]) {
    const f = fixture(t); f.setPlan(plan(step('script','director', { assetIds: [f.source.id], settings: { duration: 4 } })));
    const created = await f.create({ assetIds: [f.source.id], approvalMode: 'auto' }); await f.settled(created.id); const raw = f.calls.find(call => call.input.tool === 'director').task; change(raw, f); const dto = f.workflow.get(created.id).runs[0]; assert.equal(dto.steps[0].task.metadata, undefined); assert.equal(dto.planner.metadata, undefined);
  }
});
