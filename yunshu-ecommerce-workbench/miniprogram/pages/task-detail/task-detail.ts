import { getMotionPreference } from '../../lib/motion';
import { ImagePreviewQueue } from '../shared/image-preview-queue';
import type { ImagePreviewRequest } from '../shared/image-preview-queue';
import { configurationError, getAuth, getWorkspace } from '../../lib/runtime';
import type { Asset, CreativeTask, Quote } from '../../lib/business';
import { isActiveTask, modeLabel, recoveredRetry, shortTime, statusLabel, TaskActionLedger, TaskPoller, toolLabel } from '../../lib/task-poller';
import type { TaskAction, TaskActionIntent } from '../../lib/task-poller';
import { config } from '../../config';
import { directorRepairInfo, directorRepairSaved } from '../../lib/director-recovery';

interface OutputView { id: string; name: string; kind: string; path: string; loading: boolean; error: string; canSave: boolean; role: string; }
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : '操作未完成，请稍后核对';
const confirm = (title: string, content: string, confirmText: string): Promise<boolean> => new Promise(resolve => wx.showModal({ title, content, confirmText, cancelText: '暂不操作', success: value => resolve(value.confirm), fail: () => resolve(false) }));
function priceText(quote: Quote): string {
  if (!quote || typeof quote.enabled !== 'boolean' || typeof quote.chargeable !== 'boolean' || typeof quote.sufficientBalance !== 'boolean' || typeof quote.credits !== 'number' || !Number.isFinite(quote.credits) || quote.credits < 0 || typeof quote.availableCredits !== 'number' || !Number.isFinite(quote.availableCredits) || quote.availableCredits < 0 || typeof quote.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(quote.fingerprint)) throw new Error('本次报价无法确认，请重新查询后再操作');
  if (quote.sufficientBalance === false) throw new Error('可用积分不足，请先在账户中核对余额');
  if (!quote.enabled) return '本次未启用积分扣费，生成按实际服务规则执行。';
  return `本次预计使用 ${Number(quote.credits || 0).toFixed(2).replace(/\.00$/, '')} 积分。`;
}
function outputKind(asset: Asset): string { return asset.mime.startsWith('image/') ? 'image' : asset.mime.startsWith('video/') ? 'video' : asset.mime.startsWith('audio/') ? 'audio' : 'file'; }

Page({
  data:{reduceMotion:getMotionPreference(wx),
    authenticated: false, checking: true, loading: false, busy: false, task: null as CreativeTask | null,
    title: '创作详情', statusLabel: '', modeLabel: '', time: '', progress: 0, active: false, canResume: false, canRetry: false,
    outputs: [] as OutputView[], events: [] as { time: string; message: string; progress: number }[], error: configurationError(),
    unknown: false, unknownText: '', savingId: '',notice:'',repairCount:0,repairSceneIndex:0,repairSceneNames:[] as string[],
  },
  owner: '', taskId: '', visible: false, mediaGeneration: 0,imageIdentity:0,imagePreviews:undefined as ImagePreviewQueue|undefined,
  intent: undefined as TaskActionIntent | undefined,
  ledger: new TaskActionLedger(wx, config.apiBaseUrl),
  poller: undefined as TaskPoller<CreativeTask> | undefined,
  unsubscribe: undefined as (() => void) | undefined,
  editRegion(event:TapEvent){const id=event.currentTarget.dataset.id;if(this.data.task?.outputs.some(asset=>asset.id===id&&asset.mime.startsWith('image/')))wx.navigateTo({url:'/pages/region/region?sourceId='+id});},
  onLoad(query: { id?: string }) {
    this.taskId = query.id || '';
    if (!/^[a-f0-9-]{36}$/.test(this.taskId)) { this.setData({ checking: false, error: '任务编号无效，请从任务中心重新打开' }); return; }
    if (configurationError()) { this.setData({ checking: false }); return; }
    this.poller = new TaskPoller({ fetch: () => getWorkspace().task(this.taskId), currentOwner: () => getAuth().snapshot().ownerId,
      value: task => { this.syncTask(task); this.reconcileOriginal(task); },
      error: error => this.setData({ error: errorMessage(error), loading: false }),
      continue: task => isActiveTask(task.status), intervalMs: 3000 });
    this.unsubscribe = getAuth().subscribe(state => {
      const owner = state.authenticated ? state.ownerId : '';
      if (this.owner !== owner) {
        this.poller?.stop(); this.owner = owner; this.mediaGeneration++;this.imageIdentity++;this.imagePreviews?.reset(); this.intent = undefined;
        this.setData({ task: null, outputs: [], events: [], error: '', busy: false, unknown: false, unknownText: '', savingId: '', canResume: false, canRetry: false, active: false,notice:'',repairCount:0,repairSceneIndex:0,repairSceneNames:[] });
        if (owner) {
          try { this.intent = this.ledger.read(owner, this.taskId); this.showIntent(); }
          catch { this.setData({ unknown: true, unknownText: '本机操作记录暂时无法读取，先核对任务状态。' }); }
        }
      }
      this.setData({ authenticated: state.authenticated, checking: state.checking || !state.initialized });
      if (this.visible && owner) { this.setData({ loading: !this.data.task }); this.poller?.start(owner); }
    });
  },
  onShow() {this.setData({reduceMotion:getMotionPreference(wx)}); this.visible = true; if (this.owner) { this.setData({ loading: !this.data.task }); this.poller?.start(this.owner);this.queueOutputImages(); } },
  onHide() { this.visible = false; this.mediaGeneration++;this.imagePreviews?.clear(); this.poller?.stop(); this.setData({busy:false, outputs: this.data.outputs.map(item => ({ ...item, loading: false })) }); },
  onUnload() { this.imageIdentity++;this.imagePreviews?.reset();this.onHide(); this.unsubscribe?.(); },
  sameOwner(owner: string): boolean { return this.owner === owner && getAuth().snapshot().authenticated && getAuth().snapshot().ownerId === owner; },
  syncTask(task: CreativeTask) {
    if (task.id !== this.taskId) { this.setData({ error: '任务归属无法确认，请从任务中心重新打开', loading: false }); return; }
    const previous = this.data.outputs,repair=directorRepairInfo(task);
    const sameRepair=this.data.task?.recovery?.directorReferenceRepair?.fingerprint===repair?.fingerprint;
    const outputs = (task.outputs || []).map(asset => {
      const old = previous.find(item => item.id === asset.id);
      return { id: asset.id, name: asset.name, kind: outputKind(asset), path: old?.path || '', loading: old?.loading || false, error: old?.error || (this.imagePreviews?.failures.has(asset.id)?'预览加载失败，请重试':''), canSave: asset.mime.startsWith('image/') || asset.mime.startsWith('video/'), role: asset.outputRole === 'segment' ? '分段片段' : asset.outputRole === 'final' ? '最终成片' : asset.moduleIndex !== undefined ? (asset.module || '模块' + (asset.moduleIndex + 1)) + ' · 第' + ((asset.itemIndex || 0) + 1) + '张' : '' };
    });
    this.setData({ task, title: toolLabel(task.tool), statusLabel: statusLabel(task.status), modeLabel: modeLabel(task.mode), time: shortTime(task.createdAt), progress: Math.max(0, Math.min(100, Math.round(task.progress || 0))),
      active: isActiveTask(task.status), canResume: !repair&&['failed', 'cancelled'].includes(task.status) && task.recovery?.available === true,
      canRetry: !repair&&!task.directorReferenceRepair&&['failed', 'cancelled'].includes(task.status), outputs, loading: false, error: '',
      repairCount:repair?.missingAssetIds.length||0,repairSceneNames:repair?['请选择原稿已有镜头',...repair.scenes.map((scene,index)=>(index+1)+' · '+scene.title+'（'+scene.start+'–'+scene.end+'秒）')]:[],repairSceneIndex:sameRepair?this.data.repairSceneIndex:0,
      events: (task.events || []).slice(-30).map(event => ({ ...event, time: shortTime(event.time) })) });
    this.queueOutputImages();
  },
  imageRequestCurrent(request:ImagePreviewRequest):boolean{return this.visible&&this.sameOwner(request.owner)&&request.identity===this.imageIdentity&&request.generation===this.mediaGeneration&&!!this.data.task?.outputs.some(asset=>asset.id===request.asset.id);},
  imageLoader():ImagePreviewQueue {if(!this.imagePreviews)this.imagePreviews=new ImagePreviewQueue(request=>this.imageRequestCurrent(request),(request,refresh)=>this.loadOutputImage(request,refresh));return this.imagePreviews;},
  queueOutputImages(){
    if(!this.visible||!this.owner||!this.sameOwner(this.owner)||!this.data.task){this.imagePreviews?.clear();return;}
    const images=this.data.task.outputs.filter(asset=>asset.mime.startsWith('image/')).slice(0,6).filter(asset=>!this.data.outputs.find(item=>item.id===asset.id)?.path);
    this.imageLoader().replace(images.map(asset=>({asset,owner:this.owner,identity:this.imageIdentity,generation:this.mediaGeneration})));
  },
  async loadOutputImage(request:ImagePreviewRequest,refresh:boolean){
    if(!this.imageRequestCurrent(request))return;const id=request.asset.id;
    this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:true,error:''}:item)});
    try{const path=await getWorkspace().media(request.asset,refresh?{refresh:true}:undefined);if(!this.imageRequestCurrent(request))return;this.imageLoader().succeeded(id);this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,path,loading:false,error:''}:item)});}
    catch(error){if(this.sameOwner(request.owner)&&request.identity===this.imageIdentity&&this.data.task?.outputs.some(asset=>asset.id===id))this.imageLoader().failures.add(id);if(this.imageRequestCurrent(request))this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:false,error:errorMessage(error)}:item)});}
  },
  mediaError(event:TapEvent){const{id,src}=event.currentTarget.dataset,item=this.data.outputs.find(item=>item.id===id);if(!this.visible||!this.sameOwner(this.owner)||!item||!src||item.path!==src)return;this.imageLoader().failures.add(id);this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,path:'',loading:false,error:'预览加载失败，请重试'}:item)});},
  showIntent() {
    this.setData({ unknown: !!this.intent, unknownText: this.intent ? this.intent.action === 'retry' ? '上次重新生成的提交结果尚未确认。先核对记录，避免重复生成和扣费。' : '上次操作的响应尚未确认。先查询原任务，不会自动再次提交。' : '' });
  },
  clearIntent() { this.ledger.clear(this.owner, this.taskId); this.intent = undefined; this.showIntent(); },
  reconcileOriginal(task: CreativeTask) {
    if (!this.intent || this.intent.action === 'retry'||task.id!==this.taskId||task.id!==this.intent.taskId) return;
    if(this.intent.action==='repair'){
      if(this.intent.repair&&directorRepairSaved(task,this.intent.repair)){try{this.clearIntent();this.setData({notice:'已核实原稿辅助参考绑定。可继续原任务，仅复用已保存结果。'});}catch{this.setData({unknown:true,unknownText:'绑定已核实，但本机操作记录未能更新，请稍后核对。'});}}
      return;
    }
    if (task.updatedAt !== this.intent.sourceUpdatedAt || (this.intent.action === 'cancel' ? !isActiveTask(task.status) : isActiveTask(task.status) || task.status === 'succeeded')) {
      try { this.clearIntent(); } catch { this.setData({ unknown: true, unknownText: '已读到任务状态，但本机操作记录未能更新，请稍后再核对。' }); }
    }
  },
  async refresh() {
    if (!this.owner || this.data.busy || this.data.loading || !this.taskId) return;
    const owner = this.owner;this.imagePreviews?.retryFailures();
    this.poller?.stop(); this.setData({ loading: true, error: '' });
    try {
      const task = await getWorkspace().task(this.taskId);
      if (!this.sameOwner(owner) || !this.visible) return;
      this.syncTask(task); this.reconcileOriginal(task);
      if (this.intent?.action === 'retry') {
        const tasks = await getWorkspace().tasks();
        if (!this.sameOwner(owner) || !this.visible) return;
        const recovered = recoveredRetry(tasks as (CreativeTask & { retryOf?: string })[], this.intent);
        if (recovered) {
          // A related retry can also have been created on another device. Show
          // it, but never treat that as proof that this lost POST is resolved.
          this.setData({ unknownText: '发现关联的新任务，已打开供你核对。原提交结果仍保留待确认，不会从此记录重复提交。' });
          wx.navigateTo({ url: '/pages/task-detail/task-detail?id=' + recovered.id }); return;
        }
        this.setData({ unknownText: '暂未找到可确认的新任务。请稍后再核对，当前不会重复提交。' });
      }
      if (isActiveTask(task.status)) this.poller?.start(owner);
    } catch (error) { if (this.sameOwner(owner)) this.setData({ error: errorMessage(error) }); }
    finally { if (this.sameOwner(owner)) this.setData({ loading: false }); }
  },
  changeRepairScene(event:PickerEvent){if(this.data.busy||this.data.unknown||!this.data.task)return;const info=directorRepairInfo(this.data.task),index=Number(event.detail.value);if(info&&Number.isInteger(index)&&index>=0&&index<=info.scenes.length)this.setData({repairSceneIndex:index});},
  async repairReferences(){
    const task=this.data.task,owner=this.owner,info=task&&directorRepairInfo(task),scene=info?.scenes[this.data.repairSceneIndex-1];
    if(!task||!info||!scene||!owner||!this.visible||!this.sameOwner(owner)||this.data.busy||this.data.unknown)return;
    const expected={fingerprint:info.fingerprint,sceneId:scene.id,assetIds:[...info.missingAssetIds]},generation=this.mediaGeneration;
    const current=()=>this.visible&&generation===this.mediaGeneration&&this.sameOwner(owner)&&this.data.task?.id===task.id&&this.data.task.updatedAt===task.updatedAt&&directorRepairInfo(this.data.task)?.fingerprint===info.fingerprint;
    this.setData({busy:true,error:'',notice:''});let marked=false;
    try{
      if(!await confirm('免费补齐原稿参考','把原任务遗漏的'+expected.assetIds.length+'张图片绑定到“'+scene.title+'”，仅作为服装、环境等辅助参考。保留原人物、镜头、动作、台词、原稿和原账单，不调用新编导。保存后需主动继续原任务。','保存绑定')||!current())return;
      const existing=this.ledger.read(owner,task.id);if(existing){this.intent=existing;this.showIntent();return;}
      const intent:TaskActionIntent={action:'repair',taskId:task.id,sourceUpdatedAt:task.updatedAt,startedAt:Date.now(),knownRetryIds:[],repair:expected};
      this.ledger.write(owner,intent);this.intent=intent;marked=true;this.showIntent();
      const saved=await getWorkspace().directorReferences(task.id,expected);
      if(saved.id!==task.id||!directorRepairSaved(saved,expected)||JSON.stringify(saved.assetIds)!==JSON.stringify(task.assetIds))throw new Error('原稿绑定响应无法确认，请查询原任务，勿重复提交');
      this.ledger.clear(owner,task.id);marked=false;if(!current())return;
      this.intent=undefined;this.showIntent();this.syncTask(saved);this.setData({notice:'辅助参考已绑定，原稿和原账单保留。请继续原任务，仅复用已保存结果。'});
    }catch(error){
      const status=error&&typeof error==='object'&&'status'in error?Number(error.status):0,code=error&&typeof error==='object'&&'code'in error?error.code:'';
      if(marked&&status>=400&&status<500&&!['NETWORK_ERROR','AUTH_SESSION_INVALID','WORKSPACE_CHANGED'].includes(String(code))){try{this.ledger.clear(owner,task.id);if(this.sameOwner(owner)){this.intent=undefined;this.showIntent();}}catch{/* Keep unknown intent on local storage failure. */}}
      if(current())this.setData({error:errorMessage(error)});
    }finally{if(this.sameOwner(owner)&&this.mediaGeneration===generation)this.setData({busy:false});}
  },
  async action(event: TapEvent) {
    const action = event.currentTarget.dataset.action as Exclude<TaskAction,'repair'>;
    const task = this.data.task, owner = this.owner;
    if (!task || !owner || !this.sameOwner(owner) || this.data.busy || this.data.unknown || !['cancel', 'resume', 'retry'].includes(action)) return;
    if(directorRepairInfo(task)){this.setData({error:'请先选择原稿已有镜头并免费补齐辅助参考，不会重新编导。'});return;}
    if(task.directorReferenceRepair&&(action!=='resume'||task.recovery?.requiresNewSubmissions!==false||!directorRepairSaved(task,task.directorReferenceRepair))){this.setData({error:'修复后的原稿只允许复用已保存结果，当前恢复条件已改变，请重新核对原任务。'});return;}
    if (action === 'cancel' ? !isActiveTask(task.status) : !['failed', 'cancelled'].includes(task.status)) return;
    const generation=this.mediaGeneration,scope=(value:CreativeTask|null)=>JSON.stringify(value&&[value.id,value.updatedAt,value.status,value.recovery,value.directorReferenceRepair]),original=scope(task);
    const current=()=>this.visible&&this.sameOwner(owner)&&this.mediaGeneration===generation&&this.taskId===task.id&&scope(this.data.task)===original;
    try { const existing = this.ledger.read(owner, task.id); if (existing) { this.intent = existing; this.showIntent(); return; } }
    catch { this.setData({ unknown: true, unknownText: '本机操作记录暂时无法读取，先核对任务状态。' }); return; }
    this.setData({ busy: true, error: '' });
    let marked = false;
    try {
      let quote: Quote | undefined, knownRetryIds: string[] = [], quotedText = '';
      if (action !== 'cancel') {
        quote = await getWorkspace().taskQuote(task.id, action);
        if(task.directorReferenceRepair&&(quote.chargeable!==false||quote.credits!==0))throw new Error('原稿恢复必须为零新增费用，当前报价无法确认，请刷新原任务；不会重新编导。');
        quotedText = priceText(quote);
        if (action === 'retry') knownRetryIds = (await getWorkspace().tasks()).map(item => item.id);
      }
      if (!current()) return;
      const allowNew = action === 'resume' && task.recovery?.requiresNewSubmissions === true;
      const explanation = action === 'cancel' ? '取消将停止等待，已经提交的生成可能继续执行并计费。' : action === 'retry' ? '将创建新任务重新生成，可能再次计费。原任务记录会保留。' : allowNew ? '原任务还有未提交的步骤。确认后允许补齐这些步骤，可能产生新费用。' : '继续查询原任务并复用已完成的结果，不主动新建模型步骤。';
      const accepted = await confirm(action === 'cancel' ? '取消当前任务？' : action === 'retry' ? '重新生成？' : '继续原任务？', explanation + (quotedText ? '\n\n' + quotedText : ''), action === 'cancel' ? '确认取消' : allowNew ? '允许并继续' : '确认执行');
      if (!accepted || !current()) return;
      const existing = this.ledger.read(owner, task.id);
      if (existing) { this.intent = existing; this.showIntent(); return; }
      const intent: TaskActionIntent = { action, taskId: task.id, sourceUpdatedAt: task.updatedAt, startedAt: Date.now(), knownRetryIds };
      this.ledger.write(owner, intent); this.intent = intent; marked = true; this.showIntent();
      const result = action === 'cancel' ? await getWorkspace().cancel(task.id) : action === 'retry' ? await getWorkspace().retry(task.id, quote?.fingerprint) : await getWorkspace().resume(task.id, allowNew, quote?.fingerprint);
      if (!result || !/^[a-f0-9-]{36}$/.test(result.id) || (action === 'retry' ? result.id === task.id : result.id !== task.id)) throw new Error('操作结果无法确认，请先核对任务记录');
      this.ledger.clear(owner, task.id); marked = false;
      if (!current()) return;
      this.intent = undefined; this.showIntent();
      if (action === 'retry') { if (this.visible) wx.navigateTo({ url: '/pages/task-detail/task-detail?id=' + result.id }); return; }
      if (this.visible) { this.syncTask(result); if (isActiveTask(result.status)) this.poller?.start(owner); }
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const uncertain = code === 'WORKSPACE_CHANGED' || code === 'AUTH_SESSION_INVALID' || code === 'NETWORK_ERROR' || !!(error && typeof error === 'object' && 'uncertain' in error && error.uncertain === true);
      // A local 409 can be raised after a successful POST when its identity
      // changes. It proves nothing about server acceptance, so keep the lock.
      if (marked && status >= 400 && status < 500 && !uncertain) {
        try { this.ledger.clear(owner, task.id); if (current()) { this.intent = undefined; this.showIntent(); } }
        catch { /* Keep the durable marker and require read-only reconciliation. */ }
      }
      if (current()) this.setData({ error: errorMessage(error) });
    } finally { if (this.sameOwner(owner)&&this.mediaGeneration===generation) this.setData({ busy: false }); }
  },
  async preview(event: TapEvent) {
    const id = event.currentTarget.dataset.id, asset = this.data.task?.outputs.find(item => item.id === id);
    if (!asset || !this.owner || this.data.outputs.find(item => item.id === id)?.loading) return;
    const owner = this.owner, generation = this.mediaGeneration,refresh=!!this.data.outputs.find(item=>item.id===id)?.error||this.imagePreviews?.failures.has(id)===true;
    this.setData({ outputs: this.data.outputs.map(item => item.id === id ? { ...item, loading: true, error: '' } : item) });
    try {
      const path = await getWorkspace().media(asset,refresh?{refresh:true}:undefined);
      if (!this.sameOwner(owner) || generation !== this.mediaGeneration || !this.visible) return;
      this.imagePreviews?.succeeded(id);this.setData({ outputs: this.data.outputs.map(item => item.id === id ? { ...item, path, loading: false } : item) });
      if (asset.mime.startsWith('image/')) wx.previewImage({ current: path, urls: [path] });
    } catch (error) {
      if (this.sameOwner(owner) && generation === this.mediaGeneration) this.setData({ outputs: this.data.outputs.map(item => item.id === id ? { ...item, loading: false, error: errorMessage(error) } : item) });
    }
  },
  async save(event: TapEvent) {
    const id = event.currentTarget.dataset.id, asset = this.data.task?.outputs.find(item => item.id === id);
    if (!asset || !this.owner || this.data.savingId) return;
    const owner = this.owner;
    this.setData({ savingId: id, error: '' });
    try { await getWorkspace().saveToAlbum(asset); if (this.sameOwner(owner)) wx.showToast({ title: '已保存到相册', icon: 'success' }); }
    catch (error) { if (this.sameOwner(owner)) this.setData({ error: errorMessage(error) }); }
    finally { if (this.sameOwner(owner)) this.setData({ savingId: '' }); }
  },
  login() { wx.navigateTo({ url: '/pages/login/login' }); },
  openFlow() {
    const task = this.data.task;
    if (!task || !this.owner || !this.sameOwner(this.owner) || this.data.busy || isActiveTask(task.status)) return;
    const page = ['image-plan', 'image-set'].includes(task.tool) ? 'image-set' : task.tool === 'director' || task.directorPlan ? 'director' : '';
    if (page) wx.navigateTo({ url: '/pages/' + page + '/' + page + '?taskId=' + task.id });
  },
  list() { wx.switchTab({ url: '/pages/tasks/tasks' }); },
});
