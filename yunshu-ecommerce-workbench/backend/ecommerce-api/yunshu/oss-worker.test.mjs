import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createOssWorker } from './oss-worker.mjs';

const IDS = Array.from({ length: 12 }, (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
const timestamp = Date.parse('2026-10-27T04:00:00.000Z');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, { sourceIds = ['local'], failure = false, uploadHook } = {}) {
  const temporary = await mkdtemp(join(tmpdir(), 'yunshu-oss-worker-'));
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));
  const sources = [];
  const databases = new Map();
  for (const id of sourceIds) {
    const dataDir = join(root, id);
    await mkdir(join(dataDir, 'assets'), { recursive: true }); await mkdir(join(dataDir, 'outputs'));
    const database = new DatabaseSync(join(dataDir, 'workspace.sqlite'));
    database.exec('CREATE TABLE resources(kind TEXT NOT NULL,id TEXT NOT NULL,owner_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id));');
    databases.set(id, database); sources.push({ id, dataDir });
  }
  t.after(() => { for (const database of databases.values()) database.close(); });
  const stateDir = join(root, 'state');
  let time = timestamp;
  const calls = [], signatures = [];
  let shouldFail = failure;
  const keyFor = ({ sourceId, ownerId, namespace, id }) => `prefix/instance/sources/${sourceId}/owners/${digest(ownerId)}/${namespace}/${id}`;
  const store = {
    keyFor,
    async uploadFile(input) {
      calls.push(input);
      if (uploadHook) await uploadHook(input);
      if (shouldFail) throw new Error('Credential sk-do-not-output https://private.example/secret');
      const bytes = await readFile(input.filePath);
      return { bucket: 'fixture-bucket', key: keyFor(input), sha256: digest(bytes), size: bytes.length, mime: input.mime, archivedAt: new Date(time).toISOString() };
    },
    signedDownload(input) { signatures.push(input); return `https://oss.example.invalid/${input.key}?signature=fixture`; },
  };
  const workers = [];
  const start = async (options = {}) => {
    const worker = await createOssWorker({ sources, stateDir, store, now: () => time, ...options });
    workers.push(worker); return worker;
  };
  t.after(async () => { for (const worker of workers.reverse()) await worker.close(); });
  const add = (kind, value, ownerId = value.ownerId || 'owner-a', sourceId = sourceIds[0]) => databases.get(sourceId).prepare('INSERT OR REPLACE INTO resources(kind,id,owner_id,payload) VALUES (?,?,?,?)').run(kind, value.id, ownerId, JSON.stringify({ ownerId, ...value }));
  const asset = async (id, extra = {}, ownerId = 'owner-a', sourceId = sourceIds[0]) => {
    const bytes = Buffer.from(`generated fixture ${id} ${sourceId}`);
    await writeFile(join(sources.find(source => source.id === sourceId).dataDir, 'assets', id), bytes);
    add('assets', { id, source: 'generated', name: 'Generated image.png', mime: 'image/png', size: bytes.length, createdAt: new Date(time).toISOString(), ...extra }, ownerId, sourceId);
  };
  const api = async worker => {
    const address = await worker.listen(0);
    const token = await readFile(join(stateDir, 'service-token'), 'utf8');
    return async (path, options = {}) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
      return { status: response.status, data: await response.json() };
    };
  };
  return { root, sources, stateDir, store, calls, signatures, add, asset, start, api, advance: ms => { time += ms; }, setFailure: value => { shouldFail = value; } };
}

test('archives only future final generated assets and persisted final job outputs, never uploads prompts or intermediates', async t => {
  const f = await fixture(t);
  const worker = await f.start();
  f.advance(1000);
  f.add('projects', { id: IDS[8] });
  f.add('creativeJobs', { id: IDS[9], status: 'succeeded', tool: 'image', projectId: IDS[8], updatedAt: new Date(timestamp + 1000).toISOString() });
  await f.asset(IDS[0], { taskId: IDS[9], width: 1024, height: 1024 });
  await f.asset(IDS[1], { source: 'upload' });
  await f.asset(IDS[2], { createdAt: new Date(timestamp - 1).toISOString() });
  await f.asset(IDS[3], { outputRole: 'segment' });
  await f.asset(IDS[4], { outputRole: 'last-frame' });
  const outputName = `${IDS[5]}.mp4`;
  await writeFile(join(f.sources[0].dataDir, 'outputs', outputName), 'final mp4 fixture');
  f.add('jobs', { id: IDS[10], status: 'succeeded', projectId: IDS[8], updatedAt: new Date(timestamp + 1000).toISOString(), result: { videoUrl: `/api/outputs/${outputName}`, completedAt: new Date(timestamp + 1000).toISOString(), prompt: 'PRIVATE_PROMPT_DO_NOT_SAVE' }, prompt: `/api/outputs/${IDS[6]}.mp4`, snapshot: { result: { videoUrl: `/api/outputs/${IDS[7]}.mp4` } } });
  await worker.scanOnce();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(new Set(f.calls.map(call => call.namespace)), new Set(['assets', 'outputs']));
  const query = await f.api(worker);
  const result = await query('/artifacts?status=archived');
  assert.equal(result.data.total, 2);
  assert.equal(result.data.items.find(item => item.namespace === 'assets').refs.taskId, IDS[9]);
  assert.equal(result.data.items.find(item => item.namespace === 'assets').refs.projectId, IDS[8]);
  assert.equal(result.data.items.find(item => item.namespace === 'assets').width, 1024);
  assert.equal(JSON.stringify(result.data).includes(f.root), false);
  assert.equal(JSON.stringify(result.data).includes('http'), false);
  assert.equal((await readFile(join(f.stateDir, 'index.json'), 'utf8')).includes('PRIVATE_PROMPT_DO_NOT_SAVE'), false);
  assert.equal((await stat(join(f.sources[0].dataDir, 'assets', IDS[0]))).size > 0, true);
  await assert.rejects(stat(join(f.sources[0].dataDir, 'instance.lock')), { code: 'ENOENT' });
});

test('opens legacy schema1 without cursors and preserves the future-only baseline and archived receipt', async t => {
  const f = await fixture(t);
  const worker = await f.start();
  f.advance(1000); await f.asset(IDS[0]);
  await worker.scanOnce();
  const before = worker.health().since;
  await worker.close();
  const legacyPath = join(f.stateDir, 'index.json');
  const legacy = JSON.parse(await readFile(legacyPath, 'utf8'));
  delete legacy.scanCursors; delete legacy.retryCursors;
  await writeFile(legacyPath, JSON.stringify(legacy), { mode: 0o600 });
  f.advance(60_000);
  await f.asset(IDS[1], { createdAt: new Date(timestamp - 1000).toISOString() });
  const restarted = await f.start(); await restarted.scanOnce();
  assert.equal(restarted.health().since, before);
  assert.equal(f.calls.length, 1);
  const upgraded = JSON.parse(await readFile(legacyPath, 'utf8'));
  assert.deepEqual(upgraded.items[0], legacy.items[0]);
  assert.equal(upgraded.since, legacy.since);
  assert.equal(upgraded.items[0].key, legacy.items[0].key);
  for (const name of ['index.json', 'service-token']) assert.equal((await stat(join(f.stateDir, name))).mode & 0o777, 0o600);
  assert.equal((await stat(f.stateDir)).mode & 0o777, 0o700);
});

test('isolates source and owner identities even when UUIDs repeat across data directories', async t => {
  const f = await fixture(t, { sourceIds: ['local', 'lan'] });
  const worker = await f.start(); f.advance(1000);
  await f.asset(IDS[0], {}, 'owner-a', 'local');
  await f.asset(IDS[0], {}, 'owner-a', 'lan');
  await f.asset(IDS[1], {}, 'owner-b', 'local');
  await worker.scanOnce();
  assert.equal(f.calls.length, 3);
  assert.equal(new Set(f.calls.map(f.store.keyFor)).size, 3);
  const query = await f.api(worker);
  assert.equal((await query('/artifacts?source=lan')).data.total, 1);
  assert.equal((await query(`/resolve?sourceId=lan&ownerId=owner-b&namespace=assets&id=${IDS[0]}`)).status, 404);
  assert.equal((await query(`/resolve?sourceId=local&ownerId=owner-a&namespace=outputs&id=${IDS[0]}.png`)).status, 404);
});

test('projects one complete commerce ledger by trusted client source without owners, secrets, writes or archive baseline filtering', async t => {
  const f = await fixture(t, { sourceIds: ['local', 'lan'] });
  let sequence = 0;
  const record = (type, data, sourceId = 'local', ownerId = 'owner-a') => f.add('records', { id: `commerce-${++sequence}`, type, createdAt: '2020-01-01T00:00:00Z', data: { ...data, secret: 'DO_NOT_EXPOSE', localPath: f.root } }, ownerId, sourceId);
  record('commerce-order', { status: 'paid', amount: 10000, currency: 'CNY', clientSource: 'web' });
  record('commerce-order', { status: 'pending', amount: 50000, currency: 'CNY', clientSource: 'miniapp' });
  record('commerce-ledger', { entryType: 'recharge', units: 10000, clientSource: 'web' });
  record('commerce-ledger', { entryType: 'redeem', units: 5000, clientSource: 'miniapp' }, 'local', 'owner-b');
  record('commerce-ledger', { entryType: 'consume', units: -4000, clientSource: 'miniapp' });
  record('commerce-ledger', { entryType: 'refund', units: 1000, clientSource: 'miniapp' });
  record('commerce-ledger', { entryType: 'consume', units: -2000, clientSource: 'web' });
  record('commerce-ledger', { entryType: 'consume', units: -1000 });
  record('commerce-ledger', { entryType: 'expire', units: -500, clientSource: 'web' });
  record('commerce-credit', { status: 'settled', reservedUnits: 4000, actualUnits: 3000, clientSource: 'miniapp' });
  record('commerce-credit', { status: 'reserved', reservedUnits: 2000, clientSource: 'web' });
  record('commerce-credit', { status: 'review', reservedUnits: 1000, clientSource: 'invalid-historical' });
  record('commerce-order', { status: 'paid', amount: 999999, currency: 'CNY', clientSource: 'web' }, 'lan');
  f.add('jobs', { id: IDS[9], status: 'running', prompt: 'DO_NOT_EXPOSE' });
  const worker = await f.start(), query = await f.api(worker);
  const path = join(f.sources[0].dataDir, 'workspace.sqlite');
  const before = await readFile(path);
  const result = await query('/commerce/stats?sourceId=local');
  assert.equal(result.status, 200);
  assert.equal(result.data.scope, 'all-time');
  assert.equal(result.data.balanceCredits, 85);
  assert.deepEqual(result.data.sourceTotals.web, { paidOrderCount: 1, paidAmountMinor: 10000, rechargedCredits: 100, redeemedCredits: 0, consumedCredits: 20, refundedCredits: 0, netConsumedCredits: 20, pendingReservedCredits: 20, reviewCredits: 0, settledConsumedCredits: 0 });
  assert.equal(result.data.sourceTotals.miniapp.settledConsumedCredits, 30);
  assert.equal(result.data.sourceTotals.miniapp.refundedCredits, 10);
  assert.equal(result.data.sourceTotals.miniapp.redeemedCredits, 50);
  assert.equal(result.data.sourceTotals.unknown.reviewCredits, 10);
  assert.equal(result.data.sourceTotals.unknown.consumedCredits, 10);
  for (const secret of ['owner-a', 'owner-b', 'DO_NOT_EXPOSE', f.root, 'commerce-']) assert.equal(JSON.stringify(result.data).includes(secret), false);
  assert.deepEqual(await readFile(path), before);
  await assert.rejects(stat(join(f.sources[0].dataDir, 'instance.lock')), { code: 'ENOENT' });
  for (const suffix of ['sourceId=missing', 'sourceId=local&ownerId=owner-a', 'sourceId=local&sourceId=lan']) assert.equal((await query(`/commerce/stats?${suffix}`)).status, 400);
  assert.equal((await query('/commerce/stats?sourceId=local', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  record('commerce-ledger', { entryType: 'consume', units: 'invalid', clientSource: 'web' });
  const invalid = await query('/commerce/stats?sourceId=local');
  assert.equal(invalid.status, 502);
  assert.deepEqual(invalid.data, { error: { code: 'COMMERCE_STATS_UNAVAILABLE' } });
});

test('commerce projection distinguishes a valid empty ledger from unsafe money, incomplete settlement or mismatched ownership', async t => {
  const f = await fixture(t);
  const worker = await f.start(), query = await f.api(worker);
  const empty = await query('/commerce/stats?sourceId=local');
  assert.equal(empty.status, 200);
  assert.equal(empty.data.balanceCredits, 0);
  assert.equal(empty.data.sourceTotals.unknown.paidAmountMinor, 0);
  for (const value of [
    { type: 'commerce-ledger', data: { entryType: 'recharge', units: Number.MAX_SAFE_INTEGER + 1 } },
    { type: 'commerce-ledger', data: { entryType: 'recharge', units: -1 } },
    { type: 'commerce-credit', data: { status: 'settled', reservedUnits: 100 } },
    { type: 'commerce-credit', data: { status: 'refunded', reservedUnits: 100, actualUnits: 50 } },
    { type: 'commerce-order', data: { status: 'paid', amount: 100, currency: 'USD' } },
    { type: 'commerce-ledger', ownerId: 'foreign-owner', data: { entryType: 'recharge', units: 100 } },
  ]) {
    f.add('records', { id: 'invalid-finance', ...value }, 'owner-a');
    const result = await query('/commerce/stats?sourceId=local');
    assert.equal(result.status, 502);
    assert.deepEqual(result.data, { error: { code: 'COMMERCE_STATS_UNAVAILABLE' } });
  }
});

test('reconciles Web and mini program orders separately even when both use WeChat, preserving unknown origins and the read-only ledger', async t => {
  const f = await fixture(t, { sourceIds: ['local', 'lan'] });
  const addOrder = (id, clientSource, status, amount, sourceId = 'local') => f.add('records', {
    id, type: 'commerce-order', createdAt: new Date(timestamp).toISOString(), updatedAt: new Date(timestamp).toISOString(),
    data: { clientSource, status, amount, currency: 'CNY', paymentMethod: 'wechat_native', offer: { name: '测试充值', credits: amount * 10 },
      providerPaymentId: 'PRIVATE_TRANSACTION', payment: { url: 'https://private.invalid/pay', token: 'PRIVATE_TOKEN' } },
  }, 'owner-a', sourceId);
  addOrder(IDS[0], 'web', 'paid', 123);
  addOrder(IDS[1], 'miniapp', 'paid', 456);
  addOrder(IDS[2], undefined, 'paid', 100);
  addOrder(IDS[3], 'miniapp', 'creation_unknown', 900);
  addOrder(IDS[4], 'web', 'paid', 9999, 'lan');
  const worker = await f.start(), query = await f.api(worker);
  const path = join(f.sources[0].dataDir, 'workspace.sqlite'), before = await readFile(path);
  const all = await query('/commerce/records?sourceId=local&pageSize=1');
  assert.equal(all.status, 200); assert.equal(all.data.total, 4); assert.equal(all.data.items.length, 1);
  assert.equal(all.data.summary.paidOrderCount, 3); assert.equal(all.data.summary.paidAmountMinor, 679);
  assert.equal(all.data.summary.rechargedCredits, 6790);
  for (const [source, expected, amount] of [['web', 1, 123], ['miniapp', 2, 456], ['unknown', 1, 100]]) {
    const result = await query(`/commerce/records?sourceId=local&clientSource=${source}`);
    assert.equal(result.status, 200); assert.equal(result.data.total, expected);
    assert.equal(result.data.items.every(item => item.clientSource === source), true);
    assert.equal(result.data.summary.paidAmountMinor, amount);
    assert.equal(result.data.items[0].paymentMethod, 'wechat_native');
  }
  const pending = await query('/commerce/records?sourceId=local&clientSource=miniapp&status=creation_unknown');
  assert.equal(pending.data.total, 1); assert.equal(pending.data.items[0].status, 'creation_unknown');
  assert.equal(pending.data.summary.paidOrderCount, 0); assert.equal(pending.data.summary.paidAmountMinor, 0);
  for (const secret of ['PRIVATE_TRANSACTION', 'PRIVATE_TOKEN', 'private.invalid', 'providerPaymentId', 'payment":', f.root]) assert.equal(JSON.stringify(all.data).includes(secret), false);
  assert.deepEqual(await readFile(path), before);
  await assert.rejects(stat(join(f.sources[0].dataDir, 'instance.lock')), { code: 'ENOENT' });
});

test('filters ledger by source, date, entry type and account without inferring cash from credits or losing refund-only windows', async t => {
  const f = await fixture(t);
  const ledger = (id, entryType, units, offset, owner = 'owner-a', clientSource = 'web') => f.add('records', {
    id, type: 'commerce-ledger', createdAt: new Date(timestamp + offset).toISOString(),
    data: { entryType, units, clientSource, taskId: IDS[9], sourceId: IDS[8], description: 'PRIVATE_PROMPT' },
  }, owner);
  ledger(IDS[0], 'recharge', 10000, 0);
  ledger(IDS[1], 'consume', -120, 1000);
  ledger(IDS[2], 'refund', 20, 2000);
  ledger(IDS[3], 'consume', -200, 3000, 'owner-b', 'miniapp');
  const worker = await f.start(), query = await f.api(worker);
  const all = await query('/commerce/records?sourceId=local&kind=ledger&pageSize=2');
  assert.equal(all.data.total, 4); assert.equal(all.data.summary.netConsumedCredits, 3);
  assert.equal(all.data.summary.rechargedCredits, 100); assert.equal(all.data.summary.paidAmountMinor, 0);
  assert.deepEqual(all.data.items.map(item => item.id), [IDS[3], IDS[2]]);
  const next = await query('/commerce/records?sourceId=local&kind=ledger&pageSize=2&page=2');
  assert.deepEqual(next.data.items.map(item => item.id), [IDS[1], IDS[0]]);
  assert.equal(next.data.items[1].orderId, IDS[8]);
  const result = await query(`/commerce/records?sourceId=local&kind=ledger&clientSource=web&from=${timestamp + 2000}&to=${timestamp + 2000}&status=refund&search=owner-a`);
  assert.equal(result.status, 200); assert.equal(result.data.total, 1);
  assert.equal(result.data.items[0].deltaCredits, 0.2); assert.equal(result.data.summary.netConsumedCredits, -0.2);
  assert.equal(JSON.stringify(result.data).includes('PRIVATE_PROMPT'), false);
  assert.equal((await query('/commerce/records?sourceId=local&kind=ledger&search=PRIVATE_PROMPT')).data.total, 0);
});

test('rejects ambiguous commerce record filters before reading facts and never treats an invalid money fact as an empty ledger', async t => {
  const f = await fixture(t), worker = await f.start(), query = await f.api(worker);
  const base = '/commerce/records?sourceId=local';
  const empty = await query(base);
  assert.equal(empty.status, 200); assert.equal(empty.data.total, 0);
  for (const suffix of ['&kind=other', '&kind=ledger&status=paid', '&clientSource=wechat', '&clientSource=', '&page=0', '&page=01', '&pageSize=101', '&from=1.5', '&from=2&to=1', '&to=4102444800001', '&search=%00', '&ownerId=owner-a', '&url=http://evil.invalid', '&status=paid&status=pending', '&search=' + 'a'.repeat(129)]) {
    assert.equal((await query(base + suffix)).status, 400, suffix);
  }
  assert.equal((await query('/commerce/records?sourceId=missing')).status, 400);
  assert.equal((await query(base, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  f.add('records', { id: IDS[0], type: 'commerce-order', createdAt: new Date(timestamp).toISOString(), data: { status: 'paid', amount: 1.5, currency: 'CNY', offer: { credits: 15 } } });
  const result = await query(base);
  assert.equal(result.status, 502); assert.deepEqual(result.data, { error: { code: 'COMMERCE_RECORDS_UNAVAILABLE' } });
});

test('runs one upload at a time and coalesces overlapping scans', async t => {
  let release, began;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { began = resolve; });
  let uploads = 0, peak = 0;
  const f = await fixture(t, { uploadHook: async () => { uploads++; peak = Math.max(peak, uploads); began(); await gate; uploads--; } });
  const worker = await f.start(); f.advance(1000);
  await f.asset(IDS[0]); await f.asset(IDS[1]);
  const first = worker.scanOnce(); await started;
  assert.equal(worker.health().queue.active, 1);
  const second = worker.scanOnce();
  assert.equal(f.calls.length, 1);
  release(); await Promise.all([first, second]);
  assert.equal(f.calls.length, 2); assert.equal(peak, 1);
});

test('backs off failed storage attempts and never returns secrets or signs pending artifacts', async t => {
  const f = await fixture(t, { failure: true });
  const worker = await f.start(); f.advance(1000); await f.asset(IDS[0]);
  await worker.scanOnce();
  const query = await f.api(worker);
  const failed = await query('/artifacts?status=failed');
  assert.equal(failed.data.items[0].errorCode, 'ARCHIVE_UPLOAD_FAILED');
  assert.equal(JSON.stringify(failed.data).includes('sk-do-not-output'), false);
  assert.equal(JSON.stringify(failed.data).includes('private.example'), false);
  assert.equal((await query(`/artifacts/${failed.data.items[0].id}/link`)).status, 404);
  await worker.scanOnce(); assert.equal(f.calls.length, 1);
  f.setFailure(false); f.advance(30_000); await worker.scanOnce();
  assert.equal(f.calls.length, 2); assert.equal(worker.health().queue.archived, 1);
});

test('requires service authentication and validates pagination and exact resolve parameters before signing', async t => {
  const f = await fixture(t);
  const worker = await f.start(); f.advance(1000); await f.asset(IDS[0]); await f.asset(IDS[1]);
  await worker.scanOnce();
  const query = await f.api(worker);
  assert.equal((await query('/health', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await query('/artifacts', { method: 'POST' })).status, 405);
  assert.equal((await query('/artifacts?pageSize=101')).status, 400);
  const page = await query('/artifacts?page=2&pageSize=1&type=image&status=archived&search=Generated');
  assert.equal(page.data.items.length, 1); assert.equal(page.data.total, 2);
  const request = `/resolve?sourceId=local&ownerId=owner-a&namespace=assets&id=${IDS[0]}&method=HEAD&download=1`;
  const link = await query(request);
  assert.equal(link.status, 200); assert.equal(typeof link.data.url, 'string');
  assert.equal(f.signatures[0].method, 'HEAD'); assert.equal(f.signatures[0].disposition, 'attachment'); assert.equal(f.signatures[0].expiresSeconds, 300);
  assert.equal((await query(request + '&ownerId=owner-b')).status, 400);
  assert.equal((await query(request.replace('method=HEAD', 'method=POST'))).status, 400);
  assert.equal((await query(`/resolve?sourceId=local&ownerId=owner-b&namespace=assets&id=${IDS[0]}`)).status, 404);
});

test('rejects symlinked media and inconsistent resource owners without sending their bytes to storage', async t => {
  const f = await fixture(t);
  const worker = await f.start(); f.advance(1000);
  const foreign = join(f.root, 'foreign-secret'); await writeFile(foreign, 'private');
  await symlink(foreign, join(f.sources[0].dataDir, 'assets', IDS[0]));
  f.add('assets', { id: IDS[0], source: 'generated', mime: 'image/png', name: 'ref.png', createdAt: new Date(timestamp + 1000).toISOString() });
  await f.asset(IDS[1], { ownerId: 'owner-b' }, 'owner-a');
  await worker.scanOnce();
  assert.equal(f.calls.length, 0); assert.equal(worker.health().queue.failed, 1);
  const query = await f.api(worker);
  assert.equal((await query('/artifacts')).data.items[0].errorCode, 'LOCAL_FILE_REJECTED');
});

test('refuses to reuse a source id for a different directory or reset a damaged baseline', async t => {
  const f = await fixture(t, { sourceIds: ['local', 'lan'] });
  const worker = await f.start(); await worker.close();
  await assert.rejects(f.start({ sources: [{ id: 'local', dataDir: f.sources[1].dataDir }] }), { code: 'SOURCE_BINDING_CHANGED' });
  await writeFile(join(f.stateDir, 'index.json'), '{}', { mode: 0o600 });
  await assert.rejects(f.start(), { code: 'STATE_INVALID' });
});

test('SQL filters historical rows before the scan cap and keeps current generated assets discoverable', async t => {
  const f = await fixture(t);
  const worker = await f.start({ scanLimit: 2 });
  const old = new Date(timestamp - 1000).toISOString();
  for (const id of IDS.slice(0, 4)) {
    f.add('assets', { id, source: 'generated', mime: 'image/png', createdAt: old });
    f.add('jobs', { id, status: 'succeeded', createdAt: old, updatedAt: old, result: { videoUrl: `/api/outputs/${id}.mp4`, completedAt: old } });
    f.add('projects', { id });
  }
  f.advance(1000);
  f.add('creativeJobs', { id: IDS[7], status: 'succeeded', tool: 'image', projectId: IDS[0], updatedAt: new Date(timestamp + 1000).toISOString() });
  await f.asset(IDS[6], { taskId: IDS[7] });
  await worker.scanOnce();
  assert.equal(f.calls.length, 1);
  assert.equal(worker.health().sources[0].status, 'ready');
  const query = await f.api(worker);
  assert.equal((await query('/artifacts')).data.items[0].refs.projectId, IDS[0]);
});

test('waits for a known generating job to succeed and excludes cancelled job artifacts', async t => {
  const f = await fixture(t);
  const worker = await f.start(); f.advance(1000);
  f.add('creativeJobs', { id: IDS[7], status: 'running', updatedAt: new Date(timestamp + 1000).toISOString() });
  f.add('creativeJobs', { id: IDS[8], status: 'cancelled', updatedAt: new Date(timestamp + 1000).toISOString() });
  await f.asset(IDS[0], { taskId: IDS[7] }); await f.asset(IDS[1], { taskId: IDS[8] });
  await worker.scanOnce(); assert.equal(f.calls.length, 0);
  f.add('creativeJobs', { id: IDS[7], status: 'succeeded', updatedAt: new Date(timestamp + 1000).toISOString() });
  await worker.scanOnce(); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].id, IDS[0]);
});

test('restarts interrupted storage work without resetting the baseline or changing the resource identity', async t => {
  const f = await fixture(t);
  const worker = await f.start(); f.advance(1000); await f.asset(IDS[0]);
  await worker.scanOnce(); await worker.close();
  const path = join(f.stateDir, 'index.json');
  const original = JSON.parse(await readFile(path, 'utf8'));
  original.items[0].status = 'archiving';
  await writeFile(path, JSON.stringify(original), { mode: 0o600 });
  const restarted = await f.start(); await restarted.scanOnce();
  const current = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(current.since, original.since);
  assert.equal(current.items[0].id, original.items[0].id);
  assert.equal(current.items[0].status, 'archived');
  assert.equal(f.calls.length, 2);
});

test('pages growing collections and large job outputs, persists progress, and wraps to newly inserted earlier ids', async t => {
  const f = await fixture(t);
  const worker = await f.start({ scanLimit: 2 });
  f.advance(1000);
  for (const id of IDS.slice(2, 7)) {
    await f.asset(id);
    await writeFile(join(f.sources[0].dataDir, 'outputs', `${id}.mp4`), 'paged video');
    f.add('jobs', { id, status: 'succeeded', updatedAt: new Date(timestamp + 1000).toISOString(), result: { videoUrl: `/api/outputs/${id}.mp4` } });
    await writeFile(join(f.sources[0].dataDir, 'outputs', `${id}.png`), 'paged image');
  }
  f.add('creativeJobs', { id: IDS[2], status: 'succeeded', updatedAt: new Date(timestamp + 1000).toISOString(), outputs: IDS.slice(2, 7).map(id => ({ imageUrl: `/api/outputs/${id}.png` })) });
  await writeFile(join(f.sources[0].dataDir, 'outputs', `${IDS[7]}.png`), 'later job image');
  f.add('creativeJobs', { id: IDS[7], status: 'succeeded', updatedAt: new Date(timestamp + 1000).toISOString(), outputs: [{ imageUrl: `/api/outputs/${IDS[7]}.png` }] });
  await worker.scanOnce();
  const first = JSON.parse(await readFile(join(f.stateDir, 'index.json'), 'utf8'));
  assert.equal(first.scanCursors.local.assets, IDS[3]);
  assert.equal(first.scanCursors.local.jobs.id, IDS[3]);
  assert.equal(first.scanCursors.local.creativeJobs.outputOffset, 2);
  assert.equal(f.calls.length, 6);
  await f.asset(IDS[0]); // Behind the asset cursor: a later sweep must find it.
  await worker.close();
  const restarted = await f.start({ scanLimit: 2 });
  for (let page = 0; page < 4; page++) {
    await restarted.scanOnce();
    assert.equal(restarted.health().sources[0].status, 'ready');
  }
  assert.equal(restarted.health().since, first.since);
  assert.equal(restarted.health().queue.archived, 17);
  assert.equal(new Set(f.calls.map(call => `${call.namespace}/${call.id}`)).size, 17);
  assert.equal(f.calls.length, 17);
  assert.equal(f.calls.some(call => call.namespace === 'assets' && call.id === IDS[0]), true);
  assert.equal(f.calls.some(call => call.namespace === 'outputs' && call.id === `${IDS[7]}.png`), true);
});

test('point-checks known asset tasks outside the job page and baseline and rejects ambiguous or foreign owners', async t => {
  const f = await fixture(t);
  const worker = await f.start({ scanLimit: 1 }); f.advance(1000);
  const old = new Date(timestamp - 1000).toISOString();
  f.add('jobs', { id: IDS[0], status: 'succeeded', updatedAt: new Date(timestamp + 1000).toISOString() });
  f.add('jobs', { id: IDS[7], status: 'running', updatedAt: old });
  f.add('jobs', { id: IDS[8], status: 'succeeded', updatedAt: old }, 'foreign-owner');
  f.add('jobs', { id: IDS[9], status: 'succeeded', updatedAt: old });
  f.add('creativeJobs', { id: IDS[9], status: 'succeeded', updatedAt: old });
  f.add('jobs', { id: IDS[10], status: 'succeeded', ownerId: 'foreign-owner', updatedAt: old }, 'owner-a');
  await f.asset(IDS[1], { taskId: IDS[7] });
  await f.asset(IDS[2], { taskId: IDS[8] });
  await f.asset(IDS[3], { taskId: IDS[9] });
  await f.asset(IDS[4], { taskId: IDS[10] });
  for (let page = 0; page < 4; page++) await worker.scanOnce();
  assert.equal(f.calls.length, 0);
  f.add('jobs', { id: IDS[7], status: 'succeeded', updatedAt: old });
  await worker.scanOnce();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].id, IDS[1]);
});

test('retries indexed failures after restart without waiting for discovery to wrap or losing later pending work', async t => {
  const f = await fixture(t, { failure: true });
  const worker = await f.start({ scanLimit: 1, maxUploadsPerScan: 1 }); f.advance(1000);
  for (const id of IDS.slice(0, 6)) await f.asset(id);
  await worker.scanOnce();
  assert.equal(f.calls[0].id, IDS[0]);
  assert.equal(worker.health().queue.failed, 1);
  await worker.close();
  f.setFailure(false); f.advance(30_000);
  const restarted = await f.start({ scanLimit: 1, maxUploadsPerScan: 1 });
  await restarted.scanOnce();
  assert.equal(f.calls[1].id, IDS[0]); // Discovery is on id1, but id0 retries now.
  assert.equal(restarted.health().queue.archived, 1);
  assert.equal(restarted.health().queue.pending, 1);
  const query = await f.api(restarted);
  const retried = (await query('/artifacts?status=archived')).data.items[0];
  assert.equal(retried.attempts, 2);
  for (let page = 0; page < 5; page++) await restarted.scanOnce();
  assert.equal(restarted.health().queue.archived, 6);
  assert.equal(f.calls.length, 7);
});

test('output retries revalidate the exact current persisted reference outside its discovery page', async t => {
  const f = await fixture(t, { failure: true });
  const worker = await f.start({ scanLimit: 1, maxUploadsPerScan: 1 }); f.advance(1000);
  const when = new Date(timestamp + 1000).toISOString();
  for (const id of IDS.slice(0, 3)) {
    await writeFile(join(f.sources[0].dataDir, 'outputs', `${id}.png`), 'output retry fixture');
    f.add('jobs', { id, status: 'succeeded', updatedAt: when, outputs: [{ imageUrl: `/api/outputs/${id}.png` }] });
  }
  await worker.scanOnce(); assert.equal(f.calls[0].id, `${IDS[0]}.png`);
  f.setFailure(false); f.advance(30_000);
  await worker.scanOnce();
  assert.equal(f.calls[1].id, `${IDS[0]}.png`);
  assert.equal(worker.health().queue.archived, 1);
  // The next pending entry is indexed, then cancelled before its retry page.
  f.add('jobs', { id: IDS[1], status: 'cancelled', updatedAt: when, outputs: [{ imageUrl: `/api/outputs/${IDS[1]}.png` }] });
  await worker.scanOnce();
  assert.equal(f.calls.some(call => call.id === `${IDS[1]}.png`), false);
  assert.equal(f.calls[2].id, `${IDS[2]}.png`);
});
