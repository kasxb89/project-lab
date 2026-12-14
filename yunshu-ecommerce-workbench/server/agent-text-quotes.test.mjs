import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { OwnedMap } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = (id = 'reply', dependsOn = []) => ({ id, title: '文字回复', tool: 'text', prompt: '给出实际文字答复', assetIds: [], dependsOn, settings: {} });
const director = () => ({ id: 'director', title: '策划分镜', tool: 'director', prompt: '根据商品要求策划分镜', assetIds: [], dependsOn: [], settings: { duration: 4 } });
async function until(check) {
  for (let index = 0; index < 300; index++) { const result = check(); if (result) { await delay(0); return result; } await delay(2); }
  assert.fail('controlled Agent did not reach the expected state');
}

// No app/store fixture, files, SQL driver, provider fetch or production service.
function fixture(t, { steps = [text()], quoteUnavailable = false } = {}) {
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map() };
  const store = { maps: raw, records: new OwnedMap(raw.records), assets: new OwnedMap(raw.assets), creativeJobs: new OwnedMap(raw.creativeJobs), persist: async () => {} };
  const config = { textKey: 'synthetic-agent-text-key', textModel: 'synthetic-text', textBaseUrl: 'https://text.invalid/v1', ycapi: { retailOnly: true } };
  const state = { price: .01, balance: 100, quoteHook: null, startHook: null, holdReply: false, failQuote: null, failStart: null };
  const quotes = [], starts = [], accepted = [], resumes = [], workflows = [];
  const request = input => ({ tool: input.tool, prompt: input.prompt.trim(), assetIds: [...input.assetIds], settings: { ...input.settings, textModelId: 'synthetic-text', textParams: { max_tokens: 128 } }, ...(input.roleIds ? { roleIds: [...input.roleIds] } : {}), ...(input.assetRoles ? { assetRoles: structuredClone(input.assetRoles) } : {}) });
  const fingerprint = input => hash({ input: request(input), price: state.price });
  const getTask = id => { const task = store.creativeJobs.get(id); assert(task, 'known task must exist'); return task; };
  const make = () => {
    const workflow = createAgentWorkflow({ store, provider: { info: () => ({ mode: 'live' }) }, config, pollMs: 1, getTask,
      ...(quoteUnavailable ? {} : { quoteTask: async (input, options = {}) => {
        const call = { input: structuredClone(input), options }; quotes.push(call);
        if (state.failQuote) throw state.failQuote;
        const result = { input: request(input), quote: { fingerprint: fingerprint(input), tool: input.tool, modelId: 'synthetic-text', enabled: true, chargeable: true, credits: state.price * 1000, availableCredits: state.balance, sufficientBalance: state.balance >= state.price * 1000, components: [], requiresConfirmation: true, pricing: { kind: 'text', currency: 'CNY', totalRmb: state.price, reservedRmb: state.price, estimated: true } } };
        await state.quoteHook?.(call, result);
        return result;
      } }),
      startTask: async (input, onCreated) => {
        starts.push(structuredClone(input)); await state.startHook?.(input);
        if (state.failStart) throw state.failStart;
        if (!/^[a-f0-9]{64}$/.test(input.quoteFingerprint || '')) throw new HttpError(409, '请先获取并确认当前模型与参数的人民币报价', 'CREDIT_QUOTE_REQUIRED');
        if (input.quoteFingerprint !== fingerprint(input)) throw new HttpError(409, '报价已改变', 'CREDIT_QUOTE_CHANGED');
        const planner = input.prompt.startsWith('你是创作工作流规划器。');
        const task = { ...request(input), id: crypto.randomUUID(), mode: 'live', status: state.holdReply && !planner ? 'running' : 'succeeded', outputs: [], text: planner ? JSON.stringify({ summary: '受控计划', steps }) : '真实受控文字结果' };
        store.creativeJobs.set(task.id, task); onCreated(task); accepted.push(task); return task;
      },
      cancelTask: async id => { const task = getTask(id); task.status = 'cancelled'; task.recovery = { available: true, requiresNewSubmissions: false }; return task; },
      resumeTask: async (id, allow, quoteFingerprint) => {
        const task = getTask(id); resumes.push({ id, allow, quoteFingerprint });
        if (task.recovery.requiresNewSubmissions) assert.equal(quoteFingerprint, fingerprint(task), 'new provider submissions need the refreshed real quote');
        task.status = 'succeeded'; return task;
      },
    });
    workflows.push(workflow); return workflow;
  };
  const workflow = make(); t.after(async () => { for (const value of workflows) await value.close(); });
  const create = () => workflow.create({ prompt: '你好', approvalMode: 'request', approvalScope: 'tools' });
  const settled = async (id, api = workflow) => until(() => { const session = api.get(id); return ['succeeded', 'failed'].includes(session.runs[0].status) && session; });
  return { store, config, state, quotes, starts, accepted, resumes, workflow, make, create, settled, getTask };
}

test('retail-only Agent quotes planner, chat and director with normalized inputs and real RMB fingerprints', async t => {
  const f = fixture(t, { steps: [text(), director()] }), created = await f.create(), done = await f.settled(created.id);
  assert.equal(done.runs[0].status, 'succeeded', done.runs[0].error);
  assert.deepEqual(f.starts.map(item => item.tool), ['chat', 'chat', 'director']);
  assert.equal(f.quotes.length, 3); assert.equal(f.accepted.length, 3);
  for (const call of f.starts) { assert.equal(call.settings.textModelId, 'synthetic-text'); assert.match(call.quoteFingerprint, /^[a-f0-9]{64}$/); }
  assert.equal(done.runs[0].pendingToolApproval, undefined, 'text does not turn into media approval');
});

test('missing text quote service, missing tariff and insufficient balance fail before any task or submitting marker', async t => {
  for (const kind of ['service', 'price', 'balance']) {
    const f = fixture(t, { quoteUnavailable: kind === 'service' });
    if (kind === 'price') f.state.failQuote = new HttpError(503, '当前文字模型未配置价格', 'CREDIT_PRICE_NOT_CONFIGURED');
    if (kind === 'balance') f.state.balance = 0;
    const created = await f.create(), done = await f.settled(created.id), run = done.runs[0];
    assert.equal(run.status, 'failed'); assert.equal(f.starts.length, 0); assert.equal(run.submitting, undefined);
    assert.deepEqual(run.recovery, { available: true, requiresNewSubmissions: true, reason: '原请求在核价前被拒绝，可重新核价后继续' });
    assert.equal(Object.hasOwn(run, 'textQuoteRejection'), false, 'private proof stays private');
  }
});

test('malformed or non-RMB quote cannot bypass the shared task admission guard', async t => {
  for (const change of [value => value.quote.fingerprint = 'fake', value => value.quote.pricing.currency = 'USD', value => value.quote.pricing.reservedRmb = NaN, value => value.input.prompt = 'different prompt', value => value.input.assetIds = [crypto.randomUUID()]]) {
    const f = fixture(t); f.state.quoteHook = (_, value) => change(value);
    const created = await f.create(), done = await f.settled(created.id);
    assert.equal(done.runs[0].errorCode, 'AGENT_TEXT_QUOTE_UNAVAILABLE'); assert.equal(f.starts.length, 0); assert.equal(done.runs[0].submitting, undefined);
  }
});

test('text model drift or a changed upstream reply during quotation creates no new task', async t => {
  const model = fixture(t); model.state.quoteHook = () => { model.config.textKey = 'changed-synthetic-key'; };
  const created = await model.create(), failed = await model.settled(created.id);
  assert.equal(failed.runs[0].errorCode, 'AGENT_MODEL_CHANGED'); assert.equal(model.starts.length, 0); assert.equal(failed.runs[0].recovery, undefined);
  const dependency = fixture(t, { steps: [text('first'), text('second', ['first'])] });
  dependency.state.quoteHook = () => { if (dependency.quotes.length === 3) dependency.accepted[1].text = 'changed upstream result'; };
  const other = await dependency.create(), stopped = await dependency.settled(other.id);
  assert.equal(stopped.runs[0].errorCode, 'AGENT_TEXT_INPUT_CHANGED'); assert.equal(dependency.starts.length, 2); assert.equal(stopped.runs[0].submitting, undefined);
});

test('reserve-time price drift is a known pre-admission failure and explicit retry re-quotes once', async t => {
  const f = fixture(t); f.state.startHook = () => { f.state.price = .02; f.state.startHook = null; };
  const created = await f.create(), failed = await f.settled(created.id), run = failed.runs[0];
  assert.equal(run.errorCode, 'CREDIT_QUOTE_CHANGED'); assert.equal(run.submitting, undefined); assert.equal(f.accepted.length, 0); assert.equal(run.recovery.available, true);
  await assert.rejects(f.workflow.resume(created.id, { runId: run.id }), { code: 'NEW_SUBMISSIONS_REQUIRED' });
  await f.workflow.resume(created.id, { runId: run.id, allowNewSubmissions: true });
  const done = await f.settled(created.id); assert.equal(done.runs[0].status, 'succeeded'); assert.equal(f.accepted.length, 2);
  await assert.rejects(f.workflow.resume(created.id, { runId: run.id, allowNewSubmissions: true }), { code: 'AGENT_BUSY' });
  assert.equal(f.accepted.length, 2);
});

test('unknown start failures keep their marker and can never be changed into safe resubmissions', async t => {
  const f = fixture(t); f.state.failStart = Object.assign(new Error('unknown provider transport'), { code: 'NETWORK_ERROR' });
  const created = await f.create(), failed = await f.settled(created.id), run = failed.runs[0];
  assert.equal(run.submitting, 'planner'); assert.equal(run.recovery, undefined);
  await assert.rejects(f.workflow.resume(created.id, { runId: run.id, allowNewSubmissions: true }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' });
  assert.equal(f.starts.length, 1); assert.equal(f.quotes.length, 1);
});

test('query-only recovery uses the original accepted task without a quote or another model submission', async t => {
  const f = fixture(t); f.state.holdReply = true;
  const created = await f.create(); await until(() => f.accepted.length === 2); await f.workflow.close();
  const original = f.accepted[1]; original.status = 'failed'; original.recovery = { available: true, requiresNewSubmissions: false };
  const before = f.quotes.length, replacement = f.make(); replacement.recover();
  await replacement.resume(created.id, { runId: created.runs[0].id });
  const done = await f.settled(created.id, replacement);
  assert.equal(done.runs[0].status, 'succeeded'); assert.equal(f.quotes.length, before); assert.equal(f.starts.length, 2);
  assert.deepEqual(f.resumes, [{ id: original.id, allow: false, quoteFingerprint: undefined }]);
});

test('accepted text recovery needing a new provider request refreshes the quote but keeps its task ID', async t => {
  const f = fixture(t); f.state.holdReply = true;
  const created = await f.create(); await until(() => f.accepted.length === 2); await f.workflow.close();
  const original = f.accepted[1]; original.status = 'failed'; original.recovery = { available: true, requiresNewSubmissions: true }; f.state.price = .02;
  const replacement = f.make(); replacement.recover();
  await replacement.resume(created.id, { runId: created.runs[0].id, allowNewSubmissions: true });
  const done = await f.settled(created.id, replacement);
  assert.equal(done.runs[0].status, 'succeeded'); assert.equal(f.quotes.length, 3); assert.equal(f.starts.length, 2);
  assert.equal(f.resumes.length, 1); assert.equal(f.resumes[0].id, original.id); assert.match(f.resumes[0].quoteFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(f.quotes[2].options.taskId, original.id);
});

test('legacy CREDIT_QUOTE_REQUIRED without a task receipt only resumes after explicit permission', async t => {
  const f = fixture(t); f.state.failStart = Object.assign(new Error('legacy guard rejected'), { code: 'NETWORK_ERROR' });
  const created = await f.create(); await f.settled(created.id);
  const stored = f.store.records.get(created.id).data.runs[0]; stored.errorCode = 'CREDIT_QUOTE_REQUIRED';
  assert.equal(stored.submitting, 'planner'); assert.equal(f.workflow.get(created.id).runs[0].recovery.available, true);
  await assert.rejects(f.workflow.resume(created.id, { runId: stored.id }), { code: 'NEW_SUBMISSIONS_REQUIRED' });
  f.state.failStart = null;
  await f.workflow.resume(created.id, { runId: stored.id, allowNewSubmissions: true });
  const done = await f.settled(created.id); assert.equal(done.runs[0].status, 'succeeded'); assert.equal(f.accepted.length, 2);
});

test('legacy unsubmitted text step resumes without replaying its accepted planner', async t => {
  const f = fixture(t);
  f.state.startHook = () => { if (f.starts.length === 2) f.state.failStart = Object.assign(new Error('legacy text guard rejected'), { code: 'NETWORK_ERROR' }); };
  const created = await f.create(); await f.settled(created.id);
  const stored = f.store.records.get(created.id).data.runs[0]; stored.errorCode = 'CREDIT_QUOTE_REQUIRED';
  assert.equal(stored.submitting, 'reply'); assert.equal(f.accepted.length, 1);
  const planner = stored.plannerTaskId; assert.equal(f.workflow.get(created.id).runs[0].recovery.available, true);
  f.state.startHook = null; f.state.failStart = null;
  await f.workflow.resume(created.id, { runId: stored.id, allowNewSubmissions: true });
  const done = await f.settled(created.id);
  assert.equal(done.runs[0].status, 'succeeded'); assert.equal(done.runs[0].plannerTaskId, planner);
  assert.equal(f.accepted.length, 2); assert.equal(f.accepted.filter(task => task.prompt.startsWith('你是创作工作流规划器。')).length, 1);
});

test('a quote-stage rejection can resume after recharge without replacing the accepted run', async t => {
  const f = fixture(t); f.state.balance = 0;
  const created = await f.create(), failed = await f.settled(created.id), original = failed.runs[0].id;
  f.state.balance = 100;
  await f.workflow.resume(created.id, { runId: original, allowNewSubmissions: true });
  const done = await f.settled(created.id);
  assert.equal(done.runs.length, 1); assert.equal(done.runs[0].id, original); assert.equal(done.runs[0].status, 'succeeded'); assert.equal(f.accepted.length, 2);
});

test('an unlinked accepted receipt blocks even a legacy missing-quote recovery marker', async t => {
  const f = fixture(t); f.state.failStart = Object.assign(new Error('unknown'), { code: 'NETWORK_ERROR' });
  const created = await f.create(); await f.settled(created.id);
  const stored = f.store.records.get(created.id).data.runs[0]; stored.errorCode = 'CREDIT_QUOTE_REQUIRED';
  const task = { id: crypto.randomUUID(), agentSessionId: created.id, agentRunId: stored.id, mode: 'live', tool: 'chat', status: 'running' };
  f.store.creativeJobs.set(task.id, task);
  assert.equal(f.workflow.get(created.id).runs[0].recovery, undefined);
  await assert.rejects(f.workflow.resume(created.id, { runId: stored.id, allowNewSubmissions: true }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' });
  assert.equal(f.starts.length, 1);
});
