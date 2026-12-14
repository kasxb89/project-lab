import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { consumeCreativeTaskEvents } from '../src/creative-task-events.mjs';
import { partialDirectorPlan } from '../src/director-stream.mjs';
import { settleTextPrice } from './text-pricing.mjs';

const model='deepseek-flash',png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY9sAAAAASUVORK5CYII=','base64');
const encode=text=>new TextEncoder().encode(text),event=payload=>'data: '+JSON.stringify(payload)+'\n\n';
const delta=content=>event({model,choices:[{index:0,delta:{content},finish_reason:null}]});
const usage={prompt_tokens:100,prompt_cache_hit_tokens:20,prompt_cache_miss_tokens:80,completion_tokens:50,total_tokens:150};
const terminal=event({model,choices:[{index:0,delta:{},finish_reason:'stop'}]})+event({model,choices:[],usage})+'data: [DONE]\n\n';
const token='director-stream-controlled-alice-token-32',bob='director-stream-controlled-bob-token-32';
async function until(read){for(let i=0;i<400;i++){const value=await read();if(value)return value;await delay(5);}assert.fail('受控编导HTTP流未到达预期阶段');}

test('priced director HTTP: neutral assets, actual deltas before completion, owner isolation, no resubmit on reconnect',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-director-stream-http-')),streams=[];let controller,signal,posts=0,requestBody;
 const card='CONTROLLED-DIRECTOR-STREAM-ONLY';
 const app=await createApp({dataDir,providerMode:'live',ossArtifactBridge:null,
  sessionConfig:{tokens:[{ownerId:'alice',token},{ownerId:'bob',token:bob}],secret:'controlled-director-stream-session-secret'},
  providerConfig:{textKey:'controlled-director-private-key',textBaseUrl:'https://api.deepseek.com/v1',textModel:model,analysisKey:'controlled-director-private-key',analysisBaseUrl:'https://api.deepseek.com/v1',analysisModel:model,analysisMaxOutputTokens:1024,commerce:{billing:{enabled:true,creditsPerCny:1000,prices:[]},redeemCodes:[{id:'controlled-only',codeHash:createHash('sha256').update(card).digest('hex'),credits:10000,days:30}]}},
  fetchImpl:async(address,options)=>{assert.equal(address,'https://api.deepseek.com/v1/chat/completions');posts++;assert.equal(posts,1,'订阅不能再次调用编导');requestBody=JSON.parse(options.body);assert.equal(requestBody.stream,true);assert.deepEqual(requestBody.stream_options,{include_usage:true});signal=options.signal;return new Response(new ReadableStream({start(stream){controller=stream;}}),{headers:{'content-type':'text/event-stream'}});}});
 const base='http://127.0.0.1:'+(await app.listen(0)).port;
 t.after(async()=>{for(const subscription of streams)subscription.abort();try{controller?.close();}catch{}await app.close();await rm(dataDir,{recursive:true,force:true});});
 const send=(path,{body,method=body===undefined?'GET':'POST',identity=token,signal,headers={}}={})=>fetch(base+'/api'+path,{method,headers:{Authorization:'Bearer '+identity,...(body===undefined||body instanceof FormData?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)}),signal});
 const call=async(path,options={})=>{const response=await send(path,options),value=await response.json();assert.equal(response.status,options.status||200,JSON.stringify(value));return value;};
 await call('/account/redeem',{body:{code:card}});
 const upload=async(kind,name)=>{const form=new FormData();form.set('kind',kind);form.set('file',new Blob([png],{type:'image/png'}),name);form.set('metadata',JSON.stringify({width:1,height:1}));return call('/assets',{body:form,status:201});};
 // Previously generated images also use @图片 aliases despite kind=product.
 // New neutral uploads must not collide with these existing identifiers.
 const oldOutputId=crypto.randomUUID();app.store.maps.assets.set(oldOutputId,{id:oldOutputId,ownerId:'alice',kind:'product',mime:'image/png',alias:'@图片7',name:'isolated-old-output.png',source:'generated',size:png.length,createdAt:new Date().toISOString()});await app.store.persist();
 const room=await upload('image','room-controlled.png'),person=await upload('person','person-controlled.png');
 assert.equal(room.kind,'image');assert.equal(room.alias,'@图片8');assert.equal(person.kind,'person');assert.match(person.alias,/^@人物\d+$/);
 const input={tool:'director',prompt:'根据实际图片编写门店镜头',assetIds:[room.id],assetRoles:{[room.id]:'reference'},settings:{ratio:'9:16',duration:25,audio:false,language:'中文'},skill:'到店实录'};
 const quote=await call('/creative/quote',{body:input});assert(quote.chargeable);assert.equal(posts,0);
 const task=await call('/creative/jobs',{body:{...input,quoteFingerprint:quote.fingerprint},status:202});
 await until(()=>controller);
 const plan={title:'理疗室实录',summary:'仅展示房间与床位，不虚构人物',subjects:[{id:'room',title:'理疗室',description:'真实房间',assetIds:[room.id]}],audioAssetIds:[],notes:[],scenes:[{start:0,end:10,title:'房间入口',description:'镜头缓慢推进',camera:'固定机位',dialogue:'',prompt:'Show the reference room.',assetIds:[room.id],subjectIds:['room']},{start:10,end:25,title:'床位细节',description:'展示床位',camera:'特写',dialogue:'',prompt:'Show the bed in the same room.',assetIds:[room.id],subjectIds:['room']}]};
 const full=JSON.stringify(plan),cut=full.indexOf('subjects')-2,first=full.slice(0,cut);
 assert(cut>20);controller.enqueue(encode(delta(first)));
 await until(async()=>(await call('/creative/jobs/'+task.id)).partialText===first);
 const snapshots=[],connect=async()=>{const abort=new AbortController();streams.push(abort);const response=await send('/creative/jobs/'+task.id+'/events',{signal:abort.signal,headers:{Accept:'text/event-stream'}});assert.equal(response.status,200);const reading=consumeCreativeTaskEvents({taskId:task.id,body:response.body,signal:abort.signal,onSnapshot:frame=>snapshots.push(frame.task)}).catch(error=>{if(!abort.signal.aborted)throw error;});return{abort,reading};};
 const initial=await connect();await until(()=>snapshots.some(item=>item.partialText===first));assert.equal(snapshots.at(-1).status,'running');assert.equal(partialDirectorPlan(snapshots.at(-1).partialText).title,plan.title);assert.equal(snapshots.at(-1).metadata?.director,undefined);assert.equal(posts,1);
 const privateView=JSON.stringify(snapshots);assert.doesNotMatch(privateView,/controlled-director-private-key|requestHash|textPreparation|providerCost|checkpoint|image_url/);
 const denied=await send('/creative/jobs/'+task.id+'/events',{identity:bob});assert.equal(denied.status,404);
 const wrongMethod=await send('/creative/jobs/'+task.id+'/events',{method:'POST',body:{}});assert.equal(wrongMethod.status,405);
 initial.abort.abort();await initial.reading;assert.equal(signal.aborted,false,'断开读取不取消原模型任务');
 const reconnect=await connect();await until(()=>snapshots.filter(item=>item.partialText===first).length>=2);assert.equal(posts,1);
 controller.enqueue(encode(delta(full.slice(cut))+terminal));controller.close();
 const complete=await until(()=>snapshots.find(item=>item.status==='succeeded'));
 assert.equal(complete.metadata.director.title,plan.title);assert.equal(complete.metadata.director.scenes.length,2);assert.equal(complete.billing.status,'settled');
 const original=app.store.maps.creativeJobs.get(task.id),settled=settleTextPrice(original.providerCost,original.metadata.textUsage);
 assert(settled);assert.equal(complete.billing.actualCredits,settled.pricing.credits);assert.deepEqual(complete.billing.pricing.actualUsage,usage);assert.equal(complete.billing.pricing.markupRmb,0);assert(complete.billing.actualCredits>0&&complete.billing.actualCredits<=quote.credits);
 const final=await call('/creative/jobs/'+task.id);assert.deepEqual(final.checkpoint.results.text.textUsage.usage,usage);assert.equal(final.partialText,full);assert.equal(posts,1);
 reconnect.abort.abort();await reconnect.reading;
 const resume=await send('/creative/jobs/'+task.id+'/resume',{body:{allowNewSubmissions:false}});assert.equal(resume.status,409);assert.equal(posts,1);
});
