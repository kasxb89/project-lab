import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const root=new URL('../',import.meta.url);
const read=async path=>JSON.parse(await fs.readFile(new URL(path,root),'utf8'));
const book=await read('verification/model-retail-table-2026-10-30/price-book.json');
const source=await read('verification/model-retail-table-2026-10-30/catalog.json');
const channelUpdates=await read('server/retail-channel-overrides.json');
for(const update of channelUpdates.updates){
  const rows=book.rows.filter(row=>row.modelId===update.modelId);
  assert.equal(rows.length,2);
  for(const row of rows){
    assert.equal(row.laneId,update.oldLaneId);
    assert(['chat','audio'].includes(row.category));
    const cost=update.rates[row.direction];
    assert(Number.isFinite(cost)&&cost>=0&&cost<row.retailCny&&row.retailCny<row.officialCny);
    Object.assign(row,{laneId:update.laneId,procurementCny:cost,procurementZhe:cost/row.officialCny*10,rateVerifiedAt:update.rateVerifiedAt});
  }
}
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const models=[];
for(const id of [...new Set(book.rows.map(row=>row.modelId))].sort()){
  const native=source.models.find(model=>model.id===id),rows=book.rows.filter(row=>row.modelId===id);
  assert(native?.available&&rows.every(row=>row.procurementCny<row.retailCny&&row.retailCny<row.officialCny));
  const kind=rows[0].category==='chat'?'text':rows[0].category;
  const media=['image','video'].includes(kind);
  const offers=media?rows.map(row=>{
    const {prompt,...params}=row.params;
    return {id:digest(params).slice(0,16),params,retailCny:row.retailCny,retailTotalCny:row.retailTotalCny,unit:kind==='image'?'image':'second',nativeQuantity:row.nativeQuantity};
  }):[{id:'tokens',params:{},unit:'million_tokens',rates:Object.fromEntries(rows.map(row=>[row.direction,row.retailCny]))}];
  const schema=media?{retail_spec:{type:'enum',required:true,default:offers[0].id,label:{zh:'生成规格'},enum:offers.map(offer=>offer.id),options:offers.map(offer=>({value:offer.id,label:[offer.params.quality,offer.params.resolution||offer.params.size,offer.params.duration&&`${offer.params.duration}秒`].filter(Boolean).join(' · ')||'默认规格'}))}}:{};
  if(kind==='text')schema.max_tokens={type:'enum',required:true,default:'4096',label:{zh:'最多输出 Token'},enum:['1024','2048','4096','8192'],options:['1024','2048','4096','8192'].map(value=>({value,label:value}))};
  if(kind==='audio')for(const key of ['voice','response_format','speed','instructions'])if(native.param_schema?.[key]){
    schema[key]=structuredClone(native.param_schema[key]);
    if(key==='speed')schema[key]={...schema[key],type:'number',min:0.25,max:4,step:0.05,default:1,description:'语速 0.25–4.0，默认 1.0'};
    if(key==='instructions')schema[key].max_length=2000;
    if(key==='response_format'){
      schema[key].enum=schema[key].enum.filter(value=>['mp3','wav'].includes(value));
      schema[key].options=schema[key].options?.filter(option=>schema[key].enum.includes(option.value));
      if(!schema[key].enum.includes(schema[key].default))schema[key].default=schema[key].enum[0];
    }
  }
  models.push({id,type:kind,category:kind,display_name:native.display_name,display_name_zh:native.display_name_zh||native.display_name,provider:native.provider||'ycapi',description_zh:native.description_zh||native.description||'',description:native.description_zh||native.description||'',billing_mode:media?'fixed_amount':'token_metered',billing_unit:media?(kind==='image'?'image':'second'):'token',param_schema:schema,linkages:[],capabilities:[],tags:native.tags||[],max_prompt_chars:kind==='audio'?2000:16000,retail_offers:offers});
}
const metadata={version:2,source:'https://ycapi.token6688.com/v1/logical-models',checkedAt:book.checkedAt,modelCount:models.length,sha256:digest(models),knownIssues:[],generationVerification:'Account rate cards and free pinned quotes; no new paid generation verification'};
await fs.writeFile(new URL('shared/retail-model-catalog.json',root),JSON.stringify({metadata,models},null,2)+'\n');
await fs.writeFile(new URL('server/retail-price-book.json',root),JSON.stringify({version:'ycapi-retail-20261030-v1',checkedAt:book.checkedAt,fx:book.fx,channelUpdates:channelUpdates.updates,rows:book.rows},null,2)+'\n');
console.log(JSON.stringify({models:models.length,rows:book.rows.length,kinds:Object.fromEntries(['text','image','video','audio'].map(kind=>[kind,models.filter(model=>model.category===kind).length]))}));
