import test from 'node:test';
import assert from 'node:assert/strict';
import { planUnifiedStoreMigration } from './unified-store-migration.mjs';

const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const secondaryOwnerId = 'user_' + id(900), nowMs = Date.parse('2026-10-27T06:00:00Z');
const expiresAt = '2027-01-01T00:00:00.000Z', createdAt = '2026-10-01T00:00:00.000Z';
const empty = () => ({ schemaVersion: 3, assets: [], projects: [], jobs: [], records: [], creativeJobs: [] });
const record = (n, ownerId, type, data) => ({ id: id(n), ownerId, type, data, archived: false, title: 'private historical record', createdAt, updatedAt: createdAt });
function fixture() {
  const primarySnapshot = empty(), secondarySnapshot = empty();
  primarySnapshot.assets.push({ id: id(1), ownerId: 'local', name: 'primary asset', mime: 'image/png', url: '/api/assets/' + id(1) + '/file' });
  primarySnapshot.records.push(record(2, 'local', 'commerce-redemption', { codeHash: '1'.repeat(64), codeId: 'web-test-credit', credits: 2000, purpose: 'local-test-credit' }),
    record(3, 'local', 'commerce-ledger', { entryType: 'redeem', bucket: 'recharge', units: 200000, sourceId: id(2), expiresAt }),
    record(4, 'local', 'text-input-snapshot', { bindingFingerprint: '4'.repeat(64), metadata: { binding: { ownerId: 'local' } } }));
  primarySnapshot.creativeJobs.push({ id: id(5), ownerId: 'local', status: 'succeeded', tool: 'chat', metadata: { proof: 'retained-primary-proof' } });
  secondarySnapshot.assets.push({ id: id(11), ownerId: secondaryOwnerId, name: 'secondary asset', mime: 'image/png', url: '/api/assets/' + id(11) + '/file' });
  secondarySnapshot.creativeJobs.push({ id: id(12), ownerId: secondaryOwnerId, status: 'succeeded', tool: 'chat',
    metadata: { ownerId: secondaryOwnerId, userId: secondaryOwnerId, privatePrompt: 'do-not-put-in-report', originalProof: { ownerId: secondaryOwnerId, requestHash: '8'.repeat(64), pricingSnapshot: { creditsPerCny: 200, originalCurrency: 'USD' } } },
    textPreparation: { id: id(99), requestHash: '8'.repeat(64), bindingFingerprint: '9'.repeat(64) }, checkpoint: { completed: { text: true }, results: { text: { content: 'historical completed answer' } } } });
  secondarySnapshot.records.push(record(13, secondaryOwnerId, 'identity-account', { channel: 'wechat', identityDigest: 'a'.repeat(64), masked: '已绑定微信', appId: 'retained-app-scope' }),
    record(14, secondaryOwnerId, 'identity-session', { accountId: id(13), transport: 'bearer', tokenDigest: 'b'.repeat(64), expiresAt: nowMs + 86400000, agreementAcceptedAt: nowMs - 1000 }),
    record(15, secondaryOwnerId, 'commerce-redemption', { codeHash: '2'.repeat(64), codeId: 'mini-test-credit', credits: 2000, purpose: 'local-test-credit' }),
    record(16, secondaryOwnerId, 'commerce-ledger', { entryType: 'redeem', bucket: 'recharge', units: 200000, sourceId: id(15), expiresAt }),
    record(17, '__identity__', 'identity-wechat-attempt', { codeDigest: 'c'.repeat(64), expiresAt: nowMs + 1000 }));
  return { primarySnapshot, secondarySnapshot, secondaryOwnerId, canonicalOwnerId: 'local', migrationId: 'unified-local-20261027', nowMs };
}
const rejects = (input, code) => assert.throws(() => planUnifiedStoreMigration(input), error => error.name === 'UnifiedStoreMigrationError' && (!code || error.code === code) && !/do-not-put-in-report|user_|[ab]{64}/.test(error.message));
const find = (snapshot, number) => [...snapshot.assets, ...snapshot.projects, ...snapshot.jobs, ...snapshot.records, ...snapshot.creativeJobs].find(value => value.id === id(number));

test('selected mini resources become canonical without manufacturing grants or rewriting historical nested proofs/source', () => {
  const input = fixture(), before = JSON.stringify(input), { snapshot, report } = planUnifiedStoreMigration(input);
  assert.equal(JSON.stringify(input), before, 'pure function must not mutate either source');
  for (const kind of ['assets', 'projects', 'jobs', 'records', 'creativeJobs']) assert.deepEqual(snapshot[kind].slice(0, input.primarySnapshot[kind].length), input.primarySnapshot[kind]);
  assert.equal(find(snapshot, 11).ownerId, 'local'); assert.equal(find(snapshot, 12).ownerId, 'local');
  assert.deepEqual(find(snapshot, 12).metadata, find(input.secondarySnapshot, 12).metadata);
  assert.deepEqual(find(snapshot, 12).textPreparation, find(input.secondarySnapshot, 12).textPreparation);
  assert.deepEqual(find(snapshot, 16).data, find(input.secondarySnapshot, 16).data);
  assert.equal(Object.hasOwn(find(snapshot, 16).data, 'clientSource'), false); assert.equal(Object.hasOwn(find(snapshot, 14).data, 'clientSource'), false);
  assert.deepEqual(find(snapshot, 13).data, find(input.secondarySnapshot, 13).data);
  assert.equal(find(snapshot, 14).data.revokedAt, nowMs); assert.equal(find(snapshot, 14).createdAt, createdAt); assert.equal(find(snapshot, 14).updatedAt, createdAt);
  assert.equal(find(snapshot, 17), undefined, 'ephemeral identity attempt stays in the old backup');
  assert.equal(report.balanceUnits.after, 400000); assert.equal(report.grants.manufactured, 0); assert.equal(report.grants.after, 2);
  assert.equal(report.cashOrdersImported, 0); assert.equal(report.revokedSecondarySessions, 1); assert.equal(report.resources.excluded.records, 1);
  assert.equal(snapshot.records.length, 7);
  const publicReport = JSON.stringify(report); assert.doesNotMatch(publicReport, /do-not-put-in-report|user_|[ab]{64}|retained-app-scope|private historical record/);
  assert.equal(snapshot.records.some(value => value.type.includes('migration')), false, 'private CLI metadata owns the migration marker');
});

test('same-ID identical normalized payload is idempotent and does not count the grant twice', () => {
  const input = fixture(), first = planUnifiedStoreMigration(input), second = planUnifiedStoreMigration({ ...input, primarySnapshot: first.snapshot });
  assert.deepEqual(second.snapshot, first.snapshot);
  assert.equal(second.report.balanceUnits.primaryBefore, 400000); assert.equal(second.report.balanceUnits.secondarySelected, 200000);
  assert.equal(second.report.balanceUnits.deduplicatedLedger, 200000); assert.equal(second.report.balanceUnits.after, 400000);
  assert.equal(Object.values(second.report.resources.imported).reduce((a, b) => a + b), 0);
});

test('selection excludes other owners and internal challenges without merging their wallets or identities', () => {
  const input = fixture(); input.secondarySnapshot.assets.push({ id: id(30), ownerId: 'someone-else', name: 'not-selected' });
  input.secondarySnapshot.records.push(record(31, 'someone-else', 'identity-account', { channel: 'wechat', identityDigest: 'd'.repeat(64) }), record(32, '__identity__', 'identity-challenge', { masked: 'not-for-report' }));
  const { snapshot, report } = planUnifiedStoreMigration(input);
  assert.equal(find(snapshot, 30), undefined); assert.equal(find(snapshot, 31), undefined); assert.equal(find(snapshot, 32), undefined);
  assert.equal(report.resources.excluded.assets, 1); assert.equal(report.resources.excluded.records, 3);
});

test('invalid schema/JSON/IDs/owner/canonical input fail without echoing payload', () => {
  for (const modify of [input => input.canonicalOwnerId = secondaryOwnerId, input => input.secondaryOwnerId = 'local', input => input.secondaryOwnerId = '__identity__', input => input.nowMs = NaN,
    input => input.migrationId = 'bad/id', input => input.primarySnapshot.schemaVersion = 2, input => delete input.primarySnapshot.assets,
    input => input.secondarySnapshot.assets[0].id = '../private', input => input.secondarySnapshot.assets[0].ownerId = '', input => input.secondarySnapshot.assets[0].size = Infinity,
    input => input.secondarySnapshot.assets[0].fn = () => {}, input => input.primarySnapshot.records.push(structuredClone(input.primarySnapshot.records[0]))]) {
    const input = fixture(); modify(input); rejects(input);
  }
});

test('queued/running, unknown submission, unresolved checkpoint and active credit prevent migration', () => {
  for (const modify of [input => input.secondarySnapshot.creativeJobs[0].status = 'queued', input => input.primarySnapshot.creativeJobs[0].status = 'running',
    input => input.secondarySnapshot.creativeJobs[0].billingSubmission = 'unknown', input => input.primarySnapshot.creativeJobs[0].checkpoint = { pending: { text: true } },
    input => input.primarySnapshot.creativeJobs[0].checkpoint = { videoPending: true }, input => input.primarySnapshot.creativeJobs[0].checkpoint = { staged: { imagePending: ['image:0'] } },
    input => input.primarySnapshot.records.push(record(40, 'local', 'commerce-credit', { status: 'reserved' })), input => input.primarySnapshot.records.push(record(40, 'local', 'commerce-credit', { status: 'review' }))]) {
    const input = fixture(); modify(input); rejects(input, 'MIGRATION_ACTIVE_STATE');
  }
});

test('known completed checkpoint proof is preserved and never re-signed or recursively owner-remapped', () => {
  const input = fixture(), original = input.secondarySnapshot.creativeJobs[0];
  original.checkpoint.pending = { text: true };
  const migrated = find(planUnifiedStoreMigration(input).snapshot, 12);
  assert.deepEqual(migrated.checkpoint, original.checkpoint); assert.equal(migrated.metadata.ownerId, secondaryOwnerId);
  assert.equal(migrated.metadata.originalProof.pricingSnapshot.creditsPerCny, 200);
});

test('primary failed/cancelled historical unknown submissions stay byte-for-byte intact and are only counted', () => {
  const input = fixture();
  input.primarySnapshot.creativeJobs.push({ id: id(40), ownerId: 'local', status: 'failed', mode: 'live', tool: 'image', billingSubmission: 'none', checkpoint: { pending: { 'image:0:0': true }, taskIds: {}, results: {} }, error: 'historical unknown image submission' },
    { id: id(41), ownerId: 'local', status: 'cancelled', mode: 'live', tool: 'director', billingSubmission: 'none', checkpoint: { pending: { text: true }, taskIds: {}, results: {} }, error: 'historical unknown director submission' });
  const originals = input.primarySnapshot.creativeJobs.map(value => JSON.stringify(value));
  const { snapshot, report } = planUnifiedStoreMigration(input);
  assert.deepEqual(snapshot.creativeJobs.slice(0, originals.length).map(value => JSON.stringify(value)), originals);
  assert.equal(report.preservedHistoricalUnknownCount, 2); assert.ok(report.warnings.includes('PRIMARY_TERMINAL_UNKNOWN_SUBMISSIONS_PRESERVED_WITHOUT_REPLAY'));
  assert.equal(report.balanceUnits.after, 400000);
  assert.equal(snapshot.records.some(value => value.type === 'commerce-credit'), false);
});

test('the same failed/cancelled unknown checkpoint cannot transfer owner, and queued work on either side still blocks', () => {
  for (const status of ['failed', 'cancelled']) {
    const input = fixture(); Object.assign(input.secondarySnapshot.creativeJobs[0], { status, billingSubmission: 'none', checkpoint: { pending: { text: true }, taskIds: {}, results: {} } });
    rejects(input, 'MIGRATION_ACTIVE_STATE');
  }
  for (const side of ['primarySnapshot', 'secondarySnapshot']) {
    const input = fixture(); input[side].creativeJobs[0].status = 'queued'; rejects(input, 'MIGRATION_ACTIVE_STATE');
  }
  const credit = fixture(); credit.primarySnapshot.creativeJobs[0].status = 'failed'; credit.primarySnapshot.creativeJobs[0].checkpoint = { pending: { text: true } };
  credit.primarySnapshot.records.push(record(40, 'local', 'commerce-credit', { status: 'review' })); rejects(credit, 'MIGRATION_ACTIVE_STATE');
});

test('new selected record types, cash records, projects/jobs and private snapshot bodies require separate review', () => {
  for (const type of ['draft', 'role', 'commerce-order', 'commerce-credit', 'commerce-event', 'text-input-snapshot']) {
    const input = fixture(); input.secondarySnapshot.records.push(record(40, secondaryOwnerId, type, {})); rejects(input, 'MIGRATION_UNSUPPORTED_RESOURCE');
  }
  for (const kind of ['projects', 'jobs']) { const input = fixture(); input.secondarySnapshot[kind].push({ id: id(40), ownerId: secondaryOwnerId, status: 'succeeded' }); rejects(input, 'MIGRATION_UNSUPPORTED_RESOURCE'); }
  const input = fixture(); input.primarySnapshot.records.push(record(40, 'local', 'commerce-order', { status: 'paid', amount: 1, currency: 'CNY' })); rejects(input, 'MIGRATION_CASH_UNSUPPORTED');
});

test('UUID collision refuses different payload or resource kind; collisions are not silently overwritten', () => {
  const input = fixture(); input.secondarySnapshot.assets[0].id = input.primarySnapshot.assets[0].id; rejects(input, 'MIGRATION_UUID_CONFLICT');
  const other = fixture(); other.secondarySnapshot.assets[0].id = other.primarySnapshot.records[0].id; rejects(other, 'MIGRATION_UUID_CONFLICT');
});

test('distinct UUIDs cannot duplicate a redeemed code, identity digest, session digest or event ID', () => {
  const sameCode = fixture(); find(sameCode.secondarySnapshot, 15).data.codeHash = find(sameCode.primarySnapshot, 2).data.codeHash; rejects(sameCode, 'MIGRATION_SEMANTIC_CONFLICT');
  const identity = fixture(); identity.primarySnapshot.records.push(record(40, 'other-owner', 'identity-account', { channel: 'wechat', identityDigest: 'a'.repeat(64) })); rejects(identity, 'MIGRATION_SEMANTIC_CONFLICT');
  const session = fixture(); session.primarySnapshot.records.push(record(40, 'local', 'identity-session', { accountId: id(13), tokenDigest: 'b'.repeat(64), expiresAt: nowMs + 1000 })); rejects(session, 'MIGRATION_SEMANTIC_CONFLICT');
  const event = fixture(); event.primarySnapshot.records.push(record(40, 'local', 'commerce-event', { eventId: 'same-event' }), record(41, 'local', 'commerce-event', { eventId: 'same-event' })); rejects(event, 'MIGRATION_SEMANTIC_CONFLICT');
});

test('different identities cannot become two accounts of the same channel on the canonical owner', () => {
  const input = fixture(); input.primarySnapshot.records.push(record(40, 'local', 'identity-account', { channel: 'wechat', identityDigest: 'e'.repeat(64) }));
  rejects(input, 'MIGRATION_IDENTITY_CONFLICT');
});

test('provider payment natural keys and grant source keys cannot fund the merged wallet twice', () => {
  const payment = fixture(); find(payment.primarySnapshot, 3).data.providerPaymentId = 'same-private-payment'; find(payment.secondarySnapshot, 16).data.providerPaymentId = 'same-private-payment'; rejects(payment, 'MIGRATION_SEMANTIC_CONFLICT');
  const source = fixture(); source.primarySnapshot.records.push(record(40, 'local', 'commerce-ledger', { ...find(source.primarySnapshot, 3).data })); rejects(source);
});

test('identity session must still reference its imported same-owner account', () => {
  for (const accountId of [id(999), id(2)]) { const input = fixture(); find(input.secondarySnapshot, 14).data.accountId = accountId; rejects(input, 'MIGRATION_BROKEN_REFERENCE'); }
  const input = fixture(); find(input.secondarySnapshot, 14).data.expiresAt = 'not-a-number'; rejects(input, 'MIGRATION_INVALID_IDENTITY');
});

test('redemption credit amounts and every grant source/reference are checked before balance acceptance', () => {
  for (const modify of [input => find(input.secondarySnapshot, 16).data.sourceId = id(999), input => find(input.secondarySnapshot, 16).data.sourceId = id(2),
    input => find(input.secondarySnapshot, 16).data.sourceId = id(13), input => find(input.secondarySnapshot, 15).data.credits = 2001,
    input => find(input.secondarySnapshot, 16).data.grantId = id(3), input => find(input.secondarySnapshot, 16).data.units = 200000.1,
    input => find(input.secondarySnapshot, 16).data.units = '200000', input => find(input.secondarySnapshot, 16).data.expiresAt = 'invalid']) {
    const input = fixture(); modify(input); rejects(input);
  }
});

test('consume/refund/expiry children cannot refer to missing or cross-owner grants/reservations/tasks', () => {
  for (const data of [
    { entryType: 'consume', units: -1, grantId: id(999), reservationId: id(50), taskId: id(5) },
    { entryType: 'refund', units: 1, grantId: id(3), reservationId: id(999), taskId: id(5) },
    { entryType: 'expire', units: -1, grantId: id(3), expiryOf: id(999) },
  ]) { const input = fixture(); input.primarySnapshot.records.push(record(40, 'local', 'commerce-ledger', { bucket: 'recharge', ...data })); rejects(input); }
});

test('expired still-positive grant cannot promise a 4000-credit available wallet, and final unit total must match authorization', () => {
  const expired = fixture(); find(expired.secondarySnapshot, 16).data.expiresAt = new Date(nowMs - 1).toISOString(); rejects(expired, 'MIGRATION_EXPIRED_UNSETTLED_GRANT');
  const amount = fixture(); find(amount.secondarySnapshot, 15).data.credits = 1999; find(amount.secondarySnapshot, 16).data.units = 199900; rejects(amount, 'MIGRATION_BALANCE_MISMATCH');
});

test('new source stays exactly as supplied; missing/legacy sources and timestamps are never synthesized', () => {
  const input = fixture(); find(input.primarySnapshot, 3).data.clientSource = 'unknown'; find(input.secondarySnapshot, 16).data.clientSource = 'miniapp'; find(input.secondarySnapshot, 14).data.clientSource = 'legacy-untrusted';
  const output = planUnifiedStoreMigration(input).snapshot;
  assert.equal(find(output, 3).data.clientSource, 'unknown'); assert.equal(find(output, 16).data.clientSource, 'miniapp'); assert.equal(find(output, 14).data.clientSource, 'legacy-untrusted');
  assert.equal(Object.hasOwn(find(output, 15).data, 'clientSource'), false); assert.equal(find(output, 15).createdAt, createdAt); assert.equal(find(output, 16).data.expiresAt, expiresAt);
});

test('only conflicting imported canonical aliases are renumbered using the original image/video prefixes', () => {
  const input = fixture(); input.primarySnapshot.assets[0].alias = '@图片1';
  input.primarySnapshot.assets.push({ id: id(6), ownerId: 'local', kind: 'product', alias: '@图片9' }, { id: id(7), ownerId: 'local', kind: 'reference', alias: '@视频1' });
  input.secondarySnapshot.assets[0].alias = '@图片1'; input.secondarySnapshot.assets.push({ id: id(18), ownerId: secondaryOwnerId, kind: 'reference', alias: '@视频1', name: 'retained name', url: '/api/assets/' + id(18) + '/file' });
  input.secondarySnapshot.creativeJobs[0].prompt = '旧提示词 @图片1 和 @视频1 不重写';
  const originalPrimary = JSON.stringify(input.primarySnapshot), originalJob = structuredClone(input.secondarySnapshot.creativeJobs[0]);
  const first = planUnifiedStoreMigration(input);
  assert.equal(find(first.snapshot, 11).alias, '@图片10'); assert.equal(find(first.snapshot, 18).alias, '@视频2'); assert.equal(first.report.aliasRenamedCount, 2);
  assert.equal(find(first.snapshot, 18).name, 'retained name'); assert.equal(find(first.snapshot, 18).url, '/api/assets/' + id(18) + '/file');
  assert.equal(JSON.stringify(input.primarySnapshot), originalPrimary);
  for (const kind of ['assets', 'projects', 'jobs', 'records', 'creativeJobs']) assert.deepEqual(first.snapshot[kind].slice(0, input.primarySnapshot[kind].length), input.primarySnapshot[kind]);
  assert.equal(find(first.snapshot, 12).prompt, originalJob.prompt); assert.deepEqual(find(first.snapshot, 12).metadata, originalJob.metadata); assert.deepEqual(find(first.snapshot, 12).textPreparation, originalJob.textPreparation);
  const again = planUnifiedStoreMigration({ ...input, primarySnapshot: first.snapshot }); assert.deepEqual(again.snapshot, first.snapshot); assert.equal(again.report.aliasRenamedCount, 0);
});

test('another primary owner using the same alias does not conflict with the canonical imported asset', () => {
  const input = fixture(); input.primarySnapshot.assets[0].alias = '@图片2'; input.primarySnapshot.assets.push({ id: id(6), ownerId: 'other-owner', alias: '@图片1' }); input.secondarySnapshot.assets[0].alias = '@图片1';
  const { snapshot, report } = planUnifiedStoreMigration(input); assert.equal(find(snapshot, 11).alias, '@图片1'); assert.equal(find(snapshot, 6).alias, '@图片1'); assert.equal(report.aliasRenamedCount, 0);
});

test('unconflicted incoming labels are reserved before renumbering and UUID order makes results stable', () => {
  const input = fixture(); input.primarySnapshot.assets[0].alias = '@图片1'; input.secondarySnapshot.assets[0].alias = '@图片1';
  input.secondarySnapshot.assets.push({ id: id(18), ownerId: secondaryOwnerId, alias: '@图片1' }, { id: id(19), ownerId: secondaryOwnerId, alias: '@图片2' });
  const first = planUnifiedStoreMigration(input); assert.equal(find(first.snapshot, 11).alias, '@图片3'); assert.equal(find(first.snapshot, 18).alias, '@图片4'); assert.equal(find(first.snapshot, 19).alias, '@图片2');
  input.secondarySnapshot.assets.reverse(); const reordered = planUnifiedStoreMigration(input);
  for (const number of [11, 18, 19]) assert.equal(find(reordered.snapshot, number).alias, find(first.snapshot, number).alias);
});

test('unresolvable custom alias collisions require explicit review rather than inventing a kind label', () => {
  const input = fixture(); input.primarySnapshot.assets[0].alias = '@私有标签'; input.secondarySnapshot.assets[0].alias = '@私有标签'; rejects(input, 'MIGRATION_ALIAS_CONFLICT');
});
