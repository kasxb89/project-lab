const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const lib=require(path.join(build,'lib/model-parameters.js')),creation=require(path.join(build,'lib/creation.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const model=(extra={})=>({id:'ark-video',name:'真实能力测试模型',kind:'video',provider:'fixture',protocol:'ark-videos',executionMode:'live',configured:true,capabilities:{ratios:['9:16','16:9','1:1'],resolutions:['480p','1080p'],durations:[4,6,10,30,60],maxImages:9,maxVideos:3,maxAudio:3,maxGenerationDuration:30,maxReferenceDuration:15,audioControl:true,advanced:{automaticDuration:true,taskTypes:['reference','auto','edit','extend'],draft:true,draftResolution:'480p',draftFinalResolution:'1080p',outputFormats:['mp4','mov'],seed:{min:-1,max:2147483647},promptExtend:true,returnLastFrame:true,watermark:true,webSearch:true,priority:{min:0,max:10},executionExpiresAfter:{min:60,max:86400}}},...extra});
const asset=(n,extra={})=>({id:id(n),name:'真实素材'+n,kind:'reference',mime:'video/mp4',duration:5,width:640,height:360,fps:24,size:2000,url:'/api/assets/'+id(n)+'/file',createdAt:'2026-10-27',...extra});
const draft=(selected=model(),extra={})=>({...creation.applyModel(creation.blankCreation(selected.kind),selected),prompt:'保留具体镜头和产品描述',...extra});
const draftTask=(selected=model(),extra={})=>({id:id(10),tool:'video',prompt:'原样片内容',assetIds:[id(1)],settings:{modelId:selected.id,ratio:'16:9',resolution:'480p',audio:false,duration:6,native:{draft:true}},metadata:{native:{draft:true,createdAt:Math.floor(Date.now()/1000)-20}},mode:'live',status:'succeeded',outputs:[asset(11,{taskId:id(10)})],createdAt:new Date().toISOString(),...extra});
const schemaModel=()=>model({id:'ycapi-dynamic',protocol:'ycapi',paramSchema:{
 mode:{type:'enum',enum:['text','frames'],default:'text'},quality:{type:'enum',enum:['standard','fast'],default:'standard'},resolution:{type:'enum',enum:['480p','1080p'],default:'1080p',enum_values_by_quality:{fast:['480p'],standard:['480p','1080p']}},
 aspect_ratio:{type:'enum',enum:['9:16','16:9'],default:'16:9',available_when:{mode:['text']}},duration:{type:'enum',enum:['4','6'],required:true,default:'6'},generate_audio:{type:'bool',default:true},count:{type:'int',min:1,max:3,default:1},
 flags:{type:'multi_enum',enum:[0,1,true],max_items:2,default:[]},seed:{type:'int',min:0,max:1000},negative_prompt:{type:'string',max_length:80},fixed:{type:'bool',always_on:true,default:true},
 images:{type:'upload',max_items:0,max_items_by_mode:{text:0,frames:2},accept_formats:['png']},api_key:{type:'string',default:'NEVER_RENDER'},
},paramLinkages:[{control_param:'mode',control_value:'frames',action:'require',affected_param:'images'}]});
function memory(){const map=new Map();return {getStorageSync:key=>map.has(key)?map.get(key):'',setStorageSync:(key,value)=>map.set(key,structuredClone(value)),removeStorageSync:key=>map.delete(key)};}
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const quote=extra=>({enabled:true,chargeable:true,credits:30,availableCredits:100,sufficientBalance:true,fingerprint:'a'.repeat(64),...extra});
const event=(key,value)=>({currentTarget:{dataset:{key}},detail:{value}});

test('schema控件使用实际枚举类型、条件与多选，敏感字段及媒体地址不成为前端参数',()=>{
 const selected=schemaModel();let value=draft(selected);assert.equal(value.providerParams.duration,'6');assert.equal(typeof value.duration,'number');
 assert.equal(lib.parameterFields(selected,value).some(field=>field.key==='api_key'||field.key==='images'),false);
 value=lib.updateParameter(value,selected,'flags',[0,true]);assert.deepEqual(creation.creationInput(value,selected,[]).settings.providerParams.flags,[0,true]);
 assert.throws(()=>creation.creationInput({...value,providerParams:{...value.providerParams,flags:[0,true,1]}},selected,[]),/不符合/);
 value=lib.updateParameter(value,selected,'quality','fast');assert.equal(value.resolution,'480p','初始480p合法选择保留');
 value=lib.updateParameter(value,selected,'resolution','1080p');assert.equal(value.resolution,'1080p');assert(lib.parameterErrors(selected,value).some(message=>message.includes('清晰度')));
 const original=value.providerParams.aspect_ratio;value=lib.updateParameter(value,selected,'mode','frames');assert.equal(lib.parameterFields(selected,value).some(field=>field.key==='aspect_ratio'),false);assert.equal(value.providerParams.aspect_ratio,undefined);
 value=creation.applyModel(value,selected);assert.equal(original!==undefined,true);assert.equal(value.providerParams.aspect_ratio,undefined);assert.equal(lib.materialRequirements(selected,value)[0].minItems,1);
 assert.throws(()=>creation.creationInput(value,selected,[]),/参考图片/);const image=asset(2,{kind:'product',mime:'image/png',duration:undefined});assert.equal(creation.creationInput({...value,assetIds:[image.id]},selected,[image]).settings.providerParams.mode,'frames');
});

test('动态linkage/选项条件/always_on和未知类型失败封闭，显式应用才重置失效字段',()=>{
 const selected=schemaModel();selected.paramSchema.style={type:'enum',enum:['safe','high'],default:'safe',options:[{value:'high',available_when:{quality:'standard'}}]};selected.paramLinkages.push({control_param:'quality',control_value:'fast',action:'hide',affected_param:'style',affected_values:['high'],reason:'快速档不支持高档风格'});
 let value=draft(selected);value=lib.updateParameter(value,selected,'style','high');value=lib.updateParameter(value,selected,'quality','fast');assert.equal(value.providerParams.style,'high');assert(lib.parameterErrors(selected,value).some(message=>message.includes('快速档')));
 const applied=creation.applyModel(value,selected);assert.equal(applied.providerParams.style,'safe');assert.equal(applied.providerParams.fixed,true);
 assert.throws(()=>creation.creationInput({...applied,providerParams:{...applied.providerParams,fixed:false}},selected,[]),/不符合/);
 const unsupported={...selected,paramSchema:{...selected.paramSchema,future:{type:'new_complex_type',required:true}}};assert(lib.parameterErrors(unsupported,applied).some(message=>message.includes('暂不支持')));
 const invalid=lib.updateParameter(applied,selected,'duration',undefined),native=memory();creation.saveCreation(native,'alice',invalid);assert.throws(()=>creation.creationInput(creation.loadCreation(native,'alice','video'),selected,[]),/不符合/);
  assert.throws(()=>creation.creationInput({...applied,duration:10},selected,[]),/冲突/);
});

test('普通video原生auto/edit/extend保持实际语义和最高预占，支持参数严格按当前能力',()=>{
 const selected=model(),source=asset(1);let value=draft(selected,{native:{durationMode:'auto',seed:-1,outputFormat:'mov',promptExtend:true,returnLastFrame:true,watermark:false,webSearch:false,priority:3,executionExpiresAfter:600}});
 const input=creation.creationInput(value,selected,[]);assert.equal(input.tool,'video');assert.equal(input.settings.duration,30);assert.equal(input.settings.native.durationMode,'auto');assert.equal(input.settings.native.outputFormat,'mov');assert.equal(input.settings.providerParams.duration,undefined);
 value={...value,ratio:'adaptive',assetIds:[source.id],native:{taskType:'edit'}};const edit=creation.creationInput(value,selected,[source]);assert.equal(edit.settings.native.durationMode,'auto');assert.equal(edit.settings.ratio,'adaptive');assert.equal(edit.settings.duration,30);
 assert.throws(()=>creation.creationInput({...value,assetIds:[]},selected,[source]),/真实参考视频/);assert.throws(()=>creation.creationInput({...value,ratio:'9:16'},selected,[source]),/adaptive/);
 assert.throws(()=>creation.creationInput({...value,native:{taskType:'extend'},duration:60},selected,[source]),/单次/);
 for(const native of [{seed:1.1},{priority:11},{executionExpiresAfter:10},{extra:true},{watermark:'yes'},{draftSourceTaskId:''}])assert.throws(()=>creation.creationInput(draft(selected,{native}),selected,[]));
 const unsupported=model({protocol:'openai-videos'});assert.throws(()=>creation.creationInput(draft(unsupported,{native:{durationMode:'auto'}}),unsupported,[]),/普通视频/);
});

test('原生参考维持9图3视频3音频与真实时长、音频不能单独参考，原高级字段按owner/base保存',()=>{
 const selected=model(),value=draft(selected);assert.throws(()=>creation.creationInput({...value,assetIds:[id(1)]},selected,[asset(1,{duration:undefined})]),/核验真实时长/);
 assert.throws(()=>creation.creationInput({...value,assetIds:[id(1),id(2)]},selected,[asset(1,{duration:10}),asset(2,{duration:10})]),/总时长/);
 const audio=asset(1,{kind:'audio',mime:'audio/wav'});assert.throws(()=>creation.creationInput({...value,assetIds:[audio.id]},selected,[audio]),/同时选择/);
 const images=Array.from({length:10},(_,index)=>asset(index+1,{kind:'product',mime:'image/png',duration:undefined}));assert.throws(()=>creation.creationInput({...value,assetIds:images.map(asset=>asset.id)},selected,images),/最多支持|最多9/);
 const cache=memory(),original={...value,native:{durationMode:'auto',seed:123,returnLastFrame:true},providerParams:{...value.providerParams,custom_invalid:'retain'}};creation.saveCreation(cache,'alice',original);const restored=creation.loadCreation(cache,'alice','video');assert.deepEqual(restored.native,original.native);assert.equal(restored.providerParams.custom_invalid,'retain');assert.equal(creation.loadCreation(cache,'bob','video').native,undefined);assert.throws(()=>creation.creationInput(restored,selected,[]),/不适用/);
});

test('样片升级只接受当前账号可见的七天内同模型真实成功样片，保留原ratio/audio',()=>{
 const selected=model(),source=draftTask(selected),ownOutput=source.outputs[0],value=draft(selected,{prompt:'',ratio:'16:9',resolution:'1080p',audio:false,native:{draftSourceTaskId:source.id,durationMode:'auto'}});
 const input=creation.creationInput(value,selected,[ownOutput],[source]);assert.equal(input.settings.native.draftSourceTaskId,source.id);assert.equal(input.settings.duration,30);assert.equal(input.assetIds.length,0);
 for(const candidate of [{...source,mode:'mock'},{...source,tool:'clone'},{...source,settings:{...source.settings,modelId:'other'}},{...source,metadata:{native:{draft:true,createdAt:Math.floor(Date.now()/1000)-7*86400}}},{...source,metadata:{native:{draft:false,createdAt:Math.floor(Date.now()/1000)}}}])assert.throws(()=>creation.creationInput(value,selected,[ownOutput],[candidate]),/真实成功样片/);
 assert.throws(()=>creation.creationInput(value,selected,[{...ownOutput,taskId:id(99)}],[source]),/真实成功样片/);assert.throws(()=>creation.creationInput({...value,audio:true},selected,[ownOutput],[source]),/原样片比例和声音/);assert.throws(()=>creation.creationInput({...value,assetIds:[ownOutput.id]},selected,[ownOutput],[source]),/复用原素材/);
});

function pageFixture(t,{selected=model(),assets=[],tasks=[],roles=[],...overrides}={}){
 const native={...memory()},calls={quote:[],generate:[],task:[],navigate:[],modals:[]};let owner='alice',listener,definition;
 Object.assign(native,{showModal:options=>{calls.modals.push(options);options.success({confirm:true,cancel:false});},navigateTo:options=>calls.navigate.push(options.url),switchTab:()=>{}});
 const api={request:async route=>route==='/api/records/role'?roles:roles.find(role=>role.id===route.split('/').at(-1)),models:async()=>({images:selected.kind==='image'?[selected]:[],videos:selected.kind==='video'?[selected]:[]}),assets:async()=>assets,tasks:async()=>tasks,task:async value=>{calls.task.push(value);return tasks.find(task=>task.id===value);},quote:async input=>{calls.quote.push(input);return quote();},generate:async input=>{calls.generate.push(input);return {id:id(20),tool:'video',status:'queued',outputs:[],mode:'live'};},...overrides};
 const snapshot=()=>({ownerId:owner,authenticated:!!owner,initialized:true,checking:false}),auth={snapshot,subscribe:fn=>{listener=fn;fn(snapshot());return()=>{};}};
 vm.runInNewContext(fs.readFileSync(path.join(build,'pages/create/create.js'),'utf8'),{exports:{},Page:value=>{definition=value;},wx:native,require:name=>{if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};if(name.endsWith('/config'))return {config:{apiBaseUrl:'https://creation.test'}};if(name.endsWith('/director'))return require(path.join(build,'lib/director.js'));if(name.endsWith('/roles'))return require(path.join(build,'lib/roles.js'));if(name.endsWith('/example-transfer'))return require(path.join(build,'lib/example-transfer.js'));if(name.endsWith('/creation-handoff'))return require(path.join(build,'lib/creation-handoff.js'));if(name.endsWith('/creation'))return creation;if(name.endsWith('/model-parameters'))return lib;if(name.endsWith('/asset-selection'))return require(path.join(build,'lib/asset-selection.js'));throw Error('Unexpected '+name);},Date,Error,Math});
 const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};page.onLoad({tool:'video'});page.visible=true;t.after(()=>page.onUnload());return {page,api,native,calls,setOwner:value=>{owner=value;listener(snapshot());}};
}

test('真实Page：edit/extend显式选择就切adaptive；480p选择真实样片切1080p与原ratio/audio且不自动POST',async t=>{
 const selected=model(),source=asset(1),sample=draftTask(selected),env=pageFixture(t,{selected,assets:[source,...sample.outputs],tasks:[sample]});await env.page.load();env.page.changePrompt({detail:{value:'主体转身'}});env.page.change({assetIds:[source.id]});
 env.page.changeNativeTask({detail:{value:'2'}});assert.equal(env.page.data.draft.native.taskType,'edit');assert.equal(env.page.data.draft.ratio,'adaptive');assert.equal(env.page.data.draft.native.durationMode,'auto');assert.equal(env.page.data.unavailable,false);
 env.page.changeNativeTask({detail:{value:'3'}});assert.equal(env.page.data.draft.ratio,'adaptive');assert.equal(env.page.data.draft.native.taskType,'extend');
 env.page.resetNative();assert.equal(env.page.data.draft.resolution,'480p');await env.page.chooseDraft({detail:{value:'1'}});assert.equal(env.page.data.draft.resolution,'1080p');assert.equal(env.page.data.draft.ratio,'16:9');assert.equal(env.page.data.draft.audio,false);assert.deepEqual(Array.from(env.page.data.draft.assetIds),[]);assert.equal(env.calls.generate.length,0);assert.equal(env.calls.quote.length,0);assert.equal(env.page.data.unavailable,false);
 await env.page.submit();assert.equal(env.calls.generate.length,1);assert.equal(env.calls.generate[0].settings.native.draftSourceTaskId,sample.id);assert.equal(env.calls.task.length,2,'选择和提交前各读真实原任务一次');assert.match(env.calls.modals.at(-1).content,/最多预占30秒/);
 const cleared=pageFixture(t);await cleared.page.load();cleared.page.changePrompt({detail:{value:'主体缓慢走动'}});for(const key of ['seed','priority','executionExpiresAfter']){cleared.page.changeNativeNumber(event(key,key==='executionExpiresAfter'?'600':'1'));assert.equal(cleared.page.data.draft.native[key],key==='executionExpiresAfter'?600:1);cleared.page.changeNativeNumber(event(key,''));assert.equal(cleared.page.data.draft.native,undefined);assert.equal(cleared.page.data.unavailable,false);}await cleared.page.submit();assert.equal(cleared.calls.generate.length,1);assert.equal(cleared.calls.generate[0].settings.native,undefined);
});

test('真实Page：schema类型不丢失；失效/跨模型参数和隐藏/切号迟到都在quote前拒绝',async t=>{
 const selected=schemaModel(),env=pageFixture(t,{selected});await env.page.load();env.page.changePrompt({detail:{value:'生成具体产品镜头'}});env.page.changeParameter(event('flags',['0','2']));assert.deepEqual(Array.from(env.page.data.draft.providerParams.flags),[0,true]);env.page.changeParameter(event('seed','19'));assert.equal(env.page.data.draft.providerParams.seed,19);env.page.changeParameter(event('generate_audio',false));assert.equal(env.page.data.draft.providerParams.generate_audio,false);
 env.page.changeParameter(event('resolution','1'));env.page.changeParameter(event('quality','1'));assert.equal(env.page.data.draft.resolution,'1080p');await env.page.submit();assert.equal(env.calls.quote.length,0);assert.match(env.page.data.error,/清晰度/);env.page.reselectParameters();assert.equal(env.page.data.draft.resolution,'480p');
 const other={...selected,id:'ycapi-other'};env.page.catalog.videos.push(other);env.page.update(env.page.data.draft);env.page.changeModel({detail:{value:'1'}});assert.equal(env.page.data.draft.providerParams.seed,19);assert.equal(env.page.data.unavailable,true);await env.page.submit();assert.equal(env.calls.quote.length,0);
 const pending=gate(),sample=draftTask(),hidden=pageFixture(t,{assets:sample.outputs,tasks:[sample],task:()=>pending.promise});await hidden.page.load();const choosing=hidden.page.chooseDraft({detail:{value:'1'}});hidden.page.onHide();pending.resolve(sample);await choosing;assert.equal(hidden.page.data.draft.native,undefined);assert.equal(hidden.calls.generate.length,0);
 const wait=gate(),changed=pageFixture(t,{quote:()=>wait.promise});await changed.page.load();changed.page.changePrompt({detail:{value:'镜头缓慢向前'}});const submitting=changed.page.submit();changed.setOwner('bob');wait.resolve(quote());await submitting;assert.equal(changed.calls.generate.length,0);assert.equal(changed.page.data.draft.native,undefined);assert.equal(changed.page.data.draft.prompt,'');
});

test('真实目录参数和后台YCAPI校验保持同一语义，无真实外部调用',async()=>{
 const {pathToFileURL}=require('node:url');const [{createYcapiCatalog},{validateYcapiSettings}]=await Promise.all([import(pathToFileURL(path.resolve(__dirname,'../../server/ycapi-catalog.mjs')).href),import(pathToFileURL(path.resolve(__dirname,'../../shared/ycapi-parameters.mjs')).href)]);
 const catalog=createYcapiCatalog({config:{ycapi:{apiKey:'isolated-test-only'}}});
 for(const modelId of ['ycapi-gpt-image-2','ycapi-minimax-h3','ycapi-viduq3']){const selected=catalog.get(modelId);let value=draft(selected);if(lib.parameterErrors(selected,value).length){value=creation.applyModel(value,selected);}const materials=lib.materialRequirements(selected,value).flatMap((field,index)=>Array.from({length:field.minItems},(_,offset)=>asset(100+index*10+offset,{mime:field.mediaType==='image'?'image/png':field.mediaType==='audio'?'audio/wav':'video/mp4',kind:field.mediaType==='audio'?'audio':'reference',width:1024,height:1024,duration:Math.max(2,field.min_duration_sec||2),fps:30})));const input=creation.creationInput({...value,assetIds:materials.map(asset=>asset.id)},selected,materials);const checked=validateYcapiSettings({...input.settings,prompt:input.prompt},selected,{assets:materials,assetRoles:input.assetRoles});assert.deepEqual(checked.providerParams,input.settings.providerParams);}
});

test('真实H3短片改时长同步target，Veo/Grok切extend只清隐藏项，和共享Web一致',async()=>{
 const {pathToFileURL}=require('node:url'),[{createYcapiCatalog},web]=await Promise.all([import(pathToFileURL(path.resolve(__dirname,'../../server/ycapi-catalog.mjs')).href),import(pathToFileURL(path.resolve(__dirname,'../../shared/model-parameter-settings.mjs')).href)]),catalog=createYcapiCatalog({config:{ycapi:{apiKey:'isolated-test-only'}}});
 const h3=catalog.get('ycapi-minimax-h3');let value=lib.updateParameter(draft(h3),h3,'mode','text-to-video');assert.equal(value.duration,6);assert.equal(value.targetDuration,6);const option=lib.parameterFields(h3,value).find(field=>field.key==='duration').options.find(option=>Number(option.value)===10).value;value=lib.updateParameter(value,h3,'duration',option);assert.equal(value.duration,10);assert.equal(value.targetDuration,10);assert.equal(creation.creationInput(value,h3,[]).settings.targetDuration,10);
 for(const modelId of ['ycapi-veo-4-omni','ycapi-grok-imagine-video']){const selected=catalog.get(modelId),initial=draft(selected),actual=lib.updateParameter(initial,selected,'mode','extend'),expected=web.updateModelParameter(initial,selected,'mode','extend');for(const key of ['aspect_ratio','resolution','duration'])assert.equal(expected.providerParams[key]===undefined?actual.providerParams[key]===undefined:lib.parameterEqual(actual.providerParams[key],expected.providerParams[key]),true,modelId+' '+key);assert.equal(lib.parameterErrors(selected,actual).some(message=>message.includes('不可用')),false);}
});

const role=(extra={})=>({id:id(30),type:'role',title:'真实授权角色',archived:false,createdAt:'',updatedAt:'',data:{authorized:true,imageIds:[id(1),id(2),null],audioId:id(3),sourceVideoId:id(4)},...extra});
const roleAssets=()=>[asset(1,{kind:'person',mime:'image/png',duration:undefined}),asset(2,{kind:'person',mime:'image/png',duration:undefined}),asset(3,{kind:'audio',mime:'audio/wav'}),asset(4)];
test('真实角色绑定带入完整图片及roleIds，不将person用途伪装成身份或附带录音/审核视频',()=>{
 const selected=model(),images=roleAssets(),value=creation.bindCreationRole(draft(selected),role(),images,selected),input=creation.creationInput(value,selected,images,[],[role()]);assert.deepEqual(input.roleIds,[id(30)]);assert.deepEqual(input.assetIds,[id(1),id(2)]);assert.equal(input.assetRoles[id(1)],'person');assert.equal(input.assetIds.includes(id(3)),false);assert.equal(input.assetIds.includes(id(4)),false);
 assert.throws(()=>creation.creationInput({...value,assetIds:[id(1)]},selected,images,[],[role()]),/图片或用途/);assert.throws(()=>creation.creationInput(value,selected,images,[],[role({data:{...role().data,authorized:false}})]),/授权/);assert.throws(()=>creation.bindCreationRole(value,role({data:{...role().data,imageIds:[id(1),id(1)]}}),images,selected),/角色图片/);
 const plain=creation.creationInput({...draft(selected),assetIds:[id(1)],assetRoles:{[id(1)]:'person'}},selected,images);assert.equal(plain.roleIds,undefined);
});

test('真实Page角色选择和报价前重读原档案；撤销授权/部分图片缺失/迟到换号均零quote',async t=>{
 const selected=model(),images=roleAssets(),env=pageFixture(t,{selected,assets:images,roles:[role()]});await env.page.load();env.page.changePrompt({detail:{value:'角色转身看向镜头'}});await env.page.chooseRole({detail:{value:'1'}});assert.deepEqual(Array.from(env.page.data.draft.roleIds),[id(30)]);assert.deepEqual(Array.from(env.page.data.draft.assetIds),[id(1),id(2)]);assert.equal(env.calls.quote.length,0);await env.page.submit();assert.deepEqual(env.calls.generate[0].roleIds,[id(30)]);
 const revoked=pageFixture(t,{selected,assets:images,roles:[role()]});await revoked.page.load();revoked.page.changePrompt({detail:{value:'角色走入场景'}});await revoked.page.chooseRole({detail:{value:'1'}});revoked.api.request=async()=>role({data:{...role().data,authorized:false}});await revoked.page.submit();assert.equal(revoked.calls.quote.length,0);assert.match(revoked.page.data.error,/授权/);
 const removed=pageFixture(t,{selected,assets:images,roles:[role()]});await removed.page.load();await removed.page.chooseRole({detail:{value:'1'}});removed.page.removeMaterial({currentTarget:{dataset:{id:id(1)}}});assert.deepEqual(Array.from(removed.page.data.draft.roleIds),[]);
 const pending=gate(),changed=pageFixture(t,{selected,assets:images,roles:[role()]});await changed.page.load();changed.api.request=()=>pending.promise;const selecting=changed.page.chooseRole({detail:{value:'1'}});changed.setOwner('bob');pending.resolve(role());await selecting;assert.equal(changed.page.data.draft.roleIds,undefined);assert.equal(changed.calls.quote.length,0);
});

function transferRecord(data){return {id:id(60),type:'draft',title:'完整交接稿',archived:false,createdAt:'',updatedAt:'',data};}
const webInput=(extra={})=>({tool:'video',prompt:'案例中的完整视频描述',selected:[],assetRoles:{},roleIds:[],skill:'',settings:{ratio:'21:9',resolution:'4K',imageResolution:'1k',duration:240,audio:true,format:'png',quality:'high',language:'中文',native:{durationMode:'auto',seed:19},providerParams:{resolution:'4K',duration:240}},...extra});
test('真实Page跨端完整交接零POST，无模型保留旧参数；原unknown锁保留，明确新操作仍用交接稿',async t=>{
 const env=pageFixture(t),data=webInput();await assert.rejects(creation.submitCreation(env.native,'alice',{tool:'video',prompt:'原操作',assetIds:[],settings:{}},async()=>{throw Error('lost original');}));env.page.exampleTransfers.prepare('alice',transferRecord(data),['复制后的原始提示']);await env.page.load();assert.equal(env.page.data.draft.modelId,'');assert.equal(env.page.data.draft.duration,240);assert.equal(env.page.data.draft.resolution,'4K');assert.equal(env.page.data.draft.native.seed,19);assert.deepEqual(env.page.data.draft.webDraft,data);assert.equal(env.page.data.submissionState,'unknown');assert.match(env.page.data.notice,/原提交操作/);assert.equal(env.page.exampleTransfers.read('alice'),undefined);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.generate.length,0);
 await env.page.newCreation();assert.equal(env.page.data.submissionState,'');assert.equal(env.page.data.draft.prompt,data.prompt);assert.equal(env.page.data.draft.duration,240);await env.page.submit();assert.equal(env.calls.quote.length,0);
 env.page.changeModel({detail:{value:'0'}});assert.equal(env.page.data.draft.native.seed,19);assert.equal(env.page.data.unavailable,true);env.page.reselectParameters();assert.equal(env.page.data.draft.native,undefined);assert.equal(env.page.data.draft.requireModelSelection,undefined);assert.equal(env.calls.generate.length,0);
});

test('真实Page交接异常/超长/落盘失败保留原草稿与raw transfer，owner或nonce不可串用',async t=>{
 for(const fail of ['overlong','storage']){const env=pageFixture(t),original=draft(model(),{prompt:'原草稿不能丢'});creation.saveCreation(env.native,'alice',original);const incoming=webInput({prompt:fail==='overlong'?'长'.repeat(16001):'新交接内容'}),transfer=env.page.exampleTransfers.prepare('alice',transferRecord(incoming),[]);if(fail==='storage'){const write=env.native.setStorageSync;env.native.setStorageSync=(key,value)=>{if(key.includes(':draft:'))throw Error('disk full');write(key,value);};}await env.page.load();assert.equal(creation.loadCreation(env.native,'alice','video').prompt,original.prompt);assert.equal(env.page.exampleTransfers.read('alice').nonce,transfer.nonce);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.generate.length,0);}
 const isolated=pageFixture(t);isolated.page.exampleTransfers.prepare('bob',transferRecord(webInput()),[]);await isolated.page.load();assert.equal(isolated.page.data.draft.webDraft,undefined);assert.equal(isolated.page.exampleTransfers.read('bob').record.data.prompt,'案例中的完整视频描述');
 const replay=pageFixture(t),prepared=replay.page.exampleTransfers.prepare('alice',transferRecord(webInput()),[]),remove=replay.native.removeStorageSync;replay.native.removeStorageSync=()=>{throw Error('clear failed');};await replay.page.load();assert.equal(creation.loadCreation(replay.native,'alice','video').webTransferNonce,prepared.nonce);replay.page.changePrompt({detail:{value:'接收后手工编辑的内容'}});replay.native.removeStorageSync=remove;await replay.page.load();assert.equal(replay.page.data.draft.prompt,'接收后手工编辑的内容');assert.equal(replay.page.exampleTransfers.read('alice'),undefined);
});

test('真实Page普通视频保留交接的策略ID或中文名，报价及生成原样发送且不进入编导',async t=>{
 const selected=model(),settings={modelId:selected.id,ratio:'9:16',resolution:'480p',imageResolution:'1k',duration:6,audio:true,format:'png',quality:'high',language:'中文'};
 for(const skill of ['ecommerce-spoken-selling','口播带货']){
  const env=pageFixture(t,{selected}),data=webInput({skill,director:false,autoDirector:false,settings});env.page.exampleTransfers.prepare('alice',transferRecord(data),[]);await env.page.load();
  assert.equal(env.page.data.draft.skill,skill);assert.equal(env.page.data.videoSkillLabel,skill);assert.equal(env.page.data.videoSkills.length,19);assert.equal(env.page.data.videoSkillIndex,1);assert.equal(creation.loadCreation(env.native,'alice','video').skill,skill);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.generate.length,0);
  await env.page.submit();assert.equal(env.calls.quote[0].skill,skill);assert.equal(env.calls.generate[0].skill,skill);assert.equal(env.calls.generate[0].tool,'video');assert.equal(env.calls.generate[0].directorPlan,undefined);assert.equal(env.calls.generate.length,1);
 }
 const custom=pageFixture(t,{selected}),data=webInput({skill:'旧稿原始视频方向',settings});custom.page.exampleTransfers.prepare('alice',transferRecord(data),[]);await custom.page.load();assert.equal(custom.page.data.videoSkillLabel,'旧稿原始视频方向');assert.equal(custom.page.data.videoSkillIndex,0);assert.equal(custom.page.data.draft.skill,'旧稿原始视频方向');
 custom.page.changeSkill({detail:{value:'2'}});assert.equal(custom.page.data.draft.skill,'ecommerce-promotion-conversion');custom.page.changeSkill({detail:{value:'0'}});assert.equal(custom.page.data.draft.skill,'');await custom.page.submit();assert.equal(custom.calls.generate[0].tool,'video');assert.equal(custom.calls.generate[0].directorPlan,undefined);
 const tooLong={...draft(selected),skill:'方'.repeat(201)};assert.throws(()=>creation.creationInput(tooLong,selected,[]),/200字/);
});
