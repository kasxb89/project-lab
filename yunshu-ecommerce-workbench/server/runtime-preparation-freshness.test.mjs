import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import * as realFiles from 'node:fs/promises';
import ts from 'typescript';
import { createWorkbenchRuntimeControl } from './workbench-runtime-control.mjs';
import { TaskQueue } from './task-queue.mjs';
import { OwnedMap } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';

// All asset reads and private input bodies below live in these Maps. The real
// service code runs unchanged; this test never creates a file or database.
if (!process.execArgv.includes('--experimental-test-module-mocks')) {
  test('runtime preparation freshness (run with --experimental-test-module-mocks)', { skip: 'module mocks keep all asset and snapshot IO in memory' }, () => {});
} else {
const files = new Map(), snapshots = new Map();
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const missing = () => Object.assign(new Error('synthetic file absent'), { code: 'ENOENT' });
async function memoryOpen(path) {
  const value = files.get(String(path)); if (!value) throw missing();
  return { async stat({ bigint } = {}) { return { isFile: () => true, size: bigint ? BigInt(value.length) : value.length, dev: 1n, ino: 1n, mtimeNs: 1n, ctimeNs: 1n }; },
    async read(buffer, offset, length, position) { const part = value.subarray(position, position + length); part.copy(buffer, offset); return { bytesRead: part.length, buffer }; }, async close() {} };
}
const { default: filesDefault, ...fileExports } = realFiles;
mock.module('node:fs/promises', { namedExports: { ...fileExports, open: memoryOpen }, defaultExport: { ...filesDefault, open: memoryOpen } });
mock.module(new URL('./text-input-snapshots.mjs', import.meta.url).href, { namedExports: { createTextInputSnapshots: ({ dataDir }) => ({
  async find({ bindingFingerprint }) { return snapshots.get(dataDir + ':' + bindingFingerprint)?.handle || null; },
  async save(value) { const handle = { id: crypto.randomUUID(), requestHash: value.budget.requestHash, bindingFingerprint: value.bindingFingerprint }; snapshots.set(dataDir + ':' + value.bindingFingerprint, { handle, ...structuredClone(value) }); return handle; },
  async read(handle) { return structuredClone(snapshots.get(dataDir + ':' + handle.bindingFingerprint)); },
  async retain() {},
}) } });
const { createCreativeTools } = await import('./creative-tools.mjs');
const { createAgentWorkflow } = await import('./agent-workflow.mjs');

const wallet = { enabled: true, key: 'synthetic-runtime-service-key-32-characters', baseUrl: 'http://127.0.0.1:4381/api/yunshu-video/wallet' };
function runtime(key = 'synthetic-channel-a') {
  const channels = [
    { modelId: 'deepseek-v4.1-flash', channelId: 2, kind: 'text', protocol: 'openai-chat-completions', baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1', model: 'deepseek-v4.1-flash', apiKey: key },
    { modelId: 'happywan', channelId: 3, kind: 'video', protocol: 'happywan-videos', baseUrl: 'https://video.invalid/api/v1', model: 'happywan', apiKey: key },
    { modelId: 'happywan-prime', channelId: 3, kind: 'video', protocol: 'happywan-videos', baseUrl: 'https://video.invalid/api/v1', model: 'happywan-prime', apiKey: key },
  ];
  return { schema: 1, source: 'ecommerce-api', revision: hash(JSON.stringify(channels)), channels, models: channels.map(item => item.modelId), concurrency: { schema: 1, tasks: 2, generation: 2, localMedia: 1, revision: hash('workbench-concurrency:1:2:2:1') } };
}
async function fixture({ queue } = {}) {
  const state = { time: 0, source: runtime(), failure: '', reads: 0, prepareHook: null, textCalls: [] };
  const config = { commerce: { wallet, billing: { enabled: false } } };
  const control = createWorkbenchRuntimeControl({ wallet, config, now: () => state.time, applyLimits() {}, busy: () => Boolean(queue?.info().active || queue?.info().queued), fetchImpl: async () => {
    state.reads++; if (state.failure === 'timeout') throw Object.assign(new Error('synthetic timeout'), { name: 'TimeoutError' });
    return state.failure ? new Response('', { status: 503 }) : Response.json(state.source);
  } });
  config.workbenchControl = control; config.modelAvailability = control; await control.refresh();
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map() };
  const store = { maps: raw, records: new OwnedMap(raw.records), assets: new OwnedMap(raw.assets), creativeJobs: new OwnedMap(raw.creativeJobs), persist: async () => {} };
  const dataDir = '/synthetic-memory/' + crypto.randomUUID(), asset = { id: crypto.randomUUID(), mime: 'image/png', kind: 'image', name: 'synthetic.png', size: 8, width: 1, height: 1 };
  store.assets.set(asset.id, asset); files.set(dataDir + '/assets/' + asset.id, Buffer.from('asset-v1'));
  const provider = { info: () => ({ mode: 'live' }), speech: { transcriptionIdentity: async () => ({ engine: 'synthetic-asr' }) } };
  const tools = createCreativeTools({ store, provider, config, dataDir, prepareMessages: async () => {
    await state.prepareHook?.(); return { content: [{ type: 'text', text: 'synthetic reference' }], metadata: { analysisMethod: 'sampled-frames', audioTranscribed: false, mediaCount: 1 } };
  }, fetchImpl: async (address, options) => {
    if (String(address).endsWith('/text-rates')) return Response.json({ schema: 1, source: 'ecommerce-api', currency: 'CNY', priceType: 'retail', modelId: 'deepseek-v4.1-flash', group: 'product', revision: '1'.repeat(64), quotaUnitsPerCny: 100000, ratesPerMillionTokens: { input: 1, cacheHit: .1, output: 2 } });
    assert.equal(String(address), 'https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions'); state.textCalls.push(options.headers.Authorization);
    return Response.json({ model: 'deepseek-v4.1-flash', usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 }, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '受控回复' } }] });
  } });
  const task = () => tools.validate({ tool: 'chat', prompt: '分析所选图片', assetIds: [asset.id], settings: { modelId: 'deepseek-v4.1-flash' } });
  return { state, config, control, store, tools, task, asset };
}

test('media preparation longer than runtime TTL refreshes the healthy channel and returns a real frozen text quote', async () => {
  const f = await fixture(); f.state.prepareHook = () => { f.state.time += 7000; assert.throws(()=>f.control.assertFresh(),{code:'WORKBENCH_CONTROL_UNAVAILABLE'},'the original five-second TTL stays strict'); };
  const quote = await f.tools.quoteCost(f.task());
  assert.equal(quote.kind, 'text'); assert.equal(quote.modelId, 'deepseek-v4.1-flash'); assert.equal(typeof quote.preparedMedia.id, 'string');
  assert(f.state.reads >= 2); assert.equal(f.state.textCalls.length, 0); f.control.assertFresh();
});

test('a genuine backend failure or timeout after long preparation remains fail closed without submitting text', async () => {
  for (const failure of ['503', 'timeout']) {
    const f = await fixture(); f.state.prepareHook = () => { f.state.time += 7000; f.state.failure = failure; };
    await assert.rejects(f.tools.quoteCost(f.task()), { code: 'WORKBENCH_CONTROL_UNAVAILABLE' }); assert.equal(f.state.textCalls.length, 0);
  }
});

test('credential rotation during preparation asks for a new quote instead of mixing the original route with a new account', async () => {
  const f = await fixture(); f.state.prepareHook = () => { f.state.time += 7000; f.state.source = runtime('synthetic-channel-b'); };
  await assert.rejects(f.tools.quoteCost(f.task()), { code: 'TEXT_INPUT_SNAPSHOT_INVALID' }); assert.equal(f.state.textCalls.length, 0);
});

test('an admitted long task retains its original client while a new channel waits for the queue to drain', async () => {
  const queue = new TaskQueue({ concurrency: 1 }), f = await fixture({ queue });
  try {
    const original = f.task(); f.state.prepareHook = async () => { f.state.time += 7000; f.state.source = runtime('synthetic-channel-b'); await f.control.refresh({ force: true }); };
    await queue.enqueue('accepted-synthetic-text', () => f.tools.execute(original));
    assert.deepEqual(f.state.textCalls, ['Bearer synthetic-channel-a']);
    await f.control.refresh({ force: true }); assert.equal(f.config.textKey, 'synthetic-channel-b');
  } finally { await queue.close(); }
});

async function until(check) { for (let i = 0; i < 300; i++) { const result = check(); if (result) { await delay(0); return result; } await delay(1); } assert.fail('controlled Agent did not settle'); }
async function longAgent({ failure = '', rotate = false, compact = false } = {}) {
  const f = await fixture(), calls = [], quotes = [];
  const video = id => ({ id, title: '生成视频', tool: 'video', prompt: '商品展示', assetIds: [], dependsOn: ['advice'], settings: { modelId: 'happywan', duration: 4, ratio: '16:9', resolution: '480p' } });
  const quality = (id, sourceStepId) => ({ id, title: '增强已生成视频', tool: 'quality', prompt: '增强视频清晰度', assetIds: [], dependsOn: [sourceStepId], sourceStepId, outputIndex: 1, settings: { resolution: '720p', processingMethod: 'basic' } });
  const steps = [{ id: 'advice', title: '给出长建议', tool: 'text', prompt: '分析需求', assetIds: [], dependsOn: [], settings: {} }, video('video-a'), video('video-b'), quality('quality-a', 'video-a'), quality('quality-b', 'video-b'), { id: 'finish', title: '总结', tool: 'text', prompt: '总结结果', assetIds: [], dependsOn: ['quality-a', 'quality-b'], settings: {} }];
  const workflow = createAgentWorkflow({ store: f.store, provider: { info: () => ({ mode: 'live' }) }, config: f.config, pollMs: 1,
    getLocalTools: () => [{ tool: 'quality', engines: [{ id: 'local-ffmpeg-quality', name: 'FFmpeg', method: 'basic' }], limits: { maxSourcePixels: 2073600, maxOutputPixels: 8294400, maxDuration: 300, maxFrames: 18000, maxTotalSourcePixels: 37324800000, maxBytes: 209715200 } }],
    getTask: id => f.store.creativeJobs.get(id), cancelTask: async () => {}, resumeTask: async () => assert.fail('no accepted task needs recovery'),
    quoteTask: async input => { f.control.assertFresh(); quotes.push(input); return { input, quote: { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], fingerprint: hash(input) } }; },
    startTask: async (input, onCreated) => {
      const planner = input.prompt.startsWith('你是创作工作流规划器。');
      const task = { ...input, id: crypto.randomUUID(), mode: 'live', status: 'succeeded', outputs: [], text: planner ? JSON.stringify({ summary: '先给建议再做五步', steps }) : '受控长文字建议' };
      f.store.creativeJobs.set(task.id, task); onCreated(task); calls.push(task);
      if (!planner) { f.state.time += 7000; f.state.failure = failure; if (rotate) f.state.source = runtime('synthetic-channel-b'); }
      return task;
    },
  });
  const session = await workflow.create({ prompt: compact ? '商'.repeat(11990) : '给我视频创作建议并制作成片', ...(compact?{assetIds:[f.asset.id]}:{}), approvalMode: 'request', approvalScope: 'tools' });
  const settled = await until(() => { const value = workflow.get(session.id); return ['failed', 'awaiting_tool_approval'].includes(value.runs[0].status) && value; });
  return { ...f, workflow, session, settled, calls, quotes };
}

test('a completed long text step refreshes before next stepInput validation and preserves all five unsubmitted steps', async () => {
  const f = await longAgent();
  try { const run = f.settled.runs[0]; assert.equal(run.status, 'awaiting_tool_approval', run.error); assert.equal(run.pendingToolApproval.stepId, 'video-a'); assert.equal(run.steps.filter(step => !step.taskId).length, 5); assert.equal(f.calls.length, 2); assert.equal(f.quotes.length, 1); }
  finally { await f.workflow.close(); }
});

test('real runtime failures at the next Agent admission remain explicit and only an explicit resume can recover', async () => {
  const f = await longAgent({ failure: '503' });
  try {
    const run = f.settled.runs[0]; assert.equal(run.status, 'failed'); assert.equal(run.errorCode, 'WORKBENCH_CONTROL_UNAVAILABLE'); assert.equal(f.calls.length, 2); assert.equal(f.quotes.length, 0);
    f.state.failure = ''; await f.workflow.resume(f.session.id, { runId: run.id, allowNewSubmissions: true });
    const pending = await until(() => { const value = f.workflow.get(f.session.id); return value.runs[0].status === 'awaiting_tool_approval' && value; });
    assert.equal(pending.runs[0].pendingToolApproval.stepId, 'video-a'); assert.equal(f.calls.length, 2);
  } finally { await f.workflow.close(); }
});

test('a channel change after the previous text task blocks the old Agent plan before any new task', async () => {
  const f = await longAgent({ rotate: true });
  try { assert.equal(f.settled.runs[0].errorCode, 'AGENT_MODEL_CHANGED'); assert.equal(f.calls.length, 2); assert.equal(f.quotes.length, 0); }
  finally { await f.workflow.close(); }
});

test('full and compact planners receive the actual HappyWan duration, reference and audio/count schema without private routes', async () => {
  for (const compact of [false,true]) {
    const f=await longAgent({compact});
    try {
      const prompt=f.calls[0].prompt,line=prompt.split('\n').find(value=>value.startsWith('当前模型目录及原生参数：'));
      const catalog=JSON.parse(line.slice('当前模型目录及原生参数：'.length));
      const happywan=catalog.parameters.find(item=>item.id==='happywan');assert(happywan,'native parameters cannot be an empty list');
      assert.deepEqual(happywan.params.duration,{type:'int',min:4,max:45,step:1});
      assert.deepEqual(happywan.media,{images:50,videos:0,audios:0});
      assert.equal(happywan.params.generate_audio.type,'bool');assert.deepEqual(happywan.params.count,{type:'int',min:1,max:1});
      const prime=catalog.parameters.find(item=>item.id==='happywan-prime');assert.equal(prime.sameParametersAs,'happywan');
      assert(!Object.hasOwn(happywan.params,'seed'));assert(!Object.hasOwn(happywan.params,'motion_strength'));
      assert.doesNotMatch(line,/https?:|apiKey|synthetic-channel/);assert.doesNotMatch(prompt,/视频最多9图3视频3音频|H3单次|targetDuration成片4–240/);
      assert(JSON.stringify(catalog.parameters).length<=(compact?1400:4500));assert(prompt.length<=16000);
    } finally { await f.workflow.close(); }
  }
});

test('an initial known runtime pre-admission rejection exposes safe recovery but never resumes automatically', async () => {
  const f=await fixture(),calls=[];f.state.time=7000;f.state.failure='503';
  const workflow=createAgentWorkflow({store:f.store,provider:{info:()=>({mode:'live'})},config:f.config,pollMs:1,getTask:id=>f.store.creativeJobs.get(id),cancelTask:async()=>{},resumeTask:async()=>assert.fail('no task was admitted'),startTask:async(input,onCreated)=>{
    const planner=input.prompt.startsWith('你是创作工作流规划器。');const task={...input,id:crypto.randomUUID(),mode:'live',status:'succeeded',outputs:[],text:planner?JSON.stringify({summary:'只回复',steps:[{id:'reply',title:'回复',tool:'text',prompt:'回复问候',assetIds:[],dependsOn:[],settings:{}}]}):'受控问候'};
    f.store.creativeJobs.set(task.id,task);onCreated(task);calls.push(task);return task;
  }});
  try {
    const session=await workflow.create({prompt:'你好',approvalMode:'request',approvalScope:'tools'});
    const failed=await until(()=>{const value=workflow.get(session.id);return value.runs[0].status==='failed'&&value;});
    assert.equal(failed.runs[0].errorCode,'WORKBENCH_CONTROL_UNAVAILABLE');assert.equal(failed.runs[0].plannerTaskId,undefined);assert.equal(failed.runs[0].recovery.available,true);assert.equal(calls.length,0);
    f.state.failure='';await assert.rejects(workflow.resume(session.id,{runId:failed.runs[0].id}),{code:'NEW_SUBMISSIONS_REQUIRED'});assert.equal(calls.length,0);
    await workflow.resume(session.id,{runId:failed.runs[0].id,allowNewSubmissions:true});
    await until(()=>workflow.get(session.id).runs[0].status==='succeeded');assert.equal(calls.length,2);
  } finally { await workflow.close(); }
});

test('workspace draft preparation refreshes after async work and rejects a changed channel revision', async () => {
  const source = await realFiles.readFile(new URL('./workspace-routes.mjs', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('workspace-routes.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const outer = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createWorkspaceRoutes');
  const draft = outer.body.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'draftFor').getText(ast);
  for (const rotate of [false, true]) {
    const f = await fixture(); const creative = { async prepareInput() { f.state.time += 7000; if (rotate) f.state.source = runtime('synthetic-channel-b'); }, validate(input) { f.control.assertFresh(); return input; } };
    const run = new Function('config', 'creative', 'HttpError', 'allowSimulated', 'MEDIA_TOOLS', draft + ';return draftFor;')(f.config, creative, HttpError, true, new Set());
    if (rotate) await assert.rejects(run({ tool: 'chat' }), { code: 'MODEL_IDENTITY_CHANGED' });
    else assert.equal((await run({ tool: 'chat' })).draft.tool, 'chat');
  }
});
}
