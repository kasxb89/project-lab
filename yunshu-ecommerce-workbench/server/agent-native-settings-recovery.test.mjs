import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { withOwner } from './tenant-context.mjs';

const OWNER = 'native-settings-alice';
const TOKEN = 'native-settings-fixture-session-token-only';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const USER_PROMPT = '你能帮我做什么，生成一张图，耳机电商图';
// The keys and values reproduce the reported planner output. All IDs, task
// records, credentials, prices, network responses and image bytes are synthetic.
const RAW_PLAN = {
  summary: '先说明能力，再生成耳机电商图',
  steps: [
    { id: 'explain', title: '说明可提供的帮助', tool: 'text', prompt: '简洁说明创作能力，不声称图片已经生成。', assetIds: [], dependsOn: [], settings: {} },
    { id: 'earphones', title: '生成耳机电商图', tool: 'image', prompt: '无线耳机电商主图，白色背景，清晰展示产品。', assetIds: [], dependsOn: ['explain'], settings: { modelId: 'ycapi-gpt-image-2', aspect_ratio: '1:1', resolution: '2K', quality: 'high', count: 1, mode: 'text-to-image', output_format: 'png' } },
  ],
};

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-agent-native-recovery-'));
  const state = { cost: .2, text: [], quotes: [], invokes: [], polls: [], downloads: [] };
  const config = {
    textKey: 'synthetic-native-recovery-text-key', textBaseUrl: 'https://api.deepseek.com', textModel: 'deepseek-flash',
    ycapi: { enabled: true, apiKey: 'synthetic-native-recovery-image-key', baseUrl: 'https://native-settings-provider.invalid', pollMs: 1, timeoutMs: 1000, maxWaitMs: 2000 },
    commerce: { billing: { enabled: false, creditsPerCny: 1000, prices: [] } },
  };
  // Every provider transport is intercepted. No path ever delegates to fetch.
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(address), body = options.body === undefined ? undefined : JSON.parse(options.body);
    if (url.hostname === 'api.deepseek.com') {
      assert.equal(url.pathname, '/chat/completions');
      assert.equal(options.method, 'POST');
      assert(!body.messages.some(message => typeof message.content === 'string' && message.content.startsWith('你是创作工作流规划器。')), 'a succeeded original planner must never be requested again');
      state.text.push(body);
      return Response.json({ model: 'deepseek-flash', usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 }, choices: [{ finish_reason: 'stop', message: { content: '可以帮你整理文案、编排镜头，并在确认报价后生成商品图。' } }] });
    }
    assert.equal(url.hostname, 'native-settings-provider.invalid', 'all unrecognized or external provider hosts are forbidden');
    if (url.pathname === '/v1/pricing-estimate') {
      assert.equal(options.method, 'POST'); state.quotes.push(body);
      return Response.json({ effective_total_rmb: state.cost, required_freeze_rmb: state.cost, billing_mode: 'fixed_amount', price_basis: { billing_unit: 'per_call' }, channels: [{ lane: 'gpt-image-2@NATIVE:earphones', is_delivery_head: true }] });
    }
    if (url.pathname === '/api/v1/model-runtime/invoke') {
      assert.equal(options.method, 'POST'); state.invokes.push(body);
      return Response.json({ task_id: 'synthetic_earphones_task', status: 'pending' });
    }
    if (url.pathname === '/api/v1/model-runtime/tasks/synthetic_earphones_task') {
      assert.equal(options.method, 'GET'); state.polls.push(url.pathname);
      return Response.json({ task_id: 'synthetic_earphones_task', status: 'completed', is_final: true, output_url: 'https://native-settings-artifact.invalid/earphones.png', billing: { actual_cost_rmb: state.cost } });
    }
    assert.fail('unrecognized provider transport is forbidden: ' + url.pathname);
  };
  const mediaFiles = {
    async ready() {},
    async download(address, kind) { assert.equal(kind, 'image'); assert.equal(address, 'https://native-settings-artifact.invalid/earphones.png'); state.downloads.push(address); return { bytes: PNG, name: crypto.randomUUID() + '.png', url: '/unused-fixture-only', width: 1, height: 1 }; },
  };
  let app;
  const boot = async () => { app = await createApp({ dataDir, providerMode: 'live', providerConfig: config, fetchImpl, mediaFiles, ossArtifactBridge: null, sessionConfig: { tokens: [{ ownerId: OWNER, token: TOKEN }], secret: 'native-settings-fixture-session-secret-at-least-32' } }); await app.listen(0); };
  await boot();
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const api = async (path, { body, expected = 200 } = {}) => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api' + path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + TOKEN, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json(); assert.equal(response.status, expected, JSON.stringify(value)); return value;
  };
  const until = async (sessionId, status) => {
    for (let attempt = 0; attempt < 200; attempt++) { const value = await api('/agent/sessions/' + sessionId), run = value.runs.at(-1); if (run.status === status) return value; if (run.status === 'failed') assert.fail(run.errorCode + ': ' + run.error); await delay(5); }
    assert.fail('controlled Agent did not reach ' + status);
  };
  const seedFailedPlanner = async () => {
    // Create through the actual HTTP route but leave planning unapproved. This
    // obtains the real private model binding without running any text task.
    const created = await api('/agent/sessions', { body: { prompt: USER_PROMPT, approvalMode: 'request', preferences: {} }, expected: 201 });
    const plannerId = crypto.randomUUID(), rawText = JSON.stringify(RAW_PLAN), now = new Date().toISOString();
    await withOwner(OWNER, async () => {
      const record = app.store.records.get(created.id), run = record.data.runs[0];
      Object.assign(run, { approvalMode: 'request', approvalScope: 'tools', planApproved: true, status: 'failed', plannerTaskId: plannerId, error: '工具设置包含不支持的字段', errorCode: 'AGENT_PLAN_INVALID' });
      app.store.creativeJobs.set(plannerId, { id: plannerId, tool: 'chat', prompt: '合成的已完成规划任务', assetIds: [], settings: { visualOnly: false }, mode: 'live', status: 'succeeded', progress: 100, stage: '已完成', text: rawText, outputs: [], createdAt: now, updatedAt: now, agentRunId: run.id, agentSessionId: record.id });
      await app.store.persist();
    });
    await app.close(); app = undefined; await boot();
    const restored = await api('/agent/sessions/' + created.id);
    assert.equal(restored.runs[0].status, 'failed'); assert.equal(restored.runs[0].planner.id, plannerId); assert.equal(restored.runs[0].planner.text, rawText);
    assert.equal(state.text.length, 0); assert.equal(state.invokes.length, 0); assert.equal(state.quotes.length, 0);
    return { sessionId: created.id, runId: restored.runs[0].id, plannerId, rawText };
  };
  return { state, api, until, seedFailedPlanner, get app() { return app; } };
}

test('actual HTTP recovery reuses the succeeded flat-native planner, gets fresh exact YCAPI quote, and never creates an image before explicit matching-price approval', async t => {
  const f = await fixture(t), old = await f.seedFailedPlanner(), path = '/agent/sessions/' + old.sessionId;
  await f.api(path + '/resume', { body: { runId: old.runId }, expected: 409 });
  assert.equal(f.state.text.length, 0); assert.equal(f.state.quotes.length, 0); assert.equal(f.state.invokes.length, 0);
  await f.api(path + '/resume', { body: { runId: old.runId, allowNewSubmissions: true }, expected: 202 });
  let current = await f.until(old.sessionId, 'awaiting_tool_approval'), run = current.runs[0], pending = run.pendingToolApproval;
  assert.equal(run.planner.id, old.plannerId); assert.equal(run.planner.text, old.rawText, 'the completed original JSON is preserved rather than silently rewritten');
  assert.equal(f.state.text.length, 1, 'only the actual explanatory text step executes, not the planner');
  assert.equal(f.state.invokes.length, 0); assert.equal(f.state.downloads.length, 0); assert.equal(pending.modelId, 'ycapi-gpt-image-2'); assert.equal(pending.quote.pricing.totalRmb, .3); assert.equal(pending.quote.requiresConfirmation, true);
  const canonical = pending.settings.providerParams;
  assert.deepEqual(canonical, { aspect_ratio: '1:1', count: 1, mode: 'text-to-image', output_format: 'png', quality: 'high', resolution: '2K' });
  assert.equal(pending.settings.mode, undefined); assert.equal(pending.settings.aspect_ratio, undefined); assert.equal(pending.settings.output_format, undefined);
  assert.equal(f.state.quotes.at(-1).model, 'gpt-image-2'); assert.deepEqual(f.state.quotes.at(-1).params, { ...canonical, prompt: f.state.quotes.at(-1).params.prompt });
  assert.match(f.state.quotes.at(-1).params.prompt, /无线耳机电商主图/); assert.match(f.state.quotes.at(-1).params.prompt, /可以帮你整理文案/);
  const approval = { runId: old.runId, stage: 'tool', stepId: pending.stepId, quoteFingerprint: pending.quoteFingerprint };
  await f.api(path + '/approve', { body: { ...approval, quoteFingerprint: '0'.repeat(64) }, expected: 409 }); assert.equal(f.state.invokes.length, 0);
  f.state.cost = .25;
  const changed = await f.api(path + '/approve', { body: approval, expected: 409 }); assert.equal(changed.code, 'AGENT_TOOL_QUOTE_CHANGED'); assert.equal(f.state.invokes.length, 0);
  current = await f.api(path); run = current.runs[0]; pending = run.pendingToolApproval;
  assert.equal(pending.quote.pricing.totalRmb, .35); assert.notEqual(pending.quoteFingerprint, approval.quoteFingerprint);
  await f.api(path + '/approve', { body: { ...approval, quoteFingerprint: pending.quoteFingerprint }, expected: 202 });
  const completed = await f.until(old.sessionId, 'succeeded'); assert.equal(f.state.invokes.length, 1); assert.equal(f.state.text.length, 1);
  assert.deepEqual(f.state.invokes[0].params, f.state.quotes.at(-1).params, 'the real quote and generation adapter receive the same native parameters and dependency text');
  assert.equal(f.state.invokes[0].model_id, 'gpt-image-2'); assert.equal(f.state.invokes[0].lane_id, 'gpt-image-2@NATIVE:earphones');
  assert.equal(completed.runs[0].planner.id, old.plannerId); assert.equal(completed.runs[0].steps[1].task.outputs.length, 1); assert.equal(f.state.downloads.length, 1);
  await f.api(path + '/approve', { body: { ...approval, quoteFingerprint: pending.quoteFingerprint }, expected: 409 }); assert.equal(f.state.invokes.length, 1);
});
