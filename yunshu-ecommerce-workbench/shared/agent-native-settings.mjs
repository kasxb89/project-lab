// Planner output is data. Only the explicitly selected model may name native
// scalar parameters; references and provider configuration never come from it.
export const AGENT_GENERATION_SETTING_FIELDS = Object.freeze(['modelId','ratio','resolution','imageResolution','duration','targetDuration','audio','format','quality','language','visualOnly','count','providerParams']);
const commonFields = new Set(AGENT_GENERATION_SETTING_FIELDS);
const scalarTypes = new Set(['enum','int','number','float','bool','string']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value,key) => Object.prototype.hasOwnProperty.call(value,key);
const forbidden = /^(?:prompt|images|videos|audios|url|cref|sref|extra|api_?key|authorization|token|secret|base_?url|endpoint|lane(?:_id)?|pinned_lane_id|model(?:_id)?|provider|reference_urls)$/i;
const fail = key => {const error=new Error(`工具设置包含不支持或冲突的字段：${key}；请重新选择对应模型参数后重试`);error.code='AGENT_PLAN_INVALID';error.status=400;throw error;};
const same = (first,second,field) => Object.is(first,second) || field.type==='enum' && typeof first==='string' && typeof second==='string' && first.toLowerCase()===second.toLowerCase();

/** Accept a misplaced native scalar without weakening the model validator.
 * Common aliases keep their existing semantics (including H3 target duration).
 * Enum values/types/ranges and alias conflicts are still checked by the actual
 * model schema after preferences, and again before quote/submission.
 */
export function normalizeAgentNativeSettings(settings,model) {
  if(!object(settings)||!model||model.protocol!=='ycapi'||settings.modelId!==model.id)return settings;
  if(settings.providerParams!==undefined&&(!object(settings.providerParams)||Object.keys(settings.providerParams).length>100))fail('providerParams');
  const schema=model.paramSchema||model.param_schema||{},extras=Object.keys(settings).filter(key=>!commonFields.has(key));
  if(!extras.length)return settings;
  const result={...settings},params={...settings.providerParams};
  for(const key of extras){
    const field=own(schema,key)&&schema[key],value=settings[key];
    if(forbidden.test(key)||!field||!scalarTypes.has(field.type)||!['string','number','boolean'].includes(typeof value))fail(key);
    if(own(params,key)&&!same(params[key],value,field))fail(key);
    params[key]=value;delete result[key];
  }
  return {...result,providerParams:params};
}
