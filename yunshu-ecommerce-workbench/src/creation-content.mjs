import {workspaceFetch} from './workspace-client.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const entryPattern=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const assetPattern=/^cc_[a-f0-9]{64}$/;
const MAX_CONTENT_BYTES=5*1024*1024;
const invalid=()=>{throw new Error('后台创作内容格式无效，请刷新后重试。');};
const list=(value,max)=>Array.isArray(value)&&value.length<=max?value:invalid();
const sort=value=>Number.isInteger(value)&&value>=-100000&&value<=100000?value:invalid();
function localized(value,max,required=false){
 if(!object(value)||typeof value.zh!=='string'||[...value.zh].length>max||required&&!value.zh.trim()||value.en!==undefined&&(typeof value.en!=='string'||[...value.en].length>max))invalid();
 return {zh:value.zh,...(value.en===undefined?{}:{en:value.en})};
}
function entry(value,ids){if(typeof value!=='string'||!entryPattern.test(value)||ids.has(value))invalid();ids.add(value);return value;}
const asset=value=>value===null?null:typeof value==='string'&&assetPattern.test(value)?value:invalid();
export const creationContentText=value=>value?.zh||value?.en||'';
export function creationContentAssetUrl(id){if(typeof id!=='string'||!assetPattern.test(id))invalid();return '/api/creation/assets/'+id;}

/** Only the public CMS schema is accepted. Execution rules/model settings never
 * cross this boundary, even if an upstream response includes extra fields. */
export function parseCreationContentResponse(payload){
 if(!object(payload)||payload.success!==true||!object(payload.data))invalid();
 const data=payload.data,ids=new Set();
 if(data.schemaVersion!==1||typeof data.revision!=='string'||data.revision.length>100)invalid();
 function mode(input){
  if(!object(input))invalid();
  const categories=list(input.categories,100).map(item=>{
   if(!object(item)||typeof item.enabled!=='boolean')invalid();
   return {id:entry(item.id,ids),label:localized(item.label,100,true),sortOrder:sort(item.sortOrder),enabled:item.enabled};
  });
  const enabled=new Set(categories.filter(item=>item.enabled).map(item=>item.id));
  const templates=list(input.templates,500).map(item=>{
   if(!object(item)||!['draft','published'].includes(item.status)||item.categoryId!==null&&(typeof item.categoryId!=='string'||!entryPattern.test(item.categoryId)))invalid();
   if(item.categoryId!==null&&!categories.some(category=>category.id===item.categoryId))invalid();
   const template={id:entry(item.id,ids),categoryId:item.categoryId,title:localized(item.title,200,true),description:localized(item.description,2000,true),prompt:localized(item.prompt,7000,true),coverAssetId:asset(item.coverAssetId),demoVideoAssetId:asset(item.demoVideoAssetId),sortOrder:sort(item.sortOrder),status:item.status};
   if(template.status==='published'&&!template.coverAssetId)invalid();
   return template;
  }).filter(item=>item.status==='published'&&(item.categoryId===null||enabled.has(item.categoryId)));
  const presets=list(input.presets,100).map(item=>{
   if(!object(item)||!['draft','published'].includes(item.status))invalid();
   return {id:entry(item.id,ids),label:localized(item.label,100,true),promptSuffix:localized(item.promptSuffix,2000,true),sortOrder:sort(item.sortOrder),status:item.status};
  }).filter(item=>item.status==='published');
  return {title:localized(input.title,200),description:localized(input.description,2000),promptPlaceholder:localized(input.promptPlaceholder,1000),categories:categories.filter(item=>item.enabled).sort((a,b)=>a.sortOrder-b.sortOrder),templates:templates.sort((a,b)=>a.sortOrder-b.sortOrder),presets:presets.sort((a,b)=>a.sortOrder-b.sortOrder)};
 }
 return {schemaVersion:1,revision:data.revision,image:mode(data.image),video:mode(data.video)};
}

export async function loadCreationContent({signal,fetchImpl=workspaceFetch}={}){
 const response=await fetchImpl('/api/creation/content',{method:'GET',signal,cache:'no-store'});
 if(!response.ok)throw new Error(response.status===503?'后台创作内容暂不可用，请稍后重试。':'创作内容读取失败，请重试。');
 const mime=response.headers.get('content-type')||'';
 if(!/^application\/json(?:;|$)/i.test(mime)||Number(response.headers.get('content-length')||0)>MAX_CONTENT_BYTES)invalid();
 const body=await response.text();
 if(new TextEncoder().encode(body).byteLength>MAX_CONTENT_BYTES)invalid();
 let payload;try{payload=JSON.parse(body);}catch{invalid();}
 return parseCreationContentResponse(payload);
}

export function templateContentPrompt(template,maxLength){
 const prompt=creationContentText(template?.prompt);
 if(!prompt.trim())throw new Error('这份模板没有可用提示词，请刷新内容。');
 if(prompt.length>maxLength)throw new Error('模板提示词超过当前模型的输入上限，请选择其他模板或模型。');
 return prompt;
}
export function presetContentPrompt(current,preset,maxLength){
 const suffix=creationContentText(preset?.promptSuffix).trim();
 if(!suffix)throw new Error('这项预设没有可用内容，请刷新后重试。');
 const prompt=current.trimEnd(),next=prompt===suffix||prompt.endsWith('\n\n'+suffix)?prompt:[prompt,suffix].filter(Boolean).join('\n\n');
 if(next.length>maxLength)throw new Error('添加预设后超过当前模型的输入上限，请先精简提示词。');
 return next;
}
