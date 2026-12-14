import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { readStoreSnapshot } from './store.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const initialCredits = 100;
const card = 'PROMPT-TEST-CREDIT-CARD', finalText = '以参考商品为主体，白色背景，镜头缓慢推进并展示真实外观。25秒，16:9，1080p，静音，不添加未经证实的功效。';
const reply = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const gate = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function eventually(check) { for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await delay(10); } assert.fail('提示词任务没有在期限内完成'); }

async function fixture(t, { mode = 'live', billing = false, configuration = {}, outcome = 'valid', block = false, taskConcurrency = 16 } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-prompt-assist-'));
  const config = { textBaseUrl: 'https://api.deepseek.com/v1', textKey: 'fixture-text-key-private', textModel: 'deepseek-flash', analysisBaseUrl: 'https://vision.invalid/v1', analysisKey: 'fixture-vision-key-private', analysisModel: 'fixture-vision-model', analysisProvider: 'openai-compatible', textTimeoutMs: 3000, ...configuration,
    commerce: { billing: { enabled: billing, prices: [{ tool: 'prompt', modelId: '*', unit: 'task', credits: 2 }], webhookSecret: 'fixture-prompt-billing-secret-at-least-32' }, redeemCodes: [{ id: 'prompt-fixture-card', codeHash: createHash('sha256').update(card).digest('hex'), credits: initialCredits, days: 30 }] } };
  const state = { posts: [], outcome, entered: gate(), release: gate(), block, finalPersistFailed: false };
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(String(address)); assert.ok(['api.deepseek.com', 'vision.invalid'].includes(url.hostname), '所有模型请求只能进入受控 fetchImpl'); assert.equal(url.pathname, '/v1/chat/completions'); assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body); state.posts.push({ url: String(address), body, authorization: new Headers(options.headers).get('Authorization') }); state.entered.resolve();
    if (state.block) await state.release.promise;
    options.signal?.throwIfAborted();
    if (state.outcome === 'network') throw new Error('response lost after acceptance fixture-text-key-private');
    if (state.outcome === 'http') return new Response('{}', { status: 422 });
    const message = state.outcome === 'refusal' ? { content: '', refusal: 'provider refusal with private reasoning' } : state.outcome === 'reasoning' ? { reasoning_content: 'reasoning must not become result' } : { content: state.outcome === 'empty' ? '  ' : state.outcome === 'oversize' ? '字'.repeat(12001) : finalText };
    return reply({ model: 'deepseek-flash', usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 }, choices: [{ message, finish_reason: state.outcome === 'truncated' ? 'length' : 'stop' }] });
  };
  let app, base;
  const options = { dataDir, providerMode: mode, stepMs: 0, providerConfig: config, fetchImpl, taskConcurrency, sessionConfig: { tokens: ['alice', 'bob'].map(ownerId => ({ ownerId, token: `prompt-${ownerId}-token-at-least-24-characters` })), secret: 'prompt-session-secret-at-least-32-characters' } };
  async function boot() { app = await createApp(options); base = 'http://127.0.0.1:' + (await app.listen(0)).port; }
  await boot();
  t.after(async () => { state.release.resolve(); await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200, owner = 'alice' } = {}) => {
    const result = await fetch(base + '/api' + path, { method, headers: { Authorization: `Bearer prompt-${owner}-token-at-least-24-characters`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const value = await result.json(); assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(value)}`); return value;
  };
  const input = { tool: 'prompt', prompt: '请按参考写商品展示提示词，不要捏造功效', assetIds: [], skill: '商品展示', settings: { ratio: '16:9', resolution: '1080p', duration: 25, audio: false, language: '中文' } };
  const wait = id => eventually(async () => { const task = await call('/creative/jobs/' + id); return !['queued', 'running'].includes(task.status) ? task : undefined; });
  const upload = async () => { const form = new FormData(); form.append('kind', 'product'); form.append('file', new Blob([png], { type: 'image/png' }), '真实商品参考.png'); const result = await fetch(base + '/api/assets', { method: 'POST', headers: { Authorization: 'Bearer prompt-alice-token-at-least-24-characters' }, body: form }); assert.equal(result.status, 201); return result.json(); };
  return { config, state, dataDir, input, call, wait, upload, get app() { return app; }, async fund() { await call('/account/redeem', { method: 'POST', body: { code: card } }); }, async balance() { return (await call('/account/summary')).balance; }, async restart() { await app.close(); await boot(); } };
}

test('帮我写HTTP：仅返回可手动应用正文，报价无POST并按真实token原价结算', async t => {
  const env = await fixture(t, { billing: true }); await env.fund();
  const quote = await env.call('/creative/quote', { method: 'POST', body: { ...env.input, credits: 0 } }); assert.ok(quote.credits > 0); assert.equal(quote.pricing.kind, 'text'); assert.equal(quote.pricing.markupRmb, 0); assert.equal(quote.modelId, 'deepseek-flash'); assert.equal(env.state.posts.length, 0);
  const created = await env.call('/creative/jobs', { method: 'POST', body: { ...env.input, quoteFingerprint: quote.fingerprint, credits: 0 }, status: 202 }), done = await env.wait(created.id);
  assert.equal(done.status, 'succeeded', done.error); assert.equal(done.text, finalText); assert.deepEqual(done.outputs, []); assert.equal(done.metadata.promptAssistance, true); assert.equal(done.model.id, 'deepseek-flash');
  const request = env.state.posts[0]; assert.equal(request.authorization, 'Bearer fixture-text-key-private'); assert.equal(request.body.model, 'deepseek-flash'); assert.match(request.body.messages[0].content, /只输出提示词正文/); assert.match(request.body.messages[0].content, /25 秒.*静音/); assert.match(request.body.messages[0].content, /1080p/);
  assert.equal(done.billing.status, 'settled'); assert.equal(done.billing.pricing.estimated, false); assert.deepEqual(done.billing.pricing.actualUsage, { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 }); assert.ok([0.29, 0.57].includes(done.billing.actualCredits)); assert.ok(done.billing.actualCredits < quote.credits);
  assert.equal(await env.balance(), initialCredits - done.billing.actualCredits); assert.equal(env.state.posts.length, 1); assert.doesNotMatch(JSON.stringify(done), /fixture-text-key-private|fixture-vision-key-private|modelBinding/);
  await env.call('/creative/jobs/' + done.id, { owner: 'bob', status: 404 });
});

test('帮我写HTTP：视觉成本未核实在报价和创建前503，零模型POST与零扣分', async t => {
  const env = await fixture(t, { billing: true }); await env.fund(); const image = await env.upload();
  const body = { ...env.input, assetIds: [image.id], assetRoles: { [image.id]: 'product' } };
  for (const path of ['/creative/quote', '/creative/jobs']) { const rejected = await env.call(path, { method: 'POST', body, status: 503 }); assert.equal(rejected.code, 'TEXT_PRICE_UNAVAILABLE'); }
  assert.equal(env.state.posts.length, 0); assert.deepEqual(await env.call('/creative/jobs'), []); assert.equal(await env.balance(), initialCredits);
});

test('帮我写HTTP：mock、实际文字Key缺失、非法endpoint/生图model均预检拒绝，零任务零POST零扣款', async t => {
  for (const variant of [
    { mode: 'mock' },
    { configuration: { textKey: '', textApiKey: '', imageKey: '' } },
    { configuration: { textBaseUrl: 'https://user:secret@text.invalid/v1' } },
    { configuration: { textModel: 'gpt-image-2' } },
  ]) {
    const env = await fixture(t, { ...variant, billing: true }); await env.fund();
    for (const path of ['/creative/quote', '/creative/jobs']) await env.call(path, { method: 'POST', body: env.input, status: 503 });
    assert.deepEqual(await env.call('/creative/jobs'), []); assert.equal(env.state.posts.length, 0); assert.equal(await env.balance(), initialCredits);
  }
});

test('帮我写HTTP：拒绝、推理正文缺失、截断、空白及超长均失败，不截断、不自动重发或全退', async t => {
  for (const outcome of ['refusal', 'reasoning', 'truncated', 'empty', 'oversize', 'http', 'network']) {
    const env = await fixture(t, { billing: true, outcome }); await env.fund();
    const quote = await env.call('/creative/quote', { method: 'POST', body: env.input });
    const task = await env.call('/creative/jobs', { method: 'POST', body: { ...env.input, quoteFingerprint: quote.fingerprint }, status: 202 }), failed = await env.wait(task.id); assert.equal(failed.status, 'failed'); assert.equal(failed.text, undefined); assert.equal(failed.recovery.code, 'AMBIGUOUS_UPSTREAM_SUBMISSION');
    assert.equal(failed.checkpoint.results.text, undefined);
    if (['http', 'network'].includes(outcome)) { assert.equal(failed.billing.status, 'review'); assert.equal(await env.balance(), initialCredits - quote.credits); }
    else { assert.equal(failed.billing.status, 'settled'); assert.ok([0.29, 0.57].includes(failed.billing.actualCredits)); assert.equal(await env.balance(), initialCredits - failed.billing.actualCredits); }
    for (const action of ['retry', 'resume']) await env.call(`/creative/jobs/${task.id}/${action}`, { method: 'POST', body: {}, status: 409 });
    assert.equal(env.state.posts.length, 1); assert.doesNotMatch(JSON.stringify(failed), /private reasoning|fixture-text-key-private|reasoning must/);
  }
});

test('帮我写HTTP：坏参考也不能绕过视觉成本gate，跨owner引用先拒绝', async t => {
  const env = await fixture(t, { billing: true }); await env.fund(); const image = await env.upload();
  await env.call('/creative/jobs', { method: 'POST', owner: 'bob', body: { ...env.input, assetIds: [image.id] }, status: 400 });
  await writeFile(join(env.dataDir, 'assets', image.id), 'not an image');
  await env.call('/creative/jobs', { method: 'POST', body: { ...env.input, assetIds: [image.id], modelBinding: 'forged' }, status: 503 });
  assert.equal(env.state.posts.length, 0); assert.equal(await env.balance(), initialCredits); assert.deepEqual(await env.call('/creative/jobs'), []);
});

test('帮我写HTTP：已持久正文失败后恢复只读复用，重启换配置也不重POST或重复扣款', async t => {
  const env = await fixture(t, { billing: true }); await env.fund();
  const persist = env.app.store.persist.bind(env.app.store);
  env.app.store.persist = () => { if (!env.state.finalPersistFailed && [...env.app.store.maps.creativeJobs.values()].some(task => task.tool === 'prompt' && task.checkpoint?.completed?.text && task.progress === 100)) { env.state.finalPersistFailed = true; return Promise.reject(new Error('controlled progress persistence failure after saved text')); } return persist(); };
  const first = await env.call('/creative/jobs', { method: 'POST', body: env.input, status: 202 }), failed = await env.wait(first.id); assert.equal(failed.status, 'failed'); assert.equal(failed.checkpoint.results.text.content, finalText); assert.equal(failed.recovery.available, true);
  env.config.textKey = ''; env.config.analysisKey = ''; await env.restart();
  const quote = await env.call(`/creative/jobs/${first.id}/quote`, { method: 'POST', body: { action: 'resume' } }); assert.equal(quote.credits, 0); assert.equal(quote.reason, 'query_only');
  await env.call(`/creative/jobs/${first.id}/resume`, { method: 'POST', body: { quoteFingerprint: quote.fingerprint }, status: 202 }); const restored = await env.wait(first.id);
  assert.equal(restored.status, 'succeeded', restored.error); assert.equal(restored.text, finalText); assert.equal(restored.metadata.promptAssistance, true); assert.equal(env.state.posts.length, 1); assert.ok([0.29, 0.57].includes(restored.billing.actualCredits)); assert.equal(await env.balance(), initialCredits - restored.billing.actualCredits);
});

test('帮我写HTTP：排队已绑定实际文字身份，重启后改Key/model/URL均零POST拒绝', async t => {
  for (const field of ['textKey', 'textModel', 'textBaseUrl']) {
    const env = await fixture(t, { billing: true, taskConcurrency: 2 }); await env.fund();
    const body = env.input;
    // Occupy both executor slots. The prompt must persist before it is claimed.
    const blockers = [gate(), gate()]; const running = blockers.map((item, i) => env.app.queue.enqueue('prompt-blocker-' + i, () => item.promise)); await delay(5);
    const created = await env.call('/creative/jobs', { method: 'POST', body, status: 202 }); assert.equal(created.status, 'queued');
    const closing = env.app.close(); blockers.forEach(item => item.resolve()); await Promise.all(running); await closing;
    env.config[field] = field.endsWith('BaseUrl') ? 'https://changed.invalid/v1' : 'changed-' + field;
    // Restart helper calls close twice safely only through its public wrapper;
    // here reopen by restoring the already closed app close as a no-op.
    env.app.close = async () => {}; await env.restart();
    const failed = await env.wait(created.id); assert.equal(failed.status, 'failed'); assert.match(failed.error, /接口、账号、模型或内置规则已改变/); assert.equal(env.state.posts.length, 0); assert.equal(await env.balance(), initialCredits);
    const snapshot = readStoreSnapshot(env.dataDir); assert.doesNotMatch(JSON.stringify(snapshot), /fixture-text-key-private|fixture-vision-key-private/); assert.match(snapshot.creativeJobs.find(task => task.id === created.id).modelBinding, /^[a-f0-9]{64}$/);
  }
});

test('帮我写HTTP：POST前落盘失败退预占，角色视觉引用在入口503且零POST', async t => {
  for (const revoke of [false, true]) {
    const env = await fixture(t, { billing: true }); await env.fund(); let body = env.input, role;
    if (revoke) {
      const image = await env.upload(); role = await env.call('/records/role', { method: 'POST', status: 201, body: { data: { imageIds: [image.id], authorized: true } } });
      body = { ...body, roleIds: [role.id], assetIds: [image.id] };
      await env.call('/creative/jobs', { method: 'POST', body, status: 503 });
      assert.equal(env.state.posts.length, 0); assert.equal(await env.balance(), initialCredits); continue;
    }
    const persist = env.app.store.persist.bind(env.app.store); let once = false;
    env.app.store.persist = () => {
      if (!once && [...env.app.store.maps.creativeJobs.values()].some(task => task.tool === 'prompt' && task.checkpoint?.pending?.text)) {
        once = true;
        return Promise.reject(new Error('controlled boundary disk failure'));
      }
      return persist();
    };
    const created = await env.call('/creative/jobs', { method: 'POST', body, status: 202 }), failed = await env.wait(created.id);
    assert.equal(once, true); assert.equal(failed.status, 'failed'); assert.equal(env.state.posts.length, 0); assert.equal(await env.balance(), initialCredits); assert.equal(failed.checkpoint.pending.text, undefined);
    if (!revoke) assert.match(failed.error, /尚未发送/);
  }
});
