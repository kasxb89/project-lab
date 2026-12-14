import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';

const AUTHORIZED_MAX_CNY = 5;
const locks = new Map();

export class SmokeBudgetError extends Error {
  constructor(message, code) { super(message); this.name = 'SmokeBudgetError'; this.code = code; }
}

function reject(message, code = 'SMOKE_BUDGET_INVALID_PLAN') {
  throw new SmokeBudgetError(message, code);
}

function checkedPlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) reject('试跑预算文件格式无效。');
  const authorized = plan.authorizedBudgetCny;
  const approved = plan.approvedMaxTotalCny;
  if (plan.pricingApproved !== true || !Number.isFinite(authorized) || authorized <= 0 || authorized > AUTHORIZED_MAX_CNY
    || !Number.isFinite(approved) || approved < 0 || approved > authorized) {
    reject('试跑价格尚未获批或超过 5 元授权上限；不会发送收费请求。', 'SMOKE_BUDGET_NOT_APPROVED');
  }
  const result = { ...plan };
  for (const key of ['paidImageRequests', 'paidVideoRequests']) {
    const value = plan[key] ?? 0;
    if (!Number.isSafeInteger(value) || value < 0) reject('试跑收费计数无效；不会发送收费请求。');
    result[key] = value;
  }
  if (plan.attempts !== undefined && !Array.isArray(plan.attempts)) reject('试跑请求记录格式无效。');
  result.attempts = plan.attempts || [];
  return result;
}

async function readPlan(path) {
  let content;
  try { content = await readFile(path, 'utf8'); }
  catch { reject('无法读取试跑预算文件；不会发送收费请求。', 'SMOKE_BUDGET_STORAGE'); }
  let plan;
  try { plan = JSON.parse(content); }
  catch { reject('试跑预算文件不是有效 JSON；不会发送收费请求。'); }
  return checkedPlan(plan);
}

function exclusive(path, work) {
  // Shared by wrappers for the same file in this process, including factories
  // recreated during recovery. The ledger is re-read inside this lock.
  const previous = locks.get(path) || Promise.resolve();
  const operation = previous.catch(() => {}).then(work);
  const settled = operation.then(() => {}, () => {});
  locks.set(path, settled);
  void settled.then(() => { if (locks.get(path) === settled) locks.delete(path); });
  return operation;
}

async function persistPlan(path, plan) {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(plan, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } catch {
    await unlink(temporary).catch(() => {});
    reject('试跑计数无法保存；不会发送收费请求。', 'SMOKE_BUDGET_STORAGE');
  }
}

async function checkedBody(input, options, kind) {
  let raw = options.body;
  if (raw === undefined && input instanceof Request) raw = await input.clone().text();
  if (typeof raw !== 'string') reject('获批试跑的收费请求须为 JSON。', 'SMOKE_BUDGET_INVALID_REQUEST');
  let body;
  try { body = JSON.parse(raw); } catch { reject('获批试跑请求的 JSON 格式无效。', 'SMOKE_BUDGET_INVALID_REQUEST'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) reject('获批试跑请求格式无效。', 'SMOKE_BUDGET_INVALID_REQUEST');
  if (kind === 'image') {
    if (body.model !== 'gpt-image-2' || body.n !== 1 || body.resolution !== '2k') {
      reject('本次只获批一张 gpt-image-2、2k 图片。', 'SMOKE_BUDGET_INVALID_REQUEST');
    }
  } else if (body.model !== 'MiniMax-H3' || body.duration !== 4 || body.resolution !== '768P' || body.fast_mode !== false || body.context_ir_enabled !== false) {
    reject('本次只获批一条 MiniMax-H3、768P、4 秒视频，且 fast_mode/context_ir_enabled 必须为 false。', 'SMOKE_BUDGET_INVALID_REQUEST');
  }
}

/** Guard only task creation; uploads, polls and output downloads pass through. */
export async function createSmokeBudgetFetch({ planPath, fetchImpl = fetch } = {}) {
  if (typeof planPath !== 'string' || !planPath.trim() || typeof fetchImpl !== 'function') reject('缺少试跑预算文件或请求实现。');
  const path = resolve(planPath);
  await readPlan(path);
  return async function smokeBudgetFetch(input, options = {}) {
    const method = String(options.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const pathname = new URL(input instanceof Request ? input.url : String(input)).pathname.replace(/\/+$/, '');
    const kind = method !== 'POST' ? undefined : pathname.endsWith('/images/generations') ? 'image' : pathname.endsWith('/v2/video_generation') ? 'video' : undefined;
    if (!kind) return fetchImpl(input, options);
    await checkedBody(input, options, kind);
    await exclusive(path, async () => {
      const plan = await readPlan(path);
      const counter = kind === 'image' ? 'paidImageRequests' : 'paidVideoRequests';
      if (plan[counter] >= 1) reject(`本次试跑${kind === 'image' ? '生图' : '生视频'}次数已占用；可继续查询原任务，不能再次创建。`, 'SMOKE_BUDGET_EXHAUSTED');
      if (options.signal?.aborted) throw options.signal.reason;
      if (input instanceof Request && input.signal.aborted) throw input.signal.reason;
      plan[counter]++;
      // Store endpoint kind only: never credentials, headers, prompts or bodies.
      plan.attempts = [...plan.attempts, { createdAt: new Date().toISOString(), kind, endpoint: kind === 'image' ? '/images/generations' : '/v2/video_generation' }];
      await persistPlan(path, plan);
    });
    // A network error or timeout is ambiguous. Never release a persisted slot.
    return fetchImpl(input, options);
  };
}
