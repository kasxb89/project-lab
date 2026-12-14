import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';

const model = 'deepseek-flash';
const usage = { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 };
const plan = { summary: '分析后给出文字答复', steps: [{ id: 'write', title: '文字答复', tool: 'text', prompt: '用文字给出受控创作建议', assetIds: [], dependsOn: [], settings: {} }] };
const encode = text => new TextEncoder().encode(text);
const event = value => 'data: ' + JSON.stringify(value) + '\n\n';
const delta = content => event({ model, choices: [{ index: 0, delta: { content }, finish_reason: null }] });
const terminal = event({ model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + event({ model, choices: [], usage }) + 'data: [DONE]\n\n';
const textTask = session => session.runs.at(-1)?.steps.find(step => step.tool === 'text')?.task;
async function until(read, label = 'HTTP流达到预期阶段') {
  for (let index = 0; index < 500; index++) { const value = await read(); if (value) return value; await delay(5); }
  assert.fail(label);
}
function noPrivate(value) {
  if (Array.isArray(value)) { value.forEach(noPrivate); return; }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.doesNotMatch(key, /plannerBinding|modelBindings|roleBindings|pendingToolBinding|clientRequestFingerprint|providerCost|requestHash|tokenDigest|authorization/i);
    noPrivate(child);
  }
  assert.doesNotMatch(JSON.stringify(value), /agent-stream-private-key|planner-reasoning-not-public|otp-stream-private-key/);
}
function inspectSnapshots(subscription) {
  const snapshots = subscription.frames.filter(frame => frame.event === 'snapshot');
  for (const [index, frame] of snapshots.entries()) {
    assert.equal(frame.data.revision, index + 1, 'revision在每条连接内连续递增');
    assert.equal(frame.data.sessionId, frame.data.session.id);
    noPrivate(frame.data);
    for (const run of frame.data.session.runs) if (run.planner) {
      assert.equal(Object.hasOwn(run.planner, 'text'), false, '事件快照不能发布planner原始JSON');
      assert.equal(Object.hasOwn(run.planner, 'partialText'), false, 'planner delta不能出现在事件快照');
    }
  }
  return snapshots;
}

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-agent-stream-http-'));
  const state = { providerPosts: [], otpDeliveries: [], http: [], textAborts: 0, plannerController: undefined, textController: undefined, textSignal: undefined, plannerFinished: false, textFinished: false };
  const subscriptions = new Set();
  const app = await createApp({ dataDir, providerMode: 'live', stepMs: 0, identityRequired: true, ossArtifactBridge: null,
    identityConfig: { secret: 'agent-stream-controlled-identity-secret-32', secureCookie: false, otpBridge: { url: 'https://otp-agent-stream.invalid/send', apiKey: 'otp-stream-private-key' } },
    providerConfig: { textKey: 'agent-stream-private-key', textBaseUrl: 'https://api.deepseek.com/v1', textModel: model, analysisMaxOutputTokens: 512 },
    fetchImpl: async (address, options = {}) => {
      const url = new URL(address);
      if (url.origin === 'https://otp-agent-stream.invalid') {
        assert.equal(url.pathname, '/send'); assert.equal(options.method, 'POST'); state.otpDeliveries.push(JSON.parse(options.body)); return Response.json({ ok: true });
      }
      assert.equal(url.origin, 'https://api.deepseek.com', '所有外部请求必须命中受控模型或OTP替身');
      assert.equal(url.pathname, '/v1/chat/completions'); assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body); assert.equal(body.model, model); assert.equal(body.stream, true); assert.deepEqual(body.stream_options, { include_usage: true });
      state.providerPosts.push(body);
      const planner = state.providerPosts.length === 1;
      assert(state.providerPosts.length <= 2, '订阅、重连和断开不能额外提交模型请求');
      return new Response(new ReadableStream({ start(controller) {
        if (planner) {
          state.plannerController = controller;
          controller.enqueue(encode(event({ model, choices: [{ index: 0, delta: { reasoning_content: 'planner-reasoning-not-public' }, finish_reason: null }] })));
          controller.enqueue(encode(delta(JSON.stringify(plan).slice(0, 30))));
        } else {
          state.textController = controller; state.textSignal = options.signal;
          options.signal.addEventListener('abort', () => { state.textAborts++; }, { once: true });
          controller.enqueue(encode(delta('真实首段')));
        }
      } }), { headers: { 'Content-Type': 'text/event-stream' } });
    } });
  const base = 'http://127.0.0.1:' + (await app.listen(0)).port;
  t.after(async () => { await Promise.all([...subscriptions].map(item => item.close())); await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const send = (path, { cookie, body, method = body === undefined ? 'GET' : 'POST', headers = {}, signal } = {}) => {
    state.http.push({ path, method });
    return fetch(base + '/api' + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal });
  };
  const call = async (path, { status = 200, ...options } = {}) => { const response = await send(path, options), value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return { value, response }; };
  const login = async (destination = 'alice-stream@example.test') => {
    const challenge = (await call('/auth/code', { body: { channel: 'email', destination } })).value;
    const signed = await call('/auth/verify', { body: { challengeId: challenge.challengeId, code: state.otpDeliveries.at(-1).code, agreementAccepted: true } });
    return { ownerId: signed.value.ownerId, cookie: signed.response.headers.get('set-cookie').split(';')[0] };
  };
  const create = async identity => {
    const created = (await call('/agent/sessions', { cookie: identity.cookie, body: { prompt: '只用文字说明受控创作建议', approvalMode: 'auto', clientRequestId: crypto.randomUUID() }, status: 201 })).value;
    await until(() => state.plannerController); return created;
  };
  const releasePlanner = () => {
    assert.equal(state.plannerFinished, false); state.plannerFinished = true;
    state.plannerController.enqueue(encode(delta(JSON.stringify(plan).slice(30)) + terminal)); state.plannerController.close();
  };
  const emitText = text => { assert.equal(state.textFinished, false); state.textController.enqueue(encode(delta(text))); };
  const finishText = (suffix = '，完成。') => { assert.equal(state.textFinished, false); state.textFinished = true; state.textController.enqueue(encode(delta(suffix) + terminal)); state.textController.close(); };
  const subscribe = async (id, identity, headers = {}) => {
    const controller = new AbortController(), response = await send('/agent/sessions/' + id + '/events', { cookie: identity.cookie, headers, signal: controller.signal });
    assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /^text\/event-stream/); assert.equal(response.headers.get('x-accel-buffering'), 'no');
    const reader = response.body.getReader(), decoder = new TextDecoder(), result = { frames: [], ended: false, error: undefined }; let buffer = '';
    const pump = (async () => {
      try {
        for (;;) {
          const part = await reader.read(); if (part.done) break; buffer += decoder.decode(part.value, { stream: true });
          for (;;) {
            const at = buffer.indexOf('\n\n'); if (at < 0) break;
            const raw = buffer.slice(0, at); buffer = buffer.slice(at + 2); if (!raw || raw.startsWith(':')) continue;
            const type = raw.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim();
            const data = raw.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
            assert(['snapshot', 'error'].includes(type), '只接受已约定事件类型'); result.frames.push({ event: type, data: JSON.parse(data) });
          }
        }
      } catch (error) { if (!controller.signal.aborted) result.error = error; }
      finally { result.ended = true; try { reader.releaseLock(); } catch {} }
    })();
    result.close = async () => { controller.abort(); await pump; subscriptions.delete(result); };
    subscriptions.add(result); await until(() => result.frames.length || result.error); if (result.error) throw result.error; return result;
  };
  return { app, state, call, send, login, create, releasePlanner, emitText, finishText, subscribe,
    session: async (id, identity) => (await call('/agent/sessions/' + id, { cookie: identity.cookie })).value };
}

test('HTTP Agent planner→real text SSE exposes partial snapshots before EOF; reconnect is GET-only without new POST', async t => {
  const f = await fixture(t), alice = await f.login(), created = await f.create(alice);
  const first = await f.subscribe(created.id, alice); assert.equal(first.frames[0].data.revision, 1); inspectSnapshots(first);
  assert.equal(f.state.providerPosts.length, 1); assert.equal(f.state.textController, undefined);
  f.releasePlanner();
  const partial = await until(() => first.frames.find(frame => frame.event === 'snapshot' && textTask(frame.data.session)?.partialText === '真实首段'));
  assert.equal(f.state.textFinished, false); assert.equal(partial.data.session.runs[0].status, 'running'); assert.equal(textTask(partial.data.session).status, 'running');
  assert.equal(f.state.providerPosts.length, 2); inspectSnapshots(first);
  f.emitText('，继续');
  await until(() => first.frames.some(frame => frame.event === 'snapshot' && textTask(frame.data.session)?.partialText === '真实首段，继续'));
  assert(inspectSnapshots(first).length >= 3);
  const ordinary = await f.session(created.id, alice); assert.equal(textTask(ordinary).partialText, '真实首段，继续'); noPrivate(ordinary);
  await first.close(); await delay(20);
  assert.equal(f.state.textAborts, 0); assert.equal(f.state.textSignal.aborted, false); assert.equal((await f.session(created.id, alice)).runs[0].status, 'running');
  const before = f.state.http.length, second = await f.subscribe(created.id, alice);
  assert.equal(second.frames[0].data.revision, 1); assert.equal(textTask(second.frames[0].data.session).partialText, '真实首段，继续');
  assert(f.state.http.slice(before).every(item => item.method === 'GET')); assert.equal(f.state.providerPosts.length, 2);
  f.finishText();
  const final = await until(() => second.frames.find(frame => frame.event === 'snapshot' && frame.data.session.runs[0].status === 'succeeded'));
  assert.equal(textTask(final.data.session).text, '真实首段，继续，完成。'); assert.equal(textTask(final.data.session).status, 'succeeded'); inspectSnapshots(second);
  const restored = await f.session(created.id, alice); assert.equal(textTask(restored).text, '真实首段，继续，完成。');
  const rawTask = f.app.store.maps.creativeJobs.get(textTask(restored).id); assert.deepEqual(rawTask.metadata.textUsage.usage, usage); assert.deepEqual(rawTask.checkpoint.results.text.textUsage.usage, usage);
  assert.equal(f.state.providerPosts.length, 2); assert.equal(f.state.textAborts, 0);
});

test('subscription disconnect never cancels a live task; the existing cancel POST aborts the original request', async t => {
  const f = await fixture(t), alice = await f.login(), created = await f.create(alice), stream = await f.subscribe(created.id, alice);
  f.releasePlanner(); await until(() => stream.frames.some(frame => frame.event === 'snapshot' && textTask(frame.data.session)?.partialText));
  await stream.close(); await delay(20); assert.equal(f.state.textAborts, 0); assert.equal(f.state.providerPosts.length, 2);
  const stopped = await f.call('/agent/sessions/' + created.id + '/cancel', { cookie: alice.cookie, method: 'POST', status: 202 });
  assert.equal(stopped.value.runs[0].status, 'cancelled'); await until(() => f.state.textSignal.aborted);
  assert.equal(f.state.textAborts, 1); assert.equal(f.state.providerPosts.length, 2);
  const cancelPosts = f.state.http.filter(item => item.path.endsWith('/cancel')); assert.equal(cancelPosts.length, 1); assert.equal(cancelPosts[0].method, 'POST');
});

test('HTTP event subscription enforces owner/authentication; logout closes with one safe error on validation', async t => {
  const f = await fixture(t), alice = await f.login(), bob = await f.login('bob-stream@example.test'), created = await f.create(alice);
  await f.call('/agent/sessions/' + created.id + '/events', { status: 401 });
  await f.call('/agent/sessions/' + created.id + '/events', { cookie: bob.cookie, status: 404 });
  await f.call('/agent/sessions/' + created.id + '/events', { cookie: bob.cookie, headers: { 'X-Workspace-Owner': alice.ownerId }, status: 409 });
  const stream = await f.subscribe(created.id, alice);
  await f.call('/auth/logout', { cookie: alice.cookie, body: {} }); f.releasePlanner();
  const failure = await until(() => stream.frames.find(frame => frame.event === 'error'));
  assert.deepEqual(failure.data, { code: 'AGENT_EVENTS_ACCESS_DENIED', error: 'Agent 会话访问权限已失效，请重新登录' });
  await until(() => stream.ended); assert.equal(stream.frames.at(-1).event, 'error'); assert.equal(stream.frames.filter(frame => frame.event === 'error').length, 1); inspectSnapshots(stream);
  assert.equal(stream.error, undefined); assert.equal(f.state.http.filter(item => item.path.endsWith('/cancel')).length, 0);
  await f.call('/agent/sessions/' + created.id + '/events', { cookie: alice.cookie, status: 401 });
});

test('changing a persisted session source invalidates the captured stream rather than silently switching source', async t => {
  const f = await fixture(t), alice = await f.login(), created = await f.create(alice), stream = await f.subscribe(created.id, alice);
  const identity = [...f.app.store.maps.records.values()].find(record => record.type === 'identity-session' && record.ownerId === alice.ownerId);
  assert.equal(identity.data.clientSource, 'web'); identity.data.clientSource = 'miniapp'; await f.app.store.persist();
  f.releasePlanner();
  const failure = await until(() => stream.frames.find(frame => frame.event === 'error'));
  assert.equal(failure.data.code, 'AGENT_EVENTS_ACCESS_DENIED'); assert.deepEqual(Object.keys(failure.data).sort(), ['code', 'error']);
  await until(() => stream.ended); inspectSnapshots(stream); noPrivate(failure.data);
  assert.equal(stream.frames.at(-1).event, 'error'); assert.equal(f.state.http.filter(item => item.path.endsWith('/cancel')).length, 0);
});
