import type { Asset, ModelCatalog } from './business';
import { getAuth,getWorkspace,configurationError } from './runtime';
import { config } from '../config';
import { readAssetSelection,writeAssetSelection } from './asset-selection';
import { TaskPoller,modeLabel,statusLabel } from './task-poller';
import { AgentApi,AgentStorage,agentActive,agentDecision,agentInput,agentRecovery,agentStatus,blankAgentComposer,checkedSession,pendingToolText } from './agent';
import type { AgentComposer,AgentSession,AgentSummary,AgentPreferences,WorkspaceRecord } from './agent';
import { getMotionPreference, MotionPresence } from './motion';
type ChatMotionPanel='tools'|'history'|'settings'|'preview';
const chatMotionKeys={tools:'motionTools',history:'motionHistory',settings:'motionSettings',preview:'motionPreview'} as const;
const hiddenMotion=()=>({mounted:false,phase:'hidden' as const});
const errorText=(error:unknown)=>error instanceof Error?error.message:'操作未完成，请先核对原会话';
const modal=(title:string,content:string,editable=false):Promise<{confirm:boolean;content?:string}>=>new Promise(resolve=>wx.showModal({title,content,editable,confirmText:'确认',cancelText:'取消',success:resolve,fail:()=>resolve({confirm:false})}));
type OutputView={id:string;name:string;kind:string;taskId:string;path:string;loading:boolean;failed:boolean;role:string};
type OutputMediaRequest={id:string;owner:string;ownerVersion:number;epoch:number;pageEpoch:number;sessionId:string;runId:string;preview?:boolean};
const statuses=['succeeded','failed','cancelled'];
function singleModelChoice(kind:'image'|'video',catalog:ModelCatalog,preferences:AgentPreferences){
  const models=(kind==='image'?catalog.images:catalog.videos).filter(model=>model.executionMode!=='unavailable');
  const ids=['',...models.map(model=>model.id)],names=['智能匹配',...models.map(model=>model.name+(model.executionMode==='mock'?' · 模拟':''))];
  const selected=preferences[kind]?.modelIds||[],kindName=kind==='image'?'图片':'视频';let index=0,issue='';
  if(selected.length>1)issue=kindName+'模型原稿含多选，请选一个或智能匹配';
  else if(selected.length===1&&!models.some(model=>model.id===selected[0]))issue=kindName+'原模型不可用，请重新选择';
  else if(selected.length===1)index=ids.indexOf(selected[0]);
  if(issue){index=ids.length;ids.push('@saved-'+kind);names.push(selected.length>1?'原多选 · '+selected.length+'个，待重选':'原模型不可用 · 待重选');}
  return {ids,names,index,label:names[index],issue};
}


export function registerAgentPage(options:{homeMode?:boolean}={}) {
Page({
  data:{chatAnchor:'',homeMode:options.homeMode===true,reduceMotion:getMotionPreference(wx),motionTools:hiddenMotion(),motionHistory:hiddenMotion(),motionSettings:hiddenMotion(),motionPreview:hiddenMotion(),moreTools:false,showHistory:false,showSettings:false,authenticated:false,checking:true,loading:false,busy:false,error:configurationError(),notice:'',sessions:[] as AgentSummary[],sessionId:'',title:'新对话',
    composer:blankAgentComposer(),approvalLabels:['逐项请求批准','帮我批准（可能自动计费）'],approvalIndex:0,
    materials:[] as {id:string;name:string;kind:string}[],roles:[] as {id:string;title:string;checked:boolean}[],
    runTabs:[] as {id:string;label:string}[],runIndex:0,runId:'',runPrompt:'',runStatus:'',runMode:'',summary:'',runError:'',latest:true,active:false,plannerTaskId:'',plannerStage:'',plannerProgress:0,
    priorMessages:[] as {id:string;index:number;prompt:string;summary:string;status:string}[],
    steps:[] as {id:string;title:string;tool:string;prompt:string;status:string;stage:string;progress:number;text:string;error:string;taskId:string;directorTitle:string;directorSummary:string;notExecutedReason:string}[],
    outputs:[] as OutputView[],hasMoreOutputImages:false,pending:null as {title:string;model:string;tool:string;summary:string;cost:string;costNote:string;insufficient:boolean;valid:boolean}|null,
    canPlan:false,canExecute:false,canCancel:false,canResume:false,resumeNew:false,resumeReason:'',unknown:false,storageBlocked:false,
    imageModels:[] as {id:string;name:string;checked:boolean;unavailable:boolean}[],videoModels:[] as {id:string;name:string;checked:boolean;unavailable:boolean}[],missingPreferences:[] as string[],
    imageModelOptionIds:[''],imageModelOptionNames:['智能匹配'],imageModelIndex:0,imageModelLabel:'智能匹配',videoModelOptionIds:[''],videoModelOptionNames:['智能匹配'],videoModelIndex:0,videoModelLabel:'智能匹配',homeModelIssue:'',
    imageRatios:['智能匹配'],imageResolutions:['智能匹配'],videoRatios:['智能匹配'],videoResolutions:['智能匹配'],videoDurations:['智能匹配'],
    imageRatioIndex:0,imageResolutionIndex:0,videoRatioIndex:0,videoResolutionIndex:0,videoDurationIndex:0,
    qualities:['智能匹配','标准','高','超高'],qualityIndex:0,formats:['智能匹配','PNG','JPEG','WEBP'],formatIndex:0,
    preview:null as {kind:string;path:string;name:string}|null,previewDisplay:null as {kind:string;path:string;name:string}|null,savingId:''},
  owner:'',visible:false,alive:true,epoch:0,pickerExpected:false,singleModelSelection:undefined as {owner:string;epoch:number;kind:'image'|'video'}|undefined,queryId:'',session:null as AgentSession|null,allAssets:[] as Asset[],allRoles:[] as WorkspaceRecord[],catalog:{images:[],videos:[]} as ModelCatalog,
  storage:new AgentStorage(wx,config.apiBaseUrl),poller:undefined as TaskPoller<AgentSession>|undefined,unsubscribe:undefined as (()=>void)|undefined,
  outputMediaEpoch:0,outputMediaOwnerVersion:0,outputMediaSignature:'',outputMediaObserver:undefined as NativeIntersectionObserver|undefined,
  outputMediaQueue:[] as OutputMediaRequest[],outputMediaQueued:new Set<string>(),outputMediaBusy:new Map<string,OutputMediaRequest>(),outputMediaInFlight:0,
  outputMediaVisible:new Set<string>(),outputMediaPaths:new Map<string,string>(),outputMediaFailed:new Set<string>(),outputMediaRefresh:new Set<string>(),outputMediaFallback:false,outputMediaFallbackOffset:0,
  chatPresence:{} as Partial<Record<ChatMotionPanel,MotionPresence>>,
  presence(panel:ChatMotionPanel):MotionPresence {
    let motion=this.chatPresence[panel];
    if(!motion){motion=new MotionPresence({publish:state=>this.setData({[chatMotionKeys[panel]]:state,...(panel==='preview'&&!state.mounted?{previewDisplay:null}:{})}),reduced:()=>this.data.reduceMotion,scheduler:{set:(callback,ms)=>setTimeout(callback,ms),clear:handle=>clearTimeout(handle)}});this.chatPresence[panel]=motion;}
    return motion;
  },
  setHomePanel(panel:Exclude<ChatMotionPanel,'preview'>|null){
    if(!this.alive||!this.visible)return;
    this.setData({moreTools:panel==='tools',showHistory:panel==='history',showSettings:panel==='settings'});
    for(const key of ['tools','history','settings'] as const){const motion=this.presence(key);if(panel===key)motion.show();else if(panel===null)motion.hide();else motion.reset();}
  },
  clearPreviewMotion(){this.chatPresence.preview?.reset();this.setData({preview:null,previewDisplay:null,motionPreview:hiddenMotion()});},
  showPreview(value:{kind:string;path:string;name:string}){if(!this.alive||!this.visible)return;this.setData({preview:value,previewDisplay:value});this.presence('preview').show();},
  resetChatMotion(){
    for(const motion of Object.values(this.chatPresence))motion?.reset();
    this.setData({moreTools:false,showHistory:false,showSettings:false,motionTools:hiddenMotion(),motionHistory:hiddenMotion(),motionSettings:hiddenMotion(),motionPreview:hiddenMotion(),preview:null,previewDisplay:null});
  },
  usePrompt(event:TapEvent){
    if(!this.data.authenticated||!this.owner){this.login();return;}
    if(this.data.busy||this.data.loading||this.data.active||this.data.unknown||this.data.storageBlocked)return;
    const prompt=event.currentTarget.dataset.prompt;if(typeof prompt!=='string'||!prompt.trim()||prompt.length>12000)return;
    try{this.composer({...this.data.composer,prompt});}catch(error){this.setData({error:errorText(error)});}
  },
  toggleTools(){this.setHomePanel(this.data.moreTools?null:'tools');},
  toggleHistory(){this.setHomePanel(this.data.showHistory?null:'history');},
  toggleSettings(){this.setHomePanel(this.data.showSettings?null:'settings');},
  openTool(event:TapEvent){
    if(this.data.busy||this.data.loading)return;
    if(!this.data.authenticated||!this.owner){this.login();return;}
    const target=event.currentTarget.dataset.target;
    try{
      if(target==='image'||target==='video'){wx.setStorageSync('yunshu.mp.create.tool:'+this.owner,target);wx.switchTab({url:'/pages/create/create'});}
      else if(['director','clone','image-set','workbench','roles','speech','agent','library','account','examples'].includes(target))wx.navigateTo({url:'/pages/'+target+'/'+target});
      else if(target==='processing'||target==='editor')wx.navigateTo({url:'/pages/processing/processing?tool='+(target==='editor'?'editor':'quality')});
      else if(['assets','tasks','profile'].includes(target))wx.switchTab({url:'/pages/'+target+'/'+target});
    }catch(error){this.setData({error:errorText(error)});}
  },
  openRound(event:TapEvent){const index=Number(event.currentTarget.dataset.index);if(this.session&&Number.isInteger(index)&&index>=0&&index<this.session.runs.length)this.syncSession(this.session,index);},
  api(){return new AgentApi(getWorkspace());},
  scope(){return this.data.sessionId?'session:'+this.data.sessionId:'create';},
  current(epoch:number,owner:string,id?:string):boolean{return this.alive&&this.visible&&epoch===this.epoch&&owner===this.owner&&(id===undefined||this.data.sessionId===id)&&getAuth().snapshot().authenticated&&getAuth().snapshot().ownerId===owner;},
  onLoad(query:{sessionId?:string;id?:string}){
    this.chatPresence={};
    this.queryId=query.sessionId||query.id||'';if(this.queryId&&!/^[a-f0-9-]{36}$/.test(this.queryId)){this.queryId='';this.setData({error:'会话链接无效，请从历史记录选择'});}
    if(configurationError()){this.setData({checking:false});return;}
    this.unsubscribe=getAuth().subscribe(state=>{
      const owner=state.authenticated?state.ownerId:'';
      if(owner!==this.owner){this.resetChatMotion();this.epoch++;this.poller?.stop();this.outputMediaOwnerVersion++;this.invalidateOutputMedia();this.outputMediaPaths.clear();this.outputMediaFailed.clear();this.outputMediaRefresh.clear();this.owner=owner;this.session=null;this.allAssets=[];this.allRoles=[];this.pickerExpected=false;this.singleModelSelection=undefined;this.catalog={images:[],videos:[]};this.setData({moreTools:false,showHistory:false,showSettings:false,sessions:[],sessionId:'',title:'新对话',composer:blankAgentComposer(),materials:[],roles:[],runTabs:[],priorMessages:[],chatAnchor:'',steps:[],outputs:[],pending:null,preview:null,active:false,unknown:false,storageBlocked:false,busy:false,loading:false,notice:'',runId:'',runPrompt:'',runStatus:'',summary:'',runError:'',canPlan:false,canExecute:false,canCancel:false,canResume:false,imageModels:[],videoModels:[],missingPreferences:[],imageModelOptionIds:[''],imageModelOptionNames:['智能匹配'],imageModelIndex:0,imageModelLabel:'智能匹配',videoModelOptionIds:[''],videoModelOptionNames:['智能匹配'],videoModelIndex:0,videoModelLabel:'智能匹配',homeModelIssue:''});}
      this.setData({authenticated:state.authenticated,checking:state.checking||!state.initialized});
      if(owner&&this.visible)void this.load();
    });
  },
  onShow(){this.visible=true;this.setData({reduceMotion:getMotionPreference(wx)});if(this.data.reduceMotion)for(const key of ['tools','history','settings','preview'] as const)this.chatPresence[key]?.sync(key==='preview'?!!this.data.preview:key==='tools'?this.data.moreTools:key==='history'?this.data.showHistory:this.data.showSettings);if(this.owner&&!configurationError())void this.load();},
  onHide(){this.visible=false;this.epoch++;this.resetChatMotion();this.invalidateOutputMedia();this.singleModelSelection=undefined;this.poller?.stop();this.setData({busy:false,loading:false,preview:null,savingId:'',outputs:this.data.outputs.map(item=>({...item,loading:false}))});},
  onUnload(){this.alive=false;this.onHide();this.unsubscribe?.();},
  async load(){
    if(!this.owner||this.data.loading||this.data.busy)return;const owner=this.owner,epoch=++this.epoch,id=this.data.sessionId;this.invalidateOutputMedia();this.poller?.stop();this.setData({loading:true,error:''});
    try{
      const [sessions,assets,catalog,roles]=await Promise.all([this.api().list(),getWorkspace().assets(),getWorkspace().models(),getWorkspace().request<WorkspaceRecord[]>('/api/records/role')]);
      if(!this.current(epoch,owner,id))return;this.allAssets=assets;this.allRoles=roles;this.catalog=catalog;this.setData({sessions:sessions.filter(item=>/^[a-f0-9-]{36}$/.test(item.id)).slice(0,200)});
      let target=this.queryId||id||this.storage.active(owner);if(!target){const create=this.storage.read(owner,'create');target=create?.state==='known'&&create.resultId||'';}
      if(target){const session=await this.api().get(target);if(!this.current(epoch,owner,id))return;this.storage.setActive(owner,target);this.queryId='';this.setData({sessionId:target});this.session=session;}
      let composer=this.storage.load(owner,this.data.sessionId);
      if(this.pickerExpected){const selected=readAssetSelection(wx,owner);composer={...composer,assetIds:selected.assetIds,roleIds:composer.roleIds.filter(roleId=>this.roleImages(roleId).every(imageId=>selected.assetIds.includes(imageId)))};this.pickerExpected=false;}
      const handoff=this.storage.takeHandoff(owner);if(handoff)composer={...composer,prompt:handoff};
      this.composer(composer);this.syncSession(this.session);this.syncIntent();this.watch();
    }catch(error){if(this.alive&&this.visible&&epoch===this.epoch&&owner===this.owner)this.setData({error:errorText(error)});}
    finally{if(this.alive&&this.visible&&epoch===this.epoch&&owner===this.owner)this.setData({loading:false});}
  },
  syncIntent(){try{const intent=this.owner?this.storage.read(this.owner,this.scope()):undefined;this.setData({unknown:!!intent&&intent.state!=='known',storageBlocked:false});}catch(error){this.setData({unknown:true,storageBlocked:true,error:errorText(error)});}},
  roleImages(id:string):string[]{const role=this.allRoles.find(role=>role.id===id&&!role.archived&&role.data.authorized===true);return Array.isArray(role?.data.imageIds)?role.data.imageIds.filter((id):id is string=>typeof id==='string'&&!!id):[];},
  composer(value:AgentComposer){
    this.storage.save(this.owner,this.data.sessionId,value);
    const modelView=(kind:'image'|'video')=>(kind==='image'?this.catalog.images:this.catalog.videos).map(model=>({id:model.id,name:model.name+(model.executionMode==='mock'?' · 模拟':model.executionMode==='unavailable'?' · 不可用':''),checked:value.preferences[kind]?.modelIds?.includes(model.id)||false,unavailable:model.executionMode==='unavailable'}));
    const choices=(kind:'image'|'video',field:'ratios'|'resolutions'|'durations'):string[]=>['智能匹配',...[...new Set((kind==='image'?this.catalog.images:this.catalog.videos).filter(model=>!(value.preferences[kind]?.modelIds?.length)||value.preferences[kind]!.modelIds!.includes(model.id)).flatMap(model=>model.capabilities[field].map(String)))]];
    const imageRatios=choices('image','ratios'),imageResolutions=choices('image','resolutions'),videoRatios=choices('video','ratios'),videoResolutions=choices('video','resolutions'),videoDurations=choices('video','durations');
    const pref=value.preferences,imageChoice=singleModelChoice('image',this.catalog,pref),videoChoice=singleModelChoice('video',this.catalog,pref);
    this.setData({imageModelOptionIds:imageChoice.ids,imageModelOptionNames:imageChoice.names,imageModelIndex:imageChoice.index,imageModelLabel:imageChoice.label,videoModelOptionIds:videoChoice.ids,videoModelOptionNames:videoChoice.names,videoModelIndex:videoChoice.index,videoModelLabel:videoChoice.label,homeModelIssue:this.data.homeMode?[imageChoice.issue,videoChoice.issue].filter(Boolean).join('；'):'',composer:value,approvalIndex:value.approvalMode==='auto'?1:0,
      materials:value.assetIds.map(id=>this.allAssets.find(asset=>asset.id===id&&!asset.archived)).filter((asset):asset is Asset=>!!asset).map(asset=>({id:asset.id,name:asset.name,kind:asset.mime.split('/')[0]})),
      roles:this.allRoles.filter(role=>!role.archived&&role.data.authorized===true&&this.roleImages(role.id).length>0).map(role=>({id:role.id,title:role.title,checked:value.roleIds.includes(role.id)})),imageModels:modelView('image'),videoModels:modelView('video'),
      missingPreferences:['image','video'].flatMap(kind=>(value.preferences[kind as 'image'|'video']?.modelIds||[]).filter(id=>!(kind==='image'?this.catalog.images:this.catalog.videos).some(model=>model.id===id)).map(id=>(kind==='image'?'图片':'视频')+'原偏好模型不可用：'+id)),
      imageRatios,imageResolutions,videoRatios,videoResolutions,videoDurations,imageRatioIndex:Math.max(0,imageRatios.indexOf(pref.image?.ratio||'智能匹配')),imageResolutionIndex:Math.max(0,imageResolutions.indexOf(pref.image?.imageResolution||'智能匹配')),videoRatioIndex:Math.max(0,videoRatios.indexOf(pref.video?.ratio||'智能匹配')),videoResolutionIndex:Math.max(0,videoResolutions.indexOf(pref.video?.resolution||'智能匹配')),videoDurationIndex:Math.max(0,videoDurations.indexOf(pref.video?.duration===undefined?'智能匹配':String(pref.video.duration))),qualityIndex:Math.max(0,['','standard','high','ultra'].indexOf(pref.image?.quality||'')),formatIndex:Math.max(0,['','png','jpeg','webp'].indexOf(pref.image?.format||''))});
  },
  syncSession(value:AgentSession|null,index?:number){
    this.session=value;if(!value){this.clearPreviewMotion();this.invalidateOutputMedia();this.setData({runTabs:[],priorMessages:[],chatAnchor:'',steps:[],outputs:[],pending:null,preview:null,title:'新对话',runIndex:0,runId:'',runPrompt:'',runStatus:'',runMode:'',summary:'',runError:'',latest:true,plannerTaskId:'',plannerStage:'',plannerProgress:0,active:false,canCancel:false,canPlan:false,canExecute:false,canResume:false,resumeNew:false,resumeReason:''});return;}
    checkedSession(value,this.data.sessionId);const selected=index===undefined?value.runs.length-1:Math.max(0,Math.min(index,value.runs.length-1)),run=value.runs[selected],latest=selected===value.runs.length-1,recovery=agentRecovery(run),prior=this.data.outputs;
    const sources:{asset:Asset;taskId:string}[]=[];for(const task of [run.planner,...run.steps.map(step=>step.task)])if(task)for(const asset of task.outputs||[])if(!asset.archived&&!sources.some(item=>item.asset.id===asset.id))sources.push({asset,taskId:task.id});
    const signature=JSON.stringify([this.owner,value.id,run.id,sources.map(({asset,taskId})=>[asset.id,taskId,asset.mime,asset.url])]),changed=signature!==this.outputMediaSignature;
    if(changed){this.clearPreviewMotion();this.invalidateOutputMedia();this.outputMediaSignature=signature;}
    const outputs:OutputView[]=sources.map(({asset,taskId})=>{const key=this.outputMediaKey(asset.id,value.id,run.id),old=!changed&&prior.find(item=>item.id===asset.id);return {id:asset.id,name:asset.name,kind:asset.mime.split('/')[0],taskId,path:this.outputMediaPaths.get(key)||old&&old.path||'',loading:false,failed:this.outputMediaFailed.has(key),role:asset.outputRole==='segment'?'分段片段':asset.outputRole==='final'?'最终成品':''};});
    let pending:null|{title:string;model:string;tool:string;summary:string;cost:string;costNote:string;insufficient:boolean;valid:boolean}=null;
    if(run.pendingToolApproval){const p=run.pendingToolApproval;let cost='报价无法确认，请刷新原请求',valid=true;try{cost=pendingToolText(p);}catch{valid=false;}pending={title:p.title,model:p.modelName,tool:p.tool,summary:[p.settings.ratio,p.settings.imageResolution||p.settings.resolution,p.settings.duration?String(p.settings.duration)+'秒':'',String(p.count)+'份',typeof p.referenceCount==='number'?p.referenceCount+'项参考':''].filter(Boolean).join(' · '),cost,costNote:p.costNote,insufficient:p.quote?.enabled&&p.quote?.chargeable&&!p.quote?.sufficientBalance,valid};}
    const chatAnchor=this.data.homeMode?'chat-end-'+run.id+'-'+(run.plan?.summary?'ready':'pending'):'';
    this.setData({...(chatAnchor!==this.data.chatAnchor?{chatAnchor}:{}),priorMessages:value.runs.slice(0,selected).map((run,index)=>({id:run.id,index,prompt:run.prompt,summary:run.plan?.summary||'',status:agentStatus(run.status)})),title:value.title,sessions:[{id:value.id,title:value.title,updatedAt:value.updatedAt,status:value.runs[value.runs.length-1].status},...this.data.sessions.filter(item=>item.id!==value.id)].slice(0,200),runTabs:value.runs.map((run,index)=>({id:run.id,label:'第'+(index+1)+'轮 · '+agentStatus(run.status)})),runIndex:selected,runId:run.id,runPrompt:run.prompt,runStatus:agentStatus(run.status),runMode:modeLabel(run.mode),summary:run.plan?.summary||'',runError:run.error||'',latest,active:agentActive(value.runs[value.runs.length-1]),plannerTaskId:run.planner?.id||'',plannerStage:run.planner?.stage||'',plannerProgress:Math.round(run.planner?.progress||0),
      steps:run.steps.map(step=>({id:step.id,title:step.title,tool:step.tool,prompt:step.prompt,status:step.task?statusLabel(step.task.status):step.notExecutedReason||'尚未提交',stage:step.task?.stage||'',progress:Math.round(step.task?.progress||0),text:step.task?.tool==='director'&&step.task.metadata?.director?'':step.task?.text||'',error:step.task?.error||'',taskId:step.taskId||'',directorTitle:(step.task?.metadata?.director as {title?:string}|undefined)?.title||'',directorSummary:(step.task?.metadata?.director as {summary?:string}|undefined)?.summary||'',notExecutedReason:step.notExecutedReason||''})),outputs,pending,
      ...(changed?{preview:null}:{}),canPlan:latest&&run.status==='awaiting_plan_approval',canExecute:latest&&run.status==='awaiting_approval',canCancel:latest&&!statuses.includes(run.status),canResume:latest&&recovery.available,resumeNew:recovery.requiresNew,resumeReason:recovery.reason});
    this.refreshOutputMedia();if(changed)this.observeOutputMedia();
  },
  outputMediaKey(id:string,sessionId?:string,runId?:string):string{return JSON.stringify([this.owner,sessionId??this.data.sessionId,runId??this.data.runId,id]);},
  outputMediaContext(id=''):OutputMediaRequest{return {id,owner:this.owner,ownerVersion:this.outputMediaOwnerVersion,epoch:this.outputMediaEpoch,pageEpoch:this.epoch,sessionId:this.data.sessionId,runId:this.data.runId};},
  outputMediaCurrent(request:OutputMediaRequest):boolean{return request.ownerVersion===this.outputMediaOwnerVersion&&request.epoch===this.outputMediaEpoch&&request.runId===this.data.runId&&this.current(request.pageEpoch,request.owner,request.sessionId);},
  invalidateOutputMedia(){
    this.outputMediaEpoch++;this.outputMediaSignature='';try{this.outputMediaObserver?.disconnect();}catch{/* Old callbacks are rejected by their context. */}
    this.outputMediaObserver=undefined;this.outputMediaQueue=[];this.outputMediaQueued.clear();this.outputMediaVisible.clear();this.outputMediaFallback=false;this.outputMediaFallbackOffset=0;this.setData({hasMoreOutputImages:false});
    // In-flight promises keep their real slots across hiding and context changes.
  },
  refreshOutputMedia(){
    if(!this.alive||!this.visible)return;
    this.setData({outputs:this.data.outputs.map(item=>{if(item.kind!=='image')return item;const key=this.outputMediaKey(item.id),pending=this.outputMediaBusy.get(item.id);return {...item,path:this.outputMediaPaths.get(key)||'',failed:this.outputMediaFailed.has(key),loading:this.outputMediaQueued.has(item.id)||!!pending&&this.outputMediaCurrent(pending)};})});
  },
  observeOutputMedia(){
    const context=this.outputMediaContext();const observe=()=>{
      if(!this.outputMediaCurrent(context)||!this.data.outputs.some(item=>item.kind==='image'))return;let observer:NativeIntersectionObserver|undefined;
      try{if(!wx.createIntersectionObserver)throw new Error('observer unavailable');observer=wx.createIntersectionObserver(this,{observeAll:true});this.outputMediaObserver=observer;
        observer.relativeToViewport({bottom:180}).observe('.output-media-target',entry=>{
          const id=entry.dataset?.id;if(!this.outputMediaCurrent(context)||typeof id!=='string')return;
          if(entry.intersectionRatio>0){this.outputMediaVisible.add(id);this.queueOutputMedia(id,context);}
          else{this.outputMediaVisible.delete(id);this.outputMediaQueue=this.outputMediaQueue.filter(request=>request.id!==id||request.preview);if(!this.outputMediaQueue.some(request=>request.id===id))this.outputMediaQueued.delete(id);this.refreshOutputMedia();}
        });
      }catch{try{observer?.disconnect();}catch{/* Use a bounded explicit fallback. */}if(!this.outputMediaCurrent(context))return;this.outputMediaObserver=undefined;this.outputMediaFallback=true;this.moreOutputImages();}
    };if(typeof wx.nextTick==='function')wx.nextTick(observe);else observe();
  },
  moreOutputImages(){
    if(!this.outputMediaFallback||!this.outputMediaCurrent(this.outputMediaContext()))return;
    const images=this.data.outputs.filter(item=>item.kind==='image'),batch=images.slice(this.outputMediaFallbackOffset,this.outputMediaFallbackOffset+3);this.outputMediaFallbackOffset+=batch.length;
    this.setData({hasMoreOutputImages:this.outputMediaFallbackOffset<images.length});const context=this.outputMediaContext();
    for(const item of batch){this.outputMediaVisible.add(item.id);this.queueOutputMedia(item.id,context);}
  },
  queueOutputMedia(id:string,context:OutputMediaRequest,refresh=false,preview=false){
    if(!this.outputMediaCurrent(context))return;const view=this.data.outputs.find(item=>item.id===id&&item.kind==='image'),asset=this.outputAsset(id);if(!view||!asset||asset.archived)return;
    const key=this.outputMediaKey(id);if(refresh){this.outputMediaVisible.add(id);this.outputMediaPaths.delete(key);this.outputMediaFailed.delete(key);this.outputMediaRefresh.add(key);}
    if(preview)this.outputMediaVisible.add(id);if(!this.outputMediaVisible.has(id)||this.outputMediaFailed.has(key))return;
    const path=this.outputMediaPaths.get(key);if(path){if(preview)wx.previewImage({urls:[path],current:path});return;}
    const pending=this.outputMediaBusy.get(id);if(pending&&this.outputMediaCurrent(pending)){if(preview)pending.preview=true;return;}
    const queued=this.outputMediaQueue.find(request=>request.id===id);if(queued){if(preview)queued.preview=true;return;}
    this.outputMediaQueue.push({...context,id,preview});this.outputMediaQueued.add(id);this.refreshOutputMedia();this.pumpOutputMedia();
  },
  pumpOutputMedia(){
    while(this.outputMediaInFlight<2&&this.outputMediaQueue.length){const index=this.outputMediaQueue.findIndex(request=>!this.outputMediaBusy.has(request.id));if(index<0)return;
      const request=this.outputMediaQueue.splice(index,1)[0];this.outputMediaQueued.delete(request.id);const key=this.outputMediaKey(request.id,request.sessionId,request.runId),asset=this.outputAsset(request.id);
      if(!this.outputMediaCurrent(request)||!this.outputMediaVisible.has(request.id)||!asset||asset.archived||this.outputMediaPaths.has(key)||this.outputMediaFailed.has(key))continue;
      this.outputMediaBusy.set(request.id,request);this.outputMediaInFlight++;void this.loadOutputImage(asset,request,this.outputMediaRefresh.delete(key));
    }
  },
  async loadOutputImage(asset:Asset,request:OutputMediaRequest,refresh:boolean){
    const key=this.outputMediaKey(request.id,request.sessionId,request.runId);
    try{const path=await getWorkspace().media(asset,refresh?{refresh:true}:undefined);if(!this.outputMediaCurrent(request)||!this.outputAsset(request.id)||!this.outputMediaVisible.has(request.id))return;
      this.outputMediaPaths.set(key,path);this.outputMediaFailed.delete(key);this.refreshOutputMedia();if(request.preview)wx.previewImage({urls:[path],current:path});
    }catch{if(this.alive&&request.owner===this.owner&&request.ownerVersion===this.outputMediaOwnerVersion)this.outputMediaFailed.add(key);if(this.outputMediaCurrent(request))this.refreshOutputMedia();}
    finally{if(this.outputMediaBusy.get(request.id)===request)this.outputMediaBusy.delete(request.id);this.outputMediaInFlight--;if(this.alive&&this.visible){this.pumpOutputMedia();this.refreshOutputMedia();}}
  },
  outputImageError(event:TapEvent){
    const {id,src}=event.currentTarget.dataset,view=this.data.outputs.find(item=>item.id===id&&item.kind==='image');if(!view||typeof src!=='string'||!src||src!==view.path||!this.outputMediaCurrent(this.outputMediaContext()))return;
    const key=this.outputMediaKey(id);this.outputMediaPaths.delete(key);this.outputMediaFailed.add(key);this.outputMediaRefresh.add(key);this.refreshOutputMedia();
  },
  retryOutputImage(event:TapEvent){const id=event.currentTarget.dataset.id;if(typeof id==='string')this.queueOutputMedia(id,this.outputMediaContext(),true);},
  watch(){this.poller?.stop();const id=this.data.sessionId,owner=this.owner,epoch=this.epoch;if(!id)return;this.poller=new TaskPoller({fetch:()=>this.api().get(id),currentOwner:()=>this.current(epoch,owner,id)?owner:'',value:value=>{const index=this.data.latest?undefined:this.data.runIndex;this.syncSession(value,index);this.syncIntent();},error:error=>this.setData({error:errorText(error)}),continue:value=>agentActive(value.runs[value.runs.length-1]),intervalMs:3000});this.poller.start(owner);},
  async select(event:TapEvent){if(this.data.busy||this.data.loading)return;const id=event.currentTarget.dataset.id;if(!/^[a-f0-9-]{36}$/.test(id||''))return;this.epoch++;this.resetChatMotion();this.invalidateOutputMedia();this.poller?.stop();this.queryId=id;this.setData({sessionId:'',preview:null,outputs:[],showHistory:false});this.session=null;await this.load();},
  selectRun(event:PickerEvent){if(this.session)this.syncSession(this.session,Number(event.detail.value));},
  changePrompt(event:InputEvent){if(this.data.busy||this.data.loading||this.data.active||this.data.unknown)return;try{this.composer({...this.data.composer,prompt:event.detail.value});}catch(error){this.setData({error:errorText(error)});}},
  async changeApproval(event:PickerEvent){if(this.data.busy||this.data.active||this.data.unknown)return;const owner=this.owner,epoch=this.epoch;const automatic=Number(event.detail.value)===1;if(automatic&&!(await modal('允许自动批准？','将允许计划中的模型工具自动执行，可能产生多项费用。动态人民币报价仍按后台规则逐项确认。')).confirm)return;if(this.current(epoch,owner))this.composer({...this.data.composer,approvalMode:automatic?'auto':'request'});},
  selectMaterials(){if(this.data.busy||this.data.loading||this.data.active||this.data.unknown)return;writeAssetSelection(wx,this.owner,{assetIds:this.data.composer.assetIds,assetRoles:{}});this.pickerExpected=true;wx.navigateTo({url:'/pages/assets/picker?select=1'});},
  removeMaterial(event:TapEvent){if(this.data.busy||this.data.active||this.data.unknown)return;const id=event.currentTarget.dataset.id,assetIds=this.data.composer.assetIds.filter(value=>value!==id);this.composer({...this.data.composer,assetIds,roleIds:this.data.composer.roleIds.filter(roleId=>this.roleImages(roleId).every(imageId=>assetIds.includes(imageId)))});},
  chooseRoles(event:CheckboxEvent){if(this.data.busy||this.data.active||this.data.unknown)return;try{const roleIds=event.detail.value,assetIds=[...new Set([...this.data.composer.assetIds,...roleIds.flatMap(id=>this.roleImages(id))])];if(assetIds.length>12||roleIds.length>10)throw new Error('角色图片加入后超过12项素材，请减少引用');this.composer({...this.data.composer,roleIds,assetIds});}catch(error){this.setData({error:errorText(error)});}},
  beginSingleModel(event:TapEvent){
    this.singleModelSelection=undefined;
    const kind=event.currentTarget.dataset.kind;if(!this.data.homeMode||!['image','video'].includes(kind)||!this.owner||!this.data.authenticated||this.data.busy||this.data.loading||this.data.active||this.data.unknown||this.data.storageBlocked||!this.current(this.epoch,this.owner))return;
    this.singleModelSelection={owner:this.owner,epoch:this.epoch,kind:kind as 'image'|'video'};
  },
  chooseSingleModel(event:PickerEvent){
    const context=this.singleModelSelection;this.singleModelSelection=undefined;
    const kind=event.currentTarget.dataset.kind;if(!context||!this.data.homeMode||kind!==context.kind||!this.current(context.epoch,context.owner)||this.data.busy||this.data.loading||this.data.active||this.data.unknown||this.data.storageBlocked)return;
    const choice=singleModelChoice(context.kind,this.catalog,this.data.composer.preferences),index=Number(event.detail.value);
    if(!Number.isInteger(index)||index<0||index>=choice.ids.length)return;
    const selected=choice.ids[index];if(index!==0&&!(context.kind==='image'?this.catalog.images:this.catalog.videos).some(model=>model.id===selected&&model.executionMode!=='unavailable')){this.setData({error:'请选择一个可用模型或智能匹配'});return;}
    try{this.composer({...this.data.composer,preferences:{...this.data.composer.preferences,[context.kind]:{...this.data.composer.preferences[context.kind],modelIds:index===0?[]:[selected]}}});this.setData({error:''});}catch(error){this.setData({error:errorText(error)});}
  },
  chooseModels(event:CheckboxEvent&TapEvent){if(this.data.busy||this.data.active||this.data.unknown)return;const kind=event.currentTarget.dataset.kind as 'image'|'video';if(!['image','video'].includes(kind))return;if(event.detail.value.length>8){this.setData({error:'每类最多选择8个模型'});return;}this.composer({...this.data.composer,preferences:{...this.data.composer.preferences,[kind]:{...this.data.composer.preferences[kind],modelIds:event.detail.value}}});},
  preference(event:PickerEvent){if(this.data.busy||this.data.active||this.data.unknown)return;const kind=event.currentTarget.dataset.kind as 'image'|'video',field=event.currentTarget.dataset.field,source=event.currentTarget.dataset.source as 'imageRatios'|'imageResolutions'|'videoRatios'|'videoResolutions'|'videoDurations'|'qualities'|'formats';if(!['image','video'].includes(kind)||!['ratio','imageResolution','resolution','duration','quality','format'].includes(field)||!['imageRatios','imageResolutions','videoRatios','videoResolutions','videoDurations','qualities','formats'].includes(source))return;
    const index=Number(event.detail.value),raw=this.data[source][index],next={...this.data.composer.preferences[kind]} as Record<string,unknown>;if(!raw)return;if(index===0)delete next[field];else next[field]=field==='duration'?Number(raw):field==='quality'?['','standard','high','ultra'][index]:field==='format'?raw.toLowerCase():raw;
    this.composer({...this.data.composer,preferences:{...this.data.composer.preferences,[kind]:next} as AgentPreferences});
  },
  clearPreferences(){if(this.data.busy||this.data.active||this.data.unknown)return;this.composer({...this.data.composer,preferences:{}});},
  async mutation(action:string,post:()=>Promise<AgentSession>){
    const owner=this.owner,epoch=this.epoch,id=this.data.sessionId,scope=this.scope();
    const prior=this.storage.read(owner,scope);if(prior&&prior.state!=='known')throw new Error('上次操作结果尚未确认，请先核对原会话');if(prior)this.storage.clear(owner,scope);
    this.poller?.stop();let value:AgentSession;try{value=await this.storage.mutate(owner,scope,action,post,value=>value.id);}catch(error){if(this.current(epoch,owner,id)){this.syncIntent();this.watch();}throw error;}
    if(!this.current(epoch,owner,id))return;
    this.storage.setActive(owner,value.id);this.setData({sessionId:value.id});this.syncSession(value);this.syncIntent();this.watch();
  },
  async send(){
    if(!this.owner||this.data.busy||this.data.loading||this.data.active||this.data.unknown||this.data.storageBlocked)return;
    if(this.data.homeMode){const issue=(['image','video'] as const).map(kind=>singleModelChoice(kind,this.catalog,this.data.composer.preferences).issue).filter(Boolean).join('；');if(issue){this.setData({homeModelIssue:issue,error:issue});this.setHomePanel('settings');return;}}
    const epoch=this.epoch,owner=this.owner,id=this.data.sessionId;this.setData({busy:true,error:''});
    try{const input=agentInput(this.data.composer,this.allAssets,this.allRoles,this.catalog);if(!(await modal('发送并开始规划','发送后会调用文字／视觉模型规划，文字与编导步骤也可能计费，目前没有本轮总报价。'+(input.approvalMode==='request'?'图片、视频及本地媒体工具按后台实际报价逐项请求批准。':'你选择了帮我批准，部分模型步骤可能自动执行和计费。'))).confirm||!this.current(epoch,owner,id))return;
      await this.mutation('send',()=>this.api().send(id,input));
      if(this.visible&&this.owner===owner&&getAuth().snapshot().ownerId===owner&&this.epoch===epoch){this.composer({...input,prompt:'',assetIds:[],roleIds:[]});if(id!==this.data.sessionId)this.storage.save(owner,id,{...input,prompt:'',assetIds:[],roleIds:[]});}
    }catch(error){if(this.current(epoch,owner,id)||this.epoch===epoch&&this.owner===owner&&this.visible){this.syncIntent();this.setData({error:errorText(error)});}}
    finally{if(this.epoch===epoch&&this.owner===owner&&this.visible)this.setData({busy:false});}
  },
  async act(event:TapEvent){
    if(!this.session||!this.data.latest||this.data.busy||this.data.loading||this.data.unknown||this.data.storageBlocked)return;
    const run=this.session.runs[this.session.runs.length-1],requested=event.currentTarget.dataset.action,epoch=this.epoch,owner=this.owner;let action:'approve'|'reject'|'cancel'|'resume',body:unknown,title:string,content:string;
    try{
      if(requested==='tool'||requested==='reject'){action=requested==='tool'?'approve':'reject';body=agentDecision(run,action);title=action==='approve'?'批准此工具？':'拒绝此工具？';content=pendingToolText(run.pendingToolApproval!)+'\n'+run.pendingToolApproval!.modelName+' · '+run.pendingToolApproval!.costNote+(action==='reject'?'\n拒绝会停止本轮后续步骤，不会通过恢复重提。':'');}
      else if(requested==='plan'||requested==='execute'){if(run.status!==(requested==='plan'?'awaiting_plan_approval':'awaiting_approval'))throw new Error('阶段已改变，请刷新');action='approve';body={runId:run.id,stage:requested};title=requested==='plan'?'批准规划请求？':'批准执行计划？';content=requested==='plan'?'规划会调用文字／视觉模型，可能产生费用。':'批准后执行当前计划中的步骤，可能产生多项费用；请先核对完整计划。';}
      else if(requested==='cancel'){if(statuses.includes(run.status))throw new Error('本轮已经结束');action='cancel';body={};title='停止本轮执行？';content='停止本地等待。已经提交到上游的任务可能继续执行并计费，结果与任务记录会保留。';}
      else if(requested==='resume'){const info=agentRecovery(run);if(!info.available)throw new Error(info.reason);action='resume';body={runId:run.id,allowNewSubmissions:info.requiresNew};title='恢复原任务？';content=info.requiresNew?'原规划及已有结果会复用；未提交的文字或工具步骤可能产生新费用，媒体批准遵循原会话方式。':'仅恢复已提交任务的查询与本地处理，不主动重建模型请求。';}
      else return;
      this.setData({busy:true,error:''});if(!(await modal(title,content)).confirm||!this.current(epoch,owner))return;
      await this.mutation(requested,()=>this.api().action(this.data.sessionId,action,body));
    }catch(error){if(this.current(epoch,owner)){this.syncIntent();this.setData({error:errorText(error)});}}
    finally{if(this.current(epoch,owner))this.setData({busy:false});}
  },
  async rename(){if(!this.session||this.data.busy||this.data.unknown)return;const epoch=this.epoch,owner=this.owner,result=await modal('修改会话标题',this.data.title,true);if(!result.confirm||!this.current(epoch,owner))return;const title=(result.content||'').trim();if(!title||title.length>60){this.setData({error:'会话标题须为1至60个字符'});return;}this.setData({busy:true,error:''});try{await this.mutation('rename',()=>this.api().rename(this.data.sessionId,title));}catch(error){if(this.current(epoch,owner)){this.syncIntent();this.setData({error:errorText(error)});}}finally{if(this.current(epoch,owner))this.setData({busy:false});}},
  async archive(){
    if(!this.session||this.data.busy||this.data.unknown||this.data.active)return;if(this.session.runs[this.session.runs.length-1]?.status==='interrupted'){this.setData({error:'请先停止或恢复当前中断轮次，再归档会话'});return;}const epoch=this.epoch,owner=this.owner,id=this.data.sessionId;
    if(!(await modal('归档会话','会话将从历史列表隐藏，原生成任务和素材继续保留。')).confirm||!this.current(epoch,owner,id))return;this.setData({busy:true,error:''});
    try{const scope=this.scope(),prior=this.storage.read(owner,scope);if(prior?.state==='known')this.storage.clear(owner,scope);await this.storage.mutate(owner,scope,'archive',()=>this.api().archive(id));if(!this.current(epoch,owner,id))return;this.epoch++;this.poller?.stop();this.storage.clear(owner,'create');this.storage.setActive(owner,'');this.session=null;this.setData({sessionId:'',sessions:this.data.sessions.filter(item=>item.id!==id),unknown:false});this.composer(blankAgentComposer());this.syncSession(null);}
    catch(error){if(this.current(epoch,owner,id)){this.syncIntent();this.setData({error:errorText(error)});}}finally{if(this.owner===owner&&this.visible)this.setData({busy:false});}
  },
  async newChat(){if(this.data.busy)return;const epoch=this.epoch,owner=this.owner;if(!owner)return;if(!(await modal('新对话','将打开空白对话，原会话和任务保留。存在结果未知的提交时请先核对历史；再次发送属于新请求，可能计费。')).confirm||!this.current(epoch,owner))return;this.resetChatMotion();this.epoch++;this.queryId='';this.poller?.stop();this.storage.clear(owner,'create');this.storage.setActive(owner,'');this.session=null;this.setData({sessionId:'',unknown:false,storageBlocked:false,moreTools:false,showHistory:false,showSettings:false,notice:'新对话不会自动发送。'});this.composer(blankAgentComposer());this.syncSession(null);},
  async acknowledge(){if(this.data.busy||!this.data.unknown)return;const epoch=this.epoch,owner=this.owner;if(!(await modal('核对后开启新操作','这不会证明上次请求失败。请先核对原会话和任务记录；继续后再次发送或批准可能形成新的请求及费用。')).confirm||!this.current(epoch,owner))return;this.storage.clear(owner,this.scope());this.syncIntent();this.setData({notice:'已按你的明确选择开启新操作；不会自动重发。'});},
  async preview(event:TapEvent){const id=event.currentTarget.dataset.id,view=this.data.outputs.find(item=>item.id===id),asset=this.outputAsset(id);if(!view||!asset||view.loading)return;const context=this.outputMediaContext(id);if(!this.outputMediaCurrent(context))return;if(view.kind==='image'){this.queueOutputMedia(id,context,view.failed,true);return;}this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:true}:item)});try{const path=await getWorkspace().media(asset);if(!this.outputMediaCurrent(context))return;this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,path,loading:false}:item)});this.showPreview({kind:view.kind,path,name:view.name});}catch(error){if(this.outputMediaCurrent(context))this.setData({error:errorText(error),outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:false}:item)});}},
  outputAsset(id:string):Asset|undefined{if(!this.data.outputs.some(item=>item.id===id))return;const run=this.session?.runs.find(run=>run.id===this.data.runId);return run&&[run.planner,...run.steps.map(step=>step.task)].filter(task=>!!task).flatMap(task=>task!.outputs||[]).find(asset=>asset.id===id&&!asset.archived);},
  async save(event:TapEvent){const asset=this.outputAsset(event.currentTarget.dataset.id);if(!asset||this.data.savingId)return;const epoch=this.epoch,owner=this.owner;this.setData({savingId:asset.id});try{await getWorkspace().saveToAlbum(asset);if(this.current(epoch,owner))wx.showToast({title:'已保存到相册',icon:'success'});}catch(error){if(this.current(epoch,owner))this.setData({error:errorText(error)});}finally{if(this.current(epoch,owner))this.setData({savingId:''});}},
  openTask(event:TapEvent){const id=event.currentTarget.dataset.id;if(/^[a-f0-9-]{36}$/.test(id||''))wx.navigateTo({url:'/pages/task-detail/task-detail?id='+id});},
  editRegion(event:TapEvent){const id=event.currentTarget.dataset.id,asset=this.outputAsset(id);if(!this.data.busy&&asset?.mime.startsWith('image/'))wx.navigateTo({url:'/pages/region/region?sourceId='+id+(this.data.sessionId?'&sessionId='+this.data.sessionId:'' )});},
  editDirector(event:TapEvent){const id=event.currentTarget.dataset.id;if(/^[a-f0-9-]{36}$/.test(id||''))wx.navigateTo({url:'/pages/director/director?taskId='+id});},
  closePreview(){this.setData({preview:null});this.presence('preview').hide();},openTasks(){wx.switchTab({url:'/pages/tasks/tasks'});},openLibrary(){wx.navigateTo({url:'/pages/library/library'});},login(){wx.navigateTo({url:'/pages/login/login'});},
});
}
