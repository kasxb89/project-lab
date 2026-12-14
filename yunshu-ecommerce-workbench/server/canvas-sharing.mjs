import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { currentOwner } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';
import { isSimulatedAsset, isSimulatedRecord } from './simulated-provenance.mjs';

const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const UUID=/^[a-f0-9-]{36}$/;
const now=()=>new Date().toISOString();
const bad=()=>{throw new HttpError(404,'分享不存在或已撤销','SHARE_NOT_FOUND');};
const referenceIds=data=>[...new Set([...(data.nodes||[]).flatMap(node=>[...(node.assetIds||[]),...(node.outputIds||[]),...(node.selectedOutputIds||[])]),...(data.messages||[]).flatMap(message=>message.assetIds||[]),...(data.chatSessions||[]).flatMap(session=>(session.messages||[]).flatMap(message=>message.assetIds||[]))])];
const cleanMessage=({role,text,assetIds,mode,failed})=>({role,text,...(assetIds?.length?{assetIds}:{}),...(mode?{mode}:{}),...(failed?{failed:true}:{})});
function cleanData(data){
  const copy=structuredClone(data);delete copy.warnings;
  const privateRoleFields=new Set(['roleId','roleIds','roleAssetIds','registrationId','providerRoleId','generationReferences','draftSourceTaskId']);
  const cleanRoleBindings=value=>{if(Array.isArray(value))return value.map(cleanRoleBindings);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!privateRoleFields.has(key)).map(([key,item])=>[key,cleanRoleBindings(item)]));return value;};
  copy.nodes=(copy.nodes||[]).map(node=>{const next=cleanRoleBindings(node);for(const key of ['taskId','taskInput','exampleOriginalPrompt'])delete next[key];next.pending=false;return next;});
  copy.messages=(copy.messages||[]).map(cleanMessage);
  copy.chatSessions=(copy.chatSessions||[]).map(({id,title,createdAt,messages=[]})=>({id,title,createdAt,messages:messages.map(cleanMessage)}));copy.isTemplate=false;copy.isSystemTemplate=false;return copy;
}
function publicAsset(asset,token){const {id,kind,mime,name,size,duration,width,height,createdAt,timestamp,alias}=asset;return {id,kind,mime,name,size,duration,width,height,createdAt,timestamp,alias,url:`/api/canvas-shares/${token}/assets/${id}/file`};}
function remapReferences(value,assetMap,nodeMap){
  if(typeof value==='string')return assetMap.get(value)||nodeMap.get(value)||value;
  if(Array.isArray(value))return value.map(item=>remapReferences(item,assetMap,nodeMap));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[assetMap.get(key)||nodeMap.get(key)||key,remapReferences(item,assetMap,nodeMap)]));
  return value;
}

export function createCanvasSharing({store,dataDir,reviewerOwner='local',allowSimulated=false}){
  if(typeof reviewerOwner!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(reviewerOwner))throw new Error('分享审核工作区配置无效');
  const canReview=()=>currentOwner()===reviewerOwner;
  const requireReviewer=()=>{if(!canReview())throw new HttpError(403,'当前工作区没有作品审核权限','REVIEW_FORBIDDEN');};
  const viewable=share=>allowSimulated||!isSimulatedRecord(share)&&!share.data.assets.some(raw=>isSimulatedAsset(store.maps.assets.get(raw.id),store));
  const description=share=>({token:share.data.token,title:share.title,url:`/canvas?share=${share.data.token}`,visibility:share.data.visibility,createdAt:share.createdAt,updatedAt:share.updatedAt,approvedAt:share.data.approvedAt,reason:share.data.reason||'',nodeCount:share.data.snapshot.data.nodes?.length||0,cover:share.data.assets.find(asset=>asset.mime?.startsWith('image/'))||share.data.assets.find(asset=>asset.mime?.startsWith('video/'))||null});
  function find(token){
    if(!TOKEN.test(token))bad();
    const share=[...store.maps.records.values()].find(record=>record.type==='canvas-share'&&!record.archived&&record.data.token===token);if(!share)bad();if(!viewable(share))throw new HttpError(409,'此历史分享包含模拟结果，不能作为正式作品提供。','SIMULATED_RECORD_UNAVAILABLE');return share;
  }
  return {
    permissions(){return {canReview:canReview()};},
    discover(){return [...store.maps.records.values()].filter(record=>record.type==='canvas-share'&&!record.archived&&record.data.visibility==='approved'&&viewable(record)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(description);},
    pending(){requireReviewer();return [...store.maps.records.values()].filter(record=>record.type==='canvas-share'&&!record.archived&&record.data.visibility==='pending'&&viewable(record)).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).map(share=>({...description(share),preview:this.view(share.data.token)}));},
    publications(id){const canvas=store.records.get(id);if(!canvas||canvas.type!=='canvas')bad();return [...store.records.values()].filter(record=>record.type==='canvas-share'&&record.data.canvasId===id&&!record.archived&&viewable(record)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(description);},
    async review(token,{status,reason=''}={}){requireReviewer();if(!['approved','rejected'].includes(status)||typeof reason!=='string'||reason.length>500||status==='rejected'&&!reason.trim())throw new HttpError(400,'请选择通过或退回，退回时需填写500字以内原因','INVALID_REVIEW');const share=find(token);if(share.data.visibility!=='pending')throw new HttpError(409,'该作品已处理，请刷新审核列表','REVIEW_ALREADY_DONE');share.data.visibility=status;share.data.reason=reason.trim();share.updatedAt=now();if(status==='approved')share.data.approvedAt=share.updatedAt;store.maps.records.set(share.id,share);await store.persist();return description(share);},
    async share(id,{publish=false}={}){
      const canvas=store.records.get(id);if(!canvas||canvas.type!=='canvas'||canvas.archived)bad();
      if(typeof publish!=='boolean')throw new HttpError(400,'公开展示设置无效');
      const data=cleanData(canvas.data);const assetIds=referenceIds(data);
      if(!allowSimulated&&isSimulatedRecord(canvas))throw new HttpError(409,'画布包含模拟结果，不能作为正式作品分享。','SIMULATED_RECORD_UNAVAILABLE');
      const assets=assetIds.map(assetId=>store.assets.get(assetId));if(assets.some(asset=>!asset||asset.archived))throw new HttpError(400,'画布包含缺失素材，请先移除或补传');
      if(!allowSimulated&&assets.some(asset=>isSimulatedAsset(asset,store)))throw new HttpError(409,'画布包含模拟产物，不能作为正式作品分享。','SIMULATED_RECORD_UNAVAILABLE');
      const token=randomBytes(32).toString('base64url'),time=now();
      const share={id:crypto.randomUUID(),type:'canvas-share',title:canvas.title,archived:false,createdAt:time,updatedAt:time,data:{token,canvasId:id,snapshot:{title:canvas.title,data},assets:assets.map(asset=>publicAsset(asset,token)),visibility:publish?'pending':'unlisted'}};
      store.records.set(share.id,share);await store.persist();return {token,url:`/canvas?share=${token}`,visibility:share.data.visibility};
    },
    view(token){const share=find(token);return {token,visibility:share.data.visibility,record:{id:share.id,type:'canvas',title:share.data.snapshot.title,data:share.data.snapshot.data,archived:false,createdAt:share.createdAt,updatedAt:share.updatedAt},assets:share.data.assets};},
    file(token,assetId){const share=find(token);if(!UUID.test(assetId)||!share.data.assets.some(asset=>asset.id===assetId))bad();const asset=store.maps.assets.get(assetId);if(!asset||asset.ownerId!==share.ownerId)bad();if(!allowSimulated&&isSimulatedAsset(asset,store))throw new HttpError(409,'此历史素材来自模拟流程，不能作为正式作品提供。','SIMULATED_RECORD_UNAVAILABLE');return {path:join(dataDir,'assets',assetId),asset:publicAsset(asset,token)};},
    async copy(token){
      const share=find(token),owner=currentOwner(),snapshot=structuredClone(share.data.snapshot),assetMap=new Map(),written=[];
      try{
        for(const raw of share.data.assets){
          const source=store.maps.assets.get(raw.id);if(!source||source.ownerId!==share.ownerId)bad();
          if(source.ownerId===owner&&!source.archived){assetMap.set(source.id,source.id);continue;}
          const file=this.file(token,raw.id);const bytes=await readFile(file.path);const id=crypto.randomUUID();
          await mkdir(join(dataDir,'assets'),{recursive:true});await writeFile(join(dataDir,'assets',id),bytes,{mode:0o600});written.push(id);
          const asset={...raw,id,url:`/api/assets/${id}/file`,source:'upload',createdAt:now()};store.assets.set(id,asset);assetMap.set(raw.id,id);
        }
        const cleaned=cleanData(snapshot.data),nodeMap=new Map(cleaned.nodes.map(node=>[node.id,crypto.randomUUID()]));
        for(const session of cleaned.chatSessions||[])nodeMap.set(session.id,crypto.randomUUID());
        const data=remapReferences(cleaned,assetMap,nodeMap);
        const time=now(),record={id:crypto.randomUUID(),type:'canvas',title:snapshot.title+' 副本',data,archived:false,createdAt:time,updatedAt:time};store.records.set(record.id,record);await store.persist();return {record,route:'/canvas/'+record.id,warnings:[]};
      }catch(error){for(const id of written){store.assets.delete(id);await unlink(join(dataDir,'assets',id)).catch(()=>{});}throw error;}
    },
    async revoke(id){const canvas=store.records.get(id);if(!canvas||canvas.type!=='canvas')bad();const shares=[...store.records.values()].filter(item=>item.type==='canvas-share'&&item.data.canvasId===id&&!item.archived);for(const share of shares){share.archived=true;share.updatedAt=now();}await store.persist();return {revoked:shares.length};}
  };
}
