import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createCommerce } from './commerce.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { createWorkspaceRoutes } from './workspace-routes.mjs';
import { OwnedMap, withContext } from './tenant-context.mjs';
import { TaskQueue } from './task-queue.mjs';

// Exercise the actual HTTP handlers, price guard, quote/reserve/settle code and
// text serializer. Storage and provider responses are synthetic and in memory;
// no Store, database, file, payment endpoint or external network is used.
async function fixture(t, { mediaStep = false, funded = true } = {}) {
  const raw = { records: new Map(), assets: new Map(), creativeJobs: new Map(), jobs: new Map() };
  const store = { maps: raw, persist: async () => {}, ...Object.fromEntries(Object.entries(raw).map(([key, map]) => [key, new OwnedMap(map)])) };
  const config = {
    textKey: 'synthetic-integration-text-key', textModel: 'deepseek-flash', textBaseUrl: 'https://api.deepseek.com', analysisMaxOutputTokens: 256,
    imageProvider: 'toapis', imageKey: 'synthetic-integration-image-key', imageBaseUrl: 'https://image.invalid/v1',
    ycapi: { retailOnly: true },
    modelAvailability: { refresh: async () => {}, assertFresh() {}, allows: id => ['deepseek-flash', 'yunshu-internal-gpt-image-2'].includes(id) },
    commerce: { billing: { enabled: true, creditsPerCny: 1000, prices: [{ tool: 'image', modelId: 'toapis-image', unit: 'task', credits: 3 }] },
      redeemCodes: [{ id: 'synthetic-credit', codeHash: createHash('sha256').update('SYNTHETIC-AGENT-QUOTE-CREDIT').digest('hex'), credits: 100, days: 30 }] },
  };
  const provider = { info: () => ({ mode: 'live', imageProvider: 'toapis' }), image: {} };
  const state = { providerPosts: [], quoted: [], reserved: [], settled: [] };
  const fetchImpl = async (address, options) => {
    assert.equal(address, 'https://api.deepseek.com/chat/completions', 'No real provider or other endpoint may be called');
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body); assert.equal(body.model, 'deepseek-flash'); assert.equal(body.max_tokens, 256);
    state.providerPosts.push(body);
    const planner = JSON.stringify(body.messages).includes('你是创作工作流规划器。');
    const steps = [{ id: 'reply', title: '回复问候', tool: 'text', prompt: '向用户简短回复你好。', assetIds: [], dependsOn: [], settings: {} },
      ...(mediaStep ? [{ id: 'image', title: '生成商品图片', tool: 'image', prompt: '生成一个白色杯子的商品主图。', assetIds: [], dependsOn: ['reply'], settings: { modelId: 'toapis-image', imageResolution: '1k', ratio: '1:1' } }] : [])];
    return Response.json({ model: 'deepseek-flash', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: planner ? JSON.stringify({ summary: '回复用户问候', steps }) : '你好！有什么创作需要我帮忙？' } }],
      usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 } });
  };
  const dataDir = '/dev/null/agent-retail-integration';
  const pricingTools = createCreativeTools({ store, provider, dataDir, config, fetchImpl });
  const commerce = createCommerce({ store, config: config.commerce, fetchImpl, costResolver: task => ['chat', 'prompt', 'director', 'image-plan'].includes(task.tool) ? pricingTools.quoteCost(task) : undefined });
  const quote = commerce.quoteTask, reserve = commerce.reserveTask, finish = commerce.finishTask;
  commerce.quoteTask = async (...args) => { const result = await quote(...args); state.quoted.push({ tool: args[0].tool, fingerprint: result.fingerprint, pricing: result.pricing }); return result; };
  commerce.reserveTask = async (task, options) => { state.reserved.push({ id: task.id, tool: task.tool, fingerprint: options.expectedQuoteFingerprint }); return reserve(task, options); };
  commerce.finishTask = async (...args) => { const result = await finish(...args); state.settled.push(args[0].id); return result; };
  const json = (response, body, status = 200) => { const bytes = JSON.stringify(body); response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bytes) }); response.end(bytes); };
  const readJson = async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString() || '{}'); };
  const queue = new TaskQueue({ concurrency: 2 });
  const routes = createWorkspaceRoutes({ store, provider, dataDir, config, fetchImpl, readJson, json, queue, commerce });
  const own = work => withContext({ ownerId: 'synthetic-retail-agent-owner', clientSource: 'web' }, work);
  const server = createServer((request, response) => { void own(async () => {
    try { const url = new URL(request.url, 'http://127.0.0.1'); if (!await commerce.handle(request, response, url.pathname, request.method, { readJson, json }) && !await routes.handle(request, response, url.pathname, request.method, url)) json(response, { error: 'not found' }, 404); }
    catch (error) { json(response, { error: error.message, code: error.code }, error.status || 500); }
  }); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await routes.close(); await queue.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const call = async (path, body, expected = 200) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api` + path, { ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    const result = await response.json(); assert.equal(response.status, expected, JSON.stringify(result)); return result;
  };
  if (funded) await call('/account/redeem', { code: 'SYNTHETIC-AGENT-QUOTE-CREDIT' });
  const settled = async (id, status = 'succeeded') => {
    for (let index = 0; index < 200; index++) { const session = await call('/agent/sessions/' + id), run = session.runs.at(-1); if (run.status === status) return session; if (['failed', 'cancelled'].includes(run.status)) assert.fail(JSON.stringify(run)); await delay(10); }
    assert.fail('Synthetic Agent HTTP workflow did not reach ' + status);
  };
  return { call, settled, state, store, own, commerce };
}

test('retail-only HTTP hello quotes and settles actual planner and reply while direct unquoted text remains rejected', async t => {
  const f = await fixture(t);
  const rejected = await f.call('/creative/jobs', { tool: 'chat', prompt: '不能绕过报价', assetIds: [], settings: {} }, 409);
  assert.equal(rejected.code, 'CREDIT_QUOTE_REQUIRED'); assert.equal(f.state.providerPosts.length, 0); assert.equal(f.state.reserved.length, 0);
  const session = await f.call('/agent/sessions', { prompt: '你好', approvalMode: 'request', approvalScope: 'tools' }, 201);
  const done = await f.settled(session.id), run = done.runs[0];
  assert.equal(run.steps[0].task.text, '你好！有什么创作需要我帮忙？'); assert.equal(run.submitting, undefined);
  assert.equal(f.state.providerPosts.length, 2); assert.equal(f.state.quoted.length, 2); assert.equal(f.state.reserved.length, 2); assert.equal(f.state.settled.length, 2);
  for (const reservation of f.state.reserved) {
    assert.match(reservation.fingerprint, /^[a-f0-9]{64}$/); assert(f.state.quoted.some(item => item.fingerprint === reservation.fingerprint));
    const task = f.store.maps.creativeJobs.get(reservation.id); assert.equal(task.billing.status, 'settled'); assert.equal(task.providerCost.currency, 'CNY'); assert.equal(task.providerCost.modelId, 'deepseek-flash'); assert.equal(task.providerCost.maxOutputTokens, 256);
  }
  const balance = await f.call('/account/summary'); assert(balance.balance > 0 && balance.balance < 100); assert.equal(balance.currency, 'CNY');
});

test('retail-only HTTP Agent still pauses before media despite automatically quoting text', async t => {
  const f = await fixture(t, { mediaStep: true });
  const session = await f.call('/agent/sessions', { prompt: '先打招呼再生图', approvalMode: 'request', approvalScope: 'tools' }, 201);
  const pending = await f.settled(session.id, 'awaiting_tool_approval'), run = pending.runs[0];
  assert.equal(run.pendingToolApproval.tool, 'image'); assert.equal(run.pendingToolApproval.stepId, 'image'); assert.equal(run.pendingToolApproval.quote.credits, 3);
  assert.equal(f.state.providerPosts.length, 2); assert.equal(f.state.reserved.length, 2); assert.equal(run.steps[1].taskId, undefined);
  assert.equal([...f.store.maps.creativeJobs.values()].filter(task => task.tool === 'image').length, 0);
});

test('retail-only HTTP Agent without funds fails before text submission and does not leave ambiguous submission state', async t => {
  const f = await fixture(t, { funded: false });
  const session = await f.call('/agent/sessions', { prompt: '你好', approvalMode: 'request', approvalScope: 'tools' }, 201);
  let failed;
  for (let index = 0; index < 100; index++) { const current = await f.call('/agent/sessions/' + session.id); if (current.runs[0].status === 'failed') { failed = current.runs[0]; break; } await delay(10); }
  assert(failed); assert.equal(failed.errorCode, 'INSUFFICIENT_CREDITS'); assert.equal(failed.submitting, undefined);
  assert.equal(f.state.providerPosts.length, 0); assert.equal(f.state.reserved.length, 0); assert.equal(f.store.maps.creativeJobs.size, 0);
});
