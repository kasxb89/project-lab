import { createHash, timingSafeEqual } from 'node:crypto';
import { withContext } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';

const digest = value => createHash('sha256').update(value).digest();
const invalid = () => new HttpError(400, '工作台控制请求无效', 'INVALID_CONTROL_REQUEST');
const token = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value) ? value : '';
const textTools = new Set(['chat', 'prompt', 'director', 'image-plan', 'workbench-analysis']);
export function workbenchTaskView(task, collection) {
  const at = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) ? value : '';
  let modelId = token(task.settings?.modelId || task.model?.id);
  if (textTools.has(task.tool)) {
    // Planning settings retain the future rendering target. Inventory reports
    // the text executor frozen by the server, or its validated price receipt.
    // Only the identifier is projected; the private snapshot stays private.
    const price = task.providerCost;
    const pricedModel = price?.version === 1 && price.kind === 'text' && price.currency === 'CNY' && price.billingMode === 'token_metered' && /^[a-f0-9]{64}$/.test(price.fingerprint || '') ? token(price.modelId) : '';
    modelId = token(task.textModel?.id) || pricedModel || modelId;
  }
  return { id: token(task.id), ownerId: token(task.ownerId), collection, tool: token(task.tool || task.kind), status: token(task.status), progress: Math.max(0, Math.min(100, Number(task.progress) || 0)),
    // Stages are local fixed labels; omit supplier/error strings, URLs, prompts,
    // billing metadata, checkpoints and credential identity from this inventory.
    stage: ({ queued:'等待执行', running:'执行中', succeeded:'已完成', failed:'失败', cancelled:'已取消' })[task.status] || '',
    modelId, mode: token(task.mode), createdAt: at(task.createdAt), updatedAt: at(task.updatedAt), outputCount: Array.isArray(task.outputs) ? task.outputs.length : 0 };
}
export function createWorkbenchControlBridge({ wallet, control, store, queue, mediaConcurrency, localMediaInfo, cancelTask } = {}) {
  const enabled = wallet?.enabled === true && typeof wallet.key === 'string' && wallet.key.length >= 32 && control;
  const expected = enabled ? digest(wallet.key) : undefined;
  return {
    async handle(request, response, url) {
      if (!url.pathname.startsWith('/api/internal/workbench/')) return false;
      if (!enabled) throw new HttpError(404, '资源不存在', 'NOT_FOUND');
      const remote = request.socket?.remoteAddress?.replace(/^::ffff:/, '');
      if (request.headers.origin !== undefined || !request.socket?.encrypted && !['127.0.0.1', '::1'].includes(remote)) throw new HttpError(403, '此接口仅供受信服务使用', 'SERVICE_FORBIDDEN');
      const match = /^Bearer ([^\s]{1,4096})$/.exec(request.headers.authorization || '');
      if (!match || !timingSafeEqual(expected, digest(match[1]))) throw new HttpError(401, '服务凭证无效', 'SERVICE_UNAUTHORIZED');
      const send = value => { const body = JSON.stringify({ schema:1, source:'yunshu-workbench', ...value }); response.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Content-Length':Buffer.byteLength(body), 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' }); response.end(body); };
      if (url.pathname === '/api/internal/workbench/concurrency' && request.method === 'GET' && !url.search) {
        await control.refresh({ force:true }); send({ ...control.state(), queue:queue.info(), generation:mediaConcurrency.info(), localMedia:localMediaInfo() }); return true;
      }
      if (url.pathname === '/api/internal/workbench/tasks' && request.method === 'GET') {
        const keys = [...url.searchParams.keys()]; if (new Set(keys).size !== keys.length || keys.some(key => !['page','pageSize','status'].includes(key))) throw invalid();
        const page = Number(url.searchParams.get('page') || 1), pageSize = Number(url.searchParams.get('pageSize') || 20), status = url.searchParams.get('status');
        if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 || status && !['queued','running','succeeded','failed','cancelled'].includes(status)) throw invalid();
        const all = ['creativeJobs','jobs'].flatMap(collection => [...store.maps[collection].values()].filter(task => !status || task.status === status).map(task => workbenchTaskView(task,collection))).sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
        send({ page, pageSize, total:all.length, items:all.slice((page-1)*pageSize,page*pageSize) }); return true;
      }
      const cancel = /^\/api\/internal\/workbench\/tasks\/([a-f0-9-]{36})\/cancel$/.exec(url.pathname);
      if (cancel && request.method === 'POST' && !url.search) {
        const collection = store.maps.creativeJobs.has(cancel[1]) ? 'creativeJobs' : 'jobs', task = store.maps[collection].get(cancel[1]);
        if (!task) throw new HttpError(404, '任务不存在', 'TASK_NOT_FOUND');
        let size=0; const chunks=[];for await(const chunk of request){size+=chunk.length;if(size>4096)throw invalid();chunks.push(chunk);}
        if(size){let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw invalid();}if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).length)throw invalid();}
        try { await withContext({ ownerId:task.ownerId, clientSource:task.billing?.clientSource ?? task.clientSource }, () => cancelTask(task,collection)); }
        catch { throw new HttpError(409,'取消未完成，请刷新原任务核对状态；已提交的上游任务可能继续执行','TASK_CANCEL_UNCONFIRMED'); }
        send({ task:workbenchTaskView(task,collection) }); return true;
      }
      throw invalid();
    },
  };
}
