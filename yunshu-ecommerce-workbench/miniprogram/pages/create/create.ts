import type { Asset, CreativeTask, ModelCatalog, ModelDescriptor, Quote } from '../../lib/business';
import { getAuth, getWorkspace, configurationError } from '../../lib/runtime';
import { readAssetSelection, writeAssetSelection } from '../../lib/asset-selection';
import { IMAGE_SKILLS, applyModel, blankCreation, creationInput, loadCreation, materialRole, materialType, readSubmission, saveCreation, submitCreation, clearSubmission, validQuote,bindCreationRole,creationRoleImages,validateCreationRoles,creationDirectorIssue } from '../../lib/creation';
import type { CreationDraft, CreationTool } from '../../lib/creation';
import { config } from '../../config';
import { RolesApi } from '../../lib/roles';
import type { RoleRecord } from '../../lib/roles';
import { ExampleTransferStore } from '../../lib/example-transfer';
import { mapWebCreationDraft,creationToDirectorDraft } from '../../lib/creation-handoff';
import { DIRECTOR_SKILLS,DirectorStore } from '../../lib/director';
import { eligibleDraft,materialRequirements,nativeErrors,parameterEqual,parameterErrors,parameterFields,parameterSchema,updateParameter } from '../../lib/model-parameters';
import type { NativeVideoOptions,ParameterField } from '../../lib/model-parameters';
import { MotionPresence,getMotionPreference } from '../../lib/motion';
type FoldName='settings'|'roles'|'director';
const foldFields={settings:{flag:'moreSettings',mounted:'settingsMounted',phase:'settingsPhase'},roles:{flag:'showRoles',mounted:'rolesMounted',phase:'rolesPhase'},director:{flag:'showDirector',mounted:'directorMounted',phase:'directorPhase'}} as const;
interface ParameterView extends ParameterField {names:string[];index:number;display:string;inputValue:string;checked:boolean;choices:{id:string;label:string;checked:boolean}[];}

const message = (error: unknown): string => error instanceof Error ? error.message : '暂时无法完成，请稍后重试';
const roleLabels: Record<string, string> = { product:'商品',person:'人物',background:'背景',reference:'参考',audio:'声音' };
const label = (value: string): string => value === 'auto' ? '自动' : value;
const confirm = (title: string, content: string): Promise<boolean> => new Promise(resolve => wx.showModal({ title, content, confirmText:'确认', cancelText:'取消', success:result=>resolve(result.confirm), fail:()=>resolve(false) }));

Page({
  data: {
    authenticated:false, checking:true, loading:false, busy:false, moreSettings:false, showRoles:false, showDirector:true,reduceMotion:getMotionPreference(wx),settingsMounted:false,settingsPhase:'hidden',rolesMounted:false,rolesPhase:'hidden',directorMounted:true,directorPhase:'open',directorBlocks:[] as {title:string;text:string}[],error:configurationError(), draft:blankCreation('image'),
    models:[] as ModelDescriptor[], modelNames:[] as string[], modelIndex:0, modelName:'选择模型', modelState:'', unavailable:true,
    ratios:[] as string[], ratioLabels:[] as string[], ratioIndex:0, resolutions:[] as string[], resolutionIndex:0,
    durations:[] as number[], durationLabels:[] as string[], durationIndex:0,
    imageSkills:['通用图片',...IMAGE_SKILLS.map(item=>item.name)], skillIndex:0,
    videoSkills:['通用视频',...DIRECTOR_SKILLS.map(item=>item.category+' · '+item.name)],videoSkillValues:['',...DIRECTOR_SKILLS.map(item=>item.id)],videoSkillIndex:0,videoSkillLabel:'通用视频',
    formats:['PNG','JPEG','WEBP'], formatIndex:0, qualities:['标准','高','超高'], qualityIndex:1,
    languages:['无文案','中文','英文','泰国','马来西亚','巴西','不限'], languageIndex:1,
    materials:[] as {id:string;name:string;kind:string;role:string}[], referenceHint:'', durationHint:'',
    submissionState:'', taskId:'',notice:'',handoffPending:false,roleNames:['选择已授权角色'],roleChoices:[] as string[],selectedRoles:[] as {id:string;title:string;images:number;valid:boolean}[],roleError:'',parameterFields:[] as ParameterView[],basicParameterFields:[] as ParameterView[],extraParameterFields:[] as ParameterView[],parameterIssues:[] as string[],hasQuality:false,hasFormat:false,
    nativeVisible:false,nativeAutoSupported:false,nativeDraftSupported:false,nativePromotion:false,nativeTaskValues:[] as string[],nativeTaskNames:[] as string[],nativeTaskIndex:0,nativeTaskLabel:'参考生成',nativeDurationNames:['固定时长','由模型决定'],nativeDurationIndex:0,nativeDurationLocked:false,nativeNotice:'',
    nativeBools:[] as {key:string;label:string;checked:boolean}[],nativeNumbers:[] as {key:string;label:string;value:string;min:number;max:number}[],nativeFormats:[] as string[],nativeFormatIndex:0,draftNames:['不使用样片'],draftIds:[''],draftIndex:0,draftError:'',staged:false,targetMin:4,targetMax:240,
  },
  owner:'', catalog:{images:[],videos:[]} as ModelCatalog, allTasks:[] as CreativeTask[],allRoles:[] as RoleRecord[],exampleTransfers:new ExampleTransferStore(wx,config.apiBaseUrl),handoffNonce:'',allAssets:[] as Asset[], epoch:0, alive:true, visible:false, pickerExpected:false,
  unsubscribe:undefined as (()=>void)|undefined,foldMotions:undefined as Partial<Record<FoldName,MotionPresence>>|undefined,
  foldPresence(name:FoldName):MotionPresence {
    const motions=this.foldMotions||(this.foldMotions={}),fields=foldFields[name];let presence=motions[name];
    if(!presence){presence=new MotionPresence({publish:state=>this.setData({[fields.mounted]:state.mounted,[fields.phase]:state.phase}),reduced:()=>this.data.reduceMotion});motions[name]=presence;presence.sync(this.data[fields.flag]);}
    return presence;
  },
  toggleFold(name:FoldName){const fields=foldFields[name],presence=this.foldPresence(name),open=!this.data[fields.flag];this.setData({[fields.flag]:open});if(open)presence.show();else presence.hide();},
  resetFoldMotion(){if(this.foldMotions)for(const presence of Object.values(this.foldMotions))presence?.reset();},
  restoreFoldMotion(){for(const name of ['settings','roles','director'] as FoldName[]){const fields=foldFields[name],presence=this.foldPresence(name);presence.sync(this.data[fields.flag]);}},
  onLoad(query:{tool?:string}) {
    this.alive=true;
    if(query.tool==='video')this.setData({draft:blankCreation('video')});
    if(configurationError()){this.setData({checking:false});return;}
    this.unsubscribe=getAuth().subscribe(state=>{
      const changed=this.owner!==state.ownerId;
      if(changed){this.resetFoldMotion();this.epoch++;this.owner=state.ownerId;this.allAssets=[];this.allTasks=[];this.allRoles=[];this.handoffNonce='';this.catalog={images:[],videos:[]};this.pickerExpected=false;this.setData({busy:false,loading:false,moreSettings:false,showRoles:false,showDirector:true,settingsMounted:false,settingsPhase:'hidden',rolesMounted:false,rolesPhase:'hidden',directorMounted:true,directorPhase:'open',directorBlocks:[],materials:[],models:[],modelNames:[],taskId:'',submissionState:'',nativeVisible:false,draftNames:['不使用样片'],draftIds:[''],draftError:'',parameterFields:[],basicParameterFields:[],extraParameterFields:[],videoSkillIndex:0,videoSkillLabel:'通用视频',selectedRoles:[],roleChoices:[],roleNames:['选择已授权角色'],roleError:'',notice:'',handoffPending:false,unavailable:true});this.restoreFoldMotion();}
      this.setData({authenticated:state.authenticated,checking:state.checking||!state.initialized,...(!state.authenticated?{materials:[],models:[],modelNames:[],unavailable:true,taskId:'',submissionState:''}:{})});
      if(changed&&state.authenticated){this.setData({draft:loadCreation(wx,state.ownerId,this.data.draft.tool)});if(this.visible)void this.load();}
    });
  },
  onShow(){
    this.visible=true;this.setData({reduceMotion:getMotionPreference(wx)});this.restoreFoldMotion();
    if(configurationError()||!getAuth().snapshot().authenticated)return;
    const owner=getAuth().snapshot().ownerId;
    const key='yunshu.mp.create.tool:'+owner,tool=wx.getStorageSync(key);
    if(tool==='image'||tool==='video'){
      wx.removeStorageSync(key);this.pickerExpected=false;
      this.setData({draft:loadCreation(wx,owner,tool)});
    }
    void this.load();
  },
  onHide(){this.visible=false;this.epoch++;this.resetFoldMotion();this.setData({busy:false,loading:false});},
  onUnload(){this.alive=false;this.visible=false;this.epoch++;this.resetFoldMotion();this.foldMotions=undefined;this.unsubscribe?.();},
  current(epoch:number,owner:string):boolean{return this.alive&&this.visible&&this.epoch===epoch&&this.owner===owner&&getAuth().snapshot().authenticated&&getAuth().snapshot().ownerId===owner;},
  async load(){
    if(!this.owner||!this.data.authenticated||!this.visible)return;
    const epoch=++this.epoch,owner=this.owner;this.setData({loading:true,error:''});
    try{
      const [catalog,assets,roleResult]=await Promise.all([getWorkspace().models(),getWorkspace().assets(),new RolesApi(getWorkspace()).list().then(roles=>({roles,error:''}),()=>({roles:[] as RoleRecord[],error:'暂时无法读取角色档案，请刷新后再选择角色。'}))]);
      if(!this.current(epoch,owner))return;
      let tasks:CreativeTask[]=[],draftError='';if(catalog.videos.some(model=>model.capabilities.advanced?.draft)){try{tasks=await getWorkspace().tasks();}catch{draftError='暂时无法读取当前账号样片；普通生成仍可配置，样片升级需读取成功后再选择。';}}if(!this.current(epoch,owner))return;
      this.catalog=catalog;this.allAssets=assets;this.allTasks=tasks;this.allRoles=roleResult.roles;this.setData({draftError,roleError:roleResult.error});
      const selected=this.pickerExpected?readAssetSelection(wx,owner):undefined;
      const restored=loadCreation(wx,owner,this.data.draft.tool);
      const transfer=this.exampleTransfers.read(owner);
      if(transfer){
        this.handoffNonce=transfer.nonce;let mapped:CreationDraft;
        try{
          const prior=loadCreation(wx,owner,transfer.record.data.tool);
          mapped=prior.webTransferNonce===transfer.nonce?prior:{...mapWebCreationDraft(transfer.record.data),webTransferNonce:transfer.nonce};
          saveCreation(wx,owner,mapped);this.pickerExpected=false;this.update(mapped);
        }catch(error){this.update(restored);this.setData({handoffPending:true,error:message(error)});return;}
        let cleared=false;try{cleared=this.exampleTransfers.clear(owner,transfer.nonce);}catch(error){this.setData({error:'创作稿已完整保存，交接记录清理未完成：'+message(error)});}
        if(cleared)this.handoffNonce='';const intent=readSubmission(wx,owner,mapped.tool);
        this.setData({handoffPending:!cleared,notice:'已完整接收交接稿，尚未报价或生成。'+(intent?'原提交操作仍保留，请先核对原任务，再明确以当前交接稿开始新操作。':'')+(transfer.warnings.length?'\n'+transfer.warnings.join('\n'):'')});return;
      }
      const draft=selected?{...restored,assetIds:selected.assetIds,assetRoles:selected.assetRoles}:restored;
      this.pickerExpected=false;
      this.update(draft);
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner))this.setData({loading:false});}
  },
  update(next:CreationDraft){
    const choices=next.tool==='image'?this.catalog.images:this.catalog.videos;
    const models=[...choices].sort((a,b)=>({live:0,mock:1,unavailable:2}[a.executionMode]-{live:0,mock:1,unavailable:2}[b.executionMode]));
    const model=models.find(item=>item.id===next.modelId)||(!next.modelId&&!next.requireModelSelection?(models.find(item=>item.executionMode!=='unavailable')||models[0]):undefined);
    const draft=model&&!next.modelId&&!next.requireModelSelection?applyModel(next,model):next;
    const materials=draft.assetIds.map(id=>this.allAssets.find(asset=>asset.id===id&&!asset.archived)).filter((asset):asset is Asset=>!!asset);
    const submission=this.owner?readSubmission(wx,this.owner,draft.tool):undefined;
    const ratios=model?.capabilities.ratios||[],resolutions=model?.capabilities.resolutions||[],durations=model?.capabilities.durations||[];
    let roleIssue='';try{validateCreationRoles(draft,this.allRoles,this.allAssets);}catch(error){roleIssue=message(error);}
    const parameterIssues=model?[...(draft.requireModelSelection?['跨端稿未指定确切模型，请明确选择并应用模型参数']:[]),...(roleIssue?[roleIssue]:[]),...(creationDirectorIssue(draft,model)?[creationDirectorIssue(draft,model)]:[]),...parameterErrors(model,draft),...nativeErrors(draft,model,materials,this.allTasks,this.allAssets),...(draft.parameterError?[draft.parameterError]:[])]:[draft.requireModelSelection?'跨端稿未指定确切模型，已保留全部参数；请主动选择并应用模型参数':'原模型暂不可用'];
    const parametersReady=!!model&&!parameterIssues.length;
    const schema=model?parameterSchema(model):{},fields=model?parameterFields(model,draft):[];
    const viewFields=fields.map(field=>({...field,names:field.options.map(option=>option.label),index:Math.max(0,field.options.findIndex(option=>parameterEqual(option.value,field.value))),display:field.value===undefined?'请选择':Array.isArray(field.value)?field.value.join('、'):String(field.value),inputValue:field.value===undefined?'':String(field.value),checked:field.value===true,choices:field.options.map((option,index)=>({id:String(index),label:option.label,checked:Array.isArray(field.value)&&field.value.some(value=>parameterEqual(value,option.value))}))}));
    const basicKeys=new Set(['mode','aspect_ratio','ratio','resolution','size','duration','audio','generate_audio']);
    const basicParameterFields=viewFields.filter(field=>basicKeys.has(field.key)||field.required);
    const extraParameterFields=viewFields.filter(field=>!basicKeys.has(field.key)&&!field.required);
    const advanced=draft.tool==='video'&&model&&['ark-videos','dashscope-videos'].includes(model.protocol)?model.capabilities.advanced:undefined,native=draft.native||{},promotion=!!native.draftSourceTaskId,taskLabels:Record<string,string>={reference:'参考生成',auto:'自动判断',edit:'编辑参考视频',extend:'延长参考视频'};
    const candidates=model&&advanced?.draft?this.allTasks.filter(task=>eligibleDraft(task,model,this.allAssets)):[];
    const validRoles=this.allRoles.filter(role=>{try{creationRoleImages(role,this.allAssets);return true;}catch{return false;}}),selectedRoles=(draft.roleIds||[]).map(id=>{const role=this.allRoles.find(role=>role.id===id);let images=0,valid=false;try{images=creationRoleImages(role!,this.allAssets).length;validateCreationRoles({...draft,roleIds:[id]},this.allRoles,this.allAssets);valid=true;}catch{}return {id,title:role?.title||'原角色已失效',images,valid};});
    const draftIds=['',...candidates.map(task=>task.id)],draftNames=['不使用样片',...candidates.map(task=>(task.prompt.slice(0,32)||'真实样片')+' · '+task.createdAt)];
    if(native.draftSourceTaskId&&!draftIds.includes(native.draftSourceTaskId)){draftIds.push(native.draftSourceTaskId);draftNames.push('原样片已失效，请重新选择');}
    const nativeBools=advanced?(['draft','promptExtend','returnLastFrame','watermark','webSearch'] as const).filter(key=>advanced[key]&&(!promotion||!['draft','promptExtend','webSearch'].includes(key))).map(key=>({key,label:({draft:'生成样片',promptExtend:'智能扩写提示词',returnLastFrame:'保存视频尾帧',watermark:'包含模型水印',webSearch:'使用联网搜索'})[key],checked:native[key]===true})):[];
    const nativeNumbers=advanced?(['seed','priority','executionExpiresAfter'] as const).filter(key=>advanced[key]&&(!promotion||key!=='seed')).map(key=>({key,label:({seed:'随机种子',priority:'任务优先级',executionExpiresAfter:'最长等待秒数'})[key],value:native[key]===undefined?'':String(native[key]),min:advanced[key]!.min,max:advanced[key]!.max})):[];
    const requirements=model?materialRequirements(model,draft):[];const staged=model?.protocol==='ycapi'?model.capabilities.staged:undefined;
    const directorBlocks:{title:string;text:string}[]=[],plan=draft.directorPlan;
    if(plan){const add=(title:string,value:unknown)=>{if(typeof value==='string'&&value)directorBlocks.push({title,text:value});},names=(ids:string[]|undefined)=>(ids||[]).map(id=>this.allAssets.find(asset=>asset.id===id)?.name||id).join('、');add('片名',plan.title);add('剧情概述',plan.summary);for(const[key,title]of Object.entries({audience:'目标人群',storyGoal:'创作目标',visualStyle:'视觉风格',continuity:'场景连续性',constraints:'保持与禁止',audioDirections:'声音设计',cta:'收尾引导'}))add(title,plan[key as keyof typeof plan]);for(const subject of plan.subjects||[]){add('主体 · '+subject.title,subject.description);add('主体参考',names(subject.assetIds));}for(const[index,scene]of plan.scenes.entries()){add('镜头'+(index+1)+' · '+scene.start+'–'+scene.end+'秒',scene.title);for(const[key,title]of Object.entries({description:'画面与动作',dialogue:'台词',camera:'镜头',prompt:'执行说明',speaker:'说话者',sound:'环境音与动作音',music:'背景音乐',beat:'叙事节点',purpose:'叙事目的',continuityIn:'入镜状态',continuityOut:'出镜衔接'}))add(title,scene[key as keyof typeof scene]);add('镜头参考',names(scene.assetIds));add('辅助参考',names(scene.supportingAssetIds));if(scene.subjectIds?.length)add('稳定主体',scene.subjectIds.map(id=>plan.subjects?.find(subject=>subject.id===id)?.title||id).join('、'));}add('全局声音参考',names(plan.audioAssetIds));for(const note of plan.notes||[])add('待核对',note);}
    this.setData({draft,directorBlocks,models,roleChoices:validRoles.map(role=>role.id),roleNames:['选择已授权角色',...validRoles.map(role=>role.title)],selectedRoles,parameterIssues,parameterFields:viewFields,basicParameterFields,extraParameterFields,moreSettings:this.data.moreSettings||extraParameterFields.some(field=>field.invalid)||!!model&&nativeErrors(draft,model,materials,this.allTasks,this.allAssets).length>0,showRoles:this.data.showRoles||!!roleIssue,hasQuality:!!schema.quality,hasFormat:!!schema.output_format,nativeVisible:!!advanced||!!draft.directorPlan&&!!draft.native&&!!Object.keys(draft.native).length,nativeAutoSupported:!!advanced?.automaticDuration,nativeDraftSupported:!!advanced?.draft,nativePromotion:promotion,nativeBools,nativeNumbers,nativeFormats:advanced?.outputFormats||[],nativeFormatIndex:Math.max(0,advanced?.outputFormats.indexOf(native.outputFormat||'mp4')??0),nativeTaskValues:advanced?.taskTypes||[],nativeTaskNames:(advanced?.taskTypes||[]).map(type=>taskLabels[type]||type),nativeTaskIndex:Math.max(0,advanced?.taskTypes.indexOf(native.taskType||'reference')??0),nativeTaskLabel:taskLabels[native.taskType||'reference']||native.taskType||'参考生成',nativeDurationIndex:native.durationMode==='auto'||native.taskType==='edit'||promotion?1:0,nativeDurationLocked:promotion||native.taskType==='edit',draftIds,draftNames,draftIndex:Math.max(0,draftIds.indexOf(native.draftSourceTaskId||'')),staged:!!staged,targetMin:staged?.minSegmentDuration||4,targetMax:staged?.maxTargetDuration||240,nativeNotice:promotion?'复用所选真实样片内容和原素材，正式生成是一笔独立任务。':native.durationMode==='auto'||native.taskType==='edit'?`本次不提交固定时长；计费启用时最多预占${model?.capabilities.maxGenerationDuration||0}秒；按真实成片时长向上取整结算并退差。`:'高级模式只进行一次生成，不自动分段。',modelNames:models.map(item=>item.name+(item.executionMode==='mock'?' · 本地模拟':item.executionMode==='unavailable'?' · 暂不可用':'')),
      modelIndex:Math.max(0,models.findIndex(item=>item.id===model?.id)),modelName:model?.name||(draft.requireModelSelection?'请明确选择模型':draft.modelId?'原模型暂不可用':'暂无可用模型'),modelState:model&&!parametersReady?'参数需重选':model?.executionMode==='mock'?'本地模拟':model?.executionMode==='live'?'已连接':'暂不可用',unavailable:!model||model.executionMode==='unavailable'||!parametersReady,
      ratios,ratioLabels:ratios.map(label),ratioIndex:Math.max(0,ratios.indexOf(draft.ratio)),resolutions,resolutionIndex:Math.max(0,resolutions.indexOf(draft.resolution)),durations,durationLabels:durations.map(value=>value+'秒'),durationIndex:Math.max(0,durations.indexOf(draft.duration)),
      skillIndex:Math.max(0,this.data.imageSkills.indexOf(draft.skill||'通用图片')),videoSkillIndex:Math.max(0,DIRECTOR_SKILLS.findIndex(item=>item.id===draft.skill||item.name===draft.skill)+1),videoSkillLabel:draft.skill||'通用视频',formatIndex:Math.max(0,['png','jpeg','webp'].indexOf(draft.format)),qualityIndex:Math.max(0,['standard','high','ultra'].indexOf(draft.quality)),languageIndex:Math.max(0,this.data.languages.indexOf(draft.language)),
      materials:draft.assetIds.map(id=>{const asset=materials.find(asset=>asset.id===id);return asset?{id:asset.id,name:asset.name,kind:materialType(asset)==='image'?'图':materialType(asset)==='video'?'影':'音',role:roleLabels[materialRole(asset,draft.assetRoles)]}:{id,name:'原素材已失效：'+id,kind:'?',role:'请重新选择或移除'};}),
      referenceHint:model?requirements.length?requirements.map(field=>field.labelText+' '+field.minItems+'–'+field.maxItems+'项'+(field.max_total_duration_sec?'，总长≤'+field.max_total_duration_sec+'秒':'')).join('；'):`最多${draft.tool==='video'?Math.min(9,model.capabilities.maxImages):model.capabilities.maxImages}张图片、${Math.min(3,model.capabilities.maxVideos)}段视频、${Math.min(3,model.capabilities.maxAudio)}段音频；视频/音频需有核验时长`:'请选择模型',
      durationHint:draft.tool==='video'&&model?.protocol==='metaso-h3'?`支持最长${Math.max(...durations,0)}秒目标成片，长视频由后台分段生成并合成。`:'时长与参考数量以当前模型支持范围为准。',
      submissionState:submission?.state||'',taskId:submission?.taskId||''});
    if(this.owner)saveCreation(wx,this.owner,draft);
  },
  toggleDirector(){this.toggleFold('director');},
  async openDirector(){
    if(this.data.busy||this.data.loading||this.data.submissionState||!this.owner||this.data.draft.tool!=='video')return;
    const owner=this.owner,epoch=this.epoch;
    try{const draft=creationToDirectorDraft(this.data.draft);if(!await confirm('在超级编导中继续','将完整带入当前要求、全部素材和已有导演稿，覆盖本机超级编导草稿。此步骤不会编导、生成或扣费。')||!this.current(epoch,owner))return;saveCreation(wx,owner,this.data.draft);new DirectorStore(wx,config.apiBaseUrl).save(owner,draft);wx.navigateTo({url:'/pages/director/director'});}
    catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
  },
  toggleSettings(){this.toggleFold('settings');},
  toggleRoles(){this.toggleFold('roles');},
  changeTool(event:TapEvent){
    if(this.data.busy||this.data.loading)return;
    const tool:CreationTool=event.currentTarget.dataset.tool==='video'?'video':'image';
    if(tool===this.data.draft.tool)return;
    this.epoch++;this.setData({error:''});this.update(this.owner?loadCreation(wx,this.owner,tool):blankCreation(tool));
  },
  changePrompt(event:InputEvent){this.change({prompt:event.detail.value});},
  change(patch:Partial<CreationDraft>){if(this.data.busy||this.data.submissionState)return;this.setData({error:''});try{this.update({...this.data.draft,...patch});}catch(error){this.setData({error:message(error)});}},
  changeModel(event:{detail:{value:string}}){const model=this.data.models[Number(event.detail.value)];if(model)this.change({modelId:model.id,parameterModelId:this.data.draft.parameterModelId||this.data.draft.modelId});},
  reselectParameters(){const model=this.data.models[this.data.modelIndex];if(model){const applied=applyModel(this.data.draft,model);this.change({...applied,native:applied.native,requireModelSelection:undefined,parameterError:undefined,targetDuration:applied.targetDuration});}},
  changeRatio(event:{detail:{value:string}}){this.change({ratio:this.data.ratios[Number(event.detail.value)]});},
  changeResolution(event:{detail:{value:string}}){this.change({resolution:this.data.resolutions[Number(event.detail.value)]});},
  changeDuration(event:{detail:{value:string}}){this.change({duration:this.data.durations[Number(event.detail.value)]});},
  changeSkill(event:{detail:{value:string}}){const index=Number(event.detail.value);if(!Number.isInteger(index)||index<0)return;const skill=this.data.draft.tool==='video'?this.data.videoSkillValues[index]:index?this.data.imageSkills[index]:'';if(skill!==undefined)this.change({skill});},
  changeFormat(event:{detail:{value:string}}){this.change({format:['png','jpeg','webp'][Number(event.detail.value)]});},
  changeQuality(event:{detail:{value:string}}){this.change({quality:['standard','high','ultra'][Number(event.detail.value)]});},
  changeLanguage(event:{detail:{value:string}}){this.change({language:this.data.languages[Number(event.detail.value)]});},
  changeAudio(event:{detail:{value:boolean}}){this.change({audio:event.detail.value});},
  async chooseRole(event:PickerEvent){
    if(this.data.busy||this.data.loading||this.data.submissionState||this.data.nativePromotion)return;
    const id=this.data.roleChoices[Number(event.detail.value)-1],model=this.data.models.find(model=>model.id===this.data.draft.modelId);if(!id)return;if(!model){this.setData({error:'请先明确选择生成模型，再添加角色'});return;}
    const owner=this.owner,epoch=this.epoch;this.setData({busy:true,error:''});
    try{const role=await new RolesApi(getWorkspace()).role(id);if(!this.current(epoch,owner))return;if(role.id!==id)throw new Error('返回的角色身份不一致');const next=bindCreationRole(this.data.draft,role,this.allAssets,model);this.allRoles=[role,...this.allRoles.filter(value=>value.id!==id)];this.update(next);this.setData({notice:'角色已添加'});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({busy:false});}
  },
  removeRole(event:TapEvent){if(this.data.busy||this.data.loading||this.data.submissionState)return;this.change({roleIds:(this.data.draft.roleIds||[]).filter(id=>id!==event.currentTarget.dataset.id)});},
  ignoreHandoff(){if(this.data.busy||this.data.loading||!this.owner||!this.handoffNonce)return;try{this.exampleTransfers.clear(this.owner,this.handoffNonce);this.handoffNonce='';this.setData({handoffPending:false,error:'',notice:'已保留当前创作稿，未接收本次交接稿。'});}catch(error){this.setData({error:message(error)});}},
  changeParameter(event:PickerEvent|InputEvent|SwitchEvent|CheckboxEvent){
    if(this.data.busy||this.data.loading||this.data.submissionState)return;
    const model=this.data.models.find(item=>item.id===this.data.draft.modelId),key=event.currentTarget.dataset.key;if(!model)return;
    const field=parameterFields(model,this.data.draft).find(item=>item.key===key);if(!field||field.disabled)return;
    let value:unknown=event.detail.value;
    if(field.type==='enum'||field.options.length&&field.type!=='multi_enum')value=field.options[Number(value)]?.value;
    else if(field.type==='multi_enum')value=(Array.isArray(value)?value:[]).map(index=>field.options[Number(index)]?.value);
    else if(['int','float','number'].includes(field.type))value=value===''?undefined:Number(value);
    this.change(updateParameter(this.data.draft,model,key,value) as CreationDraft);
  },
  changeTarget(event:InputEvent){const target=Number(event.detail.value),model=this.data.models.find(item=>item.id===this.data.draft.modelId),staged=model?.capabilities.staged;if(!model||!staged)return;let draft={...this.data.draft,targetDuration:target};if(Number.isInteger(target)&&target>=staged.minSegmentDuration&&target<=staged.maxTargetDuration){const duration=Math.min(staged.maxSegmentDuration,target),schema=parameterSchema(model);draft={...draft,duration,providerParams:{...draft.providerParams,duration:typeof schema.duration?.enum?.[0]==='string'?String(duration):duration}};}this.change(draft);},
  updateNative(change:Partial<NativeVideoOptions>){
    const model=this.data.models.find(item=>item.id===this.data.draft.modelId);if(!model?.capabilities.advanced||this.data.draft.tool!=='video')return;
    const base=this.data.draft.providerParams===undefined?updateParameter(this.data.draft,model,'resolution',this.data.draft.resolution) as CreationDraft:this.data.draft;
    let draft={...base,native:{...base.native,...change}};
    for(const key of Object.keys(draft.native) as (keyof NativeVideoOptions)[])if(draft.native[key]===undefined)delete draft.native[key];
    if(change.taskType==='edit'){draft.native.durationMode='auto';draft={...draft,ratio:'adaptive',providerParams:{...draft.providerParams,aspect_ratio:'adaptive'}};}
    if(change.taskType==='extend')draft={...draft,ratio:'adaptive',providerParams:{...draft.providerParams,aspect_ratio:'adaptive'}};
    if(change.draft===true)draft={...draft,resolution:model.capabilities.advanced.draftResolution||draft.resolution,providerParams:{...draft.providerParams,resolution:model.capabilities.advanced.draftResolution}};
    const next:CreationDraft=draft;if(!Object.keys(draft.native).length)next.native=undefined;this.change(next);
  },
  changeNativeTask(event:PickerEvent){const value=this.data.nativeTaskValues[Number(event.detail.value)];if(value)this.updateNative({taskType:value as NativeVideoOptions['taskType']});},
  changeNativeDuration(event:PickerEvent){if(!this.data.nativeDurationLocked)this.updateNative({durationMode:Number(event.detail.value)?'auto':'fixed'});},
  changeNativeBool(event:SwitchEvent){const key=event.currentTarget.dataset.key;if(!['draft','promptExtend','returnLastFrame','watermark','webSearch'].includes(key))return;this.updateNative({[key]:event.detail.value});},
  changeNativeNumber(event:InputEvent){const key=event.currentTarget.dataset.key;if(!['seed','priority','executionExpiresAfter'].includes(key))return;this.updateNative({[key]:event.detail.value===''?undefined:Number(event.detail.value)});},
  changeNativeFormat(event:PickerEvent){const value=this.data.nativeFormats[Number(event.detail.value)];if(value)this.updateNative({outputFormat:value as NativeVideoOptions['outputFormat']});},
  resetNative(){const model=this.data.models.find(item=>item.id===this.data.draft.modelId);if(!model)return;const draft={...this.data.draft,native:undefined};this.change(draft.ratio==='adaptive'?updateParameter(draft,model,'aspect_ratio',model.capabilities.ratios.includes('9:16')?'9:16':model.capabilities.ratios[0]) as CreationDraft:draft);},
  async chooseDraft(event:PickerEvent){
    if(this.data.busy||this.data.loading||this.data.submissionState)return;
    const id=this.data.draftIds[Number(event.detail.value)],model=this.data.models.find(item=>item.id===this.data.draft.modelId);if(!model?.capabilities.advanced?.draft||id===undefined)return;
    if(!id){this.resetNative();return;}
    const owner=this.owner,epoch=this.epoch;this.setData({busy:true,error:''});
    try{const source=await getWorkspace().task(id);if(!this.current(epoch,owner))return;if(source.id!==id||!eligibleDraft(source,model,this.allAssets))throw new Error('请选择当前账号七天内同模型生成的真实成功样片');
      if(!await confirm('使用原样片生成正式视频','将复用此样片的内容、原素材、比例和声音设置，移除当前另选的参考。正式生成是独立任务，先报价后确认。')||!this.current(epoch,owner))return;
      this.allTasks=[source,...this.allTasks.filter(task=>task.id!==id)];let draft={...this.data.draft,prompt:source.prompt,assetIds:[],assetRoles:{},roleIds:[],native:{draftSourceTaskId:id,durationMode:'auto'} as NativeVideoOptions};
      draft={...draft,resolution:model.capabilities.advanced.draftFinalResolution||draft.resolution,ratio:source.settings.ratio as string,audio:source.settings.audio as boolean,providerParams:{...draft.providerParams,resolution:model.capabilities.advanced.draftFinalResolution,aspect_ratio:source.settings.ratio,generate_audio:source.settings.audio}};this.update(draft);
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({busy:false});}
  },
  selectMaterials(){
    if(this.data.busy||this.data.loading||this.data.submissionState||this.data.nativePromotion||!this.owner)return;
    writeAssetSelection(wx,this.owner,{assetIds:this.data.draft.assetIds,assetRoles:this.data.draft.assetRoles});
    this.pickerExpected=true;
    wx.navigateTo({url:'/pages/assets/picker?select=1'});
  },
  removeMaterial(event:TapEvent){
    if(this.data.busy||this.data.submissionState)return;
    const id=event.currentTarget.dataset.id;
    const assetIds=this.data.draft.assetIds.filter(value=>value!==id),assetRoles={...this.data.draft.assetRoles};delete assetRoles[id];
    const roleIds=(this.data.draft.roleIds||[]).filter(roleId=>!this.allRoles.find(role=>role.id===roleId)?.data.imageIds?.includes(id));this.change({assetIds,assetRoles,roleIds});if(this.owner)writeAssetSelection(wx,this.owner,{assetIds,assetRoles});
  },
  login(){wx.navigateTo({url:'/pages/login/login'});},
  openTasks(){wx.switchTab({url:'/pages/tasks/tasks'});},
  openTask(){if(this.data.taskId)wx.navigateTo({url:'/pages/task-detail/task-detail?id='+this.data.taskId});else this.openTasks();},
  async newCreation(event?:TapEvent){
    if(this.data.busy||!this.owner)return;
    const owner=this.owner,epoch=this.epoch;
    const keepTransferred=!!(this.data.draft.webDraft||this.data.draft.directorPlan)&&event?.currentTarget.dataset.blank!=='1';
    const content=(this.data.submissionState==='unknown'||this.data.submissionState==='submitting'?'上次提交的结果尚未确认。请先核对任务中心；新建会开启新的生成操作，可能产生新的费用。':'已提交任务仍保留在任务中心。')+(keepTransferred?' 将使用当前完整交接稿开始新操作。':' 将新建一份空白创作。');
    if(!await confirm('新建创作',content))return;
    if(!this.current(epoch,owner))return;
    try{clearSubmission(wx,this.owner,this.data.draft.tool);const next=keepTransferred?this.data.draft:blankCreation(this.data.draft.tool);writeAssetSelection(wx,this.owner,{assetIds:next.assetIds,assetRoles:next.assetRoles});this.update(next);this.setData({error:''});}catch(error){this.setData({error:message(error)});}
  },
  async submit(){
    if(this.data.busy||this.data.loading||this.data.submissionState||!this.owner)return;
    const epoch=this.epoch,owner=this.owner;
    this.setData({busy:true,error:''});
    try{
      const model=this.data.models.find(item=>item.id===this.data.draft.modelId);
      if(this.data.draft.native?.draftSourceTaskId){const id=this.data.draft.native.draftSourceTaskId,source=await getWorkspace().task(id);if(!this.current(epoch,owner))return;if(source.id!==id||!model||!eligibleDraft(source,model,this.allAssets))throw new Error('原样片已失效，请从当前账号重新选择真实样片');this.allTasks=[source,...this.allTasks.filter(task=>task.id!==source.id)];}
      const selectedRoleIds=this.data.draft.roleIds||[];if(selectedRoleIds.length){const roles=await Promise.all(selectedRoleIds.map(id=>new RolesApi(getWorkspace()).role(id)));if(!this.current(epoch,owner))return;if(roles.some((role,index)=>role.id!==selectedRoleIds[index]))throw new Error('角色返回身份与原选择不一致');this.allRoles=[...roles,...this.allRoles.filter(role=>!selectedRoleIds.includes(role.id))];}
      const input=creationInput(this.data.draft,model,this.allAssets,this.allTasks,this.allRoles);
      saveCreation(wx,owner,this.data.draft);
      const quote:Quote=await getWorkspace().quote(input);
      if(!this.current(epoch,owner))return;
      if(!validQuote(quote))throw new Error('无法确认本次报价，请稍后再试');
      if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('当前积分不足，请先检查账号余额');
      const pricing=model!.executionMode==='mock'?'本地模拟，仅验证流程，不调用真实生成模型。':quote.enabled?`本次最高预占${quote.credits}积分，当前可用${quote.availableCredits}积分；最终按任务结算，多余积分退回。`:'本次未启用积分计费，模型调用仍可能产生费用。';
      const native=this.data.draft.native,automatic=native?.durationMode==='auto'||native?.taskType==='edit'||!!native?.draftSourceTaskId;
      const summary=`${model!.name} · ${this.data.draft.ratio} · ${this.data.draft.resolution}${input.tool==='video'?' · '+(automatic?'由模型决定真实时长':(this.data.draft.targetDuration??this.data.draft.duration)+'秒'):''}`+(automatic?`\n计费启用时最多预占${model!.capabilities.maxGenerationDuration}秒，按真实成片时长向上取整结算并退差。`:'');
      const accepted=await confirm(input.tool==='image'?'确认生成图片':'确认生成视频',summary+'\n'+pricing);
      if(!accepted||!this.current(epoch,owner))return;
      const task=await submitCreation(wx,owner,input,()=>{
        if(!this.current(epoch,owner))return Promise.reject(new Error('页面或登录状态已改变，请重新打开创作页'));
        return getWorkspace().generate({...input,quoteFingerprint:quote.fingerprint});
      });
      if(this.current(epoch,owner)){this.update(this.data.draft);wx.navigateTo({url:'/pages/task-detail/task-detail?id='+task.id});}
    }catch(error){if(this.current(epoch,owner)){this.update(this.data.draft);this.setData({error:message(error)+(this.data.submissionState?' 请先核对任务中心，勿重复提交。':'')});}}
    finally{if(this.current(epoch,owner))this.setData({busy:false});}
  },
});
