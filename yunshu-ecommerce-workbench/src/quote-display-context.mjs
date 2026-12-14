// Display-only receipt metadata. Never include it in a price fingerprint or POST.
export const QUOTE_DISPLAY_TTL_MS=60_000;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'&&value.length<=200&&!/[\u0000-\u001f]/.test(value)&&!/https?:|data:|file:|Bearer\s|(?:sk|mk)-[a-z0-9]{10}/i.test(value)?value:undefined;
const labels={mode:'生成模式',aspect_ratio:'画面比例',size:'尺寸',resolution:'分辨率',quality:'画质',tier:'档位',model_variant:'模型档位',duration:'单次时长',targetDuration:'目标成片时长',count:'生成数量',generate_audio:'音频',audio:'成片音频',hd:'高清模式',draft:'样片模式',bot_type:'绘图引擎',version:'模型版本',upscale_factor:'放大倍数',output_format:'文件格式',background:'背景',moderation:'内容审核档位',output_compression:'压缩质量',output_quality:'输出质量',bitrate:'码率',seed:'随机种子',chaos:'多样性',cw:'角色权重',iw:'垫图权重',style:'风格',stylize:'风格化',sw:'风格权重',thinking_level:'思考档位',tile:'平铺',weird:'创意强度',return_last_frame:'返回末帧',original_audio_volume:'原声音量',sound_volume:'声音音量',durationMode:'时长模式',taskType:'任务类型',outputFormat:'输出格式',promptExtend:'提示词扩展',returnLastFrame:'返回末帧',watermark:'水印',webSearch:'联网搜索',priority:'优先级',executionExpiresAfter:'任务有效期'};
const modes={'text-to-image':'文生图','image-to-image':'图生图','multi-reference':'多图融合','text-to-video':'文生视频','first-frame':'首帧','first-last':'首尾帧',reference:'多模态参考',edit:'视频编辑',extend:'视频延长','character-replacement':'人物替换'};
function display(key,value){
 if(typeof value==='boolean')return ['generate_audio','audio'].includes(key)?value?'含音频':'静音':value?'开启':'关闭';
 if(typeof value==='number')return Number.isFinite(value)?String(value)+(['duration','targetDuration','executionExpiresAfter'].includes(key)?' 秒':''):undefined;
 const safe=text(value);if(safe===undefined)return undefined;
 if(key==='mode')return modes[safe]||safe;
 if(['duration','targetDuration'].includes(key)&&/^\d+(?:\.\d+)?$/.test(safe))return safe+' 秒';
 if(safe==='auto'||safe==='adaptive')return '自适应';
 return ['resolution','output_format','outputFormat'].includes(key)?safe.toUpperCase():safe;
}
export function quoteParameterRows(settings={},tool,model){
 const params=object(settings.providerParams)?settings.providerParams:{},values={...params},schema=object(model?.paramSchema)?model.paramSchema:undefined;
 const sizeOptions=schema?.size?.enum||[],ratioKey=!schema||schema.aspect_ratio?'aspect_ratio':sizeOptions.some(value=>/^\d+:\d+$/.test(String(value)))?'size':undefined;
 const resolutionKey=!schema||schema.resolution?'resolution':sizeOptions.some(value=>/^\d+(?:k|p)$/i.test(String(value)))?'size':undefined;
 const aliases={ratio:ratioKey,resolution:resolutionKey,quality:!schema||schema.quality?'quality':undefined,format:!schema||schema.output_format?'output_format':undefined,count:!schema||schema.count?'count':undefined};
 for(const [alias,key] of Object.entries(aliases))if(key&&values[key]===undefined&&settings[alias]!==undefined)values[key]=settings[alias];
 if(['image','image-set','image-plan'].includes(tool)&&resolutionKey&&params[resolutionKey]===undefined&&settings.imageResolution!==undefined)values[resolutionKey]=settings.imageResolution;
 if(['video','clone','director','prompt'].includes(tool)){
  if(values.duration===undefined&&settings.duration!==undefined)values.duration=settings.duration;
  if(Number.isFinite(settings.targetDuration)&&Number(settings.targetDuration)!==Number(values.duration))values.targetDuration=settings.targetDuration;
  if(values.generate_audio===undefined&&typeof settings.audio==='boolean')values.audio=settings.audio;
 }
 if(object(settings.native))for(const [key,value] of Object.entries(settings.native))if(Object.hasOwn(labels,key)&&values[key]===undefined)values[key]=value;
 if(['video','clone'].includes(tool)){
  // Shared drafts can retain an image's PNG default. Video receipts use their
  // actual native/provider format, falling back to the video output default.
  values.output_format=[values.outputFormat,params.output_format,settings.format].find(value=>typeof value==='string'&&/^(?:mp4|mov|webm|mkv|avi|mpeg)$/i.test(value))||'mp4';
  delete values.outputFormat;
 }
 if(settings.characterReplacement===true){values.mode='character-replacement';values.aspect_ratio='adaptive';delete values.targetDuration;delete values.durationMode;delete values.taskType;}
 return Object.entries(labels).flatMap(([key,label])=>{const value=display(key,values[key]);return value===undefined?[]:[{key,label:settings.characterReplacement===true&&key==='duration'?'输出预占时长':label,value:settings.characterReplacement===true&&key==='aspect_ratio'?'沿用原视频':value}];});
}
export function quoteDisplayExpired(receivedAt,now=Date.now()){
 return !Number.isFinite(receivedAt)||!Number.isFinite(now)||now-receivedAt>=QUOTE_DISPLAY_TTL_MS||receivedAt>now+QUOTE_DISPLAY_TTL_MS;
}
export function quoteTimeLabel(value){
 const ms=typeof value==='number'?value:typeof value==='string'&&value.length<=50?Date.parse(value):NaN;
 return Number.isFinite(ms)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(ms):undefined;
}
export function buildQuoteDisplayContext({request={},quote={},model,receivedAt=Date.now(),mock=false}={}){
 const tool=quote.tool||request.tool,rawSettings=object(request.settings)?request.settings:{},settings=rawSettings.characterReplacement===true&&Number.isFinite(quote.pricing?.outputDurationSeconds)?{...rawSettings,duration:quote.pricing.outputDurationSeconds}:rawSettings,id=text(quote.modelId)||text(settings.modelId),modelName=text(model?.name);
 const context={modelId:id,modelName:model?.id===id&&modelName?modelName:id,receivedAt,parameters:quoteParameterRows(settings,tool,model?.id===id?model:undefined),referenceCount:Array.isArray(request.assetIds)?request.assetIds.length:undefined,mock:mock===true};
 const serverTime=quoteTimeLabel(quote.quotedAt);context.timeLabel=serverTime?'服务端核价时间：'+serverTime:'收到报价时间：'+(quoteTimeLabel(receivedAt)||'待核对');
 context.sourceLabel=context.mock?'报价不可用：正式环境禁止模拟任务':quote.reason==='query_only'?'原任务查询 · 不新增生成':quote.reason==='already_paid'||quote.reason==='already_reserved'?'原任务费用记录':quote.pricing?.source==='ecommerce-api'?'电商-api 当前生效售价':quote.pricing?.policyVersion==='ycapi-cost-plus-v1'?'当前账号接口报价':quote.pricing?.kind==='text'?'当前文字/素材分析接口报价':'服务端当前报价';
 return context;
}
