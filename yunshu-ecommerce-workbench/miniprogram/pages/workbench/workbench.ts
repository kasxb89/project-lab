import { getMotionPreference } from '../../lib/motion';
import { config } from '../../config';
import type { Asset, CreativeTask } from '../../lib/business';
import { getAuth,getWorkspace,configurationError } from '../../lib/runtime';
import { readAssetSelection,writeAssetSelection } from '../../lib/asset-selection';
import { TaskPoller,isActiveTask,statusLabel,shortTime,modeLabel } from '../../lib/task-poller';
import { validQuote } from '../../lib/creation';
import { WorkbenchApi,WorkbenchStore,newWorkProject,workActive,workFrameSource,validateWorkInputs,validateWorkTimeline,splitWorkScene,mergeWorkScene,moveWorkScene,reflowWorkScenes,workQuoteText,bindWorkRole } from '../../lib/workbench';
import { RolesApi } from '../../lib/roles';
import type { RoleRecord } from '../../lib/roles';
import type { WorkProject,WorkScene,WorkJob,WorkRuntime,WorkOperation,WorkQuote } from '../../lib/workbench';

const message=(error:unknown)=>error instanceof Error?error.message:'操作未完成，请先核对原任务';
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const ask=(title:string,content:string):Promise<boolean>=>new Promise(resolve=>wx.showModal({title,content,confirmText:'确认',cancelText:'取消',success:value=>resolve(value.confirm),fail:()=>resolve(false)}));
const uuid=/^[a-f0-9-]{36}$/;
type ProjectView={id:string;title:string;status:string;time:string};
type JobView={id:string;kind:string;phase:string;status:string;stage:string;progress:number;mode:string;error:string;active:boolean;retry:boolean;resume:boolean;manifest:boolean};
type MaterialView={id:string;name:string;checked:boolean};
Page({
  data:{reduceMotion:getMotionPreference(wx),authenticated:false,checking:true,loading:false,busy:false,error:configurationError(),notice:'',dirty:false,
    project:newWorkProject(),projects:[] as ProjectView[],jobs:[] as JobView[],sceneIndex:0,scene:null as WorkScene|null,
    replacementViews:[] as MaterialView[],frameViews:[] as MaterialView[],sceneNames:[] as string[],sceneFrameName:'未绑定',referenceName:'尚未选择',pane:'project',active:false,
    ratios:['9:16','16:9','1:1','3:4','4:3','21:9'],resolutions:['480p','720p','768P','1080p','2K'],ratioIndex:0,resolutionIndex:0,
    runtime:null as WorkRuntime|null,frameTaskId:'',frameTaskStatus:'',frameActive:false,
    roles:[] as {id:string;title:string}[],voiceRoles:[] as {id:string;title:string}[],roleNames:[] as string[],voiceNames:[] as string[],boundRoleNames:'未绑定',voiceName:'未选择',speechTaskId:'',speechTaskStatus:'',speechActive:false,
    preview:null as {url:string;path:string;kind:string;name:string;asset:Asset}|null,previewBusy:false,unknown:false},
  owner:'',visible:false,alive:true,epoch:0,picker:'',queryProjectId:'',assets:[] as Asset[],rawJobs:[] as WorkJob[],roleRecords:[] as RoleRecord[],
  store:new WorkbenchStore(wx,config.apiBaseUrl),poller:undefined as TaskPoller<{project:WorkProject;jobs:WorkJob[];frame?:CreativeTask;speech?:CreativeTask}>|undefined,
  unsubscribe:undefined as (()=>void)|undefined,
  api():WorkbenchApi{return new WorkbenchApi(getWorkspace());},
  onLoad(query:{projectId?:string}){
    this.queryProjectId=query.projectId&&uuid.test(query.projectId)?query.projectId:'';
    if(configurationError()){this.setData({checking:false});return;}
    this.unsubscribe=getAuth().subscribe(state=>{
      const owner=state.authenticated?state.ownerId:'';
      if(owner!==this.owner){this.epoch++;this.poller?.stop();this.owner=owner;this.assets=[];this.rawJobs=[];this.roleRecords=[];this.picker='';this.setData({project:newWorkProject(),projects:[],jobs:[],scene:null,replacementViews:[],frameViews:[],preview:null,busy:false,loading:false,dirty:false,active:false,frameActive:false,frameTaskId:'',frameTaskStatus:'',speechTaskId:'',speechTaskStatus:'',speechActive:false,roles:[],voiceRoles:[],roleNames:[],voiceNames:[],boundRoleNames:'未绑定',voiceName:'未选择',unknown:false,error:'',notice:''});}
      this.setData({authenticated:state.authenticated,checking:state.checking||!state.initialized});
      if(owner&&this.visible&&!this.data.loading)void this.load();
    });
  },
  onShow(){this.setData({reduceMotion:getMotionPreference(wx)});this.visible=true;if(this.owner&&!configurationError())void this.load();},
  onHide(){this.visible=false;this.epoch++;this.poller?.stop();this.setData({busy:false,loading:false,preview:null,previewBusy:false});},
  onUnload(){this.alive=false;this.onHide();this.unsubscribe?.();},
  current(epoch:number,owner:string):boolean{return this.alive&&this.visible&&this.epoch===epoch&&this.owner===owner&&getAuth().snapshot().authenticated&&getAuth().snapshot().ownerId===owner;},
  render(project:WorkProject,dirty?:boolean){
    const index=Math.min(this.data.sceneIndex,Math.max(0,(project.analysis?.scenes.length||1)-1)),scene=project.analysis?.scenes[index]||null;
    this.setData({project,dirty:dirty??this.data.dirty,sceneIndex:index,scene,sceneFrameName:this.assets.find(asset=>asset.id===scene?.frameId)?.name||'未绑定',sceneNames:(project.analysis?.scenes||[]).map((item,i)=>(i+1)+' · '+item.title+' · '+Math.round((item.end-item.start)*100)/100+'秒'),referenceName:this.assets.find(asset=>asset.id===project.referenceId)?.name||'尚未选择',active:workActive(project.status)||this.data.speechActive,boundRoleNames:(project.roleIds||[]).map(id=>this.roleRecords.find(role=>role.id===id)?.title||'原角色已失效').join('、')||'未绑定',voiceName:this.roleRecords.find(role=>role.id===project.speech?.roleId)?.title||(project.speech?.roleId?'原角色已失效':'未选择'),
      ratioIndex:Math.max(0,this.data.ratios.indexOf(project.settings.ratio)),resolutionIndex:Math.max(0,this.data.resolutions.indexOf(project.settings.resolution)),
      replacementViews:project.assetIds.map(id=>this.assets.find(asset=>asset.id===id&&!asset.archived)).filter((asset):asset is Asset=>!!asset).map(asset=>({id:asset.id,name:asset.name,checked:scene?.assetIds?.includes(asset.id)||false})),
      frameViews:project.frameIds.map(id=>this.assets.find(asset=>asset.id===id&&!asset.archived)).filter((asset):asset is Asset=>!!asset).map(asset=>({id:asset.id,name:asset.name+(asset.timestamp===undefined?'':' · '+asset.timestamp+'秒')+(workFrameSource(asset,project.referenceId)==='unknown'?' · 来源待核验':''),checked:scene?.frameId===asset.id}))});
  },
  local(project:WorkProject){this.store.save(this.owner,project);this.render(project,true);},
  syncJobs(jobs:WorkJob[]){this.rawJobs=jobs.filter(job=>job.projectId===this.data.project.id);this.setData({active:this.data.speechActive||workActive(this.data.project.status)||this.rawJobs.some(job=>isActiveTask(job.status)),jobs:this.rawJobs.map(job=>({id:job.id,kind:job.kind==='analysis'?'分析':'生成',phase:job.operation?.phase||'完整流程',status:statusLabel(job.status),stage:job.stage,progress:Math.round(job.progress||0),mode:modeLabel(job.mode),error:job.error||'',active:isActiveTask(job.status),retry:['failed','cancelled'].includes(job.status),resume:job.kind==='generation'&&job.mode==='live'&&job.status==='failed',manifest:job.status==='succeeded'&&!!(job.manifestUrl||job.result?.manifestUrl)}))});},
  async load(){
    if(!this.owner||this.data.loading)return;const epoch=++this.epoch,owner=this.owner;this.poller?.stop();this.setData({loading:true,error:''});
    try{
      const [projects,assets,info,jobs,roles]=await Promise.all([this.api().projects(),getWorkspace().assets(),this.api().info(),this.api().jobs(),new RolesApi(getWorkspace()).list()]);if(!this.current(epoch,owner))return;
      this.assets=assets;this.roleRecords=roles.filter(role=>!role.archived&&role.data.authorized===true);const roleViews=this.roleRecords.map(role=>({id:role.id,title:role.title})),voiceRoles=roleViews.filter(role=>!!this.roleRecords.find(record=>record.id===role.id)?.data.voice?.id);this.setData({roles:roleViews,roleNames:['请选择角色形象',...roleViews.map(role=>role.title)],voiceRoles,voiceNames:['请选择配音角色',...voiceRoles.map(role=>role.title)],projects:projects.map(item=>({id:item.id,title:item.title,status:item.status,time:shortTime(item.updatedAt)})),runtime:info});
      let project=this.store.draft(owner)||newWorkProject(info);
      const id=this.queryProjectId||project.id;
      if(id&&!this.data.dirty&&!this.picker){project=await this.api().project(id);if(!this.current(epoch,owner))return;this.store.save(owner,project);}
      if(this.queryProjectId){project=await this.api().project(this.queryProjectId);if(!this.current(epoch,owner))return;this.queryProjectId='';this.store.save(owner,project);this.setData({dirty:false});}
      if(this.picker){
        const kind=this.picker,selection=readAssetSelection(wx,owner);this.picker='';
        const original=JSON.stringify(project);
        if(kind==='reference'){
          if(selection.assetIds.length!==1||!assets.some(asset=>asset.id===selection.assetIds[0]&&!asset.archived&&asset.mime.startsWith('video/')))throw new Error('请选择一段有效参考视频');
          if(project.referenceId!==selection.assetIds[0]){project={...project,referenceId:selection.assetIds[0],frameIds:[]};delete project.analysis;delete project.result;delete project.sceneOutputs;}
        }else if(kind==='frames'){
          if(selection.assetIds.some(id=>!assets.some(asset=>asset.id===id&&!asset.archived&&asset.kind==='frame'&&Number.isFinite(asset.timestamp)&&workFrameSource(asset,project.referenceId)!=='other')))throw new Error('请选择当前视频的带时间戳关键帧，不能混入另一视频的帧');
          if(JSON.stringify(project.frameIds)!==JSON.stringify(selection.assetIds)){project={...project,frameIds:selection.assetIds};delete project.analysis;delete project.result;delete project.sceneOutputs;}
        }else project={...project,assetIds:selection.assetIds,assetRoles:selection.assetRoles,roleIds:(project.roleIds||[]).filter(id=>this.roleRecords.find(role=>role.id===id)?.data.imageIds.filter(Boolean).every(image=>selection.assetIds.includes(image!)))};
        if(JSON.stringify(project)!==original){this.store.save(owner,project);this.setData({dirty:true});}
      }
      const speechMarker=project.id?this.store.read(owner,'speech:'+project.id):undefined;this.setData({speechTaskId:speechMarker?.resultId||'',speechTaskStatus:'',speechActive:!!speechMarker?.resultId});this.render(project);this.syncJobs(jobs);
      if(project.id){const marker=this.store.read(owner,'frames:'+project.id+':'+project.referenceId);this.setData({frameTaskId:marker?.resultId||'',frameActive:!!marker?.resultId,frameTaskStatus:'',unknown:!!this.store.read(owner,'save:'+project.id)&&this.store.read(owner,'save:'+project.id)?.state!=='known'});this.watch(epoch,owner);}
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner))this.setData({loading:false});}
  },
  watch(epoch:number,owner:string){
    this.poller?.stop();const id=this.data.project.id,frameId=this.data.frameTaskId,speechId=this.data.speechTaskId;if(!id)return;
    this.poller=new TaskPoller({fetch:async()=>({project:await this.api().project(id),jobs:await this.api().jobs(),...(frameId?{frame:await getWorkspace().task(frameId)}:{}),...(speechId?{speech:await getWorkspace().task(speechId)}:{})}),currentOwner:()=>this.current(epoch,owner)?owner:'',
      value:value=>{
        if(!this.current(epoch,owner)||value.project.id!==this.data.project.id)return;
        if(!this.data.dirty){try{this.store.save(owner,value.project);this.render(value.project,false);}catch(error){this.setData({error:message(error)});}}
        if(value.speech){this.setData({speechTaskStatus:statusLabel(value.speech.status),speechActive:isActiveTask(value.speech.status)});this.assets=[...this.assets.filter(asset=>!value.speech!.outputs.some(output=>output.id===asset.id)),...value.speech.outputs];}
        this.syncJobs(value.jobs);
        if(value.frame){this.setData({frameTaskStatus:statusLabel(value.frame.status),frameActive:isActiveTask(value.frame.status)});if(value.frame.status==='succeeded'&&value.frame.assetIds[0]===this.data.project.referenceId&&value.frame.outputs.some(asset=>asset.kind==='frame')&&this.data.project.frameIds.length===0){
          const frames=value.frame.outputs.filter(asset=>asset.kind==='frame'&&Number.isFinite(asset.timestamp));this.assets=[...this.assets.filter(asset=>!frames.some(frame=>frame.id===asset.id)),...frames];
          try{this.local({...this.data.project,frameIds:frames.map(asset=>asset.id)});this.setData({notice:'真实抽帧已加入草稿，请保存项目后再分析。'});}catch(error){this.setData({error:message(error)});}
        }}
      },error:error=>{if(this.current(epoch,owner))this.setData({error:message(error)});},continue:value=>value.jobs.some(job=>job.projectId===id&&isActiveTask(job.status))||!!value.frame&&isActiveTask(value.frame.status)||!!value.speech&&isActiveTask(value.speech.status),intervalMs:3000});this.poller.start(owner);
  },
  bindRole(event:PickerEvent){
    if(this.data.busy||this.data.active||!this.owner)return;const role=this.roleRecords.find(record=>record.id===this.data.roles[Number(event.detail.value)-1]?.id);if(!role)return;
    try{this.local(bindWorkRole(this.data.project,role,this.assets));this.setData({notice:'已引用角色图片；参考录音不自动带入。'});}catch(error){this.setData({error:message(error)});}
  },
  clearRoles(){if(this.data.busy||this.data.active)return;try{this.local({...this.data.project,roleIds:[]});}catch(error){this.setData({error:message(error)});}},
  voiceRole(event:PickerEvent){if(this.data.busy||this.data.active)return;const role=this.data.voiceRoles[Number(event.detail.value)-1];if(!role)return;try{this.local({...this.data.project,speech:{enabled:true,roleId:role.id,replaceAudio:this.data.project.speech?.replaceAudio??true}});}catch(error){this.setData({error:message(error)});}},
  speechSetting(event:SwitchEvent){if(this.data.busy||this.data.active)return;const field=event.currentTarget.dataset.field;if(!['enabled','replaceAudio'].includes(field))return;const speech={enabled:false,roleId:'',replaceAudio:true,...this.data.project.speech,[field]:event.detail.value};try{if(speech.enabled&&!this.roleRecords.some(role=>role.id===speech.roleId&&role.data.voice?.id))throw new Error('请先选择已建立音色的角色');this.local({...this.data.project,speech});}catch(error){this.setData({error:message(error)});}},
  async generateSpeech(){
    if(this.data.busy||this.data.active||!this.owner)return;const epoch=this.epoch,owner=this.owner;this.setData({busy:true,error:''});this.poller?.stop();
    try{
      if(!this.data.project.speech?.enabled||!this.data.project.settings.audio)throw new Error('请开启角色配音及输出声音');
      validateWorkTimeline(this.data.project);if(!this.data.project.analysis?.scenes.some(scene=>scene.dialogue.trim()))throw new Error('请先填写各镜头实际对白');
      const project=await this.saved(epoch,owner),scope='speech:'+project.id,intent=this.store.read(owner,scope);
      if(intent){if(!intent.resultId)throw new Error('原配音提交结果未知，请先到任务中心核对');const original=await getWorkspace().task(intent.resultId);if(!this.current(epoch,owner))return;if(isActiveTask(original.status))throw new Error('原配音仍在进行，请等待或到任务中心停止');}
      const quote=await this.api().speechQuote(project.id);if(!this.current(epoch,owner))return;if(!validQuote(quote))throw new Error('配音报价不完整，请重新查询');if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('积分不足');
      const pricing=quote.enabled?'预计 '+quote.credits+' 积分。':'未启用积分扣费，声音服务调用仍可能产生费用。';
      if(!await ask('确认分镜配音',(intent?'将明确开启新一次配音核对。\n':'')+this.data.voiceName+' · 中文 · 仅各镜对白\n'+pricing+'\n配音将写入此项目；之后另行确认合成。')||!this.current(epoch,owner))return;
      if(intent)this.store.clear(owner,scope);const task=await this.store.mutate(owner,scope,()=>{if(!this.current(epoch,owner))throw new Error('页面或账号已改变');return this.api().speech(project.id,quote);});
      if(this.current(epoch,owner))this.setData({speechTaskId:task.id,speechTaskStatus:statusLabel(task.status),speechActive:isActiveTask(task.status),notice:'配音任务已提交，完成后可试听各镜音轨；合成需要另行确认。'});
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner)){this.setData({busy:false});this.watch(epoch,owner);}}
  },
  speechTask(){if(this.data.speechTaskId)wx.navigateTo({url:'/pages/task-detail/task-detail?id='+this.data.speechTaskId});},
  roles(){wx.navigateTo({url:'/pages/roles/roles'});},
  changePane(event:TapEvent){this.setData({pane:event.currentTarget.dataset.pane});},
  change(event:InputEvent){if(this.data.busy||this.data.active)return;const field=event.currentTarget.dataset.field;if(!['title','instruction'].includes(field))return;try{this.local({...this.data.project,[field]:event.detail.value});}catch(error){this.setData({error:message(error)});}},
  setting(event:InputEvent|PickerEvent|SwitchEvent){
    if(this.data.busy||this.data.active)return;const field=event.currentTarget.dataset.field;if(!['ratio','resolution','duration','audio'].includes(field))return;
    const raw=event.detail.value,value=field==='ratio'?this.data.ratios[Number(raw)]:field==='resolution'?this.data.resolutions[Number(raw)]:field==='duration'?Number(raw):raw;
    try{this.local({...this.data.project,settings:{...this.data.project.settings,[field]:value}});}catch(error){this.setData({error:message(error)});}
  },
  option(event:SwitchEvent&TapEvent){const field=event.currentTarget.dataset.field;if(this.data.busy||this.data.active||!['preserveCamera','preserveMotion','preserveDialogue','removeText'].includes(field))return;try{this.local({...this.data.project,options:{...this.data.project.options,[field]:event.detail.value}});}catch(error){this.setData({error:message(error)});}},
  select(event:TapEvent){
    if(this.data.busy||this.data.active||this.data.frameActive)return;const kind=event.currentTarget.dataset.kind,project=this.data.project;
    try{this.store.save(this.owner,project);writeAssetSelection(wx,this.owner,{assetIds:kind==='reference'?(project.referenceId?[project.referenceId]:[]):kind==='frames'?project.frameIds:project.assetIds,assetRoles:project.assetRoles||{}});this.picker=kind;wx.navigateTo({url:'/pages/assets/picker?select=1'});}catch(error){this.setData({error:message(error)});}
  },
  async openProject(event:TapEvent){
    const id=event.currentTarget.dataset.id;if(!uuid.test(id||'')||this.data.busy)return;
    if(this.data.dirty&&!await ask('切换项目','当前未保存的草稿将被选中的服务端项目替换，是否继续？'))return;
    this.queryProjectId=id;this.setData({dirty:false});void this.load();
  },
  async newProject(){
    if(this.data.busy||!this.owner)return;const epoch=this.epoch,owner=this.owner;
    if(!await ask('新建分镜项目','当前草稿会被空白稿替换，已提交任务仍保留。未知请求请先核对项目与任务列表。')||!this.current(epoch,owner))return;
    try{this.poller?.stop();this.epoch++;this.store.clear(owner,'create');this.queryProjectId='';this.store.save(owner,newWorkProject(this.data.runtime||undefined));this.render(newWorkProject(this.data.runtime||undefined),true);this.setData({jobs:[],frameTaskId:'',frameTaskStatus:'',frameActive:false,speechTaskId:'',speechTaskStatus:'',speechActive:false,sceneIndex:0,notice:'',error:'',unknown:false});}catch(error){this.setData({error:message(error)});}
  },
  async saved(epoch:number,owner:string):Promise<WorkProject>{
    validateWorkInputs(this.data.project,this.assets);const snapshot=copy(this.data.project);
    const project=snapshot.id?await this.api().save(snapshot):await this.store.mutate(owner,'create',()=>this.api().create(snapshot));
    if(!this.current(epoch,owner))throw new Error('页面或身份已改变，请先核对项目列表');
    this.store.save(owner,project);this.render(project,false);return project;
  },
  async saveProject(){if(this.data.busy||!this.owner||this.data.active)return;const epoch=this.epoch,owner=this.owner;this.setData({busy:true,error:''});try{await this.saved(epoch,owner);if(this.current(epoch,owner)){this.setData({notice:'项目已保存。'});this.watch(epoch,owner);}}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({busy:false});}},
  sceneSelect(event:PickerEvent){if(this.data.busy)return;const index=Number(event.detail.value);this.setData({sceneIndex:index});this.render(this.data.project);},
  summary(event:InputEvent){if(!this.data.project.analysis||this.data.busy||this.data.active)return;try{this.local({...this.data.project,analysis:{...this.data.project.analysis,summary:event.detail.value}});}catch(error){this.setData({error:message(error)});}},
  editScene(event:InputEvent){
    if(this.data.busy||this.data.active||!this.data.project.analysis)return;const field=event.currentTarget.dataset.field;
    if(!['title','description','dialogue','camera','replacementPrompt','shotSize','action','expression','props','sound','marketingRole','sourceStart','sourceEnd','start','end'].includes(field))return;
    const value=['start','end','sourceStart','sourceEnd'].includes(field)?Number(event.detail.value):event.detail.value;
    const scenes=this.data.project.analysis.scenes.map((scene,index)=>index===this.data.sceneIndex?{...scene,[field]:value}:scene);
    try{this.local({...this.data.project,analysis:{...this.data.project.analysis,scenes}});}catch(error){this.setData({error:message(error)});}
  },
  bindScene(event:CheckboxEvent){if(this.data.busy||this.data.active||!this.data.project.analysis)return;const ids=event.detail.value;if(ids.some(id=>!this.data.project.assetIds.includes(id)))return;const scenes=this.data.project.analysis.scenes.map((scene,index)=>index===this.data.sceneIndex?{...scene,assetIds:ids}:scene);try{this.local({...this.data.project,analysis:{...this.data.project.analysis,scenes}});}catch(error){this.setData({error:message(error)});}},
  frameScene(event:PickerEvent){if(this.data.busy||this.data.active)return;const frame=this.data.frameViews[Number(event.detail.value)];if(!frame||!this.data.scene)return;const value={...this.data.scene,frameId:frame.id};this.replaceScene(value);},
  replaceScene(scene:WorkScene){if(!this.data.project.analysis)return;const scenes=this.data.project.analysis.scenes.map((value,index)=>index===this.data.sceneIndex?scene:value);try{this.local({...this.data.project,analysis:{...this.data.project.analysis,scenes}});}catch(error){this.setData({error:message(error)});}},
  sceneAction(event:TapEvent){
    if(this.data.busy||this.data.active||!this.data.project.analysis)return;const action=event.currentTarget.dataset.action,index=this.data.sceneIndex,scenes=this.data.project.analysis.scenes;
    try{let next=action==='split'?splitWorkScene(scenes,index):action==='merge'?mergeWorkScene(scenes,index):action==='up'?moveWorkScene(scenes,index,-1):action==='down'?moveWorkScene(scenes,index,1):action==='fit'?reflowWorkScenes(scenes,this.data.project.settings.duration):scenes;
      if(action==='delete'){if(scenes.length<=1)throw new Error('至少保留一镜');next=reflowWorkScenes(scenes.filter((_,i)=>i!==index),this.data.project.settings.duration);}
      if(action==='add'){if(scenes.length>=60)throw new Error('最多60镜');next=copy(scenes);next.splice(index+1,0,{id:'scene-'+Date.now()+'-'+Math.random().toString(36).slice(2,8),start:0,end:1,sourceStart:0,sourceEnd:1,title:'新镜头',description:'',dialogue:'',camera:'',replacementPrompt:'',assetIds:[]});next=reflowWorkScenes(next,this.data.project.settings.duration);}
      this.local({...this.data.project,analysis:{...this.data.project.analysis,scenes:next}});this.setData({notice:'分镜已修改，请核对对白、来源区间和时长后保存。'});
    }catch(error){this.setData({error:message(error)});}
  },
  async run(event:TapEvent){
    if(this.data.busy||this.data.active||this.data.frameActive||!this.owner)return;const kind=event.currentTarget.dataset.kind==='analysis'?'analysis':'generation',phase=event.currentTarget.dataset.phase;
    const operation:WorkOperation|undefined=kind==='generation'?{phase:(phase||'all') as WorkOperation['phase'],...(event.currentTarget.dataset.scene==='1'&&this.data.scene?{sceneId:this.data.scene.id}:{})}:undefined;
    const epoch=this.epoch,owner=this.owner;this.setData({busy:true,error:''});this.poller?.stop();
    try{
      if(kind==='generation')validateWorkTimeline(this.data.project);const project=await this.saved(epoch,owner);if(!this.current(epoch,owner))return;
      const scope=project.id+':'+kind+':'+(operation?.phase||'')+':'+(operation?.sceneId||''),intent=this.store.read(owner,scope);
      if(intent&&intent.state!=='known')throw new Error('此步骤上次结果未知，请先核对任务记录，不会重复提交');
      const quote=await this.api().quote(project.id,kind,operation);if(!this.current(epoch,owner))return;
      const pricing=workQuoteText(quote);
      const target=operation?.sceneId?'仅镜头「'+(project.analysis?.scenes.find(scene=>scene.id===operation.sceneId)?.title||operation.sceneId)+'」 · ':'';
      if(!await ask(kind==='analysis'?'确认分析参考视频':'确认执行分镜阶段',(intent?'此阶段已有历史任务，本次将新建一次执行。\n':'')+target+(operation?.phase||'视频分析')+' · '+project.settings.duration+'秒 · '+project.settings.ratio+' · '+project.settings.resolution+'\n'+pricing)||!this.current(epoch,owner))return;
      if(intent)this.store.clear(owner,scope);
      await this.store.mutate(owner,scope,()=>{if(!this.current(epoch,owner))return Promise.reject(new Error('身份或页面已改变'));return this.api().start(project.id,kind,quote,operation);});
      if(this.current(epoch,owner)){this.setData({pane:'tasks',dirty:false,notice:'任务已创建；只读查询，不会自动重提。'});this.watch(epoch,owner);}
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner)){this.setData({busy:false});this.watch(epoch,owner);}}
  },
  async extractFrames(){
    if(this.data.busy||this.data.active||this.data.frameActive||!this.owner)return;const epoch=this.epoch,owner=this.owner;this.setData({busy:true,error:''});
    try{
      const project=await this.saved(epoch,owner),scope='frames:'+project.id+':'+project.referenceId,old=this.store.read(owner,scope);
      if(old){if(old.resultId){this.setData({frameTaskId:old.resultId});this.watch(epoch,owner);return;}throw new Error('抽帧结果未知，请先到任务中心核对');}
      const input={tool:'frames' as const,prompt:'真实抽帧用于视频分镜分析',assetIds:[project.referenceId!],settings:{mode:'samples',count:6,maxFrames:30,contactSheet:false}};
      const quote=await getWorkspace().quote(input);if(!this.current(epoch,owner))return;if(!validQuote(quote))throw new Error('抽帧报价无法确认');
      if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('可用积分不足');
      if(!await ask('提取真实关键帧','对已选视频执行本机抽帧，最多6张供分析；不伪造画面。\n'+(quote.enabled?'预计 '+quote.credits+' 积分。':'当前未启用积分扣费。'))||!this.current(epoch,owner))return;
      const task=await this.store.mutate(owner,scope,()=>getWorkspace().generate({...input,quoteFingerprint:quote.fingerprint}));
      if(this.current(epoch,owner)){this.setData({frameTaskId:task.id,frameActive:isActiveTask(task.status),notice:'抽帧任务已创建，请等待真实帧回传。'});this.watch(epoch,owner);}
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner))this.setData({busy:false});}
  },
  async jobAction(event:TapEvent){
    const id=event.currentTarget.dataset.id,action=event.currentTarget.dataset.action as 'cancel'|'retry'|'resume';if(this.data.busy||!this.owner||!uuid.test(id||'')||!['cancel','retry','resume'].includes(action))return;
    const epoch=this.epoch,owner=this.owner,job=this.rawJobs.find(item=>item.id===id);if(!job)return;this.setData({busy:true,error:''});this.poller?.stop();
    try{
      const scope='job:'+id+':'+action,existing=this.store.read(owner,scope);if(existing&&existing.state!=='known')throw new Error('此操作结果未知，请先只读刷新核对');
      const quote:WorkQuote|undefined=action==='cancel'?undefined:await this.api().jobQuote(id,action);if(!this.current(epoch,owner))return;
      if(!await ask(action==='cancel'?'停止当前等待':action==='retry'?'重新执行原任务':'恢复原任务',(existing?'已有同类操作历史，本次会再次明确执行。\n':'')+(action==='cancel'?'已提交的远端任务可能继续执行并收费。':workQuoteText(quote!)+(quote!.requiresNewSubmissions?'\n确认后允许补交原任务剩余步骤，可能有新费用。':'\n只继续核对原上游任务与本地产物。')))||!this.current(epoch,owner))return;
      if(existing)this.store.clear(owner,scope);
      await this.store.mutate(owner,scope,()=>this.api().action(id,action,quote));
      if(this.current(epoch,owner)){this.setData({notice:'操作已收到，请核对原任务进度。未保存的本机稿仍保留。'});this.watch(epoch,owner);}
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner)){this.setData({busy:false});this.watch(epoch,owner);}}
  },
  async preview(event:TapEvent){
    const kind=event.currentTarget.dataset.kind,sceneId=this.data.scene?.id,output=sceneId?this.data.project.sceneOutputs?.[sceneId]:undefined;
    const url=kind==='final'?this.data.project.result?.videoUrl:kind==='image'?output?.imageUrl:output?.videoUrl;
    if(!url||this.data.previewBusy)return;const epoch=this.epoch,owner=this.owner;this.setData({previewBusy:true,error:''});
    try{const id=/[a-f0-9-]{36}/.exec(url)?.[0];if(!id)throw new Error('作品地址无效');const asset:Asset={id,kind:'reference',name:kind==='final'?'分镜成片':kind==='image'?'当前分镜图':'当前分镜视频',url,mime:kind==='image'?'image/png':'video/mp4',size:0,createdAt:''},path=await getWorkspace().media(asset);if(!this.current(epoch,owner))return;this.setData({preview:{url,path,kind:kind==='image'?'image':'video',name:asset.name,asset}});if(kind==='image')wx.previewImage({urls:[path],current:path});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({previewBusy:false});}
  },
  async savePreview(){if(!this.data.preview)return;const epoch=this.epoch,owner=this.owner;try{await getWorkspace().saveToAlbum(this.data.preview.asset);if(this.current(epoch,owner))wx.showToast({title:'已保存',icon:'success'});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}},
  closePreview(){this.setData({preview:null});},
  async manifest(event:TapEvent){
    const id=event.currentTarget.dataset.id,job=this.rawJobs.find(item=>item.id===id);if(!job||!uuid.test(id)||job.status!=='succeeded')return;const epoch=this.epoch,owner=this.owner;
    try{if(!wx.shareFileMessage)throw new Error('当前微信环境不支持导出文件，请使用已支持的手机微信');const filePath=await getWorkspace().media({id,kind:'reference',name:'分镜清单.json',url:'/api/jobs/'+id+'/manifest',mime:'application/json',size:0,createdAt:''});if(!this.current(epoch,owner))return;wx.shareFileMessage({filePath,fileName:'云枢视频-分镜清单.json',fail:()=>{if(this.current(epoch,owner))this.setData({error:'文件导出未完成'});}});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
  },
  login(){wx.navigateTo({url:'/pages/login/login'});},
  tasks(){wx.switchTab({url:'/pages/tasks/tasks'});},
});
