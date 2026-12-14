import { createHash } from 'node:crypto';
import { readFile, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, readStoreSnapshot } from '../server/store.mjs';
import { createCommerce } from '../server/commerce.mjs';
import { withContext } from '../server/tenant-context.mjs';

const reject = () => { throw new Error('人工积分操作不符合已授权的金额、账户或幂等记录；未继续入账'); };
const sha = value => createHash('sha256').update(value).digest('hex');
const unchanged = (before, after) => {
  for (const [kind, values] of Object.entries(before)) {
    if (!Array.isArray(values)) continue;
    const current = new Map(after[kind].map(value => [value.id, value]));
    for (const value of values) if (JSON.stringify(value) !== JSON.stringify(current.get(value.id))) reject();
  }
};
const balance = (store, ownerId) => [...store.maps.records.values()].filter(value => value.ownerId === ownerId && value.type === 'commerce-ledger').reduce((sum, value) => sum + value.data.units, 0) / 100;

/** Offline operator only: the caller must hold the Store's exclusive writer lock. */
export async function applyManualCredit({ store, ownerId, operationId, code, credits, days = 730 }) {
  if (!store?.lock || typeof ownerId !== 'string' || !ownerId.trim() || ownerId.length > 160 ||
      !/^manual-credit-[a-f0-9-]{36}$/.test(operationId || '') || !/^[A-F0-9]{64}$/.test(code || '') ||
      !Number.isSafeInteger(credits * 100) || credits <= 0 || !Number.isInteger(days) || days < 1 || days > 7300) reject();
  const before = structuredClone(store.snapshot()), beforeIds = new Set(before.records.map(value => value.id));
  const beforeBalance = balance(store, ownerId), codeHash = sha(code);
  const prior = before.records.filter(value => value.data?.manualCreditOperationId === operationId);
  if (prior.length && (prior.length !== 2 || prior.some(value => value.ownerId !== ownerId) ||
      !prior.some(value => value.type === 'commerce-redemption' && value.data.codeHash === codeHash && value.data.credits === credits) ||
      !prior.some(value => value.type === 'commerce-ledger' && value.data.units === credits * 100))) reject();
  const persist = store.persist.bind(store);
  store.persist = async () => {
    const fresh = [...store.maps.records.values()].filter(value => !beforeIds.has(value.id));
    if (fresh.length) {
      const redemption = fresh.find(value => value.type === 'commerce-redemption');
      const ledger = fresh.find(value => value.type === 'commerce-ledger');
      if (fresh.length !== 2 || !redemption || !ledger || fresh.some(value => value.ownerId !== ownerId) ||
          redemption.data.codeId !== operationId || redemption.data.codeHash !== codeHash || redemption.data.credits !== credits ||
          ledger.data.sourceId !== redemption.id || ledger.data.units !== credits * 100 || ledger.data.entryType !== 'redeem' || ledger.data.bucket !== 'recharge' || ledger.data.providerPaymentId) reject();
      for (const value of fresh) Object.assign(value.data, { manualAdjustment: true, manualCreditOperationId: operationId, authorization: 'explicit-user-request', reason: '用户授权人工增加积分（非付款）' });
      ledger.data.description = '用户授权人工增加积分（非付款）';
    }
    unchanged(before, store.snapshot());
    return persist();
  };
  try {
    const commerce = createCommerce({ store, config: { redeemCodes: [{ id: operationId, ownerId, codeHash, credits, days, bucket: 'recharge' }] }, fetchImpl: () => { throw Error('人工加积分不得调用任何外部渠道'); } });
    const result = await withContext({ ownerId, clientSource: 'unknown' }, () => commerce.redeem({ code }));
    const replay = await withContext({ ownerId, clientSource: 'unknown' }, () => commerce.redeem({ code }));
    if (!replay.duplicate || replay.redemptionId !== result.redemptionId || replay.balance !== result.balance ||
        result.balance !== beforeBalance + (result.duplicate ? 0 : credits)) reject();
    const records = [...store.maps.records.values()].filter(value => value.data?.manualCreditOperationId === operationId);
    if (records.length !== 2) reject();
    return { operationId, ownerId, addedCredits: result.duplicate ? 0 : credits, authorizedCredits: credits, beforeBalance, afterBalance: result.balance, duplicate: result.duplicate, replayDuplicate: replay.duplicate, redemptionId: result.redemptionId, ledgerId: records.find(value => value.type === 'commerce-ledger').id, expiryDays: days, paymentOrdersCreated: 0 };
  } finally { store.persist = persist; }
}

async function main(path) {
  if (!path) throw new Error('必须指定私有人工积分操作清单');
  const file = resolve(path), info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o600 || info.size > 8192 || typeof process.getuid === 'function' && info.uid !== process.getuid()) reject();
  const request = JSON.parse(await readFile(file, 'utf8'));
  if (request.version !== 1 || typeof request.dataDir !== 'string' || !request.dataDir.startsWith('/')) reject();
  const snapshot = readStoreSnapshot(request.dataDir);
  if ([...snapshot.jobs, ...snapshot.creativeJobs].some(task => ['queued', 'running'].includes(task.status)) || snapshot.records.some(record => record.type === 'commerce-credit' && ['reserved', 'review'].includes(record.data.status))) throw new Error('存在执行中任务或待结算预占，不能离线加积分');
  const store = new Store(request.dataDir); await store.init();
  try {
    unchanged(snapshot, store.snapshot());
    console.log(JSON.stringify(await applyManualCredit({ store, ...request })));
  } finally { await store.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
