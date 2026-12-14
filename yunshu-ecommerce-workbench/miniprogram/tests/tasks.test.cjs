const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const build = process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;
if (!build) throw new Error('请使用 node miniprogram/scripts/check.mjs 运行测试');
const polling = require(path.join(build, 'lib/task-poller.js'));
const { TaskPoller, TaskActionLedger, recoveredRetry } = polling;
const gate = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
function scheduler() {
  let id = 0; const callbacks = new Map();
  return { callbacks, set(callback) { callbacks.set(++id, callback); return id; }, clear(key) { callbacks.delete(key); }, next() { const item = callbacks.entries().next().value; assert(item, '必须先安排下一次读取'); callbacks.delete(item[0]); item[1](); } };
}

test('任务轮询不会重叠，页面隐藏后迟到结果不回填也不继续安排读取', async () => {
  const timers = scheduler(), pending = [], values = []; let owner = 'alice';
  const poller = new TaskPoller({ scheduler: timers, currentOwner: () => owner, fetch: () => { const item = gate(); pending.push(item); return item.promise; }, value: value => values.push(value), error: () => assert.fail('不应失败') });
  poller.start(owner); poller.start(owner); assert.equal(pending.length, 1); assert.equal(timers.callbacks.size, 0);
  pending[0].resolve('first'); await flush(); assert.deepEqual(values, ['first']); assert.equal(timers.callbacks.size, 1);
  timers.next(); assert.equal(pending.length, 2); assert.equal(timers.callbacks.size, 0);
  poller.stop(); pending[1].resolve('hidden'); await flush(); assert.deepEqual(values, ['first']); assert.equal(timers.callbacks.size, 0);
  owner = ''; poller.start(owner); assert.equal(pending.length, 2);
});

test('切换账号丢弃旧请求；回前台读取原任务，完成后停止轮询', async () => {
  const timers = scheduler(), pending = [], values = []; let owner = 'alice';
  const poller = new TaskPoller({ scheduler: timers, currentOwner: () => owner, fetch: () => { const item = gate(); pending.push(item); return item.promise; }, value: value => values.push(value), error: () => assert.fail('不应失败'), continue: value => value.status === 'running' });
  poller.start(owner); owner = 'bob'; poller.start(owner);
  pending[0].resolve({ id: 'alice-task', status: 'running' }); pending[1].resolve({ id: 'bob-task', status: 'succeeded' }); await flush();
  assert.deepEqual(values, [{ id: 'bob-task', status: 'succeeded' }]); assert.equal(timers.callbacks.size, 0);
  poller.start(owner); assert.equal(pending.length, 3); pending[2].resolve({ id: 'bob-task', status: 'succeeded' }); await flush();
  assert.equal(values[1].id, 'bob-task'); assert.equal(timers.callbacks.size, 0);
});

test('读取失败只安排下一次读取，停止时清掉定时器', async () => {
  const timers = scheduler(), failures = []; let reads = 0;
  const poller = new TaskPoller({ scheduler: timers, currentOwner: () => 'alice', fetch: async () => { reads++; throw new Error('offline'); }, value: () => assert.fail('不应有结果'), error: error => failures.push(error.message) });
  poller.start('alice'); await flush(); assert.equal(reads, 1); assert.deepEqual(failures, ['offline']);
  timers.next(); await flush(); assert.equal(reads, 2); poller.stop(); assert.equal(timers.callbacks.size, 0);
});

const taskId = '11111111-1111-4111-8111-111111111111';
const retryId = '22222222-2222-4222-8222-222222222222';
const oldRetryId = '33333333-3333-4333-8333-333333333333';
const task = extra => ({ id: taskId, tool: 'video', prompt: '测试视频', assetIds: [], settings: {}, status: 'failed', progress: 50, stage: '等待恢复', outputs: [], mode: 'mock', createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:01.000Z', recovery: { available: true, requiresNewSubmissions: false, unsubmittedSteps: [] }, ...extra });
const quote = extra => ({ enabled: true, chargeable: true, credits: 3, availableCredits: 10, sufficientBalance: true, fingerprint: 'f'.repeat(64), ...extra });
function pageFixture(overrides = {}) {
  const memory = new Map(), requests = { quote: [], retry: [], resume: [], cancel: [], media: [], save: [], navigate: [], modals: [] };
  let currentOwner = 'alice', list = [task()], currentTask = task(), authListener;
  const native = {
    getStorageSync: key => memory.get(key), setStorageSync: (key, value) => memory.set(key, value), removeStorageSync: key => memory.delete(key),
    showModal: options => { requests.modals.push(options); options.success({ confirm: true, cancel: false }); },
    navigateTo: options => requests.navigate.push(options.url), switchTab: () => {}, showToast: () => {}, previewImage: () => {},
  };
  const api = {
    task: async () => currentTask, tasks: async () => list,
    taskQuote: async (...args) => { requests.quote.push(args); return quote(); },
    retry: async (...args) => { requests.retry.push(args); return task({ id: retryId, retryOf: taskId, status: 'queued' }); },
    resume: async (...args) => { requests.resume.push(args); return task({ status: 'running', updatedAt: '2026-10-27T00:00:02.000Z' }); },
    cancel: async (...args) => { requests.cancel.push(args); return task({ status: 'cancelled', updatedAt: '2026-10-27T00:00:02.000Z' }); },
    media: async asset => { requests.media.push(asset.id); return '/tmp/' + asset.id; }, saveToAlbum: async asset => requests.save.push(asset.id),
    ...overrides,
  };
  const auth = { snapshot: () => ({ authenticated: !!currentOwner, ownerId: currentOwner }), subscribe: callback => { authListener = callback; return () => { authListener = undefined; }; } };
  let definition;
  const source = fs.readFileSync(path.join(build, 'pages/task-detail/task-detail.js'), 'utf8');
  vm.runInNewContext(source, { exports: {}, wx: native, Page: value => { definition = value; }, require: name => {if(name.endsWith('/motion'))return require(path.join(build,'lib/motion.js'));
    if(name.endsWith('/image-preview-queue'))return require(path.join(build,'pages/shared/image-preview-queue.js'));
    if(name.endsWith('/director-recovery'))return require(path.join(build,'lib/director-recovery.js'));
    if (name.endsWith('/runtime')) return { getAuth: () => auth, getWorkspace: () => api, configurationError: () => '' };
    if (name.endsWith('/task-poller')) return polling;
    if (name.endsWith('/config')) return { config: { apiBaseUrl: 'https://video.example.test' } };
    throw new Error('Unexpected page import: ' + name);
  }, setTimeout, clearTimeout, Date, Error });
  const page = { ...definition, data: structuredClone(definition.data), setData(update) { Object.assign(this.data, update); } };
  page.owner = 'alice'; page.taskId = taskId; page.visible = true; page.data.authenticated = true; page.data.checking = false; page.syncTask(currentTask);
  return { page, api, native, memory, requests, setOwner(value) { currentOwner = value; authListener?.(auth.snapshot()); }, setList(value) { list = value; }, setTask(value) { currentTask = value; } };
}
const action = name => ({ currentTarget: { dataset: { action: name } } });

const repairAsset='44444444-4444-4444-8444-444444444444';
const repairInfo={fingerprint:'a'.repeat(64),missingAssetIds:[repairAsset],scenes:[{id:'original-scene',title:'原镜头与台词',start:0,end:25}]};
const repairTask=extra=>task({tool:'director',mode:'live',assetIds:[repairAsset],settings:{duration:25},recovery:{available:true,requiresNewSubmissions:false,unsubmittedSteps:[],directorReferenceRepair:repairInfo},...extra});
const savedRepair=(extra={})=>repairTask({updatedAt:'2026-10-27T00:00:02.000Z',recovery:{available:true,requiresNewSubmissions:false,unsubmittedSteps:[]},directorReferenceRepair:{version:1,fingerprint:repairInfo.fingerprint,sceneId:'original-scene',assetIds:[repairAsset],purpose:'supporting-reference',modelRequests:0},...extra});
test('原稿修复先明确已有镜头，只发送原指纹与全部遗漏图，保存不自动恢复或重新计费',async()=>{
  const repairs=[],env=pageFixture({directorReferences:async(...args)=>{repairs.push(args);return savedRepair();},taskQuote:async()=>quote({chargeable:false,credits:0})});
  env.page.syncTask(repairTask());assert.equal(env.page.data.repairCount,1);assert.equal(env.page.data.canResume,false);assert.equal(env.page.data.canRetry,false);
  await env.page.repairReferences();assert.equal(repairs.length,0,'未明确选择原镜头不能提交');
  env.page.changeRepairScene({detail:{value:'1'}});await env.page.repairReferences();
  assert.deepEqual(JSON.parse(JSON.stringify(repairs)),[[taskId,{fingerprint:repairInfo.fingerprint,sceneId:'original-scene',assetIds:[repairAsset]}]]);
  assert.equal(env.requests.quote.length,0);assert.equal(env.requests.resume.length,0);assert.equal(env.requests.retry.length,0);assert.equal(env.page.data.unknown,false);
  assert.equal(env.page.data.canResume,true);assert.equal(env.page.data.canRetry,false);assert.match(env.page.data.notice,/账单保留/);
  await env.page.action(action('resume'));assert.deepEqual(env.requests.resume[0],[taskId,false,'f'.repeat(64)]);assert.equal(env.requests.retry.length,0);
});
test('绑定响应丢失持久锁定，仅GET精确修复回执可解锁，更新时间或修复内容不同不算成功',async()=>{
  let writes=0;const env=pageFixture({directorReferences:async()=>{writes++;throw Object.assign(new Error('offline'),{status:0,code:'NETWORK_ERROR'});}});
  env.page.syncTask(repairTask());env.page.changeRepairScene({detail:{value:'1'}});await env.page.repairReferences();assert.equal(writes,1);assert.equal(env.page.data.unknown,true);
  await env.page.repairReferences();assert.equal(writes,1);
  env.setTask(repairTask({updatedAt:'2026-10-27T00:00:03.000Z'}));await env.page.refresh();assert.equal(env.page.data.unknown,true);
  env.setTask(savedRepair({directorReferenceRepair:{...savedRepair().directorReferenceRepair,sceneId:'other-scene'}}));await env.page.refresh();assert.equal(env.page.data.unknown,true);
  env.setTask(savedRepair({id:retryId}));await env.page.refresh();assert.equal(env.page.data.unknown,true,'其他原任务的相同回执不能清锁');
  env.setTask(savedRepair());await env.page.refresh();assert.equal(env.page.data.unknown,false);assert.equal(writes,1);assert.equal(env.requests.resume.length,0);
});
test('原稿hash变化、需新提交、无效DTO、换号或离页均不能越过修复入口',async()=>{
  const env=pageFixture();let writes=0;env.api.directorReferences=async()=>{writes++;return savedRepair();};
  env.page.syncTask(repairTask({recovery:{...repairTask().recovery,requiresNewSubmissions:true}}));assert.equal(env.page.data.repairCount,0);
  env.page.syncTask(repairTask({recovery:{...repairTask().recovery,directorReferenceRepair:{...repairInfo,missingAssetIds:[retryId]}}}));assert.equal(env.page.data.repairCount,0);
  env.page.syncTask(repairTask());env.page.changeRepairScene({detail:{value:'1'}});
  env.native.showModal=options=>{env.page.syncTask(repairTask({recovery:{...repairTask().recovery,directorReferenceRepair:{...repairInfo,fingerprint:'b'.repeat(64)}}}));options.success({confirm:true});};
  await env.page.repairReferences();assert.equal(writes,0);
  env.page.syncTask(repairTask());env.page.changeRepairScene({detail:{value:'1'}});env.native.showModal=options=>{env.setOwner('bob');options.success({confirm:true});};await env.page.repairReferences();assert.equal(writes,0);
  env.setOwner('alice');env.page.syncTask(savedRepair({recovery:{available:true,requiresNewSubmissions:true,unsubmittedSteps:['text']}}));await env.page.action(action('resume'));assert.equal(env.requests.resume.length,0);assert.equal(env.requests.quote.length,0);
  const paid=pageFixture();paid.page.syncTask(savedRepair());await paid.page.action(action('resume'));assert.equal(paid.requests.resume.length,0);assert.match(paid.page.data.error,/零新增费用/);
});
test('原稿query-only恢复的旧确认在离页重回或DTO变化后零POST，不留下busy锁',async()=>{
  for(const scenario of ['hide-show','dto-change']){
    const env=pageFixture({taskQuote:async()=>quote({chargeable:false,credits:0})});env.page.syncTask(savedRepair());
    env.native.showModal=options=>{
      if(scenario==='hide-show'){env.page.onHide();env.page.visible=true;}
      else env.page.syncTask(savedRepair({updatedAt:'2026-10-27T00:00:05.000Z',directorReferenceRepair:{...savedRepair().directorReferenceRepair,fingerprint:'b'.repeat(64)}}));
      options.success({confirm:true});
    };
    await env.page.action(action('resume'));assert.equal(env.requests.resume.length,0,scenario);assert.equal(env.memory.size,0,scenario);assert.equal(env.page.data.busy,false,scenario);
  }
});

test('未知重生成提交持久锁定，重复点击和GET核对都不会重复POST', async () => {
  const env = pageFixture();
  env.api.retry = async (...args) => { env.requests.retry.push(args); throw Object.assign(new Error('offline'), { status: 0 }); };
  await env.page.action(action('retry')); assert.equal(env.requests.retry.length, 1); assert.equal(env.page.data.unknown, true);
  assert.equal(env.memory.size, 1); await env.page.action(action('retry')); assert.equal(env.requests.retry.length, 1);
  env.setList([task(), task({ id: retryId, retryOf: taskId, status: 'queued' })]); await env.page.refresh();
  assert.equal(env.requests.retry.length, 1); assert.equal(env.requests.navigate.at(-1), '/pages/task-detail/task-detail?id=' + retryId);
  assert.equal(env.page.data.unknown, true, '相关任务也可能来自其他设备，不能擅自解除未知提交锁'); assert.equal(env.memory.size, 1);
});

test('继续原任务按报价确认补交标志，网络未知后仅GET原ID确认状态', async () => {
  const env = pageFixture();
  env.page.syncTask(task({ recovery: { available: true, requiresNewSubmissions: true, unsubmittedSteps: ['video-2'] } }));
  env.api.resume = async (...args) => { env.requests.resume.push(args); throw Object.assign(new Error('response lost'), { status: 0 }); };
  await env.page.action(action('resume'));
  assert.deepEqual(env.requests.resume[0], [taskId, true, 'f'.repeat(64)]); assert.equal(env.page.data.unknown, true);
  assert.match(env.requests.modals[0].content, /未提交的步骤/); assert.match(env.requests.modals[0].content, /3/);
  env.setTask(task({ status: 'running', updatedAt: '2026-10-27T00:00:02.000Z' })); await env.page.refresh();
  assert.equal(env.requests.resume.length, 1); assert.equal(env.page.data.unknown, false); assert.equal(env.page.data.task.id, taskId);
});

test('积分不足、未能持久化意图、切换身份时都不创建新任务', async () => {
  const insufficient = pageFixture({ taskQuote: async () => quote({ sufficientBalance: false }) });
  await insufficient.page.action(action('retry')); assert.equal(insufficient.requests.retry.length, 0); assert.equal(insufficient.requests.modals.length, 0);
  const failedSave = pageFixture(); failedSave.native.setStorageSync = () => { throw new Error('storage failure'); };
  await failedSave.page.action(action('retry')); assert.equal(failedSave.requests.retry.length, 0);
  const pending = gate(), changed = pageFixture({ taskQuote: () => pending.promise });
  const performing = changed.page.action(action('retry')); changed.setOwner('bob'); pending.resolve(quote()); await performing;
  assert.equal(changed.requests.retry.length, 0); assert.equal(changed.requests.modals.length, 0);
});

test('4xx明确拒绝可解除意图，5xx未知结果保留；取消提示上游仍可能计费', async () => {
  const denied = pageFixture({ retry: async () => { throw Object.assign(new Error('quote changed'), { status: 409, code: 'CREDIT_QUOTE_CHANGED' }); } });
  await denied.page.action(action('retry')); assert.equal(denied.page.data.unknown, false); assert.equal(denied.memory.size, 0);
  const unknown = pageFixture({ retry: async () => { throw Object.assign(new Error('server error'), { status: 500 }); } });
  await unknown.page.action(action('retry')); assert.equal(unknown.page.data.unknown, true); assert.equal(unknown.memory.size, 1);
  const cancel = pageFixture(); cancel.page.syncTask(task({ status: 'running' })); await cancel.page.action(action('cancel'));
  assert.match(cancel.requests.modals[0].content, /继续执行并计费/); assert.equal(cancel.requests.cancel.length, 1); assert.equal(cancel.requests.quote.length, 0);
});

test('重生成POST等待期间切号，本地409不能删除原账号提交意图或允许重POST', async () => {
  const pending = gate(), entered = gate(), env = pageFixture();
  env.api.retry = async (...args) => { env.requests.retry.push(args); entered.resolve(); return pending.promise; };
  const running = env.page.action(action('retry')); await entered.promise;
  assert.equal(env.requests.retry.length, 1); assert.equal(env.memory.size, 1);
  env.setOwner('bob'); pending.reject(Object.assign(new Error('owner changed after success'), { status: 409, code: 'WORKSPACE_CHANGED' }));
  await running;
  const ledger = new TaskActionLedger(env.native, 'https://video.example.test');
  assert.equal(ledger.read('alice', taskId).action, 'retry'); assert.equal(ledger.read('bob', taskId), undefined);
  env.setOwner('alice'); await env.page.action(action('retry'));
  assert.equal(env.requests.retry.length, 1); assert.equal(env.memory.size, 1);
});

test('视频输出只主动加载，页面隐藏时不回填旧媒体或留下加载锁', async () => {
  const pending = gate(), env = pageFixture();
  env.api.media = async asset => { env.requests.media.push(asset.id); return pending.promise; };
  const asset = { id: retryId, kind: 'reference', name: '第一段', url: '/api/outputs/' + retryId + '.mp4', mime: 'video/mp4', size: 100, createdAt: '2026-10-27T00:00:00Z', outputRole: 'segment' };
  env.page.syncTask(task({ outputs: [asset] })); assert.equal(env.requests.media.length, 0);
  const loading = env.page.preview({ currentTarget: { dataset: { id: retryId } } }); assert.equal(env.requests.media.length, 1);
  env.page.onHide(); pending.resolve('/tmp/private-video.mp4'); await loading;
  assert.equal(env.page.data.outputs[0].path, ''); assert.equal(env.page.data.outputs[0].loading, false);
});

test('操作记录按owner隔离，损坏记录失败封闭，找回时排除旧任务', () => {
  const memory = new Map(), storage = { getStorageSync: key => memory.get(key), setStorageSync: (key, value) => memory.set(key, value), removeStorageSync: key => memory.delete(key) };
  const ledger = new TaskActionLedger(storage, 'https://first.example'), intent = { action: 'retry', taskId, startedAt: Date.now(), sourceUpdatedAt: 'before', knownRetryIds: [oldRetryId] };
  ledger.write('alice', intent); assert.equal(ledger.read('bob', taskId), undefined); assert.deepEqual(ledger.read('alice', taskId), intent);
  assert.equal(new TaskActionLedger(storage, 'https://second.example').read('alice', taskId), undefined, '相同owner和task不能跨后台读取意图');
  assert.equal(recoveredRetry([{ id: oldRetryId, retryOf: taskId }, { id: retryId, retryOf: taskId }], intent).id, retryId);
  const key = [...memory.keys()][0]; memory.set(key, { action: 'corrupted' }); assert.throws(() => ledger.read('alice', taskId), /无法确认/);
});

test('报价缺字段、非法金额或错误指纹不能显示为零积分并提交', async () => {
  for (const invalid of [undefined, {}, quote({ credits: -1 }), quote({ credits: Number.NaN }), quote({ fingerprint: '' }), quote({ enabled: 'false' })]) {
    const env = pageFixture({ taskQuote: async () => invalid });
    await env.page.action(action('retry'));
    assert.equal(env.requests.retry.length, 0); assert.equal(env.requests.modals.length, 0); assert.equal(env.memory.size, 0);
  }
});


const previewAsset=(n,mime='image/png')=>({id:`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`,kind:'reference',name:'生成结果'+n,url:'/api/outputs/'+n,mime,size:100,createdAt:'2026-10-27T00:00:00Z'});
const mediaTick=()=>new Promise(resolve=>setImmediate(resolve));
test('真实任务Page首批仅6张图片，2路真实并发；隐藏不派发，旧代结果不回填',async()=>{
 const env=pageFixture(),pending=[],images=Array.from({length:8},(_,i)=>previewAsset(i));let active=0,maximum=0;
 env.api.media=asset=>{env.requests.media.push(asset.id);active++;maximum=Math.max(maximum,active);const job=gate();pending.push(job);return job.promise.finally(()=>active--);};
 env.page.syncTask(task({outputs:[previewAsset(20,'video/mp4'),...images,previewAsset(21,'audio/mpeg')]}));
 assert.equal(env.requests.media.length,2);assert.equal(maximum,2);
 env.page.onHide();env.page.onShow();assert.equal(env.requests.media.length,2,'重新显示也不能把旧请求的槽位提前释放');
 pending[0].resolve('/tmp/stale-0');await mediaTick();assert.equal(env.page.data.outputs.find(row=>row.id===images[0].id).path,'');assert.equal(env.requests.media.length,3);
 env.page.onHide();for(const job of pending)job.resolve('/tmp/hidden');await mediaTick();assert.equal(env.requests.media.length,3,'隐藏期间不派发队列');
 env.api.media=async asset=>{env.requests.media.push(asset.id);return '/tmp/'+asset.id;};env.page.onShow();await mediaTick();
 assert.equal(maximum,2);assert(images.slice(0,6).every(asset=>env.page.data.outputs.find(row=>row.id===asset.id).path==='/tmp/'+asset.id));
 assert(images.slice(6).every(asset=>env.page.data.outputs.find(row=>row.id===asset.id).path===''));
 assert(!env.requests.media.includes(previewAsset(20).id));assert(!env.requests.media.includes(previewAsset(21).id));assert.equal(env.requests.save.length+env.requests.quote.length+env.requests.retry.length+env.requests.resume.length+env.requests.cancel.length+env.requests.modals.length,0);
 env.page.onUnload();
});
test('任务图片失败不会在轮询/重显时重试，原生解码失败由用户预览明确刷新缓存',async()=>{
 const env=pageFixture(),asset=previewAsset(1),calls=[];
 env.api.media=async(a,options)=>{calls.push({id:a.id,refresh:options?.refresh===true});if(calls.length===1)throw new Error('download failed');return '/tmp/image-'+calls.length;};
 const record=task({outputs:[asset]});env.setTask(record);env.page.syncTask(record);await mediaTick();assert.match(env.page.data.outputs[0].error,/download failed/);
 env.page.syncTask(record);env.page.onHide();env.page.onShow();await mediaTick();assert.equal(calls.length,1);
 await env.page.preview({currentTarget:{dataset:{id:asset.id}}});assert.equal(calls[1].refresh,true);assert.equal(env.page.data.outputs[0].path,'/tmp/image-2');
 env.page.mediaError({currentTarget:{dataset:{id:asset.id,src:'/tmp/older'}}});assert.equal(env.page.data.outputs[0].path,'/tmp/image-2','旧原生错误不能清当前图');
 env.page.mediaError({currentTarget:{dataset:{id:asset.id,src:'/tmp/image-2'}}});env.page.syncTask(record);await mediaTick();assert.equal(calls.length,2);
 await env.page.preview({currentTarget:{dataset:{id:asset.id}}});assert.equal(calls[2].refresh,true);assert.equal(env.page.data.outputs[0].error,'');assert.equal(env.requests.modals.length+env.requests.retry.length,0);env.page.onUnload();
});
test('任务图片切号再切回，原身份迟到结果不回填',async()=>{
 const env=pageFixture(),asset=previewAsset(2),old=gate();let reads=0;env.api.media=()=>++reads===1?old.promise:Promise.resolve('/tmp/current-owner');const record=task({outputs:[asset]});env.setTask(record);env.page.syncTask(record);env.page.onLoad({id:taskId});
 env.page.onHide();env.setOwner('bob');env.setOwner('alice');env.page.onShow();old.resolve('/tmp/private-old');await mediaTick();
 assert.notEqual(env.page.data.outputs[0]?.path,'/tmp/private-old');env.page.onUnload();
});
