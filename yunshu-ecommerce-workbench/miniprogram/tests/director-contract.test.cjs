const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const d=require(path.join(build,'lib/director.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const assets=[1,2,3].map(n=>({id:id(n),name:'参考'+n,kind:n===1?'person':'product',mime:'image/png',url:'/api/assets/'+id(n)+'/file',size:100,width:1000,height:1000,createdAt:'2026-10-28T00:00:00Z'}));
const model={id:'old-renderer',name:'旧出片模型',kind:'video',provider:'fixture',protocol:'metaso-h3',executionMode:'live',capabilities:{ratios:['9:16','16:9'],resolutions:['480p','1080p'],durations:[4,10,25,40],maxImages:9,maxVideos:3,maxAudio:3}};
const plan=(duration=10)=>({title:'人工核对故事',summary:'原有情节与确认台词',visualStyle:'自然日光',continuity:'同一人物空间',constraints:'不新增角色',audioDirections:'保留确认音轨',audioAssetIds:[],subjects:[{id:'person',title:'唯一人物',description:'同一人物',assetIds:[id(1)]}],notes:['门店地址待确认'],scenes:[{id:'original-shot',start:0,end:duration,duration,title:'原镜头',description:'唯一人物拿起商品',camera:'固定中景',speaker:'唯一人物',dialogue:duration>15?'':'原来这就是它。',prompt:'The same person picks up the product.',assetIds:assets.map(a=>a.id),subjectIds:['person'],supportingAssetIds:[id(2)],purpose:'人物发现商品',continuityIn:'商品在桌上',continuityOut:'商品在手中'}]});
function draft(duration=10){const base={...d.blankDirector(),prompt:'保留已核对故事',modelId:model.id,duration,ratio:'9:16',audio:true,language:'中文',assetIds:assets.map(a=>a.id),assetRoles:{[id(1)]:'person',[id(2)]:'reference',[id(3)]:'reference'},roleIds:[id(90)]};return d.confirmDirectorPlan(d.acceptDirectorPlan(base,{id:id(20),tool:'director',status:'succeeded',mode:'live',metadata:{director:plan(duration)}},assets),assets);}
function storage(){const map=new Map();return {getStorageSync:key=>map.get(key),setStorageSync:(key,value)=>map.set(key,structuredClone(value)),removeStorageSync:key=>map.delete(key)};}
const ycapi=()=>{const raw=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../shared/ycapi-catalog.json'),'utf8')).models.find(x=>x.id==='minimax-h3');return {id:'ycapi-minimax-h3',name:'H3 YCAPI',kind:'video',provider:'fixture',protocol:'ycapi',executionMode:'live',upstreamModelId:'minimax-h3',paramSchema:raw.param_schema,paramLinkages:raw.param_linkages,capabilities:{ratios:['16:9','9:16','21:9','4:3','1:1','3:4'],resolutions:['2K'],durations:Array.from({length:12},(_,i)=>i+4),maxImages:9,maxVideos:3,maxAudio:3,staged:{minSegmentDuration:4,maxSegmentDuration:15,maxTargetDuration:240,maxSegments:16}}};};

test('切模型只适配渲染参数，确认稿/全部素材/原任务及作者目标逐项保留，刷新不丢',()=>{
  const before=draft(),next=d.directorModel(before,{...model,id:'compatible',capabilities:{...model.capabilities,resolutions:['1080p']}});
  for(const key of ['duration','ratio','audio','language','prompt','skill','binding','confirmed','appliedTaskId'])assert.deepEqual(next[key],before[key]);
  assert.equal(next.plan,before.plan);assert.deepEqual(next.assetIds,before.assetIds);assert.deepEqual(next.assetRoles,before.assetRoles);assert.deepEqual(next.roleIds,before.roleIds);assert.equal(next.resolution,'1080p');
  const store=new d.DirectorStore(storage(),'https://director-contract.fixture');store.save('alice',next);const recovered=store.load('alice');assert.deepEqual(recovered,next);
  const input=d.directorVideoInput(recovered,{...model,id:'compatible',capabilities:{...model.capabilities,resolutions:['1080p']}},assets);assert.deepEqual(input.directorPlan,before.plan);assert.deepEqual(input.assetIds,before.assetIds);assert.equal(input.settings.duration,10);
});

test('不兼容时长/比例/全部素材明确拒绝，不缩片不清稿也不建议收费重编导',()=>{
  const before=draft();for(const capabilities of [{...model.capabilities,durations:[4]},{...model.capabilities,ratios:['16:9']},{...model.capabilities,maxImages:1}]){
    const renderer={...model,id:'limited',capabilities},next=d.directorModel(before,renderer);assert.equal(next.duration,10);assert.equal(next.ratio,'9:16');assert.equal(next.plan,before.plan);assert.equal(next.confirmed,before.confirmed);assert.equal(next.appliedTaskId,id(20));assert.deepEqual(next.assetIds,before.assetIds);
    assert.match(d.directorRenderIssue(next,renderer,assets),/原|素材/);assert.throws(()=>d.directorVideoInput(next,renderer,assets),/不受|超过/);
  }
});

test('真实YCAPI H3 schema多图应用reference，40秒作者目标与15秒单段分别提交并完整持久',()=>{
  const before=draft(40),renderer=ycapi(),next=d.directorModel(before,renderer);assert.equal(next.duration,40);assert.equal(next.generationDuration,15);assert.equal(next.providerParams.mode,'reference');assert.equal(next.resolution,'2K');assert.equal(next.confirmed,before.confirmed);assert.equal(next.appliedTaskId,id(20));
  const store=new d.DirectorStore(storage(),'https://director-staged.fixture');store.save('alice',next);const input=d.directorVideoInput(store.load('alice'),renderer,assets);assert.equal(input.settings.targetDuration,40);assert.equal(input.settings.duration,15);assert.equal(input.settings.providerParams.mode,'reference');assert.equal(input.settings.ratio,'9:16');assert.equal(input.settings.audio,true);assert.equal(input.settings.language,'中文');assert.deepEqual(input.directorPlan,before.plan);assert.deepEqual(input.assetIds,before.assetIds);assert.equal('generationDuration'in input.settings,false);
});

test('YCAPI未支持reference的首帧模式不能静默丢掉第二第三张原图',()=>{
  const renderer={...ycapi(),id:'single-frame',capabilities:{...ycapi().capabilities,staged:undefined},paramSchema:{mode:{type:'enum',required:true,default:'first-frame',options:[{value:'first-frame'}]},aspect_ratio:{type:'enum',required:true,enum:['9:16']},resolution:{type:'enum',required:true,enum:['2K']},duration:{type:'int',required:true,min:4,max:15,default:10},images:{type:'upload',required:true,max_items:1,max_items_by_mode:{'first-frame':1}}}};
  const before=draft(),next=d.directorModel(before,renderer);assert.equal(next.providerParams.mode,'first-frame');assert.deepEqual(next.assetIds,before.assetIds);assert.equal(next.plan,before.plan);assert.throws(()=>d.directorVideoInput(next,renderer,assets),/需要|参考|项/);
});

test('H3分镜项目保留12张总素材，按真实单段9张上限检查而非截断项目集合',()=>{
  const library=Array.from({length:12},(_,index)=>({...assets[0],id:id(index+1),name:'镜头参考'+index})),renderer=ycapi(),base={...d.blankDirector(),prompt:'保留十二镜',modelId:model.id,duration:180,audio:false,assetIds:library.map(a=>a.id),assetRoles:Object.fromEntries(library.map(a=>[a.id,'reference']))},full={...plan(180),subjects:[],scenes:library.map((a,index)=>({...plan(15).scenes[0],id:'shot-'+index,start:index*15,end:(index+1)*15,duration:15,dialogue:'',speaker:'',assetIds:[a.id],subjectIds:[],supportingAssetIds:[]}))};
  const confirmed=d.confirmDirectorPlan(d.acceptDirectorPlan(base,{id:id(20),tool:'director',mode:'live',status:'succeeded',metadata:{director:full}},library),library),next=d.directorModel(confirmed,renderer),input=d.directorVideoInput(next,renderer,library);assert.equal(input.assetIds.length,12);assert.equal(input.directorPlan.scenes.length,12);assert.equal(input.settings.targetDuration,180);assert.equal(input.settings.providerParams.mode,'reference');
  const overcrowded=d.confirmDirectorPlan(d.editDirectorPlan(next,{...next.plan,scenes:next.plan.scenes.map((scene,index)=>index?scene:{...scene,assetIds:library.slice(0,10).map(a=>a.id)})}),library);assert.throws(()=>d.directorVideoInput(overcrowded,renderer,library),/单段素材/);assert.equal(overcrowded.assetIds.length,12);
});

test('辅助参考与最新后台schema往返一致，保持镜头/对白/主体完整且仅改辅助列表',async()=>{
  const before=draft(),next=d.setDirectorSupportingAssets(before,0,[id(2),id(3)],assets);assert.equal(next.confirmed,'');assert.equal(next.appliedTaskId,id(20));assert.equal(next.plan.scenes.length,1);assert.deepEqual(next.plan.subjects,before.plan.subjects);
  for(const key of ['start','end','title','description','speaker','dialogue','prompt','assetIds','subjectIds','purpose','continuityIn','continuityOut'])assert.deepEqual(next.plan.scenes[0][key],before.plan.scenes[0][key]);
  const backend=await import(path.resolve(__dirname,'../../server/video-director-plan.mjs'));assert.deepEqual(backend.validateVideoDirectorPlan(next.plan,{assets,duration:10}),next.plan);
  const confirmed=d.confirmDirectorPlan(next,assets),input=d.directorVideoInput(confirmed,model,assets);assert.deepEqual(input.directorPlan.scenes[0].supportingAssetIds,[id(2),id(3)]);
  const store=new d.DirectorStore(storage(),'https://director-support.fixture');store.save('alice',confirmed);assert.deepEqual(store.load('alice').plan,input.directorPlan);
});

test('辅助图必须为本镜已选图片，禁止未知/未绑定/重复/音频与主体身份降级',()=>{
  const before=draft();for(const ids of [[id(999)],[id(2),id(2)],[id(1)]])assert.throws(()=>d.setDirectorSupportingAssets(before,0,ids,assets),/辅助|主体|已选/);
  const unbound={...before,plan:{...before.plan,scenes:[{...before.plan.scenes[0],assetIds:[id(1),id(2)]},{...before.plan.scenes[0],id:'tail',start:5,end:10,duration:5,assetIds:[id(1),id(3)]}]}};unbound.plan.scenes[0].end=5;unbound.plan.scenes[0].duration=5;unbound.plan.scenes[1].supportingAssetIds=[];
  assert.throws(()=>d.setDirectorSupportingAssets(unbound,0,[id(3)],assets),/同时绑定/);
  const audio={...assets[2],kind:'audio',mime:'audio/mpeg'},audioDraft={...before,plan:{...before.plan,scenes:[{...before.plan.scenes[0],supportingAssetIds:[]}]}};assert.throws(()=>d.setDirectorSupportingAssets(audioDraft,0,[audio.id],[...assets.slice(0,2),audio]),/对应素材/);
  assert.equal(before.plan.scenes.length,1);assert.equal(before.plan.scenes[0].dialogue,'原来这就是它。');assert.deepEqual(before.plan.scenes[0].supportingAssetIds,[id(2)]);
});
