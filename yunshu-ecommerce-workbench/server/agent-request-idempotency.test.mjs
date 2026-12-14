import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { createApp } from './app.mjs';
import { OwnedMap, withContext, captureContext } from './tenant-context.mjs';

const plan = { summary: '受控文字计划', steps: [{ id: 'write', title: '文字回复', tool: 'text', prompt: '受控文字回复', assetIds: [], dependsOn: [], settings: {} }] };
const who = (work, { ownerId = 'alice', clientSource = 'web' } = {}) => withContext({ ownerId, clientSource }, work);
const request = (extra = {}) => ({ clientRequestId: crypto.randomUUID(), prompt: '受控用户目标', approvalMode: 'request', ...extra });
async function until(read) {
  for (let attempt = 0; attempt < 250; attempt++) { const value = await read(); if (value) return value; await delay(5); }
  assert.fail('受控 Agent 未达到预期状态');
}
function noPrivateReceipt(value) {
  if (Array.isArray(value)) { value.forEach(noPrivateReceipt); return; }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    assert.doesNotMatch(key, /fingerprint|(?:request|body|canonical|payload)hash|plannerBinding|modelBindings|requestBinding|clientRequestApprovalMode|clientRequestApprovalScope/i, '公开视图不能泄漏私有请求绑定');
    noPrivateReceipt(item);
  }
}
function receipt(session, body, operation = 'create') {
  assert.equal(session.request.clientRequestId, body.clientRequestId);
  assert.equal(session.request.operation, operation);
  const run = session.runs.find(item => item.id === session.request.runId);
  assert(run, '回执必须指向原受理轮次');
  assert.equal(run.clientRequestId, body.clientRequestId);
  noPrivateReceipt(session);
  return run;
}
function lookupReceipt(found, body, operation = 'create') {
  assert.equal(found.clientRequestId, body.clientRequestId); assert.equal(found.operation, operation);
  assert.equal(found.session.id, found.sessionId);
  const run = found.session.runs.find(item => item.id === found.runId); assert(run);
  assert.equal(run.clientRequestId, body.clientRequestId); noPrivateReceipt(found); return run;
}
function fixture(t, { seed, holdPlanner = false, noKey = false } = {}) {
  const maps = Object.fromEntries(['records', 'assets', 'creativeJobs'].map(kind => [kind, new Map((seed?.[kind] || []).map(item => [item.id, structuredClone(item)]))]));
  const state = { starts: [], snapshots: [], durable: seed, failNext: false, onPersist: undefined };
  const snapshot = () => structuredClone(Object.fromEntries(Object.entries(maps).map(([kind, map]) => [kind, [...map.values()]])));
  const store = { maps, ...Object.fromEntries(Object.entries(maps).map(([kind, map]) => [kind, new OwnedMap(map)])), async persist() {
    const saved = snapshot(); state.snapshots.push(saved);
    await state.onPersist?.(saved);
    // Model a write that can become durable before reporting an I/O failure.
    // The acceptance rollback must persist a compensating snapshot too.
    state.durable = saved;
    if (state.failNext) { state.failNext = false; throw new Error('controlled persistence rejection'); }
  } };
  const config = noKey ? {} : { textKey: 'fixture-only-never-network' };
  const workflow = createAgentWorkflow({ store, config, provider: { info: () => ({ mode: 'live' }), image: {}, video: {} }, pollMs: 1,
    getTask(id) { const task = store.creativeJobs.get(id); assert(task, '任务必须属于当前 owner'); return task; },
    async startTask(input, onCreated) {
      const planner = input.prompt.includes('你是创作工作流规划器');
      const task = { id: crypto.randomUUID(), tool: input.tool, prompt: input.prompt, assetIds: input.assetIds, status: holdPlanner && planner ? 'running' : 'succeeded', progress: 100, outputs: [], mode: 'live', text: planner ? JSON.stringify(plan) : '受控文字结果' };
      state.starts.push({ input, task, planner, context: captureContext() });
      store.creativeJobs.set(task.id, task); onCreated(task); await store.persist(); return task;
    },
    async cancelTask(id) { const task = store.creativeJobs.get(id); task.status = 'cancelled'; return task; },
    async resumeTask() { assert.fail('幂等请求不得恢复或重发旧模型任务'); },
  });
  t.after(() => workflow.close());
  return { workflow, store, maps, state, config,
    create: (body, context) => who(() => workflow.create(body), context),
    append: (id, body, context) => who(() => workflow.append(id, body), context),
    get: (id, context) => who(() => workflow.get(id), context),
    lookup: (id, context) => Promise.resolve().then(() => who(() => workflow.lookupRequest(id), context)),
    cancel: (id, context) => who(() => workflow.cancel(id), context),
    archive: (id, context) => who(() => workflow.archive(id), context),
  };
}

test('concurrent identical create requests accept one session/run and launch one planner', async t => {
  const f = fixture(t, { holdPlanner: true }), body = request({ approvalMode: 'auto' });
  const sessions = await Promise.all(Array.from({ length: 8 }, () => f.create(structuredClone(body))));
  assert.equal(new Set(sessions.map(item => item.id)).size, 1);
  const runIds = sessions.map(item => receipt(item, body).id); assert.equal(new Set(runIds).size, 1);
  await until(() => f.state.starts.length === 1);
  assert.equal(f.state.starts[0].planner, true); assert.deepEqual(f.state.starts[0].context, { ownerId: 'alice', clientSource: 'web' });
  const lookup = await f.lookup(body.clientRequestId);
  assert.equal(lookup.runId, runIds[0]); assert.equal(lookup.sessionId, sessions[0].id); assert.equal(lookup.clientSource, 'web');
  assert.equal(lookup.operation, 'create'); assert.equal(lookup.archived, false); lookupReceipt(lookup, body);
  await delay(15); assert.equal(f.state.starts.length, 1);
});

test('canonical object ordering replays before changed asset/config validation', async t => {
  const f = fixture(t), asset = { id: crypto.randomUUID(), kind: 'product', mime: 'image/png', name: 'controlled.png' };
  who(() => f.store.assets.set(asset.id, asset));
  const body = request({ assetIds: [asset.id], preferences: { image: { ratio: '1:1', quality: 'standard' } } });
  const created = await f.create(body); const original = receipt(created, body);
  f.maps.assets.get(asset.id).archived = true; delete f.config.textKey;
  const reordered = { preferences: { image: { quality: 'standard', ratio: '1:1' } }, approvalMode: body.approvalMode, assetIds: body.assetIds, prompt: body.prompt, clientRequestId: body.clientRequestId };
  const replay = await f.create(reordered);
  assert.equal(replay.id, created.id); assert.equal(receipt(replay, body).id, original.id); assert.equal(f.state.starts.length, 0);
  assert.equal((await f.lookup(body.clientRequestId)).runId, original.id);
});

test('request IDs bind payload, target session, operation and trusted source; other owners are independent', async t => {
  const f = fixture(t), body = request(), created = await f.create(body);
  for (const changed of [{ ...body, prompt: '不同目标' }, { ...body, approvalMode: 'auto' }, { ...body, assetIds: [crypto.randomUUID()] }]) {
    await assert.rejects(f.create(changed), { code: 'AGENT_REQUEST_CONFLICT', status: 409 });
  }
  await assert.rejects(f.create(body, { clientSource: 'miniapp' }), { code: 'AGENT_REQUEST_CONFLICT', status: 409 });
  await assert.rejects(f.lookup(body.clientRequestId, { clientSource: 'miniapp' }), { status: 404 });
  await assert.rejects(f.lookup(body.clientRequestId, { ownerId: 'bob' }), { status: 404 });
  const bob = await f.create(body, { ownerId: 'bob' }); assert.notEqual(bob.id, created.id);
  assert.equal((await f.lookup(body.clientRequestId, { ownerId: 'bob' })).sessionId, bob.id);
  await f.cancel(created.id);
  const other = await f.create({ prompt: '另一个目标会话', approvalMode: 'request' }); await f.cancel(other.id);
  await assert.rejects(f.append(created.id, body), { code: 'AGENT_REQUEST_CONFLICT', status: 409 });
  const message = request({ prompt: '追加目标' }); await f.append(created.id, message);
  await assert.rejects(f.append(other.id, message), { code: 'AGENT_REQUEST_CONFLICT', status: 409 });
  await assert.rejects(f.create(message), { code: 'AGENT_REQUEST_CONFLICT', status: 409 });
  assert.equal(f.state.starts.length, 0);
});

test('append replay points at its exact run even after twenty rounds and a newer busy run', async t => {
  const f = fixture(t), created = await f.create({ prompt: '旧接口创建', approvalMode: 'request' }); await f.cancel(created.id);
  const body = request({ prompt: '应当只受理一次的追加' });
  const appended = await f.append(created.id, body), acceptedRun = receipt(appended, body, 'message'); await f.cancel(created.id);
  for (let index = 0; index < 18; index++) {
    await f.append(created.id, { prompt: '后续轮次 ' + index, approvalMode: 'request' });
    if (index < 17) await f.cancel(created.id);
  }
  assert.equal(f.get(created.id).runs.length, 20);
  assert.equal(f.get(created.id).runs.at(-1).status, 'awaiting_plan_approval');
  const replay = await f.append(created.id, body);
  assert.equal(replay.runs.length, 20); assert.equal(receipt(replay, body, 'message').id, acceptedRun.id);
  assert.notEqual(replay.request.runId, replay.runs.at(-1).id);
  const found = await f.lookup(body.clientRequestId); assert.equal(found.operation, 'message'); assert.equal(found.runId, acceptedRun.id);
  assert.equal(f.state.starts.length, 0);
});

test('archived receipts remain lookup/replay tombstones and never launch a new run', async t => {
  const f = fixture(t), body = request(), created = await f.create(body), original = receipt(created, body);
  await f.cancel(created.id);
  const message = request({ prompt: '稍后归档的追加' }), appended = await f.append(created.id, message), messageRun = receipt(appended, message, 'message');
  await f.cancel(created.id); await f.archive(created.id); delete f.config.textKey;
  assert.throws(() => f.get(created.id), { status: 404 });
  const replay = await f.create(body); assert.equal(replay.id, created.id); assert.equal(receipt(replay, body).id, original.id); assert.equal(replay.request.archived, true);
  const found = await f.lookup(body.clientRequestId); assert.equal(found.archived, true); assert.equal(found.runId, original.id); noPrivateReceipt(found);
  const messageReplay = await f.append(created.id, message); assert.equal(receipt(messageReplay, message, 'message').id, messageRun.id); assert.equal(messageReplay.request.archived, true);
  const messageFound = await f.lookup(message.clientRequestId); assert.equal(messageFound.archived, true); assert.equal(lookupReceipt(messageFound, message, 'message').id, messageRun.id);
  await assert.rejects(f.create({ ...body, prompt: '归档后改变请求' }), { code: 'AGENT_REQUEST_CONFLICT', status: 409 });
  assert.equal(f.state.starts.length, 0);
});

test('new receipts freeze accepted approval defaults independently of stricter effective permissions and archived replay', async t => {
  const f = fixture(t, { holdPlanner: true }), defaultBody = request(); delete defaultBody.approvalMode;
  const defaulted = await f.create(defaultBody);
  assert.equal(defaulted.request.acceptedApprovalMode, 'request'); assert.equal(defaulted.request.acceptedApprovalScope, 'all');
  const defaultLookup = await f.lookup(defaultBody.clientRequestId);
  assert.equal(defaultLookup.acceptedApprovalMode, 'request'); assert.equal(defaultLookup.acceptedApprovalScope, 'all'); noPrivateReceipt(defaultLookup);

  const body = request({ approvalMode: 'auto' }), created = await f.create(body), originalRun = receipt(created, body);
  await until(() => f.state.starts.length === 1);
  const stored = f.maps.records.get(created.id).data.runs[0];
  assert.equal(stored.clientRequestApprovalMode, 'auto'); assert.equal(stored.clientRequestApprovalScope, 'all');
  // Simulate the legitimate YCAPI safety tightening after accepting the request.
  stored.approvalMode = 'request'; stored.approvalScope = 'tools'; stored.executionApproved = true;
  await who(() => f.store.persist());
  const replay = await f.create(body), replayRun = receipt(replay, body);
  assert.equal(replayRun.id, originalRun.id); assert.equal(replayRun.approvalMode, 'request'); assert.equal(replayRun.approvalScope, 'tools');
  assert.equal(replay.request.acceptedApprovalMode, 'auto'); assert.equal(replay.request.acceptedApprovalScope, 'all');
  const lookup = await f.lookup(body.clientRequestId);
  assert.equal(lookup.acceptedApprovalMode, 'auto'); assert.equal(lookup.acceptedApprovalScope, 'all'); noPrivateReceipt(lookup);
  assert.equal(stored.clientRequestApprovalMode, 'auto'); assert.equal(stored.clientRequestApprovalScope, 'all'); assert.equal(f.state.starts.length, 1);

  await f.cancel(created.id);
  await until(async () => { try { await f.archive(created.id); return true; } catch (error) { if (error.code === 'AGENT_BUSY') return false; throw error; } });
  const archived = await f.create(body), archivedRun = receipt(archived, body);
  assert.equal(archived.request.archived, true); assert.equal(archived.request.acceptedApprovalMode, 'auto'); assert.equal(archived.request.acceptedApprovalScope, 'all');
  assert.equal(archivedRun.approvalMode, 'request'); assert.equal(archivedRun.approvalScope, 'tools'); assert.equal(archivedRun.status, 'cancelled'); assert.equal(f.state.starts.length, 1);
});

test('legacy receipts omit unknown accepted mode/scope on GET but an exact original POST can attest without restoring auto execution', async t => {
  const f = fixture(t, { holdPlanner: true }), body = request({ approvalMode: 'auto', approvalScope: 'tools' });
  const created = await f.create(body), originalRun = receipt(created, body); await until(() => f.state.starts.length === 1);
  const stored = f.maps.records.get(created.id).data.runs[0];
  stored.approvalMode = 'request'; stored.approvalScope = 'tools';
  delete stored.clientRequestApprovalMode; delete stored.clientRequestApprovalScope; await who(() => f.store.persist());
  const unknown = await f.lookup(body.clientRequestId);
  assert.equal(Object.hasOwn(unknown, 'acceptedApprovalMode'), false); assert.equal(Object.hasOwn(unknown, 'acceptedApprovalScope'), false); noPrivateReceipt(unknown);
  const replay = await f.create(structuredClone(body)), replayRun = receipt(replay, body);
  assert.equal(replay.request.acceptedApprovalMode, 'auto'); assert.equal(replay.request.acceptedApprovalScope, 'tools'); assert.equal(replayRun.id, originalRun.id);
  assert.equal(replayRun.approvalMode, 'request'); assert.equal(replayRun.approvalScope, 'tools'); assert.equal(f.state.starts.length, 1);
  assert.equal(Object.hasOwn(stored, 'clientRequestApprovalMode'), false); assert.equal(Object.hasOwn(stored, 'clientRequestApprovalScope'), false);
  for (const changes of [{ prompt: '不同目标' }, { approvalMode: 'request' }, { approvalScope: 'all' }]) await assert.rejects(f.create({ ...body, ...changes }), { code: 'AGENT_REQUEST_CONFLICT', status: 409 });
  const stillUnknown = await f.lookup(body.clientRequestId);
  assert.equal(Object.hasOwn(stillUnknown, 'acceptedApprovalMode'), false); assert.equal(Object.hasOwn(stillUnknown, 'acceptedApprovalScope'), false);
  assert.equal(stored.approvalMode, 'request'); assert.equal(stored.approvalScope, 'tools'); assert.equal(f.state.starts.length, 1);
});

test('acceptance is hidden from get/mutation and lookup waits for the same-key durable commit', async t => {
  const f = fixture(t), body = request({ approvalMode: 'auto' }); let release, entered = false;
  const gate = new Promise(resolve => { release = resolve; });
  f.state.onPersist = async () => { if (entered) return; entered = true; await gate; };
  const pending = f.create(body); let outcome;
  try {
    await until(() => entered);
    const provisional = [...f.maps.records.values()].find(item => item.type === 'agent-session'); assert(provisional);
    const lookup = f.lookup(body.clientRequestId).then(value => { outcome = value; return value; });
    assert.throws(() => f.get(provisional.id), { code: 'AGENT_ACCEPTANCE_PENDING', status: 409 });
    await assert.rejects(who(() => f.workflow.rename(provisional.id, { title: '抢先修改' })), { code: 'AGENT_ACCEPTANCE_PENDING', status: 409 });
    await assert.rejects(f.cancel(provisional.id), { code: 'AGENT_ACCEPTANCE_PENDING', status: 409 });
    await delay(15); assert.equal(outcome, undefined); assert.equal(f.state.starts.length, 0);
    release(); const created = await pending, found = await lookup;
    assert.equal(found.sessionId, created.id); assert.equal(found.runId, receipt(created, body).id);
  } finally { release(); await pending.catch(() => {}); }
});

test('failed create persistence compensates durable provisional state, leaves no receipt and dispatches nothing', async t => {
  const f = fixture(t), body = request({ approvalMode: 'auto' }); f.state.failNext = true;
  await assert.rejects(f.create(body));
  assert.equal(f.state.starts.length, 0); assert.equal(f.maps.records.size, 0); assert(f.state.snapshots.length >= 2, '失败必须写补偿快照');
  await assert.rejects(f.lookup(body.clientRequestId), { status: 404 });
  assert.equal(f.state.durable.records.length, 0);
  const reopened = fixture(t, { seed: f.state.durable }); reopened.workflow.recover();
  await assert.rejects(reopened.lookup(body.clientRequestId), { status: 404 });
  const accepted = await reopened.create({ ...body, approvalMode: 'request' }); receipt(accepted, body); assert.equal(reopened.state.starts.length, 0);
});

test('failed append persistence restores the existing session and permits one explicit retry', async t => {
  const f = fixture(t), initial = await f.create({ prompt: '原会话', approvalMode: 'request' }); await f.cancel(initial.id);
  const before = f.get(initial.id), body = request({ prompt: '追加内容', approvalMode: 'auto' }); f.state.failNext = true;
  await assert.rejects(f.append(initial.id, body));
  assert.deepEqual(f.get(initial.id), before); assert.equal(f.state.starts.length, 0);
  await assert.rejects(f.lookup(body.clientRequestId), { status: 404 });
  const saved = f.state.durable.records.find(item => item.id === initial.id); assert.equal(saved.data.runs.length, 1);
  const accepted = await f.append(initial.id, body); receipt(accepted, body, 'message');
  await until(() => f.get(initial.id).runs.at(-1).status === 'succeeded');
  assert.equal(f.state.starts.filter(item => item.planner).length, 1);
});

test('a conflicting concurrent payload cannot share another accepted request or launch its own planner', async t => {
  const f = fixture(t, { holdPlanner: true }), body = request({ approvalMode: 'auto' });
  const settled = await Promise.allSettled([f.create(body), f.create({ ...body, prompt: '相同ID的不同目标' })]);
  assert.equal(settled.filter(item => item.status === 'fulfilled').length, 1);
  const rejected = settled.find(item => item.status === 'rejected'); assert.equal(rejected.reason.code, 'AGENT_REQUEST_CONFLICT'); assert.equal(rejected.reason.status, 409);
  await until(() => f.state.starts.length === 1); assert.equal(f.state.starts[0].planner, true);
  assert.equal([...f.maps.records.values()].filter(item => item.type === 'agent-session').length, 1);
});

test('failed compensating persistence blocks fresh acceptance and uncertain lookup without dispatch', async t => {
  const f = fixture(t), priorBody = request(), prior = await f.create(priorBody), body = request({ approvalMode: 'auto' });
  f.state.onPersist = async () => { throw new Error('controlled persistent storage outage'); };
  await assert.rejects(f.create(body)); assert.equal(f.state.starts.length, 0);
  await assert.rejects(f.create(request()), { code: 'AGENT_ACCEPTANCE_UNAVAILABLE', status: 503 });
  await assert.rejects(f.lookup(body.clientRequestId), { code: 'AGENT_ACCEPTANCE_UNAVAILABLE', status: 503 });
  assert.equal((await f.lookup(priorBody.clientRequestId)).sessionId, prior.id);
  assert.equal((await f.create(priorBody)).id, prior.id); assert.equal(f.state.starts.length, 0);
});

test('invalid request keys fail closed; legacy create/append keep their old contract', async t => {
  const f = fixture(t);
  for (const clientRequestId of ['', 'not-a-uuid', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', 42, null]) {
    await assert.rejects(f.create(request({ clientRequestId })), { status: 400 });
  }
  assert.equal(f.maps.records.size, 0);
  const old = await f.create({ prompt: '不带请求ID', approvalMode: 'request' }); assert.equal(old.request, undefined); assert.equal(old.runs[0].clientRequestId, undefined);
  await f.cancel(old.id); const appended = await f.append(old.id, { prompt: '继续旧协议', approvalMode: 'request' });
  assert.equal(appended.runs.length, 2); assert.equal(appended.request, undefined); assert.equal(f.state.starts.length, 0);
});

async function httpFixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-agent-request-idempotency-'));
  const tokens = { alice: 'agent-idempotency-alice-controlled-token', bob: 'agent-idempotency-bob-controlled-token' }, calls = [];
  const options = { dataDir, providerMode: 'live', sessionConfig: { tokens: Object.entries(tokens).map(([ownerId, token]) => ({ ownerId, token })), secret: 'agent-idempotency-controlled-session-secret-32' },
    providerConfig: { textKey: 'controlled-no-network-key', textBaseUrl: 'https://api.deepseek.com', textModel: 'deepseek-flash' },
    fetchImpl: async (address, options) => {
      assert.equal(new URL(address).hostname, 'api.deepseek.com'); assert.equal(options.method, 'POST'); calls.push(JSON.parse(options.body));
      return Response.json({ model: 'deepseek-flash', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan) } }], usage: { prompt_tokens: 10, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    } };
  let app, base;
  const boot = async () => { app = await createApp(options); base = 'http://127.0.0.1:' + (await app.listen(0)).port; }; await boot();
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const send = (path, { body, method = body === undefined ? 'GET' : 'POST', owner = 'alice', headers = {} } = {}) => fetch(base + '/api/agent/' + path, { method, headers: { ...(owner ? { Authorization: 'Bearer ' + tokens[owner] } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const call = async (path, { expected = 200, ...options } = {}) => { const response = await send(path, options), value = await response.json(); assert.equal(response.status, expected, JSON.stringify(value)); return value; };
  const authStatus = async (owner, headers = {}) => {
    const response = await fetch(base + '/api/auth/status', { headers: { ...(owner ? { Authorization: 'Bearer ' + tokens[owner] } : {}), ...headers } });
    assert.equal(response.status, 200); return response.json();
  };
  return { send, call, calls, authStatus, get app() { return app; }, restart: async () => { await app.close(); await boot(); } };
}

test('HTTP lookup requires authentication, enforces owner scope and leaves legacy sessions compatible', async t => {
  const f = await httpFixture(t), missing = crypto.randomUUID();
  const forgedSource = { 'X-Client-Source': 'miniapp', 'X-Billing-Source': 'web' };
  const anonymous = await f.authStatus(undefined, forgedSource);
  assert.equal(anonymous.authenticated, false); assert.equal(Object.hasOwn(anonymous, 'workspaceOwnerId'), false); assert.equal(Object.hasOwn(anonymous, 'clientSource'), false);
  for (const owner of ['alice', 'bob']) {
    const legacyStatus = await f.authStatus(owner, forgedSource);
    assert.equal(legacyStatus.workspaceOwnerId, owner); assert.equal(legacyStatus.authenticated, false); assert.equal(legacyStatus.clientSource, 'unknown');
    assert.equal(Object.hasOwn(legacyStatus, 'ownerId'), false); assert.equal(Object.hasOwn(legacyStatus, 'token'), false);
  }
  await f.call('requests/' + missing, { owner: null, expected: 401 }); await f.call('requests/' + missing, { expected: 404 });
  const body = request(), created = await f.call('sessions', { body, expected: 201 }); receipt(created, body);
  await f.call('requests/' + body.clientRequestId, { owner: 'bob', expected: 404 });
  const spoofed = await f.call('requests/' + body.clientRequestId, { owner: 'bob', headers: { 'X-Workspace-Owner': 'alice' }, expected: 409 }); assert.equal(spoofed.code, 'WORKSPACE_CHANGED');
  const found = await f.call('requests/' + body.clientRequestId, { headers: { 'X-Client-Source': 'miniapp', 'X-Billing-Source': 'miniapp' } });
  assert.equal(found.clientSource, 'unknown'); assert.equal(found.sessionId, created.id); lookupReceipt(found, body);
  const conflict = await f.call('sessions', { body: { ...body, prompt: '不同内容' }, expected: 409 }); assert.equal(conflict.code, 'AGENT_REQUEST_CONFLICT');
  const legacy = await f.call('sessions', { body: { prompt: '旧HTTP接口', approvalMode: 'request' }, expected: 201 }); assert.equal(legacy.request, undefined);
  await f.call('sessions/' + legacy.id + '/cancel', { method: 'POST', expected: 202 });
  const continued = await f.call('sessions/' + legacy.id + '/messages', { body: { prompt: '旧接口继续', approvalMode: 'request' }, expected: 202 }); assert.equal(continued.runs.length, 2);
  assert.equal(f.calls.length, 0); assert.equal(f.app.store.maps.creativeJobs.size, 0);
});

test('discarded HTTP response and restart replay the persisted request without additional planner/model POSTs', async t => {
  const f = await httpFixture(t), body = request({ approvalMode: 'auto' });
  const first = await f.send('sessions', { body }); assert.equal(first.status, 201); await first.body.cancel();
  const found = await f.call('requests/' + body.clientRequestId);
  await until(async () => (await f.call('sessions/' + found.sessionId)).runs[0].status === 'succeeded');
  assert.equal(f.calls.length, 2, '一次规划和一次文字步骤');
  const replay = await f.call('sessions', { body, expected: 201 }); assert.equal(replay.id, found.sessionId); assert.equal(receipt(replay, body).id, found.runId);
  await f.restart();
  const restored = await f.call('requests/' + body.clientRequestId); assert.equal(restored.sessionId, found.sessionId); assert.equal(restored.runId, found.runId); noPrivateReceipt(restored);
  const replayAfterRestart = await f.call('sessions', { body, expected: 201 }); assert.equal(receipt(replayAfterRestart, body).id, found.runId);
  await delay(20); assert.equal(f.calls.length, 2); assert.equal(f.app.store.maps.creativeJobs.size, 2);
});
