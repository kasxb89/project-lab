const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const build = process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if (!build) throw new Error('请使用 node miniprogram/scripts/check.mjs 运行测试');
const cloning = require(path.join(build, 'lib/clone.js'));
const creation = require(path.join(build, 'lib/creation.js'));
const selection = require(path.join(build, 'lib/asset-selection.js'));
const workbench = require(path.join(build, 'lib/workbench.js'));
const { cloneWorkbenchDraft } = require(path.join(build, 'pages/clone/workbench-draft.js'));
const { blankClone, applyCloneModel, cloneInput, loadClone, saveClone } = cloning;
const id = number => '00000000-0000-4000-8000-' + String(number).padStart(12, '0');
const model = extra => ({ id: 'minimax-h3', name: 'H3 fixture', kind: 'video', provider: 'fixture', protocol: 'metaso-h3', configured: true, executionMode: 'live', capabilities: { ratios: ['9:16', '1:1'], resolutions: ['480p', '1080p'], durations: [4, 6, 20, 60, 240], maxImages: 9, maxVideos: 3, maxAudio: 3, maxGenerationDuration: 30, maxReferenceDuration: 15 }, ...extra });
const asset = (number, mime = 'video/mp4', extra = {}) => ({ id: id(number), name: 'fixture-' + number, kind: mime.startsWith('video') ? 'reference' : 'product', mime, url: '/api/assets/' + id(number) + '/file', size: 100, createdAt: '2026-10-27T00:00:00Z', ...(mime.startsWith('video') ? { duration: 20 } : {}), ...extra });
const storage = () => { const values = new Map(); return { values, getStorageSync: key => values.get(key), setStorageSync: (key, value) => values.set(key, structuredClone(value)), removeStorageSync: key => values.delete(key) }; };
const draft = (extra = {}, selected = model()) => ({ ...applyCloneModel(blankClone(), selected), assetIds: [id(1)], ...extra });
const gate = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 18; i++) await Promise.resolve(); };

test('深度复刻发送clone及原参考/替换用途，H3目标240秒不扩大其他模型范围', () => {
  const selected = model(), input = cloneInput(draft({ duration: 240, language: '英文', audio: false, assetIds: [id(1), id(2), id(3), id(4)], assetRoles: { [id(1)]: 'product', [id(2)]: 'person', [id(3)]: 'product', [id(4)]: 'background' } }), selected, [asset(1), asset(2, 'image/png'), asset(3, 'image/png'), asset(4, 'image/png')]);
  assert.equal(input.tool, 'clone'); assert.equal(input.prompt, '');
  assert.equal(input.assetRoles[id(1)], 'reference'); assert.equal(input.assetRoles[id(2)], 'person'); assert.equal(input.assetRoles[id(3)], 'product'); assert.equal(input.assetRoles[id(4)], 'background');
  assert.equal(input.settings.duration, 240); assert.equal(input.settings.language, '英文'); assert.equal(input.settings.audio, false);
  const other = model({ id: 'shorter', protocol: 'openai-videos', capabilities: { ...selected.capabilities, durations: [4, 6, 60] } });
  assert.equal(applyCloneModel(draft({ duration: 240 }), other).duration, 60);
  assert.throws(() => cloneInput(draft({ modelId: 'shorter', duration: 240 }), other, [asset(1)]), /目标时长/);
  assert.throws(() => cloneInput(draft(), { ...selected, executionMode: 'unavailable' }, [asset(1)]), /已连接/);
});

test('复刻视频必选，真实时长每段及总长2..120秒；未知、归档、超数和声音超时拒绝', () => {
  const selected = model();
  assert.throws(() => cloneInput(draft({ assetIds: [] }), selected, []), /原参考视频/);
  assert.throws(() => cloneInput(draft(), selected, [asset(1, 'image/png')]), /原参考视频/);
  for (const duration of [undefined, NaN, 1.99, 120.01]) assert.throws(() => cloneInput(draft(), selected, [asset(1, 'video/mp4', { duration })]), /2–120/);
  assert.equal(cloneInput(draft(), selected, [asset(1, 'video/mp4', { duration: 120 })]).tool, 'clone');
  assert.throws(() => cloneInput(draft({ assetIds: [id(1), id(2)] }), selected, [asset(1, 'video/mp4', { duration: 80 }), asset(2, 'video/mp4', { duration: 50 })]), /2–120/);
  assert.throws(() => cloneInput(draft(), selected, [asset(1, 'video/mp4', { archived: true })]), /失效/);
  assert.throws(() => cloneInput(draft(), model({ capabilities: { ...selected.capabilities, maxVideos: 0 } }), [asset(1)]), /最多支持/);
  assert.throws(() => cloneInput(draft({ assetIds: [id(1), id(2)] }), selected, [asset(1), asset(2, 'audio/mp3', { kind: 'audio', duration: 16 })]), /声音参考/);
  const overwide = model({ capabilities: { ...selected.capabilities, maxGenerationDuration: undefined, maxImages: 20, maxVideos: 8, maxAudio: 8 } });
  const manyVideos = [1, 2, 3, 4].map(number => asset(number, 'video/mp4', { duration: 10 }));
  assert.throws(() => cloneInput(draft({ assetIds: manyVideos.map(item => item.id) }), overwide, manyVideos), /3段视频/);
  const manyImages = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(number => asset(number, 'image/png'));
  assert.throws(() => cloneInput(draft({ assetIds: [id(1), ...manyImages.map(item => item.id)] }), overwide, [asset(1), ...manyImages]), /9张图片/);
});

test('复刻草稿按后台及owner隔离，清理未知字段和非法素材，不与普通创作共用草稿', () => {
  const memory = storage();
  saveClone(memory, 'user_a', draft({ prompt: '保留口播', assetIds: [id(1), '../bad'], assetRoles: { [id(1)]: 'reference', '../bad': 'person' } }));
  assert.equal(loadClone(memory, 'user_a').prompt, '保留口播'); assert.equal(loadClone(memory, 'user_b').prompt, '');
  assert.deepEqual(loadClone(memory, 'user_a').assetIds, [id(1)]);
  assert.equal(creation.loadCreation(memory, 'user_a', 'video').prompt, '');
  const exports = {};
  vm.runInNewContext(fs.readFileSync(path.join(build, 'lib/clone.js'), 'utf8'), { exports, require: name => name.endsWith('/config') ? { config: { apiBaseUrl: 'https://another-backend.test' } } : creation, Error });
  assert.equal(exports.loadClone(memory, 'user_a').prompt, '');
  assert.throws(() => saveClone(memory, 'anonymous', blankClone()), /先登录/);
  saveClone(memory, 'local', draft({ prompt: '已认证统一账号' }));
  assert.equal(loadClone(memory, 'local').prompt, '已认证统一账号');
  saveClone(memory, 'user_a', draft({ prompt: '长'.repeat(5000) }));
  assert.equal(loadClone(memory, 'user_a').prompt.length, 5000);
});

function pageFixture(options = {}) {
  const memory = options.memory || storage(), calls = { quote: [], generate: [], navigate: [], modals: [], requests: [] };
  let owner = 'user_a', state = { authenticated: true, checking: false, initialized: true, ownerId: owner }, listener;
  let assets = options.assets || [asset(1), asset(2, 'image/png')];
  const native = { ...memory, navigateTo: value => calls.navigate.push(value.url), switchTab: value => calls.navigate.push(value.url), showModal: value => { calls.modals.push(value); value.success({ confirm: options.confirm !== false, cancel: options.confirm === false }); } };
  const quote = { fingerprint: 'f'.repeat(64), enabled: true, chargeable: true, credits: 5, availableCredits: 10, sufficientBalance: true };
  const api = { models: async () => ({ images: [], videos: [model()] }), assets: async () => assets,
    request: async (route, parameters = {}) => { calls.requests.push({route,...parameters}); if(route==='/api/records/role')return options.roles||[]; if (route === '/api/providers') return {mode:'live',configured:true,imageModel:'workbench-image-actual',videoModel:'workbench-video-actual'}; throw new Error('Unexpected request '+route); },
    quote: async input => { calls.quote.push(input); return options.quote ? options.quote(input) : quote; },
    generate: async input => { calls.generate.push(input); if (options.generate) return options.generate(input); return { id: id(9), tool: 'clone', status: 'queued', outputs: [], mode: 'live' }; },
  };
  const auth = { snapshot: () => state, subscribe: callback => { listener = callback; callback(state); return () => {}; } };
  let definition;
  vm.runInNewContext(fs.readFileSync(path.join(build, 'pages/clone/clone.js'), 'utf8'), {
    exports: {}, Page: value => { definition = value; }, wx: native, Error,
    require(name) {if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));
      if (name.endsWith('/runtime')) return { getAuth: () => auth, getWorkspace: () => api, configurationError: () => '' };
      if (name.endsWith('/asset-selection')) return selection;
      if(name.endsWith('/roles'))return require(path.join(build,'lib/roles.js'));
    if(name.endsWith('/role-references'))return require(path.join(build,'lib/role-references.js'));
    if (name.endsWith('/creation')) return creation;
      if (name.endsWith('/clone')) return cloning;
      if (name.endsWith('/workbench-draft')) return { cloneWorkbenchDraft };
      if (name.endsWith('/workbench')) return workbench;
      if (name.endsWith('/config')) return { config:{apiBaseUrl:'https://clone.test'} };
      throw new Error('Unexpected import: ' + name);
    },
  });
  const page = { ...definition, data: structuredClone(definition.data), setData(update) { Object.assign(this.data, update); } };
  page.onLoad(); page.visible = true;
  return { page, memory, native, api, calls, setAssets(value) { assets = value; }, setOwner(value) { owner = value; state = { ...state, ownerId: owner, authenticated: !!owner }; listener(state); } };
}
async function ready(options) { const env = pageFixture(options); await env.page.load(); env.page.change({ assetIds: [id(1)], assetRoles: { [id(1)]: 'reference' } }); env.calls.requests=[];return env; }

test('非tab素材选择返回保留复刻草稿且应用用途，清空确认不会复活旧选择', async () => {
  const env = await ready(); env.page.changePrompt({ detail: { value: '保持原镜头节奏' } }); env.page.selectMaterials();
  assert.equal(env.calls.navigate.at(-1), '/pages/assets/picker?select=1');
  env.page.onHide(); selection.writeAssetSelection(env.native, 'user_a', { assetIds: [id(1), id(2)], assetRoles: { [id(1)]: 'reference', [id(2)]: 'person' } });
  env.page.onShow(); await flush();
  assert.equal(env.page.data.draft.prompt, '保持原镜头节奏'); assert.equal(env.page.data.draft.assetRoles[id(2)], 'person');
  env.page.selectMaterials(); env.page.onHide(); selection.writeAssetSelection(env.native, 'user_a', { assetIds: [], assetRoles: {} }); env.page.onShow(); await flush();
  assert.deepEqual(env.page.data.draft.assetIds, []); assert.equal(env.page.data.draft.prompt, '保持原镜头节奏');
});

test('原模型被移除时回页保留原模型和参数，主动选择新模型前不报价不提交', async () => {
  const env = await ready();
  env.page.change({ ratio: '1:1', resolution: '1080p', duration: 240, prompt: '保留四分钟目标' });
  const before = structuredClone(env.page.data.draft);
  const replacement = model({ id: 'replacement', capabilities: { ...model().capabilities, ratios: ['9:16'], resolutions: ['480p'], durations: [4, 6, 60] } });
  env.api.models = async () => ({ images: [], videos: [replacement] });
  await env.page.load();
  assert.deepEqual(env.page.data.draft, before); assert.deepEqual(loadClone(env.native, 'user_a'), before);
  assert.equal(env.page.data.unavailable, true); assert.match(env.page.data.parameterError, /原视频模型/);
  await env.page.submit(); assert.equal(env.calls.quote.length, 0); assert.equal(env.calls.generate.length, 0);
  env.page.changeModel({ detail: { value: '0' } });
  assert.equal(env.page.data.draft.modelId, 'replacement'); assert.equal(env.page.data.draft.duration, 60);
  assert.equal(env.page.data.unavailable, false); assert.equal(env.page.data.draft.prompt, before.prompt);
});

test('目录缩小时保留既有240秒及画面设置，显式应用当前模型参数后才可继续', async () => {
  const env = await ready(); env.page.change({ ratio: '1:1', resolution: '1080p', duration: 240 });
  const before = structuredClone(env.page.data.draft);
  env.api.models = async () => ({ images: [], videos: [model({ capabilities: { ...model().capabilities, ratios: ['9:16'], resolutions: ['480p'], durations: [4, 6, 60] } })] });
  await env.page.load();
  assert.deepEqual(env.page.data.draft, before); assert.deepEqual(loadClone(env.native, 'user_a'), before);
  assert.equal(env.page.data.unavailable, true); assert.match(env.page.data.parameterError, /支持范围已变化/);
  await env.page.submit(); assert.equal(env.calls.quote.length, 0); assert.equal(env.calls.generate.length, 0);
  env.page.reselectParameters();
  assert.equal(env.page.data.draft.ratio, '9:16'); assert.equal(env.page.data.draft.resolution, '480p'); assert.equal(env.page.data.draft.duration, 60);
  assert.equal(env.page.data.unavailable, false); assert.equal(env.page.data.parameterError, '');
});

test('复刻先报价和明确确认，再持久化单次提交并打开原任务，不把返回页面当成重生成', async () => {
  const env = await ready(); await env.page.submit();
  assert.equal(env.calls.quote.length, 1); assert.equal(env.calls.modals.length, 1); assert.match(env.calls.modals[0].content, /5积分/);
  assert.equal(env.calls.generate.length, 1); assert.equal(env.calls.generate[0].tool, 'clone'); assert.equal(env.calls.generate[0].quoteFingerprint, 'f'.repeat(64));
  assert.equal(env.calls.navigate.at(-1), '/pages/task-detail/task-detail?id=' + id(9));
  assert.equal(creation.readSubmission(env.native, 'user_a', 'clone').taskId, id(9));
  await env.page.submit(); assert.equal(env.calls.generate.length, 1);
  const cancelled = await ready({ confirm: false }); await cancelled.page.submit(); assert.equal(cancelled.calls.generate.length, 0); assert.equal(creation.readSubmission(cancelled.native, 'user_a', 'clone'), undefined);
});

test('未知复刻结果保留提交意图，重开只读核对；只有显式新建确认才解除', async () => {
  const env = await ready({ generate: async () => { throw new Error('response lost'); } }); await env.page.submit();
  assert.equal(env.page.data.submissionState, 'unknown'); assert.equal(env.calls.generate.length, 1);
  const reopened = pageFixture({ memory: env.memory }); await reopened.page.load(); await reopened.page.submit();
  assert.equal(reopened.calls.generate.length, 0); assert.equal(reopened.page.data.submissionState, 'unknown');
  await reopened.page.newCreation(); assert.match(reopened.calls.modals[0].content, /新的费用/);
  assert.equal(creation.readSubmission(reopened.native, 'user_a', 'clone'), undefined); assert.equal(reopened.calls.generate.length, 0);
});

test('页面隐藏或切号时不提交迟到报价，切号清理引用，旧素材响应不回填', async () => {
  const pending = gate(), env = await ready({ quote: () => pending.promise });
  const submitting = env.page.submit(); env.page.onHide(); pending.resolve({ fingerprint: 'f'.repeat(64), enabled: true, chargeable: true, credits: 5, availableCredits: 10, sufficientBalance: true }); await submitting;
  assert.equal(env.calls.generate.length, 0); assert.equal(env.calls.modals.length, 0);
  const assets = gate(), changed = pageFixture(); changed.api.assets = () => assets.promise;
  const loading = changed.page.load(); changed.setOwner('user_b'); changed.page.onHide(); assets.resolve([asset(1)]); await loading;
  assert.equal(changed.page.data.references.length, 0); assert.deepEqual(changed.page.data.draft.assetIds, []); assert.equal(changed.calls.generate.length, 0);
});

test('请求成功后隐藏仍保存原任务记录，未知或持久化失败不会重复POST', async () => {
  const pending = gate(), env = await ready({ generate: () => pending.promise });
  const submitting = env.page.submit(); await flush(); assert.equal(env.calls.generate.length, 1);
  env.page.onHide(); pending.resolve({ id: id(9), tool: 'clone', status: 'queued', outputs: [], mode: 'live' }); await submitting;
  assert.equal(creation.readSubmission(env.native, 'user_a', 'clone').taskId, id(9)); assert.equal(env.calls.navigate.length, 0);
  const broken = await ready(); broken.native.setStorageSync = () => { throw new Error('storage failure'); }; await broken.page.submit();
  assert.equal(broken.calls.quote.length, 0); assert.equal(broken.calls.generate.length, 0); assert.match(broken.page.data.error, /storage failure/);
});

const runtime = {mode:'live',configured:true,imageModel:'workbench-image-actual',videoModel:'workbench-video-actual',limits:{maxDuration:60,maxReferenceDuration:120,maxScenes:12,highResolutionMaxDuration:20}};
test('转分镜草稿使用后台实际模型，保留原参数及完整长说明，不冒用clone模型或自动处理真实帧',()=>{
  const frame=asset(5,'image/png',{kind:'frame',timestamp:3,processing:{tool:'frames',sourceAssetIds:[id(1)]}}),audio=asset(4,'audio/wav',{kind:'audio',duration:10});
  const original=draft({prompt:'完整说明'.repeat(3500),ratio:'21:9',resolution:'8K',duration:999,audio:false,assetIds:[id(1),id(2),id(3),id(4),id(5)],assetRoles:{[id(2)]:'person',[id(3)]:'background',[id(5)]:'reference'}}),next=cloneWorkbenchDraft(original,[asset(1),asset(2,'image/png'),asset(3,'image/png'),audio,frame],runtime);
  assert.equal(next.id,'');assert.equal(next.instruction,original.prompt);assert.deepEqual(next.assetIds,[id(2),id(3),id(4)]);assert.deepEqual(next.frameIds,[id(5)]);assert.equal(next.assetRoles[id(2)],'person');assert.equal(next.assetRoles[id(3)],'background');assert.equal(next.assetRoles[id(4)],'audio');assert.equal(next.settings.imageModel,runtime.imageModel);assert.equal(next.settings.videoModel,runtime.videoModel);assert.equal(next.settings.modelId,undefined);assert.equal(next.settings.duration,999);assert.equal(next.settings.resolution,'8K');assert.equal(next.settings.ratio,'21:9');assert.equal(next.settings.audio,false);assert.equal(next.analysis,undefined);
  assert.throws(()=>cloneWorkbenchDraft(original,[asset(1),asset(2,'image/png'),asset(3,'image/png'),audio,{...frame,processing:{tool:'frames',sourceAssetIds:[id(99)]}}],runtime),/当前原视频/);assert.throws(()=>cloneWorkbenchDraft(draft(),[asset(1)],{mode:'live',configured:true}),/实际模型/);
});
test('分镜转入拒绝多原视频、缺失素材与超过18项替换，不能悄悄选第一段或丢弃素材',()=>{
  assert.throws(()=>cloneWorkbenchDraft(draft({assetIds:[id(1),id(2)]}),[asset(1),asset(2)],runtime),/只接受1段/);assert.throws(()=>cloneWorkbenchDraft(draft(),[asset(1,'video/mp4',{duration:undefined})],runtime),/真实时长/);
  assert.throws(()=>cloneWorkbenchDraft(draft({assetIds:[id(1),id(2)]}),[asset(1),asset(2,'image/png',{archived:true})],runtime),/归档/);
  const images=Array.from({length:19},(_,index)=>asset(index+2,'image/png'));assert.throws(()=>cloneWorkbenchDraft(draft({assetIds:[id(1),...images.map(value=>value.id)]}),[asset(1),...images],runtime),/18项/);
});
test('Page转分镜覆盖前明确确认，只写本机新稿并导航，原clone草稿与原任务保留且零新POST',async()=>{
  const env=await ready();env.page.change({prompt:'保留商品与节奏',assetIds:[id(1),id(2)],assetRoles:{[id(2)]:'person'},ratio:'1:1',duration:240,audio:false});await env.page.submit();const oldTask=creation.readSubmission(env.native,'user_a','clone'),original=structuredClone(env.page.data.draft),store=new workbench.WorkbenchStore(env.native,'https://clone.test');store.save('user_a',{...workbench.newWorkProject(runtime),title:'原未保存分镜稿',instruction:'旧稿'});env.calls.navigate=[];const quotes=env.calls.quote.length,generates=env.calls.generate.length;
  await env.page.openWorkbench();assert.match(env.calls.modals.at(-1).content,/覆盖.*原未保存分镜稿/);assert.match(env.calls.modals.at(-1).content,/不创建服务器项目/);assert.equal(env.calls.navigate.at(-1),'/pages/workbench/workbench');const next=store.draft('user_a');assert.equal(next.id,'');assert.equal(next.referenceId,id(1));assert.equal(next.settings.videoModel,runtime.videoModel);assert.equal(next.settings.duration,240);assert.equal(next.settings.audio,false);assert.equal(next.assetRoles[id(2)],'person');assert.equal(next.instruction,original.prompt);assert.deepEqual(env.page.data.draft,original);assert.deepEqual(creation.readSubmission(env.native,'user_a','clone'),oldTask);assert.equal(env.calls.quote.length,quotes);assert.equal(env.calls.generate.length,generates);assert.deepEqual(env.calls.requests.map(value=>value.route),['/api/providers']);assert.equal(env.calls.requests.some(value=>value.method==='POST'),false);
});
test('Page取消、断网、确认换号或隐藏均不覆盖工作台草稿/导航，也不触发生成',async()=>{
  for(const scenario of ['cancel','offline','owner','hide']){const env=await ready({confirm:scenario!=='cancel'}),store=new workbench.WorkbenchStore(env.native,'https://clone.test'),previous={...workbench.newWorkProject(runtime),title:'保持原分镜草稿'};store.save('user_a',previous);if(scenario==='offline')env.api.request=async()=>{throw new Error('network offline');};if(scenario==='owner'||scenario==='hide')env.native.showModal=value=>{if(scenario==='owner')env.setOwner('user_b');else env.page.onHide();value.success({confirm:true,cancel:false});};await env.page.openWorkbench();await flush();assert.deepEqual(store.draft('user_a'),previous,scenario);assert.equal(store.draft('user_b'),undefined);assert.equal(env.calls.navigate.length,0);assert.equal(env.calls.quote.length,0);assert.equal(env.calls.generate.length,0);}
});
test('Page超素材上限或草稿落盘失败不覆盖旧稿且不导航；后台能力响应迟到换号不写任何分镜稿',async()=>{
  const images=Array.from({length:19},(_,index)=>asset(index+2,'image/png')),over=await ready({assets:[asset(1),...images]});over.page.change({assetIds:[id(1),...images.map(value=>value.id)]});await over.page.openWorkbench();assert.match(over.page.data.error,/18项/);assert.equal(over.calls.navigate.length,0);assert.equal(new workbench.WorkbenchStore(over.native,'https://clone.test').draft('user_a'),undefined);
  const broken=await ready();const base=broken.native.setStorageSync;broken.native.setStorageSync=(key,value)=>{if(key.includes('workbench'))throw new Error('draft disk failed');base(key,value);};await broken.page.openWorkbench();assert.match(broken.page.data.error,/disk failed/);assert.equal(broken.calls.navigate.length,0);assert.equal(broken.calls.generate.length,0);
  const late=await ready(),pending=gate();late.api.request=()=>pending.promise;const entering=late.page.openWorkbench();late.setOwner('user_b');pending.resolve(runtime);await entering;assert.equal(late.calls.navigate.length,0);assert.equal(new workbench.WorkbenchStore(late.native,'https://clone.test').draft('user_a'),undefined);assert.equal(new workbench.WorkbenchStore(late.native,'https://clone.test').draft('user_b'),undefined);
});
