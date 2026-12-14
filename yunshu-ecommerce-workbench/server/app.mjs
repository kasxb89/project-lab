import http from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile, stat, rm, open } from 'node:fs/promises';
import { resolve, join, basename, extname, sep } from 'node:path';
import { Store } from './store.mjs';
import { createModelAvailability } from './model-availability.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { createMediaAvailabilityBridge } from './media-availability-bridge.mjs';
import { createWorkbenchRuntimeControl } from './workbench-runtime-control.mjs';
import { createWorkbenchControlBridge } from './workbench-control-bridge.mjs';
import { createWorkspaceIdentityBridge, createWorkspaceIdentitySync } from './workspace-identity-bridge.mjs';
import { createProvider } from './providers/index.mjs';
import { assertProviderMode } from './provider-mode.mjs';
import { isSimulatedRecord, assertNonSimulatedRecord, isSimulatedAsset, isSimulatedOutput } from './simulated-provenance.mjs';
import { MetasoVideoClient } from './providers/metaso.mjs';
import { MediaConcurrency, runLocalMedia, localMediaInfo, setLocalMediaConcurrency } from './media-concurrency.mjs';
import { HttpError, DEFAULT_SETTINGS, DEFAULT_OPTIONS, ASSET_KINDS, object, text, ids, settings, options, analysis, validateAssetReferences, validateRoleReferences, validateTimeline, generationOperation } from './validation.mjs';
import { sceneFingerprint, generationFingerprint, validSceneOutputs, voiceoverFingerprint } from './scene-state.mjs';
import { createWorkspaceRoutes } from './workspace-routes.mjs';
import { withContext, currentOwner, referencesUrl, validateRecordReferences } from './tenant-context.mjs';
import { loadOssArtifactBridge } from './oss-artifact-bridge.mjs';
import { createWorkspaceSession } from './workspace-session.mjs';
import { createIdentity, assertProductionIdentityConfig } from './identity.mjs';
import { createCommerce } from './commerce.mjs';
import { publicRetailTask } from './workbench-retail-pricing.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { createWorkbenchTextInput } from './workbench-text-input.mjs';
import { TaskQueue } from './task-queue.mjs';
import { createSpeechRoutes } from './speech-routes.mjs';
import { createRoleRegistration } from './role-registration.mjs';
import { createCanvasSharing } from './canvas-sharing.mjs';
import { trackSubmissionFetch, withSubmissionTracking } from './submission-context.mjs';
import { importAviVideo, inspectAviVideo, isAviSignature, prepareEraseVideo } from './video-import.mjs';
import { inspectUploadedAudio } from './audio-inspect.mjs';
import { inspectUploadedVideo } from './video-inspect.mjs';
import { createCreationContentProxy } from './creation-content-proxy.mjs';

const now = () => new Date().toISOString();
const clone = value => structuredClone(value);
const notFound = () => { throw new HttpError(404, '资源不存在', 'NOT_FOUND'); };
const byRecent = items => [...items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
function freeze(value) { if (value && typeof value === 'object') { Object.freeze(value); Object.values(value).forEach(freeze); } return value; }
function generationCheckpoint(value, snapshot) {
  const sceneIds = new Set(snapshot.analysis?.scenes?.map(scene => scene.id) || []);
  const safeTaskId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(id);
  const output = { imageTasks: {}, imageOutputs: {}, imagePending: [], videoPending: false };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return output;
  for (const [sceneId, taskId] of Object.entries(value.imageTasks || {})) {
    if (sceneIds.has(sceneId) && safeTaskId(taskId)) output.imageTasks[sceneId] = taskId;
  }
  for (const [sceneId, image] of Object.entries(value.imageOutputs || {})) {
    if (!sceneIds.has(sceneId) || !image || (image.taskId !== undefined && !safeTaskId(image.taskId)) || typeof image.imageUrl !== 'string' || !/^\/api\/outputs\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(png|jpg|webp)$/.test(image.imageUrl)) continue;
    const scene = snapshot.analysis.scenes.find(item => item.id === sceneId);
    if (image.taskId !== undefined) output.imageTasks[sceneId] = image.taskId;
    output.imageOutputs[sceneId] = { ...(image.taskId !== undefined ? { taskId: image.taskId } : {}), ...(['poryf','toapis'].includes(image.imageProvider) ? {imageProvider:image.imageProvider} : {}), ...(typeof image.imageModel==='string'&&/^[a-zA-Z0-9._-]{1,100}$/.test(image.imageModel)?{imageModel:image.imageModel}:{}), ...(safeTaskId(image.upstreamTaskId)?{upstreamTaskId:image.upstreamTaskId}:{}), prompt: typeof image.prompt === 'string' ? image.prompt : '', imageUrl: image.imageUrl, start: scene.start, end: scene.end };
  }
  if (Array.isArray(value.imagePending)) output.imagePending = [...new Set(value.imagePending.filter(id => sceneIds.has(id)))];
  output.videoPending = value.videoPending === true;
  if (safeTaskId(value.videoTaskId)) output.videoTaskId = value.videoTaskId;
  if (value.staged && typeof value.staged === 'object' && !Array.isArray(value.staged)) output.staged = structuredClone(value.staged);
  return output;
}
function resumableCheckpoint(job) {
  if (job.checkpoint !== undefined) return generationCheckpoint(job.checkpoint, job.snapshot);
  // Older jobs recorded confirmed task IDs before structured checkpoints existed.
  // Only this exact confirmation message is accepted; arbitrary upstream text is not.
  const checkpoint = generationCheckpoint({}, job.snapshot);
  const scenes = job.snapshot.analysis?.scenes || [];
  for (const event of job.events || []) {
    const match = /^分镜图片 (\d+)\/(\d+) · 上游生图任务已提交（([a-zA-Z0-9_-]{1,256})）$/.exec(event.message || '');
    if (!match || Number(match[2]) !== scenes.length) continue;
    const scene = scenes[Number(match[1]) - 1];
    if (scene) checkpoint.imageTasks[scene.id] = match[3];
  }
  return checkpoint;
}
function generationProviderIdentity(provider) {
  const info = provider.info();
  return { imageProvider: info.imageProvider || 'toapis', imageModel: info.imageModel || DEFAULT_SETTINGS.imageModel, videoModel: info.videoModel || DEFAULT_SETTINGS.videoModel, ...(info.imageFallback?.fingerprint?{imageFallbackFingerprint:info.imageFallback.fingerprint}:{}), ...provider.generationIdentity?.() };
}
function readBody(request, limit) {
  const declared = Number(request.headers['content-length']);
  if (declared > limit) { request.resume(); throw new HttpError(413, '请求内容过大', 'PAYLOAD_TOO_LARGE'); }
  return new Promise((done, reject) => {
    const chunks = []; let length = 0; let rejected = false;
    request.on('data', chunk => {
      length += chunk.length;
      if (length > limit) { if (!rejected) reject(new HttpError(413, '请求内容过大', 'PAYLOAD_TOO_LARGE')); rejected = true; chunks.length = 0; }
      else if (!rejected) chunks.push(chunk);
    });
    request.on('end', () => { if (!rejected) done(Buffer.concat(chunks)); });
    request.on('error', reject);
    request.on('aborted', () => reject(new HttpError(400, '上传连接已中断')));
  });
}
async function readJson(request) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) throw new HttpError(415, '请求须使用 application/json');
  try { return object(JSON.parse((await readBody(request, 1024 * 1024)).toString('utf8')), '请求内容'); }
  catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, 'JSON 格式错误'); }
}
function json(response, value, status = 200) {
  const bytes = JSON.stringify(value);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(bytes), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(bytes);
}
const mimeTypes = {
  reference: ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-msvideo', 'video/avi', 'video/msvideo'],
  audio: ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg', 'audio/aac', 'audio/mp4', 'audio/x-m4a', 'audio/webm', 'video/webm'],
  image: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'],
};
function sniffType(bytes, mime) {
  if (['video/x-msvideo', 'video/avi', 'video/msvideo'].includes(mime)) return isAviSignature(bytes);
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (mime === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6));
  if (mime === 'video/mp4' || mime === 'video/quicktime' || mime === 'audio/mp4' || mime === 'audio/x-m4a' || mime === 'image/avif') return bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
  if (mime.endsWith('/webm')) return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE';
  if (mime === 'audio/ogg') return bytes.toString('ascii', 0, 4) === 'OggS';
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
  if (mime === 'audio/aac') return bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
  return false;
}
async function streamFile(request, response, filePath, { mime, name, download = false, allowRange = true } = {}) {
  let file;
  try { file = await stat(filePath); } catch (error) { if (error.code === 'ENOENT') notFound(); throw error; }
  const headers = { 'Content-Type': mime || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': mime?.startsWith('text/html') ? 'no-cache' : 'private, max-age=3600' };
  if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name || basename(filePath))}`;
  if (allowRange) headers['Accept-Ranges'] = 'bytes';
  let start = 0; let end = file.size - 1; let status = 200;
  if (allowRange && request.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
    if (!match || (!match[1] && !match[2])) { response.setHeader('Content-Range', `bytes */${file.size}`); throw new HttpError(416, '不支持的媒体范围'); }
    if (!match[1]) { const suffix = Number(match[2]); start = Math.max(0, file.size - suffix); if (suffix === 0) start = file.size; }
    else { start = Number(match[1]); if (match[2]) end = Number(match[2]); }
    if (start >= file.size || start > end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) { response.setHeader('Content-Range', `bytes */${file.size}`); throw new HttpError(416, '媒体范围超出文件长度'); }
    end = Math.min(end, file.size - 1); status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${file.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  response.writeHead(status, headers);
  if (request.method === 'HEAD' || file.size === 0) { response.end(); return; }
  const stream = createReadStream(filePath, { start, end });
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

export async function createApp({ dataDir = resolve('.data'), databaseUrl, providerMode = 'live', stepMs = 1100, maxUploadBytes = 100 * 1024 * 1024, staticDir = resolve('dist'), providerConfig, fetchImpl, mediaFiles, sessionConfig, identityConfig, identityRequired = false, taskConcurrency = 16, ossArtifactBridge } = {}) {
  providerConfig = { ...providerConfig };
  assertProviderMode(providerMode, { dataDir });
  assertProductionIdentityConfig(identityConfig);
  const creationContent = createCreationContentProxy({config:providerConfig?.creationContent,fetchImpl});
  const artifactBridge = ossArtifactBridge === undefined ? await loadOssArtifactBridge(dataDir) : ossArtifactBridge;
  const session = createWorkspaceSession(sessionConfig);
  const queue = new TaskQueue({ concurrency:taskConcurrency });
  const enqueueJob = (job, work) => withContext({ownerId:job.ownerId,clientSource:job.billing?.clientSource??job.clientSource},()=>queue.enqueue(job.id,work));
  const store = new Store(dataDir, { databaseUrl });
  try { await store.init(); } catch(error) { await store.close().catch(()=>{}); throw error; }
  const mediaConcurrency = new MediaConcurrency({ dataDir, maximum: taskConcurrency }); let provider, activeProvider, runtimeControl;
  const createCurrentProvider = () => createProvider({ mode: providerMode, stepMs, dataDir, config: providerConfig, fetchImpl: trackSubmissionFetch(fetchImpl), mediaFiles, mediaConcurrency });
  const controlEnabled = providerConfig.commerce?.wallet?.enabled && (providerConfig.workbenchControlEnabled === true || process.env.ECOMMERCE_WORKBENCH_CONTROL_ENABLED === '1');
  if (controlEnabled) {
    runtimeControl = createWorkbenchRuntimeControl({ wallet:providerConfig.commerce.wallet, fetchImpl, config:providerConfig,
      busy:() => { const tasks=queue.info(), media=mediaConcurrency.info(), local=localMediaInfo(); return tasks.active>0||tasks.queued>0||media.active>0||media.queued>0||media.unresolved>0||local.active>0||local.queued>0||['creativeJobs','jobs'].some(kind=>[...store.maps[kind].values()].some(task=>['live','local'].includes(task.mode)&&!isSimulatedRecord(task)&&['queued','running'].includes(task.status))); },
      apply:() => { if(activeProvider) activeProvider=createCurrentProvider(); },
      applyLimits:limits => { queue.setConcurrency(limits.tasks); mediaConcurrency.setMaximum(limits.generation); setLocalMediaConcurrency(limits.localMedia); },
    });
    providerConfig.workbenchControl=runtimeControl;
  }
  providerConfig.modelAvailability = runtimeControl || createModelAvailability({ wallet:providerConfig.commerce?.wallet, fetchImpl });
  try {
    await mediaConcurrency.ready(); await runtimeControl?.refresh({force:true}); activeProvider=createCurrentProvider();
    // Keep a stable facade for every route while private clients are replaced
    // only after the original queue and provider leases have drained.
    provider=runtimeControl?new Proxy({}, {
      get:(_target,key)=>{const value=Reflect.get(activeProvider,key);return typeof value==='function'?value.bind(activeProvider):value;},
      ownKeys:()=>Reflect.ownKeys(activeProvider),
      getOwnPropertyDescriptor:(_target,key)=>Object.hasOwn(activeProvider,key)?{enumerable:true,configurable:true,value:activeProvider[key]}:undefined,
    }):activeProvider;
  }
  catch(error) { await store.close().catch(()=>{}); throw error; }
  let identity;
  try { identity = createIdentity({store,config:identityConfig,fetchImpl,onVerifiedIdentity:createWorkspaceIdentitySync({wallet:providerConfig.commerce?.wallet,fetchImpl})}); }
  catch(error) { await store.close(); throw error; }
  const workspaceIdentityBridge = createWorkspaceIdentityBridge({ wallet:providerConfig.commerce?.wallet, identity });
  const pricingTools=createCreativeTools({store,provider,dataDir,config:providerConfig||{},fetchImpl});
  const workbenchTextInputs = createWorkbenchTextInput({ store, provider, dataDir });
  const commerce = createCommerce({store,config:providerConfig?.commerce,fetchImpl,costResolver:task=>{if(providerConfig?.ycapi?.retailOnly&&(task.tool==='workbench-analysis'||!providerConfig?.commerce?.wallet?.enabled&&task.tool==='workbench-generation'&&(task.imageCount>0||task.settings?.duration>0)))throw new HttpError(503,'当前上架价格仅覆盖已列出的创作规格，请使用图片、视频或文字创作入口','RETAIL_PARAMETERS_UNAVAILABLE');return task.tool==='workbench-analysis'?workbenchTextInputs.quoteCost(task):(task.model?.protocol==='ycapi'&&['image','image-set','video','clone','audio'].includes(task.tool)||['chat','prompt','director','image-plan'].includes(task.tool))?pricingTools.quoteCost(task):undefined;}});
  const identityStatus = identity.status({headers:{}});
  if(identityRequired&&!identityStatus.configured&&!identityStatus.wechat?.configured&&!identity.passwordConfigured){await store.close();throw new Error('启用登录须配置 AUTH_SECRET，并启用账号密码、微信或验证码登录');}
  function authenticatedWorkspaceContext(request) {
    const authenticated=identity.authenticateContext(request);
    let ownerId=authenticated?.ownerId;
    const clientSource=authenticated?.clientSource||'unknown';
    if(!ownerId){
      if(request.headers.authorization&&!session.enabled)throw new HttpError(401,'登录凭证无效，请重新登录','AUTH_SESSION_INVALID');
      if(identityRequired&&!session.enabled)throw new HttpError(401,'请先登录后使用当前工作区','AUTH_REQUIRED');
      ownerId=session.authenticate(request);
    }
    if(request.headers['x-workspace-owner']&&request.headers['x-workspace-owner']!==ownerId)throw new HttpError(409,'工作区身份已改变，请重新加载后继续','WORKSPACE_CHANGED');
    return {ownerId,clientSource};
  }
  const modelCatalog = createModelCatalog({ provider, config: providerConfig });
  const mediaAvailabilityBridge = createMediaAvailabilityBridge({ modelCatalog, availability: providerConfig.modelAvailability, wallet: providerConfig.commerce?.wallet });
  const workspaceRoutes = createWorkspaceRoutes({ store, provider, dataDir, config: providerConfig || {}, modelCatalog, fetchImpl, readJson, json, queue, commerce, authorizeAgentStream:authenticatedWorkspaceContext });
  const speechRoutes = createSpeechRoutes({store,provider,dataDir,config:providerConfig||{},readJson,json,queue,commerce});
  const roleRegistration = createRoleRegistration({store,dataDir,media:provider.media,provider,config:providerConfig||{},fetchImpl,readJson,json,queue,commerce});
  const canvasSharing = createCanvasSharing({store,dataDir,reviewerOwner:providerConfig?.shareReviewerOwner||'local',allowSimulated:providerMode==='mock'});
  const executions = new Map(), startingProjects = new Set(); let shuttingDown = false;
  async function cancelWorkbenchTask(task, collection) {
    if(collection==='creativeJobs') {
      if(task.tool==='speech') return speechRoutes.adminCancel(task.id);
      if(task.tool==='role-registration') return roleRegistration.adminCancel(task.id);
      return workspaceRoutes.adminCancel(task.id);
    }
    if(!['queued','running'].includes(task.status))throw new HttpError(409,'只能取消等待中或执行中的任务');
    executions.get(task.id)?.controller.abort();task.status='cancelled';task.stage='已取消';task.updatedAt=now();
    task.events.push({time:task.updatedAt,message:'管理员停止了本地请求和等待；已提交的远端任务可能继续执行并计费。',progress:task.progress});
    const project=store.projects.get(task.projectId);if(project){project.status='cancelled';updateProject(project);}
    await commerce.finishTask(task,{outcome:'cancelled',submission:workbenchSubmission(task)});await store.persist();
  }
  const workbenchControlBridge=createWorkbenchControlBridge({wallet:providerConfig.commerce?.wallet,control:runtimeControl,store,queue,mediaConcurrency,localMediaInfo,cancelTask:cancelWorkbenchTask});
  const videoOperations = new Set(), inspectingAudioAssets = new Set(), inspectingVideoAssets = new Set();
  function localVideoOperation(request, response, work) {
    if (shuttingDown) throw new HttpError(503, '服务正在停止，请稍后重试');
    if (videoOperations.size >= 2) throw new HttpError(429, '视频准备正在处理其他文件，请稍后重试', 'VIDEO_IMPORT_BUSY');
    const controller = new AbortController(), operation = { controller, promise: null };
    const cancel = () => { if (!response.writableEnded) controller.abort(new HttpError(499, '视频准备已取消', 'VIDEO_IMPORT_CANCELLED')); };
    request.once('aborted', cancel); response.once('close', cancel); videoOperations.add(operation);
    operation.promise = runLocalMedia(() => work({ dataDir, ffmpegPath: providerConfig?.ffmpegPath, signal: controller.signal }), { signal: controller.signal }).finally(() => { request.removeListener('aborted', cancel); response.removeListener('close', cancel); videoOperations.delete(operation); });
    return operation.promise;
  }
  async function publishVideoAsset(asset, bytes, signal) {
    const path = join(dataDir, 'assets', asset.id); let file;
    try {
      file = await open(path, 'wx', 0o600); await file.writeFile(bytes, { signal }); signal?.throwIfAborted();
      store.assets.set(asset.id, asset); await store.persist();
      if (signal?.aborted) throw signal.reason;
      return asset;
    } catch (error) {
      if (file) { store.assets.delete(asset.id); await store.persist().catch(() => {}); await rm(path, { force: true }); } throw error;
    } finally { await file?.close(); }
  }
  const assetMap = () => store.assets;
  const allowSimulated = providerMode === 'mock';
  const customerRecord = value => assertNonSimulatedRecord(value, { allowSimulated });
  const getProject = id => customerRecord(store.projects.get(id) || notFound());
  const getJob = id => customerRecord(store.jobs.get(id) || notFound());
  const publicJob = job => { const { textPreparation, providerCost, ...result } = job; return publicRetailTask(result); };
  const activeJob = projectId => [...store.jobs.values()].find(job => job.projectId === projectId && ['queued', 'running'].includes(job.status));
  const generationSourcesMatch = (project, snapshot) => generationFingerprint(project) === generationFingerprint(snapshot);
  function verifyGenerationProvider(job) {
    const original = job.providerIdentity;
    if (original?.version !== 1 || !/^[a-f0-9]{64}$/.test(original.imageFingerprint || '') || !/^[a-f0-9]{64}$/.test(original.videoFingerprint || '')) throw new HttpError(409, '原任务没有可核验的接口地址与凭据身份；请先核对原服务商记录，不能直接恢复', 'PROVIDER_IDENTITY_UNVERIFIED');
    const current = generationProviderIdentity(provider);
    if (Object.keys({ ...original, ...current }).some(key => current[key] !== original[key])) throw new HttpError(409, '模型服务商、模型、接口地址或凭据已改变，请切回原接口配置后继续已有任务', 'PROVIDER_IDENTITY_CHANGED');
    return current;
  }
  const generationMissingKeys = operation => {
    const info = provider.info();
    if (info.mode !== 'live' || operation?.phase === 'compose') return [];
    const missing = info.missing || (info.configured ? [] : ['IMAGE_API_KEY', 'VIDEO_API_KEY']);
    return missing.filter(key => operation?.phase === 'images' ? key === 'IMAGE_API_KEY' : operation?.phase === 'videos' ? key === 'VIDEO_API_KEY' : true);
  };
  function updateProject(project) { project.updatedAt = now(); }
  const analysisIdentity = async () => provider.analysisIdentity ? provider.analysisIdentity() : { version: 1, fingerprint: 'mock' };
  async function verifyAnalysisProvider(job) {
    const original = job.analysisIdentity, current = await analysisIdentity();
    if (!original && job.mode === 'mock' && current.fingerprint === 'mock') return;
    if (!original || original.version !== 1 || typeof original.fingerprint !== 'string') throw new HttpError(409, '原分析任务缺少可核验的模型配置，请按当前配置重新分析', 'ANALYSIS_IDENTITY_UNVERIFIED');
    if (original.fingerprint !== current.fingerprint) throw new HttpError(409, '分析模型、接口凭据或音轨转写配置已改变，请按当前配置重新分析', 'ANALYSIS_IDENTITY_CHANGED');
  }
  function workbenchPending(job, checkpoint = job.checkpoint || {}) {
    if (job.kind === 'analysis') return { images: 0, seconds: job.snapshot.settings.duration, needsSubmissions: job.mode === 'live' };
    const phase = job.operation?.phase || 'all';
    if (phase === 'compose') return { images: 0, seconds: 0, needsSubmissions: false };
    const scenes = (job.snapshot.analysis?.scenes || []).filter(scene => !job.operation?.sceneId || scene.id === job.operation.sceneId);
    const saved = job.operation ? checkpoint.staged || {} : checkpoint;
    const cached = job.operation && !job.operation.sceneId ? Object.fromEntries(Object.entries(validSceneOutputs(job.snapshot)).filter(([, output]) => output.mode === job.mode)) : {};
    const images = ['all', 'images'].includes(phase) && !(!job.operation && checkpoint.videoTaskId)
      ? scenes.filter(scene => !saved.imageTasks?.[scene.id] && !saved.imageOutputs?.[scene.id] && !cached[scene.id]?.imageUrl).length : 0;
    const seconds = ['all', 'videos'].includes(phase) && !(!job.operation && checkpoint.videoTaskId)
      ? scenes.filter(scene => !saved.videoTasks?.[scene.id] && !saved.videoOutputs?.[scene.id] && !cached[scene.id]?.videoUrl).reduce((sum, scene) => sum + scene.end - scene.start, 0) : 0;
    return { images, seconds, needsSubmissions: job.mode === 'live' && (images > 0 || seconds > 0) };
  }
  function billingPlan(job){
    const pending = workbenchPending(job);
    const info = provider.info();
    const imageModelId = provider.imageProvider === 'toapis' ? 'toapis-image' : info.imageModel;
    const saleInputs = job.kind === 'generation' ? [
      ...(pending.images > 0 ? [{id:'images',kind:'image',modelId:imageModelId,resolution:provider.config?.storyboardImageResolution||'2k',count:pending.images,seconds:0}] : []),
      ...(pending.seconds > 0 ? [{id:'videos',kind:'video',modelId:info.videoModel,resolution:job.snapshot.settings.resolution,count:1,seconds:pending.seconds}] : []),
    ] : [];
    return {tool:job.kind==='analysis'?'workbench-analysis':'workbench-generation',imageCount:pending.images,settings:{modelId:job.kind==='analysis'?(info.analysisModel||'analysis'):(info.imageModel+'+'+info.videoModel),duration:pending.seconds},...(job.kind==='generation'?{saleInputs}:{}),...(job.kind==='generation'&&provider.video instanceof MetasoVideoClient?{model:{protocol:'metaso-h3'}}:{})};
  }
  function workbenchSubmission(job){
    const checkpoint=job.checkpoint||{},staged=checkpoint.staged||{};
    if(job.billingSubmissionTracked===true&&job.billingSubmission==='none')return 'none';
    if(job.billingSubmission==='submitted'||checkpoint.videoTaskId||Object.keys(checkpoint.imageTasks||{}).length||Object.keys(staged.imageTasks||{}).length||Object.keys(staged.videoTasks||{}).length)return 'submitted';
    if(job.billingSubmission==='unknown'||checkpoint.videoPending||checkpoint.imagePending?.length||staged.imagePending?.length||staged.videoPending?.length)return 'unknown';
    return 'none';
  }
  function workbenchNeedsSubmissions(job,checkpoint=job.checkpoint||{}){
    return workbenchPending(job, checkpoint).needsSubmissions;
  }
  function workbenchResumeCheckpoint(job){
    const checkpoint=resumableCheckpoint(job),staged=checkpoint.staged;
    if(staged&&['image','video'].some(type=>(staged[type+'Pending']||[]).some(id=>!staged[type+'Tasks']?.[id]&&!staged[type+'Outputs']?.[id])))throw new HttpError(409,'上游提交结果未确认，自动恢复可能重复计费；请先核对服务商任务或账单','AMBIGUOUS_UPSTREAM_SUBMISSION');
    if(checkpoint.imagePending.some(id=>!checkpoint.imageTasks[id]&&!checkpoint.imageOutputs[id])||checkpoint.videoPending&&!checkpoint.videoTaskId)throw new HttpError(409,'上游提交结果未确认，自动恢复可能重复计费；请先核对服务商任务或账单','AMBIGUOUS_UPSTREAM_SUBMISSION');
    const allImages=job.snapshot.analysis.scenes.length>0&&job.snapshot.analysis.scenes.every(scene=>checkpoint.imageOutputs[scene.id]);
    if(!Object.keys(checkpoint.imageTasks).length&&!checkpoint.videoTaskId&&!allImages&&!checkpoint.staged)throw new HttpError(409,'没有已确认的上游任务 ID 或完整本地分镜图片，不能安全恢复；重新生成可能再次计费','NO_UPSTREAM_CHECKPOINT');
    return checkpoint;
  }
  async function claimProjectLaunch(projectId,work){
    if(startingProjects.has(projectId))throw new HttpError(409,'此项目正在提交任务，请等待原请求完成','PROJECT_BUSY');
    startingProjects.add(projectId);try{return await work();}finally{startingProjects.delete(projectId);}
  }
  const startJob=(project,kind,snapshot=project,operation,confirmation)=>claimProjectLaunch(project.id,()=>startJobUnlocked(project,kind,snapshot,operation,confirmation));
  const resumeJob=(job,confirmation)=>claimProjectLaunch(job.projectId,()=>resumeJobUnlocked(job,confirmation));
  function editProject(body, project, creating = false) {
    if(!creating&&startingProjects.has(project.id))throw new HttpError(409,'此项目正在提交任务，请等待原请求完成','PROJECT_BUSY');
    const updated = clone(project);
    if (body.title !== undefined) updated.title = text(body.title, '项目名称', 120).trim() || '未命名复刻项目';
    if (body.instruction !== undefined) updated.instruction = text(body.instruction, '补充说明', 12000);
    if (body.referenceId !== undefined) updated.referenceId = body.referenceId === null || body.referenceId === '' ? undefined : text(body.referenceId, '参考视频 ID', 100);
    if (body.assetIds !== undefined) updated.assetIds = ids(body.assetIds, '替换素材', 18);
    if (body.frameIds !== undefined) updated.frameIds = ids(body.frameIds, '关键帧', 120);
    if (body.assetRoles !== undefined) updated.assetRoles = clone(object(body.assetRoles,'素材用途'));
    if (body.roleIds !== undefined) updated.roleIds = ids(body.roleIds, '角色', 18);
    if (body.speech !== undefined) updated.speech = clone(object(body.speech,'配音设置'));
    validateRecordReferences({ roleIds:updated.roleIds },store);
    if (body.settings !== undefined) updated.settings = settings(body.settings, project.settings);
    if (body.options !== undefined) updated.options = options(body.options, project.options);
    validateRoleReferences(updated, assetMap(),store.records);
    validateAssetReferences(updated, assetMap());
    const sourceChanged = project.referenceId !== updated.referenceId || JSON.stringify(project.frameIds) !== JSON.stringify(updated.frameIds);
    if (sourceChanged) { delete updated.analysis; delete updated.result; }
    if (body.analysis === null && !creating) delete updated.analysis;
    else if (body.analysis !== undefined && !creating) {
      if (!project.analysis || sourceChanged) throw new HttpError(400, '请先分析当前参考视频，再编辑分镜');
      updated.analysis = analysis(body.analysis, updated, assetMap());
    }
    if (body.result === null && !creating) delete updated.result;
    if (!generationSourcesMatch(project, updated)) delete updated.result;
    if(updated.voiceovers) updated.voiceovers=Object.fromEntries(Object.entries(updated.voiceovers).filter(([sceneId,voiceover])=>{
      const scene=updated.analysis?.scenes.find(item=>item.id===sceneId),role=store.records.get(voiceover.roleId);
      return scene && updated.speech?.roleId===voiceover.roleId && role?.data?.voice?.id===voiceover.voiceId && voiceover.fingerprint===voiceoverFingerprint(scene,voiceover.roleId,voiceover.voiceId) && store.assets.has(voiceover.assetId);
    }));
    updated.sceneOutputs = validSceneOutputs(updated);
    const running = activeJob(project.id);
    if (running?.kind === 'analysis') throw new HttpError(409, '分析任务进行中，请完成或取消后再编辑', 'PROJECT_BUSY');
    if (running?.kind === 'generation' && sourceChanged) throw new HttpError(409, '生成期间不能更换参考视频或关键帧；请取消任务后再修改', 'PROJECT_BUSY');
    if (!running) updated.status = updated.analysis ? 'review' : 'draft';
    updateProject(updated); return updated;
  }
  async function runJob(job, controller) {
    if (controller.signal.aborted || job.status === 'cancelled') {try{await commerce.finishTask(job,{outcome:'cancelled',submission:workbenchSubmission(job)});}finally{executions.delete(job.id);}return;}
    try {
    customerRecord(job);
    if (job.kind === 'analysis') await verifyAnalysisProvider(job);
    if (job.kind === 'generation' && job.mode === 'live') verifyGenerationProvider(job);
    validateRoleReferences(job.snapshot, assetMap(), store.records);
    if(job.snapshot.speech?.enabled){
      const role=store.records.get(job.snapshot.speech.roleId);
      if(Object.values(job.snapshot.voiceovers || {}).some(item=>item.roleId!==role.id||item.voiceId!==role.data.voice.id)) throw new HttpError(400,'音色已改变，请重新生成当前角色配音');
    }
    if(!job.tool || !job.billing?.reservationId)Object.assign(job,billingPlan(job));
    const needsSubmissions=workbenchNeedsSubmissions(job);
    if(needsSubmissions)await commerce.assertReservedTask(job,{billable:job.mode==='live'});
    if (controller.signal.aborted || shuttingDown || job.status === 'cancelled') return;
    job.status = 'running'; job.stage = job.kind === 'analysis' ? (job.mode === 'mock' ? '开始创建示例分镜（模拟）' : '开始分析视频') : (job.mode === 'mock' ? '开始生成流程（模拟）' : '开始调用生图与生视频接口'); job.progress = 1; job.updatedAt = now();
    job.events.push({ time: job.updatedAt, message: job.stage, progress: 1 }); await store.persist();
    const onProgress = async (progress, message) => {
      if (controller.signal.aborted || shuttingDown || job.status === 'cancelled') throw new DOMException('Task aborted', 'AbortError');
      job.progress = progress; job.stage = message; job.updatedAt = now(); job.events.push({ time: job.updatedAt, message, progress }); await store.persist();
    };
    const onCheckpoint = async checkpoint => {
      if (controller.signal.aborted || shuttingDown || job.status === 'cancelled') throw new DOMException('Task aborted', 'AbortError');
      job.checkpoint = generationCheckpoint(checkpoint, job.snapshot); job.updatedAt = now(); await store.persist();
    };
    const onSceneOutput = async output => {
      if (controller.signal.aborted || shuttingDown || job.status === 'cancelled') throw new DOMException('Task aborted', 'AbortError');
      const scene = job.snapshot.analysis?.scenes.find(scene => scene.id === output.sceneId);
      if (!scene || output.fingerprint !== sceneFingerprint(job.snapshot, scene)) throw new Error('镜头产物与执行快照不匹配');
      job.sceneOutputs ||= {}; job.sceneOutputs[output.sceneId] = clone(output);
      const current = getProject(job.projectId); const currentScene = current.analysis?.scenes.find(scene => scene.id === output.sceneId);
      if (currentScene && sceneFingerprint(current, currentScene) === output.fingerprint) {
        current.sceneOutputs ||= {};
        const previous = current.sceneOutputs[output.sceneId];
        if (previous && (previous.imageUrl !== output.imageUrl || previous.videoUrl !== output.videoUrl)) delete current.result;
        current.sceneOutputs[output.sceneId] = clone(output); updateProject(current);
      }
      await store.persist();
    };
      const snapshot = freeze(clone(job.snapshot));
      const assets = freeze(clone([...store.assets.values()].filter(asset => [snapshot.referenceId, ...snapshot.assetIds, ...snapshot.frameIds, ...Object.values(snapshot.voiceovers || {}).map(voiceover => voiceover.assetId)].includes(asset.id))));
      // Read and validate the exact frozen request before the billed boundary.
      const preparedInput = job.kind === 'analysis' && job.mode === 'live' && job.providerCost?.kind === 'text'
        ? await workbenchTextInputs.read(job, { retain: true }) : undefined;
      const onTextUsage = async evidence => { job.metadata = { ...job.metadata, textUsage: clone(evidence) }; job.updatedAt = now(); await store.persist(); };
      const output = await withSubmissionTracking(async () => {
        controller.signal.throwIfAborted();
        if (shuttingDown || job.status === 'cancelled') throw new DOMException('Task aborted', 'AbortError');
        await commerce.assertReservedTask(job, { billable: job.mode === 'live' });
        controller.signal.throwIfAborted();
        const previous = job.billingSubmission;
        const notSent = async () => { if (previous === undefined) delete job.billingSubmission; else job.billingSubmission = previous; await store.persist(); };
        job.billingSubmission = 'unknown';
        try { await store.persist(); }
        catch (error) { await notSent().catch(() => {}); throw error; }
        return notSent;
      }, () => provider[job.kind === 'analysis' ? 'analyze' : 'generate']({ project: snapshot, assets, signal: controller.signal, onProgress, operation: job.operation, resume: clone(job.checkpoint || {}), onCheckpoint, onSceneOutput, ...(preparedInput ? { preparedInput, onTextUsage } : {}) }));
      if (controller.signal.aborted || shuttingDown || job.status === 'cancelled') return;
      let project = getProject(job.projectId); let resultApplied = true;
      if (job.kind === 'analysis') {
        job.analysis = clone(output);
        resultApplied = generationSourcesMatch(project, job.snapshot);
        if (resultApplied) { project.analysis = output; project.sceneOutputs = {}; project.status = 'review'; delete project.result; }
        else project.status = project.analysis ? 'review' : 'draft';
      }
      else {
        const manifestUrl = `/api/jobs/${job.id}/manifest`;
        await writeFile(join(dataDir, 'manifests', `${job.id}.json`), JSON.stringify({ ...output.manifest, jobId: job.id, completedAt: now() }, null, 2), { mode: 0o600 });
        // Cancellation may arrive while the manifest file is being saved.
        if (controller.signal.aborted || shuttingDown || job.status === 'cancelled') return;
        job.manifestUrl = manifestUrl;
        if (output.result) job.result = { ...output.result, manifestUrl };
        if (output.sceneOutputs) job.sceneOutputs = clone(output.sceneOutputs);
        // A draft can be replaced during the asynchronous file write. Re-read it
        // before attaching outputs, and never attach source A's output to source B.
        project = getProject(job.projectId);
        resultApplied = generationSourcesMatch(project, job.snapshot);
        if (resultApplied) { if (job.result) project.result = clone(job.result); project.sceneOutputs = { ...project.sceneOutputs, ...job.sceneOutputs }; project.status = job.result ? 'completed' : 'review'; }
        else { delete project.result; project.status = project.analysis ? 'review' : 'draft'; }
      }
      if (job.kind === 'generation' && job.saleSnapshot && output.mode !== 'mock') {
        // The provider returns success only after every newly requested image
        // and normalized, duration-checked clip is saved. Reused/compose-only
        // stages were excluded by billingPlan before the original reservation.
        job.metadata = {...job.metadata,saleUsage:{requestHash:job.saleSnapshot.requestHash,lines:job.saleSnapshot.lines.map(line=>({id:line.id,count:line.count,seconds:line.seconds}))}};
      }
      job.status = 'succeeded'; job.progress = 100; job.stage = job.kind === 'analysis' ? (output.mode === 'mock' ? '示例分镜已就绪，请人工确认' : '视频分析已完成') : output.result ? (output.result.mode === 'mock' ? '模拟流程完成（参考切片已合成，未执行 AI 替换）' : '真实视频已生成并保存到本机') : job.operation?.phase === 'images' ? '分镜图片已保存，请逐镜审核' : '分镜视频已保存，可合成成片'; job.updatedAt = now();
      if (!resultApplied) job.stage += '；素材或输出设置已改变，结果保留在任务历史';
      job.events.push({ time: job.updatedAt, message: job.stage, progress: 100 }); updateProject(project); await store.persist();
    } catch (error) {
      if (shuttingDown || job.status === 'cancelled') return;
      job.status = 'failed'; job.stage = '任务失败'; job.error = error.message || '任务失败'; job.updatedAt = now();
      job.events.push({ time: job.updatedAt, message: job.error, progress: job.progress });
      const project = store.projects.get(job.projectId); if (project) { project.status = 'failed'; updateProject(project); }
      await store.persist();
    } finally {try{if(!shuttingDown)await commerce.finishTask(job,{outcome:job.status,submission:workbenchSubmission(job)});}finally{executions.delete(job.id);}}
  }
  async function prepareWorkbenchJob(project, kind, snapshot = project, operation) {
    await runtimeControl?.refresh({force:true}); runtimeControl?.assertFresh();
    customerRecord(snapshot);
    if (kind === 'analysis' && provider.info().mode === 'live' && !provider.info().analysisConfigured) throw new HttpError(503, '视频分析服务尚未配置，无法分析素材或提供分析报价。', 'ANALYSIS_NOT_CONFIGURED');
    const requiredKeys = generationMissingKeys(operation);
    if (kind === 'generation' && requiredKeys.length) throw new HttpError(503, `请在本机 .env 填写 ${requiredKeys.join('、')} 后重启服务`, 'PROVIDER_NOT_CONFIGURED');
    validateAssetReferences(snapshot, assetMap(), { requireReference: true });
    const reference=store.assets.get(snapshot.referenceId);
    if(reference?.archived||!reference?.mime?.startsWith('video/'))throw new HttpError(400,'参考视频已归档或格式不适用','INVALID_REFERENCE_VIDEO');
    validateRoleReferences(snapshot, assetMap(), store.records);
    if (kind === 'generation') {
      validateTimeline(snapshot);
      try { if (operation) provider.stageValidate?.(snapshot, [...store.assets.values()], operation); else provider.validate?.(snapshot, [...store.assets.values()]); }
      catch (error) { throw new HttpError(400, error.message, 'PROVIDER_LIMIT'); }
    }
    const date = now();
    const job = { id: crypto.randomUUID(), projectId: project.id, kind, mode: kind === 'analysis' ? (provider.info().analysisMode || provider.info().mode) : provider.info().mode, status: 'queued', progress: 0, stage: '等待执行', createdAt: date, updatedAt: date, events: [{ time: date, message: '任务已创建，已锁定执行快照', progress: 0 }], snapshot: clone(snapshot), billingSubmissionTracked: true, billingSubmission: 'none' };
    if (operation) job.operation = clone(operation);
    if (kind === 'generation' && job.mode === 'live') job.providerIdentity = generationProviderIdentity(provider);
    if (kind === 'analysis') job.analysisIdentity = await analysisIdentity();
    Object.assign(job,billingPlan(job));
    return job;
  }
  async function workbenchQuote(job,{remaining=false,queryOnly=false,action='start',sourceTaskId=''}={}){
    const quote=await commerce.quoteTask(job,{billable:workbenchNeedsSubmissions(job),remaining,queryOnly});
    const confirmationFingerprint=createHash('sha256').update(JSON.stringify({version:1,owner:currentOwner(),action,sourceTaskId,projectId:job.projectId,kind:job.kind,mode:job.mode,snapshot:job.snapshot,operation:job.operation||null,checkpoint:remaining?job.checkpoint||null:null,provider:job.kind==='analysis'?job.analysisIdentity:generationProviderIdentity(provider),price:quote.fingerprint})).digest('hex');
    return {...quote,confirmationFingerprint,requiresNewSubmissions:workbenchNeedsSubmissions(job),mode:job.mode,projectId:job.projectId};
  }
  function checkWorkbenchQuote(confirmation,quote){
    if(confirmation?.quoteFingerprint===undefined&&confirmation?.confirmationFingerprint===undefined)return;
    if(typeof confirmation.quoteFingerprint!=='string'||typeof confirmation.confirmationFingerprint!=='string'||confirmation.quoteFingerprint!==quote.fingerprint||confirmation.confirmationFingerprint!==quote.confirmationFingerprint)throw new HttpError(409,'项目、模型或报价已改变，请重新核对并确认','WORKBENCH_QUOTE_CHANGED');
  }
  async function startJobUnlocked(project, kind, snapshot = project, operation, confirmation) {
    if (activeJob(project.id)) throw new HttpError(409, '此项目已有正在执行的任务', 'PROJECT_BUSY');
    const job=await prepareWorkbenchJob(project,kind,snapshot,operation);
    if(confirmation?.quoteFingerprint!==undefined||confirmation?.confirmationFingerprint!==undefined){
      const quote=await workbenchQuote(job,{action:confirmation.action||'start',sourceTaskId:confirmation.sourceTaskId||''});checkWorkbenchQuote(confirmation,quote);
      validateAssetReferences(job.snapshot,assetMap(),{requireReference:true});validateRoleReferences(job.snapshot,assetMap(),store.records);
    }
    const controller = new AbortController();
    let projectChanged=false,previousStatus,previousUpdatedAt;
    await commerce.reserveTask(job,{collection:'jobs',billable:workbenchNeedsSubmissions(job),expectedQuoteFingerprint:confirmation?.quoteFingerprint,persistTask:()=>{previousStatus=project.status;previousUpdatedAt=project.updatedAt;project.status=kind==='analysis'?'analyzing':'generating';updateProject(project);projectChanged=true;},rollbackTask:()=>{if(projectChanged){project.status=previousStatus;project.updatedAt=previousUpdatedAt;}}});
    const execution = { controller, promise: null }; executions.set(job.id, execution);
    execution.promise = enqueueJob(job, () => runJob(job, controller)).catch(error => console.error('[job persistence]', error));
    return job;
  }
  async function resumeJobUnlocked(job,confirmation) {
    if (job.status !== 'failed' || job.kind !== 'generation' || job.mode !== 'live') throw new HttpError(409, '仅能继续已有上游任务的失败真实生成；取消的任务不能恢复', 'JOB_NOT_RESUMABLE');
    const project = getProject(job.projectId);
    if (activeJob(project.id)) throw new HttpError(409, '此项目已有正在执行的任务', 'PROJECT_BUSY');
    if (!generationSourcesMatch(project, job.snapshot)) throw new HttpError(409, '当前参考视频、替换素材、关键帧或输出设置已改变，不能继续原任务', 'STALE_GENERATION_SNAPSHOT');
    const info = provider.info();
    if (info.mode !== 'live' || generationMissingKeys(job.operation).length) throw new HttpError(503, '请配置此阶段的原真实模型接口并重启服务后继续已有任务', 'PROVIDER_NOT_CONFIGURED');
    const currentIdentity = verifyGenerationProvider(job);
    validateAssetReferences(job.snapshot, assetMap(), { requireReference: true });
    validateRoleReferences(job.snapshot, assetMap(), store.records);
    validateTimeline(job.snapshot);
    try { if (job.operation) provider.stageValidate?.(job.snapshot, [...store.assets.values()], job.operation); else provider.validate?.(job.snapshot, [...store.assets.values()]); }
    catch (error) { throw new HttpError(400, error.message, 'PROVIDER_LIMIT'); }
    const checkpoint = workbenchResumeCheckpoint(job);
    const previousExecution = executions.get(job.id)?.promise;
    // Reuse the same reservation for GET/local recovery; a refunded reservation
    // can reopen only for the original unspent quote, never a fresh full charge.
    if(previousExecution)await previousExecution;
    const quoting=clone(job);quoting.checkpoint=checkpoint;
    const resumedBillingPlan=!job.tool||!job.billing?.reservationId?billingPlan(quoting):undefined;
    if(resumedBillingPlan)Object.assign(quoting,resumedBillingPlan);
    if(confirmation?.quoteFingerprint!==undefined||confirmation?.confirmationFingerprint!==undefined){
      const quote=await workbenchQuote(quoting,{remaining:true,queryOnly:!workbenchNeedsSubmissions(job,checkpoint),action:'resume',sourceTaskId:job.id});checkWorkbenchQuote(confirmation,quote);
      if(quote.requiresNewSubmissions&&confirmation.allowNewSubmissions!==true)throw new HttpError(409,'原任务仍有未提交步骤，请先明确确认新增调用','WORKBENCH_SUBMISSION_CONFIRMATION_REQUIRED');
    }
    if(resumedBillingPlan)Object.assign(job,resumedBillingPlan);
    if(workbenchNeedsSubmissions(job,checkpoint))await commerce.reserveTask(job,{collection:'jobs',allowReopen:true,billable:true,expectedQuoteFingerprint:confirmation?.quoteFingerprint});
    const date = now();
    job.checkpoint = checkpoint; job.providerIdentity = currentIdentity; job.status = 'queued'; job.mode = 'live'; job.stage = '继续已有上游任务'; job.updatedAt = date;
    delete job.error; delete job.result;
    job.resumeFeeNotice = '已有上游任务继续查询，不重复提交；尚未提交的生图或视频步骤会按接口价格计费。';
    job.events.push({ time: date, message: `恢复原任务与执行快照；${job.resumeFeeNotice}`, progress: job.progress });
    project.status = 'generating'; updateProject(project);
    // A failed worker can still be finishing its persistence write. Let its
    // finally block run before installing the replacement execution handle.
    if (previousExecution) await previousExecution;
    const controller = new AbortController();
    const execution = { controller, promise: null }; executions.set(job.id, execution);
    await store.persist();
    execution.promise = enqueueJob(job, () => runJob(job, controller)).catch(error => console.error('[job persistence]', error));
    return job;
  }
  async function handle(request, response) {
    try {
      const url = new URL(request.url, 'http://127.0.0.1'); const path = decodeURIComponent(url.pathname); const method = request.method;
      if (await mediaAvailabilityBridge.handle(request, response, url)) return;
      if (await workspaceIdentityBridge.handle(request, response, url)) return;
      if (await workbenchControlBridge.handle(request, response, url)) return;
      if (await roleRegistration.handleInternal?.(request, response, url)) return;
      session.checkOrigin(request);
      if (method === 'GET' && path === '/api/health') return json(response, { status: 'ok', mode: provider.info().mode, runtime: { tasks: queue.info(), generation: mediaConcurrency.info(), localMedia: localMediaInfo() } });
      if(path==='/api/auth/status'&&method==='GET'){
        await identity.syncAuthenticated(request);
        const status=identity.status(request);let workspaceOwnerId=status.ownerId;
        if(!workspaceOwnerId&&(!identityRequired||session.enabled)){try{workspaceOwnerId=session.authenticate(request);}catch{/* Public status never exposes a workspace without a valid session. */}}
        return json(response,{...status,required:identityRequired,...(workspaceOwnerId?{workspaceOwnerId,clientSource:status.clientSource||'unknown'}:{})});
      }
      if(await identity.handle(request,response,path,method,{readJson,json}))return;
      if(['/api/commerce/webhook','/api/commerce/billing-webhook'].includes(path)&&await commerce.handle(request,response,path,method,{readJson,json}))return;
      if (await session.handle(request,response,path,method,{readJson,json})) return;
      // Go's published CMS is public. Only its exact read paths bypass workspace
      // authentication; no administrator route, client URL or credential is proxied.
      if (path.startsWith('/api/creation/')) return await creationContent.handle(request,response);
      if(method==='GET'&&path==='/api/canvas-discover')return json(response,canvasSharing.discover());
      const publicShare = /^\/api\/canvas-shares\/([A-Za-z0-9_-]{43})(?:\/assets\/([a-f0-9-]{36})\/file)?$/.exec(path);
      if(publicShare && ['GET','HEAD'].includes(method)) {
        if(publicShare[2]) {const file=canvasSharing.file(publicShare[1],publicShare[2]);return await streamFile(request,response,file.path,{mime:file.asset.mime,name:file.asset.name,download:url.searchParams.get('download')==='1'});}
        return json(response,canvasSharing.view(publicShare[1]));
      }
      let ownerId='local', clientSource='unknown';
      if(path.startsWith('/api/')){
        ({ownerId,clientSource}=authenticatedWorkspaceContext(request));
      }
      return await withContext({ownerId,clientSource}, async () => {
      const ownedAssetRoute = /^\/api\/assets\/([^/]+)(?:\/|$)/.exec(path);
      if (!allowSimulated && ownedAssetRoute && isSimulatedAsset(store.assets.get(ownedAssetRoute[1]), store)) throw new HttpError(409, '此历史素材来自模拟流程，不能作为正式素材处理。', 'SIMULATED_RECORD_UNAVAILABLE');
      if(path.startsWith('/api/account/')&&await commerce.handle(request,response,path,method,{readJson,json}))return;
      if(method==='GET'&&path==='/api/canvas-review/permissions')return json(response,canvasSharing.permissions());
      if(method==='GET'&&path==='/api/canvas-review')return json(response,canvasSharing.pending());
      const shareReview=/^\/api\/canvas-review\/([A-Za-z0-9_-]{43})$/.exec(path);
      if(shareReview&&method==='PATCH')return json(response,await canvasSharing.review(shareReview[1],await readJson(request)));
      const publications=/^\/api\/canvas\/([a-f0-9-]{36})\/publications$/.exec(path);
      if(publications&&method==='GET')return json(response,canvasSharing.publications(publications[1]));
      const shareCreate=/^\/api\/canvas\/([a-f0-9-]{36})\/share$/.exec(path);
      if(shareCreate&&method==='POST')return json(response,await canvasSharing.share(shareCreate[1],await readJson(request)),201);
      if(shareCreate&&method==='DELETE')return json(response,await canvasSharing.revoke(shareCreate[1]));
      const shareCopy=/^\/api\/canvas-shares\/([A-Za-z0-9_-]{43})\/copy$/.exec(path);
      if(shareCopy&&method==='POST')return json(response,await canvasSharing.copy(shareCopy[1]),201);
      if (method === 'GET' && path === '/api/providers') return json(response, provider.info());
      if (await speechRoutes.handle(request,response,path,method,url)) return;
      if (await roleRegistration.handle(request,response,path,method,url)) return;
      if (await workspaceRoutes.handle(request, response, path, method, url)) return;
      const outputRoute = /^\/api\/outputs\/([a-f0-9-]{36}\.(mp4|png|jpg|webp|wav|mp3))$/.exec(path);
      if (outputRoute && ['GET', 'HEAD'].includes(method)) {
        if (!allowSimulated && isSimulatedOutput(path, store)) throw new HttpError(409, '此历史文件来自模拟流程，不能作为正式产物提供。', 'SIMULATED_RECORD_UNAVAILABLE');
        if (![...store.assets.values(),...store.projects.values(),...store.jobs.values(),...store.creativeJobs.values()].some(value=>referencesUrl(value,path))) notFound();
        if (await artifactBridge?.redirect(request, response, {ownerId: currentOwner(), namespace: 'outputs', id: outputRoute[1], download: url.searchParams.get('download') === '1'})) return;
        const mime = { mp4: 'video/mp4', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', wav:'audio/wav', mp3:'audio/mpeg' }[outputRoute[2]];
        return await streamFile(request, response, join(dataDir, 'outputs', outputRoute[1]), { mime, name: outputRoute[1], download: url.searchParams.get('download') === '1' });
      }
      if (method === 'POST' && path === '/api/video/inspect') {
        const contentType = request.headers['content-type'];
        if (!contentType?.toLowerCase().startsWith('multipart/form-data;')) throw new HttpError(415, '视频探测须使用multipart/form-data');
        const bytes = await readBody(request, maxUploadBytes + 64 * 1024);
        let form; try { form = await new Request('http://localhost/inspect', { method: 'POST', headers: { 'content-type': contentType }, body: bytes }).formData(); } catch { throw new HttpError(400, '视频表单无法解析'); }
        const file = form.get('file');
        if (!file || typeof file === 'string' || !file.size || file.size > Math.min(maxUploadBytes, 100 * 1024 * 1024)) throw new HttpError(400, '请选择不超过100MB的非空AVI视频');
        if (!/\.avi$/i.test(file.name)) throw new HttpError(415, '此服务端探测入口用于AVI格式');
        const fileBytes = Buffer.from(await file.arrayBuffer());
        const value = await localVideoOperation(request, response, context => inspectAviVideo(fileBytes, context));
        return json(response, value);
      }
      if (method === 'GET' && path === '/api/assets') return json(response, byRecent(store.assets).filter(asset => allowSimulated || !isSimulatedAsset(asset, store)));
      if (method === 'POST' && path === '/api/assets') {
        const contentType = request.headers['content-type'];
        if (!contentType?.toLowerCase().startsWith('multipart/form-data;')) throw new HttpError(415, '上传须使用 multipart/form-data');
        const bytes = await readBody(request, maxUploadBytes + 64 * 1024);
        let form;
        try { form = await new Request('http://localhost/upload', { method: 'POST', headers: { 'content-type': contentType }, body: bytes }).formData(); }
        catch { throw new HttpError(400, '上传表单无法解析'); }
        const file = form.get('file'); const kind = form.get('kind');
        if (!file || typeof file === 'string' || !file.size) throw new HttpError(400, '请选择非空文件');
        if (!ASSET_KINDS.includes(kind)) throw new HttpError(400, '不支持的素材类型');
        const kindLimit = Math.min(maxUploadBytes, (kind === 'reference' ? 100 : kind === 'audio' ? 30 : 20) * 1024 * 1024);
        if (file.size > kindLimit) throw new HttpError(413, `文件不能超过 ${Number((kindLimit / 1024 / 1024).toFixed(2))} MB`);
        const extensionMimes = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.webm': kind === 'audio' ? 'audio/webm' : 'video/webm', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.aac': 'audio/aac' };
        const declaredMime = file.type.toLowerCase().split(';')[0];
        const mime = !declaredMime || declaredMime === 'application/octet-stream' ? extensionMimes[extname(file.name).toLowerCase()] || '' : declaredMime;
        if (!(mimeTypes[kind] || mimeTypes.image).includes(mime)) throw new HttpError(415, '文件格式与素材类型不匹配；支持 MP4/MOV/AVI/WebM、PNG/JPEG/WebP/GIF/AVIF 和常见音频');
        const fileBytes = Buffer.from(await file.arrayBuffer());
        if (!sniffType(fileBytes, mime)) throw new HttpError(415, '文件内容与声明格式不匹配');
        const aviInput = ['video/x-msvideo', 'video/avi', 'video/msvideo'].includes(mime);
        let metadata;
        try { metadata = object(JSON.parse(form.get('metadata') || '{}'), '素材元数据'); } catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, '素材元数据 JSON 格式错误'); }
        const asset = { id: crypto.randomUUID(), kind, name: basename(file.name.replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 250) || '素材', mime, size: file.size, createdAt: now() };
        for (const key of ['duration', 'width', 'height']) {
          if (!aviInput && metadata[key] !== undefined) {
            if (!Number.isFinite(metadata[key]) || metadata[key] <= 0 || metadata[key] > (key === 'duration' ? 3600 : 20000)) throw new HttpError(400, `素材 ${key} 必须为有效正数`);
            asset[key] = metadata[key];
          }
        }
        if (metadata.timestamp !== undefined) {
          if (kind !== 'frame' || !Number.isFinite(metadata.timestamp) || metadata.timestamp < 0 || metadata.timestamp > 3600) throw new HttpError(400, '关键帧时间戳无效');
          asset.timestamp = metadata.timestamp;
        }
        const roleLabel = { image: '图片', product: '商品', person: '人物', background: '背景', audio: '音频', reference: '参考视频', frame: '关键帧' }[kind];
        const number = 1 + Math.max(0, ...[...store.assets.values()].filter(entry => entry.alias?.startsWith('@'+roleLabel)).map(entry => Number(entry.alias?.match(new RegExp('^@'+roleLabel+'(\\d+)$'))?.[1]) || 0));
        asset.alias = `@${roleLabel}${number}`; asset.source = 'upload';
        asset.url = `/api/assets/${asset.id}/file`;
        if (aviInput) {
          const result = await localVideoOperation(request, response, async context => {
            const converted = await importAviVideo(fileBytes, context);
            Object.assign(asset, converted.metadata, { mime: converted.mime, size: converted.bytes.length, name: asset.name.replace(/\.avi$/i, '') + '.mp4', processing: { tool: 'video-import', method: 'ffmpeg-local', sourceAssetIds: [], label: 'AVI转为浏览器可播放的H264/AAC MP4', originalName: asset.name, originalMime: mime } });
            return publishVideoAsset(asset, converted.bytes, context.signal);
          });
          return json(response, result, 201);
        }
        await writeFile(join(dataDir, 'assets', asset.id), fileBytes, { mode: 0o600 });
        store.assets.set(asset.id, asset); await store.persist(); return json(response, asset, 201);
      }
      const inspectAudioRoute=/^\/api\/assets\/([a-f0-9-]{36})\/inspect-audio$/.exec(path);
      if(inspectAudioRoute&&method==='POST'){
        if(Number(request.headers['content-length']||0)>0||request.headers['transfer-encoding']){const body=await readJson(request);if(!body||Array.isArray(body)||Object.keys(body).length)throw new HttpError(400,'音频核验不接受客户端元数据','AUDIO_INSPECT_INPUT');}
        const source=store.assets.get(inspectAudioRoute[1])||notFound();
        if(source.archived)notFound();
        const inspectionKey=currentOwner()+':'+source.id;
        if(inspectingAudioAssets.has(inspectionKey))throw new HttpError(409,'此音频正在核验，请等待原请求完成','AUDIO_INSPECT_BUSY');
        inspectingAudioAssets.add(inspectionKey);
        try{
          const metadata=await localVideoOperation(request,response,context=>inspectUploadedAudio(source,context));
          const current=store.assets.get(source.id)||notFound();if(current.archived)notFound();
          const previous=current.duration;current.duration=metadata.duration;
          try{await store.persist();}catch(error){if(previous===undefined)delete current.duration;else current.duration=previous;await store.persist().catch(()=>{});throw error;}
          return json(response,current);
        }finally{inspectingAudioAssets.delete(inspectionKey);}
      }
      const inspectVideoRoute=/^\/api\/assets\/([a-f0-9-]{36})\/inspect-video$/.exec(path);
      if(inspectVideoRoute&&method==='POST'){
        if(Number(request.headers['content-length']||0)>0||request.headers['transfer-encoding']){const body=await readJson(request);if(!body||Array.isArray(body)||Object.keys(body).length)throw new HttpError(400,'视频核验不接受客户端元数据','VIDEO_INSPECT_INPUT');}
        const source=store.assets.get(inspectVideoRoute[1])||notFound();
        if(source.archived)notFound();
        const inspectionKey=currentOwner()+':'+source.id;
        if(inspectingVideoAssets.has(inspectionKey))throw new HttpError(409,'此视频正在核验，请等待原请求完成','VIDEO_INSPECT_BUSY');
        inspectingVideoAssets.add(inspectionKey);
        try{
          const metadata=await localVideoOperation(request,response,context=>inspectUploadedVideo(source,context));
          const current=store.assets.get(source.id)||notFound();if(current.archived)notFound();
          const keys=['width','height','duration','fps'],previous=Object.fromEntries(keys.map(key=>[key,current[key]]));
          Object.assign(current,metadata);
          try{await store.persist();}catch(error){for(const key of keys){if(previous[key]===undefined)delete current[key];else current[key]=previous[key];}await store.persist().catch(()=>{});throw error;}
          return json(response,current);
        }finally{inspectingVideoAssets.delete(inspectionKey);}
      }
      const prepareVideoRoute = /^\/api\/assets\/([a-f0-9-]{36})\/prepare-video$/.exec(path);
      if (prepareVideoRoute && method === 'POST') {
        const source = store.assets.get(prepareVideoRoute[1]) || notFound(), body = await readJson(request);
        if (Object.keys(body).some(key => key !== 'profile') || body.profile !== 'erase') throw new HttpError(400, '视频准备仅支持profile=erase');
        const result = await localVideoOperation(request, response, async context => {
          const prepared = await prepareEraseVideo(source, context); context.signal.throwIfAborted();
          const currentSource = store.assets.get(source.id);
          if (!currentSource || currentSource.archived) throw new HttpError(400, '原视频已归档或不存在，请重新选择');
          if (!prepared.changed) {
            const value = { ...currentSource, ...prepared.metadata }; store.assets.set(value.id, value); await store.persist(); return value;
          }
          const id = crypto.randomUUID(), number = 1 + Math.max(0, ...[...store.assets.values()].filter(entry => entry.kind === 'reference').map(entry => Number(entry.alias?.match(/(\d+)$/)?.[1]) || 0));
          const asset = { id, kind: 'reference', name: source.name.replace(/\.[^.]+$/, '') + '-擦除2K.mp4', mime: 'video/mp4', size: prepared.bytes.length, createdAt: now(), url: `/api/assets/${id}/file`, alias: `@参考视频${number}`, source: 'generated', ...prepared.metadata, ...(source.libraryId ? { libraryId: source.libraryId } : {}), processing: { tool: 'prepare-video', profile: 'erase', method: 'ffmpeg-local', sourceAssetIds: [source.id], label: '擦除前按长边2048等比压缩，保留原素材', sourceMetadata: prepared.sourceMetadata } };
          return publishVideoAsset(asset, prepared.bytes, context.signal);
        });
        return json(response, result, result.id === source.id ? 200 : 201);
      }
      const assetRoute = /^\/api\/assets\/([a-z0-9-]+)\/(file|download)$/.exec(path);
      if (assetRoute && ['GET', 'HEAD'].includes(method)) {
        const asset = store.assets.get(assetRoute[1]) || notFound();
        if (!allowSimulated && isSimulatedAsset(asset, store)) throw new HttpError(409, '此历史素材来自模拟流程，不能作为正式素材提供。', 'SIMULATED_RECORD_UNAVAILABLE');
        // Web Audio needs the same origin. The proxy bridge preserves it; only
        // the legacy signed-redirect bridge must keep using the local mirror.
        const localPlayback = assetRoute[2] === 'file' && url.searchParams.get('playback') === 'local' && /^(?:audio|video)\//.test(asset.mime);
        const displayPlayback = assetRoute[2] === 'file' && url.searchParams.get('playback') === 'display' && /^video\//.test(asset.mime);
        if ((!localPlayback || artifactBridge?.supportsLocalPlayback) && asset.source === 'generated' && await artifactBridge?.redirect(request, response, {ownerId: currentOwner(), namespace: 'assets', id: asset.id, download: assetRoute[2] === 'download' || url.searchParams.get('download') === '1', ...(displayPlayback ? {display: true} : {})})) return;
        return await streamFile(request, response, join(dataDir, 'assets', asset.id), { mime: asset.mime, name: asset.name, download: assetRoute[2] === 'download' || url.searchParams.get('download') === '1' });
      }
      if (method === 'GET' && path === '/api/projects') return json(response, byRecent(store.projects).filter(project => allowSimulated || !isSimulatedRecord(project)));
      if (method === 'POST' && path === '/api/projects') {
        const body = await readJson(request); const date = now();
        const project = editProject(body, { id: crypto.randomUUID(), title: '未命名复刻项目', createdAt: date, updatedAt: date, status: 'draft', assetIds: [], frameIds: [], instruction: '', settings: clone(DEFAULT_SETTINGS), options: clone(DEFAULT_OPTIONS) }, true);
        store.projects.set(project.id, project); await store.persist(); return json(response, project, 201);
      }
      const projectRoute = /^\/api\/projects\/([a-z0-9-]+)(?:\/(analyze|generate|quote))?$/.exec(path);
      if (projectRoute) {
        const project = getProject(projectRoute[1]);
        if (method === 'GET' && !projectRoute[2]) return json(response, project);
        if (method === 'PATCH' && !projectRoute[2]) {
          const body = await readJson(request);
          const updated = editProject(body, getProject(project.id)); store.projects.set(project.id, updated); await store.persist(); return json(response, updated);
        }
        if(method==='POST'&&projectRoute[2]==='quote'){
          const body=await readJson(request);
          if(!body||!['analysis','generation'].includes(body.kind)||Object.keys(body).some(key=>!['kind','phase','sceneId'].includes(key)))throw new HttpError(400,'请指定分析或生成步骤','WORKBENCH_QUOTE_INPUT');
          if(activeJob(project.id)||startingProjects.has(project.id))throw new HttpError(409,'此项目已有正在执行的任务','PROJECT_BUSY');
          if(body.kind==='analysis'&&(body.phase!==undefined||body.sceneId!==undefined))throw new HttpError(400,'分析报价不能指定生成步骤','WORKBENCH_QUOTE_INPUT');
          const operation=body.kind==='generation'&&(body.phase!==undefined||body.sceneId!==undefined)?generationOperation(body):undefined;
          if(operation?.sceneId&&!project.analysis?.scenes.some(scene=>scene.id===operation.sceneId))throw new HttpError(400,'指定分镜不存在');
          return json(response,await workbenchQuote(await prepareWorkbenchJob(project,body.kind,project,operation)));
        }
        if (method === 'POST' && projectRoute[2]) {
          const body = Number(request.headers['content-length'] || 0) > 0 || request.headers['transfer-encoding'] ? await readJson(request) : {};
          const current = getProject(project.id);
          const operation = projectRoute[2] === 'generate' && (body.phase !== undefined || body.sceneId !== undefined) ? generationOperation(body) : undefined;
          if (operation?.sceneId && !current.analysis?.scenes.some(scene => scene.id === operation.sceneId)) throw new HttpError(400, '指定分镜不存在');
          return json(response, publicJob(await startJob(current, projectRoute[2] === 'analyze' ? 'analysis' : 'generation', current, operation,body)), 202);
        }
      }
      if (method === 'GET' && path === '/api/jobs') return json(response, byRecent(store.jobs).filter(job => allowSimulated || !isSimulatedRecord(job)).map(publicJob));
      const jobRoute = /^\/api\/jobs\/([a-z0-9-]+)(?:\/(cancel|retry|resume|manifest|quote))?$/.exec(path);
      if (jobRoute) {
        const job = getJob(jobRoute[1]);
        if (method === 'GET' && !jobRoute[2]) return json(response, publicJob(job));
        if(method==='POST'&&jobRoute[2]==='quote'){
          const body=await readJson(request);
          if(!body||!['retry','resume'].includes(body.action)||Object.keys(body).some(key=>key!=='action'))throw new HttpError(400,'任务报价操作无效','WORKBENCH_QUOTE_INPUT');
          if(!['failed','cancelled'].includes(job.status))throw new HttpError(409,'此任务当前不可重试或恢复');
          const project=getProject(job.projectId);
          if(activeJob(project.id)||startingProjects.has(project.id))throw new HttpError(409,'此项目已有正在执行的任务','PROJECT_BUSY');
          if(job.kind==='analysis'&&(project.referenceId!==job.snapshot.referenceId||JSON.stringify(project.frameIds)!==JSON.stringify(job.snapshot.frameIds)||project.settings.duration!==job.snapshot.settings.duration)||job.kind==='generation'&&!generationSourcesMatch(project,job.snapshot))throw new HttpError(409,'原任务输入已改变，请按当前项目重新报价','STALE_GENERATION_SNAPSHOT');
          if(body.action==='retry')return json(response,await workbenchQuote(await prepareWorkbenchJob(project,job.kind,job.snapshot,job.operation),{action:'retry',sourceTaskId:job.id}));
          if(job.status!=='failed'||job.kind!=='generation'||job.mode!=='live')throw new HttpError(409,'仅能恢复失败的真实生成任务','JOB_NOT_RESUMABLE');
          verifyGenerationProvider(job);
          const quoted=clone(job);quoted.checkpoint=workbenchResumeCheckpoint(job);
          if(!quoted.tool||!quoted.billing?.reservationId)Object.assign(quoted,billingPlan(quoted));
          return json(response,await workbenchQuote(quoted,{remaining:true,queryOnly:!workbenchNeedsSubmissions(quoted),action:'resume',sourceTaskId:job.id}));
        }
        if (method === 'POST' && jobRoute[2] === 'cancel') {
          if (!['queued', 'running'].includes(job.status)) throw new HttpError(409, '只能取消等待中或执行中的任务');
          executions.get(job.id)?.controller.abort(); job.status = 'cancelled'; job.stage = '已取消'; job.updatedAt = now();
          job.events.push({ time: job.updatedAt, message: job.mode === 'mock' ? '用户取消了模拟任务；未调用真实模型' : '已停止本地请求和等待；已提交的远端任务可能继续执行并计费，请查看任务详情中的上游任务 ID。', progress: job.progress });
          const project = getProject(job.projectId); project.status = 'cancelled'; updateProject(project); await commerce.finishTask(job,{outcome:'cancelled',submission:workbenchSubmission(job)});await store.persist(); return json(response, publicJob(job));
        }
        if (method === 'POST' && jobRoute[2] === 'retry') {
          const body=Number(request.headers['content-length']||0)>0||request.headers['transfer-encoding']?await readJson(request):{};
          const currentJob=getJob(job.id);
          if (!['failed', 'cancelled'].includes(currentJob.status)) throw new HttpError(409, '只能重试失败或取消的任务');
          if (currentJob.kind === 'analysis' && (currentJob.billing?.status === 'review' || currentJob.billingSubmission === 'unknown')) throw new HttpError(409, '原分析提交或费用尚未确认，请先核对原任务，不会重复提交模型', 'AMBIGUOUS_UPSTREAM_SUBMISSION');
          const project = getProject(currentJob.projectId);
          if (currentJob.kind === 'analysis' && (project.referenceId !== currentJob.snapshot.referenceId || JSON.stringify(project.frameIds) !== JSON.stringify(currentJob.snapshot.frameIds) || project.settings.duration !== currentJob.snapshot.settings.duration)) {
            throw new HttpError(409, '当前参考视频、关键帧或目标时长已改变，请重新分析当前素材', 'STALE_ANALYSIS_SNAPSHOT');
          }
          if (currentJob.kind === 'generation' && !generationSourcesMatch(project, currentJob.snapshot)) {
            throw new HttpError(409, '当前参考视频、替换素材、关键帧或输出设置已改变，请按当前草稿重新生成', 'STALE_GENERATION_SNAPSHOT');
          }
          return json(response, publicJob(await startJob(project, currentJob.kind, currentJob.snapshot, currentJob.operation,{...body,action:'retry',sourceTaskId:currentJob.id})), 202);
        }
        if (method === 'POST' && jobRoute[2] === 'resume') {const body=Number(request.headers['content-length']||0)>0||request.headers['transfer-encoding']?await readJson(request):{};return json(response,publicJob(await resumeJob(getJob(job.id),body)),202);}
        if (['GET', 'HEAD'].includes(method) && jobRoute[2] === 'manifest') {
          if (!(job.manifestUrl || job.result?.manifestUrl) || job.status !== 'succeeded') notFound();
          return await streamFile(request, response, join(dataDir, 'manifests', `${job.id}.json`), { mime: 'application/json; charset=utf-8', name: `复刻任务-${job.id}.json`, download: true, allowRange: false });
        }
      }
      if (path.startsWith('/api/')) notFound();
      if (['GET', 'HEAD'].includes(method)) {
        if (/^\/(?:verification|outputs?|research|docs|server|scripts|backend|skills|demo)(?:\/|$)/i.test(path)) notFound();
        const requested = resolve(staticDir, '.' + path);
        if (requested !== staticDir && !requested.startsWith(staticDir + sep)) notFound();
        const staticMimes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg' };
        try {
          const file = await stat(requested);
          if (file.isFile()) {
            const mime = staticMimes[extname(requested).toLowerCase()];
            return await streamFile(request, response, requested, { mime, allowRange: /^(video|audio)\//.test(mime || '') });
          }
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (!extname(path)) return await streamFile(request, response, join(staticDir, 'index.html'), { mime: staticMimes['.html'], allowRange: false });
      }
      notFound();
      });
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      const status = error instanceof HttpError ? error.status : error instanceof URIError ? 400 : 500;
      if (status === 500) console.error('[server]', error);
      json(response, { error: status === 500 ? '本地服务异常，请查看终端日志' : error.message, code: error.code || (status === 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST') }, status);
    }
  }
  const server = http.createServer((request, response) => { void handle(request, response); });
  server.requestTimeout = 120_000; server.headersTimeout = 30_000;
  workspaceRoutes.recoverQueued();
  speechRoutes.recoverQueued?.();
  roleRegistration.recoverQueued();
  for(const job of store.maps.jobs.values()) if(job.status==='queued'&&(allowSimulated||['live','local'].includes(job.mode)&&!isSimulatedRecord(job))) withContext({ownerId:job.ownerId,clientSource:job.billing?.clientSource??job.clientSource},()=>{
    const controller=new AbortController(); const execution={controller,promise:null};executions.set(job.id,execution);
    execution.promise=enqueueJob(job,()=>runJob(job,controller)).catch(error=>console.error('[job recovery]',error));
  });
  const identityBackfill = identity.syncVerifiedAccounts();
  return {
    server, store, queue,
    listen: (port = 4174, host = '127.0.0.1') => new Promise((done, reject) => { server.once('error', reject); server.listen(port, host, () => { server.removeListener('error', reject); done(server.address()); }); }),
    close: async () => {
      shuttingDown = true; for (const execution of executions.values()) execution.controller.abort();
      await identity.close(); await identityBackfill;
      for (const operation of videoOperations) operation.controller.abort(new HttpError(499, '服务停止，视频准备已取消', 'VIDEO_IMPORT_CANCELLED'));
      await Promise.allSettled([...videoOperations].map(operation => operation.promise));
      const closingQueue=queue.close();
      await workspaceRoutes.close();
      await speechRoutes.close();
      await roleRegistration.close();
      await closingQueue;
      await Promise.allSettled([...executions.values()].map(execution => execution.promise));
      // A clean shutdown knows which workers stopped. Settle their reservation
      // from the durable submission boundary; queued work remains resumable.
      for (const job of store.maps.jobs.values()) if (job.status === 'running') await withContext({ownerId:job.ownerId,clientSource:job.billing?.clientSource??job.clientSource}, async () => {
        job.status = 'failed'; job.stage = '任务中断'; job.error = '服务已停止；重启后请恢复查询或核对任务记录。未提交任务的积分已退回，已有上游任务不会自动重复提交。'; job.updatedAt = now();
        job.events.push({ time: job.updatedAt, message: job.error, progress: job.progress });
        const project = store.projects.get(job.projectId); if (project) { project.status = 'failed'; updateProject(project); }
        await commerce.finishTask(job, { outcome: 'failed', submission: workbenchSubmission(job) });
      });
      await store.persist(); await store.pending;
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      await mediaConcurrency.close(); await store.close();
    },
  };
}
