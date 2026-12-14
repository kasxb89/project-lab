import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { createAgentWorkflow, validateAgentPlan } from './agent-workflow.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { validateAgentRegionSelection } from './agent-local-tools.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './providers/media-files.mjs';
import { createApp } from './app.mjs';

const limits = { maxSourcePixels: 1920 * 1080, maxOutputPixels: 3840 * 2160, maxDuration: 300, maxFrames: 18000, maxTotalSourcePixels: 1920 * 1080 * 18000, maxBytes: 200 * 1024 * 1024 };
const localCatalog = () => [{ tool: 'quality', engines: [{ id: 'local-ffmpeg-quality', name: 'FFmpeg 标准增强', method: 'basic' }, { id: 'local-realesrgan-quality', name: 'Real-ESRGAN General x4v3', method: 'ai' }], limits, interpolation: { configured: false } }, { tool: 'erase', engines: [{ id: 'local-lama-erase', name: 'LaMa FP32', method: 'ai' }], limits: { ...limits, maxSourcePixels: 2560 * 1440 } }];
const rectangle = { unit: 'normalized', x: 0.7, y: 0.05, width: 0.15, height: 0.1 };
const plan = (tool, assetIds, settings = {}) => ({ summary: '处理现有素材', steps: [{ id: 'process', title: tool === 'quality' ? '增强画质' : '擦除已选区域', tool, prompt: '按用户已确认要求处理现有素材', assetIds, dependsOn: [], settings }] });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function until(check) { for (let i = 0; i < 300; i++) { const value = check(); if (value) { await delay(0); return value; } await delay(1); } assert.fail('本地Agent工作流等待超时'); }
function fixture(t, { tool = 'quality', settings = {}, hold = false, unknown = false, sourcePatch = {}, getCatalog = localCatalog, extraConfig = {}, textOutputs = false } = {}) {
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map() }, store = { maps: raw, records: new OwnedMap(raw.records), assets: new OwnedMap(raw.assets), creativeJobs: new OwnedMap(raw.creativeJobs), async persist() {} }, source = { id: crypto.randomUUID(), name: '源视频.mp4', mime: 'video/mp4', width: 1280, height: 720, duration: 2, fps: 2, size: 1000, ...sourcePatch }, calls = [], starts = [], quotes = [], resumes = [];
  store.assets.set(source.id, source); let planned = plan(tool, [source.id], settings);
  const workflow = createAgentWorkflow({ store, provider: { info: () => ({ mode: 'live' }), image: {}, video: {} }, config: { textKey: 'controlled-local-text', imageKey: 'controlled-local-image', imageProvider: 'toapis', videoKey: 'controlled-local-video', ...extraConfig }, getLocalTools: getCatalog, pollMs: 1, getTask: id => store.creativeJobs.get(id),
    async quoteTask(input) { quotes.push(structuredClone(input)); return { input: structuredClone(input), quote: { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], fingerprint: hash(input) } }; },
    async startTask(input, onCreated) { starts.push(structuredClone(input)); const planner = input.prompt.startsWith('你是创作工作流规划器。');
      if (unknown && ['quality', 'erase'].includes(input.tool)) throw Object.assign(new Error('受控未知提交'), { code: 'NETWORK_ERROR' });
      const task = { id: crypto.randomUUID(), tool: input.tool, status: hold && !planner ? 'running' : 'succeeded', mode: ['quality', 'erase'].includes(input.tool) ? 'local' : 'live', outputs: [], progress: 100, stage: '受控完成', text: planner ? JSON.stringify(planned) : input.tool === 'chat' ? '请到 [水印擦除](/toolbox/video-watermark-remove) 选择视频并框选区域，当前未执行擦除。' : undefined };
      if (textOutputs && input.tool === 'chat' && !planner) { const sidecar = { id: crypto.randomUUID(), name: '文字步骤附带文件.mp4', mime: 'video/mp4', taskId: task.id }; store.assets.set(sidecar.id, sidecar); task.outputs.push(sidecar); }
      if (['quality', 'erase'].includes(input.tool)) { const asset = { id: crypto.randomUUID(), name: '本地处理结果.mp4', mime: 'video/mp4', processing: { taskId: task.id, tool: input.tool } }; store.assets.set(asset.id, asset); task.outputs.push(asset); }
      store.creativeJobs.set(task.id, task); onCreated(task); calls.push({ input: structuredClone(input), task, planner }); return task; },
    async cancelTask(id) { const task = store.creativeJobs.get(id); task.status = 'cancelled'; task.recovery = { available: true, requiresNewSubmissions: false }; return task; },
    async resumeTask(id) { resumes.push(id); const task = store.creativeJobs.get(id); task.status = 'succeeded'; return task; },
  }); t.after(() => workflow.close());
  const create = body => workflow.create({ prompt: tool === 'quality' ? '增强当前视频的画质' : '擦除这个视频右上角水印', assetIds: [source.id], approvalMode: 'request', approvalScope: 'tools', ...body });
  const pending = id => until(() => { const session = workflow.get(id), run = session.runs.at(-1); if (run.status === 'failed') assert.fail(run.error); return run.status === 'awaiting_tool_approval' && session; });
  const complete = id => until(() => { const session = workflow.get(id), run = session.runs.at(-1); if (run.status === 'failed') assert.fail(run.error); return run.status === 'succeeded' && session; });
  const approve = session => { const run = session.runs.at(-1), item = run.pendingToolApproval; return workflow.approve(session.id, { runId: run.id, stage: 'tool', stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }); };
  return { store, workflow, source, calls, starts, quotes, resumes, create, pending, complete, approve, setPlan: value => { planned = value; } };
}

test('quality逐项批准使用真实本地引擎及零积分报价，允许后一次共享任务输出回到会话', async t => {
  const f = fixture(t), session = await f.create(), waiting = await f.pending(session.id), item = waiting.runs[0].pendingToolApproval;
  assert.equal(f.starts.length, 1); assert.equal(item.tool, 'quality'); assert.equal(item.modelId, 'local-ffmpeg-quality'); assert.equal(item.modelName, 'FFmpeg 标准增强'); assert.equal(item.quote.enabled, false); assert.equal(item.quote.credits, 0); assert.match(item.costNote, /不扣本站积分/); assert.equal(item.settings.processingMethod, 'basic'); assert.equal(item.settings.modelId, undefined);
  const decisions = await Promise.allSettled([f.approve(waiting), f.approve(waiting)]); assert.equal(decisions.filter(item => item.status === 'fulfilled').length, 1);
  const done = await f.complete(session.id); assert.equal(f.starts.filter(input => input.tool === 'quality').length, 1); assert.equal(done.runs[0].steps[0].task.mode, 'local'); assert.equal(done.runs[0].steps[0].task.outputs.length, 1); assert.equal(f.starts.at(-1).settings.modelId, undefined);
});

test('erase没有用户确认区域时只能文字引导；即使规划器编造坐标也不提交本地任务', async t => {
  const f = fixture(t, { tool: 'erase', settings: { regions: [rectangle], processingMethod: 'ai' } }), session = await f.create(); const done = await f.complete(session.id);
  assert(f.starts.every(input => input.tool === 'chat')); assert.equal(f.quotes.length, 0); assert.equal(done.runs[0].steps[0].tool, 'text'); assert.match(f.starts.at(-1).prompt, /尚未执行擦除/); assert.match(f.starts.at(-1).prompt, /video-watermark-remove/);
});

test('erase只执行本轮与源绑定的显式区域，准确进入报价和任务，不能扩大/换源/跨owner', async t => {
  const f = fixture(t, { tool: 'erase' }), selection = { assetId: f.source.id, regions: [rectangle] };
  const session = await f.create({ regionSelection: selection }); selection.regions[0] = { ...rectangle, width: 0.2 };
  const waiting = await f.pending(session.id); assert.equal(waiting.runs[0].pendingToolApproval.modelId, 'local-lama-erase'); assert.deepEqual(f.quotes.at(-1).settings.regions, [rectangle]);
  await f.approve(waiting); await f.complete(session.id); assert.deepEqual(f.starts.at(-1).settings.regions, [rectangle]);
  assert.throws(() => validateAgentRegionSelection({ assetId: crypto.randomUUID(), regions: [rectangle] }, [f.source.id], f.store), /本轮/);
  assert.throws(() => withOwner('other', () => validateAgentRegionSelection({ assetId: f.source.id, regions: [rectangle] }, [f.source.id], f.store)), /不存在/);
  assert.throws(() => validateAgentPlan(plan('erase', [f.source.id], { regions: [{ ...rectangle, width: 0.3 }] }), [f.source.id], [], [], { localTools: localCatalog(), regionSelection: { assetId: f.source.id, regions: [rectangle] } }), { code: 'AGENT_REGION_CHANGED' });
});

test('本地AI处理预检遵守当前toolLimits，超大源/总帧数/输出/未就绪模型零本地提交', async t => {
  const cases = [
    { sourcePatch: { width: 3840, height: 2160 } }, { sourcePatch: { duration: 301 } }, { sourcePatch: { fps: 121 } },
    { settings: { processingMethod: 'ai', version: 'professional', fps: 60 }, sourcePatch: { duration: 300, fps: 120 }, getCatalog: () => localCatalog().map(entry => ({ ...entry, limits: { ...entry.limits, maxFrames: 100 } })) },
    { settings: { processingMethod: 'ai', version: 'professional', resolution: '4K', ratio: '21:9' } },
    { getCatalog: () => localCatalog().map(entry => ({ ...entry, engines: entry.engines.filter(engine => engine.method === 'basic') })) },
  ];
  for (const options of cases) { const f = fixture(t, { ...options, settings: { processingMethod: 'ai', version: 'professional', ...options.settings } }), session = await f.create(); await until(() => f.workflow.get(session.id).runs[0].status === 'failed'); assert(f.starts.every(input => input.tool === 'chat')); }
});

test('本地模型/限额或已确认擦除区域在批准后改变时零任务，不绕过价格/区域快照', async t => {
  let catalog = localCatalog(); const f = fixture(t, { getCatalog: () => catalog }), session = await f.create(), waiting = await f.pending(session.id); catalog = catalog.map(entry => ({ ...entry, limits: { ...entry.limits, maxDuration: 1 } }));
  await assert.rejects(f.approve(waiting), { code: 'AGENT_MODEL_CHANGED' }); assert.equal(f.starts.length, 1);
  const erase = fixture(t, { tool: 'erase' }), another = await erase.create({ regionSelection: { assetId: erase.source.id, regions: [rectangle] } }), pending = await erase.pending(another.id);
  erase.store.records.get(another.id).data.runs[0].regionSelection.regions[0].width = 0.2; await assert.rejects(erase.approve(pending), { code: 'AGENT_REGION_CHANGED' }); assert.equal(erase.starts.length, 1);
});

test('本地任务仍可停止；拒绝不会处理；未知提交不允许resume重投', async t => {
  const hold = fixture(t, { hold: true }), session = await hold.create(), waiting = await hold.pending(session.id); await hold.approve(waiting); await until(() => hold.calls.length === 2); await hold.workflow.cancel(session.id); assert.equal(hold.workflow.get(session.id).runs[0].status, 'cancelled'); assert.equal(hold.calls[1].task.status, 'cancelled');
  const rejected = fixture(t), other = await rejected.create(), pending = await rejected.pending(other.id), run = pending.runs[0], item = run.pendingToolApproval; await rejected.workflow.reject(other.id, { runId: run.id, stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }); assert.equal(rejected.starts.length, 1);
  const unknown = fixture(t, { unknown: true }), fresh = await unknown.create(); await unknown.approve(await unknown.pending(fresh.id)); await until(() => unknown.workflow.get(fresh.id).runs[0].status === 'failed'); const stopped = unknown.workflow.get(fresh.id).runs[0]; assert.equal(stopped.submitting, 'process'); await assert.rejects(unknown.workflow.resume(fresh.id, { runId: stopped.id, allowNewSubmissions: true }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' }); assert.equal(unknown.starts.length, 2);
});

test('本地真实成功输出仍在同会话媒体候选中，不能把任意local/错误processing.taskId当结果', async t => {
  const f = fixture(t), session = await f.create(); await f.approve(await f.pending(session.id)); const done = await f.complete(session.id), output = done.runs[0].steps[0].task.outputs[0];
  f.setPlan({ summary: '分析处理结果', steps: [{ id: 'read', title: '分析', tool: 'text', prompt: '分析用户刚刚处理的视频', assetIds: [output.id], dependsOn: [], settings: {} }] });
  await f.workflow.append(session.id, { prompt: '分析刚刚增强的视频', approvalMode: 'auto' }); await f.complete(session.id); assert.deepEqual(f.starts.at(-1).assetIds, [output.id]);
  f.store.assets.get(output.id).processing.taskId = crypto.randomUUID(); await f.workflow.append(session.id, { prompt: '不允许错误来源', approvalMode: 'auto' }); await until(() => f.workflow.get(session.id).runs.at(-1).status === 'failed'); assert.equal(f.workflow.get(session.id).runs.at(-1).errorCode, 'AGENT_PLAN_INVALID');
});

test('最大12000字原文+30素材+10角色+10区域的planner <=16000，角色权限仍完整保留', async t => {
  const f = fixture(t, { extraConfig: { modelRoutes: Object.fromEntries(['lc-image-2.5-pro','lc-image-2.5-fast','seedance-2.5','seedance-2.0','seedance-2.0-fast','wan-3.0','seedance-2.0-mini'].map(id=>[id,{protocol:id.startsWith('lc-')?'openai-images':'openai-videos',model:id,apiKey:'controlled-route',baseUrl:'https://gateway.invalid/v1'}])) }, getCatalog: () => localCatalog().map(entry => ({ ...entry, interpolation: { configured: true, limits: { maxDuration: 30, maxSourceFrames: 300, maxPixels: 1280 * 720, maxTempBytes: 8000000000 } } })) }), assets = Array.from({ length: 29 }, (_, index) => ({ id: crypto.randomUUID(), name: '参考素材', mime: index < 10 ? 'audio/wav' : 'image/png' })); assets.forEach(asset => f.store.assets.set(asset.id, asset)); const ids = [f.source.id, ...assets.map(asset => asset.id)];
  const roles = Array.from({ length: 10 }, (_, index) => ({ id: crypto.randomUUID(), type: 'role', title: '角色标题'.repeat(50), data: { authorized: true, imageIds: assets.slice(-6).map(asset => asset.id), audioId: assets[index].id } })); roles.forEach(role => f.store.records.set(role.id, role));
  f.setPlan({ summary: '只做本轮文字', steps: [{ id: 'answer', title: '回复', tool: 'text', prompt: '按用户原文回复', assetIds: [], dependsOn: [], settings: {} }] });
  const prompt = '原文'.repeat(6000), session = await f.create({ prompt, assetIds: ids, roleIds: roles.map(role => role.id), approvalMode: 'auto', regionSelection: { assetId: f.source.id, regions: Array.from({ length: 10 }, (_, index) => ({ unit: 'normalized', x: index * 0.05, y: 0.05, width: 0.03, height: 0.03 })) } }); await f.complete(session.id);
  const input = f.starts[0]; assert(input.prompt.length <= 16000, '实际长度 ' + input.prompt.length); assert(input.prompt.endsWith(prompt)); roles.forEach(role => assert(input.prompt.includes(role.id))); ids.forEach(id => assert(input.prompt.includes(id))); assert.deepEqual(input.roleIds, roles.map(role => role.id));
  const saved = f.store.records.get(session.id).data.runs[0]; assert.equal(saved.prompt, prompt); assert.equal(saved.roleReferences.length, 10); assert(saved.roleReferences.every(role => role.assetIds.length === 6)); assert.equal(saved.regionSelection.regions.length, 10);
});

test('HTTP实际FFmpeg：Agent批准后通过共享队列处理源视频，生成可解码480p文件并回传会话', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-agent-local-http-')), ffmpeg = await findFfmpeg(), run = promisify(execFile), path = join(dataDir, 'source.mp4');
  await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:size=64x64:rate=2', '-t', '1', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', path], { timeout: 20000 }); const bytes = await readFile(path); let sourceId, modelRequests = 0;
  const app = await createApp({ dataDir: join(dataDir, 'workspace'), providerMode: 'live', providerConfig: { textKey: 'controlled-local-http-text', textBaseUrl: 'https://api.deepseek.com', textModel: 'deepseek-flash', ffmpegPath: ffmpeg, commerce: { billing: { enabled: false, prices: [] } } },
    fetchImpl: async (address, options) => { assert.equal(new URL(address).hostname, 'api.deepseek.com'); modelRequests++; assert.equal(modelRequests, 1, '只规划，不提交任何视频生成API'); const body = JSON.parse(options.body), content = body.messages.at(-1).content, prompt = typeof content === 'string' ? content : content.filter(item => item.type === 'text').map(item => item.text).join('\n'); assert.match(prompt, /本地工具目录/); return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan('quality', [sourceId], { resolution: '480p', fps: 'original', ratio: 'original', processingMethod: 'basic', version: 'standard', interpolation: false })) } }] }), { headers: { 'Content-Type': 'application/json' } }); },
  }); const base = 'http://127.0.0.1:' + (await app.listen(0)).port; t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, body, status = 200) => { const response = await fetch(base + path, { method: body ? 'POST' : 'GET', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }); const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value; };
  const form = new FormData(); form.append('file', new Blob([bytes], { type: 'video/mp4' }), 'source.mp4'); form.append('kind', 'reference'); form.append('metadata', JSON.stringify({ width: 64, height: 64, duration: 1 })); const uploaded = await fetch(base + '/api/assets', { method: 'POST', body: form }); assert.equal(uploaded.status, 201); const source = await uploaded.json(); sourceId = source.id;
  const session = await call('/api/agent/sessions', { prompt: '把这个现有视频用标准版增强到480p，保持原帧率', assetIds: [sourceId], approvalMode: 'request', approvalScope: 'tools' }, 201);
  const wait = async status => { for (let index = 0; index < 600; index++) { const value = await call('/api/agent/sessions/' + session.id), current = value.runs[0]; if (current.status === 'failed') assert.fail(current.error); if (current.status === status) return value; await delay(10); } assert.fail('HTTP本地处理等待超时'); };
  const pending = await wait('awaiting_tool_approval'), current = pending.runs[0], item = current.pendingToolApproval; assert.equal(item.modelId, 'local-ffmpeg-quality'); assert.equal(item.quote.enabled, false); assert.equal((await call('/api/creative/jobs')).filter(task => task.tool === 'quality').length, 0);
  await call('/api/agent/sessions/' + session.id + '/approve', { runId: current.id, stage: 'tool', stepId: item.stepId, quoteFingerprint: item.quoteFingerprint }, 202); const done = await wait('succeeded'), task = done.runs[0].steps[0].task, output = task.outputs[0];
  assert.equal(task.mode, 'local'); assert.equal(output.processing.method, 'ffmpeg-local'); assert.equal(output.width, 480); assert.equal(output.height, 480); assert.equal(output.processing.taskId, task.id); assert.equal(output.duration, 1);
  const response = await fetch(base + output.url); assert.equal(response.status, 200); const generated = Buffer.from(await response.arrayBuffer()); assert.equal(generated.toString('ascii', 4, 8), 'ftyp'); assert(generated.length > 100); assert.equal(modelRequests, 1);
  assert.deepEqual(await readFile(join(dataDir, 'workspace', 'assets', sourceId)), bytes); const jobs = await call('/api/creative/jobs'); assert.equal(jobs.filter(task => task.tool === 'quality').length, 1);
});

test('DeepSeek实际计划形状text说明→quality依赖可执行，文字附带outputs不能变更显式源视频', async t => {
  const f = fixture(t, { textOutputs: true });
  f.setPlan({ summary: '先说明处理步骤再增强现有视频', steps: [
    { id: 'step1', title: '说明审批与处理', tool: 'text', prompt: '说明即将增强现有视频，框架会弹出审批', assetIds: [f.source.id], dependsOn: [], settings: {} },
    { id: 'step2', title: '增强现有视频', tool: 'quality', prompt: '执行标准增强', assetIds: [f.source.id], dependsOn: ['step1'], settings: { resolution: '720p', ratio: 'original', fps: 'original', version: 'standard', processingMethod: 'basic' } },
  ] });
  const session = await f.create(), waiting = await f.pending(session.id); assert.equal(f.starts.length, 2); assert.equal(f.calls.filter(call => call.planner).length, 1); assert.equal(f.calls.find(call => !call.planner).task.outputs.length, 1); assert.deepEqual(f.quotes.at(-1).assetIds, [f.source.id]);
  await f.approve(waiting); await f.complete(session.id); assert.deepEqual(f.starts.at(-1).assetIds, [f.source.id]); assert.equal(f.starts.filter(input => input.tool === 'quality').length, 1);
});

test('本地处理允许纯text传递依赖链，但拒绝直接或经文字中转的媒体生成/替换依赖', () => {
  const id = crypto.randomUUID(), text = (id, dependsOn = []) => ({ id, title: id, tool: 'text', prompt: '分析', assetIds: [], dependsOn, settings: {} }), local = { ...plan('quality', [id]).steps[0], dependsOn: ['second'] };
  const valid = { summary: '纯文字依赖', steps: [text('first'), text('second', ['first']), local] }; assert.equal(validateAgentPlan(valid, [id], [], [], { localTools: localCatalog() }).steps.length, 3);
  for (const tool of ['image', 'video', 'director', 'quality']) {
    const original = tool === 'quality' ? { ...plan('quality', [id]).steps[0], id: 'first' } : { id: 'first', title: '媒体步骤', tool, prompt: '现有任务', assetIds: [id], dependsOn: [], settings: tool === 'director' ? { duration: 6 } : {} };
    for (const viaText of [false, true]) { const steps = [original, ...(viaText ? [text('second', ['first'])] : []), { ...local, dependsOn: [viaText ? 'second' : 'first'] }]; assert.throws(() => validateAgentPlan({ summary: '不允许隐式替换源', steps }, [id], [], [], { localTools: localCatalog() }), { code: 'AGENT_PLAN_INVALID' }); }
  }
});

test('已成功planner因旧本地依赖规则失败可resume重解析，首次执行需明确确认且规划绝不重发', async t => {
  let available = false; const f = fixture(t, { getCatalog: () => available ? localCatalog() : [] });
  f.setPlan({ summary: '已有DeepSeek规划结果', steps: [
    { id: 'step1', title: '说明审批', tool: 'text', prompt: '说明处理内容，等待框架批准', assetIds: [f.source.id], dependsOn: [], settings: {} },
    { id: 'step2', title: '画质增强', tool: 'quality', prompt: '处理用户的同一源视频', assetIds: [f.source.id], dependsOn: ['step1'], settings: { resolution: '720p', fps: 'original', ratio: 'original', processingMethod: 'basic', version: 'standard', category: 'AIGC' } },
  ] });
  const session = await f.create(); await until(() => f.workflow.get(session.id).runs[0].status === 'failed'); const before = f.workflow.get(session.id).runs[0]; assert.equal(before.planner.status, 'succeeded'); assert.equal(before.plan, undefined); assert.deepEqual(before.steps, []); const plannerId = before.planner.id;
  available = true; await assert.rejects(f.workflow.resume(session.id, { runId: before.id }), { code: 'NEW_SUBMISSIONS_REQUIRED' }); assert.equal(f.starts.length, 1);
  await f.workflow.resume(session.id, { runId: before.id, allowNewSubmissions: true }); const waiting = await f.pending(session.id); assert.equal(waiting.runs[0].planner.id, plannerId); assert.equal(f.calls.filter(call => call.planner).length, 1); assert.equal(f.starts.length, 2); assert.deepEqual(f.quotes.at(-1).assetIds, [f.source.id]);
  await f.approve(waiting); const done = await f.complete(session.id); assert.equal(done.runs[0].planner.id, plannerId); assert.equal(f.calls.filter(call => call.planner).length, 1); assert.equal(f.starts.filter(input => input.tool === 'quality').length, 1); assert.deepEqual(f.starts.at(-1).assetIds, [f.source.id]);
});
