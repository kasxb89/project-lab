import { getMotionPreference } from '../../lib/motion';
import type { Asset,CreativeTask } from '../../lib/business';
import { getAuth,getWorkspace,configurationError } from '../../lib/runtime';
import { readAssetSelection,writeAssetSelection } from '../../lib/asset-selection';
import { validQuote } from '../../lib/creation';
import { TaskPoller,isActiveTask,statusLabel,modeLabel } from '../../lib/task-poller';
import { PROCESSING_TOOLS,ProcessingLedger,blankProcessing,clipDuration,loadProcessing,prepareProcessingSource,processingDuration,processingFromTask,processingInput,processingUid,readPreparation,resetPreparation,saveProcessing } from '../../lib/processing';
import type { ProcessingClip,ProcessingDraft,ProcessingInfo,ProcessingSettings,ProcessingTool } from '../../lib/processing';

const labels:Record<ProcessingTool,string>={quality:'画质增强',erase:'水印/字幕擦除','face-privacy':'局部隐私保护',frames:'视频抽帧','extract-audio':'提取音频','action-reference':'动作参考',editor:'剪辑与拼接'};
const message=(error:unknown):string=>error instanceof Error?error.message:'暂时无法完成，请稍后重试';
const confirm=(title:string,content:string):Promise<boolean>=>new Promise(resolve=>wx.showModal({title,content,confirmText:'确认',cancelText:'取消',success:result=>resolve(result.confirm),fail:()=>resolve(false)}));
const isTool=(value:string):value is ProcessingTool=>(PROCESSING_TOOLS as readonly string[]).includes(value);
const options:Record<string,{label:string;value:string|number}[]>={resolution:['original','480p','720p','768P','1080p','2K','4K'].map(value=>({label:value==='original'?'保留原始':value,value})),ratio:['original','16:9','9:16','1:1','3:4','4:3','21:9'].map(value=>({label:value==='original'?'保留原始':value,value})),fps:[{label:'保留原帧率',value:'original'},{label:'30 fps',value:30},{label:'60 fps',value:60}],version:[{label:'标准版 · FFmpeg',value:'standard'},{label:'专业版 · 本地AI',value:'professional'}],processingMethod:[{label:'基础区域修复',value:'basic'},{label:'LaMa本地AI补绘',value:'ai'}],category:['AIGC','短剧','UGC','老电影'].map(value=>({label:value,value})),eraseCategory:[{label:'水印区域',value:'watermark'},{label:'字幕区域',value:'subtitle'}],mode:[{label:'均匀抽取指定数量',value:'samples'},{label:'按秒间隔抽取',value:'per-second'},{label:'场景关键帧',value:'keyframes'}],style:[{label:'灰度运动参考 · FFmpeg',value:'grayscale'},{label:'轮廓参考 · FFmpeg',value:'outline'},{label:'姿态骨架 · 本地模型',value:'pose'},{label:'相对深度 · 本地模型',value:'depth'}]};
const numericSettings=['interval','maxFrames','threshold','count','columns','start','end'];

Page({
  data:{reduceMotion:getMotionPreference(wx),authenticated:false,checking:true,busy:false,loading:false,preparing:false,error:configurationError(),canvasMode:false,canApplyCanvas:false,applyingCanvas:false,draft:blankProcessing(),toolNames:PROCESSING_TOOLS.map(tool=>labels[tool]),toolIndex:0,title:labels.quality,
    source:null as Asset|null,sourcePath:'',sourceLoading:false,sourcePreviewFailed:false,sourcePadding:56.25,sourceType:'',sourceSummary:'尚未选择源素材',prepared:false,preparationState:'',
    regions:[] as {uid:string;x:number;y:number;width:number;height:number;style:string}[],clips:[] as {uid:string;id:string;name:string;start:number;end:number;speed:number;volume:number;offset:number;duration:string}[],audioTracks:[] as {uid:string;id:string;name:string;start:number;end:number;speed:number;volume:number;offset:number;duration:string}[],totalDuration:0,
    pickerFields:[] as {key:string;label:string;names:string[];index:number}[],readyText:'',intentState:'',unknown:false,locked:false,restorationBlocked:false,
    task:null as CreativeTask|null,taskId:'',taskStatus:'',taskMode:'',working:false,outputs:[] as {id:string;name:string;type:string;path:string;loading:boolean;error:string;timestamp:string}[],savingId:''},
  owner:'',epoch:0,alive:true,visible:false,pickerMode:'' as ''|'source'|'clips'|'audio',queryTaskId:'',restoredTaskId:'',allAssets:[] as Asset[],info:{} as ProcessingInfo,
  entryError:'',
  ledger:new ProcessingLedger(wx),poller:undefined as TaskPoller<CreativeTask>|undefined,unsubscribe:undefined as (()=>void)|undefined,
  onLoad(query:{tool?:string;taskId?:string;canvasId?:string;nodeId?:string;nonce?:string}){
    if(query.tool&&isTool(query.tool))this.setData({draft:blankProcessing(query.tool),title:labels[query.tool],toolIndex:PROCESSING_TOOLS.indexOf(query.tool)});
    if(query.canvasId!==undefined||query.nodeId!==undefined||query.nonce!==undefined){this.entryError='此链接请在Web端打开';this.setData({error:this.entryError,checking:false,locked:true,restorationBlocked:true});return;}
    if(query.taskId&&/^[a-f0-9-]{36}$/.test(query.taskId))this.queryTaskId=query.taskId;
    if(configurationError()){this.setData({checking:false});return;}
    this.poller=new TaskPoller({fetch:()=>getWorkspace().task(this.data.taskId),currentOwner:()=>this.visible?getAuth().snapshot().ownerId:'',value:task=>this.syncTask(task),error:error=>this.setData({error:message(error)}),continue:task=>isActiveTask(task.status)});
    this.unsubscribe=getAuth().subscribe(state=>{const owner=state.authenticated?state.ownerId:'',changed=this.owner!==owner;
      if(changed){this.epoch++;this.poller?.stop();this.owner=owner;this.allAssets=[];this.info={};this.pickerMode='';this.restoredTaskId='';this.setData({draft:blankProcessing(this.data.draft.tool),source:null,sourcePath:'',sourceLoading:false,sourcePreviewFailed:false,task:null,taskId:'',outputs:[],clips:[],audioTracks:[],regions:[],working:false,busy:false,loading:false,preparing:false,restorationBlocked:!!this.entryError,canApplyCanvas:false,applyingCanvas:false});}
      this.setData({authenticated:state.authenticated,checking:state.checking||!state.initialized});
      if(changed&&owner){try{this.setData({draft:loadProcessing(wx,owner,this.data.draft.tool)});if(this.visible)void this.load();}catch(error){this.setData({error:message(error),locked:true});}}
    });
  },
  onShow(){this.setData({reduceMotion:getMotionPreference(wx)});this.visible=true;if(this.entryError){this.setData({error:this.entryError});return;}if(!configurationError()&&getAuth().snapshot().authenticated)void this.load();},
  onHide(){this.visible=false;this.epoch++;this.poller?.stop();this.setData({busy:false,loading:false,preparing:false,sourceLoading:false,savingId:'',canApplyCanvas:false,applyingCanvas:false,outputs:this.data.outputs.map(item=>({...item,loading:false}))});},
  onUnload(){this.alive=false;this.onHide();this.unsubscribe?.();},
  current(epoch:number,owner:string):boolean{const state=getAuth().snapshot();return !this.entryError&&this.alive&&this.visible&&this.epoch===epoch&&this.owner===owner&&state.authenticated&&state.ownerId===owner;},
  async load(){
    if(this.entryError||!this.owner||!this.visible||!this.data.authenticated)return;
    const owner=this.owner,epoch=++this.epoch;this.poller?.stop();this.setData({loading:true,error:''});
    try{
      const [assets,info]=await Promise.all([getWorkspace().assets(),getWorkspace().mediaInfo()]);if(!this.current(epoch,owner))return;
      this.allAssets=assets;this.info=info as ProcessingInfo;
      let draft=loadProcessing(wx,owner,this.data.draft.tool);
      if(this.pickerMode){const mode=this.pickerMode;this.pickerMode='';const selected=readAssetSelection(wx,owner).assetIds;draft=this.applySelection(draft,selected,mode);}
      if(draft.tool==='erase'&&draft.sourceId){const receipt=readPreparation(wx,owner,draft.sourceId);if(receipt?.state==='known'){const prepared=assets.find(asset=>asset.id===receipt.assetId&&!asset.archived);if(prepared)draft={...draft,sourceId:prepared.id,preparedSourceId:prepared.id};}}
      this.setData({restorationBlocked:false});
      this.render(draft);
      const taskId=this.queryTaskId||this.restoredTaskId||this.ledger.latest(owner,draft.tool)||this.data.taskId;
      if(taskId){const task=await getWorkspace().task(taskId);if(!this.current(epoch,owner))return;if(task.id!==taskId||!isTool(task.tool))throw new Error('返回的媒体任务与请求不匹配');
        this.setData({taskId:task.id});
        if(this.queryTaskId){this.queryTaskId='';this.restoredTaskId=task.id;this.setData({draft:blankProcessing(task.tool),title:labels[task.tool],toolIndex:PROCESSING_TOOLS.indexOf(task.tool)});try{draft=processingFromTask(task,this.allAssets,this.info);this.render(draft);this.setData({restorationBlocked:false});}catch(error){this.setData({restorationBlocked:true,error:message(error)+' 原任务仍可查看；请新建处理后调整输入。'});}}
        this.syncTask(task);if(isActiveTask(task.status))this.poller?.start(owner);
      }
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner)){this.setData({loading:false});}}
  },
  render(draft:ProcessingDraft){
    const source=this.allAssets.find(asset=>asset.id===draft.sourceId&&!asset.archived)||null,tool=draft.tool;
    const fields=[...(['quality','editor'].includes(tool)?['resolution','ratio','fps']:[]),...(tool==='quality'?['version','category']:tool==='erase'?['processingMethod','eraseCategory']:tool==='frames'?['mode']:tool==='action-reference'?['style']:[])];
    const fieldLabels:Record<string,string>={resolution:'输出分辨率',ratio:'画面比例',fps:'输出帧率',version:'增强版本',category:'增强场景',processingMethod:'擦除方式',eraseCategory:'擦除类型',mode:'抽帧方式',style:'运动参考样式'};
    const views=(clips:ProcessingClip[])=>clips.map(clip=>({...clip,name:this.allAssets.find(asset=>asset.id===clip.id)?.name||'素材已失效',duration:Number.isFinite(clipDuration(clip))?clipDuration(clip).toFixed(2):'—'}));
    const readyText=`本机模型：增强${this.info.models?.quality?.ready?'已就绪':'未就绪'} · 擦除${this.info.models?.erase?.ready?'已就绪':'未就绪'} · RIFE${this.info.neuralFrameInterpolation&&this.info.interpolation?.configured?'已就绪':'未就绪'} · 人脸${this.info.vision?.models?.['face-privacy']?.ready?'已就绪':'未就绪'} · 姿态${this.info.vision?.models?.pose?.ready?'已就绪':'未就绪'} · 深度${this.info.vision?.models?.depth?.ready?'已就绪':'未就绪'}`;
    const sourceChanged=this.data.source?.id!==source?.id;
    this.setData({draft,title:labels[tool],toolIndex:PROCESSING_TOOLS.indexOf(tool),source,sourceSummary:source?`${source.name}${source.duration?' · '+source.duration+'秒':''}${source.width&&source.height?' · '+source.width+'×'+source.height:''}`:'尚未选择源素材',sourceType:source?.mime.startsWith('video/')?'video':source?.mime.startsWith('audio/')?'audio':'image',sourcePadding:source?.width&&source.height&&source.width>0&&source.height>0?source.height/source.width*100:56.25,...(sourceChanged?{sourcePath:'',sourceLoading:false,sourcePreviewFailed:false}:{}),
      prepared:!!source&&draft.preparedSourceId===source.id,regions:draft.regions.map(region=>({uid:region.uid,x:Math.round(region.x*10000)/100,y:Math.round(region.y*10000)/100,width:Math.round(region.width*10000)/100,height:Math.round(region.height*10000)/100,style:`left:${region.x*100}%;top:${region.y*100}%;width:${region.width*100}%;height:${region.height*100}%;`})),clips:views(draft.clips),audioTracks:views(draft.audioTracks),totalDuration:Math.round(processingDuration(draft)*100)/100,
      pickerFields:fields.map(key=>({key,label:fieldLabels[key],names:options[key].map(item=>item.label),index:Math.max(0,options[key].findIndex(item=>item.value===draft.settings[key as keyof ProcessingSettings]))})),readyText});
    if(this.owner)saveProcessing(wx,this.owner,draft);this.syncReceipt();
  },
  syncReceipt(){if(!this.owner)return;try{const intent=this.ledger.read(this.owner,this.data.draft.tool),preparation=this.data.draft.tool==='erase'&&this.data.draft.sourceId?readPreparation(wx,this.owner,this.data.draft.sourceId):undefined;this.setData({intentState:intent?.state||'',unknown:!!intent&&intent.state!=='known'||!!preparation&&preparation.state!=='known',locked:!!intent,preparationState:preparation?.state||''});}catch(error){this.setData({locked:true,unknown:true,error:message(error)});}},
  syncTask(task:CreativeTask){if(!this.visible||!this.owner||getAuth().snapshot().ownerId!==this.owner||task.id!==this.data.taskId)return;const old=this.data.outputs;this.setData({task,taskStatus:statusLabel(task.status),taskMode:modeLabel(task.mode),working:isActiveTask(task.status),outputs:task.outputs.map(asset=>({id:asset.id,name:asset.name,type:asset.mime.startsWith('video/')?'video':asset.mime.startsWith('audio/')?'audio':asset.mime.startsWith('image/')?'image':'file',path:old.find(item=>item.id===asset.id)?.path||'',loading:false,error:old.find(item=>item.id===asset.id)?.error||'',timestamp:asset.timestamp===undefined?'':asset.timestamp.toFixed(2)+'秒'}))});this.syncReceipt();},
  frozen():boolean{return !!this.entryError||this.data.busy||this.data.loading||this.data.preparing||this.data.working||this.data.locked||this.data.restorationBlocked||this.data.applyingCanvas;},
  changeSettings(event:PickerEvent|InputEvent|SwitchEvent){if(this.frozen())return;const key=event.currentTarget.dataset.field as keyof ProcessingSettings;if(!(key in this.data.draft.settings))return;let value:unknown=event.detail.value;if(options[key])value=options[key][Number(value)]?.value;else if(numericSettings.includes(key))value=Number(value);if(value===undefined)return;const settings={...this.data.draft.settings,[key]:value};if(key==='version')settings.processingMethod=value==='professional'?'ai':'basic';this.render({...this.data.draft,settings});this.setData({error:''});},
  changeTool(event:PickerEvent){if(this.entryError||this.data.busy||this.data.loading||this.data.preparing)return;const tool=PROCESSING_TOOLS[Number(event.detail.value)];if(!tool||tool===this.data.draft.tool||!this.owner)return;this.epoch++;this.poller?.stop();this.queryTaskId='';this.restoredTaskId='';this.setData({task:null,taskId:'',outputs:[],working:false,restorationBlocked:false});try{this.render(loadProcessing(wx,this.owner,tool));void this.load();}catch(error){this.setData({error:message(error)});}},
  applySelection(draft:ProcessingDraft,ids:string[],mode:'source'|'clips'|'audio'):ProcessingDraft{
    if(mode==='source'){if(ids.length>1)throw new Error('此工具一次只处理一个源素材，请重新选择一项');if((ids[0]||'')===draft.sourceId)return draft;const asset=this.allAssets.find(value=>value.id===ids[0]&&!value.archived);return {...draft,sourceId:ids[0]||'',preparedSourceId:asset?.processing?.profile==='erase'?asset.id:'',regions:[],settings:{...draft.settings,start:0,end:0}};}
    const selected=ids.map(id=>this.allAssets.find(asset=>asset.id===id&&!asset.archived));if(selected.some(asset=>!asset||!(mode==='clips'?asset.mime.startsWith('video/')&&!(asset.kind==='audio'&&asset.mime==='video/webm'): /^(audio|video)\//.test(asset.mime))||!Number.isFinite(asset.duration)||asset.duration!<=0||asset.duration!>300))throw new Error('请选择有已核验时长的视频或音频，最长300秒');
    const clips=(selected as Asset[]).map(asset=>({uid:processingUid(),id:asset.id,start:0,end:asset.duration!,speed:1,volume:1,offset:0}));
    if(mode==='clips'){if(draft.clips.length+clips.length>30)throw new Error('画面轨最多30段');return {...draft,clips:[...draft.clips,...clips]};}
    if(draft.audioTracks.length+clips.length>16)throw new Error('独立音频轨最多16段');return {...draft,audioTracks:[...draft.audioTracks,...clips]};
  },
  openPicker(mode:'source'|'clips'|'audio'){if(this.frozen()||!this.owner)return;try{saveProcessing(wx,this.owner,this.data.draft);writeAssetSelection(wx,this.owner,{assetIds:mode==='source'&&this.data.draft.sourceId?[this.data.draft.sourceId]:[],assetRoles:{}});this.pickerMode=mode;wx.navigateTo({url:'/pages/assets/picker?select=1'});}catch(error){this.setData({error:message(error)});}},
  selectSource(){this.openPicker('source');},selectClips(){this.openPicker('clips');},addClip(){this.openPicker('clips');},addAudioTrack(){this.openPicker('audio');},
  changeClip(event:InputEvent){if(this.frozen())return;const {uid,field,track}=event.currentTarget.dataset;if(!['start','end','speed','volume','offset'].includes(field))return;const name=track==='audio'?'audioTracks':'clips',value=Number(event.detail.value);this.render({...this.data.draft,[name]:this.data.draft[name].map(clip=>clip.uid===uid?{...clip,[field]:value}:clip)});},
  moveClip(event:TapEvent){if(this.frozen())return;const {uid,track}=event.currentTarget.dataset,name=track==='audio'?'audioTracks':'clips',clips=[...this.data.draft[name]],index=clips.findIndex(clip=>clip.uid===uid),next=index+Number(event.currentTarget.dataset.direction);if(index<0||next<0||next>=clips.length)return;[clips[index],clips[next]]=[clips[next],clips[index]];this.render({...this.data.draft,[name]:clips});},
  removeClip(event:TapEvent){if(this.frozen())return;const {uid,track}=event.currentTarget.dataset,name=track==='audio'?'audioTracks':'clips';this.render({...this.data.draft,[name]:this.data.draft[name].filter(clip=>clip.uid!==uid)});},
  addRegion(){if(this.frozen())return;if(this.data.draft.regions.length>=10){this.setData({error:'最多10个矩形区域'});return;}const subtitle=this.data.draft.settings.eraseCategory==='subtitle';this.render({...this.data.draft,regions:[...this.data.draft.regions,{uid:processingUid(),unit:'normalized',x:subtitle?.05:.1,y:subtitle?.78:.1,width:subtitle?.9:.25,height:subtitle?.17:.2}]});},
  changeRegion(event:InputEvent){if(this.frozen())return;const {uid,field}=event.currentTarget.dataset;if(!['x','y','width','height'].includes(field))return;this.render({...this.data.draft,regions:this.data.draft.regions.map(region=>region.uid===uid?{...region,[field]:Number(event.detail.value)/100}:region)});},
  removeRegion(event:TapEvent){if(this.frozen())return;this.render({...this.data.draft,regions:this.data.draft.regions.filter(region=>region.uid!==event.currentTarget.dataset.uid)});},
  async prepareSource(){
    if(this.frozen()||this.data.draft.tool!=='erase'||!this.data.source?.mime.startsWith('video/'))return;
    const owner=this.owner,epoch=this.epoch,source=this.data.source;
    this.setData({preparing:true,error:''});
    try{if(readPreparation(wx,owner,source.id))throw new Error('此源已有准备记录，请核对素材库中的副本；结果未知时不会重复请求');
      if(!await confirm('准备擦除视频','后台将核验真实时长（最长30秒），必要时创建长边2048像素的等比副本并保留原素材。确认后使用已核验视频继续框选。')||!this.current(epoch,owner))return;
      const prepared=await prepareProcessingSource(wx,owner,source.id,()=>{if(!this.current(epoch,owner))throw new Error('页面或账号已改变');return getWorkspace().prepareVideo(source.id,{profile:'erase'});});
      if(this.current(epoch,owner)){this.allAssets=[prepared,...this.allAssets.filter(asset=>asset.id!==prepared.id)];this.render({...this.data.draft,sourceId:prepared.id,preparedSourceId:prepared.id});}
    }catch(error){if(this.current(epoch,owner)){this.syncReceipt();this.setData({error:message(error)});}}
    finally{if(this.current(epoch,owner))this.setData({preparing:false});}
  },
  async submit(){
    if(this.frozen()||!this.owner||this.data.checking)return;
    const owner=this.owner,epoch=this.epoch,tool=this.data.draft.tool;this.setData({busy:true,error:''});
    try{
      
      if(tool==='erase'&&this.data.source?.mime.startsWith('video/')&&!this.data.prepared)throw new Error('请先核验/准备擦除源视频，再核对处理区域');
      const input=processingInput(this.data.draft,this.allAssets,this.info);saveProcessing(wx,owner,this.data.draft);
      const quote=await getWorkspace().quote(input);if(!this.current(epoch,owner))return;if(!validQuote(quote))throw new Error('本次处理报价无法确认');if(quote.enabled&&quote.chargeable&&!quote.sufficientBalance)throw new Error('当前积分不足');
      const cost=quote.enabled&&quote.chargeable?`本次预计${quote.credits}积分。`:'后台本次未收取积分；以当前报价为准。';
      if(!await confirm('确认'+labels[tool],(tool==='editor'?`按当前顺序导出${this.data.draft.clips.length}段画面，共${this.data.totalDuration}秒。`:'将创建独立处理结果，保留原素材。')+'\n'+cost+'\n本页调用后台本地处理；未就绪的AI能力不会用模拟结果代替。')||!this.current(epoch,owner))return;
      
      const task=await this.ledger.submit(owner,tool,()=>{if(!this.current(epoch,owner))throw new Error('页面或账号已改变');return getWorkspace().generate({...input,quoteFingerprint:quote.fingerprint});});
      if(this.current(epoch,owner)){this.restoredTaskId='';this.setData({taskId:task.id});this.syncTask(task);if(isActiveTask(task.status))this.poller?.start(owner);}
    }catch(error){if(this.current(epoch,owner)){this.syncReceipt();this.setData({error:message(error)});}}
    finally{if(this.current(epoch,owner)){this.setData({busy:false});}}
  },
  sourcePreviewError(event:TapEvent){const src=event.currentTarget.dataset.src;if(!this.current(this.epoch,this.owner)||!src||src!==this.data.sourcePath)return;this.setData({sourcePath:'',sourceLoading:false,sourcePreviewFailed:true,error:'素材预览加载失败，请重新预览'});},
  mediaError(event:TapEvent){const{id,src}=event.currentTarget.dataset,item=this.data.outputs.find(item=>item.id===id);if(!this.current(this.epoch,this.owner)||!item||!src||src!==item.path)return;this.setData({outputs:this.data.outputs.map(item=>item.id===id?{...item,path:'',loading:false,error:'预览加载失败，请重试'}:item)});},
  async previewSource(){if(!this.data.source||this.data.sourceLoading)return;const source=this.data.source,owner=this.owner,epoch=this.epoch;this.setData({sourceLoading:true});try{const path=await getWorkspace().media(source,this.data.sourcePreviewFailed?{refresh:true}:undefined);if(this.current(epoch,owner)&&this.data.source?.id===source.id)this.setData({sourcePath:path,sourceLoading:false,sourcePreviewFailed:false,error:''});}catch(error){if(this.current(epoch,owner))this.setData({sourceLoading:false,error:message(error)});}},
  async preview(event:TapEvent){const asset=this.data.task?.outputs.find(item=>item.id===event.currentTarget.dataset.id);if(!asset||this.data.outputs.find(item=>item.id===asset.id)?.loading)return;const owner=this.owner,epoch=this.epoch,refresh=!!this.data.outputs.find(item=>item.id===asset.id)?.error;this.setData({outputs:this.data.outputs.map(item=>item.id===asset.id?{...item,loading:true,error:''}:item)});try{const path=await getWorkspace().media(asset,refresh?{refresh:true}:undefined);if(this.current(epoch,owner)){this.setData({outputs:this.data.outputs.map(item=>item.id===asset.id?{...item,path,loading:false,error:''}:item)});if(asset.mime.startsWith('image/'))wx.previewImage({current:path,urls:[path]});}}catch(error){if(this.current(epoch,owner))this.setData({error:message(error),outputs:this.data.outputs.map(item=>item.id===asset.id?{...item,loading:false,error:message(error)}:item)});}},
  async save(event:TapEvent){const asset=this.data.task?.outputs.find(item=>item.id===event.currentTarget.dataset.id);if(!asset||this.data.savingId)return;const owner=this.owner,epoch=this.epoch;this.setData({savingId:asset.id});try{if(asset.mime.startsWith('audio/')){const path=await getWorkspace().media(asset);if(!this.current(epoch,owner))return;if(!wx.shareFileMessage)throw new Error('当前微信环境不支持文件导出，请在素材库中保留并复用此音频');await new Promise<void>((resolve,reject)=>wx.shareFileMessage!({filePath:path,fileName:asset.name,success:()=>resolve(),fail:()=>reject(new Error('文件导出未完成'))}));}else await getWorkspace().saveToAlbum(asset);if(this.current(epoch,owner))wx.showToast({title:asset.mime.startsWith('audio/')?'已打开文件导出':'已保存到相册',icon:'success'});}catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}finally{if(this.current(epoch,owner))this.setData({savingId:''});}},
  async newProcessing(){if(this.data.busy||this.data.loading||this.data.applyingCanvas||this.entryError||!this.owner)return;const owner=this.owner,epoch=this.epoch,tool=this.data.draft.tool,sourceId=this.data.draft.sourceId;if(!await confirm('新建'+labels[tool],this.data.unknown?'存在未确认的处理或视频准备请求，请先核对任务/素材。新建会开启一次新操作，可能创建新副本或产生新费用。':'清空本地设置，保留原素材和已生成的任务结果。')||!this.current(epoch,owner))return;this.epoch++;this.poller?.stop();this.queryTaskId='';this.restoredTaskId='';this.ledger.reset(owner,tool);if(tool==='erase'&&sourceId)resetPreparation(wx,owner,sourceId);this.setData({task:null,taskId:'',outputs:[],working:false,restorationBlocked:false});this.render(blankProcessing(tool));this.setData({error:''});},
  openTasks(){wx.switchTab({url:'/pages/tasks/tasks'});},openTask(){if(this.data.taskId)wx.navigateTo({url:'/pages/task-detail/task-detail?id='+this.data.taskId});else this.openTasks();},login(){wx.navigateTo({url:'/pages/login/login'});},
});
