const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const {mapWebCreationDraft}=require(path.join(build,'lib/creation-handoff.js')),creation=require(path.join(build,'lib/creation.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const web=extra=>({tool:'video',prompt:'完整跨端镜头描述',selected:[id(1)],assetRoles:{[id(1)]:'person'},roleIds:[id(2)],skill:'',director:false,autoDirector:false,counts:[2,2,1,1,0,0,0,0,0],warnings:['原始警告'],exampleId:'case-original',settings:{modelId:'old-native-model',ratio:'16:9',resolution:'1080p',imageResolution:'1k',duration:30,audio:false,format:'png',quality:'high',language:'中文',native:{durationMode:'auto',seed:123,returnLastFrame:true},providerParams:{duration:'30',aspect_ratio:'16:9',resolution:'1080p',generate_audio:false}},...extra});
test('Web整稿映射保留所有真实参数、roleIds与原始结构，保存重开不截断或换模型',()=>{
 const input=web(),mapped=mapWebCreationDraft(input);assert.deepEqual(mapped.webDraft,input);assert.deepEqual(mapped.native,input.settings.native);assert.deepEqual(mapped.providerParams,input.settings.providerParams);assert.deepEqual(mapped.roleIds,input.roleIds);assert.equal(mapped.modelId,'old-native-model');assert.equal(mapped.audio,false);assert.equal(mapped.prompt,input.prompt);
 const cache=new Map(),storage={getStorageSync:key=>cache.get(key)||'',setStorageSync:(key,value)=>cache.set(key,structuredClone(value)),removeStorageSync:key=>cache.delete(key)};creation.saveCreation(storage,'alice',mapped);const loaded=creation.loadCreation(storage,'alice','video');assert.deepEqual(loaded.webDraft,input);assert.deepEqual(loaded.native,input.settings.native);assert.deepEqual(loaded.providerParams,input.settings.providerParams);assert.deepEqual(loaded.roleIds,input.roleIds);assert.equal(creation.loadCreation(storage,'bob','video').webDraft,undefined);
});
test('Web无modelId时保留全部参数并明确要求选模型，绝不自动套用首模型',()=>{
 const input=web();delete input.settings.modelId;const mapped=mapWebCreationDraft(input);assert.equal(mapped.modelId,'');assert.equal(mapped.requireModelSelection,true);assert.deepEqual(mapped.native,input.settings.native);assert.deepEqual(mapped.providerParams,input.settings.providerParams);assert.equal(mapped.duration,30);
});
test('普通Web视频方向ID或中文名按原值映射和持久化，图片技能及编导标志仍严格分流',()=>{
 const values=new Map(),storage={getStorageSync:key=>values.get(key)||'',setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key)};
 for(const skill of ['ecommerce-spoken-selling','口播带货','Web自定义视频方向','方'.repeat(200)]){const input=web({skill}),mapped=mapWebCreationDraft(input);assert.equal(mapped.skill,skill);assert.equal(mapped.webDraft.skill,skill);creation.saveCreation(storage,'alice',mapped);assert.equal(creation.loadCreation(storage,'alice','video').skill,skill);}
 assert.throws(()=>mapWebCreationDraft(web({skill:'口播带货',director:true})),/专用入口/);
 assert.throws(()=>mapWebCreationDraft(web({tool:'image',skill:'ecommerce-spoken-selling'})),/图片技能/);
 assert.equal(creation.normalizeCreation({skill:'方'.repeat(201)},'video').skill.length,201,'损坏的本机技能不被截短成另一值，应在提交前明确拒绝');
});
test('超长/缺失/重复/超量/不支持的Web稿整体拒绝，不用normalize丢原字段',()=>{
 const input=web();for(const patch of [{prompt:'长'.repeat(16001)},{selected:[id(1),id(1)]},{selected:Array.from({length:51},(_,index)=>id(index+1))},{roleIds:Array.from({length:11},(_,index)=>id(index+1))},{settings:{...input.settings,audio:undefined}},{settings:{...input.settings,providerParams:[]}},{settings:{...input.settings,futureFlag:true}},{directorPlan:{scenes:[]}},{imagePlan:{modules:[]}},{tool:'clone'},{tool:'image',skill:'未支持技能'},{skill:'长'.repeat(201)},{skill:123}])assert.throws(()=>mapWebCreationDraft({...input,...patch}));
 assert.equal(input.prompt,'完整跨端镜头描述');assert.equal(input.settings.native.seed,123);
});

const handoff=require(path.join(build,'lib/creation-handoff.js')),director=require(path.join(build,'lib/director.js'));
const savedPlan=()=>({title:'原故事',summary:'人物甲与乙先争执再和解',audience:'原观众',storyGoal:'原创作目标',visualStyle:'原色调',continuity:'原连续场景',constraints:'只保留两个人物',audioDirections:'原环境音',audioAssetIds:[],subjects:[{id:'actor-a',title:'人物甲',description:'甲的身份保持不变',assetIds:[id(1)]}],notes:['不新增台词'],scenes:[{id:'original-shot',start:0,end:30,duration:30,title:'和解',description:'人物甲放下杯子',dialogue:'',camera:'缓慢推进',prompt:'原执行说明',assetIds:[id(1),id(2)],supportingAssetIds:[id(2)],subjectIds:['actor-a'],speaker:'人物甲',sound:'原脚步声',music:'原音乐',beat:'和解',purpose:'缓和冲突',continuityIn:'保持上一镜位置',continuityOut:'人物甲坐下'}]});
test('普通稿→超级编导→应用完整往返，剧情/主体/辅助参考/全部素材/原任务编号深复制并持久化',()=>{
 const input=web({autoDirector:true,directorPlan:savedPlan(),directorTaskId:id(60),selected:[id(1),id(2)],assetRoles:{[id(1)]:'person',[id(2)]:'reference'},roleIds:[],settings:{...web().settings,native:undefined,providerParams:undefined}}),mapped=handoff.mapWebCreationDraft(input),authoring=handoff.creationToDirectorDraft(mapped);
 assert.deepEqual(authoring.plan,savedPlan());assert.deepEqual(authoring.assetIds,input.selected);assert.equal(authoring.appliedTaskId,id(60));assert.equal(authoring.duration,30);assert.equal(authoring.confirmed,'');
 assert.throws(()=>handoff.applyDirectorCreation(mapped,authoring),/确认完整导演稿/);authoring.confirmed=JSON.stringify(authoring.plan);const applied=handoff.applyDirectorCreation(mapped,authoring);
 assert.deepEqual(applied.directorPlan,savedPlan());assert.deepEqual(applied.assetIds,input.selected);assert.equal(applied.directorTaskId,id(60));assert.equal(applied.prompt,input.prompt);assert.equal(applied.audio,false);assert.equal(applied.ratio,'16:9');
 applied.directorPlan.scenes[0].description='仅编辑副本';assert.equal(authoring.plan.scenes[0].description,'人物甲放下杯子');assert.equal(mapped.directorPlan.scenes[0].description,'人物甲放下杯子');
 const cache=new Map(),native={getStorageSync:key=>cache.get(key),setStorageSync:(key,value)=>cache.set(key,structuredClone(value)),removeStorageSync:key=>cache.delete(key)};creation.saveCreation(native,'alice',mapped);assert.deepEqual(creation.loadCreation(native,'alice','video').directorPlan,savedPlan());assert.equal(creation.loadCreation(native,'alice','video').directorTaskId,id(60));assert.equal(creation.loadCreation(native,'bob','video').directorPlan,undefined);
});
test('分段导演稿往返区分作者30秒和单段15秒，模型字段及原始跨端高级设置不静默删',()=>{
 const base=handoff.mapWebCreationDraft(web({autoDirector:true,directorPlan:savedPlan(),directorTaskId:id(60),selected:[id(1),id(2)],assetRoles:{[id(1)]:'person',[id(2)]:'reference'},roleIds:[],settings:{...web().settings,duration:15,targetDuration:30}}));
 const authoring=handoff.creationToDirectorDraft(base);assert.equal(authoring.duration,30);assert.equal(authoring.generationDuration,15);authoring.confirmed=JSON.stringify(authoring.plan);const applied=handoff.applyDirectorCreation(base,authoring);assert.equal(applied.duration,15);assert.equal(applied.targetDuration,30);assert.deepEqual(applied.native,base.native);assert.deepEqual(applied.directorPlan,base.directorPlan);assert.deepEqual(handoff.creationToDirectorDraft(applied).plan,base.directorPlan);assert.equal(handoff.creationToDirectorDraft(applied).duration,30);
});
