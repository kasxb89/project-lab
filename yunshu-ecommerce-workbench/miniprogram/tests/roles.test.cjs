const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('请用node miniprogram/scripts/check.mjs');
const roles=require(path.join(build,'lib/roles.js')),polling=require(path.join(build,'lib/task-poller.js')),creation=require(path.join(build,'lib/creation.js'));
const {RolesApi,RoleLocalStore,blankRole,roleDraft,roleWrite,voiceInput,speechInput,conversionInput,blankConversion}=roles;
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const image={id:id(1),kind:'person',mime:'image/png',name:'人物正脸.png',url:'/api/assets/'+id(1)+'/file',size:100,createdAt:'2026-10-27T00:00:00Z'};
const audio={...image,id:id(2),kind:'audio',mime:'audio/wav',name:'本人授权录音.wav',duration:12};
const video={...image,id:id(3),kind:'reference',mime:'video/mp4',name:'本人授权视频.mp4',duration:20};
const output={...audio,id:id(4),name:'角色配音.wav',source:'generated',duration:6};
const quote={enabled:true,chargeable:true,credits:3,availableCredits:10,sufficientBalance:true,fingerprint:'f'.repeat(64)};
const health={available:true,configured:true,provider:'qwen-local',limits:{cloneMinSeconds:3,cloneMaxSeconds:30,maxTextCharacters:1000}};
const config={configured:true,provider:'fixture-role',protocol:'http-role-bridge-v1',billingEnabled:true,capabilities:{maxImages:6,creationMethods:['image','video','camera'],audioOptional:true,videoSeconds:{min:2,max:60},audioSeconds:{min:1,max:30}}};
const record=(extra={})=>({id:id(10),type:'role',title:'我的角色',archived:false,createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:00Z',data:{imageIds:[image.id,null,null,null,null,null],audioId:audio.id,authorized:true,storageMode:'local-reference',creationMethod:'image'},...extra});
const voice={id:'voice-fixture',provider:'qwen-local',model:'fixture-model',referenceText:'参考录音逐字稿',referenceAudioId:audio.id,createdAt:'2026-10-27T00:00:00Z'};
const task=(tool='speech',extra={})=>({id:id(20),tool,prompt:'配音正文',assetIds:[audio.id],settings:{language:'Chinese'},status:'succeeded',progress:100,stage:'已保存',outputs:[output],mode:'local',createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:00Z',metadata:{roleId:id(10),operation:'single'},...extra});
const memoryStore=(memory=new Map())=>({memory,getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,structuredClone(value)),removeStorageSync:key=>memory.delete(key)});
const gate=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const flush=async()=>{for(let i=0;i<25;i++)await Promise.resolve();};
const tap=values=>({currentTarget:{dataset:values}});const input=(value,values={})=>({detail:{value},currentTarget:{dataset:values}});

test('角色档案需要真实授权与六槽正脸，注册锁保留服务器状态和原始槽位，不可伪改素材或音色',()=>{
 const current=record(),draft=roleDraft(current);
 assert.throws(()=>roleWrite({...draft,authorized:false},[image,audio],current),/主动确认/);
 assert.throws(()=>roleWrite({...draft,imageIds:[null,null,null,null,null,null]},[image,audio],current),/正脸/);
 assert.throws(()=>roleWrite({...draft,imageIds:[image.id,image.id,null,null,null,null]},[image,audio],current),/不重复/);
 assert.throws(()=>roleWrite(draft,[{...image,archived:true},audio],current),/失效/);
 const locked=record({data:{...current.data,imageIds:[image.id],registration:{id:id(99),status:'ready'},voice}});
 const update=roleWrite({...roleDraft(locked),title:'只改名称'},[image,audio],locked);
 assert.deepEqual(update.data.imageIds,[image.id]);assert.deepEqual(update.data.registration,locked.data.registration);assert.deepEqual(update.data.voice,voice);
 assert.throws(()=>roleWrite({...roleDraft(locked),sourceVideoId:video.id,creationMethod:'video'},[image,audio,video],locked),/不可替换/);
 assert.throws(()=>roleWrite({...roleDraft(record({data:{...current.data,voice}})),audioId:''},[image,audio],record({data:{...current.data,voice}})),/解绑/);
});

test('声音接口按实际health校验录音与文案，mock媒体不使声音服务自动可用',()=>{
 const current=record();assert.throws(()=>voiceInput(current,[audio],'逐字稿',false,health),/授权/);
 assert.throws(()=>voiceInput(current,[audio],'逐字稿',true,{available:false}),/尚未就绪/);
 assert.throws(()=>voiceInput(current,[{...audio,duration:9}],'逐字稿',true,{...health,provider:'minimax',limits:{cloneMinSeconds:10}}),/10–30/);
 assert.equal(voiceInput(current,[audio],' 真实录音文字 ',true,health).referenceText,'真实录音文字');
 assert.throws(()=>speechInput(current,'你好','Chinese',health),/建立音色/);
 const voiced=record({data:{...current.data,voice}});assert.throws(()=>speechInput(voiced,'字'.repeat(1001),'Chinese',health),/1000/);
 assert.throws(()=>speechInput(voiced,'你好','Auto',health),/语言/);assert.equal(speechInput(voiced,'你好','English',health).language,'English');
});

test('换音色明确区分两份素材，验证授权/时长/逐字稿并直接兼容现有后台协议',async()=>{
 const value={...blankConversion(),sourceId:video.id,referenceAudioId:audio.id,authorizationConfirmed:true,sourceText:'原台词',referenceText:'参考逐字稿',language:'English'};
 const request=conversionInput(value,[video,audio],health);assert.equal(request.tool,'voice-convert');assert.deepEqual(request.assetIds,[video.id,audio.id]);
 const backend=await import(path.resolve(__dirname,'../../server/providers/voice-convert.mjs'));
 const validated=backend.validateVoiceConversion(request,{assets:new Map([[video.id,video],[audio.id,audio]])});assert.equal(validated.settings.sourceId,video.id);assert.equal(validated.settings.referenceAudioId,audio.id);
 assert.throws(()=>conversionInput({...value,referenceAudioId:video.id},[video,audio],health),/不同/);
 assert.throws(()=>conversionInput({...value,authorizationConfirmed:false},[video,audio],health),/主动确认/);
 assert.throws(()=>conversionInput(value,[{...video,duration:121},audio],health),/120秒/);
 assert.throws(()=>conversionInput(value,[video,{...audio,duration:2}],health),/3–30/);
 assert.throws(()=>conversionInput({...value,sourceText:''},[video,audio],{...health,provider:'minimax',capabilities:{transcribe:false}}),/不支持自动转写/);
});

test('角色包装固定同源路由、归档查询准确为archived=1，状态404只视为尚无注册',async()=>{
 const requests=[],api=new RolesApi({request:async(path,options={})=>{requests.push({path,options});if(path.endsWith('/registration')&&options.method!=='POST')throw Object.assign(new Error('missing'),{status:404});return [];}});
 await api.list(true);assert.deepEqual(requests[0],{path:'/api/records/role',options:{query:{archived:'1'}}});
 assert.equal(await api.registration(id(10)),null);await api.register(id(10),'client_request_123',quote.fingerprint);assert.deepEqual(requests.at(-1).options.body,{clientRequestId:'client_request_123',quoteFingerprint:quote.fingerprint});
 await api.restore(id(10));assert.deepEqual(requests.at(-1).options.body,{archived:false});
 assert.throws(()=>api.role('../other'),/编号/);assert.throws(()=>api.usePreset('https://other'),/类别/);
});

test('角色/声音意图按后台和账号隔离，预写失败零请求，未知/损坏记录不重发，旧回执不覆盖新操作',async()=>{
 const native=memoryStore(),store=new RoleLocalStore(native,'https://first.test'),other=new RoleLocalStore(native,'https://second.test');store.saveDraft('alice','role',blankRole());assert.equal(store.draft('bob','role'),undefined);assert.equal(other.draft('alice','role'),undefined);
 let calls=0;await assert.rejects(store.run('alice','voice:'+id(10),'one',async()=>{calls++;throw new Error('lost');},value=>value.id),/lost/);
 await assert.rejects(store.run('alice','voice:'+id(10),'again',async()=>{calls++;return record();},value=>value.id),/提交记录/);assert.equal(calls,1);
 const broken=new RoleLocalStore({...native,setStorageSync:()=>{throw new Error('storage');}},'https://third.test');await assert.rejects(broken.run('alice','convert','a',async()=>{calls++;return task();},value=>value.id),/storage/);assert.equal(calls,1);
 const first=gate(),second=gate(),old=store.run('alice','convert','old',()=>first.promise,value=>value.id);store.clear('alice','convert');const next=store.run('alice','convert','new',()=>second.promise,value=>value.id);first.resolve(task());await old;assert.equal(store.read('alice','convert').signature,'new');assert.equal(store.read('alice','convert').state,'submitting');second.resolve(task('voice-convert',{id:id(21)}));await next;assert.equal(store.read('alice','convert').receiptId,id(21));
 const key=[...native.memory.keys()].find(key=>key.endsWith('intent:convert'));native.memory.set(key,{state:'known',receiptId:'bad'});assert.throws(()=>store.read('alice','convert'),/无法确认/);
});

function fixture(pageName='roles',options={}){
 const native=memoryStore(options.memory),calls={request:[],quote:[],generate:[],upload:[],modal:[],navigate:[],chooseMedia:[],chooseMessageFile:[],recordStart:[],recordStop:0,share:[],media:[]};
 let owner='alice',listener,role=record({data:{...record().data,...(options.voice?{voice}:{})}}),registration=null;
 const allAssets=[image,audio,video];let recorderStop,recorderError;
 const recorder={start:value=>calls.recordStart.push(value),stop:()=>{calls.recordStop++;if(options.syncStop)recorderStop?.({tempFilePath:'/tmp/synchronous-stop.mp3',duration:12000,fileSize:100});},onStop:callback=>{recorderStop=callback;},onError:callback=>{recorderError=callback;},offStop:()=>{},offError:()=>{}};
 Object.assign(native,{navigateTo:value=>calls.navigate.push(value.url),switchTab:value=>calls.navigate.push(value.url),showToast:()=>{},previewImage:()=>{},showModal:value=>{calls.modal.push(value);value.success({confirm:options.confirm!==false,cancel:options.confirm===false});},chooseMedia:value=>calls.chooseMedia.push(value),chooseMessageFile:value=>calls.chooseMessageFile.push(value),getRecorderManager:()=>recorder,shareFileMessage:value=>{calls.share.push(value);value.success();}});
 const registrationValue=requestId=>({id:id(30),roleId:role.id,clientRequestId:requestId,status:'ready',waiting:false,canResume:false,provider:'fixture',generationBinding:'images-only',createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:00Z'});
 const api={
  request:async(path,params={})=>{
   calls.request.push({path,params});if(options.request){const value=await options.request(path,params,{role,registration,registrationValue});if(value!==undefined)return value;}
   if(path==='/api/records/role'&&!params.method)return [role];if(path==='/api/role-presets')return [];if(path==='/api/role-registration/config')return options.config||config;if(path==='/api/speech/health')return options.health||health;
   if(path.endsWith('/inspect-audio'))return audio;
   if(path==='/api/role-registrations')return registration?[registration]:[];
   if(path==='/api/records/role'&&params.method==='POST'){role={...role,id:id(11),...params.body};return role;}
   if(path==='/api/records/role/'+role.id){if(params.method==='PATCH'){role={...role,...params.body};return role;}if(params.method==='DELETE'){role={...role,archived:true};return role;}return role;}
   if(path.endsWith('/registration/quote')||path.endsWith('/voice/quote')||path.endsWith('/speech/quote'))return options.quote||quote;
   if(path.endsWith('/registration')){if(params.method==='POST'){registration=registrationValue(params.body.clientRequestId);role={...role,data:{...role.data,registration}};if(options.loseRegistration)throw new Error('registration response lost');return registration;}if(!registration)throw Object.assign(new Error('missing'),{status:404});return registration;}
   if(path.endsWith('/voice')){if(params.method==='POST'){if(options.loseVoice)throw new Error('voice response lost');role={...role,data:{...role.data,voice:{...voice,referenceText:params.body.referenceText}}};return role;}if(params.method==='DELETE'){const {voice:oldVoice,...rest}=role.data;role={...role,data:rest};return role;}}
   if(path.endsWith('/speech')&&params.method==='POST'){if(options.loseSpeech)throw new Error('speech response lost');return task();}
   throw new Error('Unexpected route '+path);
  },
  assets:async()=>allAssets,quote:async value=>{calls.quote.push(value);return options.quote||quote;},
  generate:async value=>{calls.generate.push(value);if(options.generate)return options.generate(value);return task(value.tool,{assetIds:value.assetIds,outputs:value.tool==='frames'?[{...image,id:id(5),kind:'frame',timestamp:1}]:value.tool==='extract-audio'?[audio]:[output]});},
  task:async taskId=>options.task?options.task(taskId):task('speech',{id:taskId}),
  upload:async(...args)=>{calls.upload.push(args);return args[1]==='audio'?(options.uploadedAudio||audio):args[1]==='reference'?video:image;},
  media:async value=>{calls.media.push(value);return options.media?options.media(value):'/tmp/private-media';},saveToAlbum:async()=>{},
 };
 const snapshot=()=>({authenticated:!!owner,ownerId:owner,initialized:true,checking:false}),auth={snapshot,subscribe:callback=>{listener=callback;callback(snapshot());return()=>{};}};
 let definition;
 vm.runInNewContext(fs.readFileSync(path.join(build,'pages',pageName,pageName+'.js'),'utf8'),{exports:{},wx:native,Page:value=>{definition=value;},require:name=>{if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));
  if(name.endsWith('/config'))return {config:{apiBaseUrl:'https://video.example.test'}};if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};if(name.endsWith('/roles'))return roles;if(name.endsWith('/creation'))return creation;if(name.endsWith('/task-poller'))return polling;throw new Error('Unexpected import '+name);
 },Date,Math,Error,setTimeout,clearTimeout});
 const page={...definition,data:structuredClone(definition.data),setData(update){Object.assign(this.data,update);}};page.onLoad({});page.visible=true;page.allAssets=allAssets;page.allRoles=[role];
 if(pageName==='roles'){page.registrationConfig=config;page.openRecord(role);}else{page.health=options.health||health;page.selectRole(role.id,false);page.data.serviceReady=true;}
 return {page,api,native,calls,getRole:()=>role,getRegistration:()=>registration,emitStop:value=>recorderStop?.(value),emitError:value=>recorderError?.(value),setOwner(value){owner=value;listener(snapshot());}};
}

test('角色Page只在主动操作时请求相机/麦克风，录音先本机预览，隐藏丢弃迟到录音',async()=>{
 const env=fixture();assert.equal(env.calls.chooseMedia.length,0);assert.equal(env.calls.recordStart.length,0);assert.equal(env.calls.upload.length,0);
 env.page.chooseNative(tap({kind:'video',camera:'1'}));assert.deepEqual(Array.from(env.calls.chooseMedia[0].sourceType),['camera']);assert.equal(env.calls.upload.length,0);
 env.page.startRecording();assert.equal(env.calls.recordStart[0].format,'mp3');env.page.onHide();assert.equal(env.calls.recordStop,1);
 env.emitStop({tempFilePath:'/tmp/late.mp3',duration:12000,fileSize:100});assert.equal(env.page.data.recordedPath,'');assert.equal(env.calls.upload.length,0);
 env.page.visible=true;env.page.startRecording();env.page.finishRecording();env.emitStop({tempFilePath:'/tmp/chosen.mp3',duration:12000,fileSize:100});
 assert.equal(env.page.data.recordedPath,'/tmp/chosen.mp3');assert.equal(env.calls.upload.length,0);env.page.saveRecording();await flush();assert.equal(env.calls.upload.length,1);assert.equal(env.page.data.draft.audioId,audio.id);assert.equal(env.page.data.draft.authorized,false);
});

test('录音期间切换角色会先停止并清理，旧onStop同步或异步均不锁住新角色或留下麦克风',()=>{
 for(const syncStop of [false,true]){const env=fixture('roles',{syncStop});env.page.startRecording();const next=record({id:id(12),title:'另一个角色'});env.page.allRoles.push(next);env.page.openRecord(next);
  assert.equal(env.calls.recordStop,1);assert.equal(env.page.data.recording,false);assert.equal(env.page.data.recordedPath,'');assert.equal(env.page.data.draft.id,next.id);
  if(!syncStop){env.page.startRecording();assert.equal(env.calls.recordStart.length,1);env.emitStop({tempFilePath:'/tmp/old-owner.mp3',duration:12000,fileSize:100});}
  assert.equal(env.page.data.recordedPath,'');env.page.startRecording();assert.equal(env.calls.recordStart.length,2);assert.equal(env.page.data.recording,true);assert.equal(env.calls.upload.length,0);env.page.onHide();
 }
});

test('音频文件导入先上传再由后台探测真实时长，旧录音可核验；探测失败不虚填或采用',async()=>{
 const env=fixture('roles',{uploadedAudio:{...audio,duration:undefined}});env.page.change({audioId:''},true);env.page.importAudio();env.calls.chooseMessageFile[0].success({tempFiles:[{path:'/tmp/imported.wav',name:'imported.wav',size:100}]});await flush();
 assert.equal(env.calls.upload.length,1);assert.equal(env.calls.request.filter(item=>item.path.endsWith('/inspect-audio')).length,1);assert.equal(env.page.allAssets.find(item=>item.id===audio.id).duration,12);assert.equal(env.page.data.draft.audioId,audio.id);
 env.page.allAssets=env.page.allAssets.map(item=>item.id===audio.id?{...item,duration:undefined}:item);env.page.renderDraft(env.page.data.draft,false);assert.equal(env.page.data.audioNeedsInspection,true);await env.page.verifyAudio();assert.equal(env.page.data.audioNeedsInspection,false);
 const failed=fixture('roles',{uploadedAudio:{...audio,duration:undefined},request:async(path)=>{if(path.endsWith('/inspect-audio'))throw new Error('cannot decode');}});failed.page.change({audioId:''},true);await failed.page.uploadFile('/tmp/invalid.wav','audio',{},0,'video','alice',failed.page.selection);assert.equal(failed.page.data.draft.audioId,'');assert.match(failed.page.data.error,/核验未完成/);assert.equal(failed.calls.upload.length,1);
});

test('注册提交持久保存同一clientRequestId，响应丢失重开仅核对原请求，不再次创建',async()=>{
 const env=fixture('roles',{loseRegistration:true});await env.page.registerRole();assert.equal(env.calls.request.filter(item=>item.path.endsWith('/registration')&&item.params.method==='POST').length,1);
 const scope='register:'+env.getRole().id,intent=env.page.store.read('alice',scope);assert.equal(intent.state,'unknown');assert.equal(intent.requestId,env.getRegistration().clientRequestId);
 await env.page.readRegistration();assert.equal(env.page.store.read('alice',scope).state,'known');assert.equal(env.page.data.registration.status,'ready');
 await env.page.registerRole();assert.equal(env.calls.request.filter(item=>item.path.endsWith('/registration')&&item.params.method==='POST').length,1);env.page.onHide();
});

test('注册服务未配置不会创建云端角色；保存未知不会重复创建档案，归档保留原素材',async()=>{
 const unavailable=fixture();unavailable.page.registrationConfig={...config,configured:false};await unavailable.page.registerRole();assert.equal(unavailable.calls.request.length,0);
 const lost=fixture('roles',{request:async(path,params)=>{if(path==='/api/records/role'&&params.method==='POST')throw new Error('save response lost');}});
 const draft={...blankRole(),title:'新角色',imageIds:[image.id,null,null,null,null,null],authorized:true};lost.page.renderDraft(draft);await lost.page.saveRole();await lost.page.saveRole();assert.equal(lost.calls.request.filter(item=>item.path==='/api/records/role'&&item.params.method==='POST').length,1);
 const archived=fixture();await archived.page.archiveRole(tap({id:id(10)}));assert.equal(archived.getRole().archived,true);assert.equal(archived.page.allAssets.length,3);assert.equal(archived.calls.modal.length,1);await archived.page.restoreRole(tap({id:id(10)}));assert.equal(archived.getRole().archived,false);
});

test('视频角色真实抽帧请求携原source与count12，报价确认后才POST，不自动识别人脸或选帧',async()=>{
 const env=fixture();env.page.change({sourceVideoId:video.id,creationMethod:'video'},true);await env.page.mediaOperation(tap({tool:'frames'}));
 assert.equal(env.calls.quote[0].tool,'frames');assert.equal(env.calls.generate.length,1);assert.equal(env.calls.generate[0].settings.count,12);assert.equal(env.calls.generate[0].settings.mode,'samples');assert.deepEqual(Array.from(env.calls.generate[0].assetIds),[video.id]);
 assert.equal(env.page.data.draft.imageIds[0],image.id);assert.equal(env.page.data.frames.length,1);env.page.chooseFrame(tap({id:id(5)}));assert.equal(env.page.data.draft.imageIds[1],id(5));assert.equal(env.page.data.draft.authorized,false);env.page.onHide();
});

test('音色克隆需角色和主动录音授权、独立报价确认；清除音色明确确认并保留录音',async()=>{
 const env=fixture('speech');env.page.changeReferenceText(input('参考录音逐字稿'));await env.page.createVoice();assert.equal(env.calls.request.length,0);
 env.page.changeAuthorization({detail:{value:['authorized']}});await env.page.createVoice();assert.equal(env.calls.request.filter(item=>item.path.endsWith('/voice/quote')).length,1);assert.equal(env.calls.request.filter(item=>item.path.endsWith('/voice')&&item.params.method==='POST').length,1);assert.ok(env.page.data.role.data.voice.id);assert.equal(env.calls.modal.length,1);
 await env.page.deleteVoice();assert.equal(env.calls.modal.length,2);assert.equal(env.page.data.role.data.voice,undefined);assert.equal(env.page.data.role.data.audioId,audio.id);assert.equal(env.page.allAssets.length,3);
});

test('删除成功后新建音色超时，旧删除记录与GET无音色都不能清掉新的unknown锁',async()=>{
 const env=fixture('speech',{voice:true,loseVoice:true});await env.page.deleteVoice();assert.equal(env.page.store.read('alice','voice-delete:'+id(10)).state,'known');
 env.page.changeReferenceText(input('新音色的参考录音文字'));env.page.changeAuthorization({detail:{value:['authorized']}});await env.page.createVoice();
 const intent=env.page.store.read('alice','voice:'+id(10));assert.equal(intent.state,'unknown');assert.equal(env.page.store.read('alice','voice-delete:'+id(10)),undefined);
 await env.page.reconcileVoice();assert.equal(env.page.store.read('alice','voice:'+id(10)).nonce,intent.nonce);assert.equal(env.page.data.voiceState,'unknown');
 await env.page.createVoice();assert.equal(env.calls.request.filter(item=>item.path.endsWith('/voice')&&item.params.method==='POST').length,1);
});

test('配音未知响应保持按角色持久锁，刷新和重开不重POST；显式新建不自动生成',async()=>{
 const env=fixture('speech',{voice:true,loseSpeech:true});env.page.changeMode(tap({mode:'speech'}));env.page.changeText(input('请用我的音色念这段话'));await env.page.generateSpeech();
 assert.equal(env.calls.request.filter(item=>item.path.endsWith('/speech')&&item.params.method==='POST').length,1);assert.equal(env.page.data.speechState,'unknown');
 await env.page.load();await env.page.generateSpeech();assert.equal(env.calls.request.filter(item=>item.path.endsWith('/speech')&&item.params.method==='POST').length,1);
 await env.page.newSpeech();assert.equal(env.page.data.speechState,'');assert.equal(env.calls.request.filter(item=>item.path.endsWith('/speech')&&item.params.method==='POST').length,1);
});

test('声音转换使用真实通用任务契约且明确整轨替换，切号/隐藏拒绝迟到确认与私有导出',async()=>{
 const env=fixture('speech');env.page.changeMode(tap({mode:'convert'}));env.page.saveConversion({...blankConversion(),sourceId:video.id,referenceAudioId:audio.id,authorizationConfirmed:true,referenceText:'参考文字',sourceText:'原台词'});await env.page.convert();assert.equal(env.calls.generate.length,1);assert.equal(env.calls.generate[0].tool,'voice-convert');assert.match(env.calls.modal[0].content,/整条音轨/);assert.match(env.calls.modal[0].content,/背景音乐/);env.page.onHide();
 const media=gate(),late=fixture('speech',{media:()=>media.promise});late.page.syncTask(task());const saving=late.page.saveOutput(tap({id:output.id}));late.page.onHide();media.resolve('/tmp/private-old.wav');await saving;assert.equal(late.calls.share.length,0);
 const pending=gate(),changed=fixture('speech',{voice:true,request:async(path)=>path.endsWith('/speech/quote')?pending.promise:undefined});changed.page.changeText(input('我的文案'));const submitting=changed.page.generateSpeech();changed.setOwner('bob');pending.resolve(quote);await submitting;assert.equal(changed.calls.request.filter(item=>item.path.endsWith('/speech')&&item.params.method==='POST').length,0);assert.equal(changed.calls.modal.length,0);
});
