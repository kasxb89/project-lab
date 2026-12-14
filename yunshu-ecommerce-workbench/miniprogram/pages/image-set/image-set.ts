import { getMotionPreference } from '../../lib/motion';
import { ImagePreviewQueue } from '../shared/image-preview-queue';
import type { ImagePreviewRequest } from '../shared/image-preview-queue';
import { RolesApi } from '../../lib/roles';
import type { RoleRecord } from '../../lib/roles';
import { retainedRoleBindings,validateRoleBindings } from '../../lib/role-references';
import type { Asset, CreativeInput, CreativeTask, ImageSetPlan, ModelCatalog, ModelDescriptor } from '../../lib/business';
import { getAuth,getWorkspace,configurationError } from '../../lib/runtime';
import { applyModel,materialRole,validQuote,bindCreationRole,textQuotePrice } from '../../lib/creation';
import type { CreationDraft } from '../../lib/creation';
import { readAssetSelection,writeAssetSelection } from '../../lib/asset-selection';
import { TaskPoller,isActiveTask,statusLabel,modeLabel } from '../../lib/task-poller';
import { IMAGE_SET_MODULES,ImageSetLedger,blankImageSet,checkedImageSetPlan,editImageSetInput,imageSetFingerprint,imageSetFromTask,imageSetInput,loadImageSet,planFromTask,reviseImageSet,saveImageSet } from '../../lib/image-set';
import type { ImageSetDraft,ImageSetScope } from '../../lib/image-set';

const message=(error:unknown):string=>error instanceof Error?error.message:'暂时无法完成，请稍后重试';
const confirm=(title:string,content:string):Promise<boolean>=>new Promise(resolve=>wx.showModal({title,content,confirmText:'确认',cancelText:'取消',success:result=>resolve(result.confirm),fail:()=>resolve(false)}));
const roleLabels:Record<string,string>={product:'商品',person:'人物',background:'背景',reference:'参考',audio:'声音'};
const fields=[['productName','商品名称',200],['productDescription','商品事实与外观',3000],['audience','目标人群',1000],['visualStyle','统一视觉风格',3000],['identityConstraints','商品与人物一致性要求',3000]] as const;

Page({
  data:{reduceMotion:getMotionPreference(wx),authenticated:false,checking:true,loading:false,busy:false,error:configurationError(),draft:blankImageSet(),
    models:[] as ModelDescriptor[],modelNames:[] as string[],modelIndex:0,modelName:'选择图片模型',modelState:'',unavailable:true,
    ratios:[] as string[],ratioIndex:0,resolutions:[] as string[],resolutionIndex:0,formats:['PNG','JPEG','WEBP'],formatIndex:0,qualities:['标准','高','超高'],qualityIndex:1,languages:['无文案','中文','英文','泰国','马来西亚','巴西','不限'],languageIndex:1,
    roles:[] as {id:string;title:string}[],roleNames:[] as string[],boundRoleNames:'未绑定',modules:[] as {index:number;name:string;count:number;prompt:string}[],countValues:[0,1,2,3,4,5,6,7,8],total:0,materials:[] as {id:string;name:string;role:string}[],referenceHint:'',
    planFields:[] as {key:string;label:string;maximum:number;value:string}[],sellingPointsText:'',analysisState:'',generationState:'',analysisTaskId:'',generationTaskId:'',unknown:false,storageBlocked:false,restorationBlocked:false,
    task:null as CreativeTask|null,taskId:'',taskStatus:'',taskMode:'',working:false,outputs:[] as {id:string;name:string;label:string;path:string;loading:boolean;error:string;editInstruction:string;editState:string;editTaskId:string}[],savingId:''},
  allRoles:[] as RoleRecord[],owner:'',epoch:0,imageIdentity:0,imagePreviews:undefined as ImagePreviewQueue|undefined,visible:false,alive:true,pickerExpected:false,queryTaskId:'',restoredTaskId:'',allAssets:[] as Asset[],catalog:{images:[],videos:[]} as ModelCatalog,
  ledger:new ImageSetLedger(wx),poller:undefined as TaskPoller<CreativeTask>|undefined,unsubscribe:undefined as (()=>void)|undefined,
  onLoad(query:{taskId?:string}){
    this.queryTaskId=query.taskId&&/^[a-f0-9-]{36}$/.test(query.taskId)?query.taskId:'';
    if(query.taskId&&!this.queryTaskId)this.setData({error:'任务编号无效'});
    if(configurationError()){this.setData({checking:false});return;}
    this.poller=new TaskPoller({fetch:()=>getWorkspace().task(this.data.taskId),currentOwner:()=>this.visible?getAuth().snapshot().ownerId:'',value:task=>this.syncTask(task),error:error=>this.setData({error:message(error)}),continue:task=>isActiveTask(task.status)});
    this.unsubscribe=getAuth().subscribe(state=>{
      const changed=this.owner!==state.ownerId;
      if(changed){this.epoch++;this.imageIdentity++;this.imagePreviews?.reset();this.poller?.stop();this.owner=state.ownerId;this.allAssets=[];this.allRoles=[];this.catalog={images:[],videos:[]};this.pickerExpected=false;this.restoredTaskId='';}
      let draft=blankImageSet();if(changed&&state.ownerId){try{draft=loadImageSet(wx,state.ownerId);}catch(error){this.setData({error:message(error),storageBlocked:true});}}
      this.setData({authenticated:state.authenticated,checking:state.checking||!state.initialized,...(changed?{draft,task:null,taskId:'',outputs:[],working:false,materials:[],roles:[],roleNames:[],boundRoleNames:'未绑定',busy:false,loading:false,restorationBlocked:false}:{}),...(!state.authenticated?{models:[],modelNames:[],unavailable:true}: {})});
      if(changed&&state.authenticated&&this.visible)void this.load();
    });
  },
  onShow(){this.setData({reduceMotion:getMotionPreference(wx)});this.visible=true;if(!configurationError()&&getAuth().snapshot().authenticated)void this.load();},
  onHide(){this.visible=false;this.epoch++;this.imagePreviews?.clear();this.poller?.stop();this.setData({busy:false,loading:false,savingId:'',outputs:this.data.outputs.map(item=>({...item,loading:false}))});},
  onUnload(){this.alive=false;this.imageIdentity++;this.imagePreviews?.reset();this.onHide();this.unsubscribe?.();},
  current(epoch:number,owner:string):boolean{return this.alive&&this.visible&&this.epoch===epoch&&this.owner===owner&&getAuth().snapshot().ownerId===owner;},
  async load(event?:TapEvent){
    if(event?.currentTarget)this.imagePreviews?.retryFailures();
    if(!this.owner||!this.data.authenticated)return;
    const owner=this.owner,epoch=++this.epoch;this.poller?.stop();this.setData({loading:true,error:''});
    try{
      const [catalog,assets,roles]=await Promise.all([getWorkspace().models(),getWorkspace().assets(),new RolesApi(getWorkspace()).list()]);
      if(!this.current(epoch,owner))return;
      this.catalog=catalog;this.allAssets=assets;this.allRoles=roles;const choices=roles.filter(role=>!role.archived&&role.data.authorized===true);this.setData({roles:choices.map(role=>({id:role.id,title:role.title})),roleNames:['请选择角色形象',...choices.map(role=>role.title)]});
      let draft=loadImageSet(wx,owner);
      if(this.pickerExpected){const selected=readAssetSelection(wx,owner);draft=reviseImageSet(draft,{...draft.creation,assetIds:selected.assetIds,assetRoles:selected.assetRoles,roleIds:retainedRoleBindings(draft.creation.roleIds||[],selected.assetIds,this.allRoles)});this.pickerExpected=false;}
      this.render(draft);
      const taskId=this.queryTaskId||this.restoredTaskId||this.ledger.latest(owner)||this.data.taskId;
      if(taskId){
        const task=await getWorkspace().task(taskId);if(!this.current(epoch,owner))return;
        if(task.id!==taskId)throw new Error('返回的任务编号不匹配，请从任务中心重新打开');
        if(!['image-plan','image-set'].includes(task.tool))throw new Error('此任务不属于商品分析或商详套图');
        this.setData({taskId:task.id});
        if(this.queryTaskId){
          this.queryTaskId='';this.restoredTaskId=task.id;this.setData({task,taskId:task.id});
          try{draft=imageSetFromTask(task,this.catalog.images,this.allAssets,this.allRoles);this.render(draft);this.setData({restorationBlocked:false});}catch(error){this.setData({restorationBlocked:true,error:task.mode==='mock'&&task.tool==='image-plan'?'本地模拟未调用AI，未产生可确认的商品分析方案。请新建套图后选择在线服务重新分析。':message(error)+' 此任务暂以只读方式查看，请新建套图后继续。'});}
        }
        this.syncTask(task);if(isActiveTask(task.status))this.poller?.start(owner);
      }
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner))this.setData({loading:false});}
  },
  render(next:ImageSetDraft){
    const models=[...this.catalog.images].sort((a,b)=>({live:0,mock:1,unavailable:2}[a.executionMode]-{live:0,mock:1,unavailable:2}[b.executionMode]));
    const model=models.find(item=>item.id===next.creation.modelId)||(!next.creation.modelId&&!next.creation.requireModelSelection?(models.find(item=>item.executionMode!=='unavailable')||models[0]):undefined);
    const draft=model&&!next.creation.modelId&&!next.creation.requireModelSelection?reviseImageSet(next,applyModel(next.creation,model)):next;
    const ratios=model?.capabilities.ratios||[],resolutions=model?.capabilities.resolutions||[];
    const materials=draft.creation.assetIds.map(id=>this.allAssets.find(asset=>asset.id===id&&!asset.archived)).filter((asset):asset is Asset=>!!asset);
    this.setData({draft,boundRoleNames:(draft.creation.roleIds||[]).map(id=>this.allRoles.find(role=>role.id===id)?.title||'原角色已失效').join('、')||'未绑定',models,modelNames:models.map(item=>item.name+(item.executionMode==='mock'?' · 本地模拟':item.executionMode==='unavailable'?' · 暂不可用':'')),modelIndex:Math.max(0,models.findIndex(item=>item.id===model?.id)),modelName:model?.name||'暂无图片模型',modelState:model?.executionMode==='mock'?'本地模拟':model?.executionMode==='live'?'已连接':'暂不可用',unavailable:!model||model.executionMode==='unavailable',
      ratios,ratioIndex:Math.max(0,ratios.indexOf(draft.creation.ratio)),resolutions,resolutionIndex:Math.max(0,resolutions.findIndex(value=>value.toLowerCase()===draft.creation.resolution.toLowerCase())),formatIndex:Math.max(0,['png','jpeg','webp'].indexOf(draft.creation.format)),qualityIndex:Math.max(0,['standard','high','ultra'].indexOf(draft.creation.quality)),languageIndex:Math.max(0,this.data.languages.indexOf(draft.creation.language)),
      modules:IMAGE_SET_MODULES.map((name,index)=>({index,name,count:draft.counts[index],prompt:draft.plan?.modules[index]?.prompt||''})),total:draft.counts.reduce((sum,count)=>sum+count,0),materials:materials.map(asset=>({id:asset.id,name:asset.name,role:roleLabels[materialRole(asset,draft.creation.assetRoles)]})),referenceHint:model?`最多${model.capabilities.maxImages}张图片参考，至少一张须指定为商品。`:'请选择模型',
      planFields:draft.plan?fields.map(([key,label,maximum])=>({key,label,maximum,value:draft.plan![key]})):[],sellingPointsText:draft.plan?.sellingPoints.join('\n')||''});
    if(this.owner)saveImageSet(wx,this.owner,draft);
    this.syncReceipts();
  },
  imageRequestCurrent(request:ImagePreviewRequest):boolean{return this.current(request.generation,request.owner)&&request.identity===this.imageIdentity&&!!this.data.task?.outputs.some(asset=>asset.id===request.asset.id);},
  imageLoader():ImagePreviewQueue {if(!this.imagePreviews)this.imagePreviews=new ImagePreviewQueue(request=>this.imageRequestCurrent(request),(request,refresh)=>this.loadOutputImage(request,refresh));return this.imagePreviews;},
  queueOutputImages(){if(!this.visible||!this.owner||!this.data.task){this.imagePreviews?.clear();return;}this.imageLoader().replace(this.data.task.outputs.filter(asset=>asset.mime.startsWith('image/')).slice(0,6).filter(asset=>!this.data.outputs.find(item=>item.id===asset.id)?.path).map(asset=>({asset,owner:this.owner,identity:this.imageIdentity,generation:this.epoch})));},
  async loadOutputImage(request:ImagePreviewRequest,refresh:boolean){if(!this.imageRequestCurrent(request))return;const id=request.asset.id;this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:true,error:''}:item)});try{const path=await getWorkspace().media(request.asset,refresh?{refresh:true}:undefined);if(!this.imageRequestCurrent(request))return;this.imageLoader().succeeded(id);this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,path,loading:false,error:''}:item)});}catch(error){if(request.identity===this.imageIdentity&&this.owner===request.owner&&getAuth().snapshot().ownerId===request.owner&&this.data.task?.outputs.some(asset=>asset.id===id))this.imageLoader().failures.add(id);if(this.imageRequestCurrent(request))this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:false,error:message(error)}:item)});}},
  mediaError(event:TapEvent){const{id,src}=event.currentTarget.dataset,item=this.data.outputs.find(item=>item.id===id);if(!this.current(this.epoch,this.owner)||!item||!src||item.path!==src)return;this.imageLoader().failures.add(id);this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,path:'',loading:false,error:'预览加载失败，请重试'}:item)});},
  syncReceipts(){
    if(!this.owner)return;
    try{
      const analysis=this.ledger.read(this.owner,'analysis'),generation=this.ledger.read(this.owner,'generate');
      const outputs=this.data.outputs.map(item=>{const intent=this.ledger.read(this.owner,`edit:${item.id}`);return {...item,editState:intent?.state||'',editTaskId:intent?.taskId||''};});
      this.setData({analysisState:analysis?.state||'',generationState:generation?.state||'',analysisTaskId:analysis?.taskId||'',generationTaskId:generation?.taskId||'',unknown:[analysis,generation].some(item=>item?.state==='unknown'||item?.state==='submitting')||outputs.some(item=>['unknown','submitting'].includes(item.editState)),storageBlocked:false,outputs});
    }catch(error){this.setData({storageBlocked:true,unknown:true,error:message(error)});}
  },
  syncTask(task:CreativeTask){
    if(!this.visible||!this.owner||getAuth().snapshot().ownerId!==this.owner)return;
    if(!['image-plan','image-set'].includes(task.tool))return;
    if(this.data.taskId&&task.id!==this.data.taskId)return;
    const old=this.data.outputs;
    this.setData({task,taskId:task.id,taskStatus:statusLabel(task.status),taskMode:modeLabel(task.mode),working:isActiveTask(task.status),outputs:task.outputs.filter(asset=>asset.mime.startsWith('image/')).map(asset=>{const previous=old.find(item=>item.id===asset.id);return {id:asset.id,name:asset.name,label:asset.moduleIndex===undefined?asset.name:`${IMAGE_SET_MODULES[asset.moduleIndex]||'套图'} · 第${(asset.itemIndex||0)+1}张`,path:previous?.path||'',loading:previous?.loading||false,error:previous?.error||(this.imagePreviews?.failures.has(asset.id)?'预览加载失败，请重试':''),editInstruction:previous?.editInstruction||'',editState:'',editTaskId:''};})});
    this.queueOutputImages();
    const receipt=this.ledger.read(this.owner,'analysis');
    if(task.tool==='image-plan'&&task.status==='succeeded'&&this.data.draft.appliedPlanTaskId!==task.id&&(receipt?.taskId===task.id||this.restoredTaskId===task.id)&&this.data.draft.analysisFingerprint===imageSetFingerprint(this.data.draft)){
      try{const plan=planFromTask(task,this.data.draft.counts);this.render({...this.data.draft,plan,planConfirmed:false,appliedPlanTaskId:task.id});}
      catch(error){this.setData({error:task.mode==='mock'?'本地模拟未调用AI，未产生可确认的商品分析方案。不会据此生成商品图。':message(error)});}
    }
    this.syncReceipts();
  },
  change(patch:Partial<CreationDraft>){if(this.locked())return;try{this.render(reviseImageSet(this.data.draft,{...this.data.draft.creation,...patch}));this.setData({error:''});}catch(error){this.setData({error:message(error)});}},
  locked():boolean{return this.data.busy||this.data.loading||this.data.working||!!this.data.generationState||this.data.storageBlocked||this.data.restorationBlocked;},
  changePrompt(event:InputEvent){this.change({prompt:event.detail.value});},
  changeModel(event:PickerEvent){const model=this.data.models[Number(event.detail.value)];if(model&&!this.locked())try{this.render(reviseImageSet(this.data.draft,applyModel(this.data.draft.creation,model)));}catch(error){this.setData({error:message(error)});}},
  changeRatio(event:PickerEvent){this.change({ratio:this.data.ratios[Number(event.detail.value)]});},
  changeResolution(event:PickerEvent){this.change({resolution:this.data.resolutions[Number(event.detail.value)]});},
  changeFormat(event:PickerEvent){this.change({format:['png','jpeg','webp'][Number(event.detail.value)]});},
  changeQuality(event:PickerEvent){this.change({quality:['standard','high','ultra'][Number(event.detail.value)]});},
  changeLanguage(event:PickerEvent){this.change({language:this.data.languages[Number(event.detail.value)]});},
  changeCount(event:PickerEvent){if(this.locked())return;const index=Number(event.currentTarget.dataset.index),count=Number(event.detail.value);if(!Number.isInteger(index)||index<0||index>8||!Number.isInteger(count)||count<0||count>8)return;const counts=[...this.data.draft.counts];counts[index]=count;if(counts.reduce((sum,value)=>sum+value,0)>20){this.setData({error:'套图总计最多20张，请先减少其它模块数量'});return;}this.render(reviseImageSet(this.data.draft,this.data.draft.creation,counts));},
  useCurrentModel(){const model=this.data.models[this.data.modelIndex];if(model&&!this.locked())try{this.render(reviseImageSet(this.data.draft,applyModel(this.data.draft.creation,model)));}catch(error){this.setData({error:message(error)});}},
  chooseRole(event:PickerEvent){if(this.locked())return;const role=this.allRoles.find(role=>role.id===this.data.roles[Number(event.detail.value)-1]?.id);if(!role)return;try{const creation=bindCreationRole(this.data.draft.creation,role,this.allAssets,this.catalog.images.find(model=>model.id===this.data.draft.creation.modelId));this.render(reviseImageSet(this.data.draft,creation));}catch(error){this.setData({error:message(error)});}},
  clearRoles(){this.change({roleIds:[]});},
  selectMaterials(){if(this.locked()||!this.owner)return;writeAssetSelection(wx,this.owner,this.data.draft.creation);this.pickerExpected=true;wx.navigateTo({url:'/pages/assets/picker?select=1'});},
  removeMaterial(event:TapEvent){const id=event.currentTarget.dataset.id,assetRoles={...this.data.draft.creation.assetRoles};delete assetRoles[id];const assetIds=this.data.draft.creation.assetIds.filter(value=>value!==id);this.change({assetIds,assetRoles,roleIds:retainedRoleBindings(this.data.draft.creation.roleIds||[],assetIds,this.allRoles)});},
  changePlan(event:InputEvent){if(this.locked()||!this.data.draft.plan)return;const field=event.currentTarget.dataset.field;let plan={...this.data.draft.plan};if(field==='sellingPoints')plan.sellingPoints=event.detail.value.split('\n');else if(fields.some(item=>item[0]===field))plan={...plan,[field]:event.detail.value};else return;this.render({...this.data.draft,plan,planConfirmed:false});},
  changeModulePlan(event:InputEvent){if(this.locked()||!this.data.draft.plan)return;const index=Number(event.currentTarget.dataset.index);if(!Number.isInteger(index)||index<0||index>8)return;const plan:ImageSetPlan={...this.data.draft.plan,modules:this.data.draft.plan.modules.map((module,i)=>i===index?{...module,prompt:event.detail.value}:module)};this.render({...this.data.draft,plan,planConfirmed:false});},
  confirmPlan(){if(this.locked())return;try{const plan=checkedImageSetPlan(this.data.draft.plan,this.data.draft.counts);if(this.data.draft.analysisFingerprint!==imageSetFingerprint(this.data.draft))throw new Error('商品素材或设置已改变，请重新分析');this.render({...this.data.draft,plan,planConfirmed:true});this.setData({error:''});}catch(error){this.setData({error:message(error)});}},
  async perform(scope:ImageSetScope,input:CreativeInput){
    if(this.data.busy||this.data.loading||this.data.working||!this.owner||this.data.storageBlocked)return;
    const owner=this.owner,epoch=this.epoch;this.setData({busy:true,error:''});
    try{
      const previous=this.ledger.read(owner,scope);
      if(previous&&!(scope==='analysis'&&previous.state==='known')){this.syncReceipts();if(previous.taskId)wx.navigateTo({url:'/pages/task-detail/task-detail?id='+previous.taskId});else this.openTasks();return;}
      validateRoleBindings(input.roleIds||[],input.assetIds,input.assetRoles||{},this.allRoles,this.allAssets);
      const quote=await getWorkspace().quote(input);if(!this.current(epoch,owner))return;
      if(!validQuote(quote))throw new Error('无法确认本次报价，请稍后再试');
      if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('当前积分不足，请先检查账号余额');
      const model=this.catalog.images.find(item=>item.id===input.settings.modelId);
      const pricing=textQuotePrice(quote)??(scope==='analysis'?(quote.reason==='mock'?'本地模拟，不调用真实AI；分析不会产生真实商品方案。':(quote.enabled?`本次最高预占${quote.credits}积分。`:'本次未启用积分计费。')+'分析模式以后台任务记录为准。'):model?.executionMode==='mock'?'本地模拟，不调用真实AI。':quote.enabled?`本次预计${quote.credits}积分。`:'本次未启用积分计费，模型调用仍可能产生费用。');
      const title=scope==='analysis'?'确认分析商品':scope==='generate'?'确认生成全套':'确认修改此图';
      const extra=scope==='analysis'?'只分析商品事实与九模块方案，不生成商品图。':scope==='generate'?`已确认方案，共${this.data.total}张，每张独立生成。`:'只修改选中的一张图片，其余原图保留。';
      if(!await confirm(title,(previous?'将创建新的分析任务。\n':'')+extra+'\n'+pricing)||!this.current(epoch,owner))return;
      if(previous)this.ledger.clear(owner,scope);
      this.restoredTaskId='';
      if(scope==='analysis'){const draft={...this.data.draft,plan:undefined,planConfirmed:false,analysisFingerprint:imageSetFingerprint(this.data.draft),appliedPlanTaskId:''};this.render(draft);}
      const task=await this.ledger.submit(owner,scope,async()=>{
        if(!this.current(epoch,owner))throw new Error('页面或登录状态已改变，请重新打开套图页');
        const result=await getWorkspace().generate({...input,quoteFingerprint:quote.fingerprint});
        if(result.tool!==input.tool)throw new Error('任务类型未确认，请核对任务中心');return result;
      });
      if(this.current(epoch,owner)){this.setData({taskId:task.id});this.syncTask(task);if(isActiveTask(task.status))this.poller?.start(owner);}
    }catch(error){if(this.current(epoch,owner)){this.syncReceipts();this.setData({error:message(error)});}}
    finally{if(this.current(epoch,owner))this.setData({busy:false});}
  },
  analyze(){if(this.locked())return;try{return this.perform('analysis',imageSetInput(this.data.draft,this.catalog.images.find(model=>model.id===this.data.draft.creation.modelId),this.allAssets,true,this.allRoles));}catch(error){this.setData({error:message(error)});}},
  generate(){if(this.locked())return;try{return this.perform('generate',imageSetInput(this.data.draft,this.catalog.images.find(model=>model.id===this.data.draft.creation.modelId),this.allAssets,false,this.allRoles));}catch(error){this.setData({error:message(error)});}},
  changeEdit(event:InputEvent){if(this.data.busy||this.data.working)return;const id=event.currentTarget.dataset.id;this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,editInstruction:event.detail.value}:item)});},
  edit(event:TapEvent){if(this.data.busy||this.data.working)return;const id=event.currentTarget.dataset.id,task=this.data.task,output=task?.outputs.find(asset=>asset.id===id),view=this.data.outputs.find(item=>item.id===id);if(!task||!output||!view)return;try{return this.perform(`edit:${id}`,editImageSetInput(task,output,view.editInstruction,this.catalog.images,this.allAssets,this.allRoles));}catch(error){this.setData({error:message(error)});}},
  async preview(event:TapEvent){const id=event.currentTarget.dataset.id,asset=this.data.task?.outputs.find(item=>item.id===id);if(!asset||this.data.outputs.find(item=>item.id===id)?.loading)return;const owner=this.owner,epoch=this.epoch,refresh=!!this.data.outputs.find(item=>item.id===id)?.error||this.imagePreviews?.failures.has(id)===true;this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:true,error:''}:item)});try{const path=await getWorkspace().media(asset,refresh?{refresh:true}:undefined);if(!this.current(epoch,owner))return;this.imagePreviews?.succeeded(id);this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,path,loading:false,error:''}:item)});wx.previewImage({current:path,urls:[path]});}catch(error){if(this.current(epoch,owner)){this.imageLoader().failures.add(id);this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,loading:false,error:message(error)}:item),error:message(error)});}}},
  async save(event:TapEvent){const asset=this.data.task?.outputs.find(item=>item.id===event.currentTarget.dataset.id);if(!asset||this.data.savingId)return;const owner=this.owner,epoch=this.epoch;this.setData({savingId:asset.id});try{await getWorkspace().saveToAlbum(asset);if(this.current(epoch,owner))wx.showToast({title:'已保存到相册',icon:'success'});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({savingId:''});}},
  async newSet(){if(this.data.busy||!this.owner)return;const owner=this.owner,epoch=this.epoch;if(!await confirm('新建商详套图',this.data.unknown?'存在结果未知的提交，请先核对任务中心。新建将开启新的创作，可能再次计费。':'新建将清空本地方案，原任务和图片仍保留在任务中心。')||!this.current(epoch,owner))return;this.epoch++;this.queryTaskId='';this.restoredTaskId='';this.poller?.stop();this.ledger.reset(owner);this.setData({task:null,taskId:'',outputs:[],working:false,restorationBlocked:false});this.render(blankImageSet());this.setData({error:''});},
  openTasks(){wx.switchTab({url:'/pages/tasks/tasks'});},openTask(){if(this.data.taskId)wx.navigateTo({url:'/pages/task-detail/task-detail?id='+this.data.taskId});else this.openTasks();},login(){wx.navigateTo({url:'/pages/login/login'});},
});
