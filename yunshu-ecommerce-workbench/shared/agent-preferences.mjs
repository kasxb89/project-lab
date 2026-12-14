import { H3_MAX_TARGET_DURATION } from './video-duration-limits.mjs';
import { validateYcapiSettings } from './ycapi-parameters.mjs';
import { normalizeAgentNativeSettings } from './agent-native-settings.mjs';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function invalid(message) { const error = new Error(message); error.status = 400; error.code = 'AGENT_PREFERENCES_INVALID'; throw error; }
const choices = {
  image: { ratio: ['auto','adaptive','16:9','4:3','1:1','3:4','9:16','21:9','4:5','3:2','2:3','5:4','2:1','1:2','3:1','1:3','9:21','1:4','4:1','1:8','8:1'], imageResolution: ['0.5k','1k','2k','4k','auto','1024x1024','1536x1024','1024x1536','1792x1024','1024x1792'], quality: ['low','medium','standard','high','ultra','标准','fast','mini','高清','快速','xhigh','max','auto','0.25','0.5','1','2','真人模特','满血9图','经济','高质量','Fast','pro','std'], format: ['png','jpeg','jpg','bmp','webp'] },
  video: { ratio: ['21:9','16:9','4:3','1:1','3:4','9:16','adaptive','auto','3:2','2:3','4:5','5:4','9:21'], resolution: ['480p','540p','720p','768P','1080p','2K','4k'] },
};

/** Preferences are bounded data, never model instructions or service configuration. */
export function validateAgentPreferences(value) {
  if (value === undefined) return {};
  if (!record(value) || Object.keys(value).some(key => !['image','video'].includes(key))) invalid('Agent 偏好格式无效');
  const result = {};
  for (const kind of ['image','video']) {
    if (value[kind] === undefined) continue;
    const input = value[kind], allowed = ['modelIds', ...Object.keys(choices[kind]), 'providerParams','count', ...(kind === 'video' ? ['duration','targetDuration','audio'] : [])];
    if (!record(input) || Object.keys(input).some(key => !allowed.includes(key))) invalid('Agent '+kind+' 偏好包含不支持的字段');
    const next = {};
    if (input.modelIds !== undefined) {
      if (!Array.isArray(input.modelIds) || input.modelIds.length > 8 || new Set(input.modelIds).size !== input.modelIds.length || input.modelIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9._:-]{1,160}$/.test(id))) invalid('偏好模型选择无效');
      if (input.modelIds.length) next.modelIds = [...input.modelIds];
    }
    for (const [key, values] of Object.entries(choices[kind])) {
      if (input[key] === undefined) continue;
      if (typeof input[key]!=='string'||!values.some(value=>value.toLowerCase()===input[key].toLowerCase())) invalid('Agent 偏好的 '+key+' 不支持');
      next[key] = input[key];
    }
    if (input.duration !== undefined) {
      if (!Number.isInteger(input.duration) || input.duration < 1 || input.duration > H3_MAX_TARGET_DURATION) invalid('Agent视频偏好时长需为1–240秒，具体档位由所选模型校验；超过单次上限仅H3支持分段');
      next.duration = input.duration;
    }
    if(input.count!==undefined){if(!Number.isInteger(input.count)||input.count<1||input.count>50)invalid('偏好生成数量需为1–50整数');next.count=input.count;}
    if(input.audio!==undefined){if(typeof input.audio!=='boolean')invalid('音频偏好须为布尔值');next.audio=input.audio;}
    if(input.targetDuration!==undefined){if(!Number.isInteger(input.targetDuration)||input.targetDuration<4||input.targetDuration>240)invalid('目标成片偏好需为4–240秒');next.targetDuration=input.targetDuration;}
    if(input.providerParams!==undefined){
      if(!record(input.providerParams)||Object.keys(input.providerParams).length>80||Object.entries(input.providerParams).some(([key,v])=>!/^[a-z][a-z0-9_]{0,49}$/i.test(key)||/api.?key|secret|token|authorization|url|images|videos|audios|lane|provider|^model$|^model_id$|prompt|^extra$/i.test(key)||!(typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&v.length<=160&&!/https?:|data:|[\u0000-\u001f]/i.test(v)||Array.isArray(v)&&v.length<=50&&v.every(item=>['string','number','boolean'].includes(typeof item)&&String(item).length<=160&&!/https?:|data:/i.test(String(item))))))invalid('偏好原生参数无效或包含接口/素材/指令字段');
      if(next.modelIds?.length!==1)invalid('原生参数偏好须绑定一个明确模型，多模型请只设置共同偏好');
      next.providerParams=structuredClone(input.providerParams);
    }
    if (Object.keys(next).length) result[kind] = next;
  }
  return result;
}

function capabilityIssue(model, settings, kind) {
  if(model.protocol==='ycapi'){
    const schema=model.paramSchema||{},caps=model.capabilities||{};
    if(settings.ratio!==undefined&&!caps.ratios?.some(value=>value.toLowerCase()===settings.ratio.toLowerCase()))return '画面比例';
    if(settings.quality!==undefined&&!schema.quality)return '画质';if(settings.format!==undefined&&!schema.output_format)return '输出格式';
    if(settings.count!==undefined&&!schema.count&&settings.count!==1)return '数量';
    if(settings.duration!==undefined&&!schema.duration&&!caps.staged)return '视频时长';
    try{validateYcapiSettings(nativePreferences(settings,model),model,{requireAssets:false});return '';}catch(error){return error.message;}
  }
  const caps = model.capabilities || {}, resolution = kind === 'image' ? settings.imageResolution : settings.resolution;
  if (settings.ratio !== undefined && !caps.ratios?.includes(settings.ratio)) return '画面比例';
  if (resolution !== undefined && !caps.resolutions?.includes(resolution)) return '分辨率';
  if (kind === 'video' && settings.duration !== undefined && !caps.durations?.includes(settings.duration)) return '视频时长';
  if (kind === 'image' && settings.quality !== undefined && caps.qualities?.length && !caps.qualities.includes(settings.quality)) return '图片画质';
  if (kind === 'image' && settings.format !== undefined && caps.outputFormats?.length && !caps.outputFormats.includes(settings.format)) return '输出格式';
  return '';
}

function nativePreferences(settings,model){
  const next={...settings,providerParams:{...settings.providerParams}};
  const textMode=model.kind==='image'?'text-to-image':'text-to-video';
  if(next.providerParams.mode===undefined&&model.paramSchema?.mode?.enum?.includes(textMode))next.providerParams.mode=textMode;
  if(model.id==='ycapi-minimax-h3'){
    const explicitNative=next.providerParams.duration;
    if(explicitNative!==undefined&&!model.paramSchema.duration.enum.some(value=>String(value)===String(explicitNative)))invalid('H3 原生单次 duration 须为4–15秒');
    if(next.duration!==undefined&&Number(next.duration)<=15&&explicitNative!==undefined&&Number(next.duration)!==Number(explicitNative))invalid('H3 偏好单次时长冲突');
    const target=next.targetDuration??next.duration;
    if(target!==undefined){
      const nativeDuration=Math.min(15,Number(target));
      if(explicitNative!==undefined&&Number(explicitNative)!==nativeDuration)invalid('H3 单次参数与目标时长不一致，长片单次固定15秒');
      if(next.targetDuration!==undefined&&next.duration!==undefined&&Number(next.duration)!==nativeDuration)invalid('H3 单次时长与目标时长不一致');
      next.targetDuration=target;next.duration=nativeDuration;next.providerParams.duration=String(next.duration);
    }
  }
  if(model.kind==='image'&&model.paramSchema?.size?.enum?.some(value=>/^\d+x\d+$/i.test(String(value)))&&next.imageResolution!==undefined){if(next.providerParams.size!==undefined&&String(next.providerParams.size).toLowerCase()!==String(next.imageResolution).toLowerCase())invalid('图片原生尺寸与偏好分辨率冲突');next.providerParams.size=next.imageResolution;delete next.resolution;}
  return next;
}
function explicitNativeSettings(merged,settings,model){
  const result={...merged};
  if(settings.providerParams?.resolution!==undefined&&settings.imageResolution===undefined&&model.kind==='image')delete result.imageResolution;
  if(settings.providerParams?.size!==undefined){
    if(model.paramSchema?.size?.enum?.some(value=>/^\d+(?:\.\d+)?(?:k|p)$|^\d+x\d+$/i.test(String(value)))&&settings.imageResolution===undefined)delete result.imageResolution;
    if(model.paramSchema?.size?.enum?.some(value=>/^\d+:\d+$/.test(String(value)))&&settings.ratio===undefined)delete result.ratio;
  }
  return result;
}

/** Explicit task settings take priority; preferences fill only absent fields. */
export function applyAgentPreferencesToPlan(plan, value, models) {
  const preferences = validateAgentPreferences(value), next = structuredClone(plan);
  if (!record(next) || !Array.isArray(next.steps)) return next; // The plan validator supplies the precise error.
  const catalog = Array.isArray(models) ? models : [...(models?.images || []), ...(models?.videos || [])];
  for (const step of next.steps) {
    if (!record(step) || !['image','video'].includes(step.tool)) continue;
    const explicitModel=record(step.settings)&&catalog.find(model=>model.id===step.settings.modelId&&model.kind===step.tool);
    if(explicitModel)step.settings=normalizeAgentNativeSettings(step.settings,explicitModel);
    if(!preferences[step.tool])continue;
    const pref = preferences[step.tool], settings = step.settings === undefined ? {} : step.settings;
    if (!record(settings)) continue;
    const { modelIds = [], ...profile } = pref;
    // Native fields are bound to their source model. An explicit different
    // model starts from its own schema instead of inheriting another route's
    // mode, quality, size or batch count.
    const defaults=pref.providerParams&&settings.modelId&&settings.modelId!==modelIds[0]?{}:profile;
    let merged = { ...defaults, ...settings, ...(defaults.providerParams||settings.providerParams?{providerParams:{...defaults.providerParams,...settings.providerParams}}:{}) };
    if(settings.duration!==undefined&&settings.targetDuration===undefined)delete merged.targetDuration;
    for(const [native,alias]of Object.entries({aspect_ratio:'ratio',resolution:'resolution',quality:'quality',count:'count',output_format:'format'}))if(settings.providerParams?.[native]!==undefined&&settings[alias]===undefined)delete merged[alias];
    // Image tasks accept both names; an explicit legacy resolution must also
    // override a preferred imageResolution before the creative validator runs.
    if (step.tool === 'image' && settings.imageResolution === undefined && typeof settings.resolution === 'string' && /^[124]k$/i.test(settings.resolution)) merged.imageResolution = settings.resolution.toLowerCase();
    let selected;
    if (merged.modelId !== undefined) {
      selected = catalog.find(model => model.id === merged.modelId && model.kind === step.tool && ['live','mock'].includes(model.executionMode));
      if (!selected) invalid('所选'+(step.tool === 'image' ? '图片' : '视频')+'模型当前不可用，请重新选择偏好');
    } else if (modelIds.length) {
      // Never silently use an unselected model or an unconfigured preview entry.
      const candidates = modelIds.map(id => catalog.find(model => model.id === id && model.kind === step.tool && ['live','mock'].includes(model.executionMode)));
      if (candidates.some(model => !model)) invalid('偏好模型当前不可用，请重新选择模型或使用智能匹配');
      selected = candidates.find(model => !capabilityIssue(model, explicitNativeSettings(merged,settings,model), step.tool));
      if (!selected) invalid('所选模型不支持当前偏好参数组合，请调整参数');
      merged.modelId = selected.id;
    } else if (Object.keys(defaults).length) {
      selected = catalog.find(model => model.kind === step.tool && ['live','mock'].includes(model.executionMode) && !capabilityIssue(model, explicitNativeSettings(merged,settings,model), step.tool));
      if (!selected) invalid('当前没有支持这些偏好参数的模型，请调整参数');
      merged.modelId = selected.id;
    }
    if (selected) {
      merged=explicitNativeSettings(merged,settings,selected);
      const issue = capabilityIssue(selected, merged, step.tool);
      if (issue) invalid(selected.name+'不支持所选'+issue+'，请调整偏好或本次任务参数');
      if(selected.protocol==='ycapi'){
        const explicitMode=merged.providerParams?.mode!==undefined;
        merged=validateYcapiSettings(nativePreferences(merged,selected),selected,{requireAssets:false});delete merged.mode;
        if(!explicitMode){
          delete merged.providerParams.mode;
          if(step.assetIds?.length&&settings.ratio===undefined&&selected.paramSchema?.aspect_ratio?.available_when){delete merged.ratio;delete merged.providerParams.aspect_ratio;}
        }
      }
    }
    step.settings = merged;
  }
  return next;
}
