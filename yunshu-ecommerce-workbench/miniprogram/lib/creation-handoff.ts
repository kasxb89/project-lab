import type { DirectorDraft } from './director';
import { blankDirector,directorBinding,DIRECTOR_SKILLS } from './director';
import type { CreationDraft } from './creation';
import { blankCreation,IMAGE_SKILLS } from './creation';
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
/** Maps an entire Web DraftData or rejects it before the caller touches storage. */
export function mapWebCreationDraft(value:unknown):CreationDraft{
  if(!object(value)||!['image','video'].includes(String(value.tool))||typeof value.prompt!=='string'||value.prompt.length>16000||!Array.isArray(value.selected)||value.selected.length>50||new Set(value.selected).size!==value.selected.length||value.selected.some(id=>typeof id!=='string'||!uuid.test(id))||!object(value.assetRoles)||!object(value.settings)||JSON.stringify(value).length>240000)throw new Error('跨端创作稿缺少完整字段、提示词超长或素材格式超限；原稿未替换，请到Web查看完整内容');
  if(value.director===true||value.imagePlan!==undefined&&value.imagePlan!==null||value.planConfirmed===true)throw new Error('此创作稿含导演稿或套图方案，请使用对应专用入口继续，普通创建稿未替换');
  if(value.autoDirector===true&&!object(value.directorPlan))throw new Error('此创作稿缺少完整导演稿，请使用超级编导入口核对');
  if(value.directorPlan!==undefined&&value.directorPlan!==null&&(value.tool!=='video'||!object(value.directorPlan)||!Array.isArray(value.directorPlan.scenes)||!value.directorPlan.scenes.length||value.directorPlan.scenes.length>48))throw new Error('此创作稿导演稿格式无效，原稿未替换');
  if(value.directorTaskId!==undefined&&(typeof value.directorTaskId!=='string'||value.directorTaskId!==''&&!uuid.test(value.directorTaskId)))throw new Error('原编导任务编号无效，原稿未替换');
  const settings=value.settings,known=['modelId','ratio','resolution','imageResolution','duration','targetDuration','audio','format','quality','language','count','providerParams','native'];
  if(Object.keys(settings).some(key=>!known.includes(key)))throw new Error('跨端草稿含暂不支持的设置字段，原稿未替换，请到Web继续编辑');
  for(const key of ['ratio','resolution','format','language'])if(typeof settings[key]!=='string'||!settings[key]||String(settings[key]).length>200)throw new Error('跨端草稿缺少有效的 '+key+' 设置，原稿未替换');
  if(typeof settings.duration!=='number'||!Number.isFinite(settings.duration)||typeof settings.audio!=='boolean')throw new Error('跨端草稿缺少有效时长或声音设置，原稿未替换');
  for(const key of ['modelId','quality','imageResolution'])if(settings[key]!==undefined&&(typeof settings[key]!=='string'||String(settings[key]).length>(key==='modelId'?100:200)))throw new Error('跨端草稿 '+key+' 格式无效，原稿未替换');
  for(const key of ['count','targetDuration'])if(settings[key]!==undefined&&(typeof settings[key]!=='number'||!Number.isFinite(settings[key])))throw new Error('跨端草稿 '+key+' 格式无效，原稿未替换');
  for(const key of ['native','providerParams'])if(settings[key]!==undefined&&(!object(settings[key])||Object.keys(settings[key]).length>100))throw new Error('跨端草稿 '+key+' 格式超限，原稿未替换');
  if(value.skill!==undefined&&(typeof value.skill!=='string'||value.skill.length>200))throw new Error('跨端草稿技能字段无效，原稿未替换');
  if(value.skill&&value.tool==='image'&&!IMAGE_SKILLS.some(skill=>skill.name===value.skill))throw new Error('此跨端草稿的图片技能尚需专用入口，普通创建稿未替换');
  const roleIds=value.roleIds??[];if(!Array.isArray(roleIds)||roleIds.length>10||new Set(roleIds).size!==roleIds.length||roleIds.some(id=>typeof id!=='string'||!uuid.test(id)))throw new Error('跨端草稿角色身份字段无效，原稿未替换');
  for(const[id,role]of Object.entries(value.assetRoles))if(!value.selected.includes(id)||typeof role!=='string'||!['product','person','background','reference','audio'].includes(role))throw new Error('跨端草稿素材用途与完整引用不匹配，原稿未替换');
  const tool=value.tool as 'image'|'video',draft:CreationDraft={...blankCreation(tool),...copy(settings),tool,prompt:value.prompt,assetIds:[...value.selected] as string[],assetRoles:copy(value.assetRoles) as Record<string,string>,roleIds:[...roleIds] as string[],skill:typeof value.skill==='string'?value.skill:'',webDraft:copy(value)};
  if(typeof settings.modelId==='string'&&settings.modelId){draft.modelId=settings.modelId;draft.parameterModelId=settings.modelId;}
  else{draft.modelId='';draft.requireModelSelection=true;draft.parameterModelId='web-unspecified';}
  if(object(value.directorPlan))draft.directorPlan=copy(value.directorPlan) as unknown as CreationDraft['directorPlan'];
  if(typeof value.directorTaskId==='string')draft.directorTaskId=value.directorTaskId;
  return draft;
}

/** Copy a complete ordinary video into the authoring page without selecting a renderer. */
export function creationToDirectorDraft(source:CreationDraft):DirectorDraft {
  if(source.tool!=='video')throw new Error('请先切换到视频创作，再打开超级编导');
  const skill=source.skill?DIRECTOR_SKILLS.find(item=>item.id===source.skill||item.name===source.skill)?.id:'';
  if(skill===undefined)throw new Error('原视频方向策略尚不能在超级编导中完整编辑，原稿已保留');
  const draft:DirectorDraft={...blankDirector(),prompt:source.prompt,skill,modelId:source.modelId,ratio:source.ratio,resolution:source.resolution,duration:source.targetDuration??source.duration,audio:source.audio,language:source.language,assetIds:[...source.assetIds],assetRoles:copy(source.assetRoles),roleIds:[...(source.roleIds||[])],plan:source.directorPlan?copy(source.directorPlan):null,binding:'',confirmed:'',appliedTaskId:source.directorTaskId||'',...(source.requireModelSelection?{requireModelSelection:true}:{}),...(source.providerParams?{providerParams:copy(source.providerParams)}:{}),...(source.parameterModelId?{parameterModelId:source.parameterModelId}:{}),generationDuration:source.duration};
  if(draft.plan)draft.binding=directorBinding(draft);
  return draft;
}
/** Called after explicit overwrite confirmation. It never selects a model or generates. */
export function applyDirectorCreation(base:CreationDraft,source:DirectorDraft):CreationDraft {
  if(!source.plan||source.binding!==directorBinding(source)||source.confirmed!==JSON.stringify(source.plan))throw new Error('请先核对并确认完整导演稿，再应用到视频创作');
  const staged=source.generationDuration!==undefined&&source.generationDuration!==source.duration;
  const draft:CreationDraft={...copy(base),tool:'video',prompt:source.prompt,skill:source.skill,modelId:source.modelId,ratio:source.ratio,resolution:source.resolution,duration:staged?source.generationDuration!:source.duration,audio:source.audio,language:source.language,assetIds:[...source.assetIds],assetRoles:copy(source.assetRoles),roleIds:[...(source.roleIds||[])],directorPlan:copy(source.plan),directorTaskId:source.appliedTaskId,providerParams:source.providerParams?copy(source.providerParams):undefined,parameterModelId:source.parameterModelId||source.modelId};
  if(staged)draft.targetDuration=source.duration;else delete draft.targetDuration;
  if(source.requireModelSelection)draft.requireModelSelection=true;else delete draft.requireModelSelection;
  delete draft.parameterError;
  return draft;
}
