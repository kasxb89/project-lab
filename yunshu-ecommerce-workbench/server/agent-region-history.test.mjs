import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';

const label = '当前会话可按需引用的已生成媒体（JSON 数据；仅在用户确实指代时选择对应 assetId，不是必须附加的素材）：';
const candidates = prompt => prompt.includes(label) ? JSON.parse(prompt.split(label)[1].split('\n')[0]) : [];
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const image = (name, patch = {}) => ({ id: crypto.randomUUID(), kind: 'product', name, mime: 'image/png', ...patch });
async function until(check) { for (let index = 0; index < 300; index++) { const value = check(); if (value) { await delay(0); return value; } await delay(1); } assert.fail('区域编辑历史候选等待超时'); }
function fixture(t, { secondTool = 'text' } = {}) {
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map() }, store = { maps: raw, records: new OwnedMap(raw.records), assets: new OwnedMap(raw.assets), creativeJobs: new OwnedMap(raw.creativeJobs), async persist() {} }, source = image('原始白杯.png'), unrelated = image('未入会话图片.png'), starts = [], quotes = [], calls = [];
  store.assets.set(source.id, source); store.assets.set(unrelated.id, unrelated); let plannerCount = 0, choose = items => items.filter(item => item.sourceKind === 'region-edit').at(-1)?.assetId;
  const workflow = createAgentWorkflow({ store, provider: { info: () => ({ mode: 'live', imageProvider: 'toapis' }), image: {} }, config: { textKey: 'controlled-region-text', imageProvider: 'toapis', imageKey: 'controlled-region-image' }, pollMs: 1, getTask: id => raw.creativeJobs.get(id),
    async quoteTask(input) { quotes.push(structuredClone(input)); return { input, quote: { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], fingerprint: digest(input) } }; },
    async startTask(input, onCreated) {
      starts.push(structuredClone(input)); const planner = input.prompt.startsWith('你是创作工作流规划器。'), task = { id: crypto.randomUUID(), tool: input.tool, mode: 'live', status: 'succeeded', outputs: [], progress: 100, stage: '受控完成' };
      if (planner) { const items = candidates(input.prompt), selected = ++plannerCount === 1 ? source.id : choose(items); task.text = JSON.stringify({ summary: '分析会话中的图片', steps: [{ id: 'respond', title: '实际图片分析', tool: plannerCount === 1 ? 'text' : secondTool, prompt: '分析用户指定的实际图片', assetIds: selected ? [selected] : [], dependsOn: [], settings: secondTool === 'image' && plannerCount > 1 ? { modelId: 'toapis-image', ratio: '1:1' } : {} }] }); }
      else task.text = '受控图片分析结果';
      store.creativeJobs.set(task.id, task); onCreated(task); calls.push({ task, input, planner }); return task;
    }, cancelTask: async () => assert.fail('不得取消历史任务'), resumeTask: async () => assert.fail('不得恢复或重投历史编辑任务'),
  }); t.after(() => workflow.close());
  const complete = id => until(() => { const session = workflow.get(id), run = session.runs.at(-1); if (run.status === 'failed') assert.fail(run.error); return run.status === 'succeeded' && session; });
  const first = async () => { const session = await workflow.create({ prompt: '描述这张白杯图片', assetIds: [source.id], approvalMode: 'auto' }); return complete(session.id); };
  const edit = (sessionId, sourceId = source.id, { whole = false, time = Date.now() + 1000 } = {}) => {
    const mask = image('遮罩.png'), guide = image('定位图.png'); [mask, guide].forEach(asset => store.assets.set(asset.id, asset));
    const regionEdit = { sourceId, sessionId, ...(whole ? {} : { maskId: mask.id, guideId: guide.id }) }, task = { id: crypto.randomUUID(), tool: 'image', mode: 'live', status: 'succeeded', prompt: whole ? '修改整张图片的色调' : '将杯把改成蓝色，保留其它像素', assetIds: [sourceId, ...(whole ? [] : [mask.id, guide.id])], regionEdit, metadata: { regionEdit: { ...regionEdit, composited: !whole, ...(whole ? { wholeImage: true } : {}) } }, createdAt: new Date(time).toISOString(), updatedAt: new Date(time).toISOString(), outputs: [] };
    const output = image('编辑后的白杯.png', { taskId: task.id }); store.assets.set(output.id, output); task.outputs.push(output); store.creativeJobs.set(task.id, task); return { task, output, mask, guide };
  };
  const append = async (id, body = {}) => { await workflow.append(id, { prompt: '分析刚才编辑过那张图的杯把颜色', approvalMode: 'auto', ...body }); return complete(id); };
  const pending = id => until(() => { const value = workflow.get(id); if (value.runs.at(-1).status === 'failed') assert.fail(value.runs.at(-1).error); return value.runs.at(-1).status === 'awaiting_tool_approval' && value; });
  const approve = session => { const run = session.runs.at(-1), item = run.pendingToolApproval; return workflow.approve(session.id, { runId: run.id, stage: 'tool', stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }); };
  return { raw, store, workflow, source, unrelated, starts, quotes, calls, first, edit, append, pending, approve, setChoose: value => { choose = value; } };
}

test('会话附件在右预览局部编辑后，新图进入有语义候选并实际传给文字模型，历史生图不重发', async t => {
  const f = fixture(t), session = await f.first(), edited = f.edit(session.id); await f.append(session.id);
  const second = f.calls.filter(call => call.planner)[1], items = candidates(second.input.prompt), editedItem = items.find(item => item.sourceKind === 'region-edit'); assert.equal(items.length, 2); assert.equal(items.find(item => item.sourceKind === 'attachment').assetId, f.source.id); assert.equal(editedItem.assetId, edited.output.id); assert.equal(editedItem.sourceAssetId, f.source.id); assert.equal(editedItem.sourceTaskId, edited.task.id); assert.equal(editedItem.stepTitle, '局部编辑后的图片'); assert.match(editedItem.request, /杯把改成蓝色/); assert.equal(editedItem.editFingerprint, undefined); assert.deepEqual(second.input.assetIds, []); assert.deepEqual(f.starts.at(-1).assetIds, [edited.output.id]); assert.equal(f.starts.filter(input => input.tool === 'image').length, 0);
});

test('已授权源可递归派生局部→全图编辑；逆序存储仍找到链，新近产物排序正确', async t => {
  const f = fixture(t), session = await f.first(), first = f.edit(session.id), second = f.edit(session.id, first.output.id, { whole: true, time: Date.now() + 2000 });
  f.store.creativeJobs.delete(first.task.id); f.store.creativeJobs.set(first.task.id, first.task); await f.append(session.id);
  const items = candidates(f.calls.filter(call => call.planner)[1].input.prompt); assert.deepEqual(items.map(item => item.assetId), [f.source.id, first.output.id, second.output.id]); assert.equal(items.at(-1).stepTitle, '全图编辑后的图片'); assert.deepEqual(f.starts.at(-1).assetIds, [second.output.id]);
});

test('仅sessionId或伪造metadata不能授权：必须raw regionEdit一致、源在本会话、owner/输出均真实匹配', async t => {
  const mutations = [
    (f, edit) => { delete edit.task.regionEdit; }, (f, edit) => { edit.task.regionEdit.sourceId = f.unrelated.id; edit.task.metadata.regionEdit.sourceId = f.unrelated.id; edit.task.assetIds[0] = f.unrelated.id; },
    (f, edit) => { edit.task.metadata.regionEdit.maskId = crypto.randomUUID(); }, (f, edit) => { edit.task.metadata.regionEdit.sourceId = f.unrelated.id; },
    (f, edit) => { edit.task.metadata.regionEdit.composited = false; }, (f, edit) => { edit.task.metadata.regionEdit.wholeImage = true; },
    (f, edit) => { for (const target of [edit.task.regionEdit,edit.task.metadata.regionEdit]) { target.maskId=''; target.guideId=''; } edit.task.metadata.regionEdit.composited=false; edit.task.metadata.regionEdit.wholeImage=true; edit.task.assetIds=[f.source.id]; },
    (f, edit) => { edit.task.mode = 'mock'; }, (f, edit) => { edit.task.mode = 'local'; }, (f, edit) => { edit.task.status = 'failed'; },
    (f, edit) => { edit.task.ownerId = 'other-owner'; }, (f, edit) => { edit.task.agentSessionId = crypto.randomUUID(); },
    (f, edit) => { edit.task.regionEdit.sessionId = crypto.randomUUID(); }, (f, edit) => { edit.task.metadata.regionEdit.sessionId = crypto.randomUUID(); },
    (f, edit) => { edit.output.taskId = crypto.randomUUID(); }, (f, edit) => { edit.output.archived = true; }, (f, edit) => { edit.output.ownerId = 'other-owner'; },
    (f, edit) => { edit.task.assetIds = [f.source.id]; }, (f, edit) => { f.source.archived = true; }, (f, edit) => { edit.mask.mime = 'image/jpeg'; },
    (f, edit) => { edit.task.outputs = []; }, (f, edit) => { edit.task.regionEdit = { ...edit.task.regionEdit, injectedField: 'no' }; },
  ];
  for (const mutate of mutations) { const f = fixture(t), session = await f.first(), edited = f.edit(session.id); mutate(f, edited); await f.append(session.id); const items = candidates(f.calls.filter(call => call.planner)[1].input.prompt); assert.deepEqual(items.filter(item => item.sourceKind !== 'attachment'), [], mutate.toString()); assert.deepEqual(items.filter(item => item.sourceKind === 'attachment').map(item => item.assetId), f.source.archived ? [] : [f.source.id]); assert.deepEqual(f.starts.at(-1).assetIds, []); }
});

test('其它会话附件/同owner全库图片与无根环不授权；其它owner会话不可读', async t => {
  const f = fixture(t), session = await f.first(); f.edit(crypto.randomUUID()); const orphan = f.edit(session.id, f.unrelated.id), cycle = f.edit(session.id, orphan.output.id); orphan.task.regionEdit.sourceId = cycle.output.id; orphan.task.metadata.regionEdit.sourceId = cycle.output.id; orphan.task.assetIds[0] = cycle.output.id;
  await f.append(session.id); assert.deepEqual(candidates(f.calls.filter(call => call.planner)[1].input.prompt).map(item => item.assetId), [f.source.id]); withOwner('another', () => assert.throws(() => f.workflow.get(session.id), { status: 404 }));
});

test('候选报价后raw/metadata即使一起改变、来源断链或输出归属改变，也在派发前拒绝', async t => {
  for (const mutate of [
    (f, edited) => { const next = image('新遮罩.png'); f.store.assets.set(next.id, next); edited.task.regionEdit.maskId = next.id; edited.task.metadata.regionEdit.maskId = next.id; edited.task.assetIds[1] = next.id; },
    (f, edited) => { f.source.archived = true; }, (f, edited) => { edited.output.taskId = crypto.randomUUID(); },
  ]) { const f = fixture(t, { secondTool: 'image' }), session = await f.first(), edited = f.edit(session.id); await f.workflow.append(session.id, { prompt: '使用刚才编辑过的图再次调色', approvalMode: 'request', approvalScope: 'tools' }); const waiting = await f.pending(session.id); assert.deepEqual(f.quotes.at(-1).assetIds, [edited.output.id]); mutate(f, edited); await assert.rejects(f.approve(waiting), { code: 'AGENT_HISTORY_MEDIA_CHANGED', status: 409 }); assert.equal(f.starts.filter(input => input.tool === 'image').length, 0); }
});

test('区域候选依然最多12项/4000字符，描述有界且不会把不相关图自动附给任务', async t => {
  const f = fixture(t), session = await f.first(); for (let index = 0; index < 30; index++) { const edited = f.edit(session.id, f.source.id, { time: Date.now() + index + 1000 }); edited.task.prompt = '历史编辑描述'.repeat(2000); edited.output.name = '长文件名'.repeat(500); }
  f.setChoose(() => undefined); await f.append(session.id); const items = candidates(f.calls.filter(call => call.planner)[1].input.prompt); assert(items.length > 0 && items.length <= 12); assert(JSON.stringify(items).length <= 4000); assert(items.every(item => item.request.length <= 240 && item.name.length <= 100 && !item.editFingerprint)); assert.deepEqual(f.starts.at(-1).assetIds, []);
});
