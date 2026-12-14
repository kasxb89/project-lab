import { createHash, randomUUID } from 'node:crypto';
import { open, mkdir, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { YcapiClient, ycapiPriceTimingEvidence } from './providers/ycapi.mjs';
import { buildYcapiParams, validateYcapiSettings } from '../shared/ycapi-parameters.mjs';
import { buildImageSkillPrompt } from '../shared/image-skills.mjs';
import { compileVideoDirectorPrompt, validateVideoDirectorPlan } from './video-director-plan.mjs';
import { buildVideoReferenceBindings, bindVideoPrompt } from './video-reference-bindings.mjs';
import { ordinaryVideoPrompt } from './video-creative-direction.mjs';
import { boundedMap } from './bounded-workers.mjs';
import { currentOwner } from './tenant-context.mjs';
import { copyVideoFile, MAX_VIDEO_SEGMENT_BYTES } from './streamed-video.mjs';
import { YCAPI_MAX_UPLOAD_BYTES } from '../shared/ycapi-transport-limits.mjs';
import { retailMediaPrice,assertRetailMediaQuote,verifyRetailTokenChannel } from './retail-policy.mjs';

const uploadsByStore = new WeakMap();
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_UPLOAD = YCAPI_MAX_UPLOAD_BYTES;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const round = value => Math.round(value * 1e6) / 1e6;
const hash = value => createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value)).digest('hex');
const fail = (message, code = 'YCAPI_RUNTIME_INVALID', status = 409) => { throw Object.assign(new Error(message), { code, status }); };
const languagePrompts = { 中文: '所有画面文案使用中文，商品原有包装文字按参考保留。', 英文: '所有画面文案使用英文，商品原有包装文字按参考保留。', 泰国: '画面文案使用泰语。', 马来西亚: '画面文案使用马来语。', 巴西: '画面文案使用巴西葡萄牙语。', 无文案: '画面不包含文案、文字标题或标签。' };
const schemaOf = model => model.paramSchema || model.param_schema || {};
const EPSILON = 1e-6;

/** Only new quotes use this planner. Accepted plans retain their exact entries
 * during execution/recovery, including the legacy fixed 15-second grid. */
function h3SegmentRanges(target, directorPlan, audio) {
  const grid = Array.from({ length: Math.ceil(target / 15) }, (_, index) => ({ start: index * 15, end: Math.min(target, (index + 1) * 15) }));
  const spoken = audio && directorPlan ? directorPlan.scenes.filter(scene => scene.dialogue.trim()) : [];
  const crossing = end => spoken.find(scene => scene.start < end - EPSILON && scene.end > end + EPSILON);
  if (!spoken.length || !grid.some(range => crossing(range.end))) return grid;
  const plan = preferShotEnds => {
    const ranges = []; let start = 0;
    while (start < target - EPSILON) {
      const limit = Math.min(target, start + 15);
      const cuts = preferShotEnds ? directorPlan.scenes.filter(scene => scene.end > start + EPSILON && scene.end <= limit + EPSILON).map(scene => scene.end) : [];
      let end = cuts.length ? Math.min(limit, cuts.at(-1)) : limit;
      const line = crossing(end);
      if (line) end = line.start;
      if (end <= start + EPSILON) fail('已确认的单镜对白无法完整放入 15 秒生成请求，请在导演稿中明确拆镜并分别确认台词，或移除对白后单独配音；不会删改或截断对白', 'YCAPI_DIRECTOR_DIALOGUE_BOUNDARY', 400);
      ranges.push({ start, end }); start = end;
    }
    return ranges;
  };
  const preferred = plan(true);
  if (preferred.length <= 16) return preferred;
  // Shot-end preference is soft. The farthest safe cut never reduces the next
  // reachable interval, so this fallback finds the minimum feasible count
  // without rejecting a film that fits by cutting inside silent shots.
  const compact = plan(false);
  if (compact.length > 16) fail('当前导演稿的完整对白至少需要超过 16 个片段，无法在 H3 的 16 段上限内成片；请调整并重新确认导演稿，不会缩短目标时长或删改台词', 'YCAPI_DIRECTOR_SEGMENT_LIMIT', 400);
  return compact;
}

function equivalentParameter(requested, effective, field) {
  if (Object.is(requested, effective)) return true;
  const numeric = ['int', 'integer', 'float', 'number'].includes(field?.type) || field?.enum?.length && field.enum.every(value => typeof value === 'number' && Number.isFinite(value) || typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value));
  if (numeric && [requested, effective].every(value => typeof value === 'number' && Number.isFinite(value) || typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value))) return Number(requested) === Number(effective);
  if (Array.isArray(requested)) return Array.isArray(effective) && requested.length === effective.length && requested.every((value, index) => equivalentParameter(value, effective[index]));
  if (object(requested)) return object(effective) && Object.keys(requested).length === Object.keys(effective).length && Object.keys(requested).every(key => Object.hasOwn(effective, key) && equivalentParameter(requested[key], effective[key]));
  return false;
}

function verifyEffectiveVideoParameters(estimate, entry, model) {
  // The real client supplies requested params when the upstream omits an echo.
  // Keep compatibility with injected clients using the older estimate shape,
  // but never ignore an explicit changed or incomplete effective-param echo.
  if (estimate.effectiveParams === undefined) return;
  const schema = schemaOf(model), effective = estimate.effectiveParams;
  if (!object(effective) || Object.entries(entry.params).some(([key, value]) => !Object.hasOwn(effective, key) || !equivalentParameter(value, effective[key], schema[key]))) fail('上游实际模型参数与请求不一致，请核对参数后重新报价；未提交生成', 'YCAPI_PARAMETERS_ADJUSTED');
}

/** The caller owns admission/checkpoints and persisting finished local assets.
 * quoteCost performs uploads + free estimates only; execute requires that plan.
 */
export function createYcapiRuntime({ store, dataDir, config = {}, fetchImpl = fetch, media, modelCatalog, provider = {} } = {}) {
  if (!store?.assets?.get || typeof store.persist !== 'function' || !dataDir || !modelCatalog?.get || !modelCatalog?.route) fail('YCAPI 执行器缺少素材库、目录或模型目录', 'INVALID_INPUT', 400);
  if (!uploadsByStore.has(store)) uploadsByStore.set(store, new Map());
  const uploadCache = uploadsByStore.get(store);
  const clients = new Map();

  function binding(task) {
    const id = task.settings?.modelId || task.model?.id;
    if (typeof id !== 'string' || !id.startsWith('ycapi-')) return undefined;
    const model = modelCatalog.get(id);
    if (model.protocol !== 'ycapi') return undefined;
    const route = modelCatalog.route(id);
    if (!route || route.protocol !== 'ycapi') fail('YCAPI 模型尚未配置实际调用渠道', 'MODEL_NOT_CONFIGURED', 503);
    const kind = model.kind || model.category;
    if (!['image', 'video','audio'].includes(kind)) fail('此执行器只支持图片、视频和音频模型', 'INVALID_MODEL', 400);
    const upstreamModelId = route.model || model.upstreamModelId || model.id.replace(/^ycapi-/, '');
    const routeFingerprint = hash({ protocol: 'ycapi', baseUrl: route.baseUrl, model: upstreamModelId, key: route.apiKey });
    let client = provider[kind];
    if (!(client && typeof client.estimate === 'function' && typeof client.generate === 'function' && typeof client.waitForTask === 'function' && typeof client.upload === 'function')) {
      if (!clients.has(routeFingerprint)) clients.set(routeFingerprint, new YcapiClient({ baseUrl: route.baseUrl, apiKey: route.apiKey, fetchImpl, ...(config.pollMs ? { pollMs: config.pollMs } : {}), ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}), ...(config.ycapiMaxWaitMs ? { maxWaitMs: config.ycapiMaxWaitMs } : {}) }));
      client = clients.get(routeFingerprint);
    }
    return { model, route, upstreamModelId, kind, routeFingerprint, client };
  }
  function assetsFor(task) {
    if (!Array.isArray(task.assetIds) || task.assetIds.length > 100 || new Set(task.assetIds).size !== task.assetIds.length) fail('YCAPI 素材列表无效', 'INVALID_INPUT', 400);
    const orderedIds = [...new Set([...(task.sourceImageId ? [task.sourceImageId] : []), ...task.assetIds])];
    return orderedIds.map(id => {
      if (!UUID.test(id)) fail('素材标识无效', 'INVALID_INPUT', 400);
      const asset = store.assets.get(id);
      if (!asset || asset.archived) fail('所选素材不存在或已归档', 'INVALID_INPUT', 400);
      return asset;
    });
  }
  async function readAsset(asset, signal) {
    let file;
    try {
      file = await open(join(dataDir, 'assets', asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const info = await file.stat();
      if (!info.isFile() || !info.size || info.size > MAX_UPLOAD) fail('YCAPI 本地参考上传限普通文件且单个不超过 50 MiB', 'YCAPI_UPLOAD_TOO_LARGE', 400);
      if (Number.isFinite(asset.size) && asset.size !== info.size) fail('素材内容已经改变，请重新解析素材再报价', 'YCAPI_ASSET_CHANGED');
      const bytes = await file.readFile({ signal });
      if (bytes.length !== info.size || bytes.length > MAX_UPLOAD) fail('素材内容在读取期间改变，请重新上传', 'YCAPI_ASSET_CHANGED');
      return { bytes, digest: hash(bytes) };
    } catch (error) {
      if (signal?.aborted || error.code?.startsWith('YCAPI_')) throw error;
      fail('无法安全读取本地素材，请重新上传有效的普通媒体文件', 'YCAPI_ASSET_UNAVAILABLE', 400);
    } finally { await file?.close(); }
  }
  function inputFingerprint(task) {
    return hash({ version: 1, modelId: task.settings?.modelId || task.model?.id, tool: task.tool, prompt: task.prompt, settings: task.settings, assetIds: task.assetIds || [], assetRoles: task.assetRoles || {}, modules: task.modules, moduleIndex: task.moduleIndex, itemIndex: task.itemIndex, skill: task.skill, directorPlan: task.directorPlan, imagePlan: task.imagePlan, sourceImageId: task.sourceImageId, editInstruction: task.editInstruction, videoCreativeDirection: task.videoCreativeDirection });
  }
  async function uploadedReferences(task, bound, assets, signal) {
    const references = {}, fingerprints = [];
    for (const asset of assets) {
      signal?.throwIfAborted();
      const { bytes, digest } = await readAsset(asset, signal);
      const fingerprint = { id: asset.id, digest, mime: asset.mime, size: bytes.length, width: asset.width, height: asset.height, duration: asset.duration, fps: asset.fps ?? asset.frameRate };
      fingerprints.push(fingerprint);
      const cacheKey = hash({ owner: currentOwner(), route: bound.routeFingerprint, asset: fingerprint });
      if (!uploadCache.has(cacheKey)) {
        const pending = bound.client.upload({ file: { bytes, mime: asset.mime, name: `${asset.id}.${asset.mime?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'media'}` }, kind: asset.mime?.split('/')[0], signal });
        uploadCache.set(cacheKey, pending);
        pending.catch(() => { if (uploadCache.get(cacheKey) === pending) uploadCache.delete(cacheKey); });
      }
      references[asset.id] = (await uploadCache.get(cacheKey)).url;
    }
    return { references, fingerprints };
  }
  function promptForImage(task, assets, slot) {
    const module = slot.moduleIndex === undefined ? undefined : task.modules?.[slot.moduleIndex];
    return [task.tool === 'image' && task.skill ? buildImageSkillPrompt(task.skill, task.prompt, assets, task.assetRoles) : task.prompt,
      task.imagePlan ? `已由用户确认的统一套图方案：${JSON.stringify(task.imagePlan)}。严格遵守商品身份与视觉风格约束，商品卖点只采用方案中确认的信息。` : '',
      task.sourceImageId ? `编辑模式：参考图1是本次需要修改的已有成图。修改要求：${task.editInstruction}。仅修改用户要求的部分，保留未指定的构图、主体和风格；其余参考是商品/人物身份约束。` : '',
      languagePrompts[task.settings?.language] || '',
      module ? `套图模块 ${slot.moduleIndex + 1}：${module.name}，第 ${slot.itemIndex + 1} / ${module.count} 张。${module.prompt || ''}\n模块执行方案：${task.imagePlan?.modules?.[slot.moduleIndex]?.prompt || ''}\n仅生成一张完整成品，保持同一商品的外观与视觉风格；此图独立表现当前模块。` : '',
    ].filter(Boolean).join('\n');
  }
  function entriesFor(task, bound, assets, references) {
    const { model, kind } = bound;
    if(kind==='audio'){
      const settings=validateYcapiSettings({...task.settings,prompt:task.prompt},model,{assets});
      const params=buildYcapiParams({model,settings,prompt:task.prompt,assets});
      return {kind,outputCount:1,composed:false,entries:[{index:0,step:'audio-0',params}]};
    }
    const scopedDirector = bound.upstreamModelId === 'minimax-h3' && Boolean(task.directorPlan);
    // A director project is a collection of requests. The model's upload
    // limits belong to each request, not to the union of approved scene assets.
    const settings = validateYcapiSettings({ ...task.settings, prompt: task.prompt }, model, { assets: scopedDirector ? [] : assets, assetRoles: task.assetRoles || {}, tool: task.tool, requireAssets: !scopedDirector });
    const schema = schemaOf(model);
    const count = Number(settings.providerParams.count ?? 1);
    if (!Number.isSafeInteger(count) || count < 1 || count > 100) fail('输出数量无效', 'INVALID_INPUT', 400);
    const single = { ...settings, providerParams: { ...settings.providerParams } };
    if (schema.count) { single.providerParams.count = 1; single.count = 1; }
    let slots;
    if (kind === 'image') {
      slots = task.tool === 'image-set' ? (task.modules || []).flatMap((module, moduleIndex) => Array.from({ length: module.count }, (_, itemIndex) => ({ moduleIndex, itemIndex }))).filter(slot => task.moduleIndex === undefined || slot.moduleIndex === task.moduleIndex && slot.itemIndex === task.itemIndex) : Array.from({ length: count }, (_, itemIndex) => ({ itemIndex }));
      if (!slots.length || slots.length > 100) fail('套图输出数量无效', 'INVALID_INPUT', 400);
      return { kind, outputCount: slots.length, entries: slots.map((slot, index) => ({ ...slot, index, step: `image:${slot.moduleIndex ?? 0}:${slot.itemIndex}`, params: buildYcapiParams({ model, settings: single, prompt: promptForImage(task, assets, slot), assets, assetRoles: task.assetRoles, referenceUrls: references }) })) };
    }
    const h3 = bound.upstreamModelId === 'minimax-h3';
    const target = settings.targetDuration ?? Number(settings.providerParams.duration);
    const staged = h3 && settings.targetDuration !== undefined;
    if (staged && (!Number.isInteger(target) || target < 4 || target > 240 || target > 15 && count !== 1)) fail('H3 目标须为 4–240 秒，超过 15 秒的分段任务一次只支持一条成片', 'INVALID_INPUT', 400);
    const bindings = buildVideoReferenceBindings(assets.map(asset => ({ ...asset, type: asset.mime.split('/')[0], taskRole: task.assetRoles?.[asset.id] || asset.kind })));
    const directorPlan = task.directorPlan ? validateVideoDirectorPlan(task.directorPlan, { assets, duration: Number.isFinite(target) ? target : task.directorPlan.scenes?.at(-1)?.end }) : undefined;
    const ranges = staged ? h3SegmentRanges(target, directorPlan, settings.audio ?? true) : [];
    const segmentCount = staged ? ranges.length : 1;
    const totalEntries = count * segmentCount;
    if (segmentCount > 16 || totalEntries > 100) fail('H3 最多支持 16 段，批量任务最多 100 个独立输出', 'INVALID_INPUT', 400);
    const entries = Array.from({ length: totalEntries }, (_, index) => {
      const segmentIndex = index % segmentCount, start = staged ? ranges[segmentIndex].start : 0, duration = staged ? ranges[segmentIndex].end - start : Number(settings.providerParams.duration);
      const generationDuration = staged ? Math.max(4, Math.ceil(duration - EPSILON)) : duration;
      const perEntry = { ...single, providerParams: { ...single.providerParams } };
      if (staged) { perEntry.providerParams.duration = generationDuration; perEntry.duration = generationDuration; delete perEntry.targetDuration; }
      const rangeEnd = staged ? start + duration : directorPlan?.scenes.at(-1)?.end;
      let entryAssets = assets, requestBindings = bindings;
      if (h3 && directorPlan) {
        const scenes = directorPlan.scenes.filter(scene => scene.end > start + 1e-6 && scene.start < rangeEnd - 1e-6);
        const audio = settings.audio ?? true;
        const usedSubjects = new Set(scenes.flatMap(scene => scene.subjectIds || []));
        const wanted = new Set([...scenes.flatMap(scene => scene.assetIds), ...(audio ? directorPlan.audioAssetIds : []), ...(directorPlan.subjects || []).filter(subject => usedSubjects.has(subject.id)).flatMap(subject => subject.assetIds)]);
        // Native frame controls remain the approved complete first/last pair;
        // they are never relabelled as unrelated per-scene references.
        if (['first-frame', 'first-last'].includes(perEntry.providerParams.mode)) for (const asset of assets) if (asset.mime.startsWith('image/')) wanted.add(asset.id);
        entryAssets = assets.filter(asset => wanted.has(asset.id) && (audio || !asset.mime.startsWith('audio/')));
        if (perEntry.providerParams.mode === 'reference' && !entryAssets.length) fail('当前导演稿片段未绑定参考素材，请补齐逐镜素材或选择适合的生成模式', 'YCAPI_DIRECTOR_REFERENCE_MISSING', 400);
      }
      if (h3 && settings.audio === false) entryAssets = entryAssets.filter(asset => !asset.mime.startsWith('audio/'));
      if (perEntry.providerParams.mode === 'first-last' && entryAssets.some(asset => asset.mime.startsWith('image/') && ['first-frame', 'first', 'start-frame'].includes(task.assetRoles?.[asset.id]))) {
        const images = entryAssets.filter(asset => asset.mime.startsWith('image/'));
        images.sort((left, right) => Number(['first-frame', 'first', 'start-frame'].includes(task.assetRoles?.[right.id])) - Number(['first-frame', 'first', 'start-frame'].includes(task.assetRoles?.[left.id])));
        entryAssets = [...images, ...entryAssets.filter(asset => !asset.mime.startsWith('image/'))];
      }
      if (entryAssets !== assets) requestBindings = buildVideoReferenceBindings(entryAssets.map(asset => ({ ...asset, type: asset.mime.split('/')[0], taskRole: task.assetRoles?.[asset.id] || asset.kind })));
      let prompt = directorPlan ? compileVideoDirectorPrompt(directorPlan, { bindings, requestBindings, start, end: rangeEnd, audio: settings.audio ?? true, language: settings.language || '中文' }) : ordinaryVideoPrompt(task);
      if (!directorPlan && requestBindings !== bindings) {
        const originalIds = new Map(bindings.references.map(reference => [reference.nativeLabel, reference.id]));
        const currentLabels = new Map(requestBindings.references.map(reference => [reference.id, reference.nativeLabel]));
        prompt = bindVideoPrompt(prompt, bindings).replace(/<(?:Picture|Video|Audio) [1-9]\d*>/g, label => {
          const current = currentLabels.get(originalIds.get(label));
          if (!current) fail('提示词引用了未发送的素材，请核对素材编号', 'INVALID_VIDEO_REFERENCE_BINDING', 400);
          return current;
        });
      }
      // A scoped director compiler has already resolved all instruction aliases
      // against the full plan. Do not rewrite exact quoted dialogue afterwards.
      if (!(h3 && directorPlan)) prompt = bindVideoPrompt(prompt, requestBindings);
      if (segmentCount > 1 && !task.directorPlan) prompt += `\n这是整片第 ${segmentIndex + 1}/${segmentCount} 段，对应 ${start}–${start + duration} 秒；只生成当前区间，承接前后镜头，保持主体和风格。`;
      return { index, segmentIndex, step: totalEntries === 1 ? 'video' : `video:${index}`, referenceAssetIds: entryAssets.map(asset => asset.id), ...(Number.isFinite(duration) ? { duration, generationDuration, start, end: start + duration } : {}), params: buildYcapiParams({ model, settings: perEntry, prompt, assets: entryAssets, assetRoles: task.assetRoles, referenceUrls: references }) };
    });
    return { kind, outputCount: count, ...(staged ? { outputDurationSeconds: target } : {}), composed: segmentCount > 1, entries };
  }

  function validatePlanInputs(task, bound, assets) {
    // These addresses are only passed to local parameter validation. They are
    // never uploaded, quoted, saved as an execution plan or sent to YCAPI.
    const validationUrls = Object.fromEntries(assets.map(asset => [asset.id, `https://validation.invalid/${asset.id}`]));
    const plan = entriesFor(task, bound, assets, validationUrls);
    return { kind: plan.kind, outputCount: plan.outputCount, requestCount: plan.entries.length };
  }
  function validateTask(task) {
    const bound = binding(task); if (!bound) return undefined;
    return validatePlanInputs(task, bound, assetsFor(task));
  }

  async function quoteCost(task) {
    if (!['image', 'image-set', 'video', 'clone','audio'].includes(task?.tool)) return undefined;
    const bound = binding(task); if (!bound) return undefined;
    const assets = assetsFor(task);
    // Validate all trusted metadata before uploading any bytes.
    validatePlanInputs(task, bound, assets);
    const { references, fingerprints } = await uploadedReferences(task, bound, assets);
    const plan = entriesFor(task, bound, assets, references);
    if(bound.kind==='audio'){
      const rate=await verifyRetailTokenChannel(bound.upstreamModelId,bound.client),entry=plan.entries[0];
      const estimate=await bound.client.estimate({model:bound.upstreamModelId,params:entry.params,pinnedLaneId:rate.laneId});
      if(estimate.laneId!==rate.laneId||estimate.billingMode!=='token_metered'||estimate.requiresConfirmation||!Number.isFinite(estimate.requiredFreezeRmb))fail('音频固定渠道报价尚未核验','RETAIL_PRICE_CHANGED',503);
      const requestBody=JSON.stringify({model_id:bound.upstreamModelId,modality:'audio',operation:'speech',params:entry.params,lane_id:rate.laneId});
      const parameterFingerprint=hash(requestBody);
      Object.assign(entry,{laneId:rate.laneId,costRmb:estimate.effectiveTotalRmb,reserveCostRmb:estimate.requiredFreezeRmb,billingMode:'token_metered',clientRequestId:`yunshu-${hash({owner:currentOwner(),taskId:task.id,parameterFingerprint})}`});
      Object.assign(plan,{version:1,laneId:rate.laneId,upstreamModelId:bound.upstreamModelId,inputFingerprint:inputFingerprint(task),parameterFingerprint,routeFingerprint:bound.routeFingerprint,assets:[],audioRequestHash:parameterFingerprint});
      task.ycapiPlan=plan;
      return {kind:'text',audioPricing:true,modelId:bound.upstreamModelId,baseUrl:bound.route.baseUrl.replace(/\/$/,''),requestBody,procurementReserveRmb:estimate.requiredFreezeRmb*16};
    }
    const retail=bound.model.retailOffers?retailMediaPrice(bound.upstreamModelId,task.settings):undefined;
    let laneId = retail?.laneId||(task.ycapiPlan?.inputFingerprint === inputFingerprint(task) && task.ycapiPlan?.routeFingerprint === bound.routeFingerprint ? task.ycapiPlan.laneId : undefined);
    for (const entry of plan.entries) {
      if(retail&&Object.entries(retail.params).some(([key,value])=>key!=='prompt'&&String(entry.params[key]).toLowerCase()!==String(value).toLowerCase()))fail('执行参数超出已上架规格，不能提交','RETAIL_PARAMETERS_UNAVAILABLE',400);
      const estimate = await bound.client.estimate({ model: bound.upstreamModelId, params: entry.params, ...(laneId ? { pinnedLaneId: laneId } : {}) });
      if(retail)assertRetailMediaQuote(retail,estimate);
      if (estimate.requiresConfirmation) fail('上游改写了模型参数，请按模型支持的参数重新选择并报价；未提交生成', 'YCAPI_PARAMETERS_ADJUSTED');
      if (plan.kind === 'video') verifyEffectiveVideoParameters(estimate, entry, bound.model);
      const timing = ycapiPriceTimingEvidence({ model: bound.upstreamModelId, params: entry.params, priceBasis: estimate.priceBasis });
      if (!estimate.mediaDurationVerified || !timing.mediaDurationVerified) fail('参考素材实际时长尚未完成核对，不能提供同参数报价', 'YCAPI_REFERENCE_DURATION_UNVERIFIED');
      if (plan.kind === 'video' && !timing.outputDurationVerified) fail('上游输出计费秒数与当前源素材时长不符，不能用默认秒数计算售价；请重新核对报价', 'YCAPI_OUTPUT_DURATION_UNKNOWN', 503);
      laneId ||= estimate.laneId;
      if (estimate.laneId !== laneId) fail('组合任务报价未固定同一渠道', 'YCAPI_LANE_MISMATCH');
      const cost = estimate.effectiveTotalRmb, reserve = estimate.requiredFreezeRmb;
      if (![cost, reserve].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0) || reserve < cost) fail('上游人民币成本或预占金额无效', 'YCAPI_PRICE_UNVERIFIED', 503);
      if (plan.kind === 'video' && (plan.composed || Number.isFinite(entry.generationDuration) && entry.generationDuration > 0)) {
        const seconds = Number(estimate.priceBasis?.output_duration_sec);
        if (!(seconds > 0) || Math.abs(seconds - entry.generationDuration) > EPSILON) fail('视频输出计费秒数与所选生成时长尚未完成同参核对，不能计算确定售价', 'YCAPI_OUTPUT_DURATION_UNKNOWN', 503);
      }
      if (plan.kind === 'video' && !plan.composed) {
        const seconds = Number(estimate.priceBasis?.output_duration_sec);
        if (!(seconds > 0)) fail('模型没有返回真实的输出计费时长，不能按默认秒数报价', 'YCAPI_OUTPUT_DURATION_UNKNOWN', 503);
        if (plan.outputDurationSeconds !== undefined && plan.outputDurationSeconds !== seconds) fail('批量视频时长不一致，不能套用单一时长售价', 'YCAPI_OUTPUT_DURATION_UNKNOWN', 503);
        plan.outputDurationSeconds = seconds;
      }
      Object.assign(entry, { laneId, costRmb: cost, reserveCostRmb: reserve, billingMode: estimate.billingMode, priceBasis: estimate.priceBasis, ...(timing.sourceField ? { sourceDurationSeconds: timing.sourceDurationSeconds } : {}) });
    }
    const parameterFingerprint = hash({ version: 1, model: bound.upstreamModelId, kind: plan.kind, outputCount: plan.outputCount, target: plan.outputDurationSeconds, assets: fingerprints, entries: plan.entries.map(entry => ({ step: entry.step, params: entry.params, duration: entry.duration, start: entry.start, end: entry.end, ...(entry.sourceDurationSeconds === undefined ? {} : { sourceDurationSeconds: entry.sourceDurationSeconds }) })) });
    const planId = task.id && UUID.test(task.id) ? task.id : randomUUID();
    Object.assign(plan, { version: 1, laneId, upstreamModelId: bound.upstreamModelId, inputFingerprint: inputFingerprint(task), parameterFingerprint, routeFingerprint: bound.routeFingerprint, assets: fingerprints });
    for (const entry of plan.entries) entry.clientRequestId = `yunshu-${hash({ owner: currentOwner(), taskId: planId, parameterFingerprint, step: entry.step })}`;
    if (task.checkpoint?.startedAt) fail('任务已有上游提交记录，报价不能覆盖原执行计划', 'ALREADY_SUBMITTED');
    task.ycapiPlan = plan;
    return { currency: 'CNY', priceType: 'procurement', costRmb: round(plan.entries.reduce((sum, entry) => sum + entry.costRmb, 0)), reserveCostRmb: round(plan.entries.reduce((sum, entry) => sum + entry.reserveCostRmb, 0)), billingMode: plan.entries.some(entry => entry.billingMode === 'token_metered') ? 'token_metered' : 'fixed_amount', outputCount: plan.outputCount, ...(plan.kind === 'video' ? { outputDurationSeconds: plan.outputDurationSeconds } : {}), laneId, parameterFingerprint,...(retail?{retailOfferId:retail.quoteId}:{}) };
  }

  function updateSettlement(task) {
    const plan = task.ycapiPlan;
    const receipts = Object.fromEntries(plan.entries.filter(entry => entry.receipt).map(entry => [entry.step, entry.receipt]));
    const statusFinal = plan.entries.every(entry => entry.receipt?.isFinal === true || entry.submissionState === 'rejected' || entry.submissionState === 'not_submitted');
    const actuals = plan.entries.map(entry => ['rejected', 'not_submitted'].includes(entry.submissionState) ? 0 : entry.receipt?.billing?.cnyVerified === true ? entry.receipt.billing.actualCostRmb : undefined);
    const verified = statusFinal && actuals.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0);
    const userOutputs = (task.outputs || []).filter(asset => asset.outputRole !== 'segment' && (asset.upstream?.provider === 'ycapi' || asset.ycapi === true));
    const count = userOutputs.length;
    task.metadata ||= {};
    task.metadata.ycapi = { ...(task.metadata.ycapi || {}), currency: 'CNY', statusFinal, outputCount: count, ...(plan.kind === 'video' && count ? { outputDurationSeconds: plan.outputDurationSeconds } : {}), ...(verified ? { actualCostRmb: round(actuals.reduce((sum, value) => sum + value, 0)) } : {}), receipts };
    if (!verified) delete task.metadata.ycapi.actualCostRmb;
    if(plan.kind==='audio'){
      const usage=plan.entries[0].receipt?.metadata?.usage;
      const input=usage?.prompt_tokens??usage?.input_tokens,output=usage?.completion_tokens??usage?.output_tokens;
      task.metadata.textUsage={requestedModel:plan.upstreamModelId,requestHash:plan.audioRequestHash,statusFinal,...(verified?{actualCostRmb:task.metadata.ycapi.actualCostRmb}:{}),...(Number.isSafeInteger(input)&&input>=0&&Number.isSafeInteger(output)&&output>=0&&(usage.total_tokens===undefined||usage.total_tokens===input+output)?{usage:{prompt_tokens:input,completion_tokens:output,total_tokens:input+output}}:{})};
    }
  }
  async function compositionSettings(task, plan, firstClip, signal) {
    const resolutionAliases = { '480p': '480p', '720p': '720p', '768p': '768P', '1080p': '1080p', '2k': '2K' };
    const resolution = resolutionAliases[String(plan.entries[0]?.params.resolution ?? task.settings.resolution ?? task.settings.providerParams?.resolution).toLowerCase()];
    if (!resolution) fail('所选上游分辨率没有本地合成规格，不能擅自改规格合成', 'YCAPI_COMPOSE_RESOLUTION_UNSUPPORTED');
    let ratio = plan.entries[0]?.params.aspect_ratio ?? task.settings.ratio;
    let probe = await media.probeOutput(firstClip, signal);
    if (!(probe.width > 0 && probe.height > 0) && typeof media.command === 'function' && typeof media.outputPath === 'function') {
        const { stderr } = await media.command(['-loglevel', 'info', '-i', media.outputPath(firstClip), '-map', '0:v:0', '-frames:v', '1', '-vf', 'showinfo', '-an', '-f', 'null', '-'], signal);
        const dimensions = /\bs:(\d+)x(\d+)\b/.exec(stderr || '');
        if (dimensions) probe = { ...probe, width: Number(dimensions[1]), height: Number(dimensions[2]) };
    }
    if (![probe.width, probe.height].every(value => Number.isInteger(value) && value >= 2 && value <= 8192 && value % 2 === 0)) fail('缺少可保持原生像素的实际视频尺寸，不能猜测或放大合成', 'YCAPI_COMPOSE_DIMENSIONS_UNKNOWN');
    if (!/^\d+:\d+$/.test(ratio || '')) {
      const gcd = (a, b) => b ? gcd(b, a % b) : a;
      const divisor = gcd(probe.width, probe.height); ratio = `${probe.width / divisor}:${probe.height / divisor}`;
    }
    return { ...task.settings, ratio, resolution, width: probe.width, height: probe.height, duration: plan.outputDurationSeconds, audio: task.settings.audio ?? true };
  }
  async function execute(task, { signal, onProgress, onOutput, resume = false, allowNewSubmissions = false, checkpoint, saveOutput, restoredAsset } = {}) {
    const bound = binding(task);
    if (!bound || typeof checkpoint !== 'function' || typeof saveOutput !== 'function' || !media?.download) fail('YCAPI 执行缺少模型或媒体保存回调', 'INVALID_INPUT', 400);
    const plan = task.ycapiPlan;
    if (!object(plan) || plan.version !== 1 || !Array.isArray(plan.entries) || !plan.entries.length) fail('缺少已确认的 YCAPI 执行报价计划，请重新报价', 'YCAPI_QUOTE_REQUIRED');
    const changedPrice = task.providerCost && ((bound.kind === 'audio' ? task.providerCost.requestHash !== plan.audioRequestHash : task.providerCost.parameterFingerprint !== plan.parameterFingerprint) || task.providerCost.laneId !== plan.laneId);
    if (plan.inputFingerprint !== inputFingerprint(task) || plan.routeFingerprint !== bound.routeFingerprint || changedPrice) fail('模型、参数、素材或价格已改变，请恢复原配置或重新报价', 'YCAPI_PLAN_CHANGED');
    if (plan.composed && (bound.upstreamModelId !== 'minimax-h3' || plan.entries.length > 16 || !media.composeClips)) fail('当前模型不支持这个分段合成计划', 'YCAPI_PLAN_CHANGED');
    if (!resume) {
      for (const fingerprint of plan.assets) {
        const asset = store.assets.get(fingerprint.id); if (!asset) fail('报价素材已经删除，请重新报价', 'YCAPI_ASSET_CHANGED');
        if ((await readAsset(asset, signal)).digest !== fingerprint.digest) fail('素材内容在报价后改变，请重新报价', 'YCAPI_ASSET_CHANGED');
      }
    }
    signal?.throwIfAborted();
    if (typeof media.ready === 'function') await media.ready(signal);
    task.metadata ||= {}; task.metadata.pipeline = 'ycapi'; task.metadata.model = task.model;
    task.metadata.ycapi ||= { currency: 'CNY', statusFinal: false, outputCount: 0 };
    const report = async (value, label) => { signal?.throwIfAborted(); if (onProgress) await onProgress(value, label); };
    const recordReceipt = async (entry, receipt) => { entry.receipt = receipt; entry.taskId = receipt.taskId; entry.status = receipt.status; updateSettlement(task); await store.persist(); };
    const envelope = result => ({ taskId: result.taskId, ...(bound.kind === 'image' ? { imageUrl: result.outputs[0]?.url } : { videoUrl: result.outputs[0]?.url }), ycapiOutputs: result.outputs, billing: result.billing, metadata: result.metadata });
    const temporary = [];
    async function silentSingleVideo(local, before, picture) {
      if (before?.audio === false) return { local, actual: before };
      if (before?.audio !== true || ![before.width, before.height].every(value => Number.isInteger(value) && value > 0) || !(picture?.duration > 0) || typeof media.mute !== 'function' || typeof media.probeOutput !== 'function' || typeof media.probeVideoTrack !== 'function') fail('本地媒体工具无法核验并去除 H3 成片音轨，未按静音视频交付', 'YCAPI_MUTE_UNVERIFIED');
      const muted = await media.mute(local, signal);
      if (typeof muted?.name === 'string' && UUID.test(muted.name.replace(/\.mp4$/, ''))) temporary.push(muted.name);
      const actual = await media.probeOutput(muted, signal), afterPicture = await media.probeVideoTrack(muted, signal);
      if (actual.audio !== false || actual.width !== before.width || actual.height !== before.height || !(actual.duration > 0) || Math.abs(afterPicture.duration - picture.duration) > 1e-5 || Math.abs(actual.duration - afterPicture.duration) > 0.12 || Number.isInteger(picture.packets) && afterPicture.packets !== picture.packets) fail('本地去音后的音轨、画面尺寸或真实时长校验失败，未按静音视频交付', 'YCAPI_MUTE_UNVERIFIED');
      return { local: muted, actual };
    }
    try {
      const existingFinal = resume && plan.composed && restoredAsset && task.checkpoint?.outputs?.final && await restoredAsset('final');
      if (existingFinal) return { outputs: [existingFinal.asset, ...(task.outputs || []).filter(asset => asset.outputRole === 'segment')], metadata: task.metadata };
      const results = await boundedMap(plan.entries, 16, async entry => {
        const firstSaved = resume && restoredAsset && task.checkpoint?.outputs?.[entry.step] && await restoredAsset(entry.step);
        let result;
        if (!firstSaved) {
          const onReceipt = receipt => recordReceipt(entry, receipt);
          const onMediaProgress = async (value, label) => { entry.progress = value; const known = plan.entries.every(item => typeof item.progress === 'number'); await report(known ? plan.entries.reduce((sum, item) => sum + item.progress, 0) / plan.entries.length : null, `第 ${entry.index + 1}/${plan.entries.length} 项 · ${label || '生成中'}`); };
          try {
            result = await checkpoint(entry.step, async submitted => {
              if (resume && !allowNewSubmissions) fail('此步骤尚未提交，恢复查询不会建立新生成请求', 'NEW_SUBMISSIONS_REQUIRED');
              return envelope(await bound.client.generate({ model: bound.upstreamModelId, kind: bound.kind, params: entry.params, laneId: entry.laneId, clientRequestId: entry.clientRequestId, signal, onSubmitted: async (taskId, metadata) => { entry.taskId = taskId; entry.submissionState = 'accepted'; await submitted(taskId, metadata); }, onProgress: onMediaProgress, onReceipt }));
            }, async taskId => envelope(await bound.client.waitForTask({ taskId, kind: bound.kind, signal, onProgress: onMediaProgress, onReceipt })));
          } catch (error) {
            if (['rejected', 'not_submitted'].includes(error.submissionState)) error.mediaRequestNotSent = true;
            entry.submissionState = error.submissionState || entry.submissionState || 'unknown';
            if (error.receipt) entry.receipt = error.receipt;
            if (error.taskId) entry.taskId = error.taskId;
            updateSettlement(task); await store.persist(); throw error;
          }
        }
        const outputs = firstSaved ? (task.checkpoint?.results?.[entry.step]?.ycapiOutputs || [{ url: firstSaved.asset.url }]) : result.ycapiOutputs || [];
        if (!outputs.length) fail('原任务缺少完整产物列表，不能重新生成', 'YCAPI_OUTPUT_UNAVAILABLE');
        const saved = [], clips = [];
        for (const [outputIndex, output] of outputs.entries()) {
          const outputStep = outputIndex ? `${entry.step}:output:${outputIndex}` : entry.step;
          const prior = outputIndex === 0 ? firstSaved : resume && restoredAsset && task.checkpoint?.outputs?.[outputStep] && await restoredAsset(outputStep);
          let local, asset = prior?.asset;
          if (!prior) {
            local = await media.download(output.url, bound.kind, signal);
            let actual = bound.kind === 'video' && media.probeOutput ? await media.probeOutput(local, signal) : undefined;
            let duration = actual?.duration ?? output.duration ?? output.duration_sec;
            if (bound.kind === 'video' && !(duration > 0)) fail('无法核对模型产物实际时长，请保留原任务后恢复', 'YCAPI_OUTPUT_DURATION_UNKNOWN');
            if (bound.kind === 'video') {
              // Rounded supplier billing seconds are not a physical media
              // target for source-length tools. New quotes freeze that target
              // separately; old approved plans retain their original checks.
              const expected = plan.composed ? entry.duration : Number(entry.sourceDurationSeconds ?? entry.priceBasis?.output_duration_sec ?? entry.duration ?? plan.outputDurationSeconds);
              const picture = typeof media.probeVideoTrack === 'function' ? await media.probeVideoTrack(local, signal) : actual;
              if (expected > 0 && (!(picture?.duration > 0) || picture.duration + 0.25 < expected || duration + 0.25 < expected)) fail('模型产物实际画面短于已确认时长，未当作完整视频交付', 'YCAPI_OUTPUT_TOO_SHORT');
              if (bound.upstreamModelId === 'minimax-h3' && !plan.composed && task.settings.audio === false) {
                const silent = await silentSingleVideo(local, actual, picture);
                local = silent.local; actual = silent.actual; duration = actual.duration;
              }
            }
            asset = await saveOutput({ ...local, ...(duration ? { duration } : {}), width: actual?.width ?? output.width, height: actual?.height ?? output.height }, bound.kind, { step: outputStep, ...(entry.moduleIndex !== undefined ? { moduleIndex: entry.moduleIndex, itemIndex: entry.itemIndex } : {}), outputRole: plan.composed ? 'segment' : 'final', ...(plan.composed ? { segmentIndex: entry.index, start: entry.start, end: entry.end } : {}) });
            asset.upstream = { provider: 'ycapi', model: plan.upstreamModelId, taskId: entry.taskId || task.checkpoint?.taskIds?.[entry.step] || result?.taskId, outputIndex }; asset.ycapi = true;
            if (!(task.outputs || []).some(existing => existing.id === asset.id)) (task.outputs ||= []).push(asset);
            updateSettlement(task); await store.persist();
          }
          // A crash can occur after saveOutput persisted the asset but before
          // these safe provenance flags were written. Restore them on resume.
          if (asset.ycapi !== true || asset.upstream?.provider !== 'ycapi') {
            asset.ycapi = true; asset.upstream = { provider: 'ycapi', model: plan.upstreamModelId, taskId: entry.taskId || result?.taskId, outputIndex };
            updateSettlement(task); await store.persist();
          }
          saved.push(asset);
          if (plan.composed && outputIndex === 0) {
            if (!local) {
              const name = `${randomUUID()}.mp4`; await mkdir(join(dataDir, 'outputs'), { recursive: true });
              await copyVideoFile(prior.path || join(dataDir, 'assets', asset.id), join(dataDir, 'outputs', name), MAX_VIDEO_SEGMENT_BYTES, signal);
              local = { name, url: `/api/outputs/${name}` }; temporary.push(name);
            }
            clips.push({ ...local, duration: entry.duration, start: entry.start, end: entry.end });
          }
        }
        if (plan.composed && outputs.length !== 1) fail('分段任务返回了额外产物，已保存原产物；请核对任务，未擅自选择成片', 'YCAPI_OUTPUT_COUNT_MISMATCH');
        entry.progress = 100; return { outputs: saved, clips };
      }, { signal });
      let outputs = results.flatMap(result => result.outputs);
      if (plan.composed) {
        await report(null, '所有分段已保存，正在按原时间轴合成');
        const clips = results.flatMap(result => result.clips);
        const composed = await media.composeClips(clips, await compositionSettings(task, plan, clips[0], signal), signal);
        const probe = media.probeOutput ? await media.probeOutput(composed, signal) : undefined;
        if (!probe || Math.abs(probe.duration - plan.outputDurationSeconds) > 0.12) fail('合成成片实际时长与目标不符，未完成交付', 'YCAPI_OUTPUT_DURATION_UNKNOWN');
        if (bound.upstreamModelId === 'minimax-h3' && task.settings.audio === false && probe.audio !== false) fail('合成成片仍有音轨，未按已确认的静音设置交付', 'YCAPI_MUTE_UNVERIFIED');
        const asset = await saveOutput({ ...composed, duration: probe.duration, width: probe.width, height: probe.height }, 'video', { step: 'final', outputRole: 'final' });
        asset.ycapi = true; asset.upstream = { provider: 'ycapi', model: plan.upstreamModelId };
        if (!(task.outputs || []).some(existing => existing.id === asset.id)) (task.outputs ||= []).push(asset);
        outputs = [asset, ...outputs];
      }
      updateSettlement(task); await store.persist(); await report(100, '生成结果已保存');
      return { outputs, metadata: task.metadata };
    } catch (error) { updateSettlement(task); await store.persist(); throw error; }
    finally { await Promise.all(temporary.map(name => unlink(join(dataDir, 'outputs', name)).catch(() => {}))); }
  }
  return { validateTask, quoteCost, execute };
}
