// Offline planning only. No Store, filesystem, database, clock or network access.
const COLLECTIONS = ['assets', 'projects', 'jobs', 'records', 'creativeJobs'];
const SECONDARY_RECORDS = new Set(['identity-account', 'identity-session', 'commerce-ledger', 'commerce-redemption']);
const EXPECTED_UNITS = 400_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DIGEST = /^[a-f0-9]{64}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value);
const name = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);

export class UnifiedStoreMigrationError extends Error {
  constructor(code) { super(`Unified store migration rejected: ${code}`); this.name = 'UnifiedStoreMigrationError'; this.code = code; }
}
const reject = code => { throw new UnifiedStoreMigrationError(code); };
function jsonClone(value) {
  const visit = (item, depth = 0) => {
    if (depth > 150) reject('MIGRATION_INVALID_JSON');
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) { for (const child of item) visit(child, depth + 1); return; }
    if (object(item) && [Object.prototype, null].includes(Object.getPrototypeOf(item))) { for (const child of Object.values(item)) visit(child, depth + 1); return; }
    reject('MIGRATION_INVALID_JSON');
  };
  visit(value); return JSON.parse(JSON.stringify(value));
}
function same(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => same(value, right[index]));
  if (!object(left) || !object(right)) return false;
  const keys = Object.keys(left); return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}
function numberedAlias(value) {
  if (typeof value !== 'string' || value.length > 200) return undefined;
  const match = /^(.*?)([0-9]+)$/u.exec(value);
  return match?.[1] ? { prefix: match[1], number: BigInt(match[2]) } : undefined;
}
function importedAliases(primary, secondary, secondaryOwnerId, canonicalOwnerId) {
  const existingIds = new Set(entries(primary).map(({ resource }) => resource.id.toLowerCase()));
  const occupied = new Set(primary.assets.filter(asset => asset.ownerId === canonicalOwnerId && typeof asset.alias === 'string').map(asset => asset.alias));
  const maxima = new Map(), result = new Map(), conflicts = [];
  const remember = alias => { const parsed = numberedAlias(alias); if (parsed && (!maxima.has(parsed.prefix) || maxima.get(parsed.prefix) < parsed.number)) maxima.set(parsed.prefix, parsed.number); };
  for (const alias of occupied) remember(alias);
  // Reserve unchanged incoming labels first, so renumbering never steals an
  // originally free label. UUID order makes duplicate-label choices stable.
  const incoming = secondary.assets.filter(asset => asset.ownerId === secondaryOwnerId && !existingIds.has(asset.id.toLowerCase())).sort((a, b) => a.id.localeCompare(b.id));
  for (const asset of incoming) {
    if (typeof asset.alias !== 'string' || !asset.alias) continue;
    if (occupied.has(asset.alias)) conflicts.push(asset);
    else { occupied.add(asset.alias); remember(asset.alias); result.set(asset.id, asset.alias); }
  }
  for (const asset of conflicts) {
    const parsed = numberedAlias(asset.alias); if (!parsed) reject('MIGRATION_ALIAS_CONFLICT');
    const number = (maxima.get(parsed.prefix) || 0n) + 1n, alias = parsed.prefix + String(number);
    if (alias.length > 200 || occupied.has(alias)) reject('MIGRATION_ALIAS_CONFLICT');
    occupied.add(alias); maxima.set(parsed.prefix, number); result.set(asset.id, alias);
  }
  return result;
}
function priorAliasResolution(previous, incoming, assets, canonicalOwnerId) {
  if (previous.ownerId !== canonicalOwnerId || incoming.ownerId !== canonicalOwnerId) return false;
  const from = numberedAlias(incoming.alias), to = numberedAlias(previous.alias);
  if (!from || !to || from.prefix !== to.prefix || to.number <= from.number
    || !assets.some(asset => asset.id !== previous.id && asset.ownerId === canonicalOwnerId && asset.alias === incoming.alias)
    || assets.some(asset => asset.id !== previous.id && asset.ownerId === canonicalOwnerId && asset.alias === previous.alias)) return false;
  const { alias: ignoredBefore, ...before } = previous, { alias: ignoredAfter, ...after } = incoming;
  return same(before, after);
}
function checkedSnapshot(input) {
  const snapshot = jsonClone(input);
  if (!object(snapshot) || snapshot.schemaVersion !== 3 || Object.keys(snapshot).some(key => key !== 'schemaVersion' && !COLLECTIONS.includes(key))
    || COLLECTIONS.some(kind => !Array.isArray(snapshot[kind]))) reject('MIGRATION_INVALID_SNAPSHOT');
  const ids = new Set();
  for (const kind of COLLECTIONS) for (const resource of snapshot[kind]) {
    if (!object(resource) || !UUID.test(resource.id || '') || !name(resource.ownerId)) reject('MIGRATION_INVALID_RESOURCE');
    if (kind === 'records' && (!/^[a-z][a-z0-9-]{0,79}$/.test(resource.type || '') || !object(resource.data))) reject('MIGRATION_INVALID_RESOURCE');
    const id = resource.id.toLowerCase(); if (ids.has(id)) reject('MIGRATION_DUPLICATE_ID'); ids.add(id);
  }
  return snapshot;
}
const entries = snapshot => COLLECTIONS.flatMap(kind => snapshot[kind].map(resource => ({ kind, resource })));
const counts = snapshot => Object.fromEntries(COLLECTIONS.map(kind => [kind, snapshot[kind].length]));
function safeSum(values) { let sum = 0; for (const value of values) { if (!integer(value) || !integer(sum + value)) reject('MIGRATION_INVALID_UNITS'); sum += value; } return sum; }
function unknownCheckpoint(checkpoint) {
  if (!object(checkpoint)) return false;
  if (object(checkpoint.pending) && Object.entries(checkpoint.pending).some(([step, pending]) => pending && !checkpoint.taskIds?.[step] && !checkpoint.results?.[step] && !checkpoint.completed?.[step])) return true;
  if (checkpoint.videoPending && !checkpoint.videoTaskId && !checkpoint.taskId) return true;
  if (Array.isArray(checkpoint.imagePending) && checkpoint.imagePending.some(key => !checkpoint.imageTasks?.[key] && !checkpoint.imageOutputs?.[key])) return true;
  return object(checkpoint.staged) && unknownCheckpoint(checkpoint.staged);
}
function assertInactive(list, { preserveHistoricalUnknown = false } = {}) {
  let historicalUnknownCount = 0;
  for (const { kind, resource } of list) {
    if (['jobs', 'creativeJobs'].includes(kind)) {
      if (['queued', 'running'].includes(resource.status)) reject('MIGRATION_ACTIVE_STATE');
      if (resource.billingSubmission === 'unknown' || unknownCheckpoint(resource.checkpoint)) {
        // Primary jobs keep their owner, files and proofs. Preserve legacy
        // terminal uncertainty verbatim; this planner never resumes or refunds
        // them. Transferred jobs must not carry unknown submissions across owners.
        if (preserveHistoricalUnknown && ['failed', 'cancelled'].includes(resource.status)) historicalUnknownCount++;
        else reject('MIGRATION_ACTIVE_STATE');
      }
    }
    if (kind === 'records' && resource.type === 'commerce-credit' && ['reserved', 'review'].includes(resource.data.status)) reject('MIGRATION_ACTIVE_STATE');
  }
  return historicalUnknownCount;
}
function assertSemantics(snapshot) {
  const seen = new Map();
  const unique = (scope, value, id) => {
    if (value === undefined) return;
    if (!name(value)) reject('MIGRATION_INVALID_SEMANTIC_KEY');
    const key = scope + '\0' + value;
    if (seen.has(key) && seen.get(key) !== id) reject('MIGRATION_SEMANTIC_CONFLICT'); seen.set(key, id);
  };
  const paymentOwners = new Map(), accountChannels = new Map();
  for (const record of snapshot.records) {
    const data = record.data;
    if (record.type === 'commerce-redemption') { if (!DIGEST.test(data.codeHash || '')) reject('MIGRATION_INVALID_REDEMPTION'); unique('codeHash', data.codeHash, record.id); }
    if (record.type === 'identity-account') {
      if (!DIGEST.test(data.identityDigest || '') || !name(data.channel)) reject('MIGRATION_INVALID_IDENTITY');
      unique('identityDigest', data.identityDigest, record.id);
      const channelKey = record.ownerId + '\0' + data.channel;
      if (accountChannels.has(channelKey) && accountChannels.get(channelKey) !== record.id) reject('MIGRATION_IDENTITY_CONFLICT'); accountChannels.set(channelKey, record.id);
    }
    if (record.type === 'identity-session') { if (!DIGEST.test(data.tokenDigest || '')) reject('MIGRATION_INVALID_IDENTITY'); unique('sessionDigest', data.tokenDigest, record.id); }
    if (record.type === 'commerce-event') { unique('eventId', data.eventId, record.id); if (data.idempotencyKey !== undefined) unique('idempotency:' + record.ownerId + ':' + (data.kind || ''), data.idempotencyKey, record.id); }
    if (record.type === 'commerce-order') { unique('providerOrderId', data.providerOrderId, record.id); unique('orderRequest:' + record.ownerId, data.clientRequestId, record.id); }
    if (record.type === 'commerce-invoice') { unique('providerInvoiceId', data.providerInvoiceId, record.id); unique('invoiceRequest:' + record.ownerId, data.clientRequestId, record.id); }
    if (data.providerPaymentId !== undefined && ['commerce-ledger', 'commerce-order'].includes(record.type)) {
      if (!name(data.providerPaymentId)) reject('MIGRATION_INVALID_SEMANTIC_KEY');
      const business = record.ownerId + '\0' + (record.type === 'commerce-order' ? record.id : data.sourceId);
      if (paymentOwners.has(data.providerPaymentId) && paymentOwners.get(data.providerPaymentId) !== business) reject('MIGRATION_SEMANTIC_CONFLICT'); paymentOwners.set(data.providerPaymentId, business);
    }
  }
}
function assertReferences(snapshot, canonicalOwnerId, nowMs) {
  const byId = new Map(entries(snapshot).map(entry => [entry.resource.id, entry]));
  const ref = (id, ownerId, kind, type) => {
    const found = byId.get(id);
    if (!UUID.test(id || '') || !found || found.resource.ownerId !== ownerId || kind && found.kind !== kind || type && found.resource.type !== type) reject('MIGRATION_BROKEN_REFERENCE');
    return found.resource;
  };
  const ledgers = snapshot.records.filter(record => record.type === 'commerce-ledger');
  const grants = ledgers.filter(record => ['subscription', 'recharge', 'redeem'].includes(record.data.entryType));
  const grantSources = new Set();
  for (const record of snapshot.records) {
    const data = record.data;
    if (record.type === 'identity-session') {
      ref(data.accountId, record.ownerId, 'records', 'identity-account');
      if (!integer(data.expiresAt) || data.expiresAt < 0 || data.revokedAt !== undefined && (!integer(data.revokedAt) || data.revokedAt < 0)) reject('MIGRATION_INVALID_IDENTITY');
    }
    if (record.type === 'commerce-redemption') {
      if (!name(data.codeId) || typeof data.credits !== 'number' || data.credits <= 0 || !integer(Math.round(data.credits * 100)) || Math.abs(data.credits * 100 - Math.round(data.credits * 100)) > 1e-6) reject('MIGRATION_INVALID_REDEMPTION');
      const matching = grants.filter(grant => grant.ownerId === record.ownerId && grant.data.sourceId === record.id && grant.data.entryType === 'redeem');
      if (matching.length !== 1 || matching[0].data.units !== Math.round(data.credits * 100)) reject('MIGRATION_BROKEN_GRANT');
    }
  }
  for (const ledger of ledgers) {
    const data = ledger.data;
    if (!['subscription', 'recharge', 'redeem', 'consume', 'refund', 'expire'].includes(data.entryType) || !['subscription', 'recharge'].includes(data.bucket) || !integer(data.units) || data.units === 0) reject('MIGRATION_INVALID_LEDGER');
    const grant = ['subscription', 'recharge', 'redeem'].includes(data.entryType);
    if (grant) {
      if (data.units <= 0 || data.grantId !== undefined || data.expiryOf !== undefined || typeof data.expiresAt !== 'string' || !Number.isFinite(Date.parse(data.expiresAt))) reject('MIGRATION_INVALID_GRANT');
      const source = ref(data.sourceId, ledger.ownerId, 'records', data.entryType === 'redeem' ? 'commerce-redemption' : 'commerce-order');
      if (data.entryType !== 'redeem' && source.data.status !== 'paid') reject('MIGRATION_BROKEN_GRANT');
      const key = ledger.ownerId + '\0' + data.sourceId; if (grantSources.has(key)) reject('MIGRATION_SEMANTIC_CONFLICT'); grantSources.add(key);
      const remaining = safeSum([data.units, ...ledgers.filter(item => item.id !== ledger.id && (item.data.grantId === ledger.id || item.data.expiryOf === ledger.id)).map(item => item.data.units)]);
      if (remaining < 0 || remaining > data.units) reject('MIGRATION_INVALID_GRANT');
      if (ledger.ownerId === canonicalOwnerId && remaining > 0 && Date.parse(data.expiresAt) <= nowMs) reject('MIGRATION_EXPIRED_UNSETTLED_GRANT');
    } else {
      if (['consume', 'expire'].includes(data.entryType) ? data.units >= 0 : data.units <= 0) reject('MIGRATION_INVALID_LEDGER');
      const original = ref(data.grantId, ledger.ownerId, 'records', 'commerce-ledger');
      if (!grants.some(item => item.id === original.id) || original.data.bucket !== data.bucket) reject('MIGRATION_BROKEN_GRANT');
      if (data.entryType === 'expire') { if (data.expiryOf !== original.id) reject('MIGRATION_BROKEN_REFERENCE'); }
      if (data.entryType === 'consume' || data.entryType === 'refund') { const credit = ref(data.reservationId, ledger.ownerId, 'records', 'commerce-credit'); if (credit.data.taskId !== data.taskId) reject('MIGRATION_BROKEN_REFERENCE'); }
    }
    if (data.taskId !== undefined) { const task = ref(data.taskId, ledger.ownerId); if (!['jobs', 'creativeJobs'].includes(byId.get(task.id).kind)) reject('MIGRATION_BROKEN_REFERENCE'); }
    if (data.expiryOf !== undefined) ref(data.expiryOf, ledger.ownerId, 'records', 'commerce-ledger');
    if (data.sourceId !== undefined) ref(data.sourceId, ledger.ownerId, 'records');
  }
}

/** Plan the specifically-authorized 2000 + 2000 test-wallet merge. The caller
 * owns offline backups, file copying, SQLite owner_id writes and the private
 * metadata idempotency marker. Reports contain counts, never identity material.
 */
export function planUnifiedStoreMigration({ primarySnapshot, secondarySnapshot, secondaryOwnerId, canonicalOwnerId, migrationId, nowMs } = {}) {
  if (canonicalOwnerId !== 'local' || !name(secondaryOwnerId) || secondaryOwnerId === canonicalOwnerId || secondaryOwnerId === '__identity__'
    || typeof migrationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/.test(migrationId)
    || !integer(nowMs) || nowMs < 0 || !Number.isFinite(new Date(nowMs).getTime())) reject('MIGRATION_INVALID_INPUT');
  const primary = checkedSnapshot(primarySnapshot), secondary = checkedSnapshot(secondarySnapshot);
  const selected = entries(secondary).filter(({ resource }) => resource.ownerId === secondaryOwnerId);
  if (!selected.length || !selected.some(({ kind, resource }) => kind === 'records' && resource.type === 'identity-account' && resource.data.channel === 'wechat')) reject('MIGRATION_SELECTED_OWNER_MISSING');
  const preservedHistoricalUnknownCount = assertInactive(entries(primary), { preserveHistoricalUnknown: true }); assertInactive(selected);
  if (selected.some(({ kind, resource }) => !['assets', 'creativeJobs'].includes(kind) && !(kind === 'records' && SECONDARY_RECORDS.has(resource.type)))) reject('MIGRATION_UNSUPPORTED_RESOURCE');
  if (primary.records.some(record => record.ownerId === canonicalOwnerId && ['commerce-order', 'commerce-invoice'].includes(record.type))) reject('MIGRATION_CASH_UNSUPPORTED');
  const snapshot = jsonClone(primary), existing = new Map(entries(snapshot).map(entry => [entry.resource.id.toLowerCase(), entry]));
  const aliases = importedAliases(primary, secondary, secondaryOwnerId, canonicalOwnerId);
  const imported = Object.fromEntries(COLLECTIONS.map(kind => [kind, 0])), deduplicated = { ...imported }, excluded = { ...imported };
  let revokedSessions = 0, deduplicatedLedgerUnits = 0, aliasRenamedCount = 0;
  for (const { kind, resource } of entries(secondary)) {
    if (resource.ownerId !== secondaryOwnerId) { excluded[kind]++; continue; }
    const migrated = { ...resource, ownerId: canonicalOwnerId };
    if (kind === 'records' && resource.type === 'identity-session') { migrated.data = { ...resource.data, revokedAt: nowMs }; revokedSessions++; }
    const previous = existing.get(resource.id.toLowerCase());
    if (previous) {
      if (previous.kind !== kind || !(same(previous.resource, migrated) || kind === 'assets' && priorAliasResolution(previous.resource, migrated, primary.assets, canonicalOwnerId))) reject('MIGRATION_UUID_CONFLICT');
      deduplicated[kind]++; if (kind === 'records' && resource.type === 'commerce-ledger') deduplicatedLedgerUnits = safeSum([deduplicatedLedgerUnits, resource.data.units]);
    } else {
      if (kind === 'assets' && aliases.has(resource.id) && aliases.get(resource.id) !== resource.alias) { migrated.alias = aliases.get(resource.id); aliasRenamedCount++; }
      snapshot[kind].push(migrated); existing.set(resource.id.toLowerCase(), { kind, resource: migrated }); imported[kind]++;
    }
  }
  assertSemantics(snapshot); assertReferences(snapshot, canonicalOwnerId, nowMs);
  const balance = (value, owner) => safeSum(value.records.filter(record => record.ownerId === owner && record.type === 'commerce-ledger').map(record => record.data.units));
  const primaryUnits = balance(primary, canonicalOwnerId), secondaryUnits = balance(secondary, secondaryOwnerId), expectedUnits = safeSum([primaryUnits, secondaryUnits, -deduplicatedLedgerUnits]), finalUnits = balance(snapshot, canonicalOwnerId);
  if (finalUnits !== expectedUnits || finalUnits !== EXPECTED_UNITS) reject('MIGRATION_BALANCE_MISMATCH');
  const grantCount = (value, owner) => value.records.filter(record => record.ownerId === owner && record.type === 'commerce-ledger' && ['subscription', 'recharge', 'redeem'].includes(record.data.entryType)).length;
  return { snapshot, report: { schema: 1, migrationId, asOf: new Date(nowMs).toISOString(), owners: { primary: 'WebLocal', secondary: 'MiniWechatA', canonical: 'WebLocal' },
    resources: { primaryBefore: counts(primary), secondaryBefore: counts(secondary), imported, deduplicated, excluded, after: counts(snapshot) },
    balanceUnits: { primaryBefore: primaryUnits, secondarySelected: secondaryUnits, deduplicatedLedger: deduplicatedLedgerUnits, expectedAfter: expectedUnits, after: finalUnits },
    grants: { primaryBefore: grantCount(primary, canonicalOwnerId), secondarySelected: grantCount(secondary, secondaryOwnerId), after: grantCount(snapshot, canonicalOwnerId), manufactured: 0 },
    revokedSecondarySessions: revokedSessions, preservedHistoricalUnknownCount, aliasRenamedCount, cashOrdersImported: 0, clientSourceRewritten: false, historicalProofsRewritten: false,
    checks: { noActiveTasksOrReservations: true, transferredUnknownSubmissionsRejected: true, uniqueResourceIds: true, uniqueFinancialAndIdentityKeys: true, grantAndLedgerReferencesValid: true, finalBalance4000Credits: true },
    warnings: ['SECONDARY_SESSIONS_REQUIRE_FRESH_LOGIN', 'IDENTITY_HMAC_DEPENDS_ON_RETAINED_SECRET_AND_APP_ID', 'LEGACY_CLIENT_SOURCE_REMAINS_UNKNOWN', ...(preservedHistoricalUnknownCount ? ['PRIMARY_TERMINAL_UNKNOWN_SUBMISSIONS_PRESERVED_WITHOUT_REPLAY'] : [])] } };
}
