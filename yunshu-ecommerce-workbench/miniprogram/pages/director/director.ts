import { getMotionPreference } from '../../lib/motion';
import { RolesApi } from '../../lib/roles';
import type { RoleRecord } from '../../lib/roles';
import { addRoleBinding,retainedRoleBindings,validateRoleBindings } from '../../lib/role-references';
import type { Asset, CreativeTask, ModelDescriptor } from '../../lib/business';
import { config } from '../../config';
import { configurationError, getAuth, getWorkspace } from '../../lib/runtime';
import { readAssetSelection, writeAssetSelection } from '../../lib/asset-selection';
import { loadCreation,materialRole,materialType,saveCreation } from '../../lib/creation';
import { applyDirectorCreation } from '../../lib/creation-handoff';
import { TaskPoller, isActiveTask, modeLabel, statusLabel } from '../../lib/task-poller';
import { DIRECTOR_SKILLS, DirectorStore, acceptDirectorPlan, blankDirector, changeDirector, confirmDirectorPlan, directorBinding, directorInput, directorModel, directorRenderIssue, directorQuoteText, directorVideoInput, editDirectorPlan, setDirectorSupportingAssets, validateDirectorPlan } from '../../lib/director';
import type { DirectorDraft, DirectorPhase } from '../../lib/director';

const message=(error:unknown)=>error instanceof Error?error.message:'暂时无法完成，请稍后核对';
const confirm=(title:string,content:string):Promise<boolean>=>new Promise(resolve=>wx.showModal({title,content,confirmText:'确认',cancelText:'取消',success:value=>resolve(value.confirm),fail:()=>resolve(false)}));
const roleLabels:Record<string,string>={product:'商品',person:'人物',background:'背景',reference:'参考',audio:'声音'};
type MaterialView={id:string;name:string;role:string;kind:string};
type TaskView={id:string;phase:DirectorPhase;title:string;status:string;mode:string;stage:string;progress:number;error:string;active:boolean};
type WatchedTask={phase:DirectorPhase;task:CreativeTask};

Page({
  data:{reduceMotion:getMotionPreference(wx),authenticated:false,checking:true,loading:false,busy:false,error:configurationError(),notice:'',draft:blankDirector(),
    skills:['通用编导（未选策略）',...DIRECTOR_SKILLS.map(skill=>skill.category+' · '+skill.name)],skillIndex:0,
    models:[] as ModelDescriptor[],modelNames:[] as string[],modelIndex:0,modelName:'选择出片模型',modelState:'',referenceHint:'',renderIssue:'',referenceMode:'',
    ratios:[] as string[],ratioIndex:0,resolutions:[] as string[],resolutionIndex:0,durations:[] as number[],durationLabels:[] as string[],durationIndex:0,
    languages:['无文案','中文','英文','泰国','马来西亚','巴西','不限'],languageIndex:1,
    roles:[] as {id:string;title:string}[],roleNames:[] as string[],boundRoleNames:'未绑定',materials:[] as MaterialView[],sceneViews:[] as {index:number;durationLabel:string;materials:(MaterialView&{checked:boolean})[];supporting:(MaterialView&{checked:boolean;disabled:boolean})[]}[],
    planningState:'',planningTaskId:'',videoState:'',videoTaskId:'',tasks:[] as TaskView[],activeTask:false,locked:false,
    preview:null as {kind:string;path:string;name:string}|null,previewLoading:false},
  allRoles:[] as RoleRecord[],owner:'',alive:true,visible:false,epoch:0,pickerExpected:false,queryTaskId:'',allAssets:[] as Asset[],
  store:new DirectorStore(wx,config.apiBaseUrl),
  poller:undefined as TaskPoller<WatchedTask[]>|undefined,unsubscribe:undefined as (()=>void)|undefined,
  onLoad(query:{taskId?:string}){
    this.queryTaskId=query.taskId||'';
    if(this.queryTaskId&&!/^[a-f0-9-]{36}$/.test(this.queryTaskId)){this.queryTaskId='';this.setData({error:'任务编号无效，请从任务中心重新打开'});}
    if(configurationError()){this.setData({checking:false});return;}
    this.unsubscribe=getAuth().subscribe(state=>{
      const owner=state.authenticated?state.ownerId:'';
      if(owner!==this.owner){
        this.epoch++;this.poller?.stop();this.owner=owner;this.allAssets=[];this.allRoles=[];this.pickerExpected=false;
        this.setData({draft:blankDirector(),roles:[],roleNames:[],boundRoleNames:'未绑定',materials:[],sceneViews:[],models:[],modelNames:[],tasks:[],planningState:'',planningTaskId:'',videoState:'',videoTaskId:'',preview:null,previewLoading:false,busy:false,loading:false,activeTask:false,locked:false,notice:''});
        if(owner){try{this.render(this.store.load(owner));}catch(error){this.setData({error:message(error)});}if(this.visible)void this.load();}
      }
      this.setData({authenticated:state.authenticated,checking:state.checking||!state.initialized});
    });
  },
  onShow(){this.setData({reduceMotion:getMotionPreference(wx)});this.visible=true;if(this.owner&&!configurationError())void this.load();},
  onHide(){this.visible=false;this.epoch++;this.poller?.stop();this.setData({busy:false,loading:false,preview:null,previewLoading:false});},
  onUnload(){this.alive=false;this.onHide();this.unsubscribe?.();},
  current(epoch:number,owner:string):boolean{return this.alive&&this.visible&&epoch===this.epoch&&owner===this.owner&&getAuth().snapshot().authenticated&&getAuth().snapshot().ownerId===owner;},
  render(draft:DirectorDraft){
    const planning=this.owner?this.store.read(this.owner,'planning'):undefined,video=this.owner?this.store.read(this.owner,'video'):undefined;
    const models=this.data.models,model=models.find(item=>item.id===draft.modelId),caps=model?.capabilities;
    const staged=model?.protocol==='ycapi'?caps?.staged:undefined,durations=staged?Array.from({length:staged.maxTargetDuration-staged.minSegmentDuration+1},(_,index)=>staged.minSegmentDuration+index):caps?.durations||[];
    const materials=draft.assetIds.map(id=>this.allAssets.find(asset=>asset.id===id&&!asset.archived)).filter((asset):asset is Asset=>!!asset).map(asset=>({id:asset.id,name:asset.name,role:roleLabels[materialRole(asset,draft.assetRoles)],kind:materialType(asset)}));
    this.setData({draft,boundRoleNames:(draft.roleIds||[]).map(id=>this.allRoles.find(role=>role.id===id)?.title||'原角色已失效').join('、')||'未绑定',materials,skillIndex:Math.max(0,DIRECTOR_SKILLS.findIndex(skill=>skill.id===draft.skill)+1),modelIndex:Math.max(0,models.findIndex(item=>item.id===draft.modelId)),modelName:model?.name||(draft.modelId?'原出片模型暂不可用':'请选择出片模型'),modelState:model?.executionMode==='mock'?'本地模拟':model?.executionMode==='live'?'已连接':'暂不可用',
      ratios:caps?.ratios||[],ratioIndex:Math.max(0,(caps?.ratios||[]).indexOf(draft.ratio)),resolutions:caps?.resolutions||[],resolutionIndex:Math.max(0,(caps?.resolutions||[]).indexOf(draft.resolution)),durations,durationLabels:durations.map(value=>value+'秒'),durationIndex:Math.max(0,durations.indexOf(draft.duration)),languageIndex:Math.max(0,this.data.languages.indexOf(draft.language)),
      renderIssue:draft.plan?directorRenderIssue(draft,model,this.allAssets):'',referenceMode:draft.providerParams?.mode==='reference'?'参考模式（保留全部素材）':'',
      referenceHint:draft.requireModelSelection?'原跨端稿未指定模型，原设置已保留；请选择并应用视频模型后出片。':caps?'此模型出片最多使用'+caps.maxImages+'张图片、'+caps.maxVideos+'段视频、'+caps.maxAudio+'段音频。':'原稿参数已保留，请明确选择支持当前目标的出片模型。',
      sceneViews:(draft.plan?.scenes||[]).map((scene,index)=>({index,durationLabel:Math.round((scene.end-scene.start)*1000)/1000+'秒',materials:materials.map(asset=>({...asset,checked:scene.assetIds?.includes(asset.id)||false})),supporting:materials.filter(asset=>asset.kind==='image'&&scene.assetIds?.includes(asset.id)).map(asset=>({...asset,checked:scene.supportingAssetIds?.includes(asset.id)||false,disabled:(draft.plan?.subjects||[]).some(subject=>scene.subjectIds?.includes(subject.id)&&subject.assetIds.includes(asset.id))}))})),
      planningState:planning?.state||'',planningTaskId:planning?.taskId||'',videoState:video?.state||'',videoTaskId:video?.taskId||'',
      locked:this.data.busy||this.data.loading||this.data.activeTask||planning?.state==='unknown'||planning?.state==='submitting'||video?.state==='unknown'||video?.state==='submitting'});
  },
  save(draft:DirectorDraft){this.store.save(this.owner,draft);this.render(draft);},
  async load(){
    if(!this.owner||this.data.loading)return;
    this.poller?.stop();const epoch=++this.epoch,owner=this.owner;this.setData({loading:true,error:''});
    try{
      const [catalog,assets,roles]=await Promise.all([getWorkspace().models(),getWorkspace().assets(),new RolesApi(getWorkspace()).list()]);if(!this.current(epoch,owner))return;
      this.allAssets=assets;this.allRoles=roles;const choices=roles.filter(role=>!role.archived&&role.data.authorized===true);this.setData({roles:choices.map(role=>({id:role.id,title:role.title})),roleNames:['请选择角色形象',...choices.map(role=>role.title)]});const models=[...catalog.videos].sort((a,b)=>({live:0,mock:1,unavailable:2}[a.executionMode]-{live:0,mock:1,unavailable:2}[b.executionMode]));
      this.setData({models,modelNames:models.map(model=>model.name+(model.executionMode==='mock'?' · 模拟':model.executionMode==='unavailable'?' · 不可用':''))});
      let draft=this.store.load(owner);
      if(this.pickerExpected){const selection=readAssetSelection(wx,owner);draft=changeDirector(draft,{assetIds:selection.assetIds,assetRoles:selection.assetRoles,roleIds:retainedRoleBindings(draft.roleIds||[],selection.assetIds,this.allRoles)});this.pickerExpected=false;}
      if(this.queryTaskId){
        const id=this.queryTaskId,task=await getWorkspace().task(id);if(!this.current(epoch,owner))return;
        if(task.id!==id||!['director','video'].includes(task.tool)||isActiveTask(task.status)||task.tool==='director'&&(task.status!=='succeeded'||task.mode!=='live'))throw new Error(task.mode==='mock'?'模拟编导任务没有可恢复的结构化导演稿。':'此任务尚无可恢复的导演稿');
        const settings=task.settings;
        draft={...blankDirector(),prompt:task.prompt,skill:typeof task.skill==='string'?(DIRECTOR_SKILLS.find(skill=>skill.id===task.skill||skill.name===task.skill)?.id||task.skill):'',assetIds:[...task.assetIds],roleIds:[...((task as CreativeTask&{roleIds?:string[]}).roleIds||[])],assetRoles:{...task.assetRoles},modelId:typeof settings.modelId==='string'?settings.modelId:'',ratio:typeof settings.ratio==='string'?settings.ratio:'9:16',resolution:typeof settings.resolution==='string'?settings.resolution:'480p',duration:typeof settings.targetDuration==='number'?settings.targetDuration:typeof settings.duration==='number'?settings.duration:25,...(settings.providerParams&&typeof settings.providerParams==='object'&&!Array.isArray(settings.providerParams)?{providerParams:{...settings.providerParams as Record<string,unknown>},parameterModelId:typeof settings.modelId==='string'?settings.modelId:''}:{}),...(typeof settings.duration==='number'?{generationDuration:settings.duration}:{}),language:typeof settings.language==='string'?settings.language:'中文',audio:settings.audio!==false};
        if(task.tool==='director')draft=acceptDirectorPlan(draft,task,assets);
        else {const plan=validateDirectorPlan(task.directorPlan||task.metadata?.directorPlan,draft,assets);draft={...draft,plan,binding:directorBinding(draft),appliedTaskId:task.id};}
        this.queryTaskId='';this.setData({notice:'已恢复原任务的素材与导演稿。请编辑核对，再确认后出片。'});
      }
      // Historical targets and edited plans are authoritative. A catalog refresh
      // may remove a model or capability, but cannot silently rewrite this draft.
      if(!draft.modelId&&!draft.plan&&!draft.requireModelSelection){const model=models.find(item=>item.executionMode!=='unavailable')||models[0];if(model)draft=directorModel(draft,model);}
      this.save(draft);this.watch(epoch,owner);
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner)){this.setData({loading:false});this.render(this.data.draft);}}
  },
  watch(epoch:number,owner:string){
    this.poller?.stop();const watched=(['planning','video'] as DirectorPhase[]).map(phase=>({phase,id:this.store.read(owner,phase)?.taskId})).filter((item):item is {phase:DirectorPhase;id:string}=>!!item.id);
    if(!watched.length)return;
    this.poller=new TaskPoller<WatchedTask[]>({fetch:()=>Promise.all(watched.map(async item=>({phase:item.phase,task:await getWorkspace().task(item.id)}))),currentOwner:()=>this.current(epoch,owner)?owner:'',
      value:items=>{
        if(!this.current(epoch,owner))return;
        let draft=this.data.draft;const tasks:TaskView[]=[];
        for(const {phase,task} of items){
          if(task.id!==watched.find(item=>item.phase===phase)?.id||task.tool!==(phase==='planning'?'director':'video')){this.setData({error:'任务归属无法确认，请从任务中心重新打开'});continue;}
          tasks.push({id:task.id,phase,title:phase==='planning'?'编导任务':'出片任务',status:statusLabel(task.status),mode:modeLabel(task.mode),stage:task.stage,progress:Math.max(0,Math.min(100,Math.round(task.progress||0))),error:task.error||'',active:isActiveTask(task.status)});
          const intent=this.store.read(owner,phase);
          if(phase==='planning'&&task.status==='succeeded'&&!draft.plan&&draft.appliedTaskId!==task.id&&intent?.signature===directorBinding(draft)){
            if(task.mode==='mock')this.setData({notice:'模拟任务未调用AI，没有识别素材或生成导演稿。接通真实编导服务后可重新编导；不会把示例说明当作脚本。'});
            else try{const received=acceptDirectorPlan(draft,task,this.allAssets);this.store.save(owner,received);draft=received;}catch(error){this.setData({error:message(error)});}
          }
        }
        this.setData({tasks,activeTask:tasks.some(task=>task.active)});this.render(draft);
      },error:error=>{if(this.current(epoch,owner))this.setData({error:message(error)});},continue:items=>items.some(item=>isActiveTask(item.task.status)),intervalMs:3000});
    this.poller.start(owner);
  },
  refresh(){if(!this.data.busy&&!this.data.loading)void this.load();},
  change(patch:Partial<DirectorDraft>){
    if(this.data.locked||this.data.loading||!this.owner)return;
    try{const previous=this.data.draft,model=this.data.models.find(item=>item.id===(patch.modelId||previous.modelId));let next=changeDirector(previous,patch);if(model&&['ratio','resolution','duration','audio'].some(key=>Object.prototype.hasOwnProperty.call(patch,key)))next=directorModel(next,model);this.save(next);this.setData({error:'',notice:previous.plan&&!next.plan?'素材、创作要求或目标已改变，旧导演稿已失效，请重新编导。':previous.plan&&patch.modelId?'已保留原导演稿、原目标及全部素材；请核对模型兼容性，不会重新编导。':this.data.notice});}catch(error){this.setData({error:message(error)});}
  },
  changePrompt(event:InputEvent){this.change({prompt:event.detail.value});},
  changeSkill(event:PickerEvent){const skill=DIRECTOR_SKILLS[Number(event.detail.value)-1];if(Number(event.detail.value)===0)this.change({skill:''});else if(skill)this.change({skill:skill.id});},
  changeModel(event:PickerEvent){const model=this.data.models[Number(event.detail.value)];if(model)this.change(directorModel(this.data.draft,model));},
  applySelectedModel(){const model=this.data.models[this.data.modelIndex];if(model)this.change(directorModel(this.data.draft,model));},
  changeRatio(event:PickerEvent){const ratio=this.data.ratios[Number(event.detail.value)];if(ratio)this.change({ratio});},
  changeResolution(event:PickerEvent){const resolution=this.data.resolutions[Number(event.detail.value)];if(resolution)this.change({resolution});},
  changeDuration(event:PickerEvent){const duration=this.data.durations[Number(event.detail.value)];if(duration)this.change({duration});},
  changeLanguage(event:PickerEvent){const language=this.data.languages[Number(event.detail.value)];if(language)this.change({language});},
  changeAudio(event:SwitchEvent){this.change({audio:event.detail.value});},
  useCurrentModel(){const model=this.data.models[this.data.modelIndex];if(model&&model.executionMode!=='unavailable')this.change(directorModel(this.data.draft,model));},
  chooseRole(event:PickerEvent){if(this.data.locked||this.data.loading)return;const role=this.data.roles[Number(event.detail.value)-1];if(role)try{this.change(addRoleBinding(this.data.draft,role.id,this.allRoles,this.allAssets,50));}catch(error){this.setData({error:message(error)});}},
  clearRoles(){this.change({roleIds:[]});},
  selectMaterials(){if(this.data.locked||this.data.loading||!this.owner)return;try{writeAssetSelection(wx,this.owner,{assetIds:this.data.draft.assetIds,assetRoles:this.data.draft.assetRoles});this.pickerExpected=true;wx.navigateTo({url:'/pages/assets/picker?select=1'});}catch(error){this.setData({error:message(error)});}},
  removeMaterial(event:TapEvent){const id=event.currentTarget.dataset.id,assetRoles={...this.data.draft.assetRoles};delete assetRoles[id];const assetIds=this.data.draft.assetIds.filter(value=>value!==id);this.change({assetIds,assetRoles,roleIds:retainedRoleBindings(this.data.draft.roleIds||[],assetIds,this.allRoles)});},
  async preview(event:TapEvent){
    if(this.data.previewLoading)return;const asset=this.allAssets.find(item=>item.id===event.currentTarget.dataset.id&&!item.archived);if(!asset)return;
    const epoch=this.epoch,owner=this.owner;this.setData({previewLoading:true,error:''});
    try{const path=await getWorkspace().media(asset);if(!this.current(epoch,owner))return;if(materialType(asset)==='image')wx.previewImage({urls:[path],current:path});else this.setData({preview:{kind:materialType(asset),path,name:asset.name}});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({previewLoading:false});}
  },
  closePreview(){this.setData({preview:null});},
  editPlan(event:InputEvent){
    if(this.data.locked||!this.data.draft.plan)return;const field=event.currentTarget.dataset.field;if(!['title','summary'].includes(field))return;
    try{this.save(editDirectorPlan(this.data.draft,{...this.data.draft.plan,[field]:event.detail.value}));}catch(error){this.setData({error:message(error)});}
  },
  editScene(event:InputEvent){
    if(this.data.locked||!this.data.draft.plan)return;const index=Number(event.currentTarget.dataset.index),field=event.currentTarget.dataset.field;
    if(!Number.isInteger(index)||!this.data.draft.plan.scenes[index]||!['start','end','title','description','dialogue','camera','prompt'].includes(field))return;
    const value=field==='start'||field==='end'?Number(event.detail.value):event.detail.value;
    const scenes=this.data.draft.plan.scenes.map((scene,i)=>i===index?{...scene,[field]:value}:scene);
    try{this.save(editDirectorPlan(this.data.draft,{...this.data.draft.plan,scenes}));}catch(error){this.setData({error:message(error)});}
  },
  bindScene(event:CheckboxEvent&TapEvent){
    if(this.data.locked||!this.data.draft.plan)return;const index=Number(event.currentTarget.dataset.index);
    if(!Number.isInteger(index)||!this.data.draft.plan.scenes[index]||event.detail.value.some(id=>!this.data.draft.assetIds.includes(id)))return;
    const scenes=this.data.draft.plan.scenes.map((scene,i)=>i===index?{...scene,assetIds:[...event.detail.value],...(scene.supportingAssetIds?{supportingAssetIds:scene.supportingAssetIds.filter(id=>event.detail.value.includes(id))}:{})}:scene);
    try{this.save(editDirectorPlan(this.data.draft,{...this.data.draft.plan,scenes}));}catch(error){this.setData({error:message(error)});}
  },
  bindSupporting(event:CheckboxEvent&TapEvent){
    if(this.data.locked||!this.data.draft.plan)return;try{this.save(setDirectorSupportingAssets(this.data.draft,Number(event.currentTarget.dataset.index),event.detail.value,this.allAssets));this.setData({error:'',notice:'辅助图片只提供造型、色彩或环境参考，不新增人物、镜头或台词；请核对后重新确认当前稿。'});}catch(error){this.setData({error:message(error)});}
  },
  splitScene(event:TapEvent){
    const plan=this.data.draft.plan,index=Number(event.currentTarget.dataset.index);if(this.data.locked||!plan||!plan.scenes[index]||plan.scenes.length>=48)return;
    const scene=plan.scenes[index],middle=Math.round((scene.start+scene.end)*500)/1000;
    if(middle-scene.start<1/30||scene.end-middle<1/30){this.setData({error:'此镜头太短，无法继续拆分'});return;}
    const scenes=[...plan.scenes];scenes.splice(index,1,{...scene,end:middle,duration:middle-scene.start},{...scene,id:'director-edit-'+Date.now()+'-'+index,start:middle,duration:scene.end-middle,dialogue:'',title:scene.title+' · 后半'});
    try{this.save(editDirectorPlan(this.data.draft,{...plan,scenes}));this.setData({notice:'镜头已拆分，原对白保留在前半镜头。请按实际语速分配对白并核对镜头衔接。'});}catch(error){this.setData({error:message(error)});}
  },
  async confirmPlan(){
    if(this.data.locked||!this.owner)return;const epoch=this.epoch,owner=this.owner;
    try{const draft=confirmDirectorPlan(this.data.draft,this.allAssets);if(!await confirm('确认当前导演稿','请核对商品与人物、对白事实、每镜素材及连续时间线。确认后才能另行报价生成视频。'))return;if(!this.current(epoch,owner))return;this.save(draft);this.setData({error:'',notice:'当前导演稿已确认，出片仍需单独报价和确认。'});}catch(error){this.setData({error:message(error)});}
  },
  async applyToCreation(){
    if(this.data.locked||this.data.loading||!this.owner||!this.data.draft.plan)return;
    const epoch=this.epoch,owner=this.owner,draft=this.data.draft;
    try{const confirmed=confirmDirectorPlan(draft,this.allAssets);if(draft.confirmed!==confirmed.confirmed)throw new Error('请先核对并确认当前导演稿，再应用到视频创作');
      if(!await confirm('应用到视频创作','将覆盖此账号本机保存的视频创作稿，保留当前导演稿、全部素材和原目标。这里只保存草稿，不会自动报价或生成视频。')||!this.current(epoch,owner)||this.data.draft!==draft)return;
      saveCreation(wx,owner,applyDirectorCreation(loadCreation(wx,owner,'video'),draft));wx.setStorageSync('yunshu.mp.create.tool:'+owner,'video');wx.switchTab({url:'/pages/create/create'});
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
  },
  async replan(){
    if(this.data.busy||this.data.activeTask||!this.owner)return;
    const epoch=this.epoch,owner=this.owner;
    if(!await confirm('重新编导','这是一次新的脚本请求，可能再次产生费用。上次结果未知时请先核对任务中心；原任务不会自动取消。'))return;
    if(!this.current(epoch,owner))return;
    try{this.store.clear(owner,'planning');this.save({...this.data.draft,plan:null,binding:'',confirmed:'',appliedTaskId:''});this.setData({notice:'可以按当前素材重新报价编导。',error:'',tasks:this.data.tasks.filter(task=>task.phase!=='planning')});}catch(error){this.setData({error:message(error)});}
  },
  async submit(event:TapEvent){
    const phase=event.currentTarget.dataset.phase as DirectorPhase;
    if(!['planning','video'].includes(phase)||this.data.busy||this.data.loading||this.data.activeTask||!this.owner)return;
    const epoch=this.epoch,owner=this.owner;
    try{if(this.store.read(owner,phase))throw new Error('已有提交记录，请先核对原任务或显式新建');
      this.setData({busy:true,locked:true,error:''});
      validateRoleBindings(this.data.draft.roleIds||[],this.data.draft.assetIds,this.data.draft.assetRoles,this.allRoles,this.allAssets);
      const draft=this.data.draft,model=this.data.models.find(item=>item.id===draft.modelId),input=phase==='planning'?directorInput(draft,this.allAssets):directorVideoInput(draft,model,this.allAssets);
      this.store.save(owner,draft);const quote=await getWorkspace().quote(input);if(!this.current(epoch,owner))return;
      const pricing=directorQuoteText(quote),accepted=await confirm(phase==='planning'?'确认生成导演稿':'按确认稿生成视频',draft.duration+'秒 · '+draft.ratio+'\n'+pricing+'\n'+(phase==='planning'?'只生成导演稿，不会自动生成视频。':model?.executionMode==='mock'?'本地模拟不会生成AI视频。':'将按已确认镜头与素材安排创建视频任务。'));
      if(!accepted||!this.current(epoch,owner))return;
      const signature=directorBinding(draft);
      const task=await this.store.submit(owner,phase,signature,()=>{
        if(!this.current(epoch,owner))return Promise.reject(new Error('页面或身份已改变，请先核对任务'));
        return getWorkspace().generate({...input,quoteFingerprint:quote.fingerprint});
      });
      if(!this.current(epoch,owner))return;
      this.setData({activeTask:isActiveTask(task.status)});this.render(this.data.draft);this.watch(epoch,owner);
      if(phase==='video')wx.navigateTo({url:'/pages/task-detail/task-detail?id='+task.id});
    }catch(error){if(this.current(epoch,owner)){this.render(this.data.draft);this.setData({error:message(error)});}}
    finally{if(this.current(epoch,owner)){this.setData({busy:false});this.render(this.data.draft);}}
  },
  async newDraft(){
    if(!this.owner||this.data.busy||this.data.activeTask)return;const epoch=this.epoch,owner=this.owner;
    if(!await confirm('新建编导','保存的稿件将被空白稿替换，原任务保留在任务中心。结果未知时请先核对；新建后再次提交会是新请求，可能收费。'))return;
    if(!this.current(epoch,owner))return;
    try{this.epoch++;this.queryTaskId='';this.poller?.stop();this.store.clear(owner,'planning');this.store.clear(owner,'video');const model=this.data.models[0];this.save(model?directorModel(blankDirector(),model):blankDirector());this.setData({tasks:[],activeTask:false,error:'',notice:''});}catch(error){this.setData({error:message(error)});}
  },
  async newVideo(){
    if(!this.owner||this.data.busy||this.data.activeTask||!this.data.draft.plan)return;const epoch=this.epoch,owner=this.owner;
    if(!await confirm('用当前稿另建出片','请先核对原任务。再次出片将创建新的生成任务，可能再次计费；原任务仍保留。这里只开启新操作，之后还需报价确认。'))return;
    if(!this.current(epoch,owner))return;
    try{this.store.clear(owner,'video');this.setData({tasks:this.data.tasks.filter(task=>task.phase!=='video'),notice:'已为当前稿开启新的出片操作。请核对并确认导演稿，再报价生成。'});this.save({...this.data.draft,confirmed:''});}catch(error){this.setData({error:message(error)});}
  },
  openTask(event:TapEvent){const id=event.currentTarget.dataset.id;if(/^[a-f0-9-]{36}$/.test(id||''))wx.navigateTo({url:'/pages/task-detail/task-detail?id='+id});},
  openTasks(){wx.switchTab({url:'/pages/tasks/tasks'});},
  login(){wx.navigateTo({url:'/pages/login/login'});},
});
