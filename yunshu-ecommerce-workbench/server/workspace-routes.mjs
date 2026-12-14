import { directorReferenceRepairInfo, prepareDirectorReferenceRepair } from './director-reference-repair.mjs';
import { createCreativeTaskEvents } from './creative-task-events.mjs';
import { HttpError, object, text } from './validation.mjs';
import { createCreativeTools } from './creative-tools.mjs';
import { MEDIA_TOOLS, validateMediaTask, executeMediaTask } from './media-processing.mjs';
import { createExamples } from './examples.mjs';
import { currentOwner, withContext, validateRecordReferences } from './tenant-context.mjs';
import { TaskQueue } from './task-queue.mjs';
import { aiMediaInfo, executeAiMediaTask } from './providers/ai-media.mjs';
import { canvasTemplates } from './canvas-templates.mjs';
import { validateVoiceConversion, executeVoiceConversion } from './providers/voice-convert.mjs';
import { createExampleMetrics } from './example-metrics.mjs';
import { readFileSync } from 'node:fs';
import { executeVisionMediaTask, getVisionMediaInfo } from './providers/vision-media.mjs';
import { neuralInterpolationInfo } from './providers/neural-interpolation.mjs';
import { executeQualityPipeline } from './providers/quality-pipeline.mjs';
import { createRolePresets } from './role-presets.mjs';
import { createAgentWorkflow } from './agent-workflow.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { validateRoleRecordWrite, defaultRoleTitle } from './role-registration.mjs';
import { createRegionOperations } from './region-operation.mjs';
import { isSimulatedRecord, assertNonSimulatedRecord, isSimulatedAsset } from './simulated-provenance.mjs';
import { publicRetailTask } from './workbench-retail-pricing.mjs';

const TYPES = new Set(['canvas', 'library', 'role', 'prompt', 'chat', 'draft', 'profile', 'template', 'favorite', 'invoice-title']);
const now = () => new Date().toISOString();
const recent = map => [...map.values()].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
export function createWorkspaceRoutes({ store, provider, dataDir, config, modelCatalog = createModelCatalog({provider,config}), fetchImpl, readJson, json, queue = new TaskQueue(), commerce, authorizeAgentStream }) {
  if (config?.commerce?.billing?.enabled && !commerce) throw new Error('积分计费需要共享Commerce实例');
  const creative = createCreativeTools({ store, provider, dataDir, config, fetchImpl });
  const allowSimulated = provider.info().mode === 'mock';
  const customerRecord = value => assertNonSimulatedRecord(value, { allowSimulated });
  const caseIds=JSON.parse(readFileSync(new URL('../public/source/cases.json',import.meta.url),'utf8')).map(item=>item.id);
  const metrics = createExampleMetrics({store,caseIds});
  const rolePresets=createRolePresets({store,dataDir});
  const examplesByOwner = new Map();
  const examples = () => {
    const owner = currentOwner();
    if(!examplesByOwner.has(owner)) examplesByOwner.set(owner,createExamples({ store, dataDir, config, fetchImpl }));
    return examplesByOwner.get(owner);
  };
  const running = new Map();
  const startingRetries = new Set();
  const startingResumes = new Set();
  const startingRepairs = new Set();
  const regionOperations = createRegionOperations({store});
  const billable = task => task.mode !== 'local' || task.tool === 'voice-convert' && provider.speech?.info?.().provider === 'minimax' || commerce?.hasPrice(task);
  const findTask = id => { const task = store.creativeJobs.get(id); if (!task) throw new HttpError(404, '任务不存在'); return customerRecord(task); };
  const describe = task => {
    customerRecord(task);
    const {modelBinding,regionOperationFingerprint,providerCost,ycapiPlan,textPreparation,...publicTask}=task;
    if(publicTask.metadata?.ycapi){const {ycapi,...metadata}=publicTask.metadata;publicTask.metadata=metadata;}
    if(publicTask.metadata?.textUsage?.actualCostRmb!==undefined){const {actualCostRmb,...textUsage}=publicTask.metadata.textUsage;publicTask.metadata={...publicTask.metadata,textUsage};}
    // YCAPI checkpoint results contain supplier receipts, output URLs and
    // private identity hashes. Recovery is exposed through the safe view below.
    if(task.model?.protocol==='ycapi')delete publicTask.checkpoint;
    const repair=directorReferenceRepairInfo(task,(task.assetIds||[]).map(id=>store.assets.get(id)).filter(Boolean));
    return {...publicRetailTask(publicTask),recovery:{...creative.recoveryInfo(task),...(repair?{directorReferenceRepair:repair}:{})}};
  };
  const taskEvents = createCreativeTaskEvents({store,describe,authorize:authorizeAgentStream});
  const taskChanged = task => { taskEvents.changed(task); agent.taskChanged(task); };
  function assertPriceConfirmation(task,fingerprint){
    const required=task.settings?.characterReplacement===true||task.model?.protocol==='ycapi'||config?.ycapi?.retailOnly&&['chat','prompt','director','image-plan'].includes(task.tool);
    if(required&&task.mode!=='mock'&&!commerce)throw new HttpError(503,'人民币报价服务尚未连接，不能提交此模型','YCAPI_PRICE_UNAVAILABLE');
    if(required&&task.mode!=='mock'&&(typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/i.test(fingerprint)))throw new HttpError(409,'请先获取并确认当前模型与参数的人民币报价','CREDIT_QUOTE_REQUIRED');
  }
  async function draftFor(input) {
    await config.modelAvailability?.refresh({force:Boolean(config.workbenchControl)});
    const channelRevision = config.workbenchControl?.state().channelRevision;
    if (!allowSimulated && Array.isArray(input?.assetIds) && input.assetIds.some(id => isSimulatedAsset(store.assets.get(id), store))) throw new HttpError(409, '所选素材来自模拟流程，请改用真实素材。', 'SIMULATED_RECORD_UNAVAILABLE');
    const local = MEDIA_TOOLS.has(input?.tool) || input?.tool === 'voice-convert';
    let draft;
    try {
      if(!local)await creative.prepareInput(input);
      await config.modelAvailability?.refresh();
      if(channelRevision && channelRevision !== config.workbenchControl?.state().channelRevision)throw new HttpError(409,'渠道配置在素材准备期间改变，请重新核价后提交','MODEL_IDENTITY_CHANGED');
      draft = input?.tool === 'voice-convert' ? validateVoiceConversion(input,store) : local ? validateMediaTask(input, store) : creative.validate(input);
    }
    catch(error) { if(error.status) throw new HttpError(error.status,error.message,error.code); throw error; }
    return { draft, local };
  }
  async function preflightDraft(draft) {
    try { await creative.preflight(draft); }
    catch (error) { if (error.status) throw new HttpError(error.status, error.message, error.code); throw error; }
  }
  async function taskQuote(input) {
    const { draft, local } = await draftFor(input), task = { ...draft, mode: local ? 'local' : provider.info().mode };
    await preflightDraft(task);
    if((task.settings?.characterReplacement===true||task.model?.protocol==='ycapi'||config?.ycapi?.retailOnly&&['chat','prompt','director','image-plan'].includes(task.tool))&&task.mode!=='mock'&&!commerce)throw new HttpError(503,'人民币报价服务尚未连接，不能提供免费占位报价','YCAPI_PRICE_UNAVAILABLE');
    if (!commerce) return { enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], tool: task.tool, modelId: task.settings?.modelId || '*', fingerprint: '0'.repeat(64), reason: 'billing_disabled' };
    return commerce.quoteTask(task, { billable: billable(task) });
  }
  async function start(input, onCreated) {
    const { draft, local } = await draftFor(input);
    const created = await regionOperations.start(input.regionOperationId, draft, async identity => {
      await preflightDraft(draft);
      const task = { ...draft, ...identity, id: crypto.randomUUID(), status: 'queued', progress: 0, stage: '等待执行', outputs: [], events: [], createdAt: now(), updatedAt: now(), mode: local ? 'local' : provider.info().mode, billingSubmission: 'none' };
      assertPriceConfirmation(task,input.quoteFingerprint);
      if (typeof input.retryOf === 'string' && /^[a-f0-9-]{36}$/.test(input.retryOf)) task.retryOf=input.retryOf;
      if (commerce) await commerce.reserveTask(task, { collection: 'creativeJobs', onCreated, billable: billable(task), expectedQuoteFingerprint: input.quoteFingerprint });
      else { store.creativeJobs.set(task.id, task); onCreated?.(task); await store.persist(); }
      taskChanged(task); launch(task, { local }); return task;
    });
    return describe(created);
  }
  function launch(task, { local = false, resume = false, allowNewSubmissions = false } = {}) {
    const controller = new AbortController();
    const promise = withContext({ownerId:task.ownerId,clientSource:task.billing?.clientSource??task.clientSource},()=>queue.enqueue(task.id, async () => {
      if (controller.signal.aborted || task.status === 'cancelled') { await commerce?.finishTask(task, { outcome: 'cancelled' }); running.delete(task.id); return; }
      const onProgress = async (progress, stage) => {
        controller.signal.throwIfAborted(); task.progress = progress; task.stage = stage; task.updatedAt = now(); task.events.push({ time: task.updatedAt, message: stage, progress }); await store.persist(); taskChanged(task);
      };
      const onOutput = async output => { controller.signal.throwIfAborted(); if (!task.outputs.some(asset=>asset.id===output.id)) task.outputs.push(output); await store.persist(); taskChanged(task); };
      const onDelta = async delta => { controller.signal.throwIfAborted(); if(await taskEvents.textDelta(task,delta))agent.taskChanged(task);else await agent.textDelta(task,delta); };
      try {
        customerRecord(task);
        if (!resume || allowNewSubmissions) await commerce?.assertReservedTask(task, { billable: billable(task) });
        task.status = 'running'; task.executionStartedAt = now(); await store.persist(); taskChanged(task);
        let executionProvider = provider;
        if (task.tool === 'voice-convert' && provider.speech) executionProvider = { ...provider, speech: new Proxy(provider.speech, { get(target, key) { const value = Reflect.get(target, key); if (typeof value !== 'function') return value; if (!['generate', 'createVoice'].includes(key)) return value.bind(target); return async (...args) => { task.billingSubmission = 'unknown'; await store.persist(); const result = await value.apply(target, args); task.billingSubmission = 'submitted'; await store.persist(); return result; }; } }) };
        const context = { store, provider: executionProvider, dataDir, signal: controller.signal, onProgress, onOutput, onDelta };
        const vision=task.tool==='action-reference'&&['pose','depth'].includes(task.settings?.style)||task.tool==='face-privacy'&&task.settings?.autoDetectFaces;
        const output = task.tool === 'quality'&&task.settings?.neuralFrameInterpolation ? await executeQualityPipeline(task,{...context,config}) : task.tool === 'voice-convert' ? await executeVoiceConversion(task,{...context,config}) : vision ? await executeVisionMediaTask(task,{...context,config:{ffmpegPath:config?.ffmpegPath,...config?.visionMedia}}) : local ? task.settings?.processingMethod === 'ai' ? await executeAiMediaTask(task, { ...context, config: { ffmpegPath: config?.ffmpegPath, ...config?.mediaAi } }) : await executeMediaTask(task, context) : resume ? await creative.resume(task, { ...context, allowNewSubmissions }) : await creative.execute(task, context);
        controller.signal.throwIfAborted(); Object.assign(task, output, {status:'succeeded',progress:100,stage:'已完成',updatedAt:now()});
      } catch(error) { if(task.status !== 'cancelled') Object.assign(task,{status:'failed',stage:'任务失败',error:error.message||'任务失败',updatedAt:now()}); }
      finally { await commerce?.finishTask(task, { outcome: task.status }); await store.persist(); taskChanged(task); running.delete(task.id); }
    }).catch(async error=>{if(task.status!=='cancelled'){task.status='failed';task.error='本地任务无法完成，请检查服务状态';}await commerce?.finishTask(task, { outcome: task.status });await store.persist();taskChanged(task);running.delete(task.id);}));
    running.set(task.id, {controller,promise});
  }
  async function cancelExisting(task) {
    if(!['queued','running'].includes(task.status))throw new HttpError(409,'任务已结束');
    task.status='cancelled';task.stage='已取消本地等待';task.updatedAt=now();running.get(task.id)?.controller.abort();
    // A start request can still hold the commerce transaction while its first
    // persist is pending. Do not wait on that same transaction before replying
    // to cancellation; launch's cancelled branch settles after start commits.
    if (running.has(task.id)) await commerce?.finishTask(task, { outcome: 'cancelled' }); await store.persist();return describe(task);
  }
  async function resumeQuote(task) {
    const info = creative.recoveryInfo(task);
    if (!info.available) throw new HttpError(409, info.reason, info.code);
    return commerce ? commerce.quoteTask(task, { billable: billable(task), remaining: true, queryOnly: !info.requiresNewSubmissions }) : taskQuote(task);
  }
  async function resumeExisting(task, allowNewSubmissions=false, quoteFingerprint) {
    if(!['failed','cancelled'].includes(task.status)||running.has(task.id)||startingResumes.has(task.id)||startingRepairs.has(task.id))throw new HttpError(409,'原任务仍在执行或已经完成，不能并发恢复','TASK_BUSY');
    startingResumes.add(task.id); const previous = structuredClone(task); let changed = false;
    try {
    const info=creative.recoveryInfo(task);
    if(!info.available)throw new HttpError(409,info.reason,info.code);
    if(info.requiresNewSubmissions&&!allowNewSubmissions)throw new HttpError(409,'后续步骤尚未提交；继续会产生新的模型请求，请明确确认','NEW_SUBMISSIONS_REQUIRED');
    if(info.requiresNewSubmissions)assertPriceConfirmation(task,quoteFingerprint);
    if (quoteFingerprint !== undefined && quoteFingerprint !== (await resumeQuote(task)).fingerprint) throw new HttpError(409, '任务积分报价已改变，请重新报价并确认', 'CREDIT_QUOTE_CHANGED');
    changed = true;
    task.status='queued';task.stage=allowNewSubmissions&&info.requiresNewSubmissions?'恢复原任务，已确认提交剩余步骤':'恢复原任务，仅查询和本地合成';task.updatedAt=now();delete task.error;
    task.events||=[];task.events.push({time:task.updatedAt,message:task.stage,progress:task.progress});
    task.dispatch={resume:true,allowNewSubmissions};
    if (info.requiresNewSubmissions && commerce) await commerce.reserveTask(task, { collection: 'creativeJobs', billable: billable(task), allowReopen: true, expectedQuoteFingerprint: quoteFingerprint });
    else await store.persist();taskChanged(task);launch(task,task.dispatch);return describe(task);
    } catch (error) { if (changed) { for (const key of Object.keys(task)) if (!Object.hasOwn(previous,key)) delete task[key]; Object.assign(task,previous); store.creativeJobs.set(task.id,task); await store.persist().catch(()=>{}); } throw error; }
    finally { startingResumes.delete(task.id); }
  }
  async function quoteAgentTask(input,{taskId}={}) {
    const source=taskId?findTask(taskId):undefined;
    // Recovery executes the original persisted snapshot, not recomputed downstream text.
    const {draft}=await draftFor(source||input);
    const request={tool:draft.tool,prompt:draft.prompt,assetIds:draft.assetIds,settings:draft.settings,...(draft.assetRoles?{assetRoles:structuredClone(draft.assetRoles)}:{}),...(draft.roleIds?.length?{roleIds:draft.roleIds}:{}),...(draft.directorPlan?{directorPlan:draft.directorPlan}:{})};
    return {input:request,quote:source?await resumeQuote(source):await taskQuote(request)};
  }
  const agent=createAgentWorkflow({store,provider,config,startTask:start,getTask:id=>describe(findTask(id)),cancelTask:id=>cancelExisting(findTask(id)),resumeTask:(id,allow,fingerprint)=>resumeExisting(findTask(id),allow,fingerprint),quoteTask:quoteAgentTask});
  return {
    adminCancel(id) { return cancelExisting(findTask(id)); },
    async handle(request, response, path, method, url) {
      if(path==='/api/models'&&method==='GET'){await config.modelAvailability?.refresh();json(response,modelCatalog.list());return true;}
      if(path.startsWith('/api/agent/')&&method==='POST')await config.modelAvailability?.refresh();
      if(path==='/api/agent/sessions'){
        if(method==='GET'){json(response,agent.list());return true;}
        if(method==='POST'){json(response,await agent.create(await readJson(request)),201);return true;}
      }
      const agentRequestRoute=/^\/api\/agent\/requests\/([^/]+)$/.exec(path);
      if(agentRequestRoute){if(method!=='GET')throw new HttpError(405,'不支持的 Agent 请求方式');json(response,await agent.lookupRequest(agentRequestRoute[1]));return true;}
      const agentEventsRoute=/^\/api\/agent\/sessions\/([a-f0-9-]{36})\/events$/.exec(path);
      if(agentEventsRoute){if(method!=='GET')throw new HttpError(405,'不支持的 Agent 请求方式');agent.stream(agentEventsRoute[1],request,response,authorizeAgentStream);return true;}
      const agentRoute=/^\/api\/agent\/sessions\/([a-f0-9-]{36})(?:\/(messages|approve|cancel|resume|reject))?$/.exec(path);
      if(agentRoute){
        const [,id,action]=agentRoute;
        if(method==='GET'&&!action){json(response,agent.get(id));return true;}
        if(method==='PATCH'&&!action){json(response,await agent.rename(id,await readJson(request)));return true;}
        if(method==='DELETE'&&!action){json(response,await agent.archive(id));return true;}
        if(method==='POST'&&['messages','approve','cancel','resume','reject'].includes(action)){
          const body=action==='cancel'?{}:await readJson(request);
          const result=action==='messages'?await agent.append(id,body):action==='approve'?await agent.approve(id,body):action==='resume'?await agent.resume(id,body):action==='reject'?await agent.reject(id,body):await agent.cancel(id);
          json(response,result,202);return true;
        }
        throw new HttpError(405,'不支持的 Agent 请求方式');
      }
      if(path==='/api/role-presets'&&method==='GET'){json(response,await rolePresets.list());return true;}
      const presetRoute=/^\/api\/role-presets\/([a-z-]+)\/use$/.exec(path);
      if(presetRoute&&method==='POST'){json(response,await rolePresets.use(presetRoute[1]),201);return true;}
      if(path==='/api/examples/metrics'&&method==='GET'){json(response,metrics.list());return true;}
      const metricRoute=/^\/api\/examples\/(case-\d{2})\/(view|like)$/.exec(path);
      if(metricRoute&&method==='POST'){const result=metricRoute[2]==='view'?await metrics.view(metricRoute[1]):await metrics.like(metricRoute[1],(await readJson(request)).liked);json(response,result);return true;}
      if(path==='/api/canvas-templates'&&method==='GET'){json(response,canvasTemplates());return true;}
      if(path === '/api/media-ai/info' && method === 'GET') { const interpolation=neuralInterpolationInfo(config?.interpolation);json(response, {...aiMediaInfo(config?.mediaAi),neuralFrameInterpolation:interpolation.configured,interpolation,vision:getVisionMediaInfo(config?.visionMedia)}); return true; }
      const exampleRoute = /^\/api\/examples\/(case-\d{2})\/apply$/.exec(path);
      if(exampleRoute&&method==='POST'){json(response,await examples().apply(exampleRoute[1]),201);return true;}
      const recordRoute = /^\/api\/records\/([a-z-]+)(?:\/([a-f0-9-]{36}))?$/.exec(path);
      if (recordRoute) {
        const [,type,id] = recordRoute; if(!TYPES.has(type)) throw new HttpError(400,'不支持的记录类型');
        if(method==='GET'&&!id) { json(response,recent(store.records).filter(record=>record.type===type&&(url.searchParams.get('archived')==='1'||!record.archived)&&(allowSimulated||!isSimulatedRecord(record)))); return true; }
        if(method==='POST'&&!id) {
          const body=await readJson(request); object(body.data||{},'记录内容');
          if(type==='role'&&body.data?.voice!==undefined)throw new HttpError(400,'音色须通过声音克隆接口建立','VOICE_IS_SERVER_MANAGED');
          if(type==='role')validateRoleRecordWrite(body.data||{});
          validateRecordReferences(body.data||{},store);
          const record={id:crypto.randomUUID(),type,title:text(body.title,'名称',200).trim()||(type==='role'?defaultRoleTitle(body.data,store):'未命名'),data:structuredClone(body.data||{}),archived:false,createdAt:now(),updatedAt:now()};
          customerRecord(record);
          store.records.set(record.id,record);await store.persist();json(response,record,201);return true;
        }
        const record=store.records.get(id);if(!record||record.type!==type)throw new HttpError(404,'记录不存在');
        customerRecord(record);
        if(method==='GET') {json(response,record);return true;}
        if(method==='PATCH') {const body=await readJson(request);
          // Owner/type lookup above precedes version checks. The compare and
          // assignment below are synchronous, so concurrent PATCHes cannot both
          // accept the same canvas version while persist() is pending.
          if(type==='canvas'&&body.expectedUpdatedAt!==undefined){
            if(typeof body.expectedUpdatedAt!=='string'||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))throw new HttpError(400,'画布版本前提无效','CANVAS_VERSION_INVALID');
            if(body.expectedUpdatedAt!==record.updatedAt)throw new HttpError(409,'画布已在其他页面修改，请保留本地草稿并重新核对','CANVAS_VERSION_CONFLICT');
          }
          const updated=structuredClone(record);if(body.title!==undefined)updated.title=text(body.title,'名称',200).trim()||'未命名';if(body.data!==undefined){if(type==='role'&&JSON.stringify(body.data.voice)!==JSON.stringify(record.data.voice))throw new HttpError(400,'音色须通过声音克隆接口修改','VOICE_IS_SERVER_MANAGED');if(type==='role')validateRoleRecordWrite(body.data,record.data);validateRecordReferences(body.data,store);updated.data=structuredClone(object(body.data,'记录内容'));}if(body.archived!==undefined){if(typeof body.archived!=='boolean')throw new HttpError(400,'归档状态无效');updated.archived=body.archived;}updated.updatedAt=type==='canvas'?new Date(Math.max(Date.now(),(Date.parse(record.updatedAt)||0)+1)).toISOString():now();customerRecord(updated);Object.assign(record,updated);await store.persist();json(response,type==='canvas'?updated:record);return true;}
        if(method==='DELETE') {record.archived=true;record.updatedAt=now();await store.persist();json(response,record);return true;}
      }
      const assetRoute=/^\/api\/assets\/([a-f0-9-]{36})$/.exec(path);
      if(assetRoute&&method==='PATCH') {
        const asset=store.assets.get(assetRoute[1]);if(!asset)throw new HttpError(404,'素材不存在');const body=await readJson(request),updated=structuredClone(asset);
        if(body.name!==undefined)updated.name=text(body.name,'文件名',250).trim()||asset.name;
        if(body.libraryId!==undefined){if(body.libraryId!==null){const library=store.records.get(body.libraryId);if(!library||library.type!=='library'||library.archived)throw new HttpError(400,'资产库不存在');}updated.libraryId=body.libraryId;}
        if(body.archived!==undefined){if(typeof body.archived!=='boolean')throw new HttpError(400,'归档状态无效');updated.archived=body.archived;}
        Object.assign(asset,updated);
        await store.persist();json(response,asset);return true;
      }
      if(path==='/api/creative/jobs'&&method==='GET'){json(response,recent(store.creativeJobs).filter(task=>allowSimulated||!isSimulatedRecord(task)).map(describe));return true;}
      if(path==='/api/creative/quote'&&method==='POST'){json(response,await taskQuote(await readJson(request)));return true;}
      if(path==='/api/creative/jobs'&&method==='POST'){json(response,await start(await readJson(request)),202);return true;}
      const regionOperationRoute=/^\/api\/creative\/region-operations\/([a-f0-9-]{36})$/.exec(path);
      if(regionOperationRoute&&method==='GET'){
        const task=regionOperations.find(regionOperationRoute[1]);
        if(!task)throw new HttpError(404,'未找到已创建的图片编辑任务；不会自动重新发送','REGION_OPERATION_NOT_FOUND');
        json(response,describe(task));return true;
      }
      const repairRoute=/^\/api\/creative\/jobs\/([a-f0-9-]{36})\/director-references$/.exec(path);
      if(repairRoute){
        if(method!=='POST')throw new HttpError(405,'本地素材绑定仅接受明确提交');
        const task=findTask(repairRoute[1]);
        if(!['failed','cancelled'].includes(task.status)||running.has(task.id)||startingResumes.has(task.id)||startingRepairs.has(task.id))throw new HttpError(409,'原任务仍在执行或已经完成','TASK_BUSY');
        const body=await readJson(request),info=creative.recoveryInfo(task);
        if(!info.available||info.requiresNewSubmissions)throw new HttpError(409,'只能补齐已有完整返回，不能新增模型请求','DIRECTOR_REFERENCE_REPAIR_INVALID');
        if(!['failed','cancelled'].includes(task.status)||running.has(task.id)||startingResumes.has(task.id)||startingRepairs.has(task.id))throw new HttpError(409,'原任务状态已改变，请重新读取','TASK_BUSY');
        startingRepairs.add(task.id);const previous=structuredClone(task);
        try{
          const repair=prepareDirectorReferenceRepair(task,body,task.assetIds.map(id=>store.assets.get(id)));
          task.directorReferenceRepair=repair;task.updatedAt=now();
          (task.events||=[]).push({time:task.updatedAt,message:'已保存本地辅助参考绑定；保留原稿与原账单，等待恢复原任务',progress:task.progress});
          await store.persist();taskChanged(task);json(response,describe(task));return true;
        }catch(error){for(const key of Object.keys(task))if(!Object.hasOwn(previous,key))delete task[key];Object.assign(task,previous);await store.persist().catch(()=>{});throw error;}
        finally{startingRepairs.delete(task.id);}
      }
      const taskEventsRoute=/^\/api\/creative\/jobs\/([a-f0-9-]{36})\/events$/.exec(path);
      if(taskEventsRoute){if(method!=='GET')throw new HttpError(405,'任务事件仅支持查询');taskEvents.subscribe(taskEventsRoute[1],request,response);return true;}
      const taskRoute=/^\/api\/creative\/jobs\/([a-f0-9-]{36})(?:\/(cancel|retry|resume|quote))?$/.exec(path);
      if(taskRoute){
        const task=findTask(taskRoute[1]);
        if(method==='GET'&&!taskRoute[2]){json(response,describe(task));return true;}
        if(method==='POST'&&taskRoute[2]==='quote'){
          const body=await readJson(request);object(body,'报价操作');if(Object.keys(body).some(key=>key!=='action')||!['retry','resume'].includes(body.action))throw new HttpError(400,'报价操作仅接受retry或resume');
          json(response,body.action==='resume'?await resumeQuote(task):await taskQuote(task));return true;
        }
        if(method==='POST'&&taskRoute[2]==='cancel'){
          json(response,await cancelExisting(task));return true;
        }
        if(method==='POST'&&taskRoute[2]==='resume'){
          if(!['failed','cancelled'].includes(task.status)||running.has(task.id))throw new HttpError(409,'原任务仍在执行或已经完成，不能并发恢复','TASK_BUSY');
          const body=await readJson(request);object(body,'恢复设置');
          if(Object.keys(body).some(key=>!['allowNewSubmissions','quoteFingerprint'].includes(key))||body.allowNewSubmissions!==undefined&&typeof body.allowNewSubmissions!=='boolean')throw new HttpError(400,'恢复操作只接受allowNewSubmissions与报价标识','INVALID_INPUT');
          json(response,await resumeExisting(task,body.allowNewSubmissions===true,body.quoteFingerprint),202);return true;
        }
        if(method==='POST'&&taskRoute[2]==='retry'){
          if(!['failed','cancelled'].includes(task.status))throw new HttpError(409,'只能重新生成失败或取消的任务');
          if(task.regionOperationId)throw new HttpError(409,'请在图片编辑器核对原任务后显式开始新操作；不会重新提交此编辑操作','REGION_OPERATION_NEW_REQUIRED');
          if(startingRetries.has(task.id)||[...store.creativeJobs.values()].some(item=>item.retryOf===task.id&&['queued','running'].includes(item.status)))throw new HttpError(409,'此任务已经在重新生成，请勿重复提交','RETRY_BUSY');
          const checkpoint=task.checkpoint;
          if(checkpoint&&Object.keys(checkpoint.pending||{}).some(step=>checkpoint.pending[step]&&!checkpoint.taskIds?.[step]&&!checkpoint.completed?.[step]))throw new HttpError(409,'上游提交未确认，请先核对服务商记录；重新创建可能再次计费','AMBIGUOUS_UPSTREAM_SUBMISSION');
          startingRetries.add(task.id);
          try { const body=request.headers['content-type']||request.headers['transfer-encoding']||Number(request.headers['content-length'])>0?await readJson(request):{};object(body,'重试设置');if(Object.keys(body).some(key=>key!=='quoteFingerprint'))throw new HttpError(400,'重试只接受报价标识');const input={...task,retryOf:task.id,quoteFingerprint:body.quoteFingerprint};const retry=await start(input);json(response,retry,202);return true; }
          finally { startingRetries.delete(task.id); }
        }
      }
      return false;
    },
    recoverQueued(){agent.recover();for(const task of store.maps.creativeJobs.values())if(task.status==='queued'&&!['speech','role-registration'].includes(task.tool)&&(allowSimulated||['live','local'].includes(task.mode)&&!isSimulatedRecord(task)))withContext({ownerId:task.ownerId,clientSource:task.billing?.clientSource??task.clientSource},()=>launch(task,task.dispatch||{local:MEDIA_TOOLS.has(task.tool)||task.tool==='voice-convert'}));},
    async close(){taskEvents.close();for(const run of running.values())run.controller.abort();await agent.close();}
  };
}
