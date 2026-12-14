import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open, mkdir, lstat, writeFile, link, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createModelCatalog } from './provider-catalog.mjs';
import { HttpError, object } from './validation.mjs';
import { currentOwner, withContext } from './tenant-context.mjs';

const runtimes = new WeakMap(), UUID = /^[a-f0-9-]{36}$/;
const now = () => new Date().toISOString();
const sha = value => createHash('sha256').update(value).digest('hex');
const snapshotInput = data => ({ imageIds: Array.isArray(data.imageIds) ? data.imageIds.filter(Boolean) : [], creationMethod: data.creationMethod || 'image', authorized: data.authorized === true });
const inputHash = data => sha(JSON.stringify(snapshotInput(data)));
const latest = (store, roleId) => [...store.records.values()].filter(record => record.type === 'role-registration' && record.data.mode === 'hosted-reference' && record.data.roleId === roleId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
const freeQuote = { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], tool: 'role-registration', modelId: 'hosted-reference', fingerprint: sha('hosted-role-reference-storage-v1:free'), reason: 'hosted_reference_storage', requiresConfirmation: false };
async function directory(path) {
  await mkdir(path, { mode: 0o700 });
  const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid role storage directory');
}
async function ensureDirectory(path) {
  try { await directory(path); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = await lstat(path); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid role storage directory');
  }
}
async function readRegular(path, maximum, signal) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat(); if (!stat.isFile() || !stat.size || stat.size > maximum) throw new Error('Invalid role snapshot file');
    const bytes = await handle.readFile({ signal }); if (!bytes.length || bytes.length > maximum) throw new Error('Invalid role snapshot bytes');
    return bytes;
  } finally { await handle.close(); }
}
async function immutableWrite(path, bytes, signal) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try { await writeFile(temporary, bytes, { mode: 0o400, flag: 'wx', signal }); await link(temporary, path); }
  finally { await unlink(temporary).catch(() => {}); }
}
function roleFor(store, id) {
  const role = store.records.get(id);
  if (!role || role.type !== 'role' || role.archived) throw new HttpError(404, '角色不存在', 'NOT_FOUND');
  if (role.data.authorized !== true) throw new HttpError(400, '请确认角色素材使用授权', 'ROLE_AUTHORIZATION_REQUIRED');
  return role;
}
async function manifestFor(runtime, record, signal) {
  const root = join(runtime.root, record.id), parent = await lstat(runtime.root), folder = await lstat(root);
  if (parent.isSymbolicLink() || !parent.isDirectory() || folder.isSymbolicLink() || !folder.isDirectory()) throw new Error('Invalid role snapshot folder');
  const bytes = await readRegular(join(root, 'manifest.json'), 64000, signal);
  if (sha(bytes) !== record.data.manifestSha256) throw new Error('Role manifest changed');
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.schema !== 1 || manifest.registrationId !== record.id || manifest.ownerId !== currentOwner() || manifest.ownerId !== record.ownerId || manifest.roleId !== record.data.roleId || manifest.inputHash !== record.data.inputHash || !Array.isArray(manifest.images) || !manifest.images.length || manifest.images.length > 6) throw new Error('Role manifest identity changed');
  const seen = new Set();
  for (const item of manifest.images) {
    if (!UUID.test(item.assetId) || seen.has(item.assetId) || !/^image\/(png|jpeg|webp)$/.test(item.mime) || !/^[a-f0-9]{64}$/.test(item.sha256) || !Number.isInteger(item.size) || item.size < 1 || item.size > 10 * 1024 * 1024 || !record.data.input.imageIds.includes(item.assetId)) throw new Error('Invalid role manifest item');
    seen.add(item.assetId);
  }
  if (seen.size !== record.data.input.imageIds.length) throw new Error('Incomplete role manifest');
  return manifest;
}
async function snapshotBytes(runtime, record, item, signal) {
  const bytes = await readRegular(join(runtime.root, record.id, item.assetId), 10 * 1024 * 1024, signal);
  if (sha(bytes) !== item.sha256 || bytes.length !== item.size) throw new Error('Role snapshot changed');
  return bytes;
}

/** Returns null for vendor registrations; hosted images are resolved privately. */
export async function resolveHostedRoleReferences(store, roleId, protocol, expected = {}) {
  const record = latest(store, roleId); if (!record) return null;
  const runtime = runtimes.get(store), role = roleFor(store, roleId);
  if (!runtime || record.data.status !== 'ready') throw new HttpError(409, '云端参考素材尚未就绪', 'ROLE_REGISTRATION_NOT_READY');
  if (inputHash(role.data) !== record.data.inputHash) throw new HttpError(409, '角色素材与已保存的参考库不一致', 'ROLE_REGISTRATION_INPUT_CHANGED');
  const binding = record.data.generationTargets.find(item => item.modelId === expected.modelId && item.protocol === protocol);
  if (!binding) throw new HttpError(409, '此角色尚未绑定所选模型，请免费重新绑定参考库', 'ROLE_REGISTRATION_MODEL_CHANGED');
  const model = runtime.catalog.get(binding.modelId), fingerprint = runtime.catalog.fingerprint(binding.modelId);
  if (!model.configured || model.protocol !== protocol || fingerprint !== binding.modelFingerprint || expected.modelFingerprint !== undefined && expected.modelFingerprint !== fingerprint) throw new HttpError(409, '模型渠道或账号已改变，请免费重新绑定角色参考库', 'ROLE_REGISTRATION_MODEL_CHANGED');
  try {
    const manifest = await manifestFor(runtime, record, expected.signal), references = [];
    for (const item of manifest.images) {
      if (!store.assets.get(item.assetId) || store.assets.get(item.assetId).archived) throw new Error('Original asset unavailable');
      const bytes = await snapshotBytes(runtime, record, item, expected.signal);
      references.push({ protocol, modelId: binding.modelId, assetId: item.assetId, url: `data:${item.mime};base64,${bytes.toString('base64')}`, source: 'hosted-reference', sha256: item.sha256 });
    }
    return references;
  } catch (error) { expected.signal?.throwIfAborted(); if (error instanceof HttpError) throw error; throw new HttpError(409, '云端角色参考素材完整性校验失败，请核对素材库', 'ROLE_REFERENCE_INTEGRITY_FAILED'); }
}

/** Deployment-owned cloud reference library. No vendor training or identity claim. */
export function createHostedRoleRegistration({ store, dataDir, media, provider, config = {}, readJson, json, queue }) {
  const root = join(dataDir, 'role-references');
  // The control plane replaces private route snapshots only after queue drain.
  // Resolve the catalog against the current snapshot, rather than capturing a
  // previous supplier account in this long-lived registration controller.
  const runtime = { root, get catalog() { return createModelCatalog({ provider, config }); } }; runtimes.set(store, runtime);
  const serviceKey = config.roleRegistration?.serviceKey || '', serviceDigest = serviceKey.length >= 32 ? sha(serviceKey) : null;
  const running = new Map(), pending = new Map(); let closing = false;
  const targets = () => { const catalog = runtime.catalog; return catalog.list().videos.filter(model => model.configured && model.protocol === 'happywan-videos').map(model => ({ modelId: model.id, protocol: model.protocol, modelFingerprint: catalog.fingerprint(model.id) })); };
  async function refreshChannels() { if (config.modelAvailability) { await config.modelAvailability.refresh({ force: Boolean(config.workbenchControl) }); config.modelAvailability.assertFresh(); } }
  const view = record => ({ id: record.id, roleId: record.data.roleId, clientRequestId: record.data.clientRequestId, status: record.data.status, provider: '电商云端参考库', mode: 'hosted-reference', nativeTraining: false, generationBinding: 'hosted-reference', supportedProtocols: record.data.status === 'ready' ? [...new Set(record.data.generationTargets.map(item => item.protocol))] : [], waiting: record.data.waiting, canResume: false, createdAt: record.createdAt, updatedAt: record.updatedAt, ...(record.data.error ? { error: record.data.error } : {}), ...(record.data.manifestSha256 ? { manifestSha256: record.data.manifestSha256, imageCount: record.data.input.imageIds.length } : {}) });
  function summarize(record) {
    const role = store.records.get(record.data.roleId); if (!role) return;
    const status = view(record); role.data.registration = Object.fromEntries(['id', 'status', 'provider', 'mode', 'nativeTraining', 'generationBinding', 'supportedProtocols', 'waiting', 'canResume', 'error', 'imageCount'].filter(key => status[key] !== undefined).map(key => [key, status[key]])); role.updatedAt = record.updatedAt;
  }
  async function save(record) { record.updatedAt = now(); summarize(record); await store.persist(); }
  function markCancelled(record) {
    const task = store.creativeJobs.get(record.id), message = '已取消云端参考素材保存';
    const at = record.data.cancelledAt || now();
    record.data.cancelledAt = at; record.data.status = 'failed'; record.data.waiting = false; record.data.error = message;
    if (task) {
      task.status = 'cancelled'; task.stage = message; task.error = message; task.updatedAt = at;
      const events = task.events ||= [];
      if (!events.some(event => event.time === at && event.message === message)) events.push({ time: at, message, progress: task.progress });
    }
  }
  function inputFor(role) {
    const input = snapshotInput(role.data);
    if (!['image', 'video', 'camera'].includes(input.creationMethod)) throw new HttpError(400, '请先选择清晰角色图片或从授权视频抽取参考图', 'ROLE_REFERENCE_IMAGES_REQUIRED');
    if (!input.imageIds.length || input.imageIds.length > 6 || new Set(input.imageIds).size !== input.imageIds.length || input.imageIds.some(id => typeof id !== 'string' || !UUID.test(id) || !store.assets.get(id)?.mime?.startsWith('image/') || store.assets.get(id)?.archived)) throw new HttpError(400, '请选择一至六张属于当前账号的角色图片', 'INVALID_ROLE_MATERIAL');
    return input;
  }
  async function run(record, controller) {
    const signal = controller.signal, task = store.creativeJobs.get(record.id), files = []; let folderCreated = false;
    try {
      const role = roleFor(store, record.data.roleId); inputFor(role);
      if (inputHash(role.data) !== record.data.inputHash) throw new Error('Changed input');
      if (!media?.ready || !media?.image) throw new HttpError(503, '角色图片预检服务不可用', 'ROLE_MEDIA_UNAVAILABLE');
      task.status = 'running'; task.executionStartedAt = now(); task.stage = '校验并保存云端角色参考图'; await save(record); await media.ready(signal);
      const sourceDirectory = await lstat(join(dataDir, 'assets')); if (!sourceDirectory.isDirectory() || sourceDirectory.isSymbolicLink()) throw new Error('Invalid source assets folder');
      await ensureDirectory(root); await directory(join(root, record.id)); folderCreated = true;
      const images = [];
      for (const assetId of record.data.input.imageIds) {
        signal.throwIfAborted();
        const source = await readRegular(join(dataDir, 'assets', assetId), 20 * 1024 * 1024, signal);
        const temporaryId = randomUUID(), temporary = join(dataDir, 'assets', temporaryId);
        let output;
        try {
          await writeFile(temporary, source, { flag: 'wx', mode: 0o600, signal });
          output = await media.image({ ...store.assets.get(assetId), id: temporaryId }, signal);
        } finally { await unlink(temporary).catch(() => {}); }
        if (!(output?.bytes instanceof Uint8Array) || !output.bytes.length || output.bytes.length > 10 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(output.mime)) throw new HttpError(400, '角色图片无法解码到参考库支持的格式', 'INVALID_ROLE_MATERIAL');
        const item = { assetId, mime: output.mime, size: output.bytes.length, sha256: sha(output.bytes), sourceSha256: sha(source) };
        const path = join(root, record.id, assetId); await immutableWrite(path, output.bytes, signal); files.push(path); images.push(item);
      }
      signal.throwIfAborted(); if (inputHash(roleFor(store, role.id).data) !== record.data.inputHash) throw new Error('Changed input');
      const manifest = { schema: 1, registrationId: record.id, ownerId: currentOwner(), roleId: role.id, inputHash: record.data.inputHash, createdAt: now(), nativeTraining: false, images };
      const bytes = Buffer.from(JSON.stringify(manifest)), path = join(root, record.id, 'manifest.json'); await immutableWrite(path, bytes, signal); files.push(path);
      record.data.manifestSha256 = sha(bytes); record.data.status = 'ready'; record.data.waiting = false; task.status = 'succeeded'; task.stage = '云端参考素材已就绪'; task.progress = 100;
      await save(record);
    } catch (error) {
      if (signal.aborted || record.data.cancelledAt) markCancelled(record);
      else {
        record.data.status = 'failed'; record.data.waiting = false; record.data.error = error instanceof HttpError ? error.message : '云端角色参考素材保存失败，请重新检查图片';
        task.status = 'failed'; task.stage = record.data.error; task.error = record.data.error;
      }
      for (const path of files) await unlink(path).catch(() => {});
      if (folderCreated) await rmdir(join(root, record.id)).catch(() => {});
      delete record.data.manifestSha256; await save(record);
    }
  }
  function launch(record) {
    if (closing || running.has(record.id)) return;
    const controller = new AbortController();
    const promise = withContext({ ownerId: record.ownerId, clientSource: 'unknown' }, () => queue.enqueue(record.id, async () => { if (record.data.waiting) await run(record, controller); })).catch(async () => { if (record.data.cancelledAt) markCancelled(record); else { record.data.status = 'failed'; record.data.waiting = false; record.data.error = '云端参考任务状态保存失败'; } await save(record).catch(() => {}); }).finally(() => running.delete(record.id));
    running.set(record.id, { controller, promise });
  }
  async function start(role, body) {
    object(body, '云端参考素材请求'); await refreshChannels(); const input = inputFor(role), generationTargets = targets();
    if (!generationTargets.length) throw new HttpError(503, '当前未启用支持角色图片参考的视频模型', 'ROLE_REGISTRATION_UNAVAILABLE');
    if (typeof body.clientRequestId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(body.clientRequestId)) throw new HttpError(400, '请提供稳定且唯一的请求标识', 'INVALID_IDEMPOTENCY_KEY');
    const key = currentOwner() + ':' + role.id;
    if (pending.has(key)) return pending.get(key);
    const previous = latest(store, role.id);
    if (previous?.data.clientRequestId === body.clientRequestId) return previous;
    if (previous && ['registering', 'ready'].includes(previous.data.status)) {
      if (previous.data.status === 'ready' && body.rebind === true) {
        const manifest = await manifestFor(runtime, previous); for (const item of manifest.images) await snapshotBytes(runtime, previous, item);
        if (inputHash(role.data) !== previous.data.inputHash) throw new HttpError(409, '参考素材与原角色不一致', 'ROLE_REGISTRATION_INPUT_CHANGED');
        previous.data.generationTargets = generationTargets; previous.data.reboundAt = now(); await save(previous); return previous;
      }
      throw new HttpError(409, '此角色已有云端参考库，请使用原记录或免费重新绑定模型', 'ROLE_REGISTRATION_EXISTS');
    }
    const work = (async () => {
      const id = randomUUID(), date = now(), record = { id, type: 'role-registration', title: '云端角色参考库', createdAt: date, updatedAt: date, data: { mode: 'hosted-reference', roleId: role.id, clientRequestId: body.clientRequestId, input, inputHash: inputHash(role.data), status: 'registering', waiting: true, generationTargets, nativeTraining: false } };
      const task = { id, tool: 'role-registration', mode: 'local', prompt: '', assetIds: input.imageIds, settings: { modelId: 'hosted-reference' }, status: 'queued', stage: '等待云端参考素材保存', progress: 0, outputs: [], events: [], billingSubmission: 'none', createdAt: date, updatedAt: date, metadata: { roleId: role.id, operation: 'hosted-reference', nativeTraining: false } };
      store.records.set(id, record); store.creativeJobs.set(id, task); await save(record); launch(record); return record;
    })();
    pending.set(key, work); try { return await work; } finally { pending.delete(key); }
  }
  async function cancel(id) {
    const record = store.records.get(id); if (!record || record.type !== 'role-registration' || record.data.mode !== 'hosted-reference') throw new HttpError(404, '云端参考任务不存在', 'NOT_FOUND');
    if (['ready', 'failed'].includes(record.data.status)) return view(record);
    const worker = running.get(id); worker?.controller.abort();
    markCancelled(record);
    queue.cancelQueued?.(id);
    // Persist terminal state without waiting for unrelated active jobs or slow
    // media cleanup. The original worker retains its own finally cleanup.
    await save(record);
    return view(record);
  }
  return {
    async handle(request, response, path, method) {
      if (path === '/api/role-registration/config' && method === 'GET') { await refreshChannels(); json(response, { configured: targets().length > 0, provider: '电商云端参考库', protocol: 'hosted-role-reference-v1', mode: 'hosted-reference', modelId: 'hosted-reference', nativeTraining: false, capabilities: { maxImages: 6, creationMethods: ['image', 'video', 'camera'], referenceMedia: ['image'], audioOptional: false, nativeTraining: false, generationProtocols: ['happywan-videos'] }, billingEnabled: false }); return true; }
      if (path === '/api/role-registrations' && method === 'GET') { json(response, [...store.records.values()].filter(record => record.type === 'role-registration' && record.data.mode === 'hosted-reference').map(view)); return true; }
      const match = /^\/api\/roles\/([a-f0-9-]{36})\/registration(?:\/(quote|cancel|resume))?$/.exec(path); if (!match) return false;
      const role = roleFor(store, match[1]), record = latest(store, role.id);
      if (match[2] === 'quote' && method === 'POST') { await refreshChannels(); inputFor(role); json(response, freeQuote); return true; }
      if (!match[2] && method === 'POST') { json(response, view(await start(role, await readJson(request))), 202); return true; }
      if (!record) throw new HttpError(404, '此角色尚未建立云端参考库', 'NOT_FOUND');
      if (!match[2] && method === 'GET') { json(response, view(record)); return true; }
      if (match[2] === 'cancel' && method === 'POST') { json(response, await cancel(record.id)); return true; }
      if (match[2] === 'resume') throw new HttpError(409, '参考库任务不调用外部训练服务；失败时请检查图片后重新保存', 'ROLE_NOT_RESUMABLE');
      return false;
    },
    async handleInternal(request, response, url) {
      if (!url.pathname.startsWith('/api/internal/role-references')) return false;
      if (!serviceDigest) throw new HttpError(404, '资源不存在', 'NOT_FOUND');
      const remote = request.socket?.remoteAddress?.replace(/^::ffff:/, ''), local = ['127.0.0.1', '::1'].includes(remote);
      if (request.headers.origin !== undefined || !request.socket?.encrypted && !local) throw new HttpError(403, '此接口仅供受信后端服务使用', 'SERVICE_FORBIDDEN');
      const bearer = /^Bearer ([^\s]{1,4096})$/.exec(request.headers.authorization || '');
      if (!bearer || !timingSafeEqual(Buffer.from(serviceDigest, 'hex'), Buffer.from(sha(bearer[1]), 'hex'))) throw new HttpError(401, '服务凭证无效', 'SERVICE_UNAUTHORIZED');
      const body = request.method === 'POST' ? await readJson(request) : null;
      const ownerId = body?.ownerId || url.searchParams.get('ownerId');
      if (typeof ownerId !== 'string' || !/^[A-Za-z0-9_:@.-]{1,160}$/.test(ownerId)) throw new HttpError(400, '工作区身份无效', 'INVALID_OWNER');
      return withContext({ ownerId, clientSource: 'unknown' }, async () => {
        if (url.pathname === '/api/internal/role-references' && request.method === 'POST') { if (!UUID.test(body.roleId)) throw new HttpError(400, '角色身份无效', 'INVALID_ROLE'); json(response, view(await start(roleFor(store, body.roleId), body)), 202); return true; }
        const match = /^\/api\/internal\/role-references\/([a-f0-9-]{36})(?:\/assets\/([a-f0-9-]{36}))?$/.exec(url.pathname);
        if (!match || request.method !== 'GET') throw new HttpError(405, '不支持的请求方式', 'METHOD_NOT_ALLOWED');
        const record = store.records.get(match[1]); if (!record || record.data.mode !== 'hosted-reference') throw new HttpError(404, '云端参考库不存在', 'NOT_FOUND');
        const role = roleFor(store, record.data.roleId); if (inputHash(role.data) !== record.data.inputHash || record.data.status !== 'ready') { json(response, view(record)); return true; }
        const manifest = await manifestFor(runtime, record);
        if (!match[2]) { json(response, { ...view(record), manifest: { schema: manifest.schema, nativeTraining: false, images: manifest.images.map(({ sourceSha256, ...item }) => item) } }); return true; }
        const item = manifest.images.find(item => item.assetId === match[2]); if (!item) throw new HttpError(404, '参考图片不存在', 'NOT_FOUND');
        const bytes = await snapshotBytes(runtime, record, item); json(response, { assetId: item.assetId, mime: item.mime, sha256: item.sha256, data: bytes.toString('base64') }); return true;
      });
    },
    adminCancel: cancel,
    recoverQueued() { for (const record of store.maps.records.values()) if (record.type === 'role-registration' && record.data.mode === 'hosted-reference' && record.data.status === 'registering') withContext({ ownerId: record.ownerId }, () => { record.data.status = 'failed'; record.data.waiting = false; record.data.error = '服务重启中断了素材保存，请核对角色图片后重新保存'; const task = store.creativeJobs.get(record.id); if (task) { task.status = 'failed'; task.error = record.data.error; } void save(record); }); },
    resolveBinding: (roleId, protocol, expected) => resolveHostedRoleReferences(store, roleId, protocol, expected),
    async close() { closing = true; for (const worker of running.values()) worker.controller.abort(); await Promise.allSettled([...running.values()].map(worker => worker.promise)); },
  };
}
