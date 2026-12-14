const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const motion=require(path.join(build,'lib/motion.js'));
function clock(){let counter=0;const pending=new Map(),all=new Map();return{pending,all,set(callback,ms){const id=++counter;pending.set(id,{callback,ms});all.set(id,callback);return id;},clear(id){pending.delete(id);},tick(){for(const[id,item]of [...pending]){pending.delete(id);item.callback();}}};}
function memory(){const items=new Map();return{items,getStorageSync:k=>items.get(k),setStorageSync:(k,v)=>items.set(k,v)};}
test('动效偏好只存本机呈现布尔值，损坏或不可读存储不申请任何业务能力',()=>{
  const store=memory();assert.equal(motion.getMotionPreference(store),false);motion.setMotionPreference(store,true);assert.equal(motion.getMotionPreference(store),true);assert.equal(store.items.size,1);assert.equal(store.items.get(motion.MOTION_PREFERENCE_KEY),true);
  motion.setMotionPreference(store,false);assert.equal(motion.getMotionPreference(store),false);
  assert.equal(motion.getMotionPreference({getStorageSync(){throw Error('unavailable');}}),true);
  assert.throws(()=>motion.setMotionPreference({getStorageSync:()=>false},true),/保存/);
});
test('呈现进入/退出只有200ms状态计时，不延迟逻辑操作；隐藏后卸载',()=>{
  const scheduler=clock(),states=[],presence=new motion.MotionPresence({scheduler,reduced:()=>false,publish:state=>states.push(state)});
  presence.show();assert.deepEqual(presence.snapshot(),{mounted:true,phase:'entering'});assert.equal([...scheduler.pending.values()][0].ms,200);
  scheduler.tick();assert.deepEqual(presence.snapshot(),{mounted:true,phase:'open'});
  presence.hide();assert.deepEqual(presence.snapshot(),{mounted:true,phase:'leaving'});scheduler.tick();assert.deepEqual(presence.snapshot(),{mounted:false,phase:'hidden'});assert.equal(scheduler.pending.size,0);assert.equal(states.length,4);
});
test('快速反向开关、同步恢复和离页reset取消旧回调，不出现幽灵面板',()=>{
  const scheduler=clock(),states=[],presence=new motion.MotionPresence({scheduler,reduced:()=>false,publish:state=>states.push(state)});
  presence.show();const oldEnter=[...scheduler.all.values()][0];presence.hide();const oldLeave=[...scheduler.all.values()][1];presence.show();assert.equal(scheduler.pending.size,1);
  oldEnter();oldLeave();assert.equal(presence.snapshot().phase,'entering');scheduler.tick();assert.equal(presence.snapshot().phase,'open');
  presence.hide();const stale=[...scheduler.all.values()].at(-1);presence.reset();const count=states.length;stale();assert.equal(states.length,count);assert.equal(scheduler.pending.size,0);assert.equal(presence.snapshot().mounted,false);
  presence.sync(true);assert.equal(presence.snapshot().phase,'open');presence.hide();assert.equal(presence.snapshot().phase,'leaving');scheduler.tick();assert.equal(presence.snapshot().mounted,false);
});
test('减少动态模式同步完成且零计时器；偏好变化finish立即落到最新目标',()=>{
  const scheduler=clock();let reduced=true;const presence=new motion.MotionPresence({scheduler,reduced:()=>reduced,publish:()=>{}});
  presence.show();assert.equal(presence.snapshot().phase,'open');presence.hide();assert.equal(presence.snapshot().phase,'hidden');assert.equal(scheduler.all.size,0);
  reduced=false;presence.show();assert.equal(scheduler.pending.size,1);reduced=true;presence.finish();assert.equal(presence.snapshot().phase,'open');assert.equal(scheduler.pending.size,0);presence.hide();assert.equal(presence.snapshot().mounted,false);
});
function profileFixture(){
  const native=memory(),scheduler=clock(),calls={restore:0,requests:0},state={authenticated:true,initialized:true,checking:false,busy:false,ownerId:'user_a',profile:{nickname:'微信用户',contacts:{wechat:{bound:true}}},wechatConfigured:true,error:''};let definition;
  const auth={restore:async()=>calls.restore++,subscribe:callback=>{callback(state);return()=>{};}};
  class Presence extends motion.MotionPresence{constructor(options){super({...options,scheduler});}}
  vm.runInNewContext(fs.readFileSync(path.join(build,'pages/profile/profile.js'),'utf8'),{exports:{},Page:value=>definition=value,wx:native,require:name=>{
    if(name.endsWith('/motion'))return{...motion,MotionPresence:Presence};if(name.endsWith('/runtime'))return{getAuth:()=>auth,configurationError:()=>''};if(name.endsWith('/config'))return{policiesReady:()=>true};throw Error(name);
  }});
  const page={...definition,data:structuredClone(definition.data),setData(update){Object.assign(this.data,update);}};page.onLoad();return{page,native,scheduler,calls};
}
test('真实profile只切显示偏好，快速展开与离页重回保持逻辑目标且不刷新账号/草稿',()=>{
  const {page,native,scheduler,calls}=profileFixture();page.onShow();const baseline=calls.restore;
  page.toggleAccount();assert.equal(page.data.showAccount,true);assert.equal(page.data.accountMotion.phase,'entering');assert.equal(scheduler.pending.size,1);
  page.onHide();assert.equal(scheduler.pending.size,0);page.onShow();assert.equal(page.data.accountMotion.phase,'open');page.toggleAccount();assert.equal(page.data.showAccount,false);scheduler.tick();assert.equal(page.data.accountMotion.mounted,false);
  const before=calls.restore;page.changeMotion({detail:{value:true}});assert.equal(page.data.reduceMotion,true);assert.equal(motion.getMotionPreference(native),true);assert.equal(calls.restore,before);assert.equal(calls.restore,baseline+1);
  page.toggleAccount();assert.equal(page.data.accountMotion.phase,'open');assert.equal(scheduler.pending.size,0);page.onUnload();assert.equal(scheduler.pending.size,0);
});
test('全部注册页面显式接减少动态偏好，全局页面动画不产生transform定位容器',()=>{
  const root=path.resolve(__dirname,'..'),app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'));
  for(const route of app.pages){const file=path.join(root,route+'.wxml');let content=fs.readFileSync(file,'utf8');content=content.replace(/<include\s+src="([^"]+)"\s*\/>/g,(_,relative)=>fs.readFileSync(path.resolve(path.dirname(file),relative),'utf8'));assert.match(content,/motion-page/,route);assert.match(content,/reduceMotion\s*\?\s*'motion-reduced'/,route);}
  const css=fs.readFileSync(path.join(root,'app.wxss'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');const pageIn=/@keyframes yunshu-page-in\s*\{([^@]+?)\n/.exec(css)?.[0];assert(pageIn);assert.doesNotMatch(pageIn,/transform/);assert.match(css,/@media\s*\(prefers-reduced-motion:reduce\)/);assert.doesNotMatch(css,/\binfinite\b|transition:\s*all/);
});
