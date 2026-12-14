import { currentOwner } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';

/** Own likes and deduplicated views are durable; public totals disclose no identities. */
export function createExampleMetrics({store,caseIds,clock=()=>Date.now()}) {
  if(!store?.maps?.records||!store?.records?.set||!store?.persist)throw new Error('案例统计缺少工作空间存储');
  const allowed=caseIds===undefined?undefined:new Set(caseIds);
  const validate=id=>{if(typeof id!=='string'||!/^case-[a-z0-9_-]{1,100}$/i.test(id)||allowed&&!allowed.has(id))throw new HttpError(404,'案例不存在','EXAMPLE_NOT_FOUND');};
  const all=()=>[...store.maps.records.values()].filter(record=>record.type==='example-metric'&&!record.archived);
  const metric=id=>{const records=all().filter(record=>record.data.caseId===id);return {id,likes:records.filter(record=>record.data.liked===true).length,views:records.reduce((sum,record)=>sum+(Number.isSafeInteger(record.data.views)&&record.data.views>0?record.data.views:0),0),liked:records.some(record=>record.ownerId===currentOwner()&&record.data.liked===true)};};
  const own=id=>all().find(record=>record.ownerId===currentOwner()&&record.data.caseId===id);
  const mutate=async(id,change)=>{validate(id);const previous=own(id),time=new Date(clock()).toISOString();const record=previous?structuredClone(previous):{id:crypto.randomUUID(),type:'example-metric',title:'案例互动记录',data:{caseId:id,liked:false,views:0},archived:false,createdAt:time,updatedAt:time};change(record.data);record.updatedAt=time;store.records.set(record.id,record);await store.persist();return metric(id);};
  return {
    list(){const ids=allowed?[...allowed]:[...new Set(all().map(record=>record.data.caseId))];return Object.fromEntries(ids.map(id=>[id,metric(id)]));},
    view(id){return mutate(id,data=>{const timestamp=clock();if(!Number.isFinite(data.lastView)||timestamp-data.lastView>=5*60*1000){data.views=(Number.isSafeInteger(data.views)&&data.views>=0?data.views:0)+1;data.lastView=timestamp;}});},
    like(id,liked){if(typeof liked!=='boolean')throw new HttpError(400,'点赞状态需为布尔值','INVALID_LIKE');return mutate(id,data=>{data.liked=liked;});},
  };
}
