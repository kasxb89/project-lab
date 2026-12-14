// Every external request is intercepted. Only the application under test uses
// real HTTP, on a temporary loopback port and a newly-created temporary Store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { IMAGE_SET_MODULES } from './creative-tools.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
import { withOwner } from './tenant-context.mjs';

const run = promisify(execFile), timeout = 30_000;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const usage = { prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80, completion_tokens: 50, total_tokens: 150 };
const response = (value, status = 200) => Response.json(value, { status });
const rounded = value => Math.round(value * 100) / 100;
const ordinaryInput = asset => ({ tool: 'chat', prompt: '请根据真实参考素材给出简短建议，不虚构细节。', assetIds: [asset.id], settings: { duration: 4, audio: false, language: '中文' } });
const directorPlan = asset => ({ title: '商品展示', summary: '展示实际商品', audioAssetIds: [], scenes: [{ start: 0, end: 4, title: '商品', description: '实际商品置于桌面', camera: '固定镜头', prompt: 'Show the referenced product on a table.', dialogue: '', assetIds: [asset.id] }], notes: [] });
const imagePlan = () => ({ productName: '实际商品', productDescription: '参考中的商品', sellingPoints: ['仅采用已确认事实'], audience: '普通用户', visualStyle: '自然光', identityConstraints: '保留实际外观', modules: IMAGE_SET_MODULES.map(name => ({ name, prompt: '保持真实商品，在自然光下展示。' })) });

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-multimodal-http-')), ffmpeg = await findFfmpeg();
  const card = 'ISOLATED-MULTIMODAL-' + randomUUID().toUpperCase();
  const state = { modelPosts: [], asrPosts: [], deliveries: [], outcome: 'success', content: '依据真实参考，保持主体外观与自然光。' };
  const fetchImpl = async (address, init = {}) => {
    const url = new URL(String(address));
    if (url.origin === 'https://otp-fixture.invalid' && url.pathname === '/send') { state.deliveries.push(JSON.parse(init.body)); return response({ ok: true }); }
    if (url.origin === 'https://api.weixin.qq.com' && url.pathname === '/sns/jscode2session') return response({ openid: (url.searchParams.get('js_code').startsWith('other') ? 'other' : 'shared').padEnd(28, '_'), session_key: 'controlled-test-only-session-key' });
    if (url.origin === 'http://127.0.0.1:4191' && url.pathname === '/v1/transcriptions') {
      assert.equal(init.method, 'POST'); const body = JSON.parse(init.body);
      assert.equal(Buffer.from(body.audio.data, 'base64').toString('ascii', 0, 4), 'RIFF'); state.asrPosts.push(body);
      return response({ provider: 'whisper-local', model: 'fixture-whisper-local', duration: 1, text: '本地参考视频实际口播', language: 'zh', segments: [{ start: 0, end: 1, text: '本地参考视频实际口播' }] });
    }
    assert.equal(url.origin, 'https://api.deepseek.com', '禁止任何未拦截的外部模型/身份/声音请求');
    assert.equal(url.pathname, '/v1/chat/completions'); assert.equal(init.method, 'POST');
    const body = JSON.parse(init.body); assert.equal(body.model, 'deepseek-flash'); assert.equal(body.stream, true); assert.deepEqual(body.stream_options, { include_usage: true });
    state.modelPosts.push({ raw: init.body, body });
    if (state.outcome === 'network') throw new Error('controlled response loss');
    if (state.outcome === 'http-usage') return response({ model: 'deepseek-flash', error: { message: 'private provider detail must not be copied' }, usage }, 429);
    return response({ model: 'deepseek-flash', ...(state.outcome === 'missing-usage' ? {} : { usage }), choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: typeof state.content === 'string' ? state.content : JSON.stringify(state.content) } }] });
  };
  const options = { dataDir, providerMode: 'live', stepMs: 0, taskConcurrency: 2, identityRequired: true, ossArtifactBridge: null, fetchImpl,
    identityConfig: { secret: 'fixture-' + randomUUID() + randomUUID(), secureCookie: false, otpBridge: { url: 'https://otp-fixture.invalid/send', apiKey: 'fixture-only-otp-key' }, wechat: { appId: 'wx0123456789abcdef', appSecret: '0123456789abcdef0123456789abcdef' } },
    providerConfig: { textBaseUrl: 'https://api.deepseek.com/v1', textKey: 'fixture-only-text-key', textModel: 'deepseek-flash', analysisBaseUrl: 'https://api.deepseek.com/v1', analysisKey: 'fixture-only-analysis-key', analysisModel: 'deepseek-flash', analysisMaxOutputTokens: 512, textTimeoutMs: 5000, analysisTimeoutMs: 5000,
      speechProvider: 'local-http', speechBaseUrl: 'http://127.0.0.1:4191', speechKey: 'fixture-only-speech-key', speechTimeoutMs: 5000, ffmpegPath: ffmpeg,
      commerce: { billing: { enabled: true, creditsPerCny: 1000, prices: [] }, redeemCodes: [{ id: 'isolated-multimodal-card', codeHash: createHash('sha256').update(card).digest('hex'), credits: 1000, days: 1 }] } } };
  let app, base;
  const start = async () => { app = await createApp(options); base = 'http://127.0.0.1:' + (await app.listen(0)).port; };
  await start(); t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, token, status = 200 } = {}) => {
    const result = await fetch(base + '/api' + path, { method, signal: AbortSignal.timeout(15_000), headers: { ...(token ? { Authorization: 'Bearer ' + token, 'x-client-source': 'forged' } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await result.json(); assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(value)}`); return value;
  };
  const sent = await call('/auth/code', { method: 'POST', body: { channel: 'email', destination: 'multimodal-fixture@example.test' } });
  const web = await call('/auth/verify', { method: 'POST', body: { challengeId: sent.challengeId, code: state.deliveries.at(-1).code, agreementAccepted: true, sessionType: 'bearer' } });
  await call('/auth/wechat/link', { method: 'POST', token: web.token, body: { code: 'shared-link', agreementAccepted: true } });
  const miniapp = await call('/auth/wechat/login', { method: 'POST', body: { code: 'shared-login', agreementAccepted: true } });
  assert.equal(web.ownerId, miniapp.ownerId);
  const upload = async (token = web.token, { bytes = png, mime = 'image/png', kind = 'product', name = 'actual-reference.png' } = {}) => {
    const form = new FormData(); form.set('kind', kind); form.set('file', new Blob([bytes], { type: mime }), name); if (mime.startsWith('video/')) form.set('metadata', JSON.stringify({ duration: 1 }));
    const result = await fetch(base + '/api/assets', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form, signal: AbortSignal.timeout(15_000) });
    const value = await result.json(); assert.equal(result.status, 201, JSON.stringify(value)); return value;
  };
  const quote = (body, token = web.token) => call('/creative/quote', { method: 'POST', body, token });
  const submit = (body, price, token = web.token, status = 202) => call('/creative/jobs', { method: 'POST', token, status, body: { ...body, quoteFingerprint: price.fingerprint } });
  const wait = async (id, token = web.token) => { const end = Date.now() + 15_000; while (Date.now() < end) { const task = await call('/creative/jobs/' + id, { token }); if (!['queued', 'running'].includes(task.status)) return task; await delay(10); } assert.fail('受控多模态任务没有在15秒内结束'); };
  const privateBody = async ownerId => { const records = [...app.store.maps.records.values()].filter(record => record.type === 'text-input-snapshot' && record.ownerId === ownerId); assert.equal(records.length, 1); return readFile(join(dataDir, 'text-inputs', records[0].id + '.json'), 'utf8'); };
  return { dataDir, ffmpeg, state, options, web, miniapp, call, upload, quote, submit, wait, privateBody, get app() { return app; }, summary: token => call('/account/summary', { token: token || web.token }),
    fund: () => call('/account/redeem', { method: 'POST', token: web.token, body: { code: card } }),
    async restart() { await app.close(); await start(); } };
}

function settled(job, quote) {
  assert.equal(job.billing.status, 'settled'); assert.equal(job.billing.pricing.kind, 'text'); assert.equal(job.billing.pricing.currency, 'CNY'); assert.equal(job.billing.pricing.markupRmb, 0);
  assert.equal(job.billing.pricing.estimated, false); assert.deepEqual(job.billing.pricing.actualUsage, usage);
  assert.ok([0.29, 0.57].includes(job.billing.actualCredits)); assert.ok(job.billing.actualCredits < quote.credits);
  assert.doesNotMatch(JSON.stringify(job), /data:image|fixture-only-(?:text|analysis|speech)-key|text-inputs\/|bindingFingerprint|textPreparation|private provider detail/);
}

test('HTTP共享OTP/微信owner：附图chat按两端来源原价扣分，空余额402且其他owner隔离', { timeout }, async t => {
  const env = await fixture(t), image = await env.upload(), input = ordinaryInput(image);
  const empty = await env.quote(input); assert.equal(empty.sufficientBalance, false); assert.equal(empty.pricing.inputMode, 'prepared-media');
  assert.equal((await env.submit(input, empty, env.web.token, 402)).code, 'INSUFFICIENT_CREDITS'); assert.equal(env.state.modelPosts.length, 0);
  await env.fund(); assert.equal((await env.summary(env.miniapp.token)).balance, 1000); assert.equal((await env.summary()).paymentConfigured, false);
  const webQuote = await env.quote(input), exactBody = await env.privateBody(env.web.ownerId);
  assert.equal(webQuote.clientSource, 'web'); assert.equal((await env.submit(input, webQuote, env.miniapp.token, 409)).code, 'CREDIT_QUOTE_CHANGED'); assert.equal(env.state.modelPosts.length, 0);
  const webJob = await env.wait((await env.submit(input, webQuote)).id); assert.equal(webJob.status, 'succeeded', webJob.error); settled(webJob, webQuote); assert.equal(env.state.modelPosts[0].raw, exactBody);
  const miniQuote = await env.quote(input, env.miniapp.token); assert.equal(miniQuote.clientSource, 'miniapp');
  const miniJob = await env.wait((await env.submit(input, miniQuote, env.miniapp.token)).id, env.miniapp.token); settled(miniJob, miniQuote);
  const summary = await env.summary(); assert.equal(summary.balance, rounded(1000 - webJob.billing.actualCredits - miniJob.billing.actualCredits));
  assert.equal(summary.sourceTotals.web.netConsumedCredits, webJob.billing.actualCredits); assert.equal(summary.sourceTotals.miniapp.netConsumedCredits, miniJob.billing.actualCredits); assert.equal(summary.sourceTotals.unknown.netConsumedCredits, 0);
  assert.equal(summary.sourceTotals.web.refundedCredits, rounded(webQuote.credits - webJob.billing.actualCredits));
  const other = await env.call('/auth/wechat/login', { method: 'POST', body: { code: 'other-login', agreementAccepted: true } }); assert.notEqual(other.ownerId, env.web.ownerId);
  await env.call('/creative/jobs/' + webJob.id, { token: other.token, status: 404 }); await env.call('/creative/quote', { token: other.token, method: 'POST', body: input, status: 400 }); assert.equal((await env.summary(other.token)).balance, 0);
  await env.restart(); assert.equal((await env.summary()).balance, summary.balance); assert.equal((await env.summary(env.miniapp.token)).balance, summary.balance);
  await env.call('/creative/jobs/' + webJob.id, { token: env.web.token }); assert.equal(env.state.modelPosts.length, 2);
});

test('HTTP附图编导与image-plan：合法结构化JSON只请求一次并按真实tokens结算', { timeout }, async t => {
  const env = await fixture(t), image = await env.upload(); await env.fund(); let total = 0;
  for (const tool of ['director', 'image-plan']) {
    env.state.content = tool === 'director' ? directorPlan(image) : imagePlan();
    const input = { ...ordinaryInput(image), tool }, price = await env.quote(input), before = env.state.modelPosts.length;
    const job = await env.wait((await env.submit(input, price)).id); assert.equal(job.status, 'succeeded', job.error); settled(job, price);
    assert.equal(env.state.modelPosts.length, before + 1); assert.deepEqual(env.state.modelPosts.at(-1).body.response_format, { type: 'json_object' });
    if (tool === 'director') { assert.equal(job.metadata.director.scenes[0].end, 4); assert.deepEqual(job.metadata.director.scenes[0].assetIds, [image.id]); }
    else assert.equal(job.metadata.imagePlan.modules.length, 9);
    total += job.billing.actualCredits;
  }
  assert.equal((await env.summary()).balance, rounded(1000 - total)); assert.equal(env.state.asrPosts.length, 0);
});

test('HTTP视频采样与本地ASR：并发/重复报价只转写一次，提交与冻结正文逐字节相同', { timeout }, async t => {
  const env = await fixture(t); await env.fund(); const videoPath = join(env.dataDir, 'controlled-reference.mp4');
  await run(env.ffmpeg, ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=12:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mp4', '-shortest', videoPath], { timeout: 10_000 });
  const video = await env.upload(env.miniapp.token, { bytes: await readFile(videoPath), mime: 'video/mp4', kind: 'reference', name: 'actual-video.mp4' }), input = ordinaryInput(video);
  const quotes = await Promise.all([env.quote(input, env.miniapp.token), env.quote(input, env.miniapp.token)]);
  assert.equal(quotes[0].fingerprint, quotes[1].fingerprint); assert.equal(env.state.asrPosts.length, 1); assert.equal(env.state.modelPosts.length, 0);
  const exact = await env.privateBody(env.web.ownerId); assert.match(exact, /本地参考视频实际口播/); assert.match(exact, /data:image\/jpeg;base64,/);
  const repeated = await env.quote(input, env.miniapp.token); assert.equal(repeated.fingerprint, quotes[0].fingerprint); assert.equal(env.state.asrPosts.length, 1);
  const job = await env.wait((await env.submit(input, repeated, env.miniapp.token)).id, env.miniapp.token); assert.equal(job.status, 'succeeded', job.error); settled(job, repeated);
  assert.equal(env.state.modelPosts[0].raw, exact); assert.equal(env.state.asrPosts.length, 1); assert.equal(job.metadata.videos, 1); assert.equal(job.metadata.audioTranscribed, true);
  assert.equal(job.metadata.transcripts[0].provider, 'whisper-local'); assert.equal(job.metadata.transcripts[0].model, 'fixture-whisper-local');
  assert.equal((await env.summary()).sourceTotals.miniapp.netConsumedCredits, job.billing.actualCredits);
});

test('HTTP缺失usage保review；已提交失败有usage仅扣actual并退多占，读取/重启不补零或重发', { timeout }, async t => {
  const env = await fixture(t), image = await env.upload(), input = ordinaryInput(image); await env.fund();
  env.state.outcome = 'missing-usage'; const unknownQuote = await env.quote(input), unknown = await env.wait((await env.submit(input, unknownQuote)).id);
  assert.equal(unknown.status, 'succeeded'); assert.equal(unknown.billing.status, 'review'); assert.equal(unknown.billing.reason, 'text_cost_unverified'); assert.equal(unknown.billing.actualCredits, undefined);
  env.state.outcome = 'http-usage'; const failureQuote = await env.quote(input, env.miniapp.token), failed = await env.wait((await env.submit(input, failureQuote, env.miniapp.token)).id, env.miniapp.token);
  assert.equal(failed.status, 'failed'); settled(failed, failureQuote);
  for (const action of ['retry', 'resume']) await env.call(`/creative/jobs/${failed.id}/${action}`, { method: 'POST', token: env.miniapp.token, body: {}, status: 409 });
  const before = await env.summary(); assert.equal(before.reviewCredits, unknownQuote.credits); assert.equal(before.balance, rounded(1000 - unknownQuote.credits - failed.billing.actualCredits));
  await env.summary(); await env.call('/creative/jobs/' + unknown.id, { token: env.web.token }); await env.restart();
  const after = await env.summary(); assert.equal(after.balance, before.balance); assert.equal(after.reviewCredits, before.reviewCredits); assert.equal(env.state.modelPosts.length, 2);
});

test('HTTP已存附图正文收尾失败：素材/输入文件移除后恢复原结果不再ASR/POST或重复扣费', { timeout }, async t => {
  const env = await fixture(t), image = await env.upload(), input = ordinaryInput(image); await env.fund();
  const persist = env.app.store.persist.bind(env.app.store); let injected = false;
  env.app.store.persist = () => { if (!injected && [...env.app.store.maps.creativeJobs.values()].some(job => job.checkpoint?.completed?.text && job.progress === 100)) { injected = true; return Promise.reject(new Error('controlled final progress persistence failure')); } return persist(); };
  const price = await env.quote(input), failed = await env.wait((await env.submit(input, price)).id); assert.equal(failed.status, 'failed'); assert.equal(failed.recovery.available, true); settled(failed, price);
  withOwner(env.web.ownerId, () => env.app.store.assets.delete(image.id)); await unlink(join(env.dataDir, 'assets', image.id));
  const record = [...env.app.store.maps.records.values()].find(item => item.type === 'text-input-snapshot'); await unlink(join(env.dataDir, 'text-inputs', record.id + '.json')); await env.app.store.persist();
  env.options.providerConfig.textKey = ''; env.options.providerConfig.analysisKey = ''; await env.restart();
  const recoveryQuote = await env.call('/creative/jobs/' + failed.id + '/quote', { method: 'POST', token: env.web.token, body: { action: 'resume' } }); assert.equal(recoveryQuote.credits, 0); assert.equal(recoveryQuote.reason, 'query_only');
  await env.call('/creative/jobs/' + failed.id + '/resume', { method: 'POST', token: env.web.token, body: { quoteFingerprint: recoveryQuote.fingerprint }, status: 202 });
  const restored = await env.wait(failed.id); assert.equal(restored.status, 'succeeded', restored.error); assert.equal(restored.text, failed.checkpoint.results.text.content);
  assert.equal(env.state.modelPosts.length, 1); assert.equal(env.state.asrPosts.length, 0); assert.equal((await env.summary()).balance, rounded(1000 - failed.billing.actualCredits));
});
