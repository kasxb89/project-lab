import { config } from '../config';
import type { Asset,CreativeInput,CreativeTask } from './business';
import type { LocalStorage } from './creation';

export const PROCESSING_TOOLS=['quality','erase','face-privacy','frames','extract-audio','action-reference','editor'] as const;
export type ProcessingTool=typeof PROCESSING_TOOLS[number];
export interface ProcessingRegion {uid:string;unit:'normalized';x:number;y:number;width:number;height:number;}
export interface ProcessingClip {uid:string;id:string;start:number;end:number;speed:number;volume:number;offset:number;}
export interface ProcessingSettings {
  resolution:string;ratio:string;fps:'original'|30|60;audio:boolean;processingMethod:'basic'|'ai';version:'standard'|'professional';category:string;denoise:boolean;sharpen:boolean;interpolation:boolean;neuralFrameInterpolation:boolean;
  eraseCategory:'watermark'|'subtitle';autoDetectFaces:boolean;mode:string;interval:number;maxFrames:number;threshold:number;count:number;contactSheet:boolean;columns:number;start:number;end:number;style:string;
}
export interface ProcessingDraft {tool:ProcessingTool;sourceId:string;preparedSourceId:string;settings:ProcessingSettings;regions:ProcessingRegion[];clips:ProcessingClip[];audioTracks:ProcessingClip[];}
export interface ProcessingInfo {models?:Record<string,{ready:boolean;name?:string}>;toolLimits?:Record<string,Record<string,number>>;limits?:Record<string,number>;neuralFrameInterpolation?:boolean;interpolation?:{configured?:boolean;limits?:Record<string,number>};vision?:{models?:Record<string,{ready:boolean;name?:string}>;limits?:Record<string,number>};}
export interface ProcessingIntent {state:'submitting'|'unknown'|'known';nonce:string;startedAt:number;taskId?:string;}
const idValid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9-]{36}$/.test(value);
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export const processingUid=():string=>Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
const toolValid=(value:unknown):value is ProcessingTool=>typeof value==='string'&&(PROCESSING_TOOLS as readonly string[]).includes(value);
function storageKey(owner:string,tool:string,kind:string,base=config.apiBaseUrl):string{if(!/^[A-Za-z0-9_-]{1,100}$/.test(owner)||owner==='anonymous'||!toolValid(tool)||!base)throw new Error('请先登录媒体处理账号');return 'yunshu.mp.processing.v1:'+encodeURIComponent(base)+':'+owner+':'+tool+':'+kind;}
export function blankProcessing(tool:ProcessingTool='quality'):ProcessingDraft{return {tool,sourceId:'',preparedSourceId:'',regions:[],clips:[],audioTracks:[],settings:{resolution:tool==='quality'?'1080p':tool==='editor'?'768P':'original',ratio:'original',fps:'original',audio:true,processingMethod:'basic',version:'standard',category:'AIGC',denoise:true,sharpen:true,interpolation:false,neuralFrameInterpolation:false,eraseCategory:'watermark',autoDetectFaces:false,mode:'samples',interval:1,maxFrames:60,threshold:.3,count:6,contactSheet:false,columns:4,start:0,end:0,style:'grayscale'}};}
export function normalizeProcessing(value:unknown,tool?:ProcessingTool):ProcessingDraft{
  const base=blankProcessing(tool||(object(value)&&toolValid(value.tool)?value.tool:'quality'));if(!object(value))return base;
  if(idValid(value.sourceId))base.sourceId=value.sourceId;
  if(idValid(value.preparedSourceId))base.preparedSourceId=value.preparedSourceId;
  if(object(value.settings))for(const name of Object.keys(base.settings) as (keyof ProcessingSettings)[]){const input=value.settings[name];if(typeof input===typeof base.settings[name]&&(typeof input!=='number'||Number.isFinite(input)))(base.settings as unknown as Record<string,unknown>)[name]=input;}
  if(value.settings&&object(value.settings)&&(value.settings.fps===30||value.settings.fps===60))base.settings.fps=value.settings.fps;
  if(Array.isArray(value.regions)){if(value.regions.some(region=>object(region)&&region.unit!==undefined&&region.unit!=='normalized'))throw new Error('本机区域单位无法确认，请重新核对原任务');base.regions=value.regions.slice(0,10).filter(object).map((region,index)=>({uid:typeof region.uid==='string'?region.uid:'region-'+index,unit:'normalized',x:Number(region.x),y:Number(region.y),width:Number(region.width),height:Number(region.height)}));}
  for(const name of ['clips','audioTracks'] as const)if(Array.isArray(value[name]))base[name]=(value[name] as unknown[]).slice(0,name==='clips'?30:16).filter(object).map((clip,index)=>({uid:typeof clip.uid==='string'?clip.uid:name+'-'+index,id:typeof clip.id==='string'?clip.id:'',start:Number(clip.start??0),end:Number(clip.end??0),speed:Number(clip.speed??1),volume:Number(clip.volume??1),offset:Number(clip.offset??0)}));
  return base;
}
const scoped=(kind:string,scope:string):string=>{if(scope.length>500||/[\u0000-\u001f]/.test(scope))throw new Error('处理草稿范围无效');return kind+(scope?':'+scope:'');};
export function loadProcessing(storage:LocalStorage,owner:string,tool:ProcessingTool,scope='',fallback?:ProcessingDraft):ProcessingDraft{const raw=storage.getStorageSync(storageKey(owner,tool,scoped('draft',scope)));return normalizeProcessing(raw===undefined||raw===null||raw===''?fallback:raw,tool);}
export function saveProcessing(storage:LocalStorage,owner:string,draft:ProcessingDraft,scope=''):void{storage.setStorageSync(storageKey(owner,draft.tool,scoped('draft',scope)),draft);}
function numeric(value:unknown,label:string,min:number,max:number,integer=false):number{if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||integer&&!Number.isInteger(value))throw new Error(`${label}须为${min}–${max}${integer?'的整数':''}`);return value;}
const timed=(asset:Asset):boolean=>/^(video|audio)\//.test(asset.mime);
const audioAsset=(asset:Asset):boolean=>asset.mime.startsWith('audio/')||asset.kind==='audio'&&asset.mime==='video/webm';
function sourceAsset(id:string,assets:Asset[]):Asset{const asset=assets.find(item=>item.id===id&&!item.archived);if(!idValid(id)||!asset)throw new Error('源素材不存在或已归档，请重新选择');if(timed(asset)&&(!Number.isFinite(asset.duration)||asset.duration!<=0||asset.duration!>300))throw new Error('源素材须有已核验的0–300秒时长，请重新上传核验');return asset;}
export function processingRegion(raw:unknown,width?:number,height?:number):ProcessingRegion{
  if(!object(raw)||raw.unit!==undefined&&raw.unit!=='normalized')throw new Error('请使用规范化矩形区域');
  const x=numeric(raw.x,'横坐标',0,1),y=numeric(raw.y,'纵坐标',0,1),w=numeric(raw.width,'区域宽度',Number.EPSILON,1),h=numeric(raw.height,'区域高度',Number.EPSILON,1);
  if(x+w>1.0000001||y+h>1.0000001)throw new Error('矩形区域超出实际画面');
  if(Number.isFinite(width)&&Number.isFinite(height)&&(Math.round(w*width!)<4||Math.round(h*height!)<4))throw new Error('处理区域须至少4×4实际像素');
  return {uid:typeof raw.uid==='string'?raw.uid:processingUid(),unit:'normalized',x,y,width:w,height:h};
}
export function clipDuration(clip:ProcessingClip):number{return (clip.end-clip.start)/clip.speed;}
export function processingDuration(draft:ProcessingDraft):number{return draft.clips.reduce((sum,clip)=>sum+clipDuration(clip),0);}
function checkedClip(clip:ProcessingClip,assets:Asset[],audio=false):{id:string;start:number;end:number;speed:number;volume:number;offset?:number}{
  const asset=sourceAsset(clip.id,assets);if(audio?!/^(audio|video)\//.test(asset.mime):!asset.mime.startsWith('video/')||audioAsset(asset))throw new Error(audio?'音频轨须选择音频或含音轨视频':'剪辑画面轨须选择视频');
  const start=numeric(clip.start,'片段入点',0,300),end=numeric(clip.end,'片段出点',.001,300),speed=numeric(clip.speed,'片段速度',.25,4),volume=numeric(clip.volume,'片段音量',0,2);
  if(end<=start||end>asset.duration!+.04||(end-start)/speed<1/30)throw new Error('片段范围超出源时长或不足一帧');
  return {id:clip.id,start,end,speed,volume,...(audio?{offset:numeric(clip.offset,'音频成片起点',0,300)}:{})};
}
function localReady(info:ProcessingInfo,group:'models'|'vision',name:string):boolean{return (group==='models'?info.models:info.vision?.models)?.[name]?.ready===true;}
function aiLimits(tool:string,asset:Asset,settings:ProcessingSettings,info:ProcessingInfo):void{
  const limits=info.toolLimits?.[tool]||info.limits||{},pixels=Number(asset.width)*Number(asset.height),maximum=limits.maxSourcePixels||(tool==='erase'?2560*1440:1920*1080);
  if(Number.isFinite(pixels)&&pixels>maximum)throw new Error('源画面超过当前本地AI模型像素上限，请先缩小素材');
  if(asset.duration!>(limits.maxDuration||300))throw new Error('源视频超过本地模型时长上限，请先裁剪');
  const fps=settings.fps==='original'?asset.fps:settings.fps;
  if(Number.isFinite(fps)&&asset.duration&&Math.ceil(asset.duration*fps!)>(limits.maxFrames||18000))throw new Error('素材超过本地模型总帧数上限，请先裁剪或降低帧率');
  if(tool==='quality'&&asset.width&&asset.height){const ratioMap:Record<string,number>={'16:9':16/9,'9:16':9/16,'1:1':1,'3:4':3/4,'4:3':4/3,'21:9':21/9};const ratio=ratioMap[settings.ratio]||asset.width/asset.height,side=({'480p':480,'720p':720,'768P':768,'1080p':1080,'2K':1440,'4K':2160} as Record<string,number>)[settings.resolution]||Math.min(asset.width,asset.height);if(Math.round(side*(ratio>=1?ratio:1))*Math.round(side*(ratio>=1?1:1/ratio))>(limits.maxOutputPixels||3840*2160))throw new Error('目标画幅与分辨率超过本地AI输出像素上限');}
}
export function processingInput(draft:ProcessingDraft,assets:Asset[],info:ProcessingInfo={}):CreativeInput{
  if(!toolValid(draft.tool))throw new Error('不支持的媒体处理工具');
  const s=draft.settings;
  if(!['480p','720p','768P','1080p','2K','4K','original'].includes(s.resolution)||!['original','16:9','9:16','1:1','3:4','4:3','21:9'].includes(s.ratio)||!['original',30,60].includes(s.fps)||typeof s.audio!=='boolean')throw new Error('输出分辨率、画幅、帧率或声音设置无效');
  const settings:Record<string,unknown>={resolution:s.resolution,ratio:s.ratio,fps:s.fps,audio:s.audio};
  if(draft.tool==='editor'){
    if(!draft.clips.length||draft.clips.length>30||draft.audioTracks.length>16)throw new Error('剪辑须有1–30个视频片段，独立音频轨最多16段');
    const clips=draft.clips.map(clip=>checkedClip(clip,assets)),audioTracks=draft.audioTracks.map(clip=>checkedClip(clip,assets,true)),duration=processingDuration(draft);
    if(!Number.isFinite(duration)||duration>300)throw new Error('剪辑成片总时长不能超过300秒');
    if(audioTracks.some(track=>track.offset!>=duration))throw new Error('音频成片起点须位于成片时间范围内');
    const assetIds=[...new Set([...clips,...audioTracks].map(clip=>clip.id))];if(assetIds.length>30)throw new Error('剪辑源素材合计最多30个');
    return {tool:'editor',prompt:'',assetIds,clips,settings:{...settings,audioTracks}};
  }
  const asset=sourceAsset(draft.sourceId,assets),audio=audioAsset(asset),video=asset.mime.startsWith('video/')&&!audio,image=asset.mime.startsWith('image/');
  if(!video&&!image&&!(draft.tool==='extract-audio'&&audio))throw new Error('当前工具不支持此素材类型');
  if(['frames','action-reference'].includes(draft.tool)&&!video)throw new Error('当前工具须选择视频素材');
  if(draft.tool==='extract-audio'&&!video&&!audio)throw new Error('音频提取须选择视频或音频');
  if(draft.tool==='quality'){
    if(!['standard','professional'].includes(s.version)||!['basic','ai'].includes(s.processingMethod)||!['AIGC','短剧','UGC','老电影'].includes(s.category)||[s.denoise,s.sharpen,s.interpolation,s.neuralFrameInterpolation].some(value=>typeof value!=='boolean'))throw new Error('画质版本、场景或增强选项无效');
    const professional=s.version==='professional'||s.processingMethod==='ai';
    if(professional&&!localReady(info,'models','quality'))throw new Error('Real-ESRGAN本地增强模型未就绪，请选择标准版或安装模型');
    if(professional)aiLimits('quality',asset,s,info);
    if(s.neuralFrameInterpolation){if(!professional||!video||!info.neuralFrameInterpolation||!info.interpolation?.configured||s.fps==='original')throw new Error('神经插帧需已就绪的RIFE模型、专业版视频及30/60目标帧率');const limits=info.interpolation?.limits||{};if(asset.duration!>(limits.maxDuration||30)||Number(asset.width)*Number(asset.height)>(limits.maxPixels||1280*720)||Number.isFinite(asset.fps)&&Math.ceil(asset.duration!*asset.fps!)>(limits.maxSourceFrames||300)||Number.isFinite(asset.fps)&&s.fps<=asset.fps!)throw new Error('源视频超出RIFE插帧限制，或目标帧率未高于源帧率');}
    Object.assign(settings,{version:professional?'professional':'standard',processingMethod:professional?'ai':'basic',category:s.category,denoise:s.denoise,sharpen:s.sharpen,interpolation:s.interpolation,neuralFrameInterpolation:s.neuralFrameInterpolation});
  }
  if(['erase','face-privacy'].includes(draft.tool)){
    if(!Array.isArray(draft.regions)||draft.regions.length>10)throw new Error('每次最多处理10个矩形区域');
    if(draft.regions.length&&(!Number.isFinite(asset.width)||!Number.isFinite(asset.height)||asset.width!<=0||asset.height!<=0))throw new Error('源画面尺寸待核验，请先准备视频或重新上传');
    const regions=draft.regions.map(value=>{const {uid,...region}=processingRegion(value,asset.width,asset.height);return region;});
    if(!regions.length&&!(draft.tool==='face-privacy'&&s.autoDetectFaces))throw new Error('请先添加并核对处理区域');
    settings.regions=regions;
    if(draft.tool==='erase'){
      if(video&&asset.duration!>30)throw new Error('擦除视频最长30秒，请先剪辑裁短');
      if(!['basic','ai'].includes(s.processingMethod)||!['watermark','subtitle'].includes(s.eraseCategory))throw new Error('擦除方式或类型无效');
      if(s.processingMethod==='ai'){if(!localReady(info,'models','erase'))throw new Error('LaMa本地擦除模型未就绪，请选择基础擦除或安装模型');aiLimits('erase',asset,s,info);if(regions.reduce((sum,region)=>sum+region.width*region.height,0)>.6)throw new Error('AI擦除区域合计不能超过画面60%');}
      Object.assign(settings,{processingMethod:s.processingMethod,eraseCategory:s.eraseCategory});
    }else{if(typeof s.autoDetectFaces!=='boolean')throw new Error('自动人脸保护设置无效');if(s.autoDetectFaces&&!localReady(info,'vision','face-privacy'))throw new Error('BlazeFace本地人脸模型未就绪，请手动框选');settings.autoDetectFaces=s.autoDetectFaces;}
  }
  if(['frames','extract-audio'].includes(draft.tool)){
    const start=numeric(s.start,'开始时间',0,300),end=s.end===0?asset.duration!:numeric(s.end,'结束时间',.001,300);
    if(!Number.isFinite(end)||end<=start||end>asset.duration!+.04)throw new Error('开始/结束范围超出源素材时长');Object.assign(settings,{start,end});
    if(draft.tool==='frames'){
      if(!['per-second','seconds','keyframes','samples'].includes(s.mode))throw new Error('抽帧方式无效');
      const interval=numeric(s.interval,'抽帧间隔',.1,60),maxFrames=numeric(s.maxFrames,'抽帧上限',1,60,true),threshold=numeric(s.threshold,'场景阈值',.01,1),count=numeric(s.count,'抽帧样本数量',1,60,true),columns=numeric(s.columns,'拼图列数',1,8,true);
      if(!['samples','keyframes'].includes(s.mode)&&Math.ceil((end-start)/interval)>maxFrames)throw new Error('当前间隔会超过抽帧上限，请提高间隔或缩短范围');
      if(typeof s.contactSheet!=='boolean')throw new Error('分镜拼图设置无效');Object.assign(settings,{mode:s.mode,interval,maxFrames,threshold,count,columns,contactSheet:s.contactSheet});
    }
  }
  if(draft.tool==='action-reference'){if(!['grayscale','outline','pose','depth'].includes(s.style))throw new Error('运动参考样式无效');if(['pose','depth'].includes(s.style)&&!localReady(info,'vision',s.style))throw new Error('所选本地姿态/深度模型未就绪，请选择灰度或轮廓参考');settings.style=s.style;}
  return {tool:draft.tool,prompt:'',assetIds:[asset.id],settings};
}
export function processingFromTask(task:CreativeTask,assets:Asset[],info:ProcessingInfo={}):ProcessingDraft{
  if(!toolValid(task.tool))throw new Error('此任务不是媒体处理任务');
  const source=assets.find(asset=>asset.id===task.assetIds[0]),regions=Array.isArray(task.settings.regions)?task.settings.regions.map(region=>{
    if(!object(region)||region.unit!=='pixels')return region;
    if(!source?.width||!source.height)throw new Error('原任务像素区域缺少实际画面尺寸，暂不能编辑');
    return {...region,unit:'normalized',x:Number(region.x)/source.width,y:Number(region.y)/source.height,width:Number(region.width)/source.width,height:Number(region.height)/source.height};
  }):task.settings.regions;
  const raw={tool:task.tool,sourceId:task.assetIds[0],preparedSourceId:task.tool==='erase'?task.assetIds[0]:'',settings:task.settings,clips:task.clips,regions,audioTracks:task.settings.audioTracks};
  const draft=normalizeProcessing(raw,task.tool);processingInput(draft,assets,info);return draft;
}
/** Restore explicit canvas configuration without trimming lists or replacing invalid values. */
export function processingFromInput(input:CreativeInput,assets:Asset[]):ProcessingDraft{
  if(!object(input)||!toolValid(input.tool)||!Array.isArray(input.assetIds)||input.assetIds.length>30||new Set(input.assetIds).size!==input.assetIds.length||!object(input.settings))throw new Error('画布处理配置格式无效，请回原节点核对');
  const draft=blankProcessing(input.tool),settings=input.settings;
  if(input.tool==='quality')draft.settings.interpolation=true;
  if(input.tool==='frames')draft.settings.mode='per-second';
  if(input.tool==='action-reference')draft.settings.style='pose';
  for(const id of input.assetIds)sourceAsset(id,assets);
  if(input.tool!=='editor'&&input.assetIds.length>1)throw new Error('此画布工具只能配置一个源素材');
  draft.sourceId=input.assetIds[0]||'';
  const source=assets.find(asset=>asset.id===draft.sourceId);
  if(input.tool==='erase'&&source?.processing?.profile==='erase')draft.preparedSourceId=source.id;
  const enums:Record<string,readonly unknown[]>={resolution:['480p','720p','768P','1080p','2K','4K','original'],ratio:['original','16:9','9:16','1:1','3:4','4:3','21:9'],fps:['original',30,60],processingMethod:['basic','ai'],version:['standard','professional'],category:['AIGC','短剧','UGC','老电影'],eraseCategory:['watermark','subtitle'],mode:['per-second','seconds','keyframes','samples'],style:['grayscale','outline','pose','depth']};
  const numbers:Record<string,[number,number,boolean?]>={interval:[.1,60],maxFrames:[1,60,true],threshold:[.01,1],count:[1,60,true],columns:[1,8,true],start:[0,300],end:[0,300]};
  for(const key of Object.keys(draft.settings) as (keyof ProcessingSettings)[]){
    if(settings[key]===undefined)continue;
    const value=key==='fps'&&['30','60'].includes(String(settings[key]))?Number(settings[key]):settings[key];
    if(enums[key]){if(!enums[key].includes(value))throw new Error('画布处理参数不支持：'+key);}
    else if(numbers[key])numeric(value,'画布参数 '+key,...numbers[key]);
    else if(typeof value!=='boolean')throw new Error('画布开关参数无效：'+key);
    (draft.settings as unknown as Record<string,unknown>)[key]=value;
  }
  if(draft.settings.mode==='seconds')draft.settings.mode='per-second';
  if(input.tool==='quality'){
    if(settings.version!==undefined&&settings.processingMethod!==undefined&&(settings.version==='professional')!==(settings.processingMethod==='ai'))throw new Error('画布增强版本与处理方式不一致，请回原节点核对');
    if(settings.version===undefined&&settings.processingMethod==='ai')draft.settings.version='professional';
    if(settings.processingMethod===undefined&&settings.version==='professional')draft.settings.processingMethod='ai';
  }
  let rawRegions=settings.regions??settings.rectangles??input.regions;
  if(settings.removeSubtitles!==undefined&&typeof settings.removeSubtitles!=='boolean')throw new Error('画布移除字幕开关无效');
  if(input.tool==='erase'&&settings.removeSubtitles){if(rawRegions!==undefined&&!Array.isArray(rawRegions))throw new Error('画布区域格式无效');rawRegions=[...(rawRegions as unknown[]||[]),settings.subtitleRegion??{x:.05,y:.78,width:.9,height:.17}];}
  if(rawRegions!==undefined){
    if(!Array.isArray(rawRegions)||rawRegions.length>10)throw new Error('画布区域最多10个，不能自动裁剪');
    draft.regions=rawRegions.map(value=>{
      if(!object(value))throw new Error('画布区域格式无效');
      value={...value,width:value.width??value.w,height:value.height??value.h};
      if(value.unit==='pixels'){
        if(!source?.width||!source.height)throw new Error('画布像素区域缺少源素材实际尺寸');
        for(const field of ['x','y','width','height'])if(typeof value[field]!=='number')throw new Error('画布像素区域坐标无效');
        value={...value,unit:'normalized',x:Number(value.x)/source.width,y:Number(value.y)/source.height,width:Number(value.width)/source.width,height:Number(value.height)/source.height};
      }
      return processingRegion(value,source?.width,source?.height);
    });
  }
  for(const [key,raw,audio] of [['clips',input.clips,false],['audioTracks',settings.audioTracks,true]] as const){
    if(raw===undefined)continue;
    if(!Array.isArray(raw)||raw.length>(audio?16:30))throw new Error('画布时间线片段超出上限，不能自动裁剪');
    draft[key]=raw.map(value=>{
      if(!object(value))throw new Error('画布片段格式无效');
      const id=value.id??value.assetId;if(!idValid(id)||!input.assetIds.includes(id))throw new Error('画布片段引用与源素材不一致');
      const asset=sourceAsset(id,assets),clip:ProcessingClip={uid:processingUid(),id,start:value.start===undefined?0:value.start as number,end:value.end===undefined?asset.duration!:value.end as number,speed:value.speed===undefined?1:value.speed as number,volume:value.volume===undefined?1:value.volume as number,offset:value.offset===undefined?0:value.offset as number};
      checkedClip(clip,assets,audio);return clip;
    });
  }
  if(input.tool==='editor'){
    const duration=processingDuration(draft);if(duration>300||draft.audioTracks.some(clip=>clip.offset>=duration))throw new Error('画布时间线总长或音频起点超出成片范围');
  }else if(draft.clips.length||draft.audioTracks.length)throw new Error('此画布处理工具不支持剪辑时间线');
  if(source&&input.tool!=='editor'){
    const audio=audioAsset(source),video=source.mime.startsWith('video/')&&!audio,image=source.mime.startsWith('image/');
    if(!video&&!image&&!(input.tool==='extract-audio'&&audio)||['frames','action-reference'].includes(input.tool)&&!video||input.tool==='extract-audio'&&!video&&!audio)throw new Error('画布源素材类型不支持当前处理工具');
  }
  if(source&&['frames','extract-audio'].includes(input.tool)&&(draft.settings.end!==0&&(draft.settings.end<=draft.settings.start||draft.settings.end>source.duration!+.04)||draft.settings.start>=source.duration!))throw new Error('画布处理时间范围超出源素材时长');
  return draft;
}
export function processingTaskInput(task:CreativeTask):CreativeInput{
  if(!toolValid(task.tool)||!Array.isArray(task.assetIds)||!task.assetIds.every(idValid)||!object(task.settings)||typeof task.prompt!=='string')throw new Error('任务处理输入无法核对');
  return JSON.parse(JSON.stringify({tool:task.tool,prompt:task.prompt,assetIds:task.assetIds,settings:task.settings,...(task.clips?{clips:task.clips}:{})})) as CreativeInput;
}
export interface ProcessingPreparation {state:'submitting'|'unknown'|'known';sourceId:string;nonce:string;assetId?:string;}
export function readPreparation(storage:LocalStorage,owner:string,sourceId:string):ProcessingPreparation|undefined{
  if(!idValid(sourceId))throw new Error('待准备的视频编号无效');const raw=storage.getStorageSync(storageKey(owner,'erase','prepare:'+sourceId));
  if(raw===undefined||raw===null||raw==='')return undefined;
  if(!object(raw)||raw.sourceId!==sourceId||typeof raw.nonce!=='string'||!['submitting','unknown','known'].includes(String(raw.state))||raw.state==='known'&&!idValid(raw.assetId))throw new Error('视频准备结果无法确认，请核对素材库');
  return {state:raw.state as ProcessingPreparation['state'],sourceId,nonce:raw.nonce,...(idValid(raw.assetId)?{assetId:raw.assetId}:{})};
}
export function resetPreparation(storage:LocalStorage,owner:string,sourceId:string):void{if(idValid(sourceId))storage.removeStorageSync(storageKey(owner,'erase','prepare:'+sourceId));}
export async function prepareProcessingSource(storage:LocalStorage,owner:string,sourceId:string,post:()=>Promise<Asset>):Promise<Asset>{
  if(readPreparation(storage,owner,sourceId))throw new Error('此视频已有准备记录，请先核对素材库，勿重复准备');
  const key=storageKey(owner,'erase','prepare:'+sourceId),intent:ProcessingPreparation={state:'submitting',sourceId,nonce:processingUid()};storage.setStorageSync(key,intent);
  const mark=(state:ProcessingPreparation['state'],assetId?:string)=>{try{if(readPreparation(storage,owner,sourceId)?.nonce===intent.nonce)storage.setStorageSync(key,{...intent,state,...(assetId?{assetId}:{})});}catch{/* Keep reservation. */}};
  let result:Asset;try{result=await post();if(!result||!idValid(result.id)||!result.mime.startsWith('video/')||!Number.isFinite(result.duration)||result.duration!<=0||result.duration!>30||!result.width||!result.height||Math.max(result.width,result.height)>2048)throw new Error('视频准备结果未通过实际时长和尺寸核验');}catch(error){mark('unknown');throw error;}mark('known',result.id);return result;
}
export class ProcessingLedger {
  constructor(private readonly storage:LocalStorage,private readonly base=config.apiBaseUrl,private readonly scope=''){}
  read(owner:string,tool:ProcessingTool):ProcessingIntent|undefined{const value=this.storage.getStorageSync(storageKey(owner,tool,scoped('intent',this.scope),this.base));if(value===undefined||value===null||value==='')return undefined;if(!object(value)||value.ownerId!==owner||value.apiBaseUrl!==this.base||value.tool!==tool||!['submitting','unknown','known'].includes(String(value.state))||typeof value.nonce!=='string'||typeof value.startedAt!=='number'||!Number.isFinite(value.startedAt)||value.state==='known'&&!idValid(value.taskId))throw new Error('本机处理提交记录无法确认，请先核对任务中心');return {state:value.state as ProcessingIntent['state'],nonce:value.nonce,startedAt:value.startedAt,...(idValid(value.taskId)?{taskId:value.taskId}:{})};}
  latest(owner:string,tool:ProcessingTool):string{return this.read(owner,tool)?.taskId||'';}
  reset(owner:string,tool:ProcessingTool):void{this.storage.removeStorageSync(storageKey(owner,tool,scoped('intent',this.scope),this.base));}
  async submit(owner:string,tool:ProcessingTool,post:()=>Promise<CreativeTask>):Promise<CreativeTask>{
    if(this.read(owner,tool))throw new Error('此处理已有提交记录，请先核对原任务，勿重复提交');
    const intent:ProcessingIntent={state:'submitting',nonce:processingUid(),startedAt:Date.now()},key=storageKey(owner,tool,scoped('intent',this.scope),this.base);
    const write=(value:ProcessingIntent)=>this.storage.setStorageSync(key,{...value,ownerId:owner,apiBaseUrl:this.base,tool});write(intent);
    const mark=(state:ProcessingIntent['state'],taskId?:string)=>{try{if(this.read(owner,tool)?.nonce===intent.nonce)write({...intent,state,...(taskId?{taskId}:{})});}catch{/* Keep reservation. */}};
    let task:CreativeTask;try{task=await post();if(!task||!idValid(task.id)||task.tool!==tool)throw new Error('处理任务结果无法确认，请核对任务中心');}catch(error){mark('unknown');throw error;}mark('known',task.id);return task;
  }
}
