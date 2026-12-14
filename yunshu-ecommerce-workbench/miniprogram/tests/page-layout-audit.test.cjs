const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use check.mjs');
const {ImagePreviewQueue}=require(path.join(build,'pages/shared/image-preview-queue.js'));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const id=n=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const asset=n=>({id:id(n),name:'生成图片'+n,mime:'image/png',kind:'product',url:'/api/assets/'+id(n)+'/file',size:100,width:1024,height:512,createdAt:'2026-10-28T00:00:00Z'});
test('实际图片队列清空/换代不能释放真实并发槽位，失败仅显式重试带refresh',async()=>{
 let generation=0,visible=true,active=0,maximum=0;const calls=[],pending=[];
 const queue=new ImagePreviewQueue(request=>visible&&request.generation===generation,async(request,refresh)=>{active++;maximum=Math.max(maximum,active);calls.push([request.asset.id,request.generation,refresh]);const job=gate();pending.push(job);try{await job.promise;}finally{active--;}});
 const batch=()=>[1,2,3,4].map(n=>({asset:asset(n),owner:'alice',identity:0,generation}));queue.replace(batch());assert.equal(calls.length,2);
 visible=false;queue.clear();generation++;visible=true;queue.replace(batch());assert.equal(calls.length,2);
 pending[0].resolve();await tick();assert.equal(calls.length,3);assert.equal(calls[2][1],1);assert.equal(maximum,2);
 visible=false;queue.clear();for(const job of pending)job.resolve();await tick();assert.equal(calls.length,3);
 visible=true;queue.replace([batch()[0]]);pending.at(-1).reject(new Error('network'));await tick();assert.equal(queue.failures.has(id(1)),true);
 queue.replace([batch()[0]]);assert.equal(calls.length,4);queue.retryFailures();queue.replace([batch()[0]]);assert.equal(calls.length,5);assert.equal(calls.at(-1)[2],true);pending.at(-1).resolve();await tick();
});
function regionFixture(windowWidth){
 const memory=new Map(),source=asset(1),state={authenticated:true,ownerId:'alice'},native={getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,structuredClone(value)),removeStorageSync:key=>memory.delete(key),getWindowInfo:()=>({windowWidth}),getImageInfo:options=>options.success({width:1024,height:512}),nextTick:()=>{}};
 const api={assets:async()=>[source],models:async()=>({images:[],videos:[]}),media:async()=>'/tmp/source.png'};let definition;
 vm.runInNewContext(fs.readFileSync(path.join(build,'pages/region/region.js'),'utf8'),{exports:{},wx:native,Page:value=>definition=value,Date,Error,Math,require:name=>{if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));
  if(name.endsWith('/runtime'))return{configurationError:()=>'',getAuth:()=>({snapshot:()=>state}),getWorkspace:()=>api};
  if(name.endsWith('/config'))return{config:{apiBaseUrl:'https://layout.example.test'}};
  if(['/creation','/asset-selection','/task-poller','/region'].some(part=>name.endsWith(part)))return require(path.join(build,'lib',path.basename(name)+'.js'));
  throw new Error(name);
 }});
 const page={...definition,data:structuredClone(definition.data),setData(patch){Object.assign(this.data,patch);}};page.owner='alice';page.sourceId=source.id;page.visible=true;return page;
}
test('真实region加载在320/375/768宽度按页面和卡片实际padding收缩，显示坐标与原图同比例',async()=>{
 const styles=fs.readFileSync(path.join(__dirname,'../app.wxss'),'utf8');
 const padding=selector=>{const match=styles.match(new RegExp('\\.'+selector+'\\s*\\{[^}]*padding:\\s*(\\d+)rpx'));assert(match,'布局padding必须可核对');return Number(match[1]);};
 const horizontalRpx=2*(padding('page')+padding('card')+1); // Actual card border is 1rpx per side.
 for(const width of [320,375,768]){const page=regionFixture(width);await page.load();assert.equal(page.data.error,'');assert.equal(page.data.sourcePath,'/tmp/source.png');const contentWidth=width*(1-horizontalRpx/750);assert(page.data.stageWidth+2*width/750<=contentWidth,'画布含边框不能超出真实内容宽度');assert.equal(page.data.stageWidth/page.data.width,page.data.scale);assert.equal(page.data.stageHeight/page.data.height,page.data.scale);const point=page.point({touches:[{x:page.data.stageWidth/2,y:page.data.stageHeight/2}],changedTouches:[]});assert.deepEqual({...point},{x:512,y:256});}
});
