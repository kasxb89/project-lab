import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { canvasRoleIds, canvasTaskInput, cloneGraph, inputSignature } from '../shared/canvas-workflow.mjs';

const image = id => ({ id, name: '人物参考', mime: 'image/png', kind: 'person' });
const node = (id, patch = {}) => ({ id, type: 'image', title: id, assetIds: [], dependencies: [], prompt: '保留人物', settings: { ratio: '16:9', resolution: '2k', duration: 4, audio: false }, ...patch });
const plan = steps => ({ summary: '使用用户明确选择的角色', steps });
const step = (patch = {}) => ({ id: 'create', title: '生成图片', tool: 'image', prompt: '保持人物一致', assetIds: [], dependsOn: [], settings: {}, ...patch });
async function until(get) { for (let i = 0; i < 200; i++) { const value = get(); if (value) return value; await delay(5); } assert.fail('角色流程超时'); }
function fixture() {
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map() }, inputs = [];
  const store = { maps: raw, records: new OwnedMap(raw.records), assets: new OwnedMap(raw.assets), creativeJobs: new OwnedMap(raw.creativeJobs), async persist() {} };
  const first = image(crypto.randomUUID()), second = image(crypto.randomUUID()), original = { id: crypto.randomUUID(), mime: 'video/mp4', name: '角色原始审计视频' };
  [first, second, original].forEach(asset => store.assets.set(asset.id, asset));
  const role = { id: crypto.randomUUID(), type: 'role', title: '已选角色', data: { imageIds: [first.id, second.id], sourceVideoId: original.id, authorized: true } }; store.records.set(role.id, role);
  let planned, hold = false;
  const workflow = createAgentWorkflow({ store, provider: { info: () => ({ mode: 'live' }), image: {}, video: {} }, config: { textKey: 'fixture-only-not-real' }, pollMs: 1,
    getTask: id => store.creativeJobs.get(id),
    async startTask(input, onCreated) { inputs.push(input); const task = { id: crypto.randomUUID(), tool: input.tool, status: hold && inputs.length > 1 ? 'running' : 'succeeded', outputs: [], progress: 100, stage: '受控测试', mode: 'live', ...(inputs.length === 1 ? { text: JSON.stringify(planned) } : {}) }; store.creativeJobs.set(task.id, task); onCreated(task); return task; },
    async cancelTask(id) { const task = store.creativeJobs.get(id); task.status = 'cancelled'; task.recovery = { available: true, requiresNewSubmissions: false }; return task; },
    async resumeTask(id) { const task = store.creativeJobs.get(id); task.status = 'succeeded'; return task; },
  });
  return { store, role, first, second, original, workflow, inputs, setPlan(value) { planned = value; }, hold() { hold = true; } };
}

test('Canvas：显式角色与图片快照持久保留，素材相同不自动猜角色，输出不继承私有角色', () => {
  const assets = [image('front'), image('side'), image('generated')], source = node('source', { assetIds: ['front', 'side'], roleIds: ['selected-role'], roleAssetIds: { 'selected-role': ['front', 'side'] } }), target = node('target', { dependencies: ['source'] });
  const graph = [source, target], request = canvasTaskInput(target, graph, assets); assert.deepEqual(request.roleIds, ['selected-role']); assert.deepEqual(request.assetIds, ['front', 'side']);
  const saved = cloneGraph({ nodes: graph }); assert.deepEqual(saved.nodes[0].roleIds, ['selected-role']); assert.deepEqual(saved.nodes[0].roleAssetIds, source.roleAssetIds);
  const before = inputSignature(target, graph, assets); assert.notEqual(before, inputSignature(target, [{ ...source, roleIds: [] }, target], assets));
  assert.equal(canvasTaskInput(node('plain', { assetIds: ['front', 'side'] }), [], assets).roleIds, undefined);
  assert.deepEqual(canvasRoleIds(target, [{ ...source, outputIds: ['generated'] }, target], ['generated']), []);
  assert.deepEqual(canvasRoleIds(target, graph, ['front']), []);
});

test('Agent：规划器只能选择用户角色且完整绑定对应步骤素材，不能发明/隐式丢失角色', () => {
  const roles = [{ id: 'selected', assetIds: ['front', 'side'] }], allowed = ['front', 'side'];
  assert.deepEqual(validateAgentPlan(plan([step({ assetIds: allowed, roleIds: ['selected'] })]), allowed, [], roles).steps[0].roleIds, ['selected']);
  for (const value of [step({ assetIds: allowed, roleIds: ['invented'] }), step({ assetIds: ['front'], roleIds: ['selected'] }), step({ assetIds: allowed })]) assert.throws(() => validateAgentPlan(plan([value]), allowed, [], roles), { code: 'AGENT_PLAN_INVALID' });
  assert.equal(validateAgentPlan(plan([step({ assetIds: ['front'] })]), allowed, [], roles).steps[0].roleIds, undefined);
  assert.throws(() => validateAgentPlan(plan([step({ assetIds: allowed, roleIds: ['selected'] })]), allowed), { code: 'AGENT_PLAN_INVALID' });
});

test('Agent：同owner授权与完整已选图片必需，不自动追加审计原片；角色变更在批准前阻断', async t => {
  const env = fixture(); t.after(() => env.workflow.close());
  const body = { prompt: '使用这个角色', assetIds: [env.first.id, env.second.id], roleIds: [env.role.id], approvalMode: 'request' };
  await assert.rejects(withOwner('other-owner', () => env.workflow.create({ ...body, assetIds: [] })), { code: 'AGENT_ROLE_INVALID' });
  await assert.rejects(env.workflow.create({ ...body, assetIds: [env.first.id] }), { code: 'AGENT_ROLE_CHANGED' });
  env.role.data.authorized = false; await assert.rejects(env.workflow.create(body), { code: 'ROLE_AUTHORIZATION_REQUIRED' }); env.role.data.authorized = true;
  const session = await env.workflow.create(body), run = session.runs[0]; assert.deepEqual(run.assetIds, body.assetIds); assert(!run.assetIds.includes(env.original.id)); assert.equal(run.roleBindings, undefined);
  env.role.data.imageIds = [env.first.id]; await assert.rejects(env.workflow.approve(session.id, { runId: run.id, stage: 'plan' }), { code: 'AGENT_ROLE_CHANGED', status: 409 }); assert.equal(env.inputs.length, 0);
});

test('Agent：角色进入真实规划上下文和指定步骤，未选择角色的步骤不额外绑定；重启前历史快照完整', async t => {
  const env = fixture(); t.after(() => env.workflow.close());
  const assetIds = [env.first.id, env.second.id], roleIds = [env.role.id];
  env.setPlan(plan([step({ assetIds, roleIds }), step({ id: 'write', title: '独立文案', tool: 'text', prompt: '写字幕', dependsOn: ['create'] })]));
  const session = await env.workflow.create({ prompt: '先用角色出图再写字幕', assetIds, roleIds, approvalMode: 'auto' });
  await until(() => env.workflow.get(session.id).runs[0].status === 'succeeded');
  assert.equal(env.inputs.length, 3); assert.deepEqual(env.inputs[0].roleIds, roleIds); assert(env.inputs[0].prompt.includes(env.role.title)); assert(env.inputs[0].prompt.includes(env.role.id)); assert.deepEqual(env.inputs[1].roleIds, roleIds); assert.deepEqual(env.inputs[1].assetIds, assetIds); assert.equal(env.inputs[2].roleIds, undefined);
  const saved = structuredClone(env.store.records.get(session.id)); assert.deepEqual(saved.data.runs[0].roleIds, roleIds); assert(saved.data.runs[0].roleBindings[env.role.id]); assert(!JSON.stringify(env.workflow.get(session.id)).includes(saved.data.runs[0].roleBindings[env.role.id]));
});

test('Agent：已批准后角色变更不提交后续新请求，已提交任务仍可只查询恢复', async t => {
  const env = fixture(); t.after(() => env.workflow.close()); env.hold();
  const assetIds = [env.first.id, env.second.id], roleIds = [env.role.id]; env.setPlan(plan([step({ assetIds, roleIds })]));
  const session = await env.workflow.create({ prompt: '执行一次角色图', assetIds, roleIds, approvalMode: 'auto' });
  await until(() => env.inputs.length === 2); const current = env.workflow.get(session.id), runId = current.runs[0].id;
  await env.workflow.cancel(session.id); await until(() => env.store.creativeJobs.get(current.runs[0].steps[0].taskId)?.status === 'cancelled');
  env.role.data.authorized = false;
  // No new upstream submission is needed: a revoked role must not force a resend.
  await until(() => env.workflow.get(session.id).runs[0].status === 'cancelled'); await delay(5);
  await env.workflow.resume(session.id, { runId }); await until(() => env.workflow.get(session.id).runs[0].status === 'succeeded'); assert.equal(env.inputs.length, 2);
});

test('Agent：执行途中角色变化只阻断未提交步骤，不新增下一笔模型请求', async t => {
  const env=fixture();t.after(()=>env.workflow.close());env.hold();
  const assetIds=[env.first.id,env.second.id],roleIds=[env.role.id];env.setPlan(plan([step({assetIds,roleIds}),step({id:'next',title:'下一张',assetIds,roleIds,dependsOn:['create']})]));
  const session=await env.workflow.create({prompt:'同一角色依次出两张图',assetIds,roleIds,approvalMode:'auto'});await until(()=>env.inputs.length===2);
  const current=env.workflow.get(session.id);env.role.data.imageIds=[env.first.id];env.store.creativeJobs.get(current.runs[0].steps[0].taskId).status='succeeded';
  await until(()=>env.workflow.get(session.id).runs[0].status==='failed');assert.equal(env.workflow.get(session.id).runs[0].errorCode,'AGENT_ROLE_CHANGED');assert.equal(env.inputs.length,2);assert.equal(env.workflow.get(session.id).runs[0].steps[1].taskId,undefined);
});
