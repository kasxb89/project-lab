import pg from 'pg';
import { readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';

process.loadEnvFile('.env');
const apply = process.argv.includes('--apply');
const receiptPath = '.data/runtime/ecommerce-wallet-migration.json';
if (apply) { try { await access(receiptPath); throw new Error('本次钱包迁移已有回执，禁止重新执行；请只读核对现有钱包。'); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
try {
  const active = (await db.query("SELECT count(*)::integer count FROM resources WHERE kind IN ('jobs','creativeJobs') AND payload::jsonb->>'status' IN ('queued','running')")).rows[0].count;
  if (active) throw new Error('仍有排队或运行任务，不能迁移钱包');
  const records = (await db.query("SELECT payload FROM resources WHERE kind='records' AND payload::jsonb->>'type' IN ('commerce-ledger','commerce-credit') ORDER BY id")).rows.map(row => JSON.parse(row.payload));
  if (records.some(row => row.type === 'commerce-credit' && !['settled','refunded'].includes(row.data.status))) throw new Error('存在未结算预占，须逐项核对后再迁移');
  const owners = [...new Set(records.map(row => row.ownerId))], receipts = [];
  for (const ownerId of owners) {
    const ledger = records.filter(row => row.ownerId === ownerId && row.type === 'commerce-ledger');
    if (!ledger.length) continue;
    const entries = ledger.map(row => ({ id: row.id, type: row.data.entryType, units: row.data.units, clientSource: ['web','miniapp'].includes(row.data.clientSource) ? row.data.clientSource : 'unknown', createdAtMs: Date.parse(row.createdAt), data: JSON.stringify({ bucket: row.data.bucket, description: row.data.description, ...(row.data.expiresAt ? { expiresAt: row.data.expiresAt } : {}), ...(row.data.sourceId && ['recharge','subscription'].includes(row.data.entryType) ? { orderId: row.data.sourceId } : {}), ...(row.data.taskId ? { taskId: row.data.taskId, reservationId: row.data.reservationId,modelId:records.find(item=>item.id===row.data.reservationId)?.data.quote?.modelId||'' } : {}) }) }));
    const balance = ledger.reduce((sum, row) => sum + row.data.units, 0);
    const grants = ledger.filter(row => ['redeem','recharge','subscription'].includes(row.data.entryType) && row.data.units > 0).map(row => ({ id: row.id, units: row.data.units + ledger.filter(entry => entry.id !== row.id && (entry.data.grantId === row.id || entry.data.expiryOf === row.id)).reduce((sum, entry) => sum + entry.data.units, 0), expiresAtMs: row.data.expiresAt ? Date.parse(row.data.expiresAt) : 0, bucket: row.data.bucket || 'recharge' }));
    if (!Number.isSafeInteger(balance) || balance < 0 || grants.some(row => !Number.isSafeInteger(row.units) || row.units < 0 || row.units > 0 && row.expiresAtMs && row.expiresAtMs <= Date.now()) || grants.reduce((sum, row) => sum + row.units, 0) !== balance) throw new Error('原账本余额、剩余赠款或有效期不一致，迁移已停止');
    const body = { ownerId, units: balance, entries, grants };
    const migrationHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    if (apply) {
      const response = await fetch(process.env.ECOMMERCE_WALLET_BASE_URL + '/migrate', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { Authorization: 'Bearer ' + process.env.ECOMMERCE_WALLET_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, migrationHash }) });
      const result = await response.json(); if (!response.ok || result.balanceUnits !== balance || result.authority !== 'ecommerce-api') throw new Error('统一钱包迁移回执不一致，请核对原迁移标识，不得重新入账');
      receipts.push({ ownerId, gatewayUserId: result.gatewayUserId, balanceUnits: balance, ledgerRows: entries.length, migrationHash });
    } else console.log(JSON.stringify({ ownerId, balanceCredits: balance / 100, ledgerRows: entries.length, remainingGrants: grants.filter(row => row.units > 0).length, migrationHash }));
  }
  if (apply) {
    await db.query("INSERT INTO metadata (key,value) VALUES ('wallet_authority','ecommerce-api') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value");
    await writeFile(receiptPath, JSON.stringify({ version: 1, completedAt: new Date().toISOString(), authority: 'ecommerce-api', users: receipts, originalLedgerRetained: true, originalLedgerReadOnly: true }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log('Wallet migration complete:', receipts.length, 'account(s); original ledger retained; native balances verified.');
  }
} finally { await db.end(); }
