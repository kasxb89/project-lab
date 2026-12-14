const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const {WorkbenchApi,WorkbenchStore,newWorkProject,workPayload,workFrameSource,validateWorkInputs,validateWorkTimeline,splitWorkScene,moveWorkScene,mergeWorkScene,reflowWorkScenes,workQuoteText}=require(path.join(build,'lib/workbench.js'));
const {writeAssetSelection}=require(path.join(build,'lib/asset-selection.js'));
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const storage=()=>{const values=new Map();return{getStorageSync:k=>values.get(k),setStorageSync:(k,v)=>values.set(k,v),removeStorageSync:k=>values.delete(k),values};};
const scene=(n,start,end)=>({id:'scene-'+n,start,end,title:'镜头'+n,description:'真实画面',dialogue:n===1?'完整台词':'',camera:'固定镜头',replacementPrompt:'替换商品',sourceStart:start*2,sourceEnd:end*2,assetIds:[]});
function project(){return{...newWorkProject(),id:id(2),referenceId:id(1),settings:{...newWorkProject().settings,duration:4},status:'review',analysis:{summary:'实际分析',scenes:[scene(1,0,2),scene(2,2,4)],notes:['保留备注'],mode:'live',analysisModel:'model-snapshot'}};}
const asset={id:id(1),name:'参考视频',kind:'reference',mime:'video/mp4',url:'/api/assets/'+id(1)+'/file',duration:8,size:100,createdAt:''};
const quote=()=>({enabled:false,chargeable:false,credits:0,availableCredits:100,sufficientBalance:true,fingerprint:'a'.repeat(64),confirmationFingerprint:'b'.repeat(64),requiresNewSubmissions:false,mode:'mock',projectId:id(2)});

test('工作台重排/拆合镜保留真实来源与完整对白，重新分配只改变成片时间线',()=>{
 const original=project(),split=splitWorkScene(original.analysis.scenes,0);
 assert.equal(split[0].dialogue,'完整台词');assert.equal(split[1].dialogue,'');assert.equal(split[0].sourceEnd,2);assert.equal(split[1].sourceStart,2);
 const reordered=moveWorkScene(original.analysis.scenes,0,1);
 assert.equal(reordered[0].id,'scene-2');assert.equal(reordered[0].start,0);assert.equal(reordered[0].sourceStart,4);assert.equal(reordered[0].sourceEnd,8);
 const merged=mergeWorkScene(split,0);assert.equal(merged[0].dialogue,'完整台词');assert.equal(merged[0].start,0);assert.equal(merged[0].end,2);
 const scaled=reflowWorkScenes(original.analysis.scenes,8);assert.equal(scaled[1].end,8);assert.equal(scaled[1].sourceEnd,8);
 assert.deepEqual(original.analysis.scenes.map(s=>s.end),[2,4]);
});
test('工作台生成前拒绝缺参考、归档/虚拟关键帧、时间空隙及未选逐镜素材',()=>{
 const value=project();validateWorkInputs(value,[asset]);validateWorkTimeline(value);
 assert.throws(()=>validateWorkInputs(value,[{...asset,archived:true}]),/参考视频/);
 assert.throws(()=>validateWorkInputs({...value,frameIds:[id(3)]},[asset,{...asset,id:id(3),kind:'frame',mime:'image/png'}]),/真实时间戳/);
 const frame={...asset,id:id(3),kind:'frame',mime:'image/png',timestamp:1,processing:{tool:'frames',sourceAssetIds:[id(99)]}};
 assert.equal(workFrameSource(frame,id(1)),'other');assert.throws(()=>validateWorkInputs({...value,frameIds:[id(3)]},[asset,frame]),/另一段视频/);
 assert.equal(workFrameSource({...frame,processing:undefined},id(1)),'unknown');
 const gap=structuredClone(value);gap.analysis.scenes[1].start=2.1;assert.throws(()=>validateWorkTimeline(gap),/连续/);
 const foreign=structuredClone(value);foreign.analysis.scenes[0].assetIds=[id(99)];assert.throws(()=>validateWorkTimeline(foreign),/本项目/);
 const payload=workPayload({...value,result:{videoUrl:'fake'},sceneOutputs:{fake:{videoUrl:'fake'}}});
 assert.equal(payload.result,undefined);assert.equal(payload.sceneOutputs,undefined);assert.equal(payload.analysis.analysisModel,'model-snapshot');
});
test('高级工作台使用自己的报价与复合确认，重试恢复不会使用普通clone报价',async()=>{
 const calls=[],api=new WorkbenchApi({request:(route,options)=>{calls.push({route,options});return Promise.resolve({id:id(3)});}});
 await api.quote(id(2),'generation',{phase:'images',sceneId:'scene-1'});
 await api.start(id(2),'generation',quote(),{phase:'images',sceneId:'scene-1'});
 await api.action(id(3),'resume',{...quote(),requiresNewSubmissions:true});
 assert.equal(calls[0].route,'/api/projects/'+id(2)+'/quote');
 assert.deepEqual(calls[1].options.body,{phase:'images',sceneId:'scene-1',quoteFingerprint:'a'.repeat(64),confirmationFingerprint:'b'.repeat(64)});
 assert.equal(calls[2].options.body.allowNewSubmissions,true);assert.equal(calls.some(call=>call.route.includes('/creative/')),false);
 assert.throws(()=>workQuoteText({...quote(),confirmationFingerprint:''}),/报价/);
 assert.throws(()=>workQuoteText({...quote(),enabled:true,chargeable:true,sufficientBalance:false}),/积分不足/);
});
test('分镜草稿及未知操作按后台账号隔离，落盘失败不POST，超预算保留旧稿',async()=>{
 const memory=storage(),a=new WorkbenchStore(memory,'https://a.example'),b=new WorkbenchStore(memory,'https://b.example');a.save('user_a',project());
 assert.equal(a.draft('user_b'),undefined);assert.equal(b.draft('user_a'),undefined);
 assert.throws(()=>a.save('user_a',{...project(),instruction:'字'.repeat(240001)}),/原草稿/);assert.equal(a.draft('user_a').instruction,'');
 let posts=0;await assert.rejects(a.mutate('user_a','generation',async()=>{posts++;throw new Error('accepted response lost');}));
 await assert.rejects(a.mutate('user_a','generation',async()=>{posts++;return{id:id(3)};}),/提交记录/);assert.equal(posts,1);
 const broken=new WorkbenchStore({...memory,setStorageSync(){throw new Error('disk full');}},'https://a.example');
 await assert.rejects(broken.mutate('user_a','new-scope',async()=>{posts++;return{id:id(3)};}),/disk full/);assert.equal(posts,1);
});
test('旧工作台POST迟到不能污染显式新建后的同scope意图',async()=>{
 const memory=storage(),store=new WorkbenchStore(memory,'http://127.0.0.1:4183');let release;
 const old=store.mutate('user_a','create',()=>new Promise(resolve=>{release=resolve;}));store.clear('user_a','create');
 await store.mutate('user_a','create',async()=>({id:id(20)}));release({id:id(10)});await old;
 assert.equal(store.read('user_a','create').resultId,id(20));
});

function pageFixture(t,handler,modal,assets=[asset]){
 const runtimePath=require.resolve(path.join(build,'lib/runtime.js')),pagePath=require.resolve(path.join(build,'pages/workbench/workbench.js')),previous=require.cache[runtimePath],previousWx=global.wx,previousPage=global.Page;
 const memory=storage(),state={ownerId:'user_a',authenticated:true},calls=[];let definition;
 const workspace={assets:async()=>assets,request:async(route,options={})=>{calls.push({route,options});return route==='/api/records/role'?[]:handler(route,options);}};
 global.wx={...memory,showModal:options=>options.success(modal?modal(state,options):{confirm:true}),showToast(){},switchTab(){},navigateTo(){}};
 global.Page=value=>{definition=value;};
 require.cache[runtimePath]={id:runtimePath,filename:runtimePath,loaded:true,exports:{configurationError:()=>'',getAuth:()=>({snapshot:()=>state}),getWorkspace:()=>workspace}};
 delete require.cache[pagePath];require(pagePath);
 const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};page.owner='user_a';page.visible=true;page.assets=[asset];page.setData({authenticated:true,checking:false,project:project()});
 t.after(()=>{page.onHide();if(previous)require.cache[runtimePath]=previous;else delete require.cache[runtimePath];delete require.cache[pagePath];global.wx=previousWx;global.Page=previousPage;});
 return{page,state,calls,memory};
}
test('真实Page报价确认期间换号，不提交原镜头任务',async t=>{
 const env=pageFixture(t,(route,options)=>route.endsWith('/quote')?quote():route.endsWith('/jobs')?[]:project(),state=>{state.ownerId='user_b';return{confirm:true};});
 await env.page.run({currentTarget:{dataset:{kind:'generation',phase:'images',scene:'1'}}});
 assert.equal(env.calls.some(call=>call.route.endsWith('/generate')),false);
});
test('真实Page未知生成响应保持持久锁，再次点击只核对而不重复POST',async t=>{
 let posts=0;const env=pageFixture(t,(route,options)=>{
  if(route.endsWith('/quote'))return quote();if(route.endsWith('/generate')){posts++;throw new Error('response lost');}if(route.endsWith('/jobs'))return[];return project();
 });
 const event={currentTarget:{dataset:{kind:'generation',phase:'images'}}};
 await env.page.run(event);await new Promise(resolve=>setImmediate(resolve));
 await env.page.run(event);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(posts,1);assert.equal(env.page.store.read('user_a',id(2)+':generation:images:').state,'unknown');
 assert.equal(env.page.data.error.includes('未知'),true);
});

test('原任务重试不清本机dirty稿，轮询只更新任务而不覆盖人工编辑',async t=>{
 const failed={id:id(8),projectId:id(2),kind:'generation',mode:'live',status:'failed',progress:10,stage:'失败',createdAt:'',updatedAt:'',snapshot:project(),events:[]};
 const env=pageFixture(t,(route,options)=>route.endsWith('/quote')?quote():route.endsWith('/retry')?{...failed,id:id(9),status:'queued'}:route.endsWith('/jobs')?[]:project());
 env.page.rawJobs=[failed];env.page.setData({dirty:true,project:{...project(),instruction:'尚未保存的人工修改'}});
 await env.page.jobAction({currentTarget:{dataset:{id:id(8),action:'retry'}}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(env.page.data.dirty,true);assert.equal(env.page.data.project.instruction,'尚未保存的人工修改');
});
test('切到无抽帧任务的新项目时重置旧frameActive，不被旧状态永久锁住',async t=>{
 const next={...project(),id:id(20),title:'新项目'};
 const env=pageFixture(t,(route,options)=>route==='/api/projects'?[project(),next]:route==='/api/providers'?{mode:'mock',imageModel:'mock-image',videoModel:'mock-video'}:route.endsWith('/jobs')?[]:next);
 env.page.store.save('user_a',project());env.page.queryProjectId=id(20);env.page.setData({frameActive:true,frameTaskId:id(7),frameTaskStatus:'进行中'});
 await env.page.load();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(env.page.data.project.id,id(20));assert.equal(env.page.data.frameTaskId,'');assert.equal(env.page.data.frameActive,false);assert.equal(env.page.data.frameTaskStatus,'');
});
test('关键帧选择取消或保持原序列时，保留未保存分镜与已有输出',async t=>{
 const frame={...asset,id:id(3),name:'实际关键帧',mime:'image/png',kind:'frame',timestamp:1,processing:{tool:'frames',sourceAssetIds:[id(1)]}};
 const value={...project(),frameIds:[id(3)],sceneOutputs:{'scene-1':{sceneId:'scene-1',mode:'live',imageUrl:'/api/outputs/'+id(30)+'.png',updatedAt:''}}};value.analysis.summary='尚未保存的分镜稿';
 const env=pageFixture(t,(route,options)=>route==='/api/projects'?[value]:route==='/api/providers'?{mode:'mock',imageModel:'mock-image',videoModel:'mock-video'}:route.endsWith('/jobs')?[]:value,undefined,[asset,frame]);
 env.page.store.save('user_a',value);env.page.setData({project:value,dirty:true});env.page.picker='frames';writeAssetSelection(global.wx,'user_a',{assetIds:[id(3)],assetRoles:{}});
 await env.page.load();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(env.page.data.project.analysis.summary,'尚未保存的分镜稿');assert.deepEqual(env.page.data.project.sceneOutputs,value.sceneOutputs);assert.equal(env.page.data.dirty,true);
});

test('工作台角色仅带入真实图片与授权绑定，不将音色参考录音自动作为付费参考',()=>{
 const {bindWorkRole}=require(path.join(build,'lib/workbench.js'));
 const role={id:id(70),type:'role',title:'演员',archived:false,data:{authorized:true,imageIds:[id(71),null],audioId:id(72),voice:{id:'provider-voice'}}},image={...asset,id:id(71),kind:'person',mime:'image/png'};
 const next=bindWorkRole(project(),role,[asset,image]);assert.deepEqual(next.assetIds,[id(71)]);assert.equal(next.assetRoles[id(71)],'person');assert.deepEqual(next.roleIds,[id(70)]);assert.equal(next.assetIds.includes(id(72)),false);
 assert.throws(()=>bindWorkRole(project(),{...role,data:{...role.data,authorized:false}},[image]),/授权/);
 assert.throws(()=>bindWorkRole(project(),role,[{...image,archived:true}]),/图片/);
});
test('分镜TTS使用真实项目接口，报价仅查询，确认指纹随提交发送',async()=>{
 const calls=[],api=new WorkbenchApi({request:async(route,options)=>{calls.push({route,options});return route.endsWith('/quote')?quote():{id:id(80)};}});
 await api.speechQuote(id(2));await api.speech(id(2),quote());assert.equal(calls[0].route,'/api/projects/'+id(2)+'/speech/quote');assert.deepEqual(calls[0].options.body,{language:'Chinese'});assert.deepEqual(calls[1].options.body,{language:'Chinese',quoteFingerprint:'a'.repeat(64)});
});
test('分镜TTS未知响应按项目持久锁定，再点击不重复调用声音服务',async t=>{
 let posts=0;const value={...project(),speech:{enabled:true,roleId:id(70),replaceAudio:true}};
 const env=pageFixture(t,(route,options)=>{if(route.endsWith('/speech/quote'))return quote();if(route.endsWith('/speech')){posts++;throw new Error('lost response');}if(route.endsWith('/jobs'))return[];return value;});
 env.page.setData({project:value,voiceName:'演员'});await env.page.generateSpeech();await new Promise(resolve=>setImmediate(resolve));await env.page.generateSpeech();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(posts,1);assert.equal(env.page.store.read('user_a','speech:'+id(2)).state,'unknown');
});
test('分镜TTS确认期间切换身份，零声音提交',async t=>{
 const value={...project(),speech:{enabled:true,roleId:id(70),replaceAudio:true}};
 const env=pageFixture(t,route=>route.endsWith('/speech/quote')?quote():route.endsWith('/jobs')?[]:value,state=>{state.ownerId='user_b';return{confirm:true};});env.page.setData({project:value});await env.page.generateSpeech();assert.equal(env.calls.some(call=>call.route.endsWith('/speech')),false);
});
