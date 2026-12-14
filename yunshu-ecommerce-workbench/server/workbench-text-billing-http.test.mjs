import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 };
const options = { timeout: 20000 };
async function until(check) { for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await delay(10); } assert.fail('controlled workbench task did not finish'); }
async function fixture(t, { outcome = 'success' } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-workbench-text-http-'));
  let app, base;
  const state = { bodies: [], asrCalls: 0, outcome, release: undefined };
  const fetchImpl = async (address, request = {}) => {
    const url = new URL(String(address)); request.signal?.throwIfAborted();
    assert.equal(request.method, 'POST');
    if (url.origin === 'http://127.0.0.1:4191' && url.pathname === '/v1/transcriptions') {
      state.asrCalls++; const audio = JSON.parse(request.body); assert.equal(Buffer.from(audio.audio.data, 'base64').toString('ascii', 0, 4), 'RIFF');
      return Response.json({ provider: 'whisper-local', model: 'controlled-whisper', duration: 1, text: '受控本地原声', language: 'zh', segments: [{ start: 0, end: 1, text: '受控本地原声' }] });
    }
    assert.equal(url.href, 'https://api.deepseek.com/v1/chat/completions', 'all external traffic must be intercepted by this fixture');
    assert.equal(request.headers.Authorization, 'Bearer controlled-analysis-key');
    const active = [...app.store.jobs.values()].find(job => job.status === 'running'); assert.equal(active.billingSubmission, 'unknown');
    const persisted = app.store.database.prepare('SELECT payload FROM resources WHERE kind=? AND id=?').get('jobs', active.id);
    assert.equal(JSON.parse(persisted.payload).billingSubmission, 'unknown');
    state.bodies.push(request.body);
    const body = JSON.parse(request.body), input = JSON.parse(body.messages[1].content[0].text);
    assert.equal(body.model, 'deepseek-flash'); assert.equal(body.max_tokens, 512);
    const content = JSON.stringify({ summary: '实际受控画面', scenes: [{ sourceStart: 0, sourceEnd: input.sourceDuration, start: 0, end: input.targetDuration, frameId: input.frames[0].frameId, title: '商品', description: '实际关键帧中的商品', camera: '固定镜头', replacementPrompt: 'Use the actual product reference.' }], notes: [] });
    if (state.outcome === 'network') throw new Error('controlled connection loss');
    if (state.outcome === 'http') return Response.json({ error: { message: 'untrusted upstream details' } }, { status: 429 });
    return Response.json({ model: 'deepseek-flash', ...(state.outcome === 'missing-usage' ? {} : { usage }), choices: [{ finish_reason: 'stop', message: { content } }] });
  };
  const config = { analysisKey: 'controlled-analysis-key', analysisBaseUrl: 'https://api.deepseek.com/v1', analysisModel: 'deepseek-flash', analysisMaxOutputTokens: 512, timeoutMs: 3000, asrEnabled: true, speechKey: 'controlled-local-speech-key-never-real', speechBaseUrl: 'http://127.0.0.1:4191', commerce: { billing: { enabled: true, creditsPerCny: 1000, prices: [] }, redeemCodes: [{ id: 'controlled-workbench-card', codeHash: createHash('sha256').update('WORKBENCH-ONLY-TEST').digest('hex'), credits: 100, days: 1 }] } };
  const boot = async () => { app = await createApp({ dataDir, providerMode: 'live', stepMs: 0, taskConcurrency: 1, providerConfig: config, fetchImpl, ossArtifactBridge: null }); base = 'http://127.0.0.1:' + (await app.listen(0)).port; };
  await boot();
  t.after(async () => { state.release?.(); await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { method = 'GET', body, status = 200 } = {}) => {
    const result = await fetch(base + '/api' + path, { method, signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await result.json(); assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(value)}`); return value;
  };
  const upload = async (bytes, kind, mime, metadata, name) => {
    const form = new FormData(); form.set('kind', kind); form.set('metadata', JSON.stringify(metadata)); form.set('file', new Blob([bytes], { type: mime }), name);
    const result = await fetch(base + '/api/assets', { method: 'POST', body: form, signal: AbortSignal.timeout(5000) }); const value = await result.json(); assert.equal(result.status, 201, JSON.stringify(value)); return value;
  };
  const sourcePath = join(dataDir, 'controlled-source.mp4');
  await promisify(execFile)(await findFfmpeg(), ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=64x64:r=8:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-f', 'mp4', sourcePath], { timeout: 5000 });
  const reference = await upload(await readFile(sourcePath), 'reference', 'video/mp4', { duration: 1 }, 'controlled-source.mp4');
  const frame = await upload(png, 'frame', 'image/png', { timestamp: 0.5 }, 'controlled-frame.png');
  const project = await call('/projects', { method: 'POST', status: 201, body: { referenceId: reference.id, frameIds: [frame.id], settings: { duration: 4, audio: false, resolution: '480p', ratio: '1:1' } } });
  const summary = () => call('/account/summary');
  const quote = () => call('/projects/' + project.id + '/quote', { method: 'POST', body: { kind: 'analysis' } });
  const start = (quote, status = 202) => call('/projects/' + project.id + '/analyze', { method: 'POST', status, body: quote ? { quoteFingerprint: quote.fingerprint, confirmationFingerprint: quote.confirmationFingerprint } : {} });
  return { state, dataDir, project, frame, reference, call, summary, quote, start, get app() { return app; },
    fund: () => call('/account/redeem', { method: 'POST', body: { code: 'WORKBENCH-ONLY-TEST' } }),
    wait: id => until(async () => { const job = await call('/jobs/' + id); return ['queued', 'running'].includes(job.status) ? undefined : job; }),
    async restart() { await app.close(); await boot(); },
    async block() { const pending = app.queue.enqueue('fixture-local-blocker', () => new Promise(resolve => { state.release = resolve; })); await until(() => state.release); return async () => { state.release(); state.release = undefined; await pending; }; },
    async frozenBody() { const record = [...app.store.records.values()].find(value => value.type === 'text-input-snapshot'); return readFile(join(dataDir, 'text-inputs', record.id + '.json'), 'utf8'); },
  };
}
function publicOnly(value) { assert.doesNotMatch(JSON.stringify(value), /"(?:preparedMedia|textPreparation|providerCost|bindingFingerprint|requestBody)"|controlled-analysis-key|controlled-local-speech-key|data:image/); }

test('workbench text HTTP: free quote, insufficient balance, exact reuse and token settlement refund', options, async t => {
  const env = await fixture(t), empty = await env.quote();
  assert.equal(empty.pricing.kind, 'text'); assert.equal(empty.pricing.inputMode, 'prepared-media'); assert.equal(empty.pricing.markupRmb, 0); assert.equal(empty.sufficientBalance, false);
  publicOnly(empty); assert.equal(env.state.asrCalls, 1); assert.equal(env.state.bodies.length, 0); assert.equal((await env.summary()).balance, 0);
  assert.equal((await env.start(empty, 402)).code, 'INSUFFICIENT_CREDITS'); assert.equal(env.state.bodies.length, 0); assert.deepEqual(await env.call('/jobs'), []);
  await env.fund(); const quote = await env.quote(), repeated = await env.quote(), exactBody = await env.frozenBody();
  assert.equal(quote.fingerprint, repeated.fingerprint); assert.equal(quote.confirmationFingerprint, repeated.confirmationFingerprint); assert.equal(env.state.asrCalls, 1);
  const created = await env.start(quote); publicOnly(created); const done = await env.wait(created.id); publicOnly(done); publicOnly(await env.call('/jobs'));
  assert.equal(done.status, 'succeeded', done.error); assert.equal(done.billing.status, 'settled'); assert.ok([0.14, 0.28].includes(done.billing.actualCredits));
  assert.ok(done.billing.actualCredits < done.billing.reservedCredits); assert.equal(env.state.bodies[0], exactBody); assert.equal(env.state.bodies.length, 1); assert.equal(env.state.asrCalls, 1);
  assert.equal(done.analysis.scenes[0].dialogue, '受控本地原声'); const wallet = await env.summary(); assert.equal(wallet.balance, 100 - done.billing.actualCredits); assert.equal(wallet.reservedCredits, 0); assert.equal(wallet.reviewCredits, 0);
  const entries = await env.call('/account/ledger'); assert.ok(entries.some(entry => entry.type === 'refund' || entry.entryType === 'refund'));
  await env.restart(); const saved = await env.call('/jobs/' + created.id); assert.equal(saved.status, 'succeeded'); assert.equal(saved.billing.actualCredits, done.billing.actualCredits); assert.equal(env.state.bodies.length, 1); assert.equal(env.state.asrCalls, 1);
});

test('workbench text HTTP: changed or archived source before execution refunds without provider POST', options, async t => {
  for (const change of ['bytes', 'archive']) await t.test(change, options, async child => {
    const env = await fixture(child); await env.fund(); const quote = await env.quote(), release = await env.block(), job = await env.start(quote);
    assert.ok(job.billing.reservedCredits > 0);
    if (change === 'bytes') await writeFile(join(env.dataDir, 'assets', env.frame.id), Buffer.concat([png, Buffer.from('changed-fixture-source')]));
    else await env.call('/assets/' + env.frame.id, { method: 'PATCH', body: { archived: true } });
    await release(); const done = await env.wait(job.id); assert.equal(done.status, 'failed'); assert.equal(done.billing.status, 'refunded');
    assert.equal(env.state.bodies.length, 0); assert.equal((await env.summary()).balance, 100); assert.equal((await env.summary()).reviewCredits, 0);
  });
});

test('workbench text HTTP: missing usage or non-2xx without receipt holds review across restart and cannot resend', options, async t => {
  for (const outcome of ['missing-usage', 'http', 'network']) await t.test(outcome, options, async child => {
    const env = await fixture(child, { outcome }); await env.fund(); const job = await env.start(await env.quote()), done = await env.wait(job.id);
    assert.equal(done.status, outcome === 'missing-usage' ? 'succeeded' : 'failed'); assert.equal(done.billing.status, 'review');
    const wallet = await env.summary(); assert.equal(wallet.reviewCredits, done.billing.reservedCredits); assert.equal(wallet.balance, 100 - done.billing.reservedCredits); assert.equal(env.state.bodies.length, 1);
    publicOnly(done); await env.restart(); assert.equal((await env.call('/jobs/' + job.id)).billing.status, 'review'); assert.equal(env.state.bodies.length, 1); assert.equal(env.state.asrCalls, 1);
    if (done.status === 'failed') { await env.call('/jobs/' + job.id + '/retry', { method: 'POST', body: {}, status: 409 }); assert.equal(env.state.bodies.length, 1); }
  });
});
