// Ordinary video uses one compact slot per purpose. Background and reference
// images still belong to the image slot without losing their task purpose.
import { modelMaterialLimits, modelMaterialRequirements } from '../shared/model-parameter-settings.mjs';
import { modelParameterDescription } from './model-parameter-copy.mjs';
export function videoMaterialGroups(materials, assetRoles, separateVideo = false) {
 const group = asset => asset.mime?.startsWith('audio/') ? 'audio' : separateVideo&&asset.mime?.startsWith('video/') ? 'reference' : asset.mime?.startsWith('image/') && assetRoles[asset.id] === 'person' ? 'person' : 'product';
 return Object.fromEntries((separateVideo?['product','person','reference','audio']:['product', 'person', 'audio']).map(purpose => [purpose, materials.filter(asset => group(asset) === purpose)]));
}

export function videoMaterialSlots(materials,assetRoles,limits,{model,settings,directorPlan}={}){
 const groups=videoMaterialGroups(materials,assetRoles,true);
 const supported=model?modelMaterialLimits(model,settings,{directorPlan}):limits,requirements=model?modelMaterialRequirements(model,settings):[],project=model?.id==='ycapi-minimax-h3'&&Array.isArray(directorPlan?.scenes)&&directorPlan.scenes.length>0;
 const mode=settings?.providerParams?.mode, imageLabel=mode==='first-frame'?'首帧图片':mode==='first-last'?'首尾帧图片':'图片';
 return [{purpose:'product',label:imageLabel,image:0,type:'image',limit:supported?.maxImages??0},{purpose:'person',label:'角色',image:1,type:'image',limit:supported?.maxImages??0},{purpose:'reference',label:requirements.some(field=>field.key==='url'&&field.mediaType==='video')?'源视频':'参考视频',image:0,type:'video',limit:supported?.maxVideos??0},{purpose:'audio',label:'声音',image:2,type:'audio',limit:supported?.maxAudio??0}].map(slot=>{
  const requirement=requirements.find(field=>field.mediaType===slot.type),count=materials.filter(asset=>asset.mime?.startsWith(slot.type+'/')).length;
  return {...slot,min:slot.purpose==='person'?0:requirement?.min??0,count,atCapacity:count>=slot.limit,description:project?'已确认导演稿的项目素材合计最多50项；每段仍按模型原生模式单独校验。':modelParameterDescription(requirement?.description),requirementKey:requirement?.key};
 }).filter(slot=>slot.limit>0||groups[slot.purpose].length>0);
}

export function swapVideoFrameOrder(materials){
 const ids=materials.map(asset=>asset.id),indices=materials.flatMap((asset,index)=>asset.mime?.startsWith('image/')?[index]:[]);
 if(indices.length===2)[ids[indices[0]],ids[indices[1]]]=[ids[indices[1]],ids[indices[0]]];
 return ids;
}
