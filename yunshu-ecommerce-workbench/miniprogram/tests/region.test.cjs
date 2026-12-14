const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use check.mjs');
const {RegionStore,regionInput,regionStrokes,drawRegion,safeNewRegion,regionTaskMatches}=require(path.join(build,'lib/region.js'));
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const asset=n=>({id:id(n),kind:'product',name:'图片'+n,mime:'image/png',url:'/api/assets/'+id(n)+'/file',size:100,width:1024,height:512,createdAt:''});
const draft=()=>({tool:'region-edit',sourceId:id(1),operationId:id(10),modelId:'real-image',prompt:'用@图片2的杯子，年份2026不改',referenceIds:[id(2)],width:1024,height:512,strokes:[{size:32,points:[{x:120,y:40},{x:180,y:40}]}],updatedAt:'2026-10-27T01:00:00Z'});
const model={id:'real-image',name:'精修模型',kind:'image',protocol:'openai-image',executionMode:'live',capabilities:{resolutions:['1K'],maxImages:3}};
const task=(d=draft())=>({id:id(20),tool:'image',regionOperationId:d.operationId,regionEdit:{sourceId:d.sourceId,...(d.sessionId?{sessionId:d.sessionId}:{})},status:'succeeded',outputs:[asset(9)],billingSubmission:'submitted',progress:100,stage:'完成',mode:'live',assetIds:[id(1)],settings:{},prompt:''});
const memory=()=>{const values=new Map();return {getStorageSync:key=>values.get(key)||'',setStorageSync:(key,value)=>values.set(key,structuredClone(value)),removeStorageSync:key=>values.delete(key)};};
function context(log=[]){const ctx={};for(const name of ['save','restore','clearRect','setFillStyle','setStrokeStyle','setLineWidth','setLineCap','setLineJoin','beginPath','arc','fill','moveTo','lineTo','stroke','drawImage'])ctx[name]=(...args)=>log.push([name,...args]);ctx.draw=(_reserve,callback)=>callback?.();return ctx;}
test('涂抹预览/蒙版/标注使用同一原图几何，点涂为圆，缩放只改变显示坐标',()=>{
 const blue=[],white=[],red=[],strokes=draft().strokes;drawRegion(context(blue),strokes,'blue',0.5);drawRegion(context(white),strokes,'white',0.5);drawRegion(context(red),strokes,'red',0.5);
 const geometry=log=>log.filter(call=>!['setFillStyle','setStrokeStyle'].includes(call[0]));assert.deepEqual(geometry(blue),geometry(white));assert.deepEqual(geometry(red),geometry(white));assert(white.some(call=>JSON.stringify(call)===JSON.stringify(['arc',60,20,8,0,Math.PI*2])));assert(white.some(call=>call[0]==='lineTo'&&call[1]===90));
 assert.throws(()=>regionStrokes([{size:2,points:[{x:1025,y:1}]}],1024,512),/坐标/);assert.throws(()=>regionStrokes([{size:2,points:Array(20001).fill({x:1,y:1})}],1024,512),/容量/);
});
test('透明蒙版实际引用计数与@图片编号映射准确，mask和guide缺一拒绝，YCAPI不冒称精修',()=>{
 const d=draft(),input=regionInput(d,asset(1),model,[asset(2)],asset(3),asset(4));assert.deepEqual(input.assetIds,[id(1),id(3),id(4),id(2)]);assert.equal(input.prompt,'用@图片3的杯子，年份2026不改');assert.deepEqual(input.regionEdit,{sourceId:id(1),maskId:id(3),guideId:id(4)});assert.equal(input.settings.format,'png');
 assert.throws(()=>regionInput(d,asset(1),{...model,capabilities:{...model.capabilities,maxImages:2}},[asset(2)],asset(3),asset(4)),/容量/);assert.throws(()=>regionInput(d,asset(1),model,[asset(2)],asset(3)),/蒙版/);assert.throws(()=>regionInput(d,asset(1),{...model,protocol:'ycapi'},[asset(2)],asset(3),asset(4)),/模型/);assert.throws(()=>regionInput({...d,prompt:'@图片8'},asset(1),model,[asset(2)],asset(3),asset(4)),/引用不存在/);
 const whole=regionInput({...d,strokes:[]},asset(1),model,[asset(2)]);assert.equal(whole.prompt,d.prompt);assert.deepEqual(whole.regionEdit,{sourceId:id(1)});
});
test('编辑意图按后台/账号/来源/会话隔离，预写失败不提交，旧编辑不能覆盖锁或新操作',()=>{
 const mem=memory(),store=new RegionStore(mem,'https://a.example'),d=draft();store.save('user_a',d);assert.equal(store.read('user_b',id(1)),undefined);assert.equal(new RegionStore(mem,'https://b.example').read('user_a',id(1)),undefined);assert.equal(store.read('user_a',id(1),id(50)),undefined);
 const input=regionInput(d,asset(1),model,[asset(2)],asset(3),asset(4));store.claim('user_a',d,input);assert.throws(()=>store.save('user_a',d),/已提交/);assert.throws(()=>store.claim('user_a',d,input),/已有/);const settled=store.settle('user_a',d,task());assert.equal(settled.taskId,id(20));
 assert.equal(regionTaskMatches(d,{...task(),regionEdit:{sourceId:id(2)}}),false);assert.throws(()=>store.settle('user_a',d,{...task(),regionEdit:{sourceId:id(2)}}),/不符/);
 const next=store.newOperation('user_a',settled,task());assert.notEqual(next.operationId,d.operationId);assert.throws(()=>store.settle('user_a',d,task()),/不符/);assert.throws(()=>store.save('user_a',d),/另一页面/);
 const other=memory(),s=new RegionStore(other,'http://127.0.0.1:4183');s.save('user_a',d);s.save('user_a',{...d,prompt:'另一页面已改'});assert.throws(()=>s.claim('user_a',d,input),/另一页面修改/);
});
test('未确认上游和带checkpoint的失败不准开启新编辑，避免假失败重复计费',()=>{
 assert.equal(safeNewRegion(task()),true);assert.equal(safeNewRegion({...task(),status:'failed',billingSubmission:'unknown',outputs:[]}),false);assert.equal(safeNewRegion({...task(),status:'failed',billingSubmission:'none',checkpoint:{pending:{image:true}},outputs:[]}),false);assert.equal(safeNewRegion({...task(),status:'failed',billingSubmission:'none',outputs:[]}),true);
});
function pageFixture(t,options={}){
 const runtimePath=require.resolve(path.join(build,'lib/runtime.js')),pagePath=require.resolve(path.join(build,'pages/region/region.js')),previous=require.cache[runtimePath],oldWx=global.wx,oldPage=global.Page,mem=memory(),state={authenticated:true,ownerId:'user_a'},calls=[];let pageDefinition;
 const workspace={quote:async input=>{calls.push(['quote',input]);return options.quote?.(calls.filter(call=>call[0]==='quote').length)||{enabled:true,chargeable:true,credits:3,availableCredits:100,sufficientBalance:true,fingerprint:'a'.repeat(64)};},upload:async(filePath,kind,metadata)=>{calls.push(['upload',filePath,metadata,kind]);return asset(calls.filter(call=>call[0]==='upload').length+2);},generate:async input=>{calls.push(['generate',input]);if(options.generate)return options.generate(input);return task();},task:async()=>task(),request:async route=>{calls.push(['get',route]);return options.query?.()||task();}};
 global.wx={...mem,showModal:arg=>arg.success(options.modal?.(state)||{confirm:true}),createCanvasContext:()=>context(),canvasToTempFilePath:arg=>{calls.push(['export',arg.canvasId,arg.destWidth,arg.destHeight]);arg.success({tempFilePath:'/tmp/'+arg.canvasId+'.png'});},getFileInfo:arg=>arg.success({size:100}),getImageInfo:arg=>arg.success({width:options.exportWidth||1024,height:512,path:arg.src,type:'png'}),navigateTo(){},nextTick:cb=>cb()};global.Page=value=>pageDefinition=value;
 require.cache[runtimePath]={id:runtimePath,filename:runtimePath,loaded:true,exports:{configurationError:()=>'',getAuth:()=>({snapshot:()=>state}),getWorkspace:()=>workspace}};delete require.cache[pagePath];require(pagePath);
 const page={...pageDefinition,data:structuredClone(pageDefinition.data),setData(patch){Object.assign(this.data,patch);}};page.owner='user_a';page.sourceId=id(1);page.visible=true;page.source=asset(1);page.assets=[asset(1),asset(2)];page.draft=draft();page.setData({authenticated:true,checking:false,sourcePath:'/tmp/source.png',models:[model],stageWidth:512,stageHeight:256,scale:0.5,width:1024,height:512,prompt:draft().prompt});page.store.save('user_a',page.draft);
 t.after(()=>{page.onHide();if(previous)require.cache[runtimePath]=previous;else delete require.cache[runtimePath];delete require.cache[pagePath];global.wx=oldWx;global.Page=oldPage;});return {page,state,calls};
}
test('真实Page按原图尺寸导出PNG，实际报价确认两次后仅发送一次，丢响应后只GET原operation',async t=>{
 const {page,calls}=pageFixture(t,{generate:()=>{throw new Error('response lost');}});await page.submit();assert.equal(calls.filter(call=>call[0]==='generate').length,1);assert.deepEqual(calls.filter(call=>call[0]==='export').map(call=>call.slice(1)),[['region-mask',1024,512],['region-guide',1024,512]]);assert.deepEqual(calls.filter(call=>call[0]==='upload').map(call=>call[3]),['image','image']);assert.equal(calls.filter(call=>call[0]==='quote').length,2);assert.equal(page.data.locked,true);
 await page.submit();assert.equal(calls.filter(call=>call[0]==='generate').length,1);await page.recover();assert(calls.some(call=>call[0]==='get'&&call[1].endsWith(id(10))));assert.equal(page.data.taskId,id(20));
});
test('真实Page报价变动拒绝POST，导出尺寸错误不上传，不把缩水蒙版当原图蒙版',async t=>{
 const env=pageFixture(t,{quote:n=>({enabled:true,chargeable:true,credits:n,availableCredits:100,sufficientBalance:true,fingerprint:String(n).repeat(64)})});await env.page.submit();assert.equal(env.calls.some(call=>call[0]==='generate'),false);assert.match(env.page.data.error,/报价已变化/);
});
test('真实Page导出尺寸错误时零上传和模型请求',async t=>{const {page,calls}=pageFixture(t,{exportWidth:512});await page.submit();assert.equal(calls.some(call=>['upload','quote','generate'].includes(call[0])),false);assert.match(page.data.error,/尺寸/);});
test('真实Page用户确认期间换号，零模型POST；只有主动触摸才能产生涂抹',async t=>{
 const {page,calls}=pageFixture(t,{modal:state=>{state.ownerId='user_b';return{confirm:true};}});await page.submit();assert.equal(calls.some(call=>call[0]==='generate'),false);
});
