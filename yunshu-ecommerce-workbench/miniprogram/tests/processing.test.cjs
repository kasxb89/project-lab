const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('请使用小程序check运行');
const processing=require(path.join(build,'lib/processing.js')),creation=require(path.join(build,'lib/creation.js')),polling=require(path.join(build,'lib/task-poller.js')),selection=require(path.join(build,'lib/asset-selection.js')),transfers=require(path.join(build,'lib/canvas-transfer.js')),configuration=require(path.join(build,'config.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const asset=(n,extra={})=>({id:id(n),kind:'reference',name:'真实素材'+n,mime:'video/mp4',url:'/api/assets/'+id(n)+'/file',size:100,duration:20,width:640,height:360,fps:24,createdAt:'2026-10-27T00:00:00Z',...extra});
const allAssets=()=>[asset(1),asset(2,{kind:'audio',mime:'audio/wav'}),asset(3,{kind:'product',mime:'image/png',duration:undefined})];
const info=()=>({models:{quality:{ready:true},erase:{ready:true}},toolLimits:{quality:{maxSourcePixels:1920*1080,maxOutputPixels:3840*2160,maxDuration:300,maxFrames:18000},erase:{maxSourcePixels:2560*1440,maxDuration:300,maxFrames:18000}},neuralFrameInterpolation:true,interpolation:{configured:true,limits:{maxDuration:30,maxPixels:1280*720,maxSourceFrames:300}},vision:{models:{pose:{ready:true},depth:{ready:true},'face-privacy':{ready:true}}}});
const clip=(n,extra={})=>({uid:'clip-'+n,id:id(n),start:0,end:20,speed:1,volume:1,offset:0,...extra});
const region=extra=>({uid:'region-1',unit:'normalized',x:.1,y:.1,width:.25,height:.2,...extra});
const draft=(tool='quality',extra={})=>({...processing.blankProcessing(tool),sourceId:id(1),...extra});
const quote=extra=>({enabled:true,chargeable:true,credits:3,availableCredits:100,sufficientBalance:true,fingerprint:'f'.repeat(64),...extra});
const task=(tool='quality',extra={})=>({id:id(20),tool,prompt:'',assetIds:[id(1)],settings:{resolution:'1080p',ratio:'original',fps:'original',audio:true},status:'succeeded',progress:100,stage:'完成本地处理',outputs:[asset(41)],mode:'local',createdAt:'2026-10-27T00:00:00Z',updatedAt:'2026-10-27T00:00:01Z',...extra});
function storage(){const values=new Map();return {values,getStorageSync:key=>values.has(key)?values.get(key):'',setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key)};}
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const field=(name,value,extra={})=>({currentTarget:{dataset:{field:name,...extra}},detail:{value}});
const tap=data=>({currentTarget:{dataset:data||{}}});

test('媒体处理真实契约：抽帧/原音区间与数量、单源类型及归档/未知时长失败封闭',()=>{
 const frames=draft('frames');Object.assign(frames.settings,{mode:'samples',count:6,start:2,end:8,contactSheet:true,columns:3});
 const input=processing.processingInput(frames,allAssets(),info());assert.equal(input.tool,'frames');assert.equal(input.settings.start,2);assert.equal(input.settings.end,8);assert.equal(input.settings.count,6);assert.equal(input.settings.columns,3);assert.equal(input.settings.contactSheet,true);assert.equal(input.settings.processingMethod,undefined);
 for(const patch of [{count:61},{count:2.5},{columns:0},{interval:.09},{maxFrames:61},{threshold:0},{start:9,end:8}])assert.throws(()=>processing.processingInput({...frames,settings:{...frames.settings,...patch}},allAssets(),info()));
 const audio=draft('extract-audio',{sourceId:id(2)});Object.assign(audio.settings,{start:1,end:7});assert.equal(processing.processingInput(audio,allAssets()).settings.end,7);
 assert.throws(()=>processing.processingInput(draft('frames',{sourceId:id(3)}),allAssets()),/视频/);
 for(const value of [asset(1,{archived:true}),asset(1,{duration:undefined}),asset(1,{duration:301})])assert.throws(()=>processing.processingInput(draft(),[value]));
 const webm=asset(2,{kind:'audio',mime:'video/webm'});assert.throws(()=>processing.processingInput(draft('frames',{sourceId:webm.id}),[webm]),/不支持|视频/);assert.equal(processing.processingInput(draft('extract-audio',{sourceId:webm.id}),[webm]).tool,'extract-audio');
});

test('规范化区域严格对应实际像素；越界/不足4px/超过10框拒绝，自动隐私须模型就绪',()=>{
 assert.equal(processing.processingRegion(region(),640,360).width,.25);
 for(const value of [region({x:.9,width:.2}),region({width:.001}),region({y:-.1}),region({unit:'pixels'})])assert.throws(()=>processing.processingRegion(value,640,360));
 const erase=draft('erase',{regions:[region()]});assert.equal(processing.processingInput(erase,allAssets(),info()).settings.regions[0].unit,'normalized');
 assert.throws(()=>processing.processingInput({...erase,regions:Array(11).fill(region())},allAssets(),info()),/10/);
 assert.throws(()=>processing.processingInput({...erase,regions:[]},allAssets(),info()),/指定|核对/);
 assert.throws(()=>processing.processingInput(erase,[asset(1,{width:undefined})],info()),/尺寸待核验/);
 const privacy=draft('face-privacy');privacy.settings.autoDetectFaces=true;assert.throws(()=>processing.processingInput(privacy,allAssets(),{}),/BlazeFace/);assert.equal(processing.processingInput(privacy,allAssets(),info()).settings.autoDetectFaces,true);
});

test('本地AI明确就绪且遵守像素/时长/RIFE限制，不用基础或模拟结果替代',()=>{
 const quality=draft();Object.assign(quality.settings,{version:'professional',processingMethod:'ai'});
 assert.throws(()=>processing.processingInput(quality,allAssets(),{}),/Real-ESRGAN/);
 assert.equal(processing.processingInput(quality,allAssets(),info()).settings.processingMethod,'ai');
 assert.throws(()=>processing.processingInput(quality,[asset(1,{width:3840,height:2160})],info()),/像素/);
 Object.assign(quality.settings,{neuralFrameInterpolation:true,fps:30});assert.throws(()=>processing.processingInput(quality,allAssets(),info()),/RIFE/,'20秒×24fps超过300源帧');
 assert.equal(processing.processingInput(quality,[asset(1,{duration:5})],info()).settings.neuralFrameInterpolation,true);
 assert.throws(()=>processing.processingInput(quality,[asset(1,{duration:5,fps:60})],info()),/RIFE/);
 const erase=draft('erase',{regions:[region()]});erase.settings.processingMethod='ai';assert.throws(()=>processing.processingInput(erase,allAssets(),{}),/LaMa/);
 assert.throws(()=>processing.processingInput({...erase,regions:[region({x:0,y:0,width:.9,height:.9})]},allAssets(),info()),/60%/);
 const motion=draft('action-reference');motion.settings.style='pose';assert.throws(()=>processing.processingInput(motion,allAssets(),{}),/未就绪/);assert.equal(processing.processingInput(motion,allAssets(),info()).settings.style,'pose');
});

test('本地剪辑按顺序裁剪/变速/音量并混合独立音轨，源ID去重且总长/offset受限',()=>{
 const editor=draft('editor',{clips:[clip(1,{end:8,speed:2}),clip(1,{uid:'second',start:8,end:20})],audioTracks:[clip(2,{end:10,offset:8})]});
 const input=processing.processingInput(editor,allAssets());assert.equal(input.tool,'editor');assert.deepEqual(input.assetIds,[id(1),id(2)]);assert.equal(input.clips.length,2);assert.equal(input.clips[0].speed,2);assert.equal(input.settings.audioTracks[0].offset,8);assert.equal(processing.processingDuration(editor),16);
 for(const changed of [{clips:[]},{clips:[clip(2)]},{clips:[clip(1,{speed:.2})]},{clips:[clip(1,{volume:3})]},{clips:[clip(1,{end:21})]},{clips:[clip(1,{start:5,end:5})]},{audioTracks:Array(17).fill(clip(2))},{audioTracks:[clip(2,{offset:16})]}])assert.throws(()=>processing.processingInput({...editor,...changed},allAssets()));
 assert.throws(()=>processing.processingInput(draft('editor',{clips:[clip(1,{end:200,speed:.25})]}),[asset(1,{duration:200})]),/300秒/);
 assert.throws(()=>processing.processingInput(draft('editor',{clips:[clip(1)]}),[asset(1,{kind:'audio',mime:'video/webm'})]),/视频/);
});

test('处理草稿按owner/base/tool隔离，任务恢复保留clips、音轨和原参数',()=>{
 const memory=storage(),editor=draft('editor',{clips:[clip(1,{start:2,end:10,speed:2})],audioTracks:[clip(2,{start:1,end:8,offset:1,volume:.3})]});processing.saveProcessing(memory,'alice',editor);assert.equal(processing.loadProcessing(memory,'alice','editor').clips[0].start,2);assert.equal(processing.loadProcessing(memory,'bob','editor').clips.length,0);assert.equal(processing.loadProcessing(memory,'alice','quality').clips.length,0);
 const configuration=require(path.join(build,'config.js')).config,original=configuration.apiBaseUrl;try{configuration.apiBaseUrl='https://other.test';assert.equal(processing.loadProcessing(memory,'alice','editor').clips.length,0);}finally{configuration.apiBaseUrl=original;}
 const request=processing.processingInput(editor,allAssets()),restored=processing.processingFromTask(task('editor',{...request}),allAssets());assert.equal(restored.clips[0].speed,2);assert.equal(restored.audioTracks[0].offset,1);assert.equal(restored.audioTracks[0].volume,.3);
 assert.throws(()=>processing.processingFromTask(task('editor',{...request,settings:{...request.settings,resolution:'unsupported'}}),allAssets()),/分辨率/);
 const pixels=task('erase',{settings:{resolution:'original',ratio:'original',fps:'original',audio:true,regions:[{unit:'pixels',x:64,y:36,width:128,height:72}]}}),converted=processing.processingFromTask(pixels,allAssets());assert.equal(converted.regions[0].unit,'normalized');assert.equal(converted.regions[0].x,.1);assert.equal(converted.regions[0].width,.2);
 assert.throws(()=>processing.processingFromTask(pixels,[asset(1,{width:undefined})]),/实际画面尺寸/);
});

test('处理持久意图阻止双击/未知重发，显式新建后旧回执不污染新一轮',async()=>{
 const memory=storage(),ledger=new processing.ProcessingLedger(memory),pending=gate();let calls=0;
 const first=ledger.submit('alice','quality',()=>{calls++;return pending.promise;});await assert.rejects(ledger.submit('alice','quality',async()=>{calls++;return task();}),/已有提交/);pending.reject(new Error('lost response'));await assert.rejects(first,/lost/);assert.equal(ledger.read('alice','quality').state,'unknown');assert.equal(calls,1);
 for(const fail of [false,true]){const old=gate();ledger.reset('alice','quality');const previous=ledger.submit('alice','quality',()=>old.promise);ledger.reset('alice','quality');await ledger.submit('alice','quality',async()=>task('quality',{id:id(21)}));if(fail){old.reject(new Error('old error'));await assert.rejects(previous);}else{old.resolve(task());await previous;}assert.equal(ledger.latest('alice','quality'),id(21));}
 const bad=storage();bad.setStorageSync=()=>{throw new Error('disk failure');};await assert.rejects(new processing.ProcessingLedger(bad).submit('alice','frames',async()=>{calls++;return task('frames');}),/disk failure/);assert.equal(calls,1);
});

test('擦除准备在POST前持久化，结果丢失不重发，新建后旧准备回执不覆新副本',async()=>{
 const memory=storage(),pending=gate();let calls=0;
 const first=processing.prepareProcessingSource(memory,'alice',id(1),()=>{calls++;return pending.promise;});assert.equal(processing.readPreparation(memory,'alice',id(1)).state,'submitting');
 await assert.rejects(processing.prepareProcessingSource(memory,'alice',id(1),async()=>{calls++;return asset(11);}),/已有准备/);pending.reject(new Error('response lost'));await assert.rejects(first,/lost/);assert.equal(calls,1);assert.equal(processing.readPreparation(memory,'alice',id(1)).state,'unknown');
 const old=gate();processing.resetPreparation(memory,'alice',id(1));const oldRequest=processing.prepareProcessingSource(memory,'alice',id(1),()=>old.promise);processing.resetPreparation(memory,'alice',id(1));await processing.prepareProcessingSource(memory,'alice',id(1),async()=>asset(11));old.resolve(asset(12));await oldRequest;assert.equal(processing.readPreparation(memory,'alice',id(1)).assetId,id(11));
});

function pageFixture(t,{tool='quality',assets=allAssets(),health=info(),pageQuery={},beforeLoad,initialOwner='alice',...overrides}={}){
 const memory=storage(),calls={quote:[],generate:[],prepare:[],reads:[],modals:[],navigate:[],media:[],shares:[],save:[]};let owner=initialOwner,listener,currentTask=task(tool),definition,backendAssets=assets;
 const native={...memory,showModal:options=>{calls.modals.push(options);options.success({confirm:true,cancel:false});},navigateTo:value=>calls.navigate.push(value.url),switchTab:value=>calls.navigate.push(value.url),navigateBack:()=>calls.navigate.push('back'),previewImage:()=>{},showToast:()=>{},shareFileMessage:options=>{calls.shares.push(options.fileName);options.success();}};
 const api={assets:async()=>backendAssets,mediaInfo:async()=>health,task:async taskId=>{calls.reads.push(taskId);return currentTask;},quote:async input=>{calls.quote.push(input);return quote();},generate:async input=>{calls.generate.push(input);return task(input.tool,{...input});},prepareVideo:async sourceId=>{calls.prepare.push(sourceId);const prepared=asset(11,{width:1280,height:720,processing:{tool:'prepare-video',profile:'erase',sourceAssetIds:[sourceId]}});backendAssets=[prepared,...backendAssets];return prepared;},media:async asset=>{calls.media.push(asset.id);return '/tmp/'+asset.id;},saveToAlbum:async asset=>calls.save.push(asset.id),...overrides};
 const auth={snapshot:()=>({authenticated:!!owner,ownerId:owner,checking:false,initialized:true}),subscribe:fn=>{listener=fn;fn(auth.snapshot());return()=>{};}};
 vm.runInNewContext(fs.readFileSync(path.join(build,'pages/processing/processing.js'),'utf8'),{exports:{},wx:native,Page:value=>{definition=value;},require:name=>{if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));if(name.endsWith('/runtime'))return {getAuth:()=>auth,getWorkspace:()=>api,configurationError:()=>''};if(name.endsWith('/config'))return configuration;if(name.endsWith('/canvas-transfer'))return transfers;if(name.endsWith('/creation'))return creation;if(name.endsWith('/processing'))return processing;if(name.endsWith('/task-poller'))return polling;if(name.endsWith('/asset-selection'))return selection;throw new Error('Unexpected import '+name);},Date,Error,setTimeout,clearTimeout});
 const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};page.onLoad({tool,...pageQuery,...beforeLoad?.(native)});page.visible=true;page.allAssets=assets;page.info=health;if(!page.data.canvasMode)page.render(draft(tool,tool==='editor'?{clips:[clip(1)]}:{}));t.after(()=>page.onUnload());
 return {page,api,native,memory,calls,setOwner:value=>{owner=value;listener(auth.snapshot());},setTask:value=>{currentTask=value;}};
}

test('真实Page：先报价确认再处理，坏报价/余额不足/取消/切号均零POST',async t=>{
 const env=pageFixture(t);await env.page.submit();assert.equal(env.calls.quote.length,1);assert.equal(env.calls.modals.length,1);assert.match(env.calls.modals[0].content,/3积分/);assert.equal(env.calls.generate[0].quoteFingerprint,'f'.repeat(64));assert.equal(env.calls.generate[0].tool,'quality');await env.page.submit();assert.equal(env.calls.generate.length,1);
 for(const bad of [quote({sufficientBalance:false}),quote({fingerprint:''}),quote({availableCredits:undefined})]){const failed=pageFixture(t,{quote:async()=>bad});await failed.page.submit();assert.equal(failed.calls.generate.length,0);assert.equal(failed.calls.modals.length,0);}
 const cancelled=pageFixture(t);cancelled.native.showModal=options=>options.success({confirm:false,cancel:true});await cancelled.page.submit();assert.equal(cancelled.calls.generate.length,0);
 const pending=gate(),changed=pageFixture(t,{quote:()=>pending.promise});const waiting=changed.page.submit();changed.setOwner('bob');pending.resolve(quote());await waiting;assert.equal(changed.calls.generate.length,0);assert.equal(changed.calls.modals.length,0);
});

test('真实Page：视频擦除先明确准备并使用核验副本，准备未知不会重发',async t=>{
 const env=pageFixture(t,{tool:'erase'});env.page.addRegion();await env.page.submit();assert.equal(env.calls.quote.length,0);assert.match(env.page.data.error,/准备/);
 await env.page.prepareSource();assert.equal(env.calls.prepare.length,1);assert.equal(env.page.data.draft.sourceId,id(11));assert.equal(env.page.data.prepared,true);assert.equal(env.page.data.draft.regions.length,1);await env.page.submit();assert.equal(env.calls.generate.length,1);assert.deepEqual(env.calls.generate[0].assetIds,[id(11)]);
 const failed=pageFixture(t,{tool:'erase',prepareVideo:async()=>{failed.calls.prepare.push(id(1));throw new Error('prepare lost');}});failed.page.addRegion();await failed.page.prepareSource();await failed.page.prepareSource();assert.equal(failed.calls.prepare.length,1);assert.equal(failed.page.data.unknown,true);assert.equal(processing.readPreparation(failed.native,'alice',id(1)).state,'unknown');
});

test('源素材选择取消或确认同一素材时保留区域与裁剪范围，换源才重置',async t=>{
 const env=pageFixture(t,{tool:'erase'});env.page.addRegion();const value=env.page.data.draft;Object.assign(value.settings,{start:2,end:8});env.page.render(value);env.page.selectSource();env.page.onHide();env.page.visible=true;await env.page.load();assert.equal(env.page.data.draft.regions.length,1);assert.equal(env.page.data.draft.settings.start,2);assert.equal(env.page.data.draft.settings.end,8);
 const changed=env.page.applySelection(env.page.data.draft,[id(3)],'source');assert.equal(changed.regions.length,0);assert.equal(changed.settings.start,0);
});

test('真实Page：未知处理重开只读核对，隐藏成功仍保存taskId并恢复原任务',async t=>{
 const unknown=pageFixture(t,{generate:async input=>{unknown.calls.generate.push(input);throw new Error('lost');}});await unknown.page.submit();assert.equal(unknown.page.data.unknown,true);unknown.page.onHide();unknown.page.visible=true;await unknown.page.load();await unknown.page.submit();assert.equal(unknown.calls.generate.length,1);
 const pending=gate(),entered=gate(),hidden=pageFixture(t,{generate:async input=>{hidden.calls.generate.push(input);entered.resolve();return pending.promise;}});const posting=hidden.page.submit();await entered.promise;hidden.page.onHide();pending.resolve(task());await posting;assert.equal(hidden.page.data.task,null);assert.equal(hidden.page.ledger.latest('alice','quality'),id(20));hidden.page.visible=true;await hidden.page.load();assert.equal(hidden.page.data.taskId,id(20));assert.equal(hidden.calls.generate.length,1);
});

test('真实Page：剪辑编辑与排序生效，原任务query恢复不自动报价或提交，失效输入只读',async t=>{
 const env=pageFixture(t,{tool:'editor'});const more=env.page.applySelection(env.page.data.draft,[id(1)],'clips');env.page.render(more);const second=env.page.data.draft.clips[1];env.page.changeClip(field('start','5',{uid:second.uid,track:'video'}));env.page.changeClip(field('speed','2',{uid:second.uid,track:'video'}));env.page.moveClip(tap({uid:second.uid,track:'video',direction:'-1'}));await env.page.submit();assert.equal(env.calls.generate[0].clips[0].start,5);assert.equal(env.calls.generate[0].clips[0].speed,2);
 const original=task('editor',{...processing.processingInput(draft('editor',{clips:[clip(1,{start:1,end:10,speed:2})],audioTracks:[clip(2,{end:8,offset:1})]}),allAssets())}),restored=pageFixture(t,{tool:'quality'});restored.setTask(original);restored.page.queryTaskId=original.id;await restored.page.load();assert.equal(restored.page.data.draft.tool,'editor');assert.equal(restored.page.data.draft.clips[0].start,1);assert.equal(restored.calls.quote.length,0);assert.equal(restored.calls.generate.length,0);
 const stale=pageFixture(t,{tool:'quality'});stale.setTask(task('quality',{assetIds:[id(99)]}));stale.page.queryTaskId=id(20);await stale.page.load();assert.equal(stale.page.data.restorationBlocked,true);await stale.page.submit();assert.equal(stale.calls.generate.length,0);
});

test('私有预览按需下载，隐藏不回填旧媒体；音频由用户点击后打开文件导出',async t=>{
 const waiting=gate(),env=pageFixture(t,{media:()=>waiting.promise});const output=asset(42,{kind:'audio',mime:'audio/wav',name:'真实原音.wav'});env.page.setData({taskId:id(20)});env.page.syncTask(task('extract-audio',{outputs:[output]}));assert.equal(env.calls.media.length,0);const previewing=env.page.preview(tap({id:output.id}));env.page.onHide();waiting.resolve('/tmp/private.wav');await previewing;assert.equal(env.page.data.outputs[0].path,'');
 env.page.visible=true;await env.page.save(tap({id:output.id}));assert.deepEqual(env.calls.shares,['真实原音.wav']);assert.equal(env.calls.save.length,0);
});

test('画布预填严格保留区域/时间线/设置，拒绝超量和非法参数而不默改',()=>{
 const input=processing.processingInput(draft('editor',{clips:[clip(1,{start:2,end:12,speed:2,volume:.4})],audioTracks:[clip(2,{start:1,end:7,offset:2,volume:.3})]}),allAssets());
 const restored=processing.processingFromInput(input,allAssets());assert.equal(restored.clips[0].start,2);assert.equal(restored.clips[0].speed,2);assert.equal(restored.audioTracks[0].offset,2);assert.equal(restored.settings.resolution,input.settings.resolution);
 const pixels={tool:'erase',prompt:'',assetIds:[id(3)],settings:{resolution:'original',ratio:'original',fps:'original',regions:[{unit:'pixels',x:64,y:36,width:128,height:72}]}};
 const regionDraft=processing.processingFromInput(pixels,allAssets());assert.equal(regionDraft.regions[0].x,.1);assert.equal(regionDraft.regions[0].width,.2);
 const aliases=processing.processingFromInput({...pixels,regions:[{unit:'pixels',x:64,y:36,w:128,h:72}],settings:{fps:'30'}},allAssets());assert.equal(aliases.regions[0].width,.2);assert.equal(aliases.settings.fps,30);
 assert.throws(()=>processing.processingFromInput({...input,clips:Array(31).fill(input.clips[0])},allAssets()),/不能自动裁剪/);
 assert.throws(()=>processing.processingFromInput({...pixels,settings:{...pixels.settings,regions:Array(11).fill(pixels.settings.regions[0])}},allAssets()),/不能自动裁剪/);
 for(const settings of [{resolution:'8K'},{fps:24},{count:61},{interval:'2'}])assert.throws(()=>processing.processingFromInput({...input,settings},allAssets()));
 assert.throws(()=>processing.processingFromInput({...input,assetIds:[id(99)]},allAssets()),/不存在/);
 const blank=processing.processingFromInput({tool:'editor',prompt:'',assetIds:[id(1)],settings:{resolution:'original',ratio:'original',fps:'original'}},allAssets());assert.equal(blank.clips.length,0,'未配置时间线不猜测全长片段');
 assert.equal(processing.processingFromInput({tool:'quality',prompt:'',assetIds:[id(1)],settings:{}},allAssets()).settings.interpolation,true);
 assert.equal(processing.processingFromInput({tool:'frames',prompt:'',assetIds:[id(1)],settings:{}},allAssets()).settings.mode,'per-second');
 assert.throws(()=>processing.processingFromInput({tool:'frames',prompt:'',assetIds:[id(3)],settings:{}},allAssets()),/素材类型/);
});

function canvasFixture(t,{tool='quality',input=processing.processingInput(draft(tool,tool==='editor'?{clips:[clip(1)]}:{}),allAssets(),info()),prepareOwner='alice',queryTool=tool,replaceNonce=false,...options}={}){
 let original,store;
 const env=pageFixture(t,{tool,...options,beforeLoad:native=>{store=new transfers.CanvasTransferStore(native,configuration.config.apiBaseUrl);original=store.prepare(prepareOwner,'canvas-one','node-one','source-signature',input);if(replaceNonce)store.prepare(prepareOwner,'canvas-one','node-one','new-signature',input);return {tool:queryTool,canvasId:original.canvasId,nodeId:original.nodeId,nonce:original.nonce};}});
 return {...env,transfer:original,transferStore:store,read:()=>store.read(prepareOwner,original.canvasId,original.nodeId)};
}

test('小程序旧画布处理深链明确拒绝，读取/报价/生成/视频准备均为零',async t=>{
 for(const tool of ['quality','erase','editor']){const env=canvasFixture(t,{tool,input:processing.processingInput(draft('quality'),allAssets(),info())});let reads=0;env.api.assets=async()=>{reads++;return allAssets();};env.api.mediaInfo=async()=>{reads++;return info();};env.page.onShow();await env.page.load();await env.page.submit();await env.page.prepareSource();await env.page.newProcessing();env.page.changeTool(field('tool',0));assert.match(env.page.data.error,/Web/);assert.equal(env.page.data.restorationBlocked,true);assert.equal(env.page.frozen(),true);assert.equal(env.page.data.taskId,'');assert.equal(typeof env.page.applyCanvas,'undefined');assert.equal(env.read().result,undefined);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.generate.length,0);assert.equal(env.calls.prepare.length,0);assert.equal(env.calls.reads.length,0);assert.equal(env.calls.navigate.length,0);assert.equal(reads,0);}
 for(const pageQuery of [{canvasId:'old'},{nodeId:'node'},{nonce:'nonce'}]){const env=pageFixture(t,{pageQuery});await env.page.load();await env.page.submit();assert.match(env.page.data.error,/Web/);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.generate.length,0);}
});

test('真实FFmpeg闭环：小程序输入直接通过后台校验，抽帧/拼图、提音和剪辑生成实际文件',async t=>{
 const {pathToFileURL}=require('node:url'),{promisify}=require('node:util'),{execFile}=require('node:child_process'),fsp=require('node:fs/promises'),os=require('node:os');
 const [{findFfmpeg},{validateMediaTask,executeMediaTask}]=await Promise.all([import(pathToFileURL(path.resolve(__dirname,'../../server/providers/media-files.mjs')).href),import(pathToFileURL(path.resolve(__dirname,'../../server/media-processing.mjs')).href)]);
 const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'yunshu-mp-processing-real-'));t.after(()=>fsp.rm(directory,{recursive:true,force:true}));await fsp.mkdir(path.join(directory,'assets'));const ffmpeg=await findFfmpeg(),run=promisify(execFile);
 await run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=64x48:r=6:d=1','-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-c:a','aac','-t','1','-f','mp4',path.join(directory,'assets',id(1))]);
 const source=asset(1,{duration:1,width:64,height:48,fps:6}),store={assets:new Map([[source.id,source]]),persist:async()=>{}},context={store,dataDir:directory,provider:{config:{ffmpegPath:ffmpeg}},signal:new AbortController().signal};
 const frames=draft('frames');Object.assign(frames.settings,{count:2,contactSheet:true,columns:2});
 const audio=draft('extract-audio');Object.assign(audio.settings,{start:.1,end:.8});
 const editor=draft('editor',{clips:[clip(1,{start:0,end:.5}),clip(1,{uid:'other',start:.5,end:1})]});Object.assign(editor.settings,{resolution:'original',fps:'original'});
 for(const value of [frames,audio,editor]){
  const input=processing.processingInput(value,[source],{}),checked=validateMediaTask(input,store);assert.equal(checked.tool,input.tool);
  const result=await executeMediaTask({...checked,id:id(60+['frames','extract-audio','editor'].indexOf(input.tool))},context);assert.equal(result.mode,'local');assert(result.outputs.length>0);
  for(const output of result.outputs){const bytes=await fsp.readFile(path.join(directory,'assets',output.id));assert(bytes.length>20);assert.equal(output.processing.method,'ffmpeg-local');if(output.mime==='image/png')assert.equal(bytes.toString('ascii',12,16),'IHDR');if(output.mime==='audio/wav')assert.equal(bytes.toString('ascii',0,4),'RIFF');if(output.mime==='video/mp4')assert.equal(bytes.toString('ascii',4,8),'ftyp');}
  if(input.tool==='frames'){assert.equal(result.outputs.filter(output=>!output.contactSheet).length,2);assert(result.outputs.some(output=>output.contactSheet&&output.timestamps.length===2));}
  if(input.tool==='editor')assert(Math.abs(result.outputs[0].duration-1)<.12);
 }
});

test('处理页原生媒体加载错误按当前路径识别，用户再预览强制重拉；文档不假装图片',async t=>{
 const calls=[],env=pageFixture(t,{media:async(value,options)=>{calls.push({id:value.id,refresh:options?.refresh===true});return '/tmp/media-'+calls.length;}});
 await env.page.previewSource();const first=env.page.data.sourcePath;env.page.sourcePreviewError(tap({src:'/tmp/older'}));assert.equal(env.page.data.sourcePath,first);env.page.sourcePreviewError(tap({src:first}));assert.equal(env.page.data.sourcePath,'');await env.page.previewSource();assert.equal(calls[1].refresh,true);assert.equal(env.page.data.sourcePreviewFailed,false);
 const image=asset(43,{mime:'image/png'}),file=asset(44,{mime:'application/json'});env.page.setData({taskId:id(20)});env.page.syncTask(task('quality',{outputs:[image,file]}));assert.equal(env.page.data.outputs[1].type,'file');assert.equal(calls.length,2,'处理结果保持用户主动加载');
 await env.page.preview(tap({id:image.id}));env.page.mediaError(tap({id:image.id,src:env.page.data.outputs[0].path}));assert.equal(env.page.data.outputs[0].path,'');await env.page.preview(tap({id:image.id}));assert.equal(calls[3].refresh,true);assert.equal(env.page.data.outputs[0].error,'');assert.equal(env.calls.generate.length+env.calls.quote.length+env.calls.modals.length,0);
});
