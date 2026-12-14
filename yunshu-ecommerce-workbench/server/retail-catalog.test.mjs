import test from 'node:test';
import assert from 'node:assert/strict';
import {createModelCatalog} from './provider-catalog.mjs';
import {normalizeModelParameterSettings,modelParameterFields,updateModelParameter} from '../shared/model-parameter-settings.mjs';
import {buildYcapiParams,validateYcapiSettings} from '../shared/ycapi-parameters.mjs';
import {retailMediaPrice,assertRetailMediaQuote} from './retail-policy.mjs';
import {createYcapiPriceSnapshot,settleYcapiPrice} from './ycapi-pricing.mjs';
import {createRetailAudioPriceSnapshot,createRetailTextPriceSnapshot,validateRetailTextPriceSnapshot,publicRetailTextPricing,settleRetailTextPrice} from './retail-token-pricing.mjs';
import {retailTokenPrice,retailPriceBook} from './retail-policy.mjs';
import {createApp} from './app.mjs';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {MediaFiles} from './providers/media-files.mjs';

const catalog=()=>createModelCatalog({provider:{info:()=>({mode:'live'})},config:{ycapi:{retailOnly:true,apiKey:'test-key'}}});
test('retail catalog lists four qualified kinds and rejects hidden models for new jobs',()=>{
 const models=catalog().list();assert.deepEqual(Object.fromEntries(Object.entries(models).map(([kind,rows])=>[kind,rows.length])),{images:10,videos:13,texts:40,audios:3});
 assert.throws(()=>catalog().validate('ycapi-gpt-image-2','image'),{code:'RETAIL_MODEL_UNAVAILABLE'});
 assert.throws(()=>catalog().validate('poryf-image','image'),{code:'RETAIL_MODEL_UNAVAILABLE'});
});
test('selecting a video offer keeps displayed duration, resolution and generated params together',()=>{
 const model=catalog().get('ycapi-seedance-2-0-promo');
 const chosen=model.retailOffers.find(offer=>offer.params.resolution==='1080p'&&offer.params.duration==='10');
 let settings=normalizeModelParameterSettings({ratio:'9:16',duration:12,resolution:'768P'},model);
 settings=updateModelParameter(settings,model,'retail_spec',chosen.id);
 assert.equal(settings.duration,10);assert.equal(settings.resolution,'1080p');assert.equal(settings.ratio,'16:9');
 const params=buildYcapiParams({model,settings,prompt:'A cup'});assert.equal(params.duration,'10');assert.equal(params.resolution,'1080p');assert.equal(params.quality,'标准');assert.equal(params.retail_spec,undefined);
 assert.ok(modelParameterFields(model,settings).some(field=>field.label==='售价'&&field.value==='以实时核价为准'));
 assert.throws(()=>validateYcapiSettings({...settings,duration:5},model),{code:'RETAIL_PARAMETERS_UNAVAILABLE'});
 assert.throws(()=>buildYcapiParams({model,settings,prompt:'A cup',assets:[{id:'ref',mime:'image/png'}]}),{code:'RETAIL_PARAMETERS_UNAVAILABLE'});
});
test('retail media locks the selected lane, rejects price increases and settles the approved user price',()=>{
 const model=catalog().get('ycapi-grok-imagine-video');const settings=normalizeModelParameterSettings({},model);const row=retailMediaPrice(model.id,settings);
 const quote={laneId:row.laneId,billingMode:'fixed_amount',effectiveTotalRmb:row.procurementTotalCny};assertRetailMediaQuote(row,quote);
 assert.throws(()=>assertRetailMediaQuote(row,{...quote,laneId:row.laneId+'-other'}),{code:'RETAIL_PRICE_CHANGED'});
 assert.throws(()=>assertRetailMediaQuote(row,{...quote,effectiveTotalRmb:row.procurementTotalCny+.001}),{code:'RETAIL_PRICE_CHANGED'});
 const snapshot=createYcapiPriceSnapshot({currency:'CNY',costRmb:row.procurementTotalCny,reserveCostRmb:row.procurementTotalCny*1.1,laneId:row.laneId,billingMode:'fixed_amount',parameterFingerprint:'a'.repeat(64),outputCount:1,outputDurationSeconds:row.nativeQuantity,retailOfferId:row.quoteId},{kind:'video',modelId:model.id,creditsPerCny:1000});
 assert.equal(snapshot.totalRmb,row.retailTotalCny);assert.equal(snapshot.reservedRmb,row.retailTotalCny);
 const settled=settleYcapiPrice(snapshot,{statusFinal:true,outputCount:1,outputDurationSeconds:row.nativeQuantity,currency:'CNY'});assert.equal(settled.pricing.totalRmb,row.retailTotalCny);assert.ok(settled.pricing.totalRmb<row.officialTotalCny);
});

test('token snapshots retain paired rates and never charge unverified cached input above the official ceiling',()=>{
 const rate=retailTokenPrice('gpt-6.1-sol');
 const requestBody=JSON.stringify({model:rate.modelId,lane_id:rate.laneId,messages:[{role:'user',content:'hello'}],max_tokens:1024});
 const snapshot=createRetailTextPriceSnapshot({modelId:rate.modelId,baseUrl:'https://ycapi.token6688.com/v1',requestBody});
 const evidence={requestedModel:rate.modelId,requestHash:snapshot.requestHash,usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120,prompt_cache_hit_tokens:90}};
 const settled=settleRetailTextPrice(snapshot,evidence);
 assert.equal(settled.pricing.actualUsage.prompt_cache_miss_tokens,10);
 const official=(10*rate.officialInput+20*rate.officialOutput)/1e6;
 assert(settled.pricing.totalRmb<official);
 const unknown=settleRetailTextPrice(snapshot,{...evidence,usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}});
 assert.equal(unknown.pricing.unpricedInputTokens,100);
 assert.equal(unknown.pricing.actualUsage.prompt_cache_miss_tokens,undefined);
 assert(unknown.pricing.totalRmb<=(20*rate.output/1e6)+.00001);
 assert.equal(settleRetailTextPrice(snapshot,{...evidence,requestHash:'0'.repeat(64)}),undefined);
 const maximum=settleRetailTextPrice(snapshot,{...evidence,usage:{prompt_tokens:snapshot.maxInputTokens,completion_tokens:snapshot.maxOutputTokens,total_tokens:snapshot.maxInputTokens+snapshot.maxOutputTokens,prompt_cache_hit_tokens:0}});
 assert(maximum.pricing.totalRmb<=snapshot.reservedRmb,'rounded settlement must fit the rounded confirmed budget');
 assert.throws(()=>createRetailTextPriceSnapshot({modelId:rate.modelId,baseUrl:snapshot.baseUrl,requestBody:requestBody.replace(rate.laneId,'other@X:default')}));
});

test('audio snapshots validate after restoration, hide procurement reserves, and require a final explicit CNY receipt',()=>{
 const rate=retailTokenPrice('gpt-4o-mini-tts');
 const requestBody=JSON.stringify({model_id:rate.modelId,modality:'audio',operation:'speech',params:{input:'hello',voice:'alloy',response_format:'wav'},lane_id:rate.laneId});
 const snapshot=createRetailAudioPriceSnapshot({modelId:rate.modelId,baseUrl:'https://ycapi.token6688.com',requestBody,procurementReserveRmb:1});
 assert.deepEqual(validateRetailTextPriceSnapshot(JSON.parse(JSON.stringify(snapshot))),snapshot);
 const publicPrice=publicRetailTextPricing(snapshot);
 for(const key of ['procurementReserveRmb','costRates','officialRates','laneId','costRmb','reserveCostRmb'])assert(!Object.hasOwn(publicPrice,key));
 const evidence={requestedModel:rate.modelId,requestHash:snapshot.requestHash,statusFinal:true,actualCostRmb:.01};
 const settled=settleRetailTextPrice(snapshot,evidence);
 assert(settled.pricing.totalRmb<.01*Math.min(rate.officialInput/rate.costInput,rate.officialOutput/rate.costOutput));
 assert.equal(settleRetailTextPrice(snapshot,{...evidence,statusFinal:false}),undefined);
 assert.equal(settleRetailTextPrice(snapshot,{...evidence,actualCostRmb:undefined,actual_cost_credits:.01}),undefined);
 assert.equal(settleRetailTextPrice(snapshot,{...evidence,actualCostRmb:2}),undefined);
 assert.throws(()=>createRetailAudioPriceSnapshot({modelId:rate.modelId,baseUrl:snapshot.baseUrl,requestBody,procurementReserveRmb:1,creditsPerCny:0}));
});

test('retail HTTP quote-confirm-execute-settle preserves all four kinds, fixed lanes, files and privacy without paid calls',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'yunshu-retail-http-'));
 const book=retailPriceBook(),requests=[],accepted=new Map();
 const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=','base64');
 const WAV=Buffer.alloc(2044);WAV.write('RIFF',0);WAV.writeUInt32LE(2036,4);WAV.write('WAVEfmt ',8);WAV.writeUInt32LE(16,16);WAV.writeUInt16LE(1,20);WAV.writeUInt16LE(1,22);WAV.writeUInt32LE(16000,24);WAV.writeUInt32LE(32000,28);WAV.writeUInt16LE(2,32);WAV.writeUInt16LE(16,34);WAV.write('data',36);WAV.writeUInt32LE(2000,40);
 const reply=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
 const rowFor=(id,params)=>book.rows.find(row=>row.modelId===id&&['image','video'].includes(row.category)&&Object.entries(row.params).every(([key,value])=>key==='prompt'||String(params[key])===String(value)));
 const fetchImpl=async(url,init={})=>{
  const path=new URL(url).pathname,body=init.body?JSON.parse(init.body):undefined;
  requests.push({path,body});
  if(path==='/v1/pricing-estimate'){
   const rate=book.rows.find(row=>row.modelId===body.model&&row.direction)?retailTokenPrice(body.model):undefined;
   const row=rate?undefined:rowFor(body.model,body.params);assert(rate||row,'only an approved native combination can be quoted');
   assert.equal(body.pinned_lane_id,(rate||row).laneId);
   const cost=rate?(rate.costInput+rate.costOutput)*10/1e6:row.procurementTotalCny;
   return reply({modality:rate?'chat':row.category,billing_mode:rate?'token_metered':'fixed_amount',effective_total_rmb:cost,required_freeze_rmb:rate?.category==='audio'?.01:cost,price_basis:{...(row?.category==='video'?{output_duration_sec:row.nativeQuantity}:{})},param_adjustments:[],channels:[{lane:(rate||row).laneId,is_delivery_head:true}]});
  }
  if(path.startsWith('/v1/skills/models/')){const rate=retailTokenPrice(decodeURIComponent(path.split('/')[4]));return reply({channel_groups:[{vendor:rate.laneId.split('@')[1].split(':')[0],is_active:true,user_price_per_million_input_rmb:rate.costInput,user_price_per_million_output_rmb:rate.costOutput}]});}
  if(path==='/v1/chat/completions'){
   assert.equal(body.lane_id,retailTokenPrice(body.model).laneId);
   return new Response('data: '+JSON.stringify({model:body.model,choices:[{index:0,delta:{content:'受控文字结果'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120,prompt_tokens_details:{cached_tokens:0}}})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  }
  if(path==='/api/v1/model-runtime/invoke'||path==='/v1/videos/generations'){
   const kind=body.modality||'video',id=body.model_id||body.model,params=body.params||body;
   assert.equal(body.lane_id,kind==='audio'?retailTokenPrice(id).laneId:rowFor(id,params).laneId);
   if(kind==='audio')assert.equal(body.operation,'speech');
   const task_id='retail_'+(accepted.size+1);accepted.set(task_id,{kind,id,params});return reply({task_id,status:'pending'});
  }
  if(path.includes('/tasks/')){
   const task_id=path.split('/').at(-1),record=accepted.get(task_id);assert(record);
   const rate=record.kind==='audio'?retailTokenPrice(record.id):undefined;
   return reply({task_id,status:'completed',is_final:true,output_url:'https://retail-fixture.invalid/'+task_id,billing:{actual_cost_rmb:rate?(100*rate.costInput+2000*rate.costOutput)/1e6:rowFor(record.id,record.params).procurementTotalCny},...(rate?{usage:{prompt_tokens:100,completion_tokens:2000,total_tokens:2100}}:{})});
  }
  assert.fail('Unexpected upstream request '+path);
 };
 const audioMedia=new MediaFiles({dataDir:directory,fetchImpl:async url=>{assert.equal(new URL(url).hostname,'retail-fixture.invalid');return new Response(WAV,{headers:{'content-type':'audio/wav'}});}});
 const mediaFiles={async ready(){},async download(url,kind){if(kind==='audio')return audioMedia.download(url,kind);const record=accepted.get(new URL(url).pathname.slice(1));return {bytes:kind==='image'?PNG:Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(120)]),name:'test.'+(kind==='image'?'png':'mp4'),duration:Number(record.params.duration||5)};},async probeOutput(output){return {duration:output.duration,width:640,height:360,audio:true};}};
 const config={ycapi:{retailOnly:true,apiKey:'synthetic-retail-no-network',baseUrl:'https://ycapi.token6688.com',pollMs:1,timeoutMs:1000,maxWaitMs:2000},commerce:{billing:{enabled:true,creditsPerCny:1000},redeemCodes:[{id:'retail-fixture',codeHash:createHash('sha256').update('RETAIL-FIXTURE').digest('hex'),credits:100000,days:30}]}};
 const app=await createApp({dataDir:directory,providerMode:'live',providerConfig:config,fetchImpl,mediaFiles,ossArtifactBridge:null});await app.listen(0);
 t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
 const api=async(path,body,status=200)=>{const response=await fetch('http://127.0.0.1:'+app.server.address().port+'/api'+path,{method:body?'POST':'GET',...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;};
 await api('/account/redeem',{code:'RETAIL-FIXTURE'});
 const list=await api('/models');assert.deepEqual([list.texts.length,list.images.length,list.videos.length,list.audios.length],[40,10,13,3]);
 assert(!JSON.stringify(list).includes('laneId'));assert(!JSON.stringify(list).includes('procurement'));
 for(const [kind,id]of [['text','gpt-6.1-sol'],['image','gemini-3.1-flash-image'],['video','grok-imagine-video'],['audio','gpt-4o-mini-tts']]){
  const model=catalog().get('ycapi-'+id),settings=normalizeModelParameterSettings({},model);
  const input={tool:kind==='text'?'chat':kind,prompt:'受控协议验证',assetIds:[],settings};
  const q=await api('/creative/quote',input);assert(q.requiresConfirmation);assert(q.pricing.totalRmb>0);assert(q.sufficientBalance);
  await api('/creative/jobs',input,409);
  const started=await api('/creative/jobs',{...input,quoteFingerprint:q.fingerprint},202);
  let finished;
  for(let i=0;i<300;i++){finished=await api('/creative/jobs/'+started.id);if(!['queued','running'].includes(finished.status))break;await delay(5);}
  assert.equal(finished.status,'succeeded',finished.error);
  assert.equal(finished.billing.status,'settled');
  if(kind==='text')assert.equal(finished.text,'受控文字结果');
  else {assert.equal(finished.outputs.length,1);const asset=finished.outputs[0];assert((await readFile(join(directory,'assets',asset.id))).length>12);if(kind==='audio'){assert.equal(asset.mime,'audio/wav');assert(asset.name.endsWith('.wav'));}}
  for(const privateField of ['procurementReserveRmb','costRates','officialRates','laneId','actualCostRmb','synthetic-retail-no-network','ycapiPlan','providerCost'])assert(!JSON.stringify(finished).includes(privateField),privateField+' must be private');
  if(kind==='audio'){
   const saved=app.store.maps.creativeJobs.get(started.id);saved.status='failed';
   await api('/creative/jobs/'+started.id+'/resume',{},202);
   for(let i=0;i<300;i++){finished=await api('/creative/jobs/'+started.id);if(!['queued','running'].includes(finished.status))break;await delay(5);}
   assert.equal(finished.status,'succeeded',finished.error);assert.equal(finished.outputs.length,1);assert.equal(accepted.size,3,'recovery must not resubmit audio');
  }
 }
 assert.equal(accepted.size,3);assert.equal(requests.filter(request=>request.path==='/v1/chat/completions').length,1);
 assert.equal(app.mediaConcurrency?.info?.().unresolved??0,0);
 await api('/creative/quote',{tool:'image',prompt:'hidden',assetIds:[],settings:{modelId:'ycapi-gpt-image-2'}},400);
});
