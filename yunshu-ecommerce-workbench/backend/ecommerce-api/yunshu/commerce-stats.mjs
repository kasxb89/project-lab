import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SOURCES = ['web', 'miniapp', 'unknown'];
const MAX_RECORDS = 100_000;
const invalid = () => { throw new Error('COMMERCE_STATS_UNAVAILABLE'); };
const integer = value => Number.isSafeInteger(value);
const add = (left, right) => { const result = left + right; if (!integer(result)) invalid(); return result; };

// This is a projection of persisted facts, not a second Commerce instance.
// Never import Store/createCommerce: their initialization and summary paths can
// migrate, recover tasks, expire grants and persist the entire live database.
export async function readCommerceStats(source, now = Date.now) {
  const databasePath = join(source.dataDir, 'workspace.sqlite');
  if (!(await lstat(databasePath)).isFile()) invalid();
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=150; PRAGMA trusted_schema=OFF; BEGIN;');
    const totals = Object.fromEntries(SOURCES.map(key => [key, {
      paidOrderCount: 0, paidAmountMinor: 0, rechargedCredits: 0, redeemedCredits: 0,
      consumedCredits: 0, refundedCredits: 0, netConsumedCredits: 0,
      pendingReservedCredits: 0, reviewCredits: 0, settledConsumedCredits: 0,
    }]));
    // Only this whitelist is materialized. Owner/id fields verify consistency
    // locally; raw payloads, payment references, prompts and keys are not read.
    const fields = { payloadId: 'id', payloadOwner: 'ownerId', type: 'type',
      clientSource: 'data.clientSource', status: 'data.status', currency: 'data.currency',
      amount: 'data.amount', entryType: 'data.entryType', units: 'data.units',
      reservedUnits: 'data.reservedUnits', actualUnits: 'data.actualUnits' };
    const document = "CASE WHEN json_valid(payload) THEN payload ELSE '{}' END";
    const projection = Object.entries(fields).map(([alias, path]) => `json_extract(${document}, '$.${path}') AS "${alias}"`).join(',');
    const rows = database.prepare(`SELECT id,owner_id,json_valid(payload) AS valid,${projection} FROM resources WHERE kind='records' LIMIT ?`).iterate(MAX_RECORDS + 1);
    let count = 0, balanceUnits = 0;
    const started = performance.now();
    for (const row of rows) {
      if (++count > MAX_RECORDS || performance.now() - started > 1500 || !row.valid) invalid();
      if (!['commerce-order', 'commerce-ledger', 'commerce-credit'].includes(row.type)) continue;
      if (typeof row.owner_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(row.owner_id) || row.payloadId !== row.id || row.payloadOwner !== row.owner_id) invalid();
      const total = totals[SOURCES.includes(row.clientSource) ? row.clientSource : 'unknown'];
      if (row.type === 'commerce-order') {
        if (row.status !== 'paid') continue;
        if (row.currency !== 'CNY' || !integer(row.amount) || row.amount <= 0) invalid();
        total.paidOrderCount = add(total.paidOrderCount, 1);
        total.paidAmountMinor = add(total.paidAmountMinor, row.amount);
      } else if (row.type === 'commerce-ledger') {
        if (!integer(row.units) || !['subscription', 'recharge', 'redeem', 'consume', 'refund', 'expire'].includes(row.entryType) ||
          (['consume', 'expire'].includes(row.entryType) ? row.units > 0 : row.units < 0)) invalid();
        balanceUnits = add(balanceUnits, row.units);
        const field = { subscription: 'rechargedCredits', recharge: 'rechargedCredits', redeem: 'redeemedCredits', consume: 'consumedCredits', refund: 'refundedCredits' }[row.entryType];
        if (field) total[field] = add(total[field], Math.abs(row.units));
      } else {
        if (!integer(row.reservedUnits) || row.reservedUnits < 0 || !['reserved', 'review', 'settled', 'refunded'].includes(row.status)) invalid();
        if (row.status === 'reserved') total.pendingReservedCredits = add(total.pendingReservedCredits, row.reservedUnits);
        else if (row.status === 'review') total.reviewCredits = add(total.reviewCredits, row.reservedUnits);
        else {
          if (!integer(row.actualUnits) || row.actualUnits < 0 || row.actualUnits > row.reservedUnits || row.status === 'refunded' && row.actualUnits !== 0) invalid();
          if (row.status === 'settled') total.settledConsumedCredits = add(total.settledConsumedCredits, row.actualUnits);
        }
      }
    }
    if (balanceUnits < 0) invalid();
    for (const total of Object.values(totals)) {
      total.netConsumedCredits = total.consumedCredits - total.refundedCredits;
      if (total.netConsumedCredits < 0) invalid();
      for (const key of Object.keys(total)) if (key.endsWith('Credits')) total[key] /= 100;
    }
    return { schema: 1, scope: 'all-time', ledgerSourceId: source.id, asOf: new Date(now()).toISOString(), currency: 'CNY', creditScale: 100, balanceCredits: balanceUnits / 100, sourceTotals: totals };
  } finally {
    try { database.exec('ROLLBACK'); } finally { database.close(); }
  }
}
