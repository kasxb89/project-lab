import { validVideoTargetDuration, videoModelMaxTargetDuration } from './video-duration-limits.mjs';
import { modelParameterErrors, normalizeModelParameterSettings } from './model-parameter-settings.mjs';
import { validateYcapiSettings, validateYcapiAssets } from './ycapi-parameters.mjs';
const uuid = () => globalThis.crypto.randomUUID();
const LOCAL_OPERATIONS=new Set(['frames','extract-audio','action-reference','voice-convert','editor','concat','quality','erase','face-privacy']);
const ratios=['9:16','16:9','1:1','3:4','4:3','21:9'];
export function canvasGenerationKind(node) {return ['image','video'].includes(node.type)&&(!node.operation||node.operation==='generate')?node.type:undefined;}
export function normalizeCanvasNode(node) {
  // Hidden native fields must stay absent when reopening or submitting a node.
  const native=canvasGenerationKind(node)&&typeof node.settings?.modelId==='string'&&node.settings.modelId.startsWith('ycapi-');
  const settings=native?{...node.settings}:{ratio:'9:16',resolution:node.type==='video'?'480p':'2k',duration:5,audio:true,...node.settings};
  if(LOCAL_OPERATIONS.has(node.operation)) {
    const resolution=typeof settings.resolution==='string'?({'768p':'768P','2k':'2K','4k':'4K'}[settings.resolution.toLowerCase()]||settings.resolution):'original';
    settings.resolution=['480p','720p','768P','1080p','2K','4K','original'].includes(resolution)?resolution:'original';
    if(!['original',...ratios].includes(settings.ratio))settings.ratio='original';
  } else if(canvasGenerationKind(node)&&typeof settings.modelId==='string'&&settings.modelId.trim()) {
    // A model's saved parameters belong to its catalog capabilities. Opening,
    // copying or submitting a graph must not downgrade them via legacy lists.
  } else {
    if(node.type==='video')settings.resolution=({'480p':'480p','720p':'720p','768p':'768P','1080p':'1080p','2k':'2K'}[String(settings.resolution).toLowerCase()])||'480p';
    else if(node.type==='image')settings.resolution=['1k','2k','4k'].includes(String(settings.resolution).toLowerCase())?String(settings.resolution).toLowerCase():'2k';
    if(!(node.type==='image'?[...ratios,'4:5','auto']:ratios).includes(settings.ratio))settings.ratio='9:16';
  }
  return {...node,settings};
}
export function selectCanvasModel(node,model) {
  if(canvasGenerationKind(node)!==model.kind)throw new Error('此节点不能使用所选生成模型');
  const settings={...normalizeCanvasNode(node).settings},caps=model.capabilities;
  if(model.protocol==='ycapi')return {...node,settings:normalizeModelParameterSettings(settings,model)};
  if(caps.ratios.length&&!caps.ratios.includes(settings.ratio))settings.ratio=caps.ratios[0];
  if(caps.resolutions.length)settings.resolution=caps.resolutions.find(value=>value.toLowerCase()===String(settings.resolution).toLowerCase())||caps.resolutions[0];
  if(model.kind==='video'&&caps.durations.length&&!caps.durations.includes(settings.duration))settings.duration=caps.durations.reduce((best,value)=>Math.abs(value-settings.duration)<Math.abs(best-settings.duration)?value:best,caps.durations[0]);
  return {...node,settings:normalizeModelParameterSettings(settings,model)};
}
// New drafts/nodes may prefer an executable model. A saved explicit choice is
// never silently substituted just because another model becomes available.
export function preferredCatalogModel(choices,selectedId) {
  if(selectedId!==undefined)return choices.find(model=>model.id===selectedId);
  return choices.find(model=>model.executionMode==='live')||choices[0];
}
export function initializeCanvasNodeModel(node,catalog) {
  const kind=canvasGenerationKind(node);if(!kind||node.settings?.modelId)return normalizeCanvasNode(node);
  const model=preferredCatalogModel(kind==='image'?catalog.images:catalog.videos);if(!model)throw new Error('模型目录没有可选的'+(kind==='image'?'图片':'视频')+'模型');
  return selectCanvasModel(node,model);
}
export function canvasStoryModel(duration,catalog,{hasReferences=false}={}) {
  if(!Number.isInteger(duration)||duration<1||duration>240)throw new Error('生成分镜需为1–240秒整数；小数时间请在剪辑台精确裁剪，未改写原分镜时长');
  const choices=(catalog?.videos||[]).filter(model=>['live','mock'].includes(model.executionMode)).filter(model=>hasReferences||!model.paramSchema||(!Object.values(model.paramSchema).some(field=>field.type==='upload'&&field.required)&&(!model.paramSchema.mode?.enum||model.paramSchema.mode.enum.includes('text-to-video')))).sort((a,b)=>(a.executionMode==='live'?0:1)-(b.executionMode==='live'?0:1));
  const exact=choices.find(model=>model.capabilities.durations.includes(duration)&&(!(model.protocol==='ycapi'&&model.capabilities.staged)||duration<=model.capabilities.maxGenerationDuration));
  const staged=choices.find(model=>videoModelMaxTargetDuration(model)===240&&validVideoTargetDuration(duration,model.capabilities));
  const model=exact||staged;if(!model)throw new Error('当前没有支持 '+duration+' 秒目标时长的已连接模型；未将原分镜改成其他时长');
  return model;
}
export function validateCanvasGeneration(node,model,references=[]) {
  const kind=canvasGenerationKind(node);if(!kind)return;
  if(!model||model.kind!==kind)throw new Error('所选模型已不存在，请重新选择模型');
  if(node.settings.modelId&&node.settings.modelId!==model.id)throw new Error('模型目录与节点所选模型不一致，请重新选择');
  if(model.executionMode==='unavailable')throw new Error(model.name+' 尚未配置可执行接口');
  const settings=node.settings,caps=model.capabilities;
  if(model.protocol==='ycapi'){
    const canonical=validateYcapiSettings({...settings,prompt:node.prompt||node.text||''},model,{requireAssets:false});
    // The server probes missing metadata before quoting/submitting. The canvas
    // validates all known metadata without inventing an absent frame rate.
    validateYcapiAssets({model,settings:canonical,assets:references,assetRoles:node.assetRoles||{},requireMetadata:false});
    const parameterErrors=modelParameterErrors(model,canonical);if(parameterErrors.length)throw new Error(parameterErrors.join('；'));
    return;
  }
  if(caps.ratios.length&&!caps.ratios.includes(settings.ratio))throw new Error(model.name+' 不支持画面比例 '+settings.ratio+'，请重新选择');
  if(caps.resolutions.length&&!caps.resolutions.some(value=>value.toLowerCase()===String(settings.resolution).toLowerCase()))throw new Error(model.name+' 不支持清晰度 '+settings.resolution+'，请重新选择');
  if(kind==='video'&&(settings.duration>videoModelMaxTargetDuration(model)||!validVideoTargetDuration(settings.duration,caps)))throw new Error(model.name+' 不支持 '+settings.duration+' 秒目标时长，请重新选择；超过60秒仅支持H3');
  const parameterErrors=modelParameterErrors(model,settings);if(parameterErrors.length)throw new Error(parameterErrors.join('；'));
  const groups={image:[],video:[],audio:[]};for(const asset of references)groups[resultNodeType(asset)].push(asset);
  for(const [type,max] of [['image',caps.maxImages],['video',caps.maxVideos],['audio',caps.maxAudio]])if(groups[type].length>max)throw new Error(model.name+' 最多支持 '+max+' 个'+({image:'图片',video:'视频',audio:'声音'}[type])+'参考');
  const maximum=Math.min(40,caps.maxImages+caps.maxVideos+caps.maxAudio);if(references.length>maximum)throw new Error(model.name+' 参考素材合计不能超过 '+maximum+' 个');
  if(kind==='video'&&caps.audioOnly!==true&&groups.audio.length&&!groups.image.length&&!groups.video.length)throw new Error(model.name+' 不能只使用声音参考，请补充图片或视频');
  if(caps.maxReferenceDuration)for(const type of ['video','audio'])if(groups[type].reduce((sum,asset)=>sum+(Number.isFinite(asset.duration)?asset.duration:0),0)>caps.maxReferenceDuration)throw new Error(model.name+' 的'+(type==='video'?'视频':'声音')+'参考总时长不能超过 '+caps.maxReferenceDuration+' 秒');
}
export const CANVAS_OPERATIONS = Object.freeze([
  {id:'generate',name:'生成视频'}, {id:'frames',name:'抽帧与分镜拼图'},
  {id:'breakdown',name:'视频拆解'}, {id:'action-reference',name:'动作参考'},
  {id:'concat',name:'视频拼接'}, {id:'editor',name:'剪辑 / 片段重组'}, {id:'quality',name:'画质增强'},
  {id:'erase',name:'字幕 / 水印擦除'}, {id:'face-privacy',name:'隐私保护'},
  {id:'extract-audio',name:'提取原音频'}, {id:'voice-convert',name:'换音色'},
]);
export function dependsOn(nodes,id,target,seen=new Set()) {
  if(id===target)return true;if(seen.has(id))return false;seen.add(id);
  return (nodes.find(node=>node.id===id)?.dependencies||[]).some(parent=>dependsOn(nodes,parent,target,seen));
}
export function nodeInputs(node,nodes,assets) {
  const selected=new Set(node.assetIds||[]),texts=[];
  for(const id of node.dependencies||[]) {
    const parent=nodes.find(item=>item.id===id);
    if(!parent)throw new Error('引用的输入节点已不存在，请移除失效连接');
    if(dependsOn(nodes,id,node.id))throw new Error('节点依赖形成循环，请移除循环连接');
    if(parent.pending)throw new Error(parent.title+' 仍在执行，请等待输出后再执行下游节点');
    if(parent.outdated)throw new Error(parent.title+' 的输出已过期，请先重新执行该节点');
    const text=parent.outputText||parent.text;
    const available=canvasDependencyAssetIds(parent,assets);
    if(text?.trim())texts.push(parent.title+'：'+text);
    available.forEach(value=>selected.add(value));
    if(!text?.trim()&&!available.length)throw new Error(parent.title+' 尚无可引用输出，请先上传或生成');
  }
  for(const id of selected)if(!assets.some(asset=>asset.id===id&&!asset.archived))throw new Error('某个引用素材已缺失或归档，请重新选择素材');
  return {assetIds:[...selected],text:texts.join('\n\n')};
}
export function canvasDependencyAssetIds(node,assets) {
  const outputs=node.selectedOutputIds?.length?node.selectedOutputIds:node.outputIds?.length?node.outputIds:undefined;
  return outputs?outputs.filter(id=>!['segment','last-frame'].includes(assets.find(asset=>asset.id===id)?.outputRole)):node.assetIds||[];
}
// Role semantics originate from an explicit picker selection. A generated output
// does not inherit a private role merely because it depicts the same person.
export function canvasRoleIds(node,nodes,assetIds) {
  const selected=new Set(assetIds),roles=new Set();
  for(const source of [node,...(node.dependencies||[]).map(id=>nodes.find(item=>item.id===id)).filter(Boolean)]) {
    for(const id of source.roleIds||[]) {
      const references=source.roleAssetIds?.[id];
      if(Array.isArray(references)&&references.length&&references.every(assetId=>selected.has(assetId)))roles.add(id);
    }
  }
  return [...roles];
}
export function inputSignature(node,nodes,assets) {
  const inputs=nodeInputs(node,nodes,assets);
  const roleInputs=[node,...(node.dependencies||[]).map(id=>nodes.find(item=>item.id===id)).filter(Boolean)].filter(item=>item.roleIds?.length).map(item=>({nodeId:item.id,roleIds:item.roleIds,roleAssetIds:item.roleAssetIds}));
  return JSON.stringify({operation:node.operation,skill:node.skill,prompt:node.prompt,text:node.text,settings:node.settings,assetIds:inputs.assetIds,assetRoles:node.assetRoles,roleIds:canvasRoleIds(node,nodes,inputs.assetIds),roleInputs,textInputs:inputs.text});
}
export function cloneGraph(data,newId=uuid) {
  const ids=new Map(data.nodes.map(node=>[node.id,newId()]));
  const next=structuredClone(data);
  next.nodes=next.nodes.map(node=>normalizeCanvasNode({...node,id:ids.get(node.id),dependencies:(node.dependencies||[]).map(id=>ids.get(id)).filter(Boolean),taskId:undefined,taskInput:undefined,pending:false}));
  next.messages=(next.messages||[]).map(({taskId,...message})=>message);
  next.chatSessions=(next.chatSessions||[]).map(session=>({...session,id:newId(),messages:session.messages.map(({taskId,...message})=>message)}));
  next.activeChatId=next.chatSessions?.[0]?.id;next.viewport={x:0,y:0,zoom:1};delete next.layoutBackup;
  return next;
}
export function copySelection(nodes,selectedIds,newId=uuid) {
  const chosen=new Set(selectedIds),ids=new Map(nodes.filter(node=>chosen.has(node.id)).map(node=>[node.id,newId()]));
  const groups=new Map();for(const node of nodes.filter(node=>chosen.has(node.id)&&node.groupId))if(!groups.has(node.groupId))groups.set(node.groupId,newId());
  return nodes.filter(node=>chosen.has(node.id)).map(node=>({...structuredClone(node),id:ids.get(node.id),...(node.groupId?{groupId:groups.get(node.groupId)}:{}),title:node.title+' 副本',x:node.x+45,y:node.y+45,dependencies:(node.dependencies||[]).map(id=>ids.get(id)||id),taskId:undefined,taskInput:undefined,pending:false}));
}
export function nodeNeedsExecution(node,assets) {
  if(node.outdated||node.pending)return true;
  const available=ids=>!assets||ids.every(id=>assets.some(asset=>asset.id===id&&!asset.archived));
  const outputIds=node.selectedOutputIds?.length?node.selectedOutputIds:node.outputIds||[];
  if((outputIds.length||node.outputText?.trim())&&available(outputIds))return false;
  const source=!node.operation&&!node.prompt?.trim()&&!node.skill&&!node.settings?.modelId;
  return !(source&&((node.assetIds?.length&&available(node.assetIds))||node.type==='text'&&node.text?.trim()));
}
export function executionOrder(nodes,selectedIds=nodes.map(node=>node.id)) {
  const output=[],visiting=new Set(),done=new Set();
  const visit=id=>{if(done.has(id))return;if(visiting.has(id))throw new Error('节点依赖形成循环，请移除循环连接');const node=nodes.find(item=>item.id===id);if(!node)throw new Error('引用的输入节点已不存在');visiting.add(id);for(const parent of node.dependencies||[])visit(parent);visiting.delete(id);done.add(id);output.push(id);};
  selectedIds.forEach(visit);return output;
}
export function arrangeNodes(nodes) {
  const levels=new Map();for(const id of executionOrder(nodes)){const node=nodes.find(item=>item.id===id);levels.set(id,Math.max(0,...(node.dependencies||[]).map(parent=>(levels.get(parent)||0)+1)));}
  const rows=new Map();return nodes.map(node=>{const level=levels.get(node.id)||0,row=rows.get(level)||0;rows.set(level,row+1);return {...node,x:160+level*440,y:120+row*470};});
}
export function normalizeSessions(data,newId=uuid) {
  if(data.chatSessions?.length)return data.chatSessions;
  return [{id:newId(),title:'画布对话',createdAt:new Date().toISOString(),messages:structuredClone(data.messages||[])}];
}
export function conversationMessages(session) {
  return (session?.messages||[]).filter(message=>message.text?.trim()&&!message.failed).slice(-24).map(message=>({role:message.role,content:message.text,...(message.assetIds?.length?{assetIds:message.assetIds}:{})}));
}
export function parseStoryShots(text) {
  let parsed;try{parsed=JSON.parse(text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,''));}catch{throw new Error('请让模型返回 JSON 分镜，或先编辑为 {"shots":[{"title":"镜头1","description":"画面","start":0,"end":4}]}');}
  const list=Array.isArray(parsed)?parsed:parsed.shots||parsed.scenes;
  if(!Array.isArray(list)||!list.length||list.length>60)throw new Error('分镜需包含 1–60 个镜头');
  return list.map((shot,index)=>{if(!shot||typeof shot!=='object')throw new Error('分镜格式无效');const start=Number(shot.start??shot.sourceStart??index*4),end=Number(shot.end??shot.sourceEnd??start+4);if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end>300)throw new Error('分镜时间需为 0–300 秒内的有效区间');const description=shot.description||shot.prompt||shot.replacementPrompt||'';if(typeof description!=='string'||!description.trim())throw new Error('每个镜头需填写画面描述');return {title:String(shot.title||'镜头'+(index+1)),start,end,description,dialogue:String(shot.dialogue||''),camera:String(shot.camera||'')};});
}
export function resultNodeType(asset) {return asset.kind==='audio'||asset.mime?.startsWith('audio/')?'audio':asset.mime?.startsWith('video/')?'video':'image';}
/** Intermediate video segments and last frames are not complete node results. */
export function canvasTaskDeliverables(task) {
  const outputs = task.outputs || [];
  if (!['video','clone'].includes(task.tool) && !outputs.some(asset => asset.mime?.startsWith('video/'))) return outputs;
  const usable = outputs.filter(asset => !['segment','last-frame'].includes(asset.outputRole));
  if (task.metadata?.finalOutputId) { const final = usable.find(asset => asset.id === task.metadata.finalOutputId && asset.mime?.startsWith('video/')); return final ? [final] : []; }
  const finals = usable.filter(asset => asset.outputRole === 'final' && asset.mime?.startsWith('video/'));
  return finals.length ? finals : usable;
}
function canvasOrderedInputIds(node,nodes,assets) {
  nodeInputs(node,nodes,assets); // Validate original graph, readiness and ownership-visible assets.
  const ids = [...(node.assetIds || [])];
  for (const id of node.dependencies || []) { const parent = nodes.find(item => item.id === id); ids.push(...canvasDependencyAssetIds(parent,assets)); }
  return ids;
}
export function canvasEditorAssetIds(node,nodes,assets) {
  const ids=canvasOrderedInputIds(node,nodes,assets).filter(id=>assets.find(asset=>asset.id===id)?.mime?.startsWith('video/'));
  if(!ids.length||ids.length>30)throw new Error('手动剪辑需引用1–30个视频片段');
  return ids;
}
export function canvasConcatInput(node,nodes,assets) {
  const ids=canvasOrderedInputIds(node,nodes,assets);
  if (!ids.length || ids.length > 16) throw new Error('画布视频拼接需选择1–16个有序视频成品');
  const sources = ids.map(id => assets.find(asset => asset.id === id && !asset.archived));
  if (sources.some(asset => !asset?.mime?.startsWith('video/') || ['segment','last-frame'].includes(asset.outputRole))) throw new Error('视频拼接仅接受完整视频成品，请移除图片、声音或中间片段');
  if (sources.some(asset => !Number.isFinite(asset.duration) || asset.duration <= 0)) throw new Error('视频成品缺少真实时长，请重新读取素材');
  if (sources.reduce((sum,asset) => sum + asset.duration, 0) > 240.001) throw new Error('画布拼接总时长不能超过240秒');
  return { tool:'editor',prompt:'画布有序视频拼接',assetIds:[...new Set(ids)],clips:sources.map(asset=>({id:asset.id,start:0,end:asset.duration,speed:1,volume:1})),settings:{ratio:node.settings?.ratio || 'original',resolution:node.settings?.resolution || 'original',fps:node.settings?.fps ?? 'original',audio:node.settings?.audio !== false,audioTracks:[]} };
}
export function canvasTaskInput(node,nodes,assets,model) {
  if(node.operation==='concat')return canvasConcatInput(node,nodes,assets);
  const inputs=nodeInputs(node,nodes,assets),byId=id=>assets.find(asset=>asset.id===id);
  const prompt=[node.prompt||(node.type==='text'?node.text:''),inputs.text].filter(Boolean).join('\n\n');
  const roles=Object.fromEntries(Object.entries(node.assetRoles||{}).filter(([id])=>inputs.assetIds.includes(id)));
  let tool=node.type==='image'?'image':node.type==='video'?'video':'chat';
  if(node.operation==='breakdown'||node.operation==='chat')tool='chat';
  if(['frames','extract-audio','action-reference','voice-convert'].includes(node.operation))tool=node.operation;
  let settings=normalizeCanvasNode(node).settings;const assetIds=tool==='voice-convert'?inputs.assetIds.filter(id=>['video','audio'].includes(resultNodeType(byId(id)))):['frames','extract-audio','action-reference'].includes(tool)?inputs.assetIds.filter(id=>resultNodeType(byId(id))==='video'):inputs.assetIds;
  if(!canvasGenerationKind(node))delete settings.modelId;
  else if(model){validateCanvasGeneration({...node,prompt,settings},model,inputs.assetIds.map(byId));if(model.protocol==='ycapi'){const canonical=validateYcapiSettings({...settings,prompt},model,{requireAssets:false});delete canonical.prompt;settings=canonical;}}
  if(['frames','extract-audio','action-reference'].includes(tool)&&assetIds.length!==1)throw new Error('此处理节点需引用一个视频素材');
  if(tool==='voice-convert') {
    const videos=assetIds.filter(id=>resultNodeType(byId(id))==='video'),audios=assetIds.filter(id=>resultNodeType(byId(id))==='audio');
    const sourceId=settings.sourceId||(videos.length===1?videos[0]:undefined);
    const referenceAudioId=settings.referenceAudioId||(sourceId&&audios.length===1?audios[0]:undefined);
    if(!sourceId||!assetIds.includes(sourceId))throw new Error('请选择原视频或原录音');
    if(!referenceAudioId||!audios.includes(referenceAudioId)||referenceAudioId===sourceId)throw new Error('请选择另一段目标音色参考录音');
    settings.sourceId=sourceId;settings.referenceAudioId=referenceAudioId;
    return {tool,prompt:'',assetIds:[sourceId,referenceAudioId],settings};
  }
  const maximum=videoModelMaxTargetDuration(settings.modelId);
  if(tool==='video'&&!model&&(!Number.isFinite(settings.duration)||settings.duration<4||settings.duration>maximum))throw new Error('视频时长需为4–'+maximum+'秒，超过60秒仅支持H3');
  const roleIds=['image','video','chat'].includes(tool)?canvasRoleIds(node,nodes,assetIds):[];
  return {tool,prompt,assetIds,assetRoles:roles,...(roleIds.length?{roleIds}:{}),skill:node.operation==='breakdown'?'视频拆解':node.skill,settings};
}
export function taskHistory(tasks,{type='all',query='',ascending=false,hidden=[]}={}) {
  const ignored=new Set(hidden);return tasks.filter(task=>!ignored.has(task.id)&&(task.outputs?.length||task.text)&&(type==='all'||type==='text'?type==='all'||!!task.text:task.outputs?.some(asset=>resultNodeType(asset)===type))&&(task.prompt+' '+(task.skill||'')+' '+task.outputs.map(asset=>asset.name).join(' ')).toLowerCase().includes(query.toLowerCase())).sort((a,b)=>(ascending?1:-1)*a.createdAt.localeCompare(b.createdAt));
}
