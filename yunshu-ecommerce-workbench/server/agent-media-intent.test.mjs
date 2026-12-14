import {agentSubmissionTestContext,agentSubmissionTestResponse} from './agent-submission-test-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';
import { AGENT_MEDIA_ANALYSIS_PROMPT, resolveAgentMediaIntent, validAgentAnalysisAsset } from '../shared/agent-media-intent.mjs';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { createAgentSessionState, agentSessionPath } from '../src/agent-session-state.mjs';
import { validateAgentPreferences } from '../shared/agent-preferences.mjs';
const video = (changes = {}) => ({ id: crypto.randomUUID(), mime: 'video/mp4', kind: 'reference', name: 'owned.mp4', size: 1024, width: 1280, height: 720, duration: 2, fps: 24, ...changes });
test('media-only intent is explicit analysis, while empty input, missing ownership-visible files and malformed metadata are rejected', () => {
  const asset = video(); assert.deepEqual(resolveAgentMediaIntent('', [asset]), { prompt: AGENT_MEDIA_ANALYSIS_PROMPT, mediaOnlyAnalysis: true });
  assert.equal(resolveAgentMediaIntent(AGENT_MEDIA_ANALYSIS_PROMPT, [asset]).mediaOnlyAnalysis, true);
  assert.deepEqual(resolveAgentMediaIntent('  用户明确的生成指令  ', []), { prompt: '用户明确的生成指令', mediaOnlyAnalysis: false });
  for (const bad of [undefined, video({ size: 0 }), video({ size: NaN }), video({ mime: 'application/json' }), video({ archived: true }), video({ duration: NaN }), video({ duration: 121 }), video({ width: Infinity }), video({ height: -1 }), video({ fps: NaN }), video({ id: 'https://external.example/video.mp4' })]) {
    assert.equal(validAgentAnalysisAsset(bad), false); assert.throws(() => resolveAgentMediaIntent('', [bad]), { code: 'AGENT_MEDIA_INPUT_INVALID' });
  }
  assert.throws(() => resolveAgentMediaIntent('', []), /描述|选择/);
  const older = video(); delete older.duration; delete older.width; delete older.height; delete older.fps; assert.equal(validAgentAnalysisAsset(older), true, 'unknown facts remain for existing actual-file decoding, without inventing metadata');
});

function workflowFixture(t, mode = 'live') {
  const raw = { assets: new Map(), records: new Map(), creativeJobs: new Map() }, store = { maps: raw, assets: new OwnedMap(raw.assets), records: new OwnedMap(raw.records), creativeJobs: new OwnedMap(raw.creativeJobs), persist: async () => {} }, calls = [];
  const workflow = createAgentWorkflow({ store, config: { textKey: 'synthetic-media-intent-no-network' }, provider: { info: () => ({ mode }), image: {}, video: {} }, pollMs: 1, getTask: id => store.creativeJobs.get(id),
    startTask: async (input, onCreated) => {
      assert.equal(input.tool, 'chat', 'a media-only intent must never dispatch an image/video/director request');
      assert(!input.prompt.startsWith('你是创作工作流规划器。'), 'a fixed analysis intent needs no generative workflow inference');
      const task = { id: crypto.randomUUID(), tool: input.tool, prompt: input.prompt, assetIds: input.assetIds, mode, status: 'succeeded', progress: 100, outputs: [], text: '受控测试中的素材分析说明' }; calls.push(input); store.creativeJobs.set(task.id, task); onCreated(task); return task;
    }, quoteTask: async () => assert.fail('this controlled media-only test must not quote a media generation'),
  });
  t.after(() => workflow.close());
  const wait = async (id, status) => { for (let i = 0; i < 100; i++) { const session = workflow.get(id), run = session.runs.at(-1); if (run.status === status) return session; if (run.status === 'failed') assert.fail(run.error); await delay(1); } assert.fail('controlled media-only timeout'); };
  return { workflow, store, calls, wait };
}
for (const mode of ['live', 'mock']) test('media-only ' + mode + ' workflow uses one text-only analysis step with the original local source and unchanged approval preferences', async t => {
  const f = workflowFixture(t, mode), asset = video(); f.store.assets.set(asset.id, asset);
  const created = await f.workflow.create({ prompt: '', assetIds: [asset.id], approvalMode: 'request', approvalScope: 'tools', preferences: { video: { modelIds: ['minimax-h3'], duration: 60 } } });
  const done = await f.wait(created.id, 'succeeded'), run = done.runs[0]; assert.equal(run.prompt, AGENT_MEDIA_ANALYSIS_PROMPT); assert.equal(run.approvalMode, 'request'); assert.equal(run.approvalScope, 'tools');
  assert.equal(run.steps.length, 1); assert.equal(run.steps[0].tool, 'text'); assert.deepEqual(run.steps[0].assetIds, [asset.id]); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].settings.visualOnly, false); assert.deepEqual(f.calls[0].assetIds, [asset.id]); assert.equal(run.planner, undefined);
});
test('media-only server preserves request approval stages and does not turn automatic approval on', async t => {
  const f = workflowFixture(t), asset = video(); f.store.assets.set(asset.id, asset);
  const created = await f.workflow.create({ prompt: '', assetIds: [asset.id], approvalMode: 'request' }); assert.equal(created.runs[0].status, 'awaiting_plan_approval'); assert.equal(f.calls.length, 0);
  await f.workflow.approve(created.id, { runId: created.runs[0].id, stage: 'plan' }); const waiting = await f.wait(created.id, 'awaiting_approval'); assert.equal(f.calls.length, 0);
  await f.workflow.approve(created.id, { runId: waiting.runs[0].id, stage: 'execute' }); await f.wait(created.id, 'succeeded'); assert.equal(f.calls.length, 1);
});
test('media-only new round never adopts a previous director plan or old media, and foreign/archived inputs cannot create a run', async t => {
  const f = workflowFixture(t), firstAsset = video(), secondAsset = video(); f.store.assets.set(firstAsset.id, firstAsset); f.store.assets.set(secondAsset.id, secondAsset);
  const created = await f.workflow.create({ assetIds: [firstAsset.id], approvalMode: 'request', approvalScope: 'tools' }); await f.wait(created.id, 'succeeded');
  const record = f.store.records.get(created.id); record.data.runs[0].prompt = '旧导演稿要求立即生成新片'; record.data.runs[0].steps.push({ id: 'old_director', tool: 'director', assetIds: [firstAsset.id], dependsOn: [], settings: { duration: 60 } });
  await f.workflow.append(created.id, { prompt: '', assetIds: [secondAsset.id], approvalMode: 'request', approvalScope: 'tools' }); const done = await f.wait(created.id, 'succeeded');
  assert.equal(done.runs.at(-1).steps.length, 1); assert.deepEqual(f.calls.at(-1).assetIds, [secondAsset.id]); assert(!f.calls.at(-1).prompt.includes('旧导演稿要求立即生成新片'));
  await assert.rejects(withOwner('another-owner', () => f.workflow.create({ assetIds: [firstAsset.id] })), /素材不存在/);
  firstAsset.archived = true; await assert.rejects(f.workflow.create({ prompt: '', assetIds: [firstAsset.id] }), /已归档/);
  await assert.rejects(f.workflow.create({ prompt: '', assetIds: [] }), /描述|选择/);
});

const componentSource = await readFile(new URL('../src/AgentCloudWorkspace.tsx', import.meta.url), 'utf8'), componentAst = ts.createSourceFile('AgentCloudWorkspace.tsx', componentSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = componentAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'AgentCloudWorkspace'), declarations = component.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const compile = (name, context) => new Function(...Object.keys(context), ts.transpileModule('const ' + declarations.find(node => node.name.getText(componentAst) === name).getText(componentAst), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';return ' + name + ';')(...Object.values(context));
test('real Agent send callback admits owned media without text and sends an explicit analysis prompt; an empty composer still makes no request', async () => {
  const asset = video();
  for (const attachments of [[asset.id], []]) {
    const state = createAgentSessionState(); state.select(''); const calls = [], context = { ...agentSubmissionTestContext(), sessionState: { current: state }, mounted: { current: true }, submitting: { current: false }, locked: false, loading: false, prompt: '', attachments, assets: [asset], roleAssetIds: {}, preferences: {}, approval: 'request', titleRevision: { current: 0 }, setBusy: () => {}, setError: () => {}, setApprovalMenu: () => {}, setAddMenu: () => {}, endpoint: '/api/agent/sessions', post: body => ({ body: JSON.stringify(body) }), workspaceRequest: async (path, options) => { calls.push({ path, body: JSON.parse(options.body) }); return agentSubmissionTestResponse({id:'synthetic-session'},JSON.parse(options.body)); }, adopt: () => {}, protectTitle: value => value, setPrompt: () => {}, setAttachments: () => {}, setRoleAssetIds: () => {}, onNavigate: () => {}, summaries: async () => {}, errorText: error => error.message, agentSessionPath, validateAgentPreferences, resolveAgentMediaIntent };
    await compile('send', context)(); assert.equal(calls.length, attachments.length ? 1 : 0); if (calls.length) { assert.equal(calls[0].body.prompt, AGENT_MEDIA_ANALYSIS_PROMPT); assert.deepEqual(calls[0].body.assetIds, attachments); assert.equal(calls[0].body.approvalMode, 'request'); }
  }
  const ready = compile('mediaOnlyReady', { attachments: [asset.id], assets: [asset], validAgentAnalysisAsset }); assert.equal(ready, true);
  assert.equal(compile('mediaOnlyReady', { attachments: [asset.id], assets: [video({ id: asset.id, size: 0 })], validAgentAnalysisAsset }), false);
  assert(componentSource.includes('disabled={busy || loading || submissionBlocked || !prompt.trim()&&!mediaOnlyReady}'));
});
