import type { Asset, CreativeInput, CreativeTask, DirectorPlan, ModelDescriptor, Quote } from './business';
import { config } from '../config';
import { applyParameters,materialRequirements,nativeErrors,parameterErrors,parameterInput,parameterSchema,parameterAvailable,updateParameter,promptOptional,validateSchemaMaterials } from './model-parameters';
import type { NativeVideoOptions,ParameterSettings } from './model-parameters';
import type { RoleRecord } from './roles';
import { directorReferenceGroups } from './director-reference-groups';

export type CreationTool = 'image' | 'video';
export type SubmissionTool = CreationTool | 'clone';
export type MaterialRole = 'product' | 'person' | 'background' | 'reference' | 'audio';
export interface CreationDraft extends ParameterSettings {
  tool: CreationTool; prompt: string; modelId: string; ratio: string; resolution: string;
  duration: number; audio: boolean; format: string; quality: string; language: string; skill: string;
  assetIds: string[]; assetRoles: Record<string, string>;
  providerParams?:Record<string,unknown>;native?:NativeVideoOptions;parameterModelId?:string;targetDuration?:number;count?:number;imageResolution?:string;parameterError?:string;
  roleIds?:string[];directorPlan?:DirectorPlan;directorTaskId?:string;requireModelSelection?:boolean;webDraft?:Record<string,unknown>;webTransferNonce?:string;
}
export interface LocalStorage {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
  removeStorageSync(key: string): void;
}
interface SkillRequirement { role: MaterialRole; label: string; minimum: number; maximum?: number; }
export interface ImageSkill { name: string; requirements: SkillRequirement[]; needsPrompt?: boolean; }
export const IMAGE_SKILLS: ImageSkill[] = [
  { name: '脸部三视图', requirements: [{ role: 'person', label: '人物参考', minimum: 1 }] },
  { name: '人物四视图', requirements: [{ role: 'person', label: '人物参考', minimum: 1 }] },
  { name: '模特换脸', requirements: [{ role: 'reference', label: '原始模特图', minimum: 1, maximum: 1 }, { role: 'person', label: '目标人物', minimum: 1 }] },
  { name: '人脸融合', requirements: [{ role: 'person', label: '人物参考', minimum: 2, maximum: 2 }] },
  { name: '服装上身', requirements: [{ role: 'product', label: '服装商品图', minimum: 1 }, { role: 'person', label: '模特人物图', minimum: 1 }] },
  { name: '商品使用', requirements: [{ role: 'product', label: '商品参考', minimum: 1 }] },
  { name: '商品白底图', requirements: [{ role: 'product', label: '商品参考', minimum: 1 }] },
  { name: '服装改款', requirements: [{ role: 'product', label: '待改款服装', minimum: 1 }], needsPrompt: true },
  { name: '人物入景', requirements: [{ role: 'person', label: '人物参考', minimum: 1 }, { role: 'background', label: '背景参考', minimum: 1 }] },
  { name: '人物真人感', requirements: [{ role: 'person', label: '人物参考', minimum: 1 }] },
  { name: '图片精修', requirements: [{ role: 'reference', label: '待精修图片', minimum: 1 }] },
];
const identifier = /^[a-f0-9-]{36}$/;
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function ownerKey(owner: string, suffix: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(owner) || owner === 'anonymous') throw new Error('请先登录创作账号');
  return 'yunshu.mp.creation.v1:' + encodeURIComponent(config.apiBaseUrl) + ':' + owner + ':' + suffix;
}
export function blankCreation(tool: CreationTool): CreationDraft {
  return { tool, prompt: '', modelId: '', ratio: tool === 'image' ? 'auto' : '9:16', resolution: tool === 'image' ? '1k' : '480p',
    duration: 6, audio: true, format: 'png', quality: 'high', language: '中文', skill: '', assetIds: [], assetRoles: {} };
}
export function normalizeCreation(value: unknown, tool: CreationTool): CreationDraft {
  const base = blankCreation(tool); if (!object(value)) return base;
  for (const key of ['prompt','modelId','ratio','resolution','format','quality','language'] as const) if (typeof value[key] === 'string') base[key] = value[key].slice(0, key === 'prompt' ? 16000 : 200);
  if(typeof value.skill==='string')base.skill=value.skill;
  if (typeof value.duration === 'number' && Number.isFinite(value.duration)) base.duration = value.duration;
  if (typeof value.audio === 'boolean') base.audio = value.audio;
  // Preserve optional-field insertion order: other creation drafts fingerprint
  // the complete object before and after persistence.
  for(const key of Object.keys(value)){
    if(['parameterModelId','parameterError','imageResolution','webTransferNonce'].includes(key)&&typeof value[key]==='string')base[key]=value[key];
    if(['targetDuration','count'].includes(key)&&typeof value[key]==='number')base[key]=value[key];
    if(['providerParams','native'].includes(key)&&value[key]!==undefined){if(object(value[key]))base[key]=JSON.parse(JSON.stringify(value[key])) as unknown;else base.parameterError='原高级参数格式无效，请明确应用当前模型参数';}
  }
  if(value.directorPlan!==undefined){if(!object(value.directorPlan)||!Array.isArray(value.directorPlan.scenes))throw new Error('原导演稿格式无法确认，未替换草稿');if(JSON.stringify(value.directorPlan).length>240000)throw new Error('原导演稿超过本机容量，未替换草稿');base.directorPlan=JSON.parse(JSON.stringify(value.directorPlan)) as DirectorPlan;}
  if(value.directorTaskId!==undefined){if(typeof value.directorTaskId!=='string'||value.directorTaskId!==''&&!identifier.test(value.directorTaskId))throw new Error('原编导任务编号无效，未替换草稿');base.directorTaskId=value.directorTaskId;}
  if(Array.isArray(value.roleIds))base.roleIds=[...value.roleIds] as string[];
  if(value.requireModelSelection===true)base.requireModelSelection=true;
  if(object(value.webDraft))base.webDraft=JSON.parse(JSON.stringify(value.webDraft)) as Record<string,unknown>;
  if (tool === 'image' && !IMAGE_SKILLS.some(item => item.name === base.skill)) base.skill = '';
  base.assetIds = Array.isArray(value.assetIds) ? [...new Set(value.assetIds.filter((id): id is string => typeof id === 'string' && identifier.test(id)))].slice(0, 50) : [];
  if (object(value.assetRoles)) for (const id of base.assetIds) if (typeof value.assetRoles[id] === 'string' && ['product','person','background','reference','audio'].includes(value.assetRoles[id] as string)) base.assetRoles[id] = value.assetRoles[id] as string;
  return base;
}
export function loadCreation(storage: LocalStorage, owner: string, tool: CreationTool): CreationDraft {
  return normalizeCreation(storage.getStorageSync(ownerKey(owner, 'draft:' + tool)), tool);
}
export function saveCreation(storage: LocalStorage, owner: string, draft: CreationDraft): void {
  storage.setStorageSync(ownerKey(owner, 'draft:' + draft.tool), normalizeCreation(draft, draft.tool));
}
export function applyModel(draft: CreationDraft, model: ModelDescriptor): CreationDraft {
  const caps = model.capabilities;
  const resolution = caps.resolutions.find(value => value.toLowerCase() === draft.resolution.toLowerCase()) || caps.resolutions[0] || '';
  const durations = caps.durations.filter(value => Number.isFinite(value) && value >= 4);
  const base=model.paramSchema?draft:{ ...draft,ratio: caps.ratios.includes(draft.ratio)||draft.native&&['edit','extend'].includes(draft.native.taskType||'')&&draft.ratio==='adaptive' ? draft.ratio : caps.ratios[0] || '', resolution,
    duration: durations.includes(draft.duration) ? draft.duration : durations.reduce((closest, value) => Math.abs(value - draft.duration) < Math.abs(closest - draft.duration) ? value : closest, durations[0] || 6) };
  let providerParams=draft.providerParams;if(!model.paramSchema){providerParams={...draft.providerParams};const schema=parameterSchema(model);for(const[key,value]of Object.entries({aspect_ratio:base.ratio,resolution:base.resolution,duration:base.duration,generate_audio:base.audio,output_format:base.format,quality:base.quality,count:base.count}))if(schema[key]&&value!==undefined)providerParams[key]=value;}
  let next=applyParameters({...base,providerParams,parameterModelId:draft.parameterModelId||draft.modelId},model) as CreationDraft;
  if(draft.tool==='video'&&draft.directorPlan){
    const expected=draft.directorPlan.scenes[draft.directorPlan.scenes.length-1]?.end,staged=model.protocol==='ycapi'?caps.staged:undefined;
    next={...next,ratio:draft.ratio,audio:draft.audio,language:draft.language,directorPlan:draft.directorPlan,directorTaskId:draft.directorTaskId,native:draft.native};
    const target=Number.isFinite(expected)?expected!:draft.targetDuration??draft.duration;
    if(staged){next.targetDuration=target;next.duration=Math.min(staged.maxSegmentDuration,target);}else{next.duration=target;delete next.targetDuration;}
    const schema=parameterSchema(model),modes=schema.mode?.enum||schema.mode?.options?.map(option=>option.value)||[];
    if(modes.includes('reference')&&((draft.modelId!==model.id&&draft.assetIds.length>1)||model.id==='ycapi-minimax-h3')){
      const authoring={ratio:next.ratio,audio:next.audio,language:next.language,duration:next.duration,targetDuration:next.targetDuration};
      next={...applyParameters(updateParameter(next,model,'mode','reference'),model),...authoring,native:draft.native} as CreationDraft;
    }
    const params={...next.providerParams};
    for(const[key,value]of Object.entries({aspect_ratio:next.ratio,audio:next.audio,generate_audio:next.audio,duration:next.duration,...(schema.size?.enum?.some(value=>/^\d+:\d+$/.test(String(value)))?{size:next.ratio}:{})}))if(schema[key]&&parameterAvailable(schema[key].available_when,params))params[key]=key==='duration'&&typeof schema.duration.enum?.[0]==='string'?String(value):value;
    if(model.paramSchema||draft.providerParams!==undefined)next.providerParams=params;
  }
  delete next.parameterError;delete next.requireModelSelection;if(!model.paramSchema&&draft.providerParams===undefined)delete next.providerParams;return next;
}
export function materialType(asset: Asset): 'image' | 'video' | 'audio' {
  return asset.kind==='audio'?'audio':asset.mime.startsWith('video/') ? 'video' : asset.mime.startsWith('audio/') ? 'audio' : 'image';
}
export function materialRole(asset: Asset, roles: Record<string, string>): MaterialRole {
  const type = materialType(asset), wanted = roles[asset.id];
  if (type === 'audio') return 'audio';
  if (type === 'video') return 'reference';
  return ['product','person','background','reference'].includes(wanted) ? wanted as MaterialRole : ['product','person','background'].includes(asset.kind) ? asset.kind as MaterialRole : 'reference';
}
export function creationInput(draft: CreationDraft, model: ModelDescriptor | undefined, assets: Asset[],tasks:CreativeTask[]=[],roleRecords:RoleRecord[]=[]): CreativeInput {
  if (!model || model.id !== draft.modelId || model.kind !== draft.tool || model.executionMode === 'unavailable') throw new Error('请选择已连接的生成模型');
  const caps = model.capabilities;
  if(draft.parameterError)throw new Error(draft.parameterError);
  if(typeof draft.skill!=='string'||draft.skill.length>200)throw new Error('创作方向须为不超过200字的文本，请核对原稿');
  if(draft.requireModelSelection)throw new Error('此跨端草稿未指定确切模型，请明确选择并应用模型参数');
  const directorIssue=creationDirectorIssue(draft,model);if(directorIssue)throw new Error(directorIssue);
  const issues=parameterErrors(model,draft);if(issues.length)throw new Error(issues.join('；'));
  const selected = draft.assetIds.map(id => assets.find(asset => asset.id === id && !asset.archived));
  if (selected.some(asset => !asset)) throw new Error('部分参考素材已失效，请重新选择');
  const materials = selected as Asset[];
  validateCreationRoles(draft,roleRecords,assets);
  const directorPlan=draft.directorPlan?checkedCreationDirectorPlan(draft,materials):undefined;
  const scoped=!!directorPlan&&model.protocol==='ycapi'&&(model.upstreamModelId==='minimax-h3'||model.id==='ycapi-minimax-h3');
  const groups=scoped?directorReferenceGroups(directorPlan!,{duration:draft.targetDuration??draft.duration,audio:draft.audio},materials):[materials];
  const types = { image: 0, video: 0, audio: 0 };
  for (const asset of materials) types[materialType(asset)]++;
  if (draft.tool === 'image' && (types.video || types.audio)) throw new Error('图片创作仅接受图片参考');
  if(!model.paramSchema&&(types.image > caps.maxImages || types.video > caps.maxVideos || types.audio > caps.maxAudio)) throw new Error(`此模型最多支持${caps.maxImages}张图片、${caps.maxVideos}段视频、${caps.maxAudio}段音频参考`);
  if(draft.tool==='video'&&!scoped&&(types.image>9||types.video>3||types.audio>3||materials.length>15))throw new Error('普通视频最多9张图片、3段视频、3段音频，合计15项');
  if(scoped){for(const group of groups){const count={image:0,video:0,audio:0};group.forEach(asset=>count[materialType(asset)]++);if(count.image>caps.maxImages||count.video>caps.maxVideos||count.audio>caps.maxAudio)throw new Error('原导演稿单段素材数量超过视频模型限制；全部素材与原稿已保留，请核对分镜绑定或选择兼容模型');validateSchemaMaterials(model,draft,group);}}
  else if(model.paramSchema)validateSchemaMaterials(model,draft,materials);
  else if(draft.tool==='video'){
    if(types.audio&&!types.image&&!types.video&&!caps.audioOnly)throw new Error('声音参考需要同时选择图片或视频');
    for(const type of ['video','audio'] as const){const timed=materials.filter(asset=>materialType(asset)===type),minimum=model.protocol==='dashscope-videos'?1:draft.native?.taskType==='edit'&&type==='video'?4:2,maximum=caps.maxReferenceDuration||15;if(timed.some(asset=>!Number.isFinite(asset.duration)||asset.duration!<minimum||asset.duration!>maximum)||timed.reduce((sum,asset)=>sum+(asset.duration||0),0)>maximum)throw new Error(`${type==='video'?'视频':'音频'}参考需已核验真实时长，每段${minimum}–${maximum}秒且总时长不超过${maximum}秒`);}
  }
  const nativeIssues=nativeErrors(draft,model,materials,tasks,assets);if(nativeIssues.length)throw new Error(nativeIssues.join('；'));
  const roles = Object.fromEntries(materials.map(asset => [asset.id, materialRole(asset, draft.assetRoles)]));
  const skill = draft.tool === 'image' ? IMAGE_SKILLS.find(item => item.name === draft.skill) : undefined;
  if (!draft.prompt.trim() && !draft.native?.draftSourceTaskId&&!promptOptional(model,draft)&&(!skill || skill.needsPrompt)) throw new Error(skill?.needsPrompt ? '请填写具体修改要求' : '请描述你想创作的内容');
  if(draft.prompt.length>Math.min(16000,model.maxPromptChars||16000))throw new Error('提示词超过当前模型长度限制');
  if(!['中文','zh','无文案','none','英文','en','泰国','泰语','th','马来西亚','马来语','ms','巴西','葡萄牙语','pt-BR','不限','auto'].includes(draft.language))throw new Error('原画面文案语言不支持，请明确选择语言');
  if(!model.paramSchema&&(!['png','jpeg','webp'].includes(draft.format)||!['低','low','标准','standard','medium','高','high','超高','ultra'].includes(draft.quality)))throw new Error('原图片格式或画质不支持，请明确选择');
  for (const requirement of skill?.requirements || []) {
    const count = materials.filter(asset => roles[asset.id] === requirement.role).length;
    if (count < requirement.minimum || count > (requirement.maximum ?? 9)) throw new Error(`${skill!.name}需要${requirement.minimum}${requirement.maximum === requirement.minimum ? '张' : '张以上'}${requirement.label}，请在素材库指定用途`);
  }
  const parameters=parameterInput(model,draft),native=draft.native?{...draft.native}:undefined;
  if(native?.taskType==='edit'||native?.draftSourceTaskId)native.durationMode='auto';
  const duration=native?.durationMode==='auto'?caps.maxGenerationDuration:draft.duration;
  const settings:Record<string,unknown>=model.protocol==='ycapi'?{...parameters,language:draft.language}:{modelId:model.id,ratio:draft.ratio,resolution:draft.resolution,duration:draft.tool==='image'?6:duration,audio:draft.audio,imageResolution:draft.tool==='image'?draft.resolution.toLowerCase():'1k',format:draft.format,quality:draft.quality,language:draft.language,...parameters,...(native?{native,duration}:{})};
  if(directorPlan){settings.ratio=draft.ratio;settings.audio=draft.audio;settings.language=draft.language;}
  return { tool: draft.tool, prompt: draft.prompt.trim(), assetIds: [...draft.assetIds], assetRoles: roles,
    ...(draft.roleIds?.length?{roleIds:[...draft.roleIds]}:{}),...(directorPlan?{directorPlan}:{}),
    ...(skill ? { skill: skill.name } : draft.tool==='video'&&draft.skill?{skill:draft.skill}:{}), settings };
}
/** Authoring duration and the saved script are never rewritten to fit a renderer. */
export function creationDirectorIssue(draft:CreationDraft,model:ModelDescriptor):string {
  if(!draft.directorPlan)return '';
  if(draft.tool!=='video')return '导演稿只能用于视频创作，请从视频入口继续';
  const expected=draft.directorPlan.scenes[draft.directorPlan.scenes.length-1]?.end,actual=draft.targetDuration??draft.duration;
  if(!Number.isFinite(expected)||expected!<4||expected!>240)return '原导演稿时间线无效，请在超级编导中核对';
  if(actual!==expected)return `已保留原导演稿（${expected}秒），当前设置为${actual}秒；请选择支持原时长的模型或在超级编导中调整原稿`;
  const staged=model.protocol==='ycapi'?model.capabilities.staged:undefined;
  if(staged?(expected!<staged.minSegmentDuration||expected!>staged.maxTargetDuration):!model.capabilities.durations.includes(expected!))return `已保留原导演稿（${expected}秒），${model.name}不支持原时长；请选择支持${expected}秒的模型`;
  if(!staged&&draft.duration!==expected)return `已保留原导演稿（${expected}秒），当前模型的生成时长不一致，请重新选择支持原时长的模型`;
  if(draft.native&&Object.keys(draft.native).length)return '已保留导演稿与原高级设置；导演稿不能同时使用样片或自动时长等高级模式，请明确重置高级设置';
  return '';
}
function checkedCreationDirectorPlan(draft:CreationDraft,assets:Asset[]):DirectorPlan {
  const plan=draft.directorPlan!,selected=new Set(draft.assetIds),covered=new Set<string>();
  const refs=(value:unknown,label:string):string[]=>{if(!Array.isArray(value)||new Set(value).size!==value.length||value.some(id=>typeof id!=='string'||!selected.has(id)))throw new Error(label+'必须完整绑定到已选素材，请在超级编导中核对');return value as string[];};
  if(!Array.isArray(plan.scenes)||!plan.scenes.length||plan.scenes.length>48||typeof plan.title!=='string'||typeof plan.summary!=='string'||!Array.isArray(plan.notes)||plan.notes.some(note=>typeof note!=='string'))throw new Error('原导演稿结构不完整，请在超级编导中核对');
  const audio=refs(plan.audioAssetIds??[],'全局声音');if(audio.some(id=>!assets.find(asset=>asset.id===id)?.mime.startsWith('audio/')))throw new Error('原导演稿全局声音绑定无效，请在超级编导中核对');audio.forEach(id=>covered.add(id));
  const subjects=new Map<string,string[]>();
  if(plan.subjects!==undefined){if(!Array.isArray(plan.subjects)||plan.subjects.length>30)throw new Error('原导演稿主体格式无效，请在超级编导中核对');for(const subject of plan.subjects){if(!object(subject)||typeof subject.id!=='string'||!subject.id||subjects.has(subject.id)||typeof subject.title!=='string'||typeof subject.description!=='string')throw new Error('原导演稿主体格式无效，请在超级编导中核对');const ids=refs(subject.assetIds,'主体参考');if(!ids.length||ids.some(id=>!assets.find(asset=>asset.id===id)?.mime.startsWith('image/')))throw new Error('原导演稿主体参考无效，请在超级编导中核对');subjects.set(subject.id,ids);}}
  let end=0;
  for(const [index,scene] of plan.scenes.entries()){
    if(!object(scene)||typeof scene.start!=='number'||typeof scene.end!=='number'||!Number.isFinite(scene.start)||!Number.isFinite(scene.end)||Math.abs(scene.start-end)>0.000001||scene.end-scene.start<1/30||['title','description','dialogue','camera','prompt'].some(key=>typeof scene[key]!=='string'))throw new Error('原导演稿镜头'+(index+1)+'不完整，请在超级编导中核对');
    const ids=refs(scene.assetIds,'镜头素材'),supporting=refs(scene.supportingAssetIds??[],'辅助参考');
    if(supporting.some(id=>!ids.includes(id)||!assets.find(asset=>asset.id===id)?.mime.startsWith('image/')))throw new Error('原导演稿辅助参考须为本镜已绑定图片，请在超级编导中核对');
    if(scene.subjectIds!==undefined){if(!Array.isArray(scene.subjectIds)||new Set(scene.subjectIds).size!==scene.subjectIds.length||scene.subjectIds.some(id=>!subjects.has(id)||!subjects.get(id)!.some(assetId=>ids.includes(assetId))||subjects.get(id)!.some(assetId=>supporting.includes(assetId))))throw new Error('原导演稿主体或辅助参考绑定冲突，请在超级编导中核对');}
    if(draft.audio&&scene.dialogue&&scene.end-scene.start>15.000001)throw new Error('原导演稿对白超过单镜15秒，请在超级编导中核对，不会自动删台词');
    ids.forEach(id=>covered.add(id));end=scene.end;
  }
  if(draft.assetIds.some(id=>!covered.has(id)))throw new Error('已保留全部已选素材，原导演稿尚有未绑定素材；请在超级编导中核对');
  return JSON.parse(JSON.stringify(plan)) as DirectorPlan;
}
export function creationRoleImages(role:RoleRecord,assets:Asset[]):string[]{
  if(!role||!identifier.test(role.id)||role.type!=='role'||role.archived||role.data.authorized!==true||!Array.isArray(role.data.imageIds)||!role.data.imageIds.length||role.data.imageIds.length>6||role.data.imageIds.some(id=>id!==null&&id!==''&&(typeof id!=='string'||!identifier.test(id))))throw new Error('请选择已授权且图片槽完整的有效角色');
  const images=role.data.imageIds.filter((id):id is string=>!!id);if(!images.length||new Set(images).size!==images.length||images.some(id=>!assets.some(asset=>asset.id===id&&!asset.archived&&asset.mime.startsWith('image/'))))throw new Error('角色图片已失效或归档，请刷新并核对完整角色图片');
  return images;
}
export function validateCreationRoles(draft:CreationDraft,roles:RoleRecord[],assets:Asset[]):void{
  const ids=draft.roleIds||[];if(!Array.isArray(ids)||ids.length>10||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!identifier.test(id)))throw new Error('角色身份最多10个有效且不重复的角色');
  for(const id of ids){const role=roles.find(role=>role.id===id);if(!role)throw new Error('原角色档案已失效，请刷新或明确解除绑定');for(const image of creationRoleImages(role,assets))if(!draft.assetIds.includes(image)||materialRole(assets.find(asset=>asset.id===image)!,draft.assetRoles)!=='person')throw new Error('角色图片或用途已改变，请重新选择完整角色图片与身份');}
}
export function bindCreationRole(draft:CreationDraft,role:RoleRecord,assets:Asset[],model?:ModelDescriptor):CreationDraft{
  const images=creationRoleImages(role,assets),assetIds=[...new Set([...draft.assetIds,...images])],roleIds=[...new Set([...(draft.roleIds||[]),role.id])];if(roleIds.length>10||assetIds.length>50)throw new Error('添加角色后超出角色或素材上限');
  const max=model?.paramSchema?materialRequirements(model,draft).find(field=>field.mediaType==='image')?.maxItems??0:model?.capabilities.maxImages??14,count=assetIds.filter(id=>assets.find(asset=>asset.id===id)?.mime.startsWith('image/')).length;
  if(count>Math.min(draft.tool==='video'?9:14,max))throw new Error('添加角色的完整图片后超出当前模型图片上限，请先移除部分素材');
  return {...draft,assetIds,roleIds,assetRoles:{...draft.assetRoles,...Object.fromEntries(images.map(id=>[id,'person']))}};
}
export function validQuotePricing(value:unknown):boolean {
  if(value===undefined)return true;
  if(!object(value)||value.currency!=='CNY'||![value.totalRmb,value.reservedRmb].every(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0)||(value.reservedRmb as number)<(value.totalRmb as number))return false;
  if(value.kind!=='text')return true;
  const nonnegative=(number:unknown)=>typeof number==='number'&&Number.isFinite(number)&&number>=0;
  if(typeof value.estimated!=='boolean'||typeof value.policyVersion!=='string'||!value.policyVersion||value.markupRmb!==undefined&&value.markupRmb!==0||value.creditsPerCny!==undefined&&value.creditsPerCny!==1000)return false;
  if(![value.credits,value.reservedCredits].every(number=>number===undefined||nonnegative(number))||![value.maxInputTokens,value.maxOutputTokens].every(number=>number===undefined||nonnegative(number)&&Number.isSafeInteger(number)))return false;
  if(value.inputMode!==undefined||value.imageCount!==undefined||value.imageInputTokenUpperBound!==undefined){
    if(value.inputMode!=='prepared-media'||!Number.isSafeInteger(value.imageCount)||!nonnegative(value.imageCount)||Number(value.imageCount)>600||!Number.isSafeInteger(value.imageInputTokenUpperBound)||value.imageInputTokenUpperBound!==Number(value.imageCount)*1024)return false;
  }
  if(value.ratesPerMillionTokens!==undefined){if(!object(value.ratesPerMillionTokens)||!['peak','offPeak'].every(period=>{const rate=(value.ratesPerMillionTokens as Record<string,unknown>)[period];return object(rate)&&[rate.cacheHit,rate.cacheMiss,rate.output].every(nonnegative);}))return false;}
  if(value.precision!==undefined&&(!object(value.precision)||!Number.isSafeInteger(value.precision.moneyScale)||Number(value.precision.moneyScale)<=0||value.precision.creditDecimals!==2||value.precision.creditRounding!=='ceil'))return false;
  if(value.actualRatePeriod!==undefined&&!['peak','offPeak'].includes(value.actualRatePeriod as string))return false;
  if(value.actualUsage!==undefined){const usage=value.actualUsage;if(!object(usage)||![usage.prompt_tokens,usage.prompt_cache_hit_tokens,usage.prompt_cache_miss_tokens,usage.completion_tokens,usage.total_tokens].every(number=>nonnegative(number)&&Number.isSafeInteger(number))||Number(usage.prompt_cache_hit_tokens)+Number(usage.prompt_cache_miss_tokens)!==usage.prompt_tokens||Number(usage.prompt_tokens)+Number(usage.completion_tokens)!==usage.total_tokens)return false;}
  return true;
}
export function textQuotePrice(quote:Pick<Quote,'enabled'|'credits'|'availableCredits'|'pricing'>):string|undefined {
  const pricing=quote.pricing;if(pricing?.kind!=='text')return undefined;
  if(!validQuotePricing(pricing))throw new Error('文本原价报价无法确认，请重新读取');
  const money=(value:number)=>'¥'+value.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:9,useGrouping:false});
  const verified=pricing.estimated===false&&!!pricing.actualUsage&&!!pricing.actualRatePeriod,subject=pricing.inputMode==='prepared-media'?'素材分析':'文本';
  let text=subject+(pricing.estimated?'上游原价预算 ':verified?'上游原价 ':'费用待核对 ')+money(pricing.totalRmb)+'，最高预占 '+money(pricing.reservedRmb)+'。零加价，按实际 tokens 结算，积分按0.01向上取整（保留两位），预占按高峰上界。';
  if(pricing.inputMode==='prepared-media')text+='输入图片'+pricing.imageCount+'张，图片输入token上界'+pricing.imageInputTokenUpperBound+'。';
  if(pricing.creditsPerCny!==undefined)text+='1元='+pricing.creditsPerCny+'积分。';
  if(quote.enabled)text+='预计预占 '+quote.credits.toFixed(2)+' 积分，可用 '+quote.availableCredits.toFixed(2)+' 积分。';
  if(verified)text+='已按实际 tokens 结算（'+(pricing.actualRatePeriod==='peak'?'高峰':'空闲')+'），缓存命中 '+pricing.actualUsage!.prompt_cache_hit_tokens+'、未命中 '+pricing.actualUsage!.prompt_cache_miss_tokens+'、输出 '+pricing.actualUsage!.completion_tokens+' tokens。';
  else text+='用量或峰谷不明时保留待核对，预占上限不代表最终费用。';
  if(pricing.ratesPerMillionTokens)for(const period of ['peak','offPeak'] as const){const rate=pricing.ratesPerMillionTokens[period];text+=(period==='peak'?'高峰':'空闲')+'费率（元/百万 tokens）：命中 '+money(rate.cacheHit)+'、未命中 '+money(rate.cacheMiss)+'、输出 '+money(rate.output)+'。';}
  return text;
}
export function validQuote(quote: Quote): boolean {
  return !!quote && typeof quote.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(quote.fingerprint) && Number.isFinite(quote.credits) && quote.credits >= 0 && Number.isFinite(quote.availableCredits) && quote.availableCredits >= 0 && typeof quote.sufficientBalance === 'boolean' && typeof quote.enabled === 'boolean' && typeof quote.chargeable === 'boolean' && validQuotePricing(quote.pricing);
}
export interface SubmissionIntent { state: 'submitting' | 'unknown' | 'known'; createdAt: number; taskId?: string; nonce?:string; }
export function readSubmission(storage: LocalStorage, owner: string, tool: SubmissionTool): SubmissionIntent | undefined {
  const value = storage.getStorageSync(ownerKey(owner, 'submission:' + tool));
  if (value === undefined || value === null || value === '') return undefined;
  if (!object(value) || !['submitting','unknown','known'].includes(value.state as string) || value.state === 'known' && (typeof value.taskId !== 'string' || !identifier.test(value.taskId))) return { state:'unknown', createdAt:0 };
  return { state: value.state as SubmissionIntent['state'], createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
    ...(typeof value.nonce === 'string' ? {nonce:value.nonce} : {}),
    ...(typeof value.taskId === 'string' && identifier.test(value.taskId) ? {taskId:value.taskId} : {}) };
}
export function clearSubmission(storage: LocalStorage, owner: string, tool: SubmissionTool): void {
  storage.removeStorageSync(ownerKey(owner, 'submission:' + tool));
}
export async function submitCreation(storage: LocalStorage, owner: string, input: CreativeInput, post: () => Promise<CreativeTask>): Promise<CreativeTask> {
  const tool = input.tool as SubmissionTool;
  if (!['image','video','clone'].includes(tool)) throw new Error('创作类型无效');
  const key = ownerKey(owner, 'submission:' + tool);
  if (readSubmission(storage, owner, tool)) throw new Error('此创作已有提交记录，请先查看任务中心');
  // Reserve durably before the request. A crash or lost response remains locked.
  const nonce = Date.now() + ':' + Math.random(), createdAt = Date.now();
  storage.setStorageSync(key, { state: 'submitting', createdAt, nonce });
  const mark = (state:SubmissionIntent['state'], taskId?:string):void => {
    try {
      // An explicit new creation may have replaced this intent while its
      // response was in flight. Never overwrite the new operation's receipt.
      if (readSubmission(storage,owner,tool)?.nonce === nonce) storage.setStorageSync(key,{state,createdAt,nonce,...(taskId?{taskId}:{})});
    } catch { /* Preserve the durable reservation if the receipt cannot be saved. */ }
  };
  let result: CreativeTask;
  try { result = await post(); }
  catch (error) { mark('unknown'); throw error; }
  if (!result || typeof result.id !== 'string' || !identifier.test(result.id)) {
    mark('unknown');
    throw new Error('任务编号未确认，请先查看任务中心，勿重复提交');
  }
  // A known task is returned even if its receipt cannot be cached; callers can
  // still navigate to it, while the durable submitting reservation prevents POST.
  mark('known',result.id);
  return result;
}
