const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs'), vm = require('node:vm');
const build = process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if (!build) throw new Error('请使用 node miniprogram/scripts/check.mjs 运行测试');
const { readAssetSelection, writeAssetSelection, clearAssetSelection, assetCategory, defaultMaterialRole, filterAssets, validateNativeUpload } = require(path.join(build, 'lib/asset-selection.js'));
function storage() { const values = new Map(); return { values, getStorageSync: key => values.get(key), setStorageSync: (key, value) => values.set(key, value), removeStorageSync: key => values.delete(key) }; }
const asset = (id, mime, rest = {}) => ({ id, mime, kind: 'product', name: '商品 ' + id, url: '/api/assets/' + id + '/file', size: 20, createdAt: '2026-10-27', ...rest });

test('素材确认选择按账号隔离，保留用途且不保存私有URL或凭据', () => {
  const cache = storage();
  writeAssetSelection(cache, 'user_a', { assetIds: ['image_a', 'video_a'], assetRoles: { image_a: 'person', video_a: 'reference' }, token: 'must-not-be-stored', url: 'private-url' });
  assert.deepEqual(readAssetSelection(cache, 'user_b'), { assetIds: [], assetRoles: {} });
  assert.deepEqual(readAssetSelection(cache, 'user_a'), { assetIds: ['image_a', 'video_a'], assetRoles: { image_a: 'person', video_a: 'reference' } });
  assert.equal(JSON.stringify([...cache.values.values()]).includes('must-not-be-stored'), false);
  clearAssetSelection(cache, 'user_a'); assert.deepEqual(readAssetSelection(cache, 'user_a'), { assetIds: [], assetRoles: {} });
});

test('匿名身份不能访问选择缓存，损坏记录去重并移除非法ID和用途', () => {
  const cache = storage();
  for (const owner of ['', 'anonymous', '../other']) assert.throws(() => readAssetSelection(cache, owner), /请先登录/);
  writeAssetSelection(cache, 'local', { assetIds: ['authenticated-local-image'], assetRoles: {} });
  assert.deepEqual(readAssetSelection(cache, 'local').assetIds, ['authenticated-local-image']);
  writeAssetSelection(cache, 'user_a', { assetIds: ['same', 'same', '../other', 'missing-role'], assetRoles: { same: 'invalid', '../other': 'product', unselected: 'person' } });
  assert.deepEqual(readAssetSelection(cache, 'user_a'), { assetIds: ['same', 'missing-role'], assetRoles: {} });
  const failed = { ...cache, setStorageSync() { throw new Error('device-cache-full'); } };
  assert.throws(() => writeAssetSelection(failed, 'user_a', { assetIds: [], assetRoles: {} }), /device-cache-full/);
});

test('素材按真实MIME筛选、搜索和归档状态区分，视频音频用途不会误作图片', () => {
  const items = [asset('one', 'image/png', { alias: '@商品1' }), asset('two', 'video/mp4', { kind: 'reference' }), asset('three', 'audio/wav', { kind: 'audio' }), asset('hidden', 'image/png', { archived: true })];
  assert.deepEqual(filterAssets(items, 'all').map(item => item.id), ['one', 'two', 'three']);
  assert.deepEqual(filterAssets(items, 'image', '@商品1').map(item => item.id), ['one']);
  assert.deepEqual(filterAssets(items, 'video').map(item => item.id), ['two']);
  assert.equal(assetCategory(items[1]), 'video'); assert.equal(defaultMaterialRole(items[1]), 'reference'); assert.equal(defaultMaterialRole(items[2]), 'audio');
  assert.equal(defaultMaterialRole(asset('frame', 'image/png', { kind: 'frame' })), 'reference');
  assert.equal(defaultMaterialRole(asset('neutral', 'image/png', { kind: 'image' })), 'reference');
  for(const kind of ['product','person','background'])assert.equal(defaultMaterialRole(asset(kind,'image/png',{kind})),kind);
});

test('图片20MB和视频100MB边界按文件实际大小预检，空文件及错误媒体类型拒绝', () => {
  assert.doesNotThrow(() => validateNativeUpload({ tempFilePath: 'wxfile://image.jpg', size: 20 * 1024 * 1024, fileType: 'image' }, 'image'));
  assert.doesNotThrow(() => validateNativeUpload({ tempFilePath: 'wxfile://video.mp4', size: 100 * 1024 * 1024, fileType: 'video' }, 'video'));
  assert.throws(() => validateNativeUpload({ tempFilePath: 'wxfile://image.jpg', size: 20 * 1024 * 1024 + 1 }, 'image'), /20 MB/);
  assert.throws(() => validateNativeUpload({ tempFilePath: 'wxfile://video.mp4', size: 100 * 1024 * 1024 + 1 }, 'video'), /100 MB/);
  assert.throws(() => validateNativeUpload({ tempFilePath: 'wxfile://empty.jpg', size: 0 }, 'image'), /非空/);
  assert.throws(() => validateNativeUpload({ tempFilePath: 'wxfile://wrong.mp4', size: 12, fileType: 'video' }, 'image'), /类型不符/);
});

const deferred = () => { let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject}; };
const flush = async () => {for(let i=0;i<70;i++)await Promise.resolve();};
const tap = id => ({currentTarget:{dataset:{id}}});
function pageFixture(t, picker = true, options = {}) {
  const cache = storage();let state = { initialized: true, checking: false, authenticated: true, ownerId: 'user_a' }, listener;
  let assets = [], reply = () => Promise.resolve(assets), definition;
  const updates = [], modals = [], media = [], observers = [], saved = [], previews = [], navigation = [], dataWrites = [];let backCount = 0, activeDownloads = 0, maximumDownloads = 0;
  let mediaReply = options.media || (value => Promise.resolve('wxfile://protected-' + value.id + '.png'));
  const native = { ...cache, getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }), nextTick:callback=>callback(),
    navigateBack: () => { backCount++; },navigateTo:value=>navigation.push(value.url),showToast() {}, showModal: value => modals.push(value), previewImage:value=>previews.push(value) };
  if(options.observer!==false)native.createIntersectionObserver=(_page,settings)=>{
    if(options.observer==='construct-error')throw new Error('native observer unavailable');
    let callback;const observer={settings,selector:'',margins:null,disconnected:false,
      relativeToViewport(value){this.margins=value;return this;},observe(selector,value){if(options.observer==='observe-error')throw new Error('observe failed');this.selector=selector;callback=value;},disconnect(){this.disconnected=true;},emit(id,ratio=1){callback?.({dataset:{id},intersectionRatio:ratio});}};
    observers.push(observer);return observer;
  };
  const api = { assets: () => reply(), updateAsset: async (id, value) => { updates.push({ id, value }); return { ...assets.find(item => item.id === id), ...value }; },
    media:(value,settings)=>{media.push({id:value.id,settings});activeDownloads++;maximumDownloads=Math.max(maximumDownloads,activeDownloads);return Promise.resolve().then(()=>mediaReply(value,settings)).finally(()=>activeDownloads--);},
    saveToAlbum:async value=>{saved.push(value.id);},upload:async()=>options.uploadAsset||asset('uploaded_image','image/png') };
  const auth={snapshot:()=>({...state}),subscribe:fn=>{listener=fn;fn(state);return()=>{listener=undefined;};}};
  const exports={};vm.runInNewContext(fs.readFileSync(path.join(build,'pages/assets/assets-page.js'),'utf8'),{exports,wx:native,Page:value=>{definition=value;},require:name=>{
    if(name.endsWith('/runtime'))return {configurationError:()=>'',getAuth:()=>auth,getWorkspace:()=>api};
    if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));
    if(name.endsWith('/asset-selection'))return require(path.join(build,'lib/asset-selection.js'));throw new Error('Unexpected assets dependency '+name);
  },Date,Math,Error});
  vm.runInNewContext(fs.readFileSync(path.join(build,picker?'pages/assets/picker.js':'pages/assets/assets.js'),'utf8'),{exports:{},require:name=>{if(name==='./assets-page')return exports;throw new Error(name);}});
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { dataWrites.push(value);Object.assign(this.data, structuredClone(value)); } };page.onLoad(options.query);page.active=true;
  t.after(()=>page.onUnload());
  return {cache,page,updates,modals,media,observers,saved,previews,navigation,dataWrites,api,backCount:()=>backCount,activeDownloads:()=>activeDownloads,maximumDownloads:()=>maximumDownloads,latestObserver:()=>observers.at(-1),setAssets(value){assets=value;},setReply(value){reply=value;},setMedia(value){mediaReply=value;},setState(value){state={...state,...value};listener?.(state);}};
}

test('真实素材选择页清空全部后刷新不复活旧选择，确认会把空选择交回创作页', async t => {
  const env = pageFixture(t);
  const image = asset('image_a', 'image/png'); env.setAssets([image]);
  writeAssetSelection(env.cache, 'user_a', { assetIds: [image.id], assetRoles: { [image.id]: 'product' } });
  await env.page.reload(); assert.equal(env.page.data.selectedCount, 1);
  env.page.toggleAsset({ currentTarget: { dataset: { id: image.id } } }); assert.equal(env.page.data.selectedCount, 0);
  await env.page.reload(); assert.equal(env.page.data.selectedCount, 0);
  env.page.confirmSelection();
  assert.deepEqual(readAssetSelection(env.cache, 'user_a'), { assetIds: [], assetRoles: {} }); assert.equal(env.backCount(), 1);
});

test('真实素材页在退出后拒绝迟到列表，不展示旧账号素材或私有预览', async t => {
  const env = pageFixture(t); let resolve;
  env.setReply(() => new Promise(done => { resolve = done; }));
  const loading = env.page.reload();
  env.setState({ authenticated: false, ownerId: '' });
  resolve([asset('private_a', 'image/png')]); await loading;
  assert.deepEqual(env.page.data.assets, []); assert.equal(env.page.data.total, 0); assert.equal(env.page.data.preview, null);
});

test('重命名弹窗等待期间切换账号，确认不能在新账号发送旧素材修改', async t => {
  const env = pageFixture(t, false), image = asset('image_a', 'image/png');
  env.setAssets([image]); await env.page.reload();
  const renaming = env.page.renameAsset({ currentTarget: { dataset: { id: image.id } } }); assert.equal(env.modals.length, 1);
  env.setAssets([]); env.setState({ ownerId: 'user_b' });
  env.modals[0].success({ confirm: true, content: '不该发送的新名称' }); await renaming;
  assert.deepEqual(env.updates, []);
});

const imageList = count => Array.from({length:count},(_,index)=>asset('image_'+index,'image/png'));
const row = (env,id) => env.page.data.assets.find(value=>value.id===id);

test('图片行可见后才鉴权加载临时图，视频音频不自动下载；同一可见事件不重复请求',async t=>{
 const env=pageFixture(t),items=[...imageList(12),asset('video_a','video/mp4'),asset('audio_a','audio/wav')];env.setAssets(items);await env.page.reload();assert.equal(env.media.length,0);const observer=env.latestObserver();assert.equal(observer.settings.observeAll,true);assert.equal(observer.selector,'.thumbnail-target');assert.equal(observer.margins.bottom,180);
 observer.emit('image_0');observer.emit('image_0');observer.emit('video_a');observer.emit('audio_a');await flush();assert.deepEqual(env.media.map(value=>value.id),['image_0']);assert.equal(row(env,'image_0').localUrl,'wxfile://protected-image_0.png');assert.equal(row(env,'image_0').thumbnailState,'ready');assert.equal(row(env,'image_1').localUrl,'');observer.emit('image_0');await flush();assert.equal(env.media.length,1);assert.equal(env.page.data.busyId,'');
 const template=fs.readFileSync(path.resolve(__dirname,'../pages/assets/assets.wxml'),'utf8');assert.match(template,/src="{{item.localUrl}}"/);assert.doesNotMatch(template,/src="{{item.url}}"/);assert.match(template,/catchtap="retryThumbnail"/);
});
test('缩略图最多两路，快速离开视口会删待队列，已开始但离屏的结果不回填',async t=>{
 const items=imageList(8),waits=new Map(items.map(value=>[value.id,deferred()])),env=pageFixture(t,true,{media:value=>waits.get(value.id).promise});env.setAssets(items);await env.page.reload();const observer=env.latestObserver();for(let index=0;index<6;index++)observer.emit('image_'+index);assert.equal(env.media.length,2);assert.equal(env.maximumDownloads(),2);
 observer.emit('image_2',0);observer.emit('image_3',0);observer.emit('image_0',0);waits.get('image_0').resolve('wxfile://offscreen.png');await flush();assert.deepEqual(env.media.map(value=>value.id),['image_0','image_1','image_4']);assert.equal(row(env,'image_0').localUrl,'');waits.get('image_1').resolve('wxfile://one.png');await flush();waits.get('image_4').resolve('wxfile://four.png');waits.get('image_5').resolve('wxfile://five.png');await flush();assert.equal(env.maximumDownloads(),2);assert.equal(env.activeDownloads(),0);assert.deepEqual(env.media.map(value=>value.id),['image_0','image_1','image_4','image_5']);assert.equal(row(env,'image_5').localUrl,'wxfile://five.png');
});
test('图片GET失败不随observer自动重试，不阻断选择保存；显式重试刷新旧临时缓存',async t=>{
 const env=pageFixture(t,true,{media:()=>Promise.reject(new Error('controlled GET failed'))});env.setAssets(imageList(1));await env.page.reload();const observer=env.latestObserver();observer.emit('image_0');await flush();assert.equal(row(env,'image_0').thumbnailState,'failed');assert.equal(env.page.data.error,'');for(let i=0;i<4;i++)observer.emit('image_0');await flush();assert.equal(env.media.length,1);env.page.toggleAsset(tap('image_0'));assert.equal(env.page.data.selectedCount,1);await env.page.saveAsset(tap('image_0'));assert.deepEqual(env.saved,['image_0']);
 env.setMedia(()=>Promise.resolve('wxfile://retried.png'));env.page.retryThumbnail(tap('image_0'));await flush();assert.equal(env.media.length,2);assert.equal(env.media[1].settings.refresh,true);assert.equal(row(env,'image_0').localUrl,'wxfile://retried.png');assert.equal(row(env,'image_0').thumbnailState,'ready');assert.equal(env.page.data.busyId,'');
});
test('原生image错误回退并能显式刷新，迟到旧src错误不能清掉新图',async t=>{
 const env=pageFixture(t);env.setAssets(imageList(1));await env.page.reload();env.latestObserver().emit('image_0');await flush();const original=row(env,'image_0').localUrl;env.page.thumbnailError({currentTarget:{dataset:{id:'image_0',src:original}}});assert.equal(row(env,'image_0').localUrl,'');assert.equal(row(env,'image_0').thumbnailState,'failed');env.latestObserver().emit('image_0');await flush();assert.equal(env.media.length,1);
 env.setMedia(()=>Promise.resolve('wxfile://fresh-native-image.png'));env.page.retryThumbnail(tap('image_0'));await flush();assert.equal(env.media.at(-1).settings.refresh,true);env.page.thumbnailError({currentTarget:{dataset:{id:'image_0',src:original}}});assert.equal(row(env,'image_0').localUrl,'wxfile://fresh-native-image.png');assert.equal(row(env,'image_0').thumbnailState,'ready');
});
test('缩略图临时路径失效后用户点预览同样刷新缓存，正常预览不强制重下',async t=>{
 const env=pageFixture(t);env.setAssets(imageList(1));await env.page.reload();env.latestObserver().emit('image_0');await flush();env.page.thumbnailError({currentTarget:{dataset:{id:'image_0',src:row(env,'image_0').localUrl}}});env.setMedia(()=>Promise.resolve('wxfile://explicit-preview.png'));await env.page.previewAsset(tap('image_0'));assert.equal(env.media.at(-1).settings.refresh,true);assert.equal(env.previews.at(-1).current,'wxfile://explicit-preview.png');assert.equal(row(env,'image_0').thumbnailState,'ready');assert.equal(env.page.thumbnailFailed.has('image_0'),false);await env.page.previewAsset(tap('image_0'));assert.equal(env.media.at(-1).settings,undefined);
});
test('搜索和筛选会解绑旧observer，迟到原图不能填入新筛选或已归档列表',async t=>{
 const old=deferred(),env=pageFixture(t,true,{media:value=>value.id==='image_a'?old.promise:Promise.resolve('wxfile://beta.png')});env.setAssets([asset('image_a','image/png',{name:'Alpha'}),asset('image_b','image/png',{name:'Beta'}),asset('video_a','video/mp4')]);await env.page.reload();const first=env.latestObserver();first.emit('image_a');env.page.changeSearch({detail:{value:'Beta'}});assert.equal(first.disconnected,true);first.emit('image_b');assert.equal(env.media.length,1);old.resolve('wxfile://stale-alpha.png');await flush();assert.equal(env.page.localMedia.has('image_a'),false);assert.equal(env.page.data.assets.length,1);env.latestObserver().emit('image_b');await flush();assert.equal(row(env,'image_b').localUrl,'wxfile://beta.png');env.page.changeCategory({currentTarget:{dataset:{category:'video'}}});assert.equal(env.page.data.assets.length,0);assert.equal(env.media.length,2);
 const archived=deferred(),other=pageFixture(t,true,{media:()=>archived.promise});other.setAssets(imageList(1));await other.page.reload();other.latestObserver().emit('image_0');other.setAssets([asset('image_0','image/png',{archived:true})]);await other.page.reload();archived.resolve('wxfile://archived.png');await flush();assert.equal(other.page.data.assets.length,0);assert.equal(other.page.localMedia.has('image_0'),false);
});
test('重载保留未完成请求的真实槽位，旧loadVersion结果不覆盖当前列表',async t=>{
 const items=imageList(4),waits=new Map(items.map(value=>[value.id,deferred()])),env=pageFixture(t,true,{media:value=>waits.get(value.id).promise});env.setAssets(items);await env.page.reload();const old=env.latestObserver();old.emit('image_0');old.emit('image_1');await env.page.reload();const current=env.latestObserver();current.emit('image_2');current.emit('image_3');old.emit('image_2');assert.equal(env.media.length,2);assert.equal(env.page.thumbnailInFlight,2);waits.get('image_0').resolve('wxfile://old-zero.png');await flush();assert.equal(env.media.length,3);assert.equal(env.maximumDownloads(),2);assert.equal(row(env,'image_0').localUrl,'');waits.get('image_1').resolve('wxfile://old-one.png');await flush();waits.get('image_2').resolve('wxfile://current-two.png');waits.get('image_3').resolve('wxfile://current-three.png');await flush();assert.equal(env.maximumDownloads(),2);assert.equal(row(env,'image_2').localUrl,'wxfile://current-two.png');assert.equal(env.page.thumbnailInFlight,0);
});
test('隐藏清待队列且不归零未完成计数，返回后仍最多两路',async t=>{
 const items=imageList(4),waits=new Map(items.map(value=>[value.id,deferred()])),env=pageFixture(t,true,{media:value=>waits.get(value.id).promise});env.setAssets(items);await env.page.reload();const old=env.latestObserver();for(const item of items)old.emit(item.id);env.page.onHide();assert.equal(old.disconnected,true);assert.equal(env.page.thumbnailQueue.length,0);assert.equal(env.page.thumbnailInFlight,2);old.emit('image_3');assert.equal(env.media.length,2);env.page.onShow();await flush();const next=env.latestObserver();next.emit('image_2');assert.equal(env.media.length,2);waits.get('image_0').resolve('wxfile://hidden-zero.png');await flush();assert.equal(env.media.length,3);assert.equal(row(env,'image_0').localUrl,'');waits.get('image_1').resolve('wxfile://hidden-one.png');waits.get('image_2').resolve('wxfile://shown-two.png');await flush();assert.equal(env.maximumDownloads(),2);assert.equal(row(env,'image_2').localUrl,'wxfile://shown-two.png');assert.equal(env.media.some(value=>value.id==='image_3'),false);
});
test('切号或卸载拒绝迟到缩略图，旧身份失败不污染新身份',async t=>{
 const pending=deferred(),env=pageFixture(t,true,{media:value=>value.id==='private_a'?pending.promise:Promise.resolve('wxfile://new-owner.png')});env.setAssets([asset('private_a','image/png')]);await env.page.reload();const old=env.latestObserver();old.emit('private_a');env.setAssets([asset('private_b','image/png')]);env.setState({ownerId:'user_b'});await flush();old.emit('private_a');env.latestObserver().emit('private_b');pending.reject(new Error('old owner failed'));await flush();assert.equal(env.page.localMedia.has('private_a'),false);assert.equal(env.page.thumbnailFailed.has('private_a'),false);assert.equal(row(env,'private_b').localUrl,'wxfile://new-owner.png');assert.equal(env.page.data.assets.length,1);
 const late=deferred(),unloaded=pageFixture(t,true,{media:()=>late.promise});unloaded.setAssets(imageList(1));await unloaded.page.reload();unloaded.latestObserver().emit('image_0');unloaded.page.onUnload();const writes=unloaded.dataWrites.length;late.resolve('wxfile://disposed.png');await flush();assert.equal(unloaded.dataWrites.length,writes);assert.equal(unloaded.page.localMedia.size,0);assert.equal(unloaded.latestObserver().disconnected,true);
});
test('无observer或原生异常时仅有限首批，触底才加下一批，始终不自动扫全库',async t=>{
 for(const observer of [false,'construct-error','observe-error']){const env=pageFixture(t,true,{observer});env.setAssets(imageList(20));await env.page.reload();await flush();assert.equal(env.page.thumbnailFallback,true);assert.equal(env.media.length,6);assert.equal(env.maximumDownloads(),2);await flush();assert.equal(env.media.length,6);env.page.onReachBottom();await flush();assert.equal(env.media.length,12);assert.equal(env.maximumDownloads(),2);assert.equal(env.media.length<env.page.data.assets.length,true);}
});
test('失败不会因隐藏返回自动重试，用户显式刷新后可重新观察请求',async t=>{
 const env=pageFixture(t,true,{media:()=>Promise.reject(new Error('read failed'))});env.setAssets(imageList(1));await env.page.reload();env.latestObserver().emit('image_0');await flush();env.page.onHide();env.page.onShow();await flush();env.latestObserver().emit('image_0');await flush();assert.equal(env.media.length,1);env.setMedia(()=>Promise.resolve('wxfile://manual-reload.png'));await env.page.reload({currentTarget:{dataset:{}}});env.latestObserver().emit('image_0');await flush();assert.equal(env.media.length,2);assert.equal(env.media.at(-1).settings.refresh,true);assert.equal(row(env,'image_0').localUrl,'wxfile://manual-reload.png');
});
test('刚上传图片复用已选本地文件，素材库和选择器注册实例不共享缩略图状态',async t=>{
 const uploaded=asset('uploaded_image','image/png'),env=pageFixture(t,true,{uploadAsset:uploaded});await env.page.reload();await env.page.uploadFile({tempFilePath:'wxfile://picked-photo.png',size:100,fileType:'image'},'image','user_a');env.latestObserver().emit(uploaded.id);await flush();assert.equal(row(env,uploaded.id).localUrl,'wxfile://picked-photo.png');assert.equal(env.media.length,0);assert.equal(env.page.data.selectedCount,1);
 const library=pageFixture(t,false),picker=pageFixture(t,true);library.setAssets([asset('library_image','image/png')]);picker.setAssets([asset('picker_image','image/png')]);await library.page.reload();await picker.page.reload();assert.equal(library.page.data.selectMode,false);assert.equal(picker.page.data.selectMode,true);assert.notEqual(library.page.localMedia,picker.page.localMedia);assert.notEqual(library.page.thumbnailBusy,picker.page.thumbnailBusy);assert.notEqual(library.page.thumbnailQueue,picker.page.thumbnailQueue);library.page.toggleAsset(tap('library_image'));picker.page.toggleAsset(tap('picker_image'));await flush();assert.equal(library.previews.length,1);assert.equal(library.page.data.selectedCount,0);assert.equal(picker.page.data.selectedCount,1);assert.equal(picker.media.length,0);assert.equal(picker.previews.length,0);
});

test('普通素材库和选择器上传图片均用中性kind，图片用途可选而不改素材kind',async t=>{
 for(const picker of [false,true]){
  const env=pageFixture(t,picker),uploads=[],uploaded=asset('neutral_upload','image/png',{kind:'image',alias:'@图片1',name:'图片.png'});
  env.api.upload=async(path,kind,metadata)=>{uploads.push({path,kind,metadata:structuredClone(metadata)});return uploaded;};
  await env.page.reload();
  await env.page.uploadFile({tempFilePath:'wxfile://plain-photo.png',size:100,fileType:'image',width:640,height:480},'image','user_a');
  assert.deepEqual(uploads,[{path:'wxfile://plain-photo.png',kind:'image',metadata:{width:640,height:480}}]);
  const item=env.page.data.assets.find(item=>item.id===uploaded.id);assert.equal(item.kind,'image');assert.equal(item.categoryLabel,'图片');assert.equal(item.roleLabel,'图片');assert.equal(item.alias,'@图片1');
  if(picker){
   assert.equal(env.page.selectedRoles[uploaded.id],'reference');
   env.page.changeRole({currentTarget:{dataset:{id:uploaded.id}},detail:{value:'0'}});
   assert.equal(env.page.selectedRoles[uploaded.id],'product');assert.equal(env.page.data.assets[0].kind,'image');
   env.page.confirmSelection();assert.deepEqual(readAssetSelection(env.cache,'user_a'),{assetIds:[uploaded.id],assetRoles:{[uploaded.id]:'product'}});
  }
 }
});

test('普通图片选择保留历史明确kind和已确认用途，accept=image不推断人物',async t=>{
 const env=pageFixture(t),items=[asset('neutral','image/png',{kind:'image',alias:'@图片1'}),asset('old_product','image/png'),asset('old_person','image/png',{kind:'person'}),asset('old_background','image/png',{kind:'background'})];
 writeAssetSelection(env.cache,'user_a',{assetIds:items.map(item=>item.id),assetRoles:{neutral:'reference',old_product:'background',old_person:'person',old_background:'product'}});
 env.setAssets(items);await env.page.reload();env.page.confirmSelection();
 assert.deepEqual(readAssetSelection(env.cache,'user_a'),{assetIds:items.map(item=>item.id),assetRoles:{neutral:'reference',old_product:'background',old_person:'person',old_background:'product'}});
 assert.deepEqual(Array.from(env.page.allAssets,item=>({id:item.id,kind:item.kind,alias:item.alias})),items.map(item=>({id:item.id,kind:item.kind,alias:item.alias})));
 const fresh=pageFixture(t,true,{query:{accept:'image'}});fresh.setAssets([items[0]]);await fresh.page.reload();fresh.page.toggleAsset(tap('neutral'));assert.equal(fresh.page.selectedRoles.neutral,'reference');assert.equal(fresh.page.data.assets[0].roleLabel,'图片');
});

test('素材预览退出立即卸载媒体，反向打开和离页取消旧动画，不改变素材顺序或用途',async t=>{
 const {MotionPresence}=require(path.join(build,'lib/motion.js')),env=pageFixture(t,false),items=[asset('film','video/mp4'),asset('sound','audio/wav',{kind:'audio'})];env.setAssets(items);await env.page.reload();
 let next=0;const timers=new Map(),issued=[],scheduler={set(callback,ms){assert.equal(ms,200);const key=++next;timers.set(key,callback);issued.push(callback);return key;},clear(key){timers.delete(key);}};
 env.page.previewMotion=new MotionPresence({reduced:()=>env.page.data.reduceMotion,scheduler,publish:state=>env.page.setData({previewMounted:state.mounted,previewPhase:state.phase,...(!state.mounted?{previewDisplay:null}:{})})});
 const before=JSON.stringify({assets:env.page.allAssets,selected:env.page.selectedIds,roles:env.page.selectedRoles});
 await env.page.previewAsset(tap('film'));assert.equal(env.media.length,1);assert.equal(env.page.data.preview.category,'video');assert.equal(env.page.data.previewPhase,'entering');
 env.page.closePreview();const oldExit=issued.at(-1);assert.equal(env.page.data.preview,null,'关闭动作立即卸载播放组件');assert.equal(env.page.data.previewDisplay.name,items[0].name);assert.equal(env.page.data.previewPhase,'leaving');
 await env.page.previewAsset(tap('sound'));oldExit();assert.equal(env.page.data.preview.category,'audio','旧退出回调不能清除新媒体');assert.equal(env.page.data.previewDisplay.category,'audio');
 const late=issued.at(-1);env.page.onHide();assert.equal(timers.size,0);assert.equal(env.page.data.preview,null);assert.equal(env.page.data.previewDisplay,null);late();assert.equal(env.page.data.previewMounted,false);
 assert.equal(JSON.stringify({assets:env.page.allAssets,selected:env.page.selectedIds,roles:env.page.selectedRoles}),before);assert.equal(env.media.length,2);assert.equal(env.updates.length,0);assert.equal(env.modals.length,0);
});
test('减少动态效果时素材预览同步开关，切号立即移除媒体壳且无后台修改',async t=>{
 const env=pageFixture(t,false);env.page.setData({reduceMotion:true});env.page.showPreview({id:'film',name:'视频',category:'video',localUrl:'wxfile://private.mp4'});
 assert.equal(env.page.data.previewPhase,'open');env.page.closePreview();assert.equal(env.page.data.previewMounted,false);assert.equal(env.page.data.previewDisplay,null);assert.equal(env.page.data.preview,null);
 env.page.showPreview({id:'voice',name:'声音',category:'audio',localUrl:'wxfile://private.wav'});env.setState({ownerId:'user_b'});assert.equal(env.page.data.preview,null);assert.equal(env.page.data.previewMounted,false);assert.equal(env.page.data.previewDisplay,null);assert.equal(env.media.length+env.updates.length+env.modals.length,0);
});
test('预览下载跨离页重回同账号，旧成功或失败不能重开弹层或污染当前错误',async t=>{
 for(const failed of [false,true]){
  const pending=deferred(),env=pageFixture(t,false,{media:()=>pending.promise});env.setAssets([asset('film','video/mp4')]);await env.page.reload();const previewing=env.page.previewAsset(tap('film'));
  env.page.onHide();env.page.onShow();await flush();env.page.setData({error:'当前页面提示'});
  if(failed)pending.reject(new Error('old download failed'));else pending.resolve('wxfile://old-private.mp4');await previewing;
  assert.equal(env.page.data.preview,null);assert.equal(env.page.data.previewDisplay,null);assert.equal(env.page.data.previewMounted,false);assert.equal(env.page.data.error,'当前页面提示');assert.equal(env.page.data.busyId,'');assert.equal(env.updates.length+env.modals.length,0);
 }
});
