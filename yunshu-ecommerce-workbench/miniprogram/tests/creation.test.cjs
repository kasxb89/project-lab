const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if (!build) throw new Error('请使用 node miniprogram/scripts/check.mjs 运行测试');
const { blankCreation, applyModel, creationInput, loadCreation, saveCreation, readSubmission, clearSubmission, submitCreation, validQuote } = require(path.join(build, 'lib/creation.js'));
const id = number => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
const model = (kind = 'image', extra = {}) => ({ id:kind === 'image' ? 'toapis-image' : 'minimax-h3',name:'fixture-model',kind,provider:'fixture',protocol:kind==='image'?'toapis-image':'metaso-h3',configured:true,executionMode:'live',capabilities:{ratios:['auto','9:16','1:1'],resolutions:kind==='image'?['1k','2k']:['480p','2K'],durations:kind==='image'?[]:[4,6,30,60,240],maxImages:14,maxVideos:1,maxAudio:3,maxGenerationDuration:30},...extra });
const asset = (number,kind='product',mime='image/png') => ({id:id(number),kind,mime,name:'fixture-'+number,url:'/api/assets/'+id(number)+'/file',createdAt:'2026-10-27T00:00:00Z',size:100});
function storage() {
 const values = new Map();
 return {values,getStorageSync:key=>values.get(key),setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key)};
}
const task = number => ({id:id(number),tool:'image',status:'queued',outputs:[],mode:'live'});

test('生成参数保持真实模型、素材用途、图片质量和格式，技能走后端真实名称',()=>{
 const selected=model();
 const draft={...applyModel(blankCreation('image'),selected),skill:'服装上身',assetIds:[id(1),id(2)],assetRoles:{[id(1)]:'product',[id(2)]:'person'},format:'webp',quality:'ultra',language:'英文'};
 const request=creationInput(draft,selected,[asset(1),asset(2,'person')]);
 assert.equal(request.skill,'服装上身');assert.deepEqual(request.assetIds,[id(1),id(2)]);assert.equal(request.assetRoles[id(2)],'person');
 assert.equal(request.settings.modelId,selected.id);assert.equal(request.settings.imageResolution,'1k');assert.equal(request.settings.format,'webp');assert.equal(request.settings.quality,'ultra');assert.equal(request.settings.language,'英文');
 assert.throws(()=>creationInput({...draft,assetRoles:{[id(1)]:'reference',[id(2)]:'person'}},selected,[asset(1),asset(2,'person')]),/商品图/);
});

test('H3按目录开放240秒，其他模型和不可用模型不被统一放宽；失效和超量素材拒绝',()=>{
 const h3=model('video');const long=applyModel({...blankCreation('video'),prompt:'四分钟广告',duration:240},h3);
 assert.equal(creationInput(long,h3,[]).settings.duration,240);
 const shorter=model('video',{id:'other-model',protocol:'openai-videos',capabilities:{...h3.capabilities,durations:[4,6,60]}});
 assert.equal(applyModel(long,shorter).duration,60);
 assert.throws(()=>creationInput({...long,modelId:shorter.id},shorter,[]),/参数/);
 assert.throws(()=>creationInput(long,{...h3,executionMode:'unavailable'},[]),/已连接/);
 assert.throws(()=>creationInput({...long,assetIds:[id(1)]},h3,[]),/失效/);
 const limited=model('image',{capabilities:{...model().capabilities,maxImages:1}});
 assert.throws(()=>creationInput({...applyModel(blankCreation('image'),limited),prompt:'test',assetIds:[id(1),id(2)]},limited,[asset(1),asset(2)]),/最多支持1张/);
});

test('草稿按owner和创作类型隔离，不将其他账号素材或异常数据当作当前草稿',()=>{
 const memory=storage();
 saveCreation(memory,'user_a',{...blankCreation('image'),prompt:'我的素材',assetIds:[id(1)]});
 assert.equal(loadCreation(memory,'user_a','image').prompt,'我的素材');assert.equal(loadCreation(memory,'user_b','image').prompt,'');assert.equal(loadCreation(memory,'user_a','video').prompt,'');
 assert.throws(()=>saveCreation(memory,'../other',blankCreation('image')),/先登录/);
 assert.equal(validQuote({fingerprint:'f'.repeat(64),credits:0,availableCredits:0,sufficientBalance:true,enabled:false,chargeable:false}),true);
 assert.equal(validQuote({fingerprint:'f'.repeat(64),credits:0,enabled:false,chargeable:false}),false);
 assert.equal(validQuote({fingerprint:'not-a-quote',credits:0,enabled:false,chargeable:false}),false);
});

test('提交前持久化并阻止双击；相同owner重开保留原taskId，其他owner不串提交状态',async()=>{
 const memory=storage(), input={tool:'image',prompt:'fixture',assetIds:[],settings:{}};
 let release,calls=0;const pending=new Promise(resolve=>{release=resolve;});
 const first=submitCreation(memory,'user_a',input,()=>{calls++;return pending;});
 await assert.rejects(submitCreation(memory,'user_a',input,async()=>{calls++;return task(2);}),/提交记录/);
 assert.equal(calls,1);assert.equal(readSubmission(memory,'user_a','image').state,'submitting');assert.equal(readSubmission(memory,'user_b','image'),undefined);
 release(task(1));assert.equal((await first).id,id(1));assert.equal(readSubmission(memory,'user_a','image').taskId,id(1));
 await assert.rejects(submitCreation(memory,'user_a',input,async()=>task(2)),/提交记录/);
  const receiptKey=[...memory.values.keys()][0];memory.values.set(receiptKey,{state:'known',taskId:'corrupt'});
  assert.equal(readSubmission(memory,'user_a','image').state,'unknown');
  await assert.rejects(submitCreation(memory,'user_a',input,async()=>{calls++;return task(2);}),/提交记录/);assert.equal(calls,1);
});

test('请求丢失或提交后落盘失败均不重POST，提交前缓存失败则零请求',async()=>{
 const input={tool:'image',prompt:'fixture',assetIds:[],settings:{}};
 const memory=storage();let calls=0;
 await assert.rejects(submitCreation(memory,'user_a',input,async()=>{calls++;throw new Error('response lost');}),/response lost/);
 assert.equal(readSubmission(memory,'user_a','image').state,'unknown');
 await assert.rejects(submitCreation(memory,'user_a',input,async()=>{calls++;return task(1);}),/提交记录/);assert.equal(calls,1);
 const broken=storage();broken.setStorageSync=()=>{throw new Error('storage failure');};
 await assert.rejects(submitCreation(broken,'user_a',input,async()=>{calls++;return task(2);}),/storage failure/);assert.equal(calls,1);
 const after=storage(),write=after.setStorageSync;let writes=0;
 after.setStorageSync=(key,value)=>{if(++writes===2)throw new Error('receipt failure');write(key,value);};
 assert.equal((await submitCreation(after,'user_a',input,async()=>task(3))).id,id(3));
 assert.equal(readSubmission(after,'user_a','image').state,'submitting');
 await assert.rejects(submitCreation(after,'user_a',input,async()=>{calls++;return task(4);}),/提交记录/);assert.equal(calls,1);
});

test('显式新建后旧提交的迟到成功或失败不覆盖新一轮记录',async()=>{
 for(const failOld of [false,true]){
  const memory=storage(),input={tool:'clone',prompt:'fixture',assetIds:[],settings:{}};
  let resolveOld,rejectOld,resolveNew;
  const old=submitCreation(memory,'user_a',input,()=>new Promise((resolve,reject)=>{resolveOld=resolve;rejectOld=reject;}));
  clearSubmission(memory,'user_a','clone');
  const fresh=submitCreation(memory,'user_a',input,()=>new Promise(resolve=>{resolveNew=resolve;}));
  const freshNonce=readSubmission(memory,'user_a','clone').nonce;
  if(failOld){rejectOld(new Error('old response lost'));await assert.rejects(old,/old response lost/);}
  else{resolveOld(task(1));await old;}
  assert.equal(readSubmission(memory,'user_a','clone').state,'submitting');
  assert.equal(readSubmission(memory,'user_a','clone').nonce,freshNonce);
  resolveNew(task(2));await fresh;
  assert.equal(readSubmission(memory,'user_a','clone').taskId,id(2));
 }
});

const authorPlan=()=>({title:'保留故事',summary:'原剧情',notes:[],subjects:[{id:'one',title:'人物甲',description:'原人物',assetIds:[id(1)]}],scenes:[{id:'shot',start:0,end:30,duration:30,title:'原镜头',description:'原动作',dialogue:'',camera:'原机位',prompt:'原指令',assetIds:[id(1),id(2)],supportingAssetIds:[id(2)],subjectIds:['one'],purpose:'原叙事目的'}]});
const authored=()=>({...blankCreation('video'),modelId:'original',duration:30,ratio:'16:9',audio:false,language:'英文',prompt:'原创作要求',assetIds:[id(1),id(2)],assetRoles:{[id(1)]:'person',[id(2)]:'reference'},directorPlan:authorPlan(),directorTaskId:id(60)});
const references=()=>[asset(1,'person'),asset(2,'reference')];
test('已应用导演稿切短时长模型仍保留30秒、比例、声音、语言和全部素材，明确拒绝生成而非改稿',()=>{
 const original=authored(),short=model('video',{id:'short',protocol:'openai-videos',capabilities:{...model('video').capabilities,ratios:['9:16'],durations:[6,15]}}),changed=applyModel(original,short);
 assert.equal(changed.modelId,'short');assert.equal(changed.duration,30);assert.equal(changed.ratio,'16:9');assert.equal(changed.audio,false);assert.equal(changed.language,'英文');assert.deepEqual(changed.directorPlan,original.directorPlan);assert.deepEqual(changed.assetIds,original.assetIds);assert.equal(changed.directorTaskId,id(60));assert.throws(()=>creationInput(changed,short,references()),/30秒.*不支持原时长/);assert.equal(original.modelId,'original');
});
test('真实schema的reference多图与30秒分段目标兼容，payload完整透传原导演稿及辅助参考',()=>{
 const selected=model('video',{id:'ycapi-story',protocol:'ycapi',capabilities:{...model('video').capabilities,ratios:['16:9'],durations:[6,15],staged:{minSegmentDuration:4,maxSegmentDuration:15,maxTargetDuration:240}},paramSchema:{mode:{type:'enum',enum:['text','reference'],default:'text',options:[{value:'text'},{value:'reference',ref_min:1,ref_max:4}]},aspect_ratio:{type:'enum',enum:['16:9'],default:'16:9'},resolution:{type:'enum',enum:['480p'],default:'480p'},duration:{type:'enum',enum:['6','15'],required:true,default:'6'},generate_audio:{type:'bool',default:true},images:{type:'upload',max_items_by_mode:{text:0,reference:4},max_items:4}}}),value=applyModel(authored(),selected),request=creationInput(value,selected,references());
 assert.equal(value.duration,15);assert.equal(value.targetDuration,30);assert.equal(value.providerParams.mode,'reference');assert.equal(value.audio,false);assert.equal(request.settings.duration,15);assert.equal(request.settings.targetDuration,30);assert.equal(request.settings.providerParams.generate_audio,false);assert.equal(request.settings.ratio,'16:9');assert.equal(request.settings.language,'英文');assert.deepEqual(request.directorPlan,authorPlan());assert.deepEqual(request.assetIds,[id(1),id(2)]);assert.deepEqual(request.directorPlan.scenes[0].supportingAssetIds,[id(2)]);
 const narrow={...selected,paramSchema:{...selected.paramSchema,images:{...selected.paramSchema.images,max_items:1,max_items_by_mode:{text:0,reference:1}}}};assert.throws(()=>creationInput(value,narrow,references()),/参考图片|参考|最多/);assert.deepEqual(value.assetIds,[id(1),id(2)]);
});
test('原导演稿与时长不一致、丢素材绑定或残留高级样片均在报价前拒绝，不修改原稿',()=>{
 const selected=model('video',{capabilities:{...model('video').capabilities,ratios:['16:9']}}),base=applyModel(authored(),selected);
 assert.deepEqual(creationInput(base,selected,references()).directorPlan,authorPlan());
 for(const invalid of [{...base,duration:6},{...base,native:{draft:true}},{...base,assetIds:[id(1)]},{...base,assetIds:[id(1),id(2),id(3)]}])assert.throws(()=>creationInput(invalid,selected,[...references(),asset(3)]),/导演稿|绑定|高级/);
 assert.deepEqual(base.directorPlan,authorPlan());assert.deepEqual(base.assetIds,[id(1),id(2)]);
});

test('直接creationInput复用H3真实15秒请求范围，保留12图项目并按每段schema拒绝过量，不套用普通9图上限',()=>{
 const selected=model('video',{id:'ycapi-minimax-h3',protocol:'ycapi',upstreamModelId:'minimax-h3',capabilities:{...model('video').capabilities,ratios:['16:9'],durations:[6,15],maxImages:9,staged:{minSegmentDuration:4,maxSegmentDuration:15,maxTargetDuration:240}},paramSchema:{mode:{type:'enum',enum:['text','reference'],default:'text',options:[{value:'text'},{value:'reference',ref_min:1,ref_max:9}]},aspect_ratio:{type:'enum',enum:['16:9'],default:'16:9'},resolution:{type:'enum',enum:['480p'],default:'480p'},duration:{type:'enum',enum:['6','15'],required:true,default:'6'},generate_audio:{type:'bool',default:true},images:{type:'upload',max_items_by_mode:{text:0,reference:9},max_items:9}}}),images=Array.from({length:12},(_,index)=>asset(index+1)),scene=(n)=>({id:'shot-'+n,start:n*15,end:(n+1)*15,duration:15,title:'原镜头'+n,description:'原动作'+n,dialogue:'',camera:'固定原机位',prompt:'原剧情'+n,assetIds:images.slice(n*6,n*6+6).map(value=>value.id)}),plan={title:'完整12图故事',summary:'原故事不变',notes:[],scenes:[scene(0),scene(1)]},original={...authored(),directorPlan:plan,assetIds:images.map(image=>image.id),assetRoles:Object.fromEntries(images.map(image=>[image.id,'reference']))},value=applyModel(original,selected),input=creationInput(value,selected,images);
 assert.equal(input.assetIds.length,12);assert.deepEqual(input.assetIds,original.assetIds);assert.deepEqual(input.directorPlan,plan);assert.equal(input.settings.targetDuration,30);assert.equal(input.settings.duration,15);
 const oversize={...value,directorPlan:{...plan,scenes:[{...plan.scenes[0],assetIds:images.map(image=>image.id)},plan.scenes[1]]}};assert.throws(()=>creationInput(oversize,selected,images),/单段素材数量|参考图片/);assert.deepEqual(oversize.assetIds,original.assetIds);assert.deepEqual(oversize.directorPlan.scenes[0].assetIds,original.assetIds);
});
