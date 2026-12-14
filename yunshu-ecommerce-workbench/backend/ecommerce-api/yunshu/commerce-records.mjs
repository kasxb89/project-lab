import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SOURCES = ['web', 'miniapp', 'unknown'];
const ORDER_STATES = ['creating', 'creation_unknown', 'pending', 'paid', 'failed', 'expired', 'cancelled'];
const ENTRY_TYPES = ['subscription', 'recharge', 'redeem', 'consume', 'refund', 'expire'];
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
const CONTROLS = /[\x00-\x1f\x7f]/;
const MAX_TIME = 4102444800000;
const unavailable = () => { throw new Error('COMMERCE_RECORDS_UNAVAILABLE'); };
const invalid = () => { const error = new Error('INVALID_REQUEST'); error.code = 'INVALID_REQUEST'; throw error; };
const checkedAdd = (left, right) => { const sum = left + right; if (!Number.isSafeInteger(sum)) unavailable(); return sum; };

export function commerceRecordFilters(params) {
  const allowed = ['sourceId', 'kind', 'clientSource', 'status', 'from', 'to', 'page', 'pageSize', 'search'];
  for (const key of params.keys()) if (!allowed.includes(key) || params.getAll(key).length !== 1) invalid();
  const kind = params.get('kind') ?? 'orders';
  const clientSource = params.get('clientSource') ?? 'all';
  const status = params.get('status') ?? 'all';
  const search = params.get('search') ?? '';
  if (!['orders', 'ledger'].includes(kind) || !['all', ...SOURCES].includes(clientSource) ||
      !['all', ...(kind === 'orders' ? ORDER_STATES : ENTRY_TYPES)].includes(status) || search.length > 128 || CONTROLS.test(search)) invalid();
  const number = (name, fallback, minimum, maximum) => {
    const raw = params.get(name);
    if (raw === null) return fallback;
    if (!/^(0|[1-9]\d*)$/.test(raw)) invalid();
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) invalid();
    return value;
  };
  const from = number('from', undefined, 0, MAX_TIME);
  const to = number('to', undefined, 0, MAX_TIME);
  if (from !== undefined && to !== undefined && from > to) invalid();
  return { kind, page: number('page', 1, 1, 1_000_000), pageSize: number('pageSize', 20, 1, 100),
    filters: { clientSource, status, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }), search } };
}

// Read a bounded whitelist from one configured product ledger. This must not
// initialize Store/Commerce: reporting must never expire grants or persist jobs.
export async function readCommerceRecords(source, selection, now = Date.now) {
  const path = join(source.dataDir, 'workspace.sqlite');
  if (!(await lstat(path)).isFile()) unavailable();
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=150; PRAGMA trusted_schema=OFF; BEGIN;');
    const fields = { payloadId: 'id', payloadOwner: 'ownerId', type: 'type', createdAt: 'createdAt', updatedAt: 'updatedAt',
      clientSource: 'data.clientSource', status: 'data.status', currency: 'data.currency', amount: 'data.amount',
      paymentMethod: 'data.paymentMethod', offerName: 'data.offer.name', credits: 'data.offer.credits', paidAt: 'data.paidAt',
      entryType: 'data.entryType', units: 'data.units', sourceId: 'data.sourceId', taskId: 'data.taskId' };
    const document = "CASE WHEN json_valid(payload) THEN payload ELSE '{}' END";
    const projection = Object.entries(fields).map(([alias, key]) => `json_extract(${document}, '$.${key}') AS "${alias}"`).join(',');
    const rows = database.prepare(`SELECT id,owner_id,json_valid(payload) AS valid,${projection} FROM resources WHERE kind='records' LIMIT 100001`).iterate();
    const summary = { paidOrderCount: 0, paidAmountMinor: 0, rechargedCredits: 0, redeemedCredits: 0, consumedCredits: 0, refundedCredits: 0, netConsumedCredits: 0 };
    const items = [], { kind, filters, page, pageSize } = selection;
    let count = 0;
    const began = performance.now();
    const timestamp = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || value.length > 40) unavailable();
      const parsed = Date.parse(value);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_TIME) unavailable();
      return new Date(parsed).toISOString();
    };
    for (const row of rows) {
      if (++count > 100_000 || performance.now() - began > 1500 || !row.valid) unavailable();
      if (row.type !== (kind === 'orders' ? 'commerce-order' : 'commerce-ledger')) continue;
      if (typeof row.id !== 'string' || !IDENTIFIER.test(row.id) || typeof row.owner_id !== 'string' || !IDENTIFIER.test(row.owner_id) || row.id !== row.payloadId || row.owner_id !== row.payloadOwner) unavailable();
      const clientSource = SOURCES.includes(row.clientSource) ? row.clientSource : 'unknown';
      const createdAt = timestamp(row.createdAt);
      const time = Date.parse(createdAt);
      if (filters.clientSource !== 'all' && filters.clientSource !== clientSource ||
          filters.from !== undefined && time < filters.from || filters.to !== undefined && time > filters.to ||
          filters.search && ![row.id, row.owner_id].some(value => value.toLowerCase().includes(filters.search.toLowerCase()))) continue;
      const item = { id: row.id, ownerId: row.owner_id, clientSource, createdAt };
      if (kind === 'orders') {
        if (!ORDER_STATES.includes(row.status) || row.currency !== 'CNY' || !Number.isSafeInteger(row.amount) || row.amount < 0) unavailable();
        if (filters.status !== 'all' && row.status !== filters.status) continue;
        const paymentMethod = row.paymentMethod ?? 'unknown';
        if (typeof paymentMethod !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(paymentMethod)) unavailable();
        Object.assign(item, { status: row.status, amountMinor: row.amount, currency: 'CNY', paymentMethod, updatedAt: timestamp(row.updatedAt ?? row.createdAt) });
        if (row.offerName !== null) {
          if (typeof row.offerName !== 'string' || row.offerName.length > 160 || CONTROLS.test(row.offerName)) unavailable();
          item.offerName = row.offerName;
        }
        if (row.credits !== null) {
          if (typeof row.credits !== 'number' || !Number.isFinite(row.credits) || row.credits < 0 || row.credits > Number.MAX_SAFE_INTEGER / 100) unavailable();
          item.credits = row.credits;
        }
        if (row.paidAt !== null) item.paidAt = timestamp(row.paidAt);
        if (row.status === 'paid') {
          if (item.credits === undefined) unavailable();
          summary.paidOrderCount = checkedAdd(summary.paidOrderCount, 1);
          summary.paidAmountMinor = checkedAdd(summary.paidAmountMinor, row.amount);
          if (item.credits !== undefined) summary.rechargedCredits = checkedAdd(summary.rechargedCredits, Math.round(item.credits * 100));
        }
      } else {
        if (!ENTRY_TYPES.includes(row.entryType) || !Number.isSafeInteger(row.units) || (['consume', 'expire'].includes(row.entryType) ? row.units > 0 : row.units < 0)) unavailable();
        if (filters.status !== 'all' && row.entryType !== filters.status) continue;
        Object.assign(item, { entryType: row.entryType, deltaCredits: row.units / 100 });
        for (const key of ['taskId', ...(['subscription', 'recharge'].includes(row.entryType) ? ['sourceId'] : [])]) {
          if (row[key] === null) continue;
          if (typeof row[key] !== 'string' || !IDENTIFIER.test(row[key])) unavailable();
          item[key === 'sourceId' ? 'orderId' : key] = row[key];
        }
        const field = { subscription: 'rechargedCredits', recharge: 'rechargedCredits', redeem: 'redeemedCredits', consume: 'consumedCredits', refund: 'refundedCredits' }[row.entryType];
        if (field) summary[field] = checkedAdd(summary[field], Math.abs(row.units));
      }
      items.push(item);
    }
    summary.netConsumedCredits = checkedAdd(summary.consumedCredits, -summary.refundedCredits);
    for (const key of Object.keys(summary)) if (key.endsWith('Credits')) summary[key] /= 100;
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    return { schema: 1, ledgerSourceId: source.id, asOf: new Date(now()).toISOString(), currency: 'CNY', creditScale: 100,
      kind, filters, page, pageSize, total: items.length, summary, items: items.slice((page - 1) * pageSize, page * pageSize) };
  } finally {
    try { database.exec('ROLLBACK'); } finally { database.close(); }
  }
}
