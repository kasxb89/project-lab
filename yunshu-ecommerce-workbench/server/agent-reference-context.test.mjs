import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { OwnedMap } from './tenant-context.mjs';
import { validateYcapiSettings, validateYcapiAssets } from '../shared/ycapi-parameters.mjs';
const config = { textKey: 'synthetic-agent-context-no-network', ycapi: { apiKey: 'synthetic-agent-context-no-network' } };
const native = createYcapiCatalog({ config }), model = native.get('ycapi-seedance-2-5'), models = [...native.list().images, ...native.list().videos];
const image = () => ({ id: crypto.randomUUID(), mime: 'image/jpeg', name: 'owned-image.jpg', size: 1024, width: 512, height: 512 });
const video = () => ({ id: crypto.randomUUID(), mime: 'video/mp4', name: 'owned-history-video.mp4', size: 1024, width: 1280, height: 720, duration: 2, fps: 30 });
const plan = (ids,assetRoles) => ({ summary: '按所选模型使用完整参考', steps: [{ id: 'create', title: '多模态参考视频', tool: 'video', prompt: '依次参考这些图片和前轮视频', assetIds: ids, ...(assetRoles?{assetRoles}:{}), dependsOn: [], settings: { modelId: model.id, providerParams: { mode: 'reference', duration: '5', count: 1 } } }] });
const digest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
async function fixture(t) {
  const raw = { assets: new Map(), records: new Map(), creativeJobs: new Map() }, store = { maps: raw, assets: new OwnedMap(raw.assets), records: new OwnedMap(raw.records), creativeJobs: new OwnedMap(raw.creativeJobs), persist: async () => {} };
  const images = Array.from({ length: 30 }, image), previousVideo = video(); for (const asset of [...images, previousVideo]) store.assets.set(asset.id, asset);
  const state = { starts: [], quotes: [], plannerPrompts: [], unexpectedMediaSubmissions: 0 };
  const workflow = createAgentWorkflow({ store, config, provider: { info: () => ({ mode: 'live' }), image: {}, video: {} }, pollMs: 1, getTask: id => store.creativeJobs.get(id),
    startTask: async (input, onCreated) => {
      assert.equal(input.tool, 'chat', 'this fixture must never submit a media task');
      const planner = input.prompt.startsWith('你是创作工作流规划器。');
      const task = { id: crypto.randomUUID(), tool: input.tool, status: 'succeeded', mode: 'live', outputs: [], progress: 100, stage: '纯mock文字任务', text: planner ? JSON.stringify(input.prompt.includes('引用30张新图及上轮视频') ? plan([...images.map(asset => asset.id), previousVideo.id],Object.fromEntries([...images.map(asset=>[asset.id,'product']),[previousVideo.id,'reference']])) : { summary: '保留前轮视频', steps: [{ id: 'read', title: '说明参考视频', tool: 'text', prompt: '说明这段素材', assetIds: [previousVideo.id], dependsOn: [], settings: {} }] }) : '这段视频已作为当前会话用户附件保留。' };
      if (planner) state.plannerPrompts.push(input.prompt); state.starts.push(input); store.creativeJobs.set(task.id, task); onCreated(task); return task;
    },
    quoteTask: async input => {
      let settings;try{settings=validateYcapiSettings({...input.settings,prompt:input.prompt}, model, { assets: input.assetIds.map(id => store.assets.get(id)) });delete settings.prompt;}catch(error){state.quoteError=error.message;throw error;}
      const request = { ...input, settings }; state.quotes.push(request);
      return { input: request, quote: { enabled: true, chargeable: true, credits: 310, availableCredits: 2000, sufficientBalance: true, components: [], requiresConfirmation: true, fingerprint: digest(request), pricing: { currency: 'CNY', totalRmb: .31, reservedRmb: .31, estimated: false, outputCount: 1, outputDurationSeconds: 5, totalOutputSeconds: 5, policyVersion: 'synthetic-test' } } };
    },
  });
  t.after(() => workflow.close());
  const wait = async (id, expected) => {
    for (let index = 0; index < 150; index++) { const result = workflow.get(id), run = result.runs.at(-1); if (run.status === expected) return result; if (run.status === 'failed') assert.fail(run.errorCode + ': ' + run.error+(state.quoteError?' ('+state.quoteError+')':'')); await delay(1); }
    assert.fail('controlled workflow did not reach ' + expected);
  };
  return { workflow, state, images, previousVideo, wait };
}

test('an existing session may combine 30 legacy current attachments with a legitimately selected prior video within the native 50-reference contract', async t => {
  const f = await fixture(t), first = await f.workflow.create({ prompt: '说明已上传的视频', assetIds: [f.previousVideo.id], approvalMode: 'request', approvalScope: 'tools' }); await f.wait(first.id, 'succeeded');
  await f.workflow.append(first.id, { prompt: '引用30张新图及上轮视频', assetIds: f.images.map(asset => asset.id), approvalMode: 'request', approvalScope: 'tools' });
  const result = await f.wait(first.id, 'awaiting_tool_approval'), pending = result.runs.at(-1).pendingToolApproval;
  assert(f.state.plannerPrompts.at(-1).includes(f.previousVideo.id), 'the real history selector supplied the owned prior attachment');
  assert.equal(pending.referenceCount, 31); assert.deepEqual(f.state.quotes[0].assetIds, [...f.images.map(asset => asset.id), f.previousVideo.id]);
  assert.equal(Object.keys(f.state.quotes[0].assetRoles).length,31);assert.deepEqual(pending.assetRoles,f.state.quotes[0].assetRoles);
  assert.equal(f.state.starts.filter(input => input.tool !== 'chat').length, 0, 'no user approval or model creation is performed');
});

test('expanded plan references stay bounded by 50 and the exact native media schema; foreign IDs and unsupported image counts remain rejected', () => {
  const assets = [...Array.from({ length: 30 }, image), ...Array.from({ length: 10 }, video), ...Array.from({ length: 10 }, () => ({ id: crypto.randomUUID(), mime: 'audio/wav', name: 'owned.wav', size: 1024, duration: 2 }))], ids = assets.map(asset => asset.id);
  const roles=Object.fromEntries(assets.map(asset=>[asset.id,asset.mime.startsWith('audio/')?'audio':asset.mime.startsWith('video/')?'reference':'product']));
  const checked = validateAgentPlan(plan(ids,roles), ids, models); assert.equal(checked.steps[0].assetIds.length, 50);assert.equal(Object.keys(checked.steps[0].assetRoles).length,50);
  assert.doesNotThrow(() => validateYcapiAssets({ model, settings: checked.steps[0].settings, assets,assetRoles:checked.steps[0].assetRoles }));
  const extra = image(); assert.throws(() => validateAgentPlan(plan([...ids, extra.id]), [...ids, extra.id], models), /上限/);
  assert.throws(() => validateAgentPlan(plan([...ids.slice(0, 30), crypto.randomUUID()]), ids, models), /未提供/);
  assert.throws(() => validateYcapiAssets({ model, settings: checked.steps[0].settings, assets: [...Array.from({ length: 31 }, image)] }), /30|数量/);
});
