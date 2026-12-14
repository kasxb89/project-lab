import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, writeFile, unlink } from 'node:fs/promises';
import { join, basename, extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpError, object, text } from './validation.mjs';
import { currentOwner, withOwner, withContext } from './tenant-context.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { createHostedRoleRegistration, resolveHostedRoleReferences } from './hosted-role-references.mjs';

const TYPE = 'role-registration';
const runtimeBindings = new WeakMap();
const PROTOCOL = 'http-role-bridge-v1';
const UUID = /^[a-f0-9-]{36}$/;
const ID = /^[A-Za-z0-9_-]{1,200}$/;
const now = () => new Date().toISOString();
const hash = value => createHash('sha256').update(value).digest('hex');
const managed = ['registration', 'providerRoleId', 'generationReferences', 'cloudRegistered', 'cloudRole', 'upstreamId'];
const materialKeys = ['imageIds', 'audioId', 'sourceVideoId', 'creationMethod', 'authorized'];
const inputOf = data => ({ imageIds: Array.isArray(data.imageIds) ? data.imageIds.map(id => id || null) : [], audioId: data.audioId || null, sourceVideoId: data.sourceVideoId || null, creationMethod: data.creationMethod || 'image', authorized: data.authorized === true });
const sameInputs = (left, right) => JSON.stringify(inputOf(left)) === JSON.stringify(inputOf(right));
const activeStatus = status => ['registering', 'processing', 'submission_unknown'].includes(status);
const internalFor = (store, roleId) => [...store.records.values()].filter(record => record.type === TYPE && record.data.roleId === roleId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);

/** Generic records may store local drafts, but never manufacture cloud state. */
export function validateRoleRecordWrite(data, previous) {
  object(data, '角色内容');
  for (const key of managed) if (JSON.stringify(data[key]) !== JSON.stringify(previous?.[key])) throw new HttpError(400, '云端角色状态须通过角色注册接口修改', 'ROLE_REGISTRATION_IS_SERVER_MANAGED');
  if ((data.trained === true || data.storageMode === 'registered') && (data.trained !== previous?.trained || data.storageMode !== previous?.storageMode)) throw new HttpError(400, '云端角色状态须通过角色注册接口建立', 'ROLE_REGISTRATION_IS_SERVER_MANAGED');
  if (previous?.registration && (activeStatus(previous.registration.status) || previous.registration.status === 'ready') && materialKeys.some(key => JSON.stringify(data[key]) !== JSON.stringify(previous[key]))) throw new HttpError(409, '已绑定的角色素材不可替换，请新建角色档案', 'ROLE_REGISTRATION_INPUT_LOCKED');
}

export function defaultRoleTitle(data, store) {
  const first = Array.isArray(data?.imageIds) && data.imageIds.find(Boolean) || data?.sourceVideoId;
  const name = first && store.assets.get(first)?.name;
  return name ? basename(name, extname(name)).slice(0, 200) || '未命名角色' : '未命名角色';
}

/** Server-only resolver. Never return these references from a browser API. */
export function resolveRegisteredRoleReferences(store, roleId, protocol, expected = {}) {
  if (!['ark-videos', 'dashscope-videos'].includes(protocol)) return [];
  const role = store.records.get(roleId);
  if (!role || role.type !== 'role' || role.archived) throw new HttpError(404, '角色不存在', 'NOT_FOUND');
  if (role.data.authorized !== true) throw new HttpError(400, '请确认角色素材授权', 'ROLE_AUTHORIZATION_REQUIRED');
  const registration = internalFor(store, roleId);
  if (!registration) return [];
  if (registration.data.status !== 'ready') throw new HttpError(409, '云端角色尚未就绪，请先核对注册状态', 'ROLE_REGISTRATION_NOT_READY');
  if (!sameInputs(role.data, registration.data.input)) throw new HttpError(409, '角色素材与原注册不一致，请重新建立角色档案', 'ROLE_REGISTRATION_INPUT_CHANGED');
  for (const id of [...registration.data.input.imageIds.filter(Boolean), registration.data.input.audioId, registration.data.input.sourceVideoId].filter(Boolean)) {
    const asset = store.assets.get(id); if (!asset || asset.archived) throw new HttpError(409, '原角色素材已失效，请核对角色档案', 'ROLE_REGISTRATION_INPUT_CHANGED');
  }
  const references = (registration.data.generationReferences || []).filter(reference => reference.protocol === protocol && reference.modelId && reference.modelFingerprint);
  if (!references.length) return [];
  const runtime = runtimeBindings.get(store);
  if (!runtime || runtime.fingerprint !== registration.data.fingerprint) throw new HttpError(409, '角色注册服务身份已改变，请恢复原配置后核对原角色', 'ROLE_REGISTRATION_PROVIDER_CHANGED');
  const matches = expected.modelId ? references.filter(reference => reference.modelId === expected.modelId) : references;
  if (!expected.modelId && new Set(matches.map(reference => reference.modelId)).size > 1) throw new HttpError(409, '原生角色引用需要明确选择目标模型', 'ROLE_REGISTRATION_MODEL_REQUIRED');
  for (const reference of matches) {
    let current;
    try { const model = runtime.catalog.get(reference.modelId); if (!model.configured || model.protocol !== protocol) throw new Error(); current = runtime.catalog.fingerprint(reference.modelId); } catch { throw new HttpError(409, '原生角色的目标模型已不可用，请恢复注册时的接口配置', 'ROLE_REGISTRATION_MODEL_CHANGED'); }
    if (reference.modelFingerprint !== current || expected.modelFingerprint !== undefined && expected.modelFingerprint !== current) throw new HttpError(409, '原生角色的调用接口、账号或模型已改变，请恢复注册时配置', 'ROLE_REGISTRATION_MODEL_CHANGED');
  }
  return structuredClone(matches.map(({ modelFingerprint, ...reference }) => reference));
}

/** Hosted references require asynchronous byte-integrity checks before use. */
export async function resolveGenerationRoleReferences(store, roleId, protocol, expected = {}) {
  const references = await resolveHostedRoleReferences(store, roleId, protocol, expected);
  return references ?? resolveRegisteredRoleReferences(store, roleId, protocol, expected);
}

/** This is a deployment-owned bridge, not an invented native Ark endpoint. */
export function createRoleRegistration({ store, dataDir, media, provider: modelProvider, commerce, config = {}, fetchImpl = fetch, readJson, json, queue }) {
  const cfg = config.roleRegistration || {};
  if (cfg.mode === 'hosted-reference') return createHostedRoleRegistration({ store, dataDir, media, provider: modelProvider, config, readJson, json, queue });
  if (config.commerce?.billing?.enabled && !commerce) throw new Error('角色积分计费需要共享Commerce实例');
  let baseUrl;
  if (cfg.baseUrl) {
    try {
      const url = new URL(cfg.baseUrl);
      if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error();
      baseUrl = url.href.replace(/\/$/, '');
    } catch { throw new Error('ROLE_REGISTRATION_BRIDGE_URL 须为无凭据及查询参数的 HTTPS 地址（本机允许 HTTP）'); }
  }
  const key = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  if (/[\r\n]/.test(key)) throw new Error('角色服务凭据格式无效');
  try { new Headers({ Authorization: `Bearer ${key}` }); } catch { throw new Error('角色服务凭据格式无效'); }
  const configured = Boolean(baseUrl && key);
  const model = text(cfg.model === '' ? undefined : cfg.model, '角色服务模型', 100, 'role-service');
  if (!/^[A-Za-z0-9_.:/-]{1,100}$/.test(model) || key && model.includes(key) || model.includes('://')) throw new Error('角色服务模型标识无效');
  const provider = typeof cfg.provider === 'string' && cfg.provider.length <= 80 && !/https?:|Bearer|[\r\n]/i.test(cfg.provider) && (!key || !cfg.provider.includes(key)) ? cfg.provider : '云端角色服务';
  const bounded = (value, fallback, min, max) => value === undefined ? fallback : Number.isInteger(value) && value >= min && value <= max ? value : (() => { throw new Error('角色服务超时或轮询配置无效'); })();
  const pollMs = bounded(cfg.pollMs, 2000, 1, 60000), timeoutMs = bounded(cfg.timeoutMs, 120000, 100, 600000), maxWaitMs = bounded(cfg.maxWaitMs, 1800000, 100, 3600000);
  const fingerprint = hash(JSON.stringify({ version: 1, protocol: PROTOCOL, baseUrl, key, model }));
  const catalog = createModelCatalog({ provider: modelProvider, config });
  runtimeBindings.set(store, { fingerprint, catalog });
  const generationTargets = () => catalog.list().videos.filter(model => model.configured && ['ark-videos', 'dashscope-videos'].includes(model.protocol)).map(model => ({ modelId: model.id, protocol: model.protocol }));
  const running = new Map(), starting = new Map();
  let closing = false;
  const requireConfig = () => { if (!configured) throw new HttpError(503, '云端角色服务尚未配置，请先保存本地档案', 'ROLE_REGISTRATION_UNAVAILABLE'); };
  const roleFor = id => { const role = store.records.get(id); if (!role || role.type !== 'role' || role.archived) throw new HttpError(404, '角色不存在', 'NOT_FOUND'); return role; };
  const taskFor = record => store.creativeJobs.get(record.id);
  function view(record) {
    const data = record.data, bound = (data.generationReferences || []).filter(reference => reference.modelId && reference.modelFingerprint);
    const usable = bound.filter(reference => {
      try { const target = catalog.get(reference.modelId); return data.fingerprint === fingerprint && target.configured && target.protocol === reference.protocol && reference.modelFingerprint === catalog.fingerprint(reference.modelId); } catch { return false; }
    });
    const supportedProtocols = data.status === 'ready' ? [...new Set(usable.map(reference => reference.protocol))] : [];
    const error = data.error || (data.status === 'ready' && usable.length < bound.length ? '原生角色的生成接口或注册服务配置已改变，请恢复原配置后再使用云端引用' : undefined);
    return { id: record.id, roleId: data.roleId, clientRequestId: data.clientRequestId, status: data.status, waiting: data.waiting, canResume: ['processing', 'submission_unknown'].includes(data.status) && !data.waiting, provider: data.provider, createdAt: record.createdAt, updatedAt: record.updatedAt,
      generationBinding: supportedProtocols.length ? 'native-reference' : 'images-only', supportedProtocols, ...(error ? { error } : {}), ...(taskFor(record)?.billing ? { billing: structuredClone(taskFor(record).billing) } : {}) };
  }
  function updateSummary(record) {
    record.updatedAt = now();
    const role = store.records.get(record.data.roleId);
    if (!role || role.type !== 'role') return;
    const publicView = view(record);
    role.data.registration = Object.fromEntries(['id', 'status', 'waiting', 'canResume', 'provider', 'generationBinding', 'supportedProtocols', 'error'].filter(name => publicView[name] !== undefined).map(name => [name, publicView[name]]));
    role.updatedAt = record.updatedAt;
  }
  async function save(record) { updateSummary(record); await store.persist(); }
  function inputFor(role) {
    if (role.data.authorized !== true) throw new HttpError(400, '请确认拥有角色图片、视频与声音的使用授权', 'ROLE_AUTHORIZATION_REQUIRED');
    const input = inputOf(role.data), images = input.imageIds.filter(Boolean);
    if (input.imageIds.length > 6 || new Set(images).size !== images.length || input.imageIds.some(id => id !== null && (typeof id !== 'string' || !UUID.test(id)))) throw new HttpError(400, '角色最多使用六个不重复图片槽', 'INVALID_ROLE_MATERIAL');
    if (!['image', 'video', 'camera'].includes(input.creationMethod) || input.creationMethod === 'image' && !images.length || input.creationMethod !== 'image' && !input.sourceVideoId) throw new HttpError(400, '请为角色选择图片或有效的录制视频', 'INVALID_ROLE_MATERIAL');
    const refs = [...images.map(id => [id, 'image']), ...(input.audioId ? [[input.audioId, 'audio']] : []), ...(input.sourceVideoId ? [[input.sourceVideoId, 'video']] : [])];
    for (const [id, kind] of refs) {
      const asset = typeof id === 'string' && UUID.test(id) && store.assets.get(id);
      if (!asset || asset.archived || !asset.mime?.startsWith(kind + '/')) throw new HttpError(400, '角色素材不存在、未授权或媒体类型不符', 'INVALID_ROLE_MATERIAL');
    }
    return input;
  }
  function draft(role) {
    const input = inputFor(role);
    return { id: randomUUID(), tool: 'role-registration', mode: 'live', prompt: '', assetIds: [...input.imageIds.filter(Boolean), input.audioId, input.sourceVideoId].filter(Boolean), settings: { modelId: model }, status: 'queued', progress: 0, stage: '等待云端角色注册', outputs: [], events: [], billingSubmission: 'none', createdAt: now(), updatedAt: now(), metadata: { roleId: role.id } };
  }
  function currentInput(record) {
    const role = roleFor(record.data.roleId), input = inputFor(role);
    if (!sameInputs(input, record.data.input)) throw new HttpError(409, '角色素材与原注册不一致，请重新建立角色档案', 'ROLE_REGISTRATION_INPUT_CHANGED');
    return role;
  }
  function validateConfiguration(record) {
    requireConfig();
    if (record.data.fingerprint !== fingerprint) throw new HttpError(409, '角色服务配置已改变，请恢复原服务配置后核对原注册', 'ROLE_REGISTRATION_PROVIDER_CHANGED');
  }
  async function prepare(record, signal) {
    currentInput(record);
    if (!media?.ready || !media?.image || !media?.duration || !media?.converted) throw new HttpError(503, '角色媒体预检服务尚未就绪', 'ROLE_MEDIA_UNAVAILABLE');
    await media.ready(signal);
    const input = record.data.input;
    const refs = [...input.imageIds.map((id, slot) => id && ({ id, kind: 'image', field: `image_${slot}`, slot })).filter(Boolean), ...(input.audioId ? [{ id: input.audioId, kind: 'audio', field: 'audio' }] : []), ...(input.sourceVideoId ? [{ id: input.sourceVideoId, kind: 'video', field: 'source_video' }] : [])];
    const files = [];
    let total = 0;
    for (const ref of refs) {
      signal.throwIfAborted(); const asset = store.assets.get(ref.id);
      if (!asset || asset.archived || !asset.mime?.startsWith(ref.kind + '/')) throw new HttpError(400, '角色素材已失效', 'INVALID_ROLE_MATERIAL');
      // Decode a private immutable copy. Never trust MIME or browser duration.
      const snapshotId = randomUUID(), snapshotPath = join(dataDir, 'assets', snapshotId);
      let source;
      try {
        source = await open(join(dataDir, 'assets', ref.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        const stat = await source.stat(), limit = (ref.kind === 'image' ? 20 : ref.kind === 'audio' ? 30 : 100) * 1024 * 1024;
        if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error('invalid input file');
        const bytes = await source.readFile({ signal }); if (!bytes.length || bytes.length > limit) throw new Error('invalid input file');
        await writeFile(snapshotPath, bytes, { mode: 0o600, flag: 'wx', signal });
        const copy = { ...asset, id: snapshotId };
        let output, duration;
        if (ref.kind === 'image') output = await media.image(copy, signal);
        else {
          duration = await media.duration(copy, signal, ref.kind === 'audio' ? 31 : 61);
          if (!Number.isFinite(duration) || duration < (ref.kind === 'audio' ? 1 : 2) || duration > (ref.kind === 'audio' ? 30 : 60)) throw new HttpError(400, ref.kind === 'audio' ? '角色录音需为 1–30 秒' : '角色视频需为 2–60 秒', 'INVALID_ROLE_MATERIAL');
          const audio = ref.kind === 'audio';
          const bytes = await media.converted(copy, audio ? 'wav' : 'mp4', audio ? ['-vn', '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le'] : ['-map', '0:v:0', '-map', '0:a?', '-vf', 'scale=w=min(1920\\,iw):h=min(1920\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2', '-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-c:a', 'aac', '-movflags', '+faststart'], signal);
          output = { bytes, mime: audio ? 'audio/wav' : 'video/mp4', name: audio ? 'reference.wav' : 'reference.mp4' };
        }
        if (!Buffer.isBuffer(output.bytes) || !output.bytes.length || !output.mime?.startsWith(ref.kind + '/') || output.bytes.length > (ref.kind === 'image' ? 10 : ref.kind === 'audio' ? 15 : 80) * 1024 * 1024) throw new Error('invalid normalized file');
        total += output.bytes.length; if (total > 100 * 1024 * 1024) throw new HttpError(400, '角色素材转换后合计超过 100 MB', 'INVALID_ROLE_MATERIAL');
        files.push({ ...ref, ...output, duration, sha256: hash(output.bytes) });
      } catch (error) { if (signal.aborted || error instanceof HttpError) throw error; throw new HttpError(400, '角色素材无法读取或解码，请重新上传有效媒体', 'INVALID_ROLE_MATERIAL'); }
      finally { await source?.close(); await unlink(snapshotPath).catch(() => {}); }
    }
    currentInput(record); return files;
  }
  const safeId = id => typeof id === 'string' && ID.test(id) && (!key || !id.includes(key));
  function parseResponse(value, record) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.requestId !== record.data.channelRequestId || !safeId(value.id) || record.data.upstreamId && value.id !== record.data.upstreamId || !['processing', 'ready', 'failed'].includes(value.status)) throw new HttpError(502, '角色服务返回的注册身份或状态无效，请核对原请求', 'ROLE_BRIDGE_INVALID_RESPONSE');
    if (value.status === 'ready' && !safeId(value.providerRoleId) || value.providerRoleId !== undefined && !safeId(value.providerRoleId)) throw new HttpError(502, '角色服务尚未提供有效的就绪角色身份', 'ROLE_BRIDGE_INVALID_RESPONSE');
    const sourceIds = new Set([...record.data.input.imageIds.filter(Boolean), record.data.input.sourceVideoId, record.data.input.audioId].filter(Boolean));
    const refs = value.generationReferences ?? [];
    if (!Array.isArray(refs) || refs.length > 40) throw new HttpError(502, '角色服务的生成引用无效', 'ROLE_BRIDGE_INVALID_RESPONSE');
    const seen = new Set();
    const generationReferences = refs.map(ref => {
      const identity = `${ref?.protocol}:${ref?.assetId}:${ref?.modelId || ''}`;
      if (!ref || !sourceIds.has(ref.assetId) || seen.has(identity) || typeof ref.url !== 'string' || ref.url.length > 2048 || key && ref.url.includes(key) || !(ref.protocol === 'ark-videos' && /^asset:\/\/[A-Za-z0-9_-]{1,200}$/.test(ref.url) || ref.protocol === 'dashscope-videos' && /^oss:\/\/[A-Za-z0-9_-]+\/[A-Za-z0-9_./-]+$/.test(ref.url))) throw new HttpError(502, '角色服务的生成引用无效或不属于原素材', 'ROLE_BRIDGE_INVALID_RESPONSE');
      const targets = (record.data.generationTargets || []).filter(target => target.protocol === ref.protocol);
      const modelId = ref.modelId ?? (targets.length === 1 ? targets[0].modelId : undefined);
      if (modelId !== undefined && !targets.some(target => target.modelId === modelId)) throw new HttpError(502, '角色服务的生成模型不属于当前已配置的原生目标', 'ROLE_BRIDGE_INVALID_RESPONSE');
      seen.add(identity); return { protocol: ref.protocol, assetId: ref.assetId, url: ref.url, ...(modelId ? { modelId, modelFingerprint: targets.find(target => target.modelId === modelId).modelFingerprint } : {}) };
    });
    return { upstreamId: value.id, status: value.status, ...(value.providerRoleId ? { providerRoleId: value.providerRoleId } : {}), generationReferences: value.status === 'ready' ? generationReferences : [] };
  }
  async function bridge(path, options, signal) {
    const response = await fetchImpl(baseUrl + path, { ...options, headers: { Authorization: `Bearer ${key}`, ...options.headers }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
    const reader = response.body?.getReader(); let size = 0, chunks = [];
    if (reader) try { while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 1024 * 1024) throw new Error('oversized response'); chunks.push(value); } } finally { await reader.cancel().catch(() => {}); }
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new HttpError(502, '角色服务返回无效数据，请核对原注册', 'ROLE_BRIDGE_INVALID_RESPONSE'); }
    return { response, body };
  }
  async function applyResponse(record, body) {
    const result = parseResponse(body, record), task = taskFor(record);
    Object.assign(record.data, result); record.data.error = result.status === 'failed' ? '云端角色处理失败，请核对服务商记录与最终费用' : undefined;
    task.billingSubmission = 'submitted'; task.status = result.status === 'ready' ? 'succeeded' : result.status === 'failed' ? 'failed' : 'running';
    task.stage = result.status === 'ready' ? '云端角色已就绪' : result.status === 'failed' ? '云端角色处理失败' : '云端角色处理中';
    if (result.status !== 'processing') record.data.waiting = false;
    // Store the confirmed upstream ID before the first polling GET.
    await save(record);
  }
  async function run(record, controller, queryOnly) {
    const data = record.data, task = taskFor(record), signal = controller.signal;
    let invoked = false;
    try {
      validateConfiguration(record); currentInput(record);
      if (!task) throw new HttpError(409, '原注册任务记录缺失，不能重新提交', 'ROLE_TASK_MISSING');
      task.status = 'running'; task.updatedAt = now(); await save(record);
      if (!data.upstreamId && !data.postStarted && !queryOnly) {
        await commerce?.assertReservedTask(task, { billable: true });
        const files = await prepare(record, signal);
        signal.throwIfAborted(); currentInput(record); validateConfiguration(record);
        for (const target of data.generationTargets || []) {
          let unchanged = false;
          try { unchanged = catalog.get(target.modelId).protocol === target.protocol && catalog.fingerprint(target.modelId) === target.modelFingerprint; } catch { /* Missing routes are configuration drift. */ }
          if (!unchanged) throw new HttpError(409, '角色目标生成接口已改变，请按当前配置重新确认后注册', 'ROLE_REGISTRATION_MODEL_CHANGED');
        }
        const form = new FormData();
        form.append('request', JSON.stringify({ requestId: data.channelRequestId, registrationId: record.id, roleId: data.roleId, name: data.name, model, creationMethod: data.input.creationMethod, authorizationConfirmed: true, generationTargets: (data.generationTargets || []).map(({modelFingerprint,...target}) => target), media: files.map(file => ({ field: file.field, assetId: file.id, kind: file.kind, mime: file.mime, sha256: file.sha256, ...(file.slot === undefined ? {} : { slot: file.slot }), ...(file.duration === undefined ? {} : { duration: file.duration }) })) }));
        for (const file of files) form.append(file.field, new Blob([file.bytes], { type: file.mime }), file.name);
        data.postStarted = true; task.billingSubmission = 'unknown';
        try { await save(record); } catch (error) { data.postStarted = false; task.billingSubmission = 'none'; throw error; }
        if (signal.aborted) { data.postStarted = false; task.billingSubmission = 'none'; signal.throwIfAborted(); }
        invoked = true;
        const { response, body } = await bridge('/registrations', { method: 'POST', headers: { 'Idempotency-Key': data.channelRequestId }, body: form }, signal);
        if (!response.ok) {
          if ([400, 401, 403, 404, 413, 422, 429].includes(response.status) && body?.requestId === data.channelRequestId && body.accepted === false && body.status === 'rejected' && !body.id && !body.providerRoleId) { data.postStarted = false; task.billingSubmission = 'none'; throw new HttpError(400, '角色服务明确拒绝了原注册，请检查素材或服务配置', 'ROLE_BRIDGE_REJECTED'); }
          throw new HttpError(502, '角色提交结果尚未确认，请核对原注册', 'ROLE_SUBMISSION_UNKNOWN');
        }
        await applyResponse(record, body);
      } else if (!data.upstreamId) {
        // A fixed request lookup is the only recovery after an ambiguous POST.
        const { response, body } = await bridge('/registrations/by-request/' + encodeURIComponent(data.channelRequestId), { method: 'GET' }, signal);
        if (!response.ok) throw new HttpError(409, '尚未核对到原注册，请勿重复创建并联系服务方核对', 'ROLE_SUBMISSION_UNKNOWN');
        await applyResponse(record, body);
      }
      const started = Date.now();
      while (data.status === 'processing') {
        signal.throwIfAborted(); validateConfiguration(record); currentInput(record);
        if (Date.now() - started >= maxWaitMs) throw new HttpError(504, '角色仍在处理，已停止本地等待；可继续查询原注册', 'ROLE_WAIT_TIMEOUT');
        const { response, body } = await bridge('/registrations/' + encodeURIComponent(data.upstreamId), { method: 'GET' }, signal);
        if (!response.ok) throw new HttpError(503, '暂时无法查询原注册，请稍后继续核对', 'ROLE_QUERY_FAILED');
        await applyResponse(record, body);
        if (data.status === 'processing') await delay(pollMs, undefined, { signal });
      }
    } catch (error) {
      if (data.upstreamId) { data.status = 'processing'; data.waiting = closing; data.error = error instanceof HttpError ? error.message : '原注册查询已停止，可继续核对原任务'; }
      else if (data.postStarted || invoked && task?.billingSubmission !== 'none') { data.status = 'submission_unknown'; data.waiting = false; data.error = '原注册提交结果不明，请核对原注册；系统不会重复提交'; if (task) task.billingSubmission = 'unknown'; }
      else if (closing) { data.status = 'registering'; data.waiting = true; if (task) task.status = 'queued'; }
      else { data.status = 'failed'; data.waiting = false; data.error = error instanceof HttpError ? error.message : signal.aborted ? '已取消本地等待，原注册尚未提交' : '角色注册未能提交，请检查服务与素材'; }
      if (task && !(closing && !data.postStarted && !data.upstreamId)) { task.status = data.status === 'ready' ? 'succeeded' : 'failed'; task.error = data.error; }
      await save(record);
    } finally {
      if (task && ['succeeded', 'failed', 'cancelled'].includes(task.status)) await commerce?.finishTask(task, { outcome: task.status });
      await save(record);
    }
  }
  function launch(record, queryOnly = false) {
    if (running.has(record.id) || closing) return;
    const controller = new AbortController();
    const task = taskFor(record);
    const promise = withContext({ownerId:record.ownerId,clientSource:task?.billing?.clientSource??task?.clientSource},()=>queue.enqueue(record.id, async () => {
      if (controller.signal.aborted || !record.data.waiting) {
        if (!record.data.postStarted && !record.data.upstreamId) { record.data.status = 'failed'; record.data.waiting = false; const task = taskFor(record); if (task) { task.status = 'cancelled'; await commerce?.finishTask(task, { outcome: 'cancelled' }); } await save(record); }
        return;
      }
      await run(record, controller, queryOnly);
    }).catch(async () => { record.data.waiting = false; record.data.error = '注册状态保存失败，请核对原注册，勿重复创建'; await save(record).catch(() => {}); }).finally(() => running.delete(record.id)));
    running.set(record.id, { controller, promise });
  }
  async function start(role, body) {
    object(body, '角色注册请求'); requireConfig(); inputFor(role);
    const clientRequestId = text(body.clientRequestId, '请求标识', 128);
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientRequestId)) throw new HttpError(400, '请提供稳定且唯一的请求标识', 'INVALID_IDEMPOTENCY_KEY');
    const ownerKey = currentOwner() + ':' + role.id, pending = starting.get(ownerKey);
    if (pending) { if (pending.key !== clientRequestId) throw new HttpError(409, '角色正在创建，请等待原请求', 'ROLE_REGISTRATION_BUSY'); return pending.promise; }
    const existing = [...store.records.values()].find(record => record.type === TYPE && record.data.clientRequestId === clientRequestId);
    if (existing) { if (existing.data.roleId !== role.id) throw new HttpError(409, '此请求标识已经用于另一角色', 'IDEMPOTENCY_CONFLICT'); return existing; }
    const previous = internalFor(store, role.id);
    if (previous && (activeStatus(previous.data.status) || previous.data.status === 'ready' || previous.data.postStarted || previous.data.upstreamId)) throw new HttpError(409, '请继续查询原注册，不能重复创建云端角色', 'ROLE_REGISTRATION_EXISTS');
    const promise = Promise.resolve().then(async () => {
      const task = draft(role), input = inputFor(role);
      const record = { id: task.id, type: TYPE, title: '云端角色注册', createdAt: task.createdAt, updatedAt: task.createdAt, data: { roleId: role.id, clientRequestId, channelRequestId: randomUUID(), provider, fingerprint, generationTargets: generationTargets().map(target => ({...target,modelFingerprint:catalog.fingerprint(target.modelId)})), name: role.title?.trim() || defaultRoleTitle(role.data, store), input, status: 'registering', waiting: true, postStarted: false } };
      const oldSummary = structuredClone(role.data.registration);
      const persistTask = () => { store.records.set(record.id, record); updateSummary(record); };
      const rollbackTask = () => { store.records.delete(record.id); if (oldSummary === undefined) delete role.data.registration; else role.data.registration = oldSummary; };
      if (commerce) await commerce.reserveTask(task, { collection: 'creativeJobs', billable: true, expectedQuoteFingerprint: body.quoteFingerprint, persistTask, rollbackTask });
      else {
        store.creativeJobs.set(task.id, task); persistTask();
        try { await store.persist(); } catch (error) { store.creativeJobs.delete(task.id); rollbackTask(); throw error; }
      }
      launch(record); return record;
    });
    starting.set(ownerKey, { key: clientRequestId, promise });
    try { return await promise; } finally { starting.delete(ownerKey); }
  }
  return {
    async handle(request, response, path, method) {
      if (path === '/api/role-registration/config' && method === 'GET') { json(response, { configured, provider, protocol: PROTOCOL, modelId: model, capabilities: { maxImages: 6, creationMethods: ['image', 'video', 'camera'], audioOptional: true, videoSeconds: { min: 2, max: 60 }, audioSeconds: { min: 1, max: 30 } }, billingEnabled: config.commerce?.billing?.enabled === true, referencePricing: { credits: 5, originalCredits: 10, referenceOnly: true } }); return true; }
      if (path === '/api/role-registrations' && method === 'GET') { json(response, [...store.records.values()].filter(record => record.type === TYPE).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(view)); return true; }
      const genericTask = /^\/api\/creative\/jobs\/([a-f0-9-]{36})\/(cancel|retry|resume|quote)$/.exec(path);
      if (genericTask && method === 'POST' && store.creativeJobs.get(genericTask[1])?.tool === 'role-registration') throw new HttpError(409, '请通过角色注册界面查询或停止原注册', 'USE_ROLE_REGISTRATION_ENDPOINT');
      const match = /^\/api\/roles\/([a-f0-9-]{36})\/registration(?:\/(quote|cancel|resume))?$/.exec(path);
      if (!match) return false;
      const role = roleFor(match[1]), action = match[2];
      if (action === 'quote' && method === 'POST') { requireConfig(); const task = draft(role); json(response, commerce ? await commerce.quoteTask(task, { billable: true }) : { enabled: false, chargeable: false, credits: 0, components: [], reason: 'billing_disabled' }); return true; }
      if (!action && method === 'POST') { json(response, view(await start(role, await readJson(request))), 202); return true; }
      const record = internalFor(store, role.id); if (!record) throw new HttpError(404, '此角色尚无云端注册记录', 'NOT_FOUND');
      if (!action && method === 'GET') { json(response, view(record)); return true; }
      if (action === 'cancel' && method === 'POST') {
        if (['ready', 'failed'].includes(record.data.status)) { json(response, view(record)); return true; }
        record.data.waiting = false;
        if (!record.data.postStarted && !record.data.upstreamId) { record.data.status = 'failed'; record.data.error = '已取消本地等待，原注册尚未提交'; const task = taskFor(record); if (task) task.status = 'cancelled'; }
        else record.data.error = '已停止本地等待；已提交的云端注册仍需核对状态和最终费用';
        const worker = running.get(record.id); worker?.controller.abort(); await save(record);
        // A hold may still be committing before launch; never wait on that same serial transaction.
        if (worker && taskFor(record)) await commerce?.finishTask(taskFor(record), { outcome: 'cancelled' });
        json(response, view(record)); return true;
      }
      if (action === 'resume' && method === 'POST') {
        validateConfiguration(record); currentInput(record);
        if (running.has(record.id)) { json(response, view(record), 202); return true; }
        if (!['processing', 'submission_unknown'].includes(record.data.status)) throw new HttpError(409, '此注册没有可继续查询的上游记录', 'ROLE_NOT_RESUMABLE');
        record.data.waiting = true; delete record.data.error; const task = taskFor(record); if (task) task.status = 'running'; await save(record); launch(record, true); json(response, view(record), 202); return true;
      }
      return false;
    },
    recoverQueued() {
      for (const record of store.maps.records.values()) if (record.type === TYPE && record.data.status === 'ready') withOwner(record.ownerId, () => updateSummary(record));
      for (const record of store.maps.records.values()) if (record.type === TYPE && record.data.waiting && activeStatus(record.data.status)) withOwner(record.ownerId, () => {
        if (record.data.postStarted && !record.data.upstreamId) { record.data.status = 'submission_unknown'; record.data.waiting = false; record.data.error = '服务已重启，原提交结果不明，请核对原注册；系统不会重复提交'; const task = taskFor(record); if (task) { task.status = 'failed'; task.billingSubmission = 'unknown'; } void save(record); }
        else launch(record, Boolean(record.data.upstreamId));
      });
      void store.persist().catch(() => {});
    },
    resolveBinding(roleId, protocol, expected) { return resolveRegisteredRoleReferences(store, roleId, protocol, expected); },
    async adminCancel(id) {
      const record = store.records.get(id); if (!record || record.type !== TYPE) throw new HttpError(404, '角色注册任务不存在', 'NOT_FOUND');
      if (['ready', 'failed'].includes(record.data.status)) return view(record);
      record.data.waiting = false;
      if (!record.data.postStarted && !record.data.upstreamId) { record.data.status = 'failed'; record.data.error = '已取消等待，原注册尚未提交'; const task = taskFor(record); if (task) task.status = 'cancelled'; }
      else record.data.error = '已停止等待；已提交的云端注册仍需核对状态和最终费用';
      const worker = running.get(record.id); worker?.controller.abort(); await save(record);
      if (worker && taskFor(record)) await commerce?.finishTask(taskFor(record), { outcome: 'cancelled' });
      return view(record);
    },
    async close() { closing = true; for (const worker of running.values()) worker.controller.abort(); await Promise.allSettled([...running.values()].map(worker => worker.promise)); },
  };
}
