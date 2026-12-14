const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if(!build)throw Error('Use miniprogram/scripts/check.mjs');

function fixture(t,name){
  const memory=new Map(),navigation=[];let definition;
  const previousWx=global.wx,previousPage=global.Page;
  const runtimePath=require.resolve(path.join(build,'lib/runtime.js')),pagePath=require.resolve(path.join(build,'pages',name,name+'.js')),previousRuntime=require.cache[runtimePath];
  global.wx={getStorageSync:key=>memory.get(key),setStorageSync:(key,value)=>memory.set(key,structuredClone(value)),removeStorageSync:key=>memory.delete(key),navigateTo:value=>navigation.push(value.url),switchTab:value=>navigation.push(value.url),request:()=>{throw Error('UI action must not call API');}};
  global.Page=value=>{definition=value;};
  require.cache[runtimePath]={id:runtimePath,filename:runtimePath,loaded:true,exports:{configurationError:()=>'',getAuth:()=>({snapshot:()=>({authenticated:true,ownerId:'user_ui'})}),getWorkspace:()=>{throw Error('UI action must not call API');}}};
  delete require.cache[pagePath];require(pagePath);
  t.after(()=>{delete require.cache[pagePath];if(previousRuntime)require.cache[runtimePath]=previousRuntime;else delete require.cache[runtimePath];global.wx=previousWx;global.Page=previousPage;});
  const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value);}};
  page.owner='user_ui';page.visible=true;page.data.authenticated=true;
  return {page,memory,navigation};
}
test('创作折叠只改变视图，完整参数各出现一次；高级参数失效时自动展开并禁止提交',t=>{
  const {page,memory}=fixture(t,'create');
  const {blankCreation,applyModel}=require(path.join(build,'lib/creation.js'));
  const model={id:'ui-image',name:'图片模型',kind:'image',protocol:'openai-images',executionMode:'live',capabilities:{ratios:['1:1'],resolutions:['1k'],durations:[],maxImages:9,maxVideos:0,maxAudio:0},paramSchema:{aspect_ratio:{type:'enum',enum:['1:1'],required:true},resolution:{type:'enum',enum:['1k'],required:true},seed:{type:'int',min:0,max:10,default:1},negative_prompt:{type:'string'}}};
  page.catalog={images:[model],videos:[]};
  page.update(applyModel(blankCreation('image'),model));
  const all=page.data.parameterFields.map(x=>x.key).sort(),grouped=[...page.data.basicParameterFields,...page.data.extraParameterFields].map(x=>x.key).sort();
  assert.deepEqual(grouped,all);assert.equal(new Set(grouped).size,grouped.length);
  assert(page.data.basicParameterFields.every(x=>x.required||['mode','aspect_ratio','ratio','resolution','size','duration','audio','generate_audio'].includes(x.key)));
  assert.equal(page.data.moreSettings,false);assert.equal(page.data.unavailable,false);
  const draft=structuredClone(page.data.draft),saved=JSON.stringify([...memory]);
  page.toggleSettings();page.toggleRoles();page.toggleSettings();
  assert.deepEqual(page.data.draft,draft);assert.equal(JSON.stringify([...memory]),saved);assert.equal(page.data.showRoles,true);
  page.update({...draft,providerParams:{...draft.providerParams,seed:99}});
  assert.equal(page.data.moreSettings,true);assert.equal(page.data.unavailable,true);assert(page.data.extraParameterFields.find(x=>x.key==='seed').invalid);
});
test('首页保留图视频直达与主要工具，移除旧画布跳转；更多工具不请求服务',t=>{
  const {page,navigation,memory}=fixture(t,'home');
  page.toggleTools();assert.equal(page.data.moreTools,true);assert.deepEqual(navigation,[]);
  page.openTool({currentTarget:{dataset:{target:'image'}}});assert.equal(navigation.at(-1),'/pages/create/create');assert.equal(memory.get('yunshu.mp.create.tool:user_ui'),'image');
  page.openTool({currentTarget:{dataset:{target:'video'}}});assert.equal(memory.get('yunshu.mp.create.tool:user_ui'),'video');
  const count=navigation.length;page.openTool({currentTarget:{dataset:{target:'canvas'}}});assert.equal(navigation.length,count);
  page.data.authenticated=false;page.openTool({currentTarget:{dataset:{target:'director'}}});assert.equal(navigation.at(-1),'/pages/login/login');
});
test('账号详情折叠不影响身份或账单入口；当前页面注册和直接入口不含画布',t=>{
  const {page,navigation}=fixture(t,'profile');
  page.data.ownerId='user_ui';page.toggleAccount();assert.equal(page.data.showAccount,true);assert.equal(page.data.ownerId,'user_ui');
  page.workspace({currentTarget:{dataset:{target:'account'}}});assert.equal(navigation.at(-1),'/pages/account/account');
  const count=navigation.length;page.workspace({currentTarget:{dataset:{target:'canvas'}}});assert.equal(navigation.length,count);
  const root=path.join(__dirname,'..'),app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'));
  assert.equal(app.pages.length,21);assert(!app.pages.includes('pages/canvas/canvas'));
  for(const name of ['home','profile'])assert.doesNotMatch(fs.readFileSync(path.join(root,'pages',name,name+'.wxml'),'utf8'),/data-target="canvas"/);
});
