import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSmokeBudgetFetch } from './smoke-budget.mjs';

const imageUrl = 'https://image.invalid/v1/images/generations';
const videoUrl = 'https://video.invalid/api/minimax/v2/video_generation';
const imageBody = { model: 'gpt-image-2', n: 1, resolution: '2k', prompt: 'private-test-prompt' };
const videoBody = { model: 'MiniMax-H3', duration: 4, resolution: '768P', fast_mode: false, context_ir_enabled: false };
const request = body => ({ method: 'POST', headers: { Authorization: 'Bearer never-save-test-secret', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function setup(t, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'reframe-smoke-budget-test-'));
  const planPath = join(directory, 'plan.json');
  const plan = { pricingApproved: true, authorizedBudgetCny: 5, approvedMaxTotalCny: 4.9, paidImageRequests: 0, paidVideoRequests: 0, ...overrides };
  await writeFile(planPath, JSON.stringify(plan), { mode: 0o600 });
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { planPath, read: async () => JSON.parse(await readFile(planPath, 'utf8')) };
}

test('获批的一图一视频：发送前保存计数与私有 ledger，不保存凭据或请求内容', async t => {
  const env = await setup(t); const sent = [];
  const wrapped = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: async (url, options) => {
    const ledger = await env.read();
    assert.equal(ledger[String(url).includes('/images/') ? 'paidImageRequests' : 'paidVideoRequests'], 1);
    sent.push({ url, options }); return new Response('{}');
  } });
  await wrapped(imageUrl, request(imageBody)); await wrapped(videoUrl, request(videoBody));
  const plan = await env.read(); assert.equal(plan.paidImageRequests, 1); assert.equal(plan.paidVideoRequests, 1);
  assert.equal(plan.attempts.length, 2); assert.deepEqual(plan.attempts.map(attempt => attempt.kind), ['image', 'video']);
  plan.attempts.forEach(attempt => { assert.ok(Number.isFinite(Date.parse(attempt.createdAt))); assert.deepEqual(Object.keys(attempt).sort(), ['createdAt', 'endpoint', 'kind']); });
  const contents = await readFile(env.planPath, 'utf8');
  assert.ok(!contents.includes('never-save-test-secret')); assert.ok(!contents.includes('private-test-prompt')); assert.ok(!contents.includes('Authorization'));
  assert.equal((await stat(env.planPath)).mode & 0o777, 0o600); assert.equal(sent.length, 2);
  await assert.rejects(wrapped(imageUrl, request(imageBody)), { code: 'SMOKE_BUDGET_EXHAUSTED' });
  await assert.rejects(wrapped(videoUrl, request(videoBody)), { code: 'SMOKE_BUDGET_EXHAUSTED' }); assert.equal(sent.length, 2);
});

test('并发和重复 wrapper：同种收费 POST 只发送一次', async t => {
  const env = await setup(t); let sent = 0;
  const fakeFetch = async () => { sent++; return new Response('{}'); };
  const first = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  const second = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: fakeFetch });
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => (index % 2 ? first : second)(imageUrl, request(imageBody))));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1); assert.equal(sent, 1);
  assert.equal((await env.read()).paidImageRequests, 1);
  results.filter(result => result.status === 'rejected').forEach(result => assert.equal(result.reason.code, 'SMOKE_BUDGET_EXHAUSTED'));
});

test('网络失败或超时不退额度，重启拒绝同种请求且允许未占用的视频', async t => {
  const env = await setup(t); let attempts = 0;
  const first = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { attempts++; throw new DOMException('uncertain upstream creation', 'TimeoutError'); } });
  await assert.rejects(first(imageUrl, request(imageBody)), { name: 'TimeoutError' }); assert.equal((await env.read()).paidImageRequests, 1);
  const resumed = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { attempts++; return new Response('{}'); } });
  await assert.rejects(resumed(imageUrl, request(imageBody)), { code: 'SMOKE_BUDGET_EXHAUSTED' }); assert.equal(attempts, 1);
  await resumed(videoUrl, request(videoBody)); assert.equal(attempts, 2); assert.equal((await env.read()).paidVideoRequests, 1);
  await assert.rejects(resumed(videoUrl, request(videoBody)), { code: 'SMOKE_BUDGET_EXHAUSTED' });
});

test('上传、查询与下载透传，即使收费次数已用完', async t => {
  const env = await setup(t, { paidImageRequests: 1, paidVideoRequests: 1 }); const calls = [];
  const wrapped = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: async (url, options) => { calls.push({ url, options }); return new Response('{}'); } });
  const form = new FormData(); form.append('file', new Blob(['fixture']), 'fixture.png');
  const requests = [
    ['https://image.invalid/v1/uploads/images', { method: 'POST', body: form }],
    [imageUrl + '/existing-task', { method: 'GET' }],
    ['https://video.invalid/api/minimax/v2/query/video_generation/existing-task', {}],
    ['https://results.invalid/output.mp4', {}],
  ];
  for (const [url, options] of requests) await wrapped(url, options);
  assert.equal(calls.length, 4); assert.equal(calls[0].options.body, form);
  assert.equal((await env.read()).attempts, undefined);
});

test('价格未批准、预算超授权或批准金额超预算时禁止初始化', async t => {
  for (const invalid of [{ pricingApproved: false }, { approvedMaxTotalCny: 5.01 }, { authorizedBudgetCny: 6 }, { approvedMaxTotalCny: -1 }, { authorizedBudgetCny: '5' }]) {
    const env = await setup(t, invalid); let sent = 0;
    await assert.rejects(createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; } }), { code: 'SMOKE_BUDGET_NOT_APPROVED' });
    assert.equal(sent, 0);
  }
});

test('价格可撤销；不匹配的一图或四秒视频参数不占用且不发送', async t => {
  const env = await setup(t); let sent = 0;
  const wrapped = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const invalidRequests = [
    [imageUrl, { ...imageBody, n: 2 }], [imageUrl, { ...imageBody, resolution: '4k' }], [imageUrl, { ...imageBody, model: 'other-model' }],
    [videoUrl, { ...videoBody, duration: 5 }], [videoUrl, { ...videoBody, model: 'other-model' }],
    [videoUrl, { ...videoBody, resolution: '2K' }], [videoUrl, { ...videoBody, resolution: '1080p' }],
    [videoUrl, { ...videoBody, fast_mode: true }], [videoUrl, { ...videoBody, context_ir_enabled: true }],
  ];
  for (const [url, body] of invalidRequests) await assert.rejects(wrapped(url, request(body)), { code: 'SMOKE_BUDGET_INVALID_REQUEST' });
  await assert.rejects(wrapped(imageUrl, { method: 'POST', body: '{' }), { code: 'SMOKE_BUDGET_INVALID_REQUEST' });
  assert.equal(sent, 0); assert.equal((await env.read()).paidImageRequests, 0); assert.equal((await env.read()).paidVideoRequests, 0);
  const plan = await env.read(); await writeFile(env.planPath, JSON.stringify({ ...plan, pricingApproved: false }));
  await assert.rejects(wrapped(imageUrl, request(imageBody)), { code: 'SMOKE_BUDGET_NOT_APPROVED' }); assert.equal(sent, 0);
});

test('存储失败或预先取消不发送收费请求；Request 对象也遵守护栏', async t => {
  const env = await setup(t); let sent = 0;
  const wrapped = await createSmokeBudgetFetch({ planPath: env.planPath, fetchImpl: async () => { sent++; return new Response('{}'); } });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(wrapped(imageUrl, { ...request(imageBody), signal: controller.signal }), { name: 'AbortError' });
  assert.equal((await env.read()).paidImageRequests, 0); assert.equal(sent, 0);
  await wrapped(new Request(imageUrl, request(imageBody))); assert.equal(sent, 1);
  await rm(env.planPath); await assert.rejects(wrapped(videoUrl, request(videoBody)), { code: 'SMOKE_BUDGET_STORAGE' }); assert.equal(sent, 1);
});
