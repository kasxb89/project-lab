import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {createCreativeTools} from './creative-tools.mjs';
import {createModelCatalog} from './provider-catalog.mjs';
import {OwnedMap} from './tenant-context.mjs';
import {createWorkspaceRoutes} from './workspace-routes.mjs';

// All media and transport are synthetic in-memory values. No files or DB exist.
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(model='happywan'){
  const maps={assets:new Map(),records:new Map(),creativeJobs:new Map()},store={maps,...Object.fromEntries(Object.entries(maps).map(([name,map])=>[name,new OwnedMap(map)])),async persist(){}};
  const video={id:randomUUID(),kind:'reference',mime:'video/mp4',name:'source.mp4',duration:5},person={id:randomUUID(),kind:'person',mime:'image/png',name:'person.png'};
  store.assets.set(video.id,video);store.assets.set(person.id,person);
  const state={video:Buffer.from('synthetic-original-video'),photo:Buffer.from('synthetic-person-image'),duration:4.8,calls:[]};
  const config={modelRoutes:{[model]:{protocol:'happywan-videos',model,baseUrl:'https://video.fixture.invalid/api/v1',apiKey:'synthetic-character-edit-key',referenceUrls:{[video.id]:'https://reference.fixture.invalid/original.mp4'}}}};
  const provider={info:()=>({mode:'live'}),media:{async ready(){},async characterReplacementVideo(){return{bytes:state.video,mime:'video/mp4',name:'source.mp4',duration:state.duration,sha256:hash(state.video),identity:{dev:'1',ino:'2',size:String(state.video.length),mtimeNs:'3',ctimeNs:'4'},width:640,height:480,fps:24};},async image(){return{bytes:state.photo,mime:'image/png',name:'person.png'};},async probeOutput(){assert.fail('Rejected synthetic submission has no output');},async preserveNativeOutput(){assert.fail('Rejected synthetic submission has no output');}}};
  const runner=createCreativeTools({store,provider,config,dataDir:'/dev/null/character-replacement-map-only',fetchImpl:async(url,options)=>{state.calls.push({url,options});return new Response(JSON.stringify({message:'synthetic rejection'}),{status:400,headers:{'content-type':'application/json'}});}});
  const input={tool:'clone',skill:'元素替换',prompt:'保留原场景、动作与镜头，只替换主人公。',assetIds:[person.id,video.id],assetRoles:{[video.id]:'reference',[person.id]:'person'},settings:{modelId:model,ratio:'16:9',resolution:'480p',duration:5,audio:false,characterReplacement:true}};
  return{runner,input,store,state,video,person,config,provider};
}

for(const model of ['happywan','happywan-prime'])test(`${model}: source probe replaces browser duration and native edit is a single bound request`,async()=>{
  const f=fixture(model),task=f.runner.validate({...f.input,characterReplacement:{sourceDuration:.1,sourceSha256:'untrusted'}});
  assert.equal(task.characterReplacement,undefined);
  await f.runner.preflight(task);
  assert.equal(task.settings.duration,4.8);assert.equal(task.characterReplacement.inputVideoDuration,4.8);assert.equal(task.characterReplacement.sourceSha256,hash(f.state.video));
  assert.equal(task.characterReplacement.personImageId,f.person.id);assert.equal(task.nativeBillingRequired,true);
  await assert.rejects(f.runner.execute(task),{code:'MODEL_REQUEST_FAILED'});
  assert.equal(f.state.calls.length,1);
  const body=JSON.parse(f.state.calls[0].options.body);
  assert.equal(body.parameters.reference_task_type,'edit');assert.equal(body.parameters.duration,-1);assert.equal(body.parameters.ratio,'adaptive');
  assert.deepEqual(body.input.media.map(item=>item.type),['reference_image','reference_video']);
  assert.match(body.input.prompt,/视频1/);assert.match(body.input.prompt,/图1/);assert.match(body.input.prompt,/镜头运动/);
  assert.equal(task.checkpoint.taskIds.video,undefined);
});

test('character replacement enforces dedicated tool, selected roles and exactly two media',()=>{
  const f=fixture();
  for(const patch of [{tool:'video'},{skill:'深度复刻'},{assetIds:[f.video.id]},{assetRoles:{[f.video.id]:'reference',[f.person.id]:'product'}},{settings:{...f.input.settings,native:{taskType:'edit'}}},{directorPlan:{scenes:[]}}])assert.throws(()=>f.runner.validate({...f.input,...patch}),{code:'INVALID_INPUT'});
  const regular={...f.input,tool:'video',settings:{...f.input.settings}};delete regular.settings.characterReplacement;
  assert.throws(()=>f.runner.validate(regular),{code:'MODEL_INPUT_UNSUPPORTED'});
});

test('changed video or person bytes after confirmed preflight cannot submit',async()=>{
  for(const kind of ['video','photo']){
    const f=fixture(),task=f.runner.validate(f.input);await f.runner.preflight(task);
    f.state[kind]=Buffer.from('changed synthetic content');
    await assert.rejects(f.runner.execute(task),{code:'CHARACTER_REPLACEMENT_SOURCE_CHANGED'});
    assert.equal(f.state.calls.length,0);
  }
});

test('additive character capability preserves the existing ordinary route identity',()=>{
  const f=fixture(),catalog=createModelCatalog({config:f.config,provider:f.provider});
  assert.equal(catalog.get('happywan').capabilities.maxVideos,0);
  assert.equal(catalog.get('happywan').capabilities.characterReplacement.maxVideos,1);
  const narrowed=createModelCatalog({config:{...f.config,modelRoutes:{happywan:{...f.config.modelRoutes.happywan,capabilities:{maxImages:1}}}},provider:f.provider});
  assert.notEqual(catalog.fingerprint('happywan'),narrowed.fingerprint('happywan'));
});

test('HTTP character replacement cannot submit without a confirmed quote or use a zero-price fallback',async t=>{
  for(const configured of [true,false]){
    const f=fixture();let reserved=0,queued=0;
    const routes=createWorkspaceRoutes({store:f.store,provider:f.provider,config:f.config,dataDir:'/dev/null/character-replacement-route-map-only',
      ...(configured?{commerce:{hasPrice:()=>true,quoteTask:async()=>({fingerprint:'a'.repeat(64)}),reserveTask:async()=>{reserved++;assert.fail('Unconfirmed request must not reserve');}}}:{}),
      fetchImpl:async()=>assert.fail('Unconfirmed request must not contact model'),readJson:async request=>request.body,json:(response,value)=>response.value=value,
      queue:{enqueue(){queued++;assert.fail('Unconfirmed request must not queue');}}});
    t.after(()=>routes.close());
    const call=async(path,body)=>{const response={};await routes.handle({body,headers:{'content-type':'application/json'}},response,path,'POST',new URL(path,'http://localhost'));return response.value;};
    if(configured){
      assert.equal((await call('/api/creative/quote',f.input)).fingerprint,'a'.repeat(64));
      for(const quoteFingerprint of [undefined,'invalid'])await assert.rejects(call('/api/creative/jobs',{...f.input,quoteFingerprint}),{code:'CREDIT_QUOTE_REQUIRED'});
    }else{
      await assert.rejects(call('/api/creative/quote',f.input),{code:'YCAPI_PRICE_UNAVAILABLE'});
      await assert.rejects(call('/api/creative/jobs',{...f.input,quoteFingerprint:'a'.repeat(64)}),{code:'YCAPI_PRICE_UNAVAILABLE'});
    }
    assert.equal(reserved,0);assert.equal(queued,0);
  }
});
