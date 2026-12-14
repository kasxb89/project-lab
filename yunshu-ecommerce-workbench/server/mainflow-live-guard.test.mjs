import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMainflowLiveGuard, SELF_IMPOSED_LIMITS } from '../scripts/mainflow-live-guard.mjs';

const image = { baseUrl: 'https://image.invalid/v1', apiKey: 'private-image-credential' };
const video = { baseUrl: 'https://video.invalid/api/minimax', apiKey: 'private-video-credential' };
const imageBody = { model: 'gpt-image-2', n: 1, resolution: '1k', size: '1:1', response_format: 'url', prompt: 'private-prompt-content' };
const videoBody = { model: 'MiniMax-H3', duration: 4, resolution: '480p', ratio: '9:16', fast_mode: false, context_ir_enabled: false, content: [{ type: 'text', text: 'private-prompt-content' }] };
const textBody = { model: 'kimi-k2.6', max_tokens: 4096, stream: false, thinking: { type: 'disabled' }, messages: [{ role: 'user', content: 'private-prompt-content' }] };
const imageUrl = image.baseUrl + '/images/generations', videoUrl = video.baseUrl + '/v2/video_generation', textUrl = image.baseUrl + '/chat/completions';
const request = (body, key = image.apiKey) => ({ method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'yunshu-mainflow-guard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ledgerPath = join(directory, 'ledger.json');
  return { ledgerPath, read: async () => JSON.parse(await readFile(ledgerPath, 'utf8')), create: fetchImpl => createMainflowLiveGuard({ ledgerPath, image, video, fetchImpl }) };
}

test('各一次1K生图和4秒480p视频，六次Kimi；收费边界前占位且持久日志去敏', async t => {
  const env = await setup(t); let calls = 0;
  const guard = await env.create(async (_url, options) => {
    calls++; assert.equal((await env.read()).attempts.length, calls); assert.equal(options.redirect, 'error'); return new Response('{}');
  });
  await guard(imageUrl, request(imageBody)); await guard(videoUrl, request(videoBody, video.apiKey));
  for (let index = 0; index < 6; index++) {
    if (index === 0) await guard(new Request(textUrl, request(textBody)));
    else await guard(textUrl, request(textBody));
  }
  for (const [url, body, key] of [[imageUrl, imageBody, image.apiKey], [videoUrl, videoBody, video.apiKey], [textUrl, textBody, image.apiKey]]) await assert.rejects(guard(url, request(body, key)), { code: 'MAINFLOW_LIMIT_EXHAUSTED' });
  assert.equal(calls, 8);
  const ledger = await env.read(), raw = await readFile(env.ledgerPath, 'utf8');
  assert.deepEqual(ledger.selfImposedLimits, SELF_IMPOSED_LIMITS); assert.equal(ledger.monetaryBudgetCny, null);
  for (const secret of [image.apiKey, video.apiKey, 'private-prompt-content', 'Authorization', 'Bearer']) assert.ok(!raw.includes(secret));
  assert.equal((await stat(env.ledgerPath)).mode & 0o777, 0o600);
});

test('并发wrapper共用一个持久账本：图片只通过一次，Kimi只通过六次', async t => {
  const env = await setup(t); let calls = 0;
  const fake = async () => { calls++; return new Response('{}'); };
  const [first, second] = await Promise.all([env.create(fake), env.create(fake)]);
  const results = await Promise.allSettled(Array.from({ length: 30 }, (_, index) => (index % 2 ? first : second)(index < 10 ? imageUrl : textUrl, request(index < 10 ? imageBody : textBody))));
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 7); assert.equal(calls, 7);
  assert.ok(results.filter(item => item.status === 'rejected').every(item => item.reason.code === 'MAINFLOW_LIMIT_EXHAUSTED'));
  const ledger = await env.read(); assert.equal(ledger.attempts.filter(item => item.kind === 'image').length, 1); assert.equal(ledger.attempts.filter(item => item.kind === 'text').length, 6);
});

test('未知网络结果与确定HTTP失败均保留占位，重建guard不重置且查询只发GET', async t => {
  const env = await setup(t); let calls = 0;
  const first = await env.create(async () => { calls++; throw new DOMException('uncertain submission', 'TimeoutError'); });
  await assert.rejects(first(imageUrl, request(imageBody)), { name: 'TimeoutError' });
  const second = await env.create(async () => { calls++; return new Response('{}', { status: 422 }); });
  await assert.rejects(second(imageUrl, request(imageBody)), { code: 'MAINFLOW_LIMIT_EXHAUSTED' });
  assert.equal((await second(videoUrl, request(videoBody, video.apiKey))).status, 422);
  const third = await env.create(async (_url, options) => { calls++; assert.equal(options.method, 'GET'); return new Response('{}'); });
  await assert.rejects(third(videoUrl, request(videoBody, video.apiKey)), { code: 'MAINFLOW_LIMIT_EXHAUSTED' });
  await third(imageUrl + '/saved-task', { method: 'GET', headers: { Authorization: `Bearer ${image.apiKey}` } });
  assert.equal(calls, 3); assert.equal((await env.read()).attempts.length, 2);
});

test('错误模型、档位、时长、候选数、token和未知收费路径均在网络及占位前拒绝', async t => {
  const env = await setup(t); let calls = 0;
  const guard = await env.create(async () => { calls++; return new Response('{}'); });
  const cases = [
    [imageUrl, { ...imageBody, resolution: '2k' }], [imageUrl, { ...imageBody, n: 2 }], [imageUrl, { ...imageBody, model: 'other-image' }],
    [videoUrl, { ...videoBody, resolution: '768P' }, video.apiKey], [videoUrl, { ...videoBody, duration: 5 }, video.apiKey], [videoUrl, { ...videoBody, fast_mode: true }, video.apiKey], [videoUrl, { ...videoBody, context_ir_enabled: true }, video.apiKey],
    [textUrl, { ...textBody, max_tokens: 4097 }], [textUrl, { ...textBody, stream: true }], [textUrl, { ...textBody, model: 'other-text' }], [textUrl, { ...textBody, n: 2 }], [textUrl, { ...textBody, max_completion_tokens: 9999 }], [textUrl, { ...textBody, thinking: { type: 'enabled' } }],
    [image.baseUrl + '/images/edits', imageBody], [image.baseUrl + '/videos/generations', videoBody], [videoUrl + '?replay=1', videoBody, video.apiKey],
  ];
  for (const [url, body, key = image.apiKey] of cases) await assert.rejects(guard(url, request(body, key)), { code: 'MAINFLOW_REQUEST_DENIED' });
  assert.equal(calls, 0); assert.equal((await env.read()).attempts.length, 0);
});

test('Authorization只发对应服务；拒绝外域、错服务Key和重定向泄漏，本地声音与匿名CDN可用', async t => {
  const env = await setup(t); const calls = [];
  const guard = await env.create(async (url, options) => { calls.push({ url: String(url), options }); return new Response('{}'); });
  for (const [url, options] of [
    ['https://foreign.invalid/v1/chat/completions', request(textBody)],
    ['https://foreign.invalid/output.png', { headers: { Authorization: `Bearer ${image.apiKey}` } }],
    ['https://foreign.invalid/output.png?key=' + image.apiKey, { method: 'GET' }],
    [videoUrl, request(videoBody)], [imageUrl, request(imageBody, video.apiKey)],
    ['https://image.invalid/other/task', { headers: { Authorization: `Bearer ${image.apiKey}` } }],
    ['http://127.0.0.1:4191/health', { headers: { Authorization: `Bearer ${image.apiKey}` } }],
    ['https://foreign.invalid/v1/paid', { method: 'POST', body: '{}' }],
    ['http://127.0.0.1:4192/health', { headers: { Authorization: 'Bearer local-voice-only' } }],
  ]) await assert.rejects(guard(url, options), MainflowDenied);
  await guard(imageUrl + '/saved-task', { method: 'GET', headers: { Authorization: `Bearer ${image.apiKey}` }, redirect: 'follow' });
  await guard('https://cdn.invalid/output.png', { method: 'GET' });
  await guard('http://127.0.0.1:4191/v1/speech', { method: 'POST', headers: { Authorization: 'Bearer local-voice-only' }, body: '{}' });
  assert.equal(calls.length, 3); assert.equal(calls[0].options.redirect, 'error'); assert.equal(calls[2].options.redirect, 'error');
  assert.equal((await env.read()).attempts.length, 0);
});
function MainflowDenied(error) { return error.name === 'MainflowLiveGuardError'; }

test('免费上传也限次数且不占生成名额，multipart与单项大小先校验', async t => {
  const env = await setup(t); let calls = 0;
  const guard = await env.create(async () => { calls++; return new Response('{}'); });
  const upload = (kind, valid = true) => { const body = new FormData(); body.append('file', new Blob(['fixture'], { type: kind === 'image' ? 'image/png' : 'video/mp4' }), 'private-name'); if (kind === 'video') body.append('purpose', valid ? 'video_generation_input' : 'other-purpose'); return { method: 'POST', headers: { Authorization: `Bearer ${kind === 'image' ? image.apiKey : video.apiKey}` }, body }; };
  await assert.rejects(guard(video.baseUrl + '/v1/files/upload', upload('video', false)), { code: 'MAINFLOW_REQUEST_DENIED' });
  for (let index = 0; index < 14; index++) await guard(image.baseUrl + '/uploads/images', upload('image'));
  for (let index = 0; index < 6; index++) await guard(video.baseUrl + '/v1/files/upload', upload('video'));
  await assert.rejects(guard(image.baseUrl + '/uploads/images', upload('image')), { code: 'MAINFLOW_LIMIT_EXHAUSTED' });
  await assert.rejects(guard(video.baseUrl + '/v1/files/upload', upload('video')), { code: 'MAINFLOW_LIMIT_EXHAUSTED' });
  await guard(imageUrl, request(imageBody)); assert.equal(calls, 21);
  assert.ok(!(await readFile(env.ledgerPath, 'utf8')).includes('private-name'));
});

test('预先取消不占位，损坏账本和缺失运行中账本不静默重置或发送', async t => {
  const env = await setup(t); let calls = 0;
  const guard = await env.create(async () => { calls++; return new Response('{}'); });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(guard(imageUrl, { ...request(imageBody), signal: controller.signal }), { name: 'AbortError' });
  assert.equal((await env.read()).attempts.length, 0);
  await writeFile(env.ledgerPath, '{broken');
  await assert.rejects(guard(imageUrl, request(imageBody)), { code: 'MAINFLOW_LEDGER_STORAGE' });
  await assert.rejects(env.create(async () => new Response('{}')), { code: 'MAINFLOW_LEDGER_STORAGE' });
  await rm(env.ledgerPath);
  await assert.rejects(guard(imageUrl, request(imageBody)), { code: 'MAINFLOW_LEDGER_STORAGE' });
  assert.equal(calls, 0);
});
