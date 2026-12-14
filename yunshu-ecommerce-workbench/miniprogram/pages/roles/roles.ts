import { getMotionPreference } from '../../lib/motion';
import { config } from '../../config';
import { getAuth,getWorkspace,configurationError } from '../../lib/runtime';
import type { Asset,CreativeTask } from '../../lib/business';
import { validQuote } from '../../lib/creation';
import { TaskPoller,isActiveTask,statusLabel } from '../../lib/task-poller';
import { ROLE_CATEGORIES,RolesApi,RoleLocalStore,blankRole,isResourceId,newRequestId,normalizeRoleDraft,roleDraft,roleMaterialLocked,roleWrite } from '../../lib/roles';
import type { RoleDraft,RoleRecord,RolePreset,RoleRegistration,RegistrationConfig } from '../../lib/roles';

const message=(error:unknown):string=>error instanceof Error?error.message:'操作未完成，请稍后核对';
const confirm=(title:string,content:string):Promise<boolean>=>new Promise(resolve=>wx.showModal({title,content,confirmText:'确认',cancelText:'取消',success:value=>resolve(value.confirm),fail:()=>resolve(false)}));
const statusNames:Record<string,string>={registering:'正在提交',processing:'云端处理中',ready:'云端角色就绪',failed:'创建失败',submission_unknown:'提交结果待核对'};
const slotNames=['正脸图（必选）','左侧脸','右侧脸','特征图一','特征图二','特征图三'];
type PickerKind='image'|'audio'|'video';

Page({
  data:{reduceMotion:getMotionPreference(wx),authenticated:false,checking:true,loading:false,busy:false,error:configurationError(),notice:'',search:'',showArchived:false,
    roles:[] as {id:string;title:string;category:string;registered:string;voice:boolean;archived:boolean}[],presets:[] as RolePreset[],
    editor:false,draft:blankRole(),hasDraft:false,categories:['未分类',...ROLE_CATEGORIES],categoryIndex:0,
    slots:slotNames.map((name,index)=>({index,name,id:'',assetName:'尚未选择'})),audioName:'未选择录音',audioNeedsInspection:false,videoName:'未选择原视频',materialLocked:false,saveState:'',
    registration:null as RoleRegistration|null,registrationStatus:'尚未注册云端角色',registrationConfigured:false,registrationChecked:false,registrationState:'',recordMinimum:3,
    pickerOpen:false,pickerKind:'image' as PickerKind,pickerTitle:'选择图片',pickerAssets:[] as {id:string;name:string;description:string}[],pickerSlot:0,
    frames:[] as {id:string;name:string;time:string;selected:boolean}[],audioOutputs:[] as {id:string;name:string}[],mediaTaskId:'',mediaTaskStatus:'',mediaTaskActive:false,
    preview:null as {path:string;kind:string;name:string}|null,recording:false,recordedPath:'',recordedDuration:0},
  owner:'',epoch:0,selection:0,alive:true,visible:false,queryRoleId:'',allRoles:[] as RoleRecord[],allAssets:[] as Asset[],registrationConfig:null as RegistrationConfig|null,
  store:new RoleLocalStore(wx,config.apiBaseUrl),poller:undefined as TaskPoller<CreativeTask>|undefined,registrationPoller:undefined as TaskPoller<RoleRegistration|null>|undefined,
  recorder:undefined as ReturnType<typeof wx.getRecorderManager>|undefined,recordTicket:undefined as {owner:string;selection:number}|undefined,recordSaveRequested:false,recorderStopping:false,
  stopHandler:undefined as ((value:{tempFilePath:string;duration:number;fileSize:number})=>void)|undefined,errorHandler:undefined as ((value:{errMsg?:string})=>void)|undefined,
  unsubscribe:undefined as (()=>void)|undefined,
  api():RolesApi{return new RolesApi(getWorkspace());},
  onLoad(query:{roleId?:string}){
    this.queryRoleId=isResourceId(query.roleId)?query.roleId:'';
    if(configurationError()){this.setData({checking:false});return;}
    this.unsubscribe=getAuth().subscribe(state=>{
      const owner=state.authenticated?state.ownerId:'';
      if(owner!==this.owner){this.epoch++;this.selection++;this.stopRecording();this.poller?.stop();this.registrationPoller?.stop();this.owner=owner;this.allRoles=[];this.allAssets=[];
        this.setData({roles:[],presets:[],editor:false,draft:blankRole(),hasDraft:false,slots:slotNames.map((name,index)=>({index,name,id:'',assetName:'尚未选择'})),audioName:'未选择录音',videoName:'未选择原视频',materialLocked:false,saveState:'',registration:null,registrationState:'',registrationStatus:'尚未注册云端角色',pickerOpen:false,pickerAssets:[],frames:[],audioOutputs:[],mediaTaskId:'',mediaTaskActive:false,preview:null,busy:false,loading:false,recordedPath:'',notice:'',error:''});
        if(owner){try{const cached=this.store.draft<RoleDraft>(owner,'role');if(cached)this.setData({draft:normalizeRoleDraft(cached),hasDraft:true});}catch(error){this.setData({error:message(error)});}if(this.visible)void this.load();}
      }
      this.setData({authenticated:state.authenticated,checking:state.checking||!state.initialized});
    });
  },
  onShow(){this.setData({reduceMotion:getMotionPreference(wx)});this.visible=true;if(this.owner&&!configurationError())void this.load();},
  onHide(){this.visible=false;this.epoch++;this.stopRecording();this.poller?.stop();this.registrationPoller?.stop();this.setData({busy:false,loading:false,preview:null});},
  onUnload(){this.alive=false;this.selection++;this.onHide();if(this.stopHandler)this.recorder?.offStop?.(this.stopHandler);if(this.errorHandler)this.recorder?.offError?.(this.errorHandler);this.unsubscribe?.();},
  current(epoch:number,owner:string):boolean{return this.alive&&this.visible&&this.epoch===epoch&&this.owner===owner&&getAuth().snapshot().authenticated&&getAuth().snapshot().ownerId===owner;},
  sameSelection(owner:string,selection:number):boolean{return this.alive&&this.owner===owner&&this.selection===selection&&getAuth().snapshot().authenticated&&getAuth().snapshot().ownerId===owner;},
  background(work:Promise<unknown>){const owner=this.owner,epoch=this.epoch,selection=this.selection;void work.catch(error=>{if(this.current(epoch,owner)&&selection===this.selection)this.setData({error:message(error)});});},
  previous():RoleRecord|null{return this.allRoles.find(role=>role.id===this.data.draft.id)||null;},
  saveScope(draft?:RoleDraft):string{const value=draft||this.data.draft;return 'save:'+(value.id||value.localId);},
  renderDraft(draft:RoleDraft,persist=true){
    if(persist)this.store.saveDraft(this.owner,'role',draft);
    const previous=this.allRoles.find(role=>role.id===draft.id)||null,save=this.owner?this.store.read(this.owner,this.saveScope(draft)):undefined;
    const registration=this.data.registration?.roleId===draft.id?this.data.registration:null,registrationIntent=draft.id?this.store.read(this.owner,'register:'+draft.id):undefined;
    this.setData({draft,hasDraft:true,categoryIndex:Math.max(0,this.data.categories.indexOf(draft.category||'未分类')),
      slots:slotNames.map((name,index)=>({index,name,id:draft.imageIds[index]||'',assetName:this.allAssets.find(asset=>asset.id===draft.imageIds[index]&&!asset.archived)?.name||(draft.imageIds[index]?'素材已失效':'尚未选择')})),
      audioName:this.allAssets.find(asset=>asset.id===draft.audioId&&!asset.archived)?.name||(draft.audioId?'录音已失效':'未选择录音'),audioNeedsInspection:!!draft.audioId&&!Number.isFinite(this.allAssets.find(asset=>asset.id===draft.audioId&&!asset.archived)?.duration),videoName:this.allAssets.find(asset=>asset.id===draft.sourceVideoId&&!asset.archived)?.name||(draft.sourceVideoId?'视频已失效':'未选择原视频'),
      materialLocked:roleMaterialLocked(previous)||!!registration&&['registering','processing','ready','submission_unknown'].includes(registration.status)||!!registrationIntent&&['unknown','submitting'].includes(registrationIntent.state),saveState:save?.state||''});
  },
  renderList(){const query=this.data.search.trim().toLowerCase();this.setData({roles:this.allRoles.filter(role=>(this.data.showArchived||!role.archived)&&(!query||(role.title+' '+(role.data.category||'')).toLowerCase().includes(query))).map(role=>({id:role.id,title:role.title,category:role.data.category||(role.data.synthetic?'AI虚构人物参考':'角色参考档案'),registered:statusNames[role.data.registration?.status||'']||'图片参考',voice:!!role.data.voice?.id,archived:role.archived}))});},
  async load(){
    if(!this.owner||!this.visible||this.data.loading)return;const owner=this.owner,epoch=++this.epoch;this.poller?.stop();this.registrationPoller?.stop();this.setData({loading:true,error:''});
    try{
      const [roles,assets,configResult,presetsResult,health]=await Promise.all([this.api().list(this.data.showArchived),getWorkspace().assets(),this.api().registrationConfig().catch(()=>null),this.api().presets().catch(()=>[]),this.api().health().catch(()=>null)]);
      if(!this.current(epoch,owner))return;this.allRoles=roles;this.allAssets=assets;this.registrationConfig=configResult;this.setData({registrationConfigured:configResult?.configured===true,registrationChecked:configResult!==null,presets:presetsResult,recordMinimum:health?.limits?.cloneMinSeconds||(health?.provider==='minimax'?10:3)});this.renderList();
      if(this.queryRoleId){const role=roles.find(item=>item.id===this.queryRoleId)||await this.api().role(this.queryRoleId);if(!this.current(epoch,owner))return;this.queryRoleId='';this.openRecord(role);}
      if(this.data.editor){this.renderDraft(this.data.draft,false);await this.readRegistration();if(!this.current(epoch,owner))return;await this.restoreMedia();}
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner))this.setData({loading:false});}
  },
  changeSearch(event:InputEvent){this.setData({search:event.detail.value});this.renderList();},
  changeArchived(event:SwitchEvent){if(this.data.busy)return;this.setData({showArchived:event.detail.value});void this.load();},
  openRecord(role:RoleRecord){this.stopRecording();this.selection++;this.registrationPoller?.stop();this.poller?.stop();if(!this.allRoles.some(item=>item.id===role.id))this.allRoles.push(role);this.setData({editor:true,registration:null,registrationState:'',frames:[],audioOutputs:[],mediaTaskId:'',notice:'',error:'',recordedPath:''});this.renderDraft(roleDraft(role));},
  openRole(event:TapEvent){if(this.data.busy)return;const role=this.allRoles.find(item=>item.id===event.currentTarget.dataset.id);if(role?.archived){this.setData({error:'请先恢复此归档角色再编辑或使用'});return;}if(role){this.openRecord(role);this.background(this.readRegistration());this.background(this.restoreMedia());}},
  continueDraft(){if(this.data.busy||!this.owner)return;try{const value=this.store.draft<RoleDraft>(this.owner,'role');if(value){this.stopRecording();this.selection++;this.setData({editor:true,registration:null,error:'',notice:''});this.renderDraft(normalizeRoleDraft(value),false);this.background(this.readRegistration());this.background(this.restoreMedia());}}catch(error){this.setData({error:message(error)});}},
  async newRole(){if(this.data.busy||!this.owner)return;const owner=this.owner,epoch=this.epoch;if(this.data.editor&&!await confirm('新建角色档案','当前草稿将替换为空白档案。结果未知时请先核对角色列表，原角色与任务不会删除。'))return;if(!this.current(epoch,owner))return;this.selection++;this.stopRecording();this.poller?.stop();this.registrationPoller?.stop();this.setData({editor:true,registration:null,registrationState:'',frames:[],audioOutputs:[],mediaTaskId:'',mediaTaskActive:false,notice:'',error:'',recordedPath:''});this.renderDraft(blankRole());},
  closeEditor(){if(this.data.busy||this.data.recording)return;this.selection++;this.poller?.stop();this.registrationPoller?.stop();this.setData({editor:false,pickerOpen:false,preview:null});},
  change(patch:Partial<RoleDraft>,material=false){if(!this.owner||this.data.busy||['submitting','unknown'].includes(this.data.saveState)||material&&this.data.materialLocked)return;try{this.renderDraft({...this.data.draft,...(material&&patch.authorized===undefined?{authorized:false}:{}),...patch});this.setData({error:''});}catch(error){this.setData({error:message(error)});}},
  changeName(event:InputEvent){this.change({title:event.detail.value});},changeCategory(event:PickerEvent){this.change({category:this.data.categories[Number(event.detail.value)]==='未分类'?'':this.data.categories[Number(event.detail.value)]});},
  changeAuthorization(event:CheckboxEvent){this.change({authorized:event.detail.value.includes('authorized')},true);},
  openPicker(event:TapEvent){if(this.data.busy||this.data.materialLocked||['unknown','submitting'].includes(this.data.saveState))return;const kind=event.currentTarget.dataset.kind as PickerKind;if(!['image','audio','video'].includes(kind))return;this.setData({pickerKind:kind,pickerSlot:Number(event.currentTarget.dataset.slot)||0,pickerOpen:true,pickerTitle:kind==='image'?'选择人物参考图':kind==='video'?'选择原参考视频':'选择参考录音',pickerAssets:this.allAssets.filter(asset=>!asset.archived&&asset.mime.startsWith(kind+'/')).map(asset=>({id:asset.id,name:asset.name,description:asset.duration?asset.duration.toFixed(1)+'秒':kind==='image'?'图片':'时长待核验'}))});},
  closePicker(){this.setData({pickerOpen:false});},
  chooseAsset(event:TapEvent){const asset=this.allAssets.find(item=>item.id===event.currentTarget.dataset.id&&!item.archived&&item.mime.startsWith(this.data.pickerKind+'/'));if(!asset)return;this.adoptAsset(asset,this.data.pickerKind,this.data.pickerSlot);},
  adoptAsset(asset:Asset,kind:PickerKind,slot=0,method:'image'|'video'|'camera'='video'){
    if(this.data.materialLocked)return;if(kind==='image'){const imageIds=[...this.data.draft.imageIds];imageIds[slot]=asset.id;this.change({imageIds},true);}
    else if(kind==='audio')this.change({audioId:asset.id},true);else {this.change({sourceVideoId:asset.id,creationMethod:method},true);this.poller?.stop();this.setData({frames:[],audioOutputs:[],mediaTaskId:'',mediaTaskStatus:''});}
    this.setData({pickerOpen:false});
  },
  clearReference(event:TapEvent){const kind=event.currentTarget.dataset.kind;if(kind==='image'){const imageIds=[...this.data.draft.imageIds];imageIds[Number(event.currentTarget.dataset.slot)]=null;this.change({imageIds},true);}else if(kind==='audio')this.change({audioId:''},true);else this.change({sourceVideoId:'',creationMethod:'image'},true);},
  chooseNative(event:TapEvent){
    if(this.data.busy||this.data.materialLocked||!this.owner)return;const kind=event.currentTarget.dataset.kind as 'image'|'video',camera=event.currentTarget.dataset.camera==='1';if(!['image','video'].includes(kind))return;
    const owner=this.owner,selection=this.selection,slot=Number(event.currentTarget.dataset.slot)||0;
    wx.chooseMedia({count:1,mediaType:[kind],sourceType:[camera?'camera':'album'],maxDuration:60,success:result=>{const file=result.tempFiles[0];if(!file||!this.sameSelection(owner,selection))return;if(!Number.isFinite(file.size)||file.size<=0||file.size>(kind==='video'?100:20)*1024*1024){this.setData({error:'所选文件为空或超过图片20MB、视频100MB限制'});return;}void this.uploadFile(file.tempFilePath,kind,{duration:file.duration,width:file.width,height:file.height},slot,camera?'camera':'video',owner,selection);},fail:error=>{if(this.sameSelection(owner,selection)&&!error.errMsg?.includes('cancel'))this.setData({error:'未能选择素材，请检查相册或相机授权后重试'});}});
  },
  importAudio(){if(this.data.busy||this.data.materialLocked||!this.owner)return;const owner=this.owner,selection=this.selection;wx.chooseMessageFile({count:1,type:'file',extension:['mp3','wav','m4a','aac','ogg'],success:result=>{const file=result.tempFiles[0];if(!file||!this.sameSelection(owner,selection))return;if(file.size<=0||file.size>20*1024*1024){this.setData({error:'参考录音需为非空且不超过20MB的文件'});return;}void this.uploadFile(file.path,'audio',{},0,'video',owner,selection);},fail:error=>{if(this.sameSelection(owner,selection)&&!error.errMsg?.includes('cancel'))this.setData({error:'录音文件未能导入'});}});},
  async uploadFile(path:string,kind:PickerKind,metadata:Record<string,unknown>,slot:number,method:'image'|'video'|'camera',owner:string,selection:number){
    if(!this.sameSelection(owner,selection)||this.data.busy)return;this.epoch++;this.poller?.stop();this.registrationPoller?.stop();this.setData({busy:true,loading:false,error:''});
    let audioUploaded=false;
    try{let asset=await getWorkspace().upload(path,kind==='image'?'person':kind==='video'?'reference':'audio',metadata);if(!this.sameSelection(owner,selection)||!this.visible)return;
      if(kind==='audio'){audioUploaded=true;const inspected=await this.api().inspectAudio(asset.id);if(inspected.id!==asset.id||!inspected.mime.startsWith('audio/')||!Number.isFinite(inspected.duration)||inspected.duration!<=0)throw new Error('后台未返回可确认的真实录音时长');asset=inspected;}
      if(!this.sameSelection(owner,selection)||!this.visible)return;this.allAssets=[asset,...this.allAssets.filter(item=>item.id!==asset.id)];this.setData({busy:false});this.adoptAsset(asset,kind,slot,method);this.setData({notice:'素材已保存到云枢视频后台。相册和录音中的其他文件不会上传。'});}
    catch(error){if(this.sameSelection(owner,selection)&&this.visible)this.setData({error:(audioUploaded?'录音已上传，但时长核验未完成；请刷新素材后重新核验。 ':'')+message(error)});}finally{if(this.sameSelection(owner,selection)&&this.visible)this.setData({busy:false});}
  },
  async verifyAudio(){const audioId=this.data.draft.audioId;if(!audioId||this.data.busy)return;this.epoch++;const owner=this.owner,epoch=this.epoch,selection=this.selection;this.setData({busy:true,loading:false,error:''});try{const asset=await this.api().inspectAudio(audioId);if(!this.current(epoch,owner)||selection!==this.selection)return;if(asset.id!==audioId||!asset.mime.startsWith('audio/')||!Number.isFinite(asset.duration)||asset.duration!<=0)throw new Error('后台未返回真实录音时长');this.allAssets=[asset,...this.allAssets.filter(item=>item.id!==audioId)];this.renderDraft(this.data.draft,false);this.setData({notice:'原录音已按实际文件核验：'+asset.duration!.toFixed(1)+'秒。'});}catch(error){if(this.current(epoch,owner)&&selection===this.selection)this.setData({error:'录音时长核验失败，请重新选择有效文件。 '+message(error)});}finally{if(this.current(epoch,owner)&&selection===this.selection)this.setData({busy:false});}},
  startRecording(){
    if(this.data.busy||this.data.recording||this.data.materialLocked||!this.owner)return;if(this.recorderStopping){this.setData({error:'上一段录音正在停止，请稍后重新开始'});return;}this.recordSaveRequested=false;this.recordTicket={owner:this.owner,selection:this.selection};
    if(!this.recorder){this.recorder=wx.getRecorderManager();this.stopHandler=result=>{const ticket=this.recordTicket,save=this.recordSaveRequested||!this.recorderStopping;this.recorderStopping=false;this.recordTicket=undefined;this.recordSaveRequested=false;if(!ticket||!this.sameSelection(ticket.owner,ticket.selection)||!this.visible)return;this.setData({recording:false});if(save&&result.tempFilePath&&result.fileSize>0&&result.fileSize<=20*1024*1024)this.setData({recordedPath:result.tempFilePath,recordedDuration:result.duration/1000,notice:'录音仅在本机预览，点击“保存为参考录音”才上传。'});};this.errorHandler=()=>{const ticket=this.recordTicket;this.recorderStopping=false;this.recordTicket=undefined;if(ticket&&this.sameSelection(ticket.owner,ticket.selection)&&this.visible)this.setData({recording:false,error:'录音未完成，请检查麦克风授权或导入已有录音'});};this.recorder.onStop(this.stopHandler);this.recorder.onError(this.errorHandler);}
    this.setData({recording:true,recordedPath:'',recordedDuration:0,error:''});this.recorder.start({duration:30000,sampleRate:16000,numberOfChannels:1,encodeBitRate:48000,format:'mp3'});
  },
  finishRecording(){if(this.data.recording){this.recordSaveRequested=true;this.recorderStopping=true;this.recorder?.stop();}},
  stopRecording(){this.recordSaveRequested=false;this.recordTicket=undefined;if(this.data.recording){this.recorderStopping=true;this.recorder?.stop();}this.setData({recording:false,recordedPath:'',recordedDuration:0});},
  discardRecording(){this.setData({recordedPath:'',recordedDuration:0});},
  saveRecording(){if(!this.data.recordedPath)return;if(this.data.recordedDuration<this.data.recordMinimum||this.data.recordedDuration>30){this.setData({error:`参考录音需为${this.data.recordMinimum}–30秒，请重新录制`});return;}const path=this.data.recordedPath;this.setData({recordedPath:''});void this.uploadFile(path,'audio',{duration:this.data.recordedDuration},0,'video',this.owner,this.selection);},
  async saveRole():Promise<RoleRecord|undefined>{
    if(this.data.busy||this.data.recording||!this.owner)return;const owner=this.owner,epoch=this.epoch,selection=this.selection,snapshot=JSON.stringify(this.data.draft),draft={...this.data.draft,imageIds:[...this.data.draft.imageIds]},scope=this.saveScope(draft);this.setData({busy:true,error:''});
    try{const value=roleWrite(draft,this.allAssets,this.previous()),intent=this.store.read(owner,scope);
      if(intent?.state==='known'&&!draft.id&&intent.receiptId){const saved=await this.api().role(intent.receiptId);if(this.current(epoch,owner)&&selection===this.selection)this.applySaved(saved);return saved;}
      if(intent?.state==='known'&&draft.id)this.store.clear(owner,scope);
      const record=await this.store.run(owner,scope,JSON.stringify(value),()=>this.api().save(value,draft.id),result=>result.id);
      const cached=this.store.draft<RoleDraft>(owner,'role');if(cached&&JSON.stringify(cached)===snapshot)this.store.saveDraft(owner,'role',roleDraft(record));
      if(this.current(epoch,owner)&&selection===this.selection){this.applySaved(record);this.setData({notice:'角色参考档案已保存。云端角色与音色需要分别建立，不会自动调用模型。'});}return record;
    }catch(error){if(this.current(epoch,owner)&&selection===this.selection){this.renderDraft(this.data.draft,false);this.setData({error:message(error)});}return undefined;}
    finally{if(this.current(epoch,owner)&&selection===this.selection)this.setData({busy:false});}
  },
  applySaved(record:RoleRecord){this.allRoles=[record,...this.allRoles.filter(item=>item.id!==record.id)];this.renderList();this.renderDraft(roleDraft(record));},
  async archiveRole(event:TapEvent){if(this.data.busy||this.data.recording)return;const record=this.allRoles.find(item=>item.id===event.currentTarget.dataset.id);if(!record)return;const owner=this.owner,epoch=this.epoch;if(!await confirm('归档角色','角色会从默认列表隐藏，原图片、录音、云端音色及任务仍保留；归档不等于删除云端数据。')||!this.current(epoch,owner))return;this.setData({busy:true});try{const updated=await this.api().archive(record.id);if(!this.current(epoch,owner))return;this.allRoles=this.allRoles.map(item=>item.id===updated.id?updated:item);this.renderList();if(this.data.draft.id===updated.id)this.setData({editor:false});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({busy:false});}},
  async restoreRole(event:TapEvent){if(this.data.busy)return;const owner=this.owner,epoch=this.epoch,role=this.allRoles.find(item=>item.id===event.currentTarget.dataset.id&&item.archived);if(!role||!await confirm('恢复角色档案','恢复后会重新显示此档案。原素材、授权和云端状态仍以后台实际记录为准。')||!this.current(epoch,owner))return;this.setData({busy:true});try{const updated=await this.api().restore(role.id);if(this.current(epoch,owner)){this.allRoles=this.allRoles.map(item=>item.id===updated.id?updated:item);this.renderList();}}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({busy:false});}},
  async usePreset(event:TapEvent){if(this.data.busy||!this.owner)return;this.stopRecording();const owner=this.owner,epoch=this.epoch;this.setData({busy:true,error:''});try{const value=await this.api().usePreset(event.currentTarget.dataset.id);if(!this.current(epoch,owner))return;this.allAssets=[value.asset,...this.allAssets.filter(asset=>asset.id!==value.asset.id)];this.openRecord(value.role);this.setData({notice:value.reused?'已打开已有虚构人物参考档案':'已复制现有AI虚构人物参考；此操作没有训练或注册云端角色。'});this.renderList();}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({busy:false});}},
  async readRegistration(){
    const roleId=this.data.draft.id;if(!roleId||!this.owner)return false;const owner=this.owner,epoch=this.epoch,selection=this.selection,scope='register:'+roleId;
    try{const intent=this.store.read(owner,scope);let value=await this.api().registration(roleId);if(intent?.requestId&&value?.clientRequestId!==intent.requestId){const all=await this.api().registrations();value=all.find(item=>item.roleId===roleId&&item.clientRequestId===intent.requestId)||null;}
      if(!this.current(epoch,owner)||selection!==this.selection)return;if(value&&value.roleId!==roleId)throw new Error('注册结果不属于当前角色');
      if(value&&intent?.requestId===value.clientRequestId)this.store.settle(owner,scope,intent.nonce,value.id);
      this.syncRegistration(value);if(value?.waiting&&['registering','processing'].includes(value.status))this.watchRegistration(roleId,owner,epoch,selection);return true;
    }catch(error){if(this.current(epoch,owner)&&selection===this.selection)this.setData({error:message(error)});return false;}
  },
  syncRegistration(value:RoleRegistration|null){const scope='register:'+this.data.draft.id,intent=this.data.draft.id?this.store.read(this.owner,scope):undefined;this.setData({registration:value,registrationState:intent?.state||'',registrationStatus:value?statusNames[value.status]:'尚未注册云端角色'});this.renderDraft(this.data.draft,false);},
  watchRegistration(roleId:string,owner:string,epoch:number,selection:number){this.registrationPoller?.stop();this.registrationPoller=new TaskPoller({fetch:()=>this.api().registration(roleId),currentOwner:()=>this.current(epoch,owner)&&selection===this.selection?owner:'',value:value=>{if(!this.current(epoch,owner)||selection!==this.selection||value?.roleId!==roleId)return;this.syncRegistration(value);if(['ready','failed'].includes(value.status))void this.api().role(roleId).then(role=>{if(this.current(epoch,owner)&&selection===this.selection){this.allRoles=this.allRoles.map(item=>item.id===roleId?role:item);this.renderDraft(this.data.draft,false);this.renderList();}}).catch(()=>{});},error:error=>this.setData({error:message(error)}),continue:value=>!!value?.waiting&&['registering','processing'].includes(value.status),intervalMs:3000});this.registrationPoller.start(owner);},
  async registerRole(){
    if(this.data.busy||this.data.recording||!this.owner)return;if(!this.registrationConfig?.configured){this.setData({error:'云端角色注册服务未配置，本机仍可保存角色参考档案'});return;}
    const saved=await this.saveRole();if(!saved)return;const owner=this.owner,epoch=this.epoch,selection=this.selection,roleId=saved.id,scope='register:'+roleId;
    this.setData({busy:true,error:''});try{const checked=await this.readRegistration();if(!this.current(epoch,owner)||selection!==this.selection)return;if(!checked)throw new Error('无法核对原注册，请先恢复查询后再创建');const previous=this.data.registration,intent=this.store.read(owner,scope);
      if(intent&&intent.state!=='known')throw new Error('原角色提交结果待核对，请继续查询原提交，勿重复注册');
      if(previous&&previous.status!=='failed')throw new Error('此角色已有注册记录，请查询原注册');
      if(saved.data.sourceVideoId){const video=this.allAssets.find(asset=>asset.id===saved.data.sourceVideoId);if(!video?.duration||video.duration<2||video.duration>60)throw new Error('云端注册原视频需为2–60秒，请新建符合时长的角色档案');}
      const quote=await this.api().registrationQuote(roleId);if(!this.current(epoch,owner)||selection!==this.selection)return;if(!validQuote(quote))throw new Error('无法确认云端角色报价');if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('当前积分不足');
      if(!await confirm('确认创建云端角色',`将提交当前已授权的图片、原视频与声音给后台配置的角色服务。${quote.enabled?'预计'+quote.credits+'积分。':'未启用积分计费，云端服务仍可能收费。'}就绪不等于所有模型均支持原生角色。`)||!this.current(epoch,owner)||selection!==this.selection)return;
      if(intent?.state==='known')this.store.clear(owner,scope);const requestId=newRequestId();
      const result=await this.store.run(owner,scope,JSON.stringify(saved.data),()=>this.api().register(roleId,requestId,quote.fingerprint),value=>{if(value.roleId!==roleId||value.clientRequestId!==requestId)throw new Error('原注册身份未确认，请核对原提交');return value.id;},requestId);
      if(this.current(epoch,owner)&&selection===this.selection){this.syncRegistration(result);this.watchRegistration(roleId,owner,epoch,selection);}
    }catch(error){if(this.current(epoch,owner)&&selection===this.selection){this.setData({error:message(error)});this.syncRegistration(this.data.registration);}}finally{if(this.current(epoch,owner)&&selection===this.selection)this.setData({busy:false});}
  },
  async registrationAction(event:TapEvent){if(this.data.busy||!this.data.draft.id)return;const action=event.currentTarget.dataset.action;if(action!=='cancel'&&action!=='resume')return;const owner=this.owner,epoch=this.epoch,selection=this.selection;if(action==='cancel'&&!await confirm('停止本地等待','已提交的云端注册可能继续处理和计费。停止后可继续查询原注册，不会自动重建。'))return;if(!this.current(epoch,owner)||selection!==this.selection)return;this.setData({busy:true});try{const value=await this.api().registrationAction(this.data.draft.id,action);if(this.current(epoch,owner)&&selection===this.selection){this.syncRegistration(value);this.watchRegistration(this.data.draft.id,owner,epoch,selection);}}catch(error){if(this.current(epoch,owner)&&selection===this.selection)this.setData({error:message(error)});}finally{if(this.current(epoch,owner)&&selection===this.selection)this.setData({busy:false});}},
  async mediaOperation(event:TapEvent){
    const tool=event.currentTarget.dataset.tool;if((tool!=='frames'&&tool!=='extract-audio')||this.data.busy||this.data.mediaTaskActive||this.data.materialLocked||!this.owner)return;
    const source=this.allAssets.find(asset=>asset.id===this.data.draft.sourceVideoId&&!asset.archived&&asset.mime.startsWith('video/'));if(!source){this.setData({error:'请先选择原始视频'});return;}
    const owner=this.owner,epoch=this.epoch,selection=this.selection,scope=tool+':'+source.id;this.setData({busy:true,error:''});
    try{const existing=this.store.read(owner,scope);if(existing&&existing.state!=='known')throw new Error('原媒体处理提交结果待核对，请先查看任务中心');
      const input={tool,prompt:tool==='frames'?'角色参考画面抽取':'角色参考声音提取',assetIds:[source.id],settings:tool==='frames'?{mode:'samples',count:12}:{}} as const;
      const quote=await getWorkspace().quote({...input,assetIds:[source.id]});if(!this.current(epoch,owner)||selection!==this.selection)return;if(!validQuote(quote))throw new Error('无法确认媒体处理报价');if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('当前积分不足');
      if(!await confirm(tool==='frames'?'确认抽取候选画面':'确认提取声音',`${existing?'将创建新的媒体处理任务。':''}使用原视频真实抽帧或提取音轨，不自动识别人脸。${quote.enabled?'预计'+quote.credits+'积分。':'未启用积分计费。'}`)||!this.current(epoch,owner)||selection!==this.selection)return;
      if(existing)this.store.clear(owner,scope);
      const task=await this.store.run(owner,scope,JSON.stringify(input),()=>getWorkspace().generate({...input,assetIds:[source.id],quoteFingerprint:quote.fingerprint}),value=>{if(value.tool!==tool||!value.assetIds.includes(source.id))throw new Error('媒体任务来源未确认');return value.id;});
      if(this.current(epoch,owner)&&selection===this.selection){this.syncMedia(task);this.watchMedia(task.id,source.id,tool,owner,epoch,selection);}
    }catch(error){if(this.current(epoch,owner)&&selection===this.selection)this.setData({error:message(error)});}finally{if(this.current(epoch,owner)&&selection===this.selection)this.setData({busy:false});}
  },
  syncMedia(task:CreativeTask){this.allAssets=[...task.outputs,...this.allAssets.filter(asset=>!task.outputs.some(output=>output.id===asset.id))];this.setData({mediaTaskId:task.id,mediaTaskStatus:statusLabel(task.status)+' · '+task.stage,mediaTaskActive:isActiveTask(task.status),...(task.tool==='frames'?{frames:task.outputs.filter(asset=>asset.mime.startsWith('image/')).map(asset=>({id:asset.id,name:asset.name,time:(asset.timestamp||0).toFixed(2)+'秒',selected:this.data.draft.imageIds.includes(asset.id)}))}:{audioOutputs:task.outputs.filter(asset=>asset.mime.startsWith('audio/')).map(asset=>({id:asset.id,name:asset.name}))})});if(task.error)this.setData({error:task.error});},
  watchMedia(taskId:string,sourceId:string,tool:string,owner:string,epoch:number,selection:number){this.poller?.stop();this.poller=new TaskPoller({fetch:()=>getWorkspace().task(taskId),currentOwner:()=>this.current(epoch,owner)&&selection===this.selection?owner:'',value:task=>{if(task.id===taskId&&task.tool===tool&&task.assetIds.includes(sourceId))this.syncMedia(task);else this.setData({error:'媒体任务来源不匹配，请核对任务中心'});},error:error=>this.setData({error:message(error)}),continue:task=>isActiveTask(task.status)});this.poller.start(owner);},
  async restoreMedia(){if(!this.data.draft.sourceVideoId)return;for(const tool of ['frames','extract-audio']){const intent=this.store.read(this.owner,tool+':'+this.data.draft.sourceVideoId);if(!intent?.receiptId)continue;const owner=this.owner,epoch=this.epoch,selection=this.selection,task=await getWorkspace().task(intent.receiptId);if(!this.current(epoch,owner)||selection!==this.selection)return;if(task.tool===tool&&task.assetIds.includes(this.data.draft.sourceVideoId)){this.syncMedia(task);if(isActiveTask(task.status)){this.watchMedia(task.id,this.data.draft.sourceVideoId,tool,owner,epoch,selection);break;}}}},
  chooseFrame(event:TapEvent){if(this.data.busy||this.data.materialLocked)return;const id=event.currentTarget.dataset.id;if(!this.data.frames.some(item=>item.id===id))return;let chosen=this.data.draft.imageIds.filter((value):value is string=>!!value);if(chosen.includes(id))chosen=chosen.filter(value=>value!==id);else{if(chosen.length>=6){this.setData({error:'最多选择六张，第一张作为正脸参考'});return;}chosen.push(id);}this.change({imageIds:Array.from({length:6},(_,index)=>chosen[index]||null)},true);this.setData({frames:this.data.frames.map(item=>({...item,selected:chosen.includes(item.id)}))});},
  chooseOutputAudio(event:TapEvent){const asset=this.allAssets.find(item=>item.id===event.currentTarget.dataset.id&&item.mime.startsWith('audio/'));if(asset)this.adoptAsset(asset,'audio');},
  async previewAsset(event:TapEvent){const asset=this.allAssets.find(item=>item.id===event.currentTarget.dataset.id&&!item.archived);if(!asset)return;const owner=this.owner,epoch=this.epoch,selection=this.selection;try{const path=await getWorkspace().media(asset);if(!this.current(epoch,owner)||selection!==this.selection)return;if(asset.mime.startsWith('image/'))wx.previewImage({urls:[path],current:path});else this.setData({preview:{path,kind:asset.mime.startsWith('video/')?'video':'audio',name:asset.name}});}catch(error){if(this.current(epoch,owner)&&selection===this.selection)this.setData({error:message(error)});}},
  closePreview(){this.setData({preview:null});},
  openSpeech(){if(this.data.draft.id)wx.navigateTo({url:'/pages/speech/speech?roleId='+this.data.draft.id});else this.setData({error:'请先保存角色参考档案'});},
  openTask(){if(this.data.mediaTaskId)wx.navigateTo({url:'/pages/task-detail/task-detail?id='+this.data.mediaTaskId});},openTasks(){wx.switchTab({url:'/pages/tasks/tasks'});},login(){wx.navigateTo({url:'/pages/login/login'});},
});
