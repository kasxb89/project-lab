import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import { Store, readStoreSnapshot } from './store.mjs';
import { createCommerce } from './commerce.mjs';
import { createApp } from './app.mjs';
import { withOwner } from './tenant-context.mjs';
import { unifyLocalDatabases } from '../scripts/unify-local-backend.mjs';
import { createLoopbackApiProxy } from './loopback-api-proxy.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const secret = 'fixture-unified-identity-secret-at-least-32', appId = 'wx0123456789abcdef', openid = 'shared-unified-openid-for-fixture';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunshu-unified-cli-')), primary = join(root, '.data'), secondary = join(primary, 'wechat-local'), secondaryOwnerId = 'user_' + randomUUID(), nowMs = Date.now();
  const closers = []; t.after(async () => { for (const close of closers.reverse()) await close(); await rm(root, { recursive: true, force: true }); });
  await writeFile(join(root, '.env.wechat.local'), `AUTH_SECRET=${secret}\nWECHAT_MINIPROGRAM_APP_ID=${appId}\nWECHAT_MINIPROGRAM_APP_SECRET=0123456789abcdef0123456789abcdef\n`, { mode: 0o600 });
  const ids = [];
  for (const [directory, ownerId, name] of [[primary, 'local', 'primary'], [secondary, secondaryOwnerId, 'secondary']]) {
    const store = new Store(directory); await store.init();
    await withOwner(ownerId, async () => {
      const code = ('FIXTURE-' + name).toUpperCase(), commerce = createCommerce({ store, config: { billing: { enabled: true, creditsPerCny: 1000, prices: [] }, redeemCodes: [{ id: name + '-test', codeHash: hash(code), credits: 2000, days: 30, purpose: 'local-test-credit' }] } });
      await commerce.redeem({ code });
      const assetId = randomUUID(); ids.push(assetId);
      store.assets.set(assetId, { id: assetId, mime: 'image/png', kind: 'product', alias: '@图片1', source: 'upload', name: name + '.png', size: png.length, url: '/api/assets/' + assetId + '/file', createdAt: new Date(nowMs).toISOString() });
      await writeFile(join(directory, 'assets', assetId), png, { mode: 0o600 });
      if (name === 'secondary') {
        const accountId = randomUUID(); store.records.set(accountId, { id: accountId, type: 'identity-account', data: { channel: 'wechat', identityDigest: createHmac('sha256', secret).update('identity\0wechat\0' + appId + '\0' + openid).digest('hex'), masked: '已绑定微信' }, createdAt: new Date(nowMs).toISOString() });
        const sessionId = randomUUID(); store.records.set(sessionId, { id: sessionId, type: 'identity-session', data: { accountId, transport: 'bearer', tokenDigest: hash('ysmp_' + 'a'.repeat(43)), expiresAt: nowMs + 86400000 }, createdAt: new Date(nowMs).toISOString() });
      }
      await store.persist();
    });
    await store.close();
  }
  return { root, primary, secondary, secondaryOwnerId, nowMs, ids, closers, options: { root, secondaryOwnerId, migrationId: 'unified-fixture-01', confirmedMerge: true, nowMs } };
}
function rawRows(directory) { const db = new DatabaseSync(join(directory, 'workspace.sqlite'), { readOnly: true }); try { return db.prepare('SELECT kind,id,owner_id,payload FROM resources ORDER BY kind,id').all(); } finally { db.close(); } }

test('离线合库先备份、完整复制并原子发布；4000积分且重跑不再导入或新增grant', async t => {
  const env = await fixture(t), beforePrimary = rawRows(env.primary), beforeSecondary = rawRows(env.secondary);
  const plan = await unifyLocalDatabases({ ...env.options, dryRun: true }); assert.equal(plan.report.balanceUnits.after, 400000); assert.deepEqual(rawRows(env.primary), beforePrimary);
  const result = await unifyLocalDatabases(env.options); assert.equal(result.alreadyApplied, false); assert.equal(result.report.grants.manufactured, 0);
  const merged = readStoreSnapshot(env.primary); assert.equal(merged.assets.length, 2); assert.ok(merged.assets.every(asset => asset.ownerId === 'local'));
  for (const row of rawRows(env.primary)) assert.equal(row.owner_id, JSON.parse(row.payload).ownerId);
  assert.equal(merged.records.filter(record => record.type === 'commerce-ledger').reduce((sum, record) => sum + record.data.units, 0), 400000);
  assert.equal(merged.records.find(record => record.type === 'identity-session').data.revokedAt, env.nowMs);
  assert.deepEqual(rawRows(env.secondary), beforeSecondary); assert.deepEqual(await readFile(join(env.primary, 'assets', env.ids[1])), png);
  const backup = new DatabaseSync(join(result.backupDirectory, 'primary.sqlite'), { readOnly: true }); try { assert.equal(backup.prepare('SELECT count(*) count FROM resources').get().count, beforePrimary.length); } finally { backup.close(); }
  for (const path of ['runtime.json', 'operator-login.private.json']) assert.equal((await stat(join(env.primary, 'unified-backend', path))).mode & 0o777, 0o600);
  const after = rawRows(env.primary); assert.equal((await unifyLocalDatabases(env.options)).alreadyApplied, true); assert.deepEqual(rawRows(env.primary), after);
  await assert.rejects(new Store(env.secondary).init(), /合并退役/);
  await rm(join(env.primary, 'unified-backend/runtime.json'));
  await assert.rejects(unifyLocalDatabases(env.options), { code: 'INCOMPLETE_UNIFIED_CONFIGURATION' });
  assert.deepEqual(rawRows(env.primary), after, 'incomplete recovery never imports the wallet twice');
});

test('运行中的Store禁止apply；故障发布后回滚数据库及新增文件，不删除旧文件', async t => {
  const env = await fixture(t), before = rawRows(env.primary), live = new Store(env.primary); await live.init();
  try { await assert.rejects(unifyLocalDatabases(env.options), { code: 'STORE_RUNNING' }); } finally { await live.close(); }
  await assert.rejects(unifyLocalDatabases({ ...env.options, failAt: 'after-publish' }), { code: 'INJECTED_MIGRATION_FAILURE' });
  assert.deepEqual(rawRows(env.primary), before); assert.deepEqual(await readFile(join(env.primary, 'assets', env.ids[0])), png);
  await assert.rejects(access(join(env.primary, 'assets', env.ids[1])), { code: 'ENOENT' });
  await assert.rejects(access(join(env.primary, 'unified-backend', 'runtime.json')), { code: 'ENOENT' });
  assert.equal(readStoreSnapshot(env.secondary).records.filter(record => record.type === 'commerce-ledger').length, 1);
});

test('合库后单writer经Web和mini代理共用余额、并发扣费按端归属，历史unknown不回填', async t => {
  const env = await fixture(t); await unifyLocalDatabases(env.options);
  const privateLogin = JSON.parse(await readFile(join(env.primary, 'unified-backend/operator-login.private.json'), 'utf8'));
  const runtime = JSON.parse(await readFile(join(env.primary, 'unified-backend/runtime.json'), 'utf8'));
  let calls = 0, providerCalls = 0;
  const app = await createApp({ dataDir: env.primary, providerMode: 'live', identityRequired: true, identityConfig: { secret, wechat: { appId, appSecret: '0123456789abcdef0123456789abcdef' }, localTestAccess: { id: runtime.webLogin.id, ownerId: 'local', codeHash: runtime.webLogin.codeHash, expiresAtMs: runtime.webLogin.expiresAtMs } }, providerConfig: { textKey: 'fixture-only-not-real', textBaseUrl: 'https://api.deepseek.com', textModel: 'deepseek-flash', analysisMaxOutputTokens: 256, commerce: { billing: { enabled: true, creditsPerCny: 1000, prices: [] } } }, fetchImpl: async (address, init) => { const url = new URL(address); if (url.hostname === 'api.weixin.qq.com') { calls++; return Response.json({ openid, session_key: 'fixture-session-key' }); } assert.equal(url.hostname, 'api.deepseek.com'); assert.equal(init.method, 'POST'); providerCalls++; return Response.json({ model: 'deepseek-flash', usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100, completion_tokens: 10, total_tokens: 110 }, choices: [{ finish_reason: 'stop', message: { content: 'Controlled unified billing response.' } }] }); } });
  const address = await app.listen(0), base = 'http://127.0.0.1:' + address.port; env.closers.push(() => app.close());
  const proxy = createLoopbackApiProxy({ requestImpl: (options, callback) => { assert.equal(options.port, 4174); return http.request({ ...options, port: address.port }, callback); } });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve)); const miniBase = 'http://127.0.0.1:' + proxy.address().port;
  env.closers.push(() => new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); }));
  const call = async (path, { body, cookie, bearer, origin, status = 200, viaMini = false } = {}) => { const response = await fetch((viaMini ? miniBase : base) + '/api' + path, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...(bearer ? { authorization: 'Bearer ' + bearer } : {}), ...(origin ? { origin } : {}), 'x-client-source': 'forged' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return { value, response }; };
  await call('/account/summary', { status: 401 }); await call('/account/summary', { bearer: 'ysmp_' + 'a'.repeat(43), status: 401 });
  await call('/account/summary', { viaMini: true, status: 401 });
  // The capability requires the fixed main/Vite Host, even in this ephemeral test.
  const signedResponse = await fetch(base + '/api/auth/local-test/login', { method: 'POST', headers: { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' }, body: JSON.stringify({ code: privateLogin.code }) });
  assert.equal(signedResponse.status, 200, await signedResponse.clone().text()); const cookie = signedResponse.headers.get('set-cookie').split(';')[0];
  const mini = (await call('/auth/wechat/login', { viaMini: true, body: { code: 'fresh-code', agreementAccepted: true } })).value;
  assert.equal(mini.ownerId, 'local'); const web = (await call('/account/summary', { cookie })).value, mobile = (await call('/account/summary', { viaMini: true, bearer: mini.token })).value;
  assert.equal(web.balance, 4000); assert.deepEqual(web, mobile); assert.equal(web.sourceTotals.unknown.redeemedCredits, 4000); assert.equal(calls, 1);
  const input = { tool: 'chat', prompt: 'Controlled unified test', assetIds: [], settings: {} };
  const webPrice = (await call('/creative/quote', { body: input, cookie })).value;
  assert.equal(webPrice.clientSource, 'web');
  await call('/creative/jobs', { viaMini: true, body: { ...input, quoteFingerprint: webPrice.fingerprint }, bearer: mini.token, status: 409 }); assert.equal(providerCalls, 0);
  const miniPrice = (await call('/creative/quote', { viaMini: true, body: input, bearer: mini.token })).value; assert.equal(miniPrice.clientSource, 'miniapp');
  assert.equal((await call('/creative/quote', { viaMini: true, body: input, cookie })).value.clientSource, 'web', 'proxy does not select billing source');
  const tasks = await Promise.all([call('/creative/jobs', { body: { ...input, quoteFingerprint: webPrice.fingerprint }, cookie, status: 202 }), call('/creative/jobs', { viaMini: true, body: { ...input, quoteFingerprint: miniPrice.fingerprint }, bearer: mini.token, status: 202 })]);
  const results = [];
  for (const task of tasks) { let job; for (let attempt = 0; attempt < 300; attempt++) { job = (await call('/creative/jobs/' + task.value.id, { cookie })).value; if (!['queued', 'running'].includes(job.status)) break; await new Promise(resolve => setTimeout(resolve, 5)); } assert.equal(job.status, 'succeeded', JSON.stringify(job)); assert.equal(job.billing.status, 'settled'); results.push(job); }
  assert.equal(providerCalls, 2); const remaining = (await call('/account/summary', { cookie })).value;
  assert.deepEqual((await call('/account/summary', { viaMini: true, bearer: mini.token })).value, remaining);
  assert.equal(remaining.balance, (400000 - results.reduce((sum, job) => sum + Math.round(job.billing.actualCredits * 100), 0)) / 100);
  assert.equal(remaining.sourceTotals.web.netConsumedCredits, results[0].billing.actualCredits); assert.equal(remaining.sourceTotals.miniapp.netConsumedCredits, results[1].billing.actualCredits);
  assert.equal(remaining.sourceTotals.unknown.redeemedCredits, 4000);
  const contexts = app.store.maps.records; assert.ok([...contexts.values()].some(record => record.type === 'identity-session' && record.data.clientSource === 'web')); assert.ok([...contexts.values()].some(record => record.type === 'identity-session' && record.data.clientSource === 'miniapp'));
});
