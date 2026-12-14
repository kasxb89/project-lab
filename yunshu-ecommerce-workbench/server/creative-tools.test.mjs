import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCreativeTools, IMAGE_SET_MODULES } from './creative-tools.mjs';
import { IMAGE_SKILLS, imageSkillErrors } from '../shared/image-skills.mjs';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { prepareCreativeMessages } from './creative-analysis.mjs';
import { MetasoVideoClient, MetasoSubmissionRejectedError } from './providers/metaso.mjs';

const secret = 'sk-creative-test-secret-123';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6HhoAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
const assetId = index => `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const json = (content, status = 200, finish_reason = 'stop') => new Response(JSON.stringify({ choices: [{ finish_reason, message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] }), { status });
const suitePlan = () => ({ productName:'绿色瓶装商品',productDescription:'绿色瓶身与白色瓶盖，包装文字需确认',sellingPoints:['待确认：实际商品卖点'],audience:'电商消费者',visualStyle:'简洁自然光、统一绿色与米白色板',identityConstraints:'锁定绿色瓶身、白色瓶盖与包装结构，不能改变商标',modules:IMAGE_SET_MODULES.map(name=>({name,prompt:'展示'+name+'，统一商品身份、自然光与简洁排版'})) });
const draft = (tool, overrides = {}) => ({ tool, ...(tool==='image-set'?{assetIds:[assetId(1)],imagePlan:suitePlan(),planConfirmed:true}:{}), prompt: '生成绿色瓶装商品的广告。', ...(tool!=='image-set'?{assetIds:tool==='director'?[assetId(1)]:[]} :{}), settings: { ratio: '9:16', resolution: '768P', duration: 6, audio: true, imageResolution: '2k', format: 'png' }, ...overrides });

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'creative-tools-test-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  const events = []; const assets = new Map([
    [assetId(1), { id: assetId(1), kind: 'product', name: '商品.png', mime: 'image/png', alias: '@商品1' }],
    [assetId(2), { id: assetId(2), kind: 'reference', name: '参考.mp4', mime: 'video/mp4', duration: 6 }],
    [assetId(3), { id: assetId(3), kind: 'audio', name: '声音.mp3', mime: 'audio/mpeg', duration: 3 }],
  ]);
  const store = { assets, async persist() { events.push('persist'); } };
  const media = {
    async ready() { events.push('ready'); },
    async image(asset) { events.push(`convert:image:${asset.id}`); return { bytes: png, mime: 'image/png', name: 'reference.png' }; },
    async video(asset) { events.push(`convert:video:${asset.id}`); return { bytes: mp4, mime: 'video/mp4', name: 'reference.mp4', duration: asset.duration || 6 }; },
    async duration(asset) { events.push(`duration:${asset.id}`); return asset.duration || 6; },
    async referenceClip(asset, {start,end}) { events.push(`slice:${asset.id}:${start}:${end}`); let sourceStart=start; if(end-start<2)sourceStart=Math.max(0,Math.min((asset.duration||6)-2,(start+end)/2-1));return { bytes:mp4,mime:'video/mp4',name:'reference.mp4',duration:Math.max(2,end-start),sourceStart,sourceEnd:sourceStart+Math.max(2,end-start) }; },
    async audio(asset) { events.push(`convert:audio:${asset.id}`); return { bytes: Buffer.from('audio'), mime: 'audio/mpeg', name: 'reference.mp3', duration: asset.duration || 3 }; },
    async download(url, kind) { events.push(`download:${kind}`); return { bytes: kind === 'video' ? mp4 : png, mime: kind === 'video' ? 'video/mp4' : 'image/png', name: `${assetId(100)}.${kind === 'video' ? 'mp4' : 'png'}`, url: `/api/outputs/${assetId(100)}.${kind === 'video' ? 'mp4' : 'png'}` }; },
    async normalizeClip(output, settings) { events.push('normalize'); return { ...output, duration: settings.duration, width: 768, height: 1366 }; },
    async composeClips(clips, settings) { events.push('compose'); return { bytes:mp4,name:`${assetId(101)}.mp4`,url:`/api/outputs/${assetId(101)}.mp4`,duration:settings.duration }; },
  };
  const imageCalls = []; const videoCalls = [];
  const provider = { imageProvider: 'poryf', info: () => ({ mode: options.mode || 'live' }), media,
    image: { model: 'gpt-image-2', async generate(input) { events.push('generate:image'); imageCalls.push(input); await input.onProgress?.(50, '图片生成'); return { imageUrl: 'https://cdn.example/output.png' }; } },
    video: { model: 'MiniMax-H3', validateGeneration() { events.push('validate:video'); }, async upload(input) { events.push(`upload:${input.mime}`); return 'mm_file://uploaded'; }, async generate(input) { events.push('generate:video'); videoCalls.push(input); await input.onSubmitted('task-video-1'); await input.onProgress(50, '处理中'); return { taskId: 'task-video-1', videoUrl: 'https://cdn.example/output.mp4' }; } },
  };
  const config = { imageKey: secret, imageBaseUrl: 'https://token.poryf.com/v1', ...options.config };
  const fetchImpl = options.fetchImpl || (async () => json('创作建议正文。'));
  const prepareMessages = options.prepareMessages || (async ({assets})=>({content:assets.flatMap(asset=>[{type:'text',text:`真实素材：${asset.name}`},{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64'),detail:'low'}}]),metadata:{analysisMethod:'images-and-sampled-frames',mediaCount:assets.length,audioTranscribed:false}}));
  const runner = createCreativeTools({ store, provider, dataDir, config, fetchImpl, prepareMessages });
  return { runner, store, provider, config, dataDir, events, imageCalls, videoCalls, prepareMessages };
}

test('普通H3视频实际预检与生成都使用冻结创作方向，未知目录和确认导演稿不能追加新规则',async t=>{
  const f=await fixture(t),task=f.runner.validate(draft('video',{skill:'ecommerce-pain-point-solution',videoCreativeDirection:{prompt:'不能由客户端注入'},settings:{duration:6,audio:false}}));
  assert.equal(task.videoCreativeDirection?.id,'ecommerce-pain-point-solution');
  let checked;f.provider.video.validateGeneration=input=>{checked=input.content.find(part=>part.type==='text').text;};
  await f.runner.execute(task);
  const actual=f.videoCalls[0].content.find(part=>part.type==='text').text;
  assert.equal(actual,checked);assert.match(actual,/创作方向：电商带货 \/ 痛点解决/);assert.match(actual,/用可见事件表现一个具体痛点/);assert.match(actual,/本次成片静音/);assert.doesNotMatch(actual,/不能由客户端注入/);
  const unknown=f.runner.validate(draft('video',{skill:'任意字符串并非目录指令'}));assert.equal(unknown.videoCreativeDirection.prompt,'');await f.runner.execute(unknown);assert.doesNotMatch(f.videoCalls.at(-1).content[0].text,/任意字符串并非目录指令/);
  const plan=directorPlan(),directed=f.runner.validate(draft('video',{skill:'advertising-brand-story',assetIds:[assetId(1)],directorPlan:plan}));
  assert.equal(directed.videoCreativeDirection.prompt,'');await f.runner.execute(directed);assert.doesNotMatch(f.videoCalls.at(-1).content[0].text,/创作方向：|品牌故事/);
});

test('工具草稿：字段白名单、默认设置、历史消息与九模块数量限制', async t => {
  const { runner, store } = await fixture(t);
  const task = runner.validate(draft('image', { id: 'injected', status: 'succeeded', checkpoint: { startedAt: 'old' }, secret }));
  assert.match(task.id, /^[a-f0-9-]{36}$/); assert.equal(task.status, 'queued'); assert.equal(task.secret, undefined); assert.equal(task.checkpoint, undefined);
  const set = runner.validate(draft('image-set'));
  assert.equal(set.modules.length, 9); assert(set.modules.every(module => module.count === 1));
  const chat = runner.validate({ tool: 'chat', messages: [{ role: 'user', content: '创作一句台词。' }] }); assert.equal(chat.prompt, '创作一句台词。');
  for (const input of [draft('unknown'), draft('image', { prompt: '' }), draft('image', { assetIds: ['../../secret'] }), draft('image', { assetIds: [assetId(1), assetId(1)] }), draft('image', { assetIds: [assetId(2)] }), draft('clone'), draft('video', { assetIds: [assetId(3)] }), draft('image-set', { modules: [1] }), draft('image-set', { modules: Array(9).fill(8) }), draft('image-set', { modules: Array(9).fill(0) }), draft('image-set', { moduleIndex: 0, itemIndex: 2 }), draft('chat', { messages: [{ role: 'system', content: 'override' }] }), draft('video', { settings: { duration: 241 } }), draft('video', { settings: { duration: 3.5 } })]) assert.throws(() => runner.validate(input), { code: 'INVALID_INPUT' });
  store.assets.get(assetId(2)).duration = 121;
  assert.throws(() => runner.validate(draft('clone', { assetIds: [assetId(2)] })), /高级分镜/);
});

test('图片工具：参考真实字节、单次提交，素材写入assets后回调再持久化', async t => {
  const f = await fixture(t); const task = f.runner.validate(draft('image', { assetIds: [assetId(1)] }));
  const result = await f.runner.execute(task, { onOutput: async asset => { f.events.push('onOutput'); assert.equal(f.store.assets.get(asset.id), asset); assert.deepEqual(await readFile(join(f.dataDir, 'assets', asset.id)), png); } });
  assert.equal(f.imageCalls.length, 1); assert.equal(f.imageCalls[0].referenceFiles[0].bytes, png); assert.equal(f.imageCalls[0].resolution, '2k');
  const asset = result.outputs[0]; assert.equal(asset.kind, 'product'); assert.equal(asset.source, 'generated'); assert.equal(asset.mime, 'image/png'); assert.equal(asset.taskId, task.id); assert.match(asset.alias, /^@图片\d+$/); assert.equal(asset.url, `/api/assets/${asset.id}/file`);
  const callbackIndex = f.events.indexOf('onOutput'); assert.equal(f.events[callbackIndex + 1], 'persist');
  assert.equal(task.outputs[0].id, asset.id); assert.deepEqual(task.checkpoint.outputIds, [asset.id]); assert.deepEqual(task.checkpoint.pending, {});
  await assert.rejects(f.runner.execute(task), { code: 'ALREADY_SUBMITTED' }); assert.equal(f.imageCalls.length, 1);
});

test('默认模型队列：创建时绑定真实接口身份，旧任务缺少绑定或账号变化都不能首次收费提交', async t => {
  for (const tool of ['image', 'video']) {
    const f = await fixture(t), task = f.runner.validate(draft(tool));
    assert.match(task.modelBinding, /^[a-f0-9]{64}$/);
    const old = structuredClone(task); delete old.modelBinding;
    await assert.rejects(f.runner.execute(old), { code: 'MODEL_IDENTITY_UNVERIFIED' });
    f.config[tool === 'image' ? 'imageKey' : 'videoKey'] = 'replacement-account-key';
    const restarted = createCreativeTools({ store: f.store, provider: f.provider, dataDir: f.dataDir, config: f.config });
    await assert.rejects(restarted.execute(task), { code: 'MODEL_IDENTITY_CHANGED' });
    assert.equal(f.imageCalls.length + f.videoCalls.length, 0);
  }
});

test('默认模型恢复：缺少旧绑定可纯本地复用，但不能继续尚未提交的付费片段', async t => {
  const f = await fixture(t), task = f.runner.validate(draft('video', { settings: { duration: 60 } }));
  delete task.modelBinding;
  task.videoPlan = [0, 1].map(index => ({ index, start: index * 30, end: (index + 1) * 30, duration: 30, generationDuration: 30 }));
  task.checkpoint = { startedAt: new Date().toISOString(), pending: {}, taskIds: {}, completed: {}, outputs: {} };
  assert.equal(f.runner.recoveryInfo(task).code, 'MODEL_IDENTITY_UNVERIFIED');
  for (const index of [0, 1]) {
    const id = crypto.randomUUID(), step = `video:${index}`;
    f.store.assets.set(id, { id, taskId: task.id, kind: 'reference', mime: 'video/mp4', outputRole: 'segment', segmentIndex: index }); task.checkpoint.outputs[step] = id;
  }
  const local = createCreativeTools({ store: f.store, provider: { ...f.provider, video: undefined }, dataDir: f.dataDir, config: { videoKey: 'different-account' } });
  assert.deepEqual(local.recoveryInfo(task), { available: true, requiresNewSubmissions: false, unsubmittedSteps: [] });
  assert.equal(f.imageCalls.length + f.videoCalls.length, 0);
});

test('空补充说明、图片比例与文案/质量设置保持实际执行语义，归档素材拒绝', async t => {
  const f = await fixture(t);
  const clone = f.runner.validate(draft('clone', { prompt: '', assetIds: [assetId(2)] })); assert.match(clone.prompt, /参考视频/);
  const set = f.runner.validate(draft('image-set', { prompt: '', assetIds: [assetId(1)], modules: [1,0,0,0,0,0,0,0,0], settings: { ratio: 'auto', language: '无文案', quality: '超高' } }));
  f.store.assets.get(assetId(1)).width = 800; f.store.assets.get(assetId(1)).height = 1000;
  const result = await f.runner.execute(set); assert.equal(f.imageCalls[0].ratio, '4:5'); assert.match(f.imageCalls[0].prompt, /不包含文案/); assert.match(f.imageCalls[0].prompt, /超高/); assert.equal(f.imageCalls[0].quality,'high'); assert.equal(result.metadata.qualityControl, 'provider-and-prompt');
  assert.equal(f.runner.validate(draft('image', { settings: { ratio: '4:5' } })).settings.ratio, '4:5');
  f.store.assets.get(assetId(1)).archived = true;
  assert.throws(() => f.runner.validate(draft('chat', { assetIds: [assetId(1)] })), /已归档/);
  assert.throws(() => f.runner.validate(draft('chat', { messages: [{ role:'user', content:'看看附件', assetIds:[assetId(1)] }] })), /已归档/);
});

test('实际图片页和Canvas将resolution作为1K/2K/4K传入，不误用视频分辨率校验', async t=>{
  const f=await fixture(t);
  for(const resolution of ['1K','2K','4K','1k','2k','4k']){
    const task=f.runner.validate(draft('image',{settings:{ratio:'4:5',resolution,quality:'high'}}));
    assert.equal(task.settings.imageResolution,resolution.toLowerCase());
    await f.runner.execute(task);assert.equal(f.imageCalls.at(-1).resolution,resolution.toLowerCase());
  }
  const explicit=f.runner.validate(draft('image-set',{prompt:'',settings:{resolution:'1K',imageResolution:'4k'},modules:[1,0,0,0,0,0,0,0,0]}));assert.equal(explicit.settings.imageResolution,'4k');
  assert.equal(f.runner.validate(draft('chat',{settings:{resolution:'4K'}})).settings.resolution,'768P');
  assert.equal(f.runner.validate(draft('director',{settings:{resolution:'4K'}})).settings.resolution,'768P');
});

test('Agent每条消息保存附件且上限50，当前与历史附件实际进入多模态请求', async t => {
  let request;
  const f = await fixture(t, { fetchImpl: async (_url, init) => { request = JSON.parse(init.body); return json('我只能根据素材名称协助构思。'); } });
  for (let index=10;index<61;index++) f.store.assets.set(assetId(index), { id:assetId(index), kind:'product', mime:'image/png', name:`素材-${index}.png` });
  const attachments = Array.from({length:49},(_,index)=>assetId(index+10));
  const task = f.runner.validate(draft('chat', { assetIds:attachments, messages:[{ role:'user', content:'此前的商品', assetIds:[assetId(1)], extra:'ignored' }, {role:'assistant', content:'可以先讨论方向。'}, {role:'user', content:'生成绿色瓶装商品的广告。', assetIds:attachments}] }));
  assert.deepEqual(task.messages[0].assetIds, [assetId(1)]); assert.equal(task.messages[0].extra, undefined);
  const result=await f.runner.execute(task); assert(request.messages.some(message=>typeof message.content==='string'&&message.content.includes('此前的商品\n\n本条消息引用附件')));
  const parts=request.messages.flatMap(message=>Array.isArray(message.content)?message.content:[]);assert(parts.some(part=>part.text?.includes('素材-58.png')));assert(parts.some(part=>part.text?.includes('商品.png')));assert.equal(parts.filter(part=>part.type==='image_url').length,50);
  assert.match(request.messages[0].content,/平台支持经用户批准.*本次只输出文字.*真实成功工具回执/); assert.equal(f.imageCalls.length,0); assert.equal(f.videoCalls.length,0); assert.equal(result.metadata.notes.length,1);
  assert.throws(()=>f.runner.validate(draft('chat', { assetIds:[...attachments,assetId(59),assetId(60)] })), /50/);
  assert.throws(()=>f.runner.validate(draft('chat', { messages:[{role:'user',content:'附件',assetIds:[...attachments,assetId(59),assetId(60)]}] })), /50/);
});

test('套图工具：每张独立prompt与模块索引，局部重做只创建所选一张', async t => {
  const f = await fixture(t); const modules = [2, 1, 0, 0, 0, 0, 0, 0, 0];
  const task = f.runner.validate(draft('image-set', { modules })); const result = await f.runner.execute(task);
  assert.equal(result.outputs.length, 3); assert.equal(f.imageCalls.length, 3); assert.equal(new Set(f.imageCalls.map(call => call.prompt)).size, 3);
  assert.deepEqual(result.outputs.map(asset => [asset.moduleIndex, asset.itemIndex]), [[0, 0], [0, 1], [1, 0]]);
  const partial = f.runner.validate(draft('image-set', { modules, moduleIndex: 0, itemIndex: 1 })); const redo = await f.runner.execute(partial);
  assert.equal(redo.outputs.length, 1); assert.equal(f.imageCalls.length, 4); assert.equal(redo.outputs[0].itemIndex, 1); assert.equal(redo.metadata.partial, true);
});

test('图片格式：所选JPEG通过本地转换后保存真实JPEG，不把PNG错误标注为JPEG', async t => {
  const f = await fixture(t); const jpeg = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 255, 217]);
  const commands = [];
  f.provider.media.command = async args => { commands.push(args); await mkdir(join(f.dataDir, 'outputs'), { recursive: true }); await writeFile(args.at(-1), jpeg); };
  const task = f.runner.validate(draft('image', { settings: { format: 'jpeg' } })); const result = await f.runner.execute(task);
  assert.equal(commands.length, 1); assert.equal(commands[0][0], '-n'); assert.equal(result.outputs[0].mime, 'image/jpeg'); assert.match(result.outputs[0].name, /\.jpeg$/); assert.deepEqual(await readFile(join(f.dataDir, 'assets', result.outputs[0].id)), jpeg);
});

test('ToAPIs图片兼容：先转换再上传参考URL，确认远端taskId后保存', async t => {
  const f = await fixture(t); f.provider.imageProvider = 'toapis'; let request;
  f.provider.image.upload = async file => { f.events.push('upload:image'); assert.equal(file.bytes, png); return 'https://cdn.example/reference.png'; };
  f.provider.image.generate = async input => { request = input; await input.onSubmitted('toapis-image-1'); return { taskId: 'toapis-image-1', imageUrl: 'https://cdn.example/image.png' }; };
  const task = f.runner.validate(draft('image', { assetIds: [assetId(1)] })); const result = await f.runner.execute(task);
  assert.deepEqual(request.referenceUrls, ['https://cdn.example/reference.png']); assert.equal(task.checkpoint.taskIds['image:0:0'], 'toapis-image-1'); assert.equal(result.metadata.imageProvider, 'toapis');
  assert(f.events.indexOf('upload:image') > f.events.findIndex(event => event.startsWith('convert:image:')));
});

test('套图失败：保留已保存图片、未知提交pending与taskId，不自动补跑或重试', async t => {
  const f = await fixture(t); let attempts = 0;
  f.provider.image.generate = async input => { attempts++; if (attempts === 2) { await input.onSubmitted('known-image-task'); throw new Error(`${secret} upstream failed`); } return { imageUrl: 'https://cdn.example/one.png' }; };
  const task = f.runner.validate(draft('image-set', { modules: [2, 0, 0, 0, 0, 0, 0, 0, 0] }));
  await assert.rejects(f.runner.execute(task), error => !error.message.includes(secret));
  assert.equal(attempts, 2); assert.equal(task.outputs.length, 1); assert.equal(f.store.assets.get(task.outputs[0].id).source, 'generated');
  assert.equal(task.checkpoint.pending['image:0:1'], true); assert.equal(task.checkpoint.taskIds['image:0:1'], 'known-image-task');
  await assert.rejects(f.runner.execute(task), { code: 'ALREADY_SUBMITTED' }); assert.equal(attempts, 2);
});

test('视频：纯文字一次H3提交；clone带参考多素材且先全本地校验转换再上传', async t => {
  const f = await fixture(t); const plain = f.runner.validate(draft('video')); const result = await f.runner.execute(plain);
  assert.equal(f.videoCalls.length, 1); assert.equal(f.videoCalls[0].content.length, 1); assert.equal(result.outputs[0].kind, 'reference'); assert.equal(result.outputs[0].duration, 6); assert.equal(result.outputs[0].mime, 'video/mp4');
  assert.deepEqual(await readFile(join(f.dataDir, 'assets', result.outputs[0].id)), mp4); assert.equal(plain.taskId, 'task-video-1');
  f.events.length = 0;
  const clone = f.runner.validate(draft('clone', { assetIds: [assetId(2), assetId(1), assetId(3)] })); const cloned = await f.runner.execute(clone);
  const firstUpload = f.events.findIndex(event => event.startsWith('upload:')); const lastConversion = f.events.findLastIndex(event => event.startsWith('convert:')||event.startsWith('slice:'));
  assert(firstUpload > lastConversion); assert(f.events.indexOf('validate:video') < firstUpload);
  const content = f.videoCalls.at(-1).content; assert.deepEqual(content.map(item => item.type), ['text', 'video_url', 'image_url', 'audio_url']); assert.match(content[2].image_url.url, /^data:image\/png;base64,/);
  assert.deepEqual(content.slice(1).map(item => item.role), ['reference_video', 'reference_image', 'reference_audio']);
  assert.equal(cloned.metadata.pipeline, 'direct-multi-reference'); assert.equal(f.videoCalls.length, 2);
});

test('普通视频：五张店铺/人物图片加9.3秒声音的预检和提交均包含H3参考角色', async t => {
  const f = await fixture(t);
  for (let index = 4; index < 8; index++) f.store.assets.set(assetId(index), { id: assetId(index), kind: 'product', name: `门店-${index}.webp`, mime: 'image/webp' });
  f.store.assets.get(assetId(3)).duration = 9.301333;
  const protocol = new MetasoVideoClient({ apiKey: 'fake-local-protocol-key' });
  const validated = [];
  f.provider.video.validateGeneration = input => { protocol.validateGeneration(input); validated.push(input.content); };
  const task = f.runner.validate(draft('video', { assetIds: [assetId(1), assetId(4), assetId(5), assetId(6), assetId(7), assetId(3)], settings: { ratio: '9:16', resolution: '768P', duration: 15, audio: true } }));
  await f.runner.execute(task);
  assert.equal(f.videoCalls.length, 1); assert.equal(f.videoCalls[0].duration, 15);
  for (const content of [...validated, f.videoCalls[0].content]) {
    assert.equal(content.filter(item => item.role === 'reference_image').length, 5);
    const audio = content.find(item => item.type === 'audio_url');
    assert.equal(audio.role, 'reference_audio'); assert.match(audio.audio_url.url, /^mm_file:\/\//);
  }
});

test('导演稿实际进入视频请求：稳定人物、所有视觉与声音绑定，按13秒镜头边界切25秒而不重复故事', async t => {
  const f=await fixture(t);
  f.store.assets.get(assetId(1)).kind='person';
  f.store.assets.set(assetId(4),{id:assetId(4),kind:'background',name:'门头.webp',mime:'image/webp',alias:'@背景4'});
  const makeScene=(start,end,title,description,dialogue,assetIds,subjectIds=[])=>({start,end,title,description,dialogue,camera:'中景平稳跟拍',prompt:description,assetIds,subjectIds});
  const plan={title:'门店发现',summary:'客人进店、迎接、体验、送别',visualStyle:'温润写实',continuity:'门头→前台→服务区',constraints:'馆长始终保持同一张脸与黑色外套',audioDirections:'馆长声音参考录音；顾客使用独立女声',audioAssetIds:[assetId(3)],subjects:[{id:'owner',title:'馆长',description:'参考图中的中年男性，黑色外套',assetIds:[assetId(1)]}],scenes:[
    makeScene(0,4,'进店','顾客揉肩走向@背景4门头','顾客：坐一天，肩膀发紧。',[assetId(4)]),
    makeScene(4,8,'迎客','馆长在前台欢迎客人','馆长：请进，先坐下。',[assetId(1)],['owner']),
    makeScene(8,13,'询问','馆长询问顾客的来意','馆长：今天想放松哪里？',[assetId(1)],['owner']),
    makeScene(13,17,'介绍','馆长介绍服务环境','馆长：这边是独立服务区。',[assetId(1)],['owner']),
    makeScene(17,21,'体验','馆长示范肩部放松动作','顾客：慢一点就好。',[assetId(1)],['owner']),
    makeScene(21,25,'送别','馆长在门口送别顾客','馆长：附近的邻居欢迎来了解。',[assetId(1),assetId(4)],['owner']),
  ]};
  let submits=0;f.provider.video.generate=async input=>{f.videoCalls.push(input);await input.onSubmitted(`directed-${++submits}`);return{videoUrl:'https://cdn.example/directed.mp4'};};
  const task=f.runner.validate(draft('video',{prompt:'制作门店宣传片',assetIds:[assetId(1),assetId(4),assetId(3)],directorPlan:plan,settings:{duration:25,resolution:'768P'}}));
  const result=await f.runner.execute(task);
  assert.equal(submits,2);assert.deepEqual(f.videoCalls.map(call=>call.duration),[13,12]);
  const first=f.videoCalls[0].content[0].text,second=f.videoCalls[1].content[0].text;
  assert.match(first,/<Picture 2>/);assert.match(first,/<Subject 1>/);assert.match(first,/<Audio 1>/);assert.match(first,/今天想放松哪里/);
  assert(!first.includes('@背景4'));assert(!first.includes('附近的邻居欢迎来了解'));
  assert.match(second,/附近的邻居欢迎来了解/);assert(!second.includes('坐一天，肩膀发紧'));assert.match(second,/\[Shot 2\] At 00:04\.000/);
  assert.equal(result.metadata.pipeline,'directed-video');assert.equal(result.metadata.directorPlan.scenes.length,6);assert.equal(result.outputs[0].duration,25);
  const mutated=structuredClone(task);mutated.directorPlan.scenes[0].description='不同剧情';assert.equal(f.runner.recoveryInfo(mutated).code,'RECOVERY_INPUT_CHANGED');
});

test('导演稿遗漏人物/门头或未知引用先本地拒绝，不进行任何上传或收费生成', async t=>{
  const f=await fixture(t);const plan=directorPlan();
  f.store.assets.set(assetId(4),{id:assetId(4),kind:'background',name:'门头.webp',mime:'image/webp',alias:'@背景4'});
  assert.throws(()=>f.runner.validate(draft('video',{assetIds:[assetId(1),assetId(4)],directorPlan:plan})),{code:'INVALID_VIDEO_DIRECTOR_PLAN'});
  const task=f.runner.validate(draft('video',{prompt:'让@背景99入镜',assetIds:[assetId(1)]}));
  await assert.rejects(f.runner.execute(task),{code:'INVALID_VIDEO_REFERENCE_BINDING'});
  assert.equal(f.videoCalls.length,0);assert(!f.events.some(event=>event.startsWith('upload:')));
});

test('导演稿不能在收费分段时省去长镜对白；30条备注的已编导结果仍可应用', async t=>{
  const f=await fixture(t);
  const long={title:'长镜头',summary:'单镜对白',scenes:[{...directorPlan().scenes[0],start:0,end:25}],notes:[]};
  assert.throws(()=>f.runner.validate(draft('video',{assetIds:[assetId(1)],settings:{duration:25,audio:true},directorPlan:long})),/单镜不能超过 15 秒/);
  assert.equal(f.videoCalls.length,0);
  const notesPlan={...directorPlan(),notes:Array.from({length:30},(_,i)=>`说明${i+1}`)};
  const runner=createCreativeTools({...f,fetchImpl:async()=>json(notesPlan)});
  const result=await runner.execute(runner.validate(draft('director')));
  assert.equal(result.metadata.director.notes.length,30);
  const video=runner.validate(draft('video',{assetIds:[assetId(1)],directorPlan:result.metadata.director}));
  assert.equal(video.directorPlan.scenes.length,2);
});

test('视频明确拒绝：清除pending并持久化，只有手动确认恢复才再次提交', async t => {
  const f = await fixture(t); let submissions = 0;
  f.provider.video.generate = async input => {
    submissions++;
    if (submissions === 1) throw new MetasoSubmissionRejectedError('秘塔明确拒绝了生成请求（HTTP 400）。请检查音频参考、参考素材角色。', { httpStatus: 400 });
    await input.onSubmitted('after-rejection'); return { videoUrl: 'https://cdn.example/recovered.mp4' };
  };
  const task = f.runner.validate(draft('video', { assetIds: [assetId(1), assetId(3)] }));
  await assert.rejects(f.runner.execute(task), { code: 'UPSTREAM_REQUEST_REJECTED' });
  assert.equal(task.checkpoint.pending.video, undefined); assert.deepEqual(task.checkpoint.taskIds, {});
  assert.equal(f.events.at(-1), 'persist'); assert.equal(submissions, 1);
  const restarted = structuredClone(task);
  assert.equal(f.runner.recoveryInfo(restarted).available, true);
  assert.equal(f.runner.recoveryInfo(restarted).requiresNewSubmissions, true);
  await assert.rejects(f.runner.resume(restarted), { code: 'NEW_SUBMISSIONS_REQUIRED' }); assert.equal(submissions, 1);
  await f.runner.resume(restarted, { allowNewSubmissions: true }); assert.equal(submissions, 2);
  assert.equal(restarted.checkpoint.taskIds.video, 'after-rejection'); assert.equal(restarted.outputs.length, 1);
});

test('视频恢复：旧HTTP400和已保存任务ID均不因拒绝消息而解除提交保护', async t => {
  for (const known of [false, true]) {
    const f = await fixture(t); let submissions = 0;
    f.provider.video.generate = async input => {
      submissions++;
      if (known) { await input.onSubmitted('already-created'); throw new MetasoSubmissionRejectedError('参数拒绝', { httpStatus: 400 }); }
      throw new Error('秘塔视频接口请求失败（HTTP 400）。');
    };
    const task = f.runner.validate(draft('video'));
    await assert.rejects(f.runner.execute(task)); assert.equal(task.checkpoint.pending.video, true);
    if (known) assert.equal(task.checkpoint.taskIds.video, 'already-created');
    else { assert.equal(f.runner.recoveryInfo(task).code, 'AMBIGUOUS_UPSTREAM_SUBMISSION'); await assert.rejects(f.runner.resume(task, { allowNewSubmissions: true }), { code: 'AMBIGUOUS_UPSTREAM_SUBMISSION' }); }
    assert.equal(submissions, 1);
  }
});

test('视频：参考真实时长超界或后续转换失败时，不上传和创建任务', async t => {
  const f = await fixture(t); f.provider.media.video = async () => ({ bytes: mp4, mime: 'video/mp4', duration: 16 });
  const task = f.runner.validate(draft('video', { assetIds: [assetId(2), assetId(1)] }));
  await assert.rejects(f.runner.execute(task), /实际总时长|高级分镜/); assert(!f.events.some(event => event.startsWith('upload:'))); assert.equal(f.videoCalls.length, 0);
  f.provider.media.video = async () => ({ bytes: mp4, mime: 'video/mp4', duration: 6 }); f.provider.media.image = async () => { throw new Error('坏参考图'); };
  await assert.rejects(f.runner.execute(f.runner.validate(draft('clone', { assetIds: [assetId(2), assetId(1)] }))), /坏参考图/);
  assert(!f.events.some(event => event.startsWith('upload:'))); assert.equal(f.videoCalls.length, 0);
});

test('长clone：40秒源映射60秒目标，全部切片预检后四次H3并精确合成，不先生图', async t=>{
  const f=await fixture(t);f.store.assets.get(assetId(2)).duration=40;let submitted=0;
  f.provider.video.generate=async input=>{f.events.push('generate:video');f.videoCalls.push(input);await input.onSubmitted(`clone-segment-${++submitted}`);return{taskId:`clone-segment-${submitted}`,videoUrl:'https://cdn.example/segment.mp4'};};
  const task=f.runner.validate(draft('clone',{prompt:'',assetIds:[assetId(2),assetId(1),assetId(3)],settings:{duration:60,resolution:'2K'}}));
  const result=await f.runner.execute(task);assert.equal(f.imageCalls.length,0);assert.equal(f.videoCalls.length,4);assert(f.videoCalls.every(call=>call.duration===15));
  const lastSlice=f.events.findLastIndex(event=>event.startsWith('slice:'));const firstUpload=f.events.findIndex(event=>event.startsWith('upload:'));assert(lastSlice<firstUpload);
  assert.equal(f.events.slice(0,firstUpload).filter(event=>event==='validate:video').length,4);assert.equal(f.events.filter(event=>event==='compose').length,1);
  assert.equal(result.outputs.length,5);assert.equal(result.outputs[0].outputRole,'final');assert.equal(result.outputs[0].duration,60);assert.match(result.outputs[0].name,/最终成片/);
  assert(result.outputs.slice(1).every((asset,index)=>asset.outputRole==='segment'&&asset.start===index*15&&asset.end===(index+1)*15&&asset.duration===15));
  assert.deepEqual(task.clonePlan.map(plan=>plan.sourceRanges[0].start),[0,10,20,30]);assert.deepEqual(task.clonePlan.map(plan=>plan.sourceRanges[0].end),[10,20,30,40]);assert.equal(result.metadata.finalOutputId,result.outputs[0].id);assert.equal(result.metadata.pipeline,'segmented-multi-reference');
  assert.deepEqual(Object.keys(task.checkpoint.taskIds),['clone:0','clone:1','clone:2','clone:3']);await assert.rejects(f.runner.execute(task),{code:'ALREADY_SUBMITTED'});assert.equal(f.videoCalls.length,4);
});

test('长clone：120秒参考与4秒目标，按八段参考生成min4秒后裁为0.5秒，无填充伪造成片', async t=>{
  const f=await fixture(t);f.store.assets.get(assetId(2)).duration=120;
  const durations=[];f.provider.media.normalizeClip=async(output,settings)=>{durations.push(settings.duration);return{...output,duration:settings.duration};};
  const task=f.runner.validate(draft('clone',{assetIds:[assetId(2)],settings:{duration:4}}));const result=await f.runner.execute(task);
  assert.equal(f.videoCalls.length,8);assert(f.videoCalls.every(call=>call.duration===4));assert.deepEqual(durations,Array(8).fill(0.5));assert.equal(result.outputs[0].duration,4);assert.equal(task.clonePlan.at(-1).sourceRanges[0].end,120);
});

test('长clone：短辅助视频扩展上下文后仍保证每段累计视频≤15秒',async t=>{
  const f=await fixture(t);f.store.assets.get(assetId(2)).duration=116;
  for(const index of [4,5])f.store.assets.set(assetId(index),{id:assetId(index),kind:'reference',mime:'video/mp4',name:`辅助${index}.mp4`,duration:2});
  const task=f.runner.validate(draft('clone',{assetIds:[assetId(2),assetId(4),assetId(5)],settings:{duration:60}}));const result=await f.runner.execute(task);
  assert.equal(result.metadata.segmentCount,11);assert(task.clonePlan.every(plan=>plan.sourceRanges.reduce((sum,range)=>sum+range.contextEnd-range.contextStart,0)<=15.000001));assert.equal(f.videoCalls.length,11);
});

test('长clone：后续切片或预检失败及真实时长>120均先于上传/收费POST',async t=>{
  const f=await fixture(t);f.store.assets.get(assetId(2)).duration=40;const original=f.provider.media.referenceClip;let slices=0;
  f.provider.media.referenceClip=async(...args)=>{if(++slices===3)throw new Error('第三段无法本地转换');return original(...args);};
  await assert.rejects(f.runner.execute(f.runner.validate(draft('clone',{assetIds:[assetId(2)],settings:{duration:60}}))),/第三段/);assert(!f.events.some(event=>event.startsWith('upload:')));assert.equal(f.videoCalls.length,0);
  f.provider.media.referenceClip=original;let validations=0;f.provider.video.validateGeneration=()=>{if(++validations===4)throw new Error('第四段参数无效');};
  await assert.rejects(f.runner.execute(f.runner.validate(draft('clone',{assetIds:[assetId(2)],settings:{duration:60}}))),/第四段/);assert(!f.events.some(event=>event.startsWith('upload:')));assert.equal(f.videoCalls.length,0);
  f.provider.media.duration=async()=>121;
  await assert.rejects(f.runner.execute(f.runner.validate(draft('clone',{assetIds:[assetId(2)]}))),/2–120/);assert(!f.events.some(event=>event.startsWith('upload:')));
});

test('长clone：第二段失败保存第一段和已知taskId，合成失败也仅标记片段，不重复POST',async t=>{
  const f=await fixture(t);f.store.assets.get(assetId(2)).duration=40;let attempts=0;
  f.provider.video.generate=async input=>{const index=++attempts;await input.onSubmitted(`known-clone-${index}`);if(index===2)throw new Error('第二段失败');return{videoUrl:'https://cdn.example/segment.mp4'};};
  const task=f.runner.validate(draft('clone',{assetIds:[assetId(2)],settings:{duration:40}}));await assert.rejects(f.runner.execute(task),/第二段失败/);
  assert.equal(attempts,3);assert.equal(task.outputs.length,2);assert.equal(task.outputs[0].outputRole,'segment');assert.match(task.outputs[0].name,/片段1/);assert.equal(task.metadata.finalOutputId,null);assert.equal(task.checkpoint.taskIds['clone:1'],'known-clone-2');assert.equal(task.checkpoint.pending['clone:1'],true);assert(!f.events.includes('compose'));
  await assert.rejects(f.runner.execute(task),{code:'ALREADY_SUBMITTED'});assert.equal(attempts,3);
  f.provider.video.generate=async input=>{await input.onSubmitted('successful-clone');return{videoUrl:'https://cdn.example/segment.mp4'};};f.provider.media.composeClips=async()=>{throw new Error('合成失败');};
  const second=f.runner.validate(draft('clone',{assetIds:[assetId(2)],settings:{duration:40}}));await assert.rejects(f.runner.execute(second),/合成失败/);assert.equal(second.outputs.length,3);assert(second.outputs.every(asset=>asset.outputRole==='segment'));assert.equal(second.metadata.finalOutputId,null);
});

test('原站七项图片语言实际进入每张prompt，泰国/马来西亚/巴西映射实际语种',async t=>{
  const f=await fixture(t);const variants=[['中文','中文'],['英文','英文'],['泰国','泰语'],['马来西亚','马来语'],['巴西','巴西葡萄牙语'],['不限','语言不限'],['无文案','不包含文案']];
  for(const [language,expected]of variants){const task=f.runner.validate(draft('image-set',{settings:{language},modules:[1,0,0,0,0,0,0,0,0]}));await f.runner.execute(task);assert(f.imageCalls.at(-1).prompt.includes(expected));assert.equal(task.settings.language,language);}
});

test('视频数量：图9/视频3/音频3、总15、累计时长与声音依赖均在本地拒绝', async t => {
  const f = await fixture(t);
  for (let index = 10; index < 35; index++) f.store.assets.set(assetId(index), { id: assetId(index), kind: 'product', mime: 'image/png', name: `图${index}` });
  assert.throws(() => f.runner.validate(draft('video', { assetIds: Array.from({ length: 10 }, (_, index) => assetId(index + 10)) })), /9 张/);
  for (let index = 40; index < 44; index++) f.store.assets.set(assetId(index), { id: assetId(index), kind: 'reference', mime: 'video/mp4', name: `视频${index}`, duration: 4 });
  assert.throws(() => f.runner.validate(draft('video', { assetIds: [40, 41, 42, 43].map(assetId) })), /3 段视频/);
  f.store.assets.get(assetId(40)).duration = 10;
  assert.throws(() => f.runner.validate(draft('video', { assetIds: [assetId(40), assetId(2)] })), /总时长/);
});

test('多模态chat：独立Poryf模型、实际媒体输入与历史，对生成能力不作虚假声明', async t => {
  const calls = []; const f = await fixture(t, { fetchImpl: async (url, options) => { calls.push({ url, options }); return json('建议从产品使用场景开始。'); } });
  const task = f.runner.validate(draft('chat', { assetIds: [assetId(1), assetId(2)], messages: [{ role: 'user', content: '请构思一支广告' }, { role: 'assistant', content: '你希望强调什么？' }] }));
  const result = await f.runner.execute(task);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://token.poryf.com/v1/chat/completions'); assert.equal(calls[0].options.headers.Authorization, `Bearer ${secret}`);
  const body = JSON.parse(calls[0].options.body); assert.equal(body.model, 'kimi-k2.6'); assert.equal(body.messages[1].content, '请构思一支广告'); assert.equal(body.response_format, undefined);
  assert(body.messages.some(message=>Array.isArray(message.content))); assert.match(calls[0].options.body,/image_url|data:image/); assert.doesNotMatch(calls[0].options.body,/未识别内容/);
  assert.equal(result.text, '建议从产品使用场景开始。'); assert.equal(result.outputs.length, 0); assert(result.metadata.notes.some(note => /实际视觉输入/.test(note)));
});

const directorPlan = () => ({ title: '绿色瓶子广告', summary: '从场景需求到产品展示', scenes: [{ start: 0, end: 3, title: '需求', description: '人物在桌前看向镜头', dialogue: '给自己一点新鲜感', camera: '中景缓慢推近', prompt: '清晨的窗边，人物在桌前看向镜头', assetIds:[assetId(1)] }, { start: 3, end: 6, title: '展示', description: '商品瓶身特写', dialogue: '', camera: '近景固定镜头', prompt: '绿色瓶子特写，柔和自然光', assetIds:[assetId(1)] }], notes: ['创作脚本台词，请确认商品卖点。'] });

test('文字编导：结构JSON与连续时间轴可用于普通视频，真实视觉输入与连续时间轴写入方案并保留采样局限', async t => {
  let body; const f = await fixture(t, { config: { textModel: 'custom-text-model', textKey: secret, textBaseUrl: 'https://text.example/v1' }, fetchImpl: async (_, options) => { body = JSON.parse(options.body); return json(directorPlan()); } });
  const result = await f.runner.execute(f.runner.validate(draft('director', { assetIds: [assetId(1)] })));
  assert.equal(body.model, 'custom-text-model'); assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(result.metadata.director.scenes[1].end, 6); assert.equal(result.metadata.director.scenes[0].duration, 3); assert.equal(JSON.parse(result.text).title, '绿色瓶子广告'); assert(result.metadata.director.notes.some(note => /实际视觉输入/.test(note)));
});

test('文字编导：坏JSON、截断、缺场景与断裂时间轴都不自动重试', async t => {
  const f = await fixture(t); const payloads = ['```json\n{}\n```', { title: 'x', summary: 'x', scenes: [] }, { ...directorPlan(), scenes: directorPlan().scenes.map((scene, index) => index ? { ...scene, start: 3.1 } : scene) }, { ...directorPlan(), scenes: [directorPlan().scenes[0]] }];
  for (const payload of payloads) {
    let calls = 0; const runner = createCreativeTools({ ...f, config: f.config, fetchImpl: async () => { calls++; return json(payload); } });
    await assert.rejects(runner.execute(runner.validate(draft('director')))); assert.equal(calls, 1);
  }
  let calls = 0; const runner = createCreativeTools({ ...f, config: f.config, fetchImpl: async () => { calls++; return json('truncated', 200, 'length'); } });
  await assert.rejects(runner.execute(runner.validate(draft('chat'))), { code: 'INVALID_RESPONSE' }); assert.equal(calls, 1);
});

test('工具错误：上游异常和HTTP正文都脱敏、保留checkpoint且不重复POST', async t => {
  const f = await fixture(t); f.provider.image.generate = async () => { throw new Error(`${secret} Bearer ${secret} https://secret.example/path data:image/png;base64,c2VjcmV0`); };
  const task = f.runner.validate(draft('image'));
  await assert.rejects(f.runner.execute(task), error => !/sk-creative|secret.example|c2VjcmV0/.test(error.message)); assert.equal(task.checkpoint.pending['image:0:0'], true);
  let calls = 0; const runner = createCreativeTools({ ...f, config: f.config, fetchImpl: async () => { calls++; return new Response(secret, { status: 401 }); } });
  await assert.rejects(runner.execute(runner.validate(draft('chat'))), error => error.code === 'UPSTREAM_HTTP_ERROR' && !error.message.includes(secret)); assert.equal(calls, 1);
});

test('取消/超时：预取消不请求、在提交中取消或文字超时不会重复提交', async t => {
  const f = await fixture(t); const pre = new AbortController(); pre.abort(new Error(secret));
  await assert.rejects(f.runner.execute(f.runner.validate(draft('image')), { signal: pre.signal }), { name: 'AbortError' }); assert.equal(f.imageCalls.length, 0);
  const controller = new AbortController(); let calls = 0;
  f.provider.image.generate = async () => { calls++; controller.abort(); return new Promise(() => {}); };
  const task = f.runner.validate(draft('image'));
  await assert.rejects(f.runner.execute(task, { signal: controller.signal }), { name: 'AbortError' }); assert.equal(calls, 1); assert.equal(task.checkpoint.pending['image:0:0'], true);
  calls = 0;
  const runner = createCreativeTools({ ...f, config: { ...f.config, textTimeoutMs: 20 }, fetchImpl: async () => { calls++; return new Promise(() => {}); } });
  await assert.rejects(runner.execute(runner.validate(draft('chat'))), { name: 'TimeoutError', code: 'TIMEOUT' }); assert.equal(calls, 1);
});

test('输出回调失败：已经生成的素材仍保存到store，不再创建上游请求', async t => {
  const f = await fixture(t); const task = f.runner.validate(draft('image'));
  await assert.rejects(f.runner.execute(task, { onOutput: async () => { throw new Error(secret); } }), error => !error.message.includes(secret));
  assert.equal(task.outputs.length, 1); assert(f.store.assets.has(task.outputs[0].id)); assert.equal(f.imageCalls.length, 1); assert.equal(f.events.at(-1), 'persist');
});

test('提交前持久化过程中取消：停止在请求之前，不因已调度微任务发起生成', async t => {
  const f = await fixture(t); const controller = new AbortController();
  f.store.persist = async () => { controller.abort(); };
  const task = f.runner.validate(draft('image'));
  await assert.rejects(f.runner.execute(task, { signal: controller.signal }), { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(f.imageCalls.length, 0);
});

test('模拟工具：明确非AI，无生成资产、媒体处理或真实文字请求', async t => {
  let calls = 0; const f = await fixture(t, { mode: 'mock', fetchImpl: async () => { calls++; } });
  for (const tool of ['image', 'image-set', 'video', 'director', 'chat']) {
    const result = await f.runner.execute(f.runner.validate(draft(tool)));
    assert.equal(result.outputs.length, 0); assert.equal(result.metadata.mode, 'mock'); assert.match(result.text, /未调用 AI/);
  }
  assert.equal(calls, 0); assert.equal(f.imageCalls.length, 0); assert.equal(f.videoCalls.length, 0); assert(!f.events.includes('ready'));
});

test('任务素材用途：白名单与媒体匹配，不修改全局分类，提示词按本次角色传递',async t=>{
 const f=await fixture(t);const task=f.runner.validate(draft('image',{assetIds:[assetId(1)],assetRoles:{[assetId(1)]:'person'}}));
 await f.runner.execute(task);assert.equal(f.store.assets.get(assetId(1)).kind,'product');assert.equal(task.assetRoles[assetId(1)],'person');assert.match(f.imageCalls[0].prompt,/参考图1（人物身份）/);
 for(const assetRoles of [{[assetId(2)]:'reference'},{[assetId(1)]:'audio'},{[assetId(1)]:'hacker'},{[assetId(1)]:['product']}])assert.throws(()=>f.runner.validate(draft('image',{assetIds:[assetId(1)],assetRoles})),{code:'INVALID_INPUT'});
 const chat=f.runner.validate(draft('chat',{assetIds:[assetId(1)],assetRoles:{[assetId(1)]:'background'}}));assert.equal(chat.assetRoles[assetId(1)],'background');
});

test('普通长video：60秒480p/768P/1080p两次30秒，2K四次15秒；先全段预检且保留最终/片段',async t=>{
 for(const [resolution,count,length]of [['480p',2,30],['768P',2,30],['1080p',2,30],['2K',4,15]]){
  const f=await fixture(t);let submitted=0;f.provider.video.generate=async input=>{f.events.push('generate:video');f.videoCalls.push(input);await input.onSubmitted(`plain-${++submitted}`);return{videoUrl:'https://cdn.example/segment.mp4'};};
  const task=f.runner.validate(draft('video',{settings:{duration:60,resolution}}));const result=await f.runner.execute(task);
  assert.equal(f.videoCalls.length,count);assert(f.videoCalls.every(call=>call.duration===length));assert.equal(f.events.slice(0,f.events.indexOf('generate:video')).filter(event=>event==='validate:video').length,count*2);
  assert.equal(result.outputs.length,count+1);assert.equal(result.outputs[0].outputRole,'final');assert.equal(result.outputs[0].duration,60);assert(result.outputs.slice(1).every((asset,index)=>asset.outputRole==='segment'&&asset.start===index*length&&asset.end===(index+1)*length));
  assert.equal(result.metadata.pipeline,'segmented-video');assert.equal(result.metadata.finalOutputId,result.outputs[0].id);assert.equal(f.events.filter(event=>event==='compose').length,1);
  assert.deepEqual(Object.keys(task.checkpoint.taskIds),Array.from({length:count},(_,i)=>`video:${i}`));await assert.rejects(f.runner.execute(task),{code:'ALREADY_SUBMITTED'});assert.equal(f.videoCalls.length,count);
 }
});

test('长video：后段预检失败在所有上传之前；中途/合成失败保留已生成片段、不自动重复POST',async t=>{
 const f=await fixture(t);let preflights=0;f.provider.video.validateGeneration=()=>{if(++preflights===2)throw new Error('第二段预检失败');};
 await assert.rejects(f.runner.execute(f.runner.validate(draft('video',{assetIds:[assetId(2)],settings:{duration:60}}))),/第二段预检/);assert(!f.events.some(event=>event.startsWith('upload:')));assert.equal(f.videoCalls.length,0);
 f.provider.video.validateGeneration=()=>{};let attempts=0;f.provider.video.generate=async input=>{const index=++attempts;await input.onSubmitted(`plain-known-${index}`);if(index===2)throw new Error('第二段失败');return{videoUrl:'https://cdn.example/segment.mp4'};};
 const failed=f.runner.validate(draft('video',{settings:{duration:60}}));await assert.rejects(f.runner.execute(failed),/第二段失败/);assert.equal(attempts,2);assert.equal(failed.outputs.length,1);assert.equal(failed.outputs[0].outputRole,'segment');assert.equal(failed.metadata.finalOutputId,null);assert.equal(failed.checkpoint.taskIds['video:1'],'plain-known-2');
 await assert.rejects(f.runner.execute(failed),{code:'ALREADY_SUBMITTED'});assert.equal(attempts,2);
 f.provider.video.generate=async input=>{await input.onSubmitted('plain-success');return{videoUrl:'https://cdn.example/segment.mp4'};};f.provider.media.composeClips=async()=>{throw new Error('合成失败');};
 const uncomposed=f.runner.validate(draft('video',{settings:{duration:60}}));await assert.rejects(f.runner.execute(uncomposed),/合成失败/);assert.equal(uncomposed.outputs.length,2);assert(uncomposed.outputs.every(asset=>asset.outputRole==='segment'));assert.equal(uncomposed.metadata.finalOutputId,null);
});

test('普通video：25秒高清均分两镜最小整数H3生成，再精确裁剪12.5秒；普通短片仍一次',async t=>{
 const f=await fixture(t);const lengths=[];const normalize=f.provider.media.normalizeClip;f.provider.media.normalizeClip=async(output,settings)=>{lengths.push(settings.duration);return normalize(output,settings);};
 const result=await f.runner.execute(f.runner.validate(draft('video',{settings:{duration:25,resolution:'2K'}})));assert.equal(f.videoCalls.length,2);assert(f.videoCalls.every(call=>call.duration===13));assert.deepEqual(lengths,[12.5,12.5]);assert.equal(result.outputs[0].duration,25);
 const short=await f.runner.execute(f.runner.validate(draft('video',{settings:{duration:4.5}})));assert.equal(f.videoCalls.length,3);assert.equal(f.videoCalls[2].duration,5);assert.equal(short.outputs[0].duration,4.5);assert.equal(short.outputs[0].outputRole,'final');
});

test('恢复2K并行长video：全部已接受后只查询缺失结果，复用保存片段且不重复生成', async t => {
 const f=await fixture(t);let submits=0,queries=0;
 f.provider.video.generate=async input=>{const index=++submits;await input.onSubmitted(`resume-video-${index}`);if(index===2)throw new Error('轮询网络断开');return{videoUrl:'https://cdn.example/segment.mp4'};};
 f.provider.video.waitForTask=async({taskId})=>{queries++;assert.equal(taskId,'resume-video-2');return{taskId,videoUrl:'https://cdn.example/recovered.mp4'};};
 const task=f.runner.validate(draft('video',{settings:{duration:60,resolution:'2K'}}));await assert.rejects(f.runner.execute(task),/轮询网络断开/);
 const first=task.outputs[0];assert.deepEqual(f.runner.recoveryInfo(task),{available:true,requiresNewSubmissions:false,unsubmittedSteps:[]});assert.equal(submits,4);assert.equal(queries,0);
 const result=await f.runner.resume(task,{allowNewSubmissions:false});assert.equal(submits,4);assert.equal(queries,1);assert.equal(result.outputs.length,5);assert.equal(result.outputs[1].id,first.id);assert.equal(result.outputs[0].outputRole,'final');assert.equal(new Set(result.outputs.map(a=>a.id)).size,5);
});

test('旧1080p恢复：保留已批准四段15秒计划，前两段只GET，明确补齐后两段且不重分两段',async t=>{
 const f=await fixture(t),queries=[],submits=[];
 const task=f.runner.validate(draft('video',{settings:{duration:60,resolution:'1080p'}}));
 task.videoPlan=Array.from({length:4},(_,index)=>({index,start:index*15,end:(index+1)*15,duration:15,generationDuration:15}));
 task.metadata={mode:'live',pipeline:'segmented-video',segmentCount:4};
 task.checkpoint={startedAt:new Date().toISOString(),taskIds:{'video:0':'legacy-0','video:1':'legacy-1'},pending:{},completed:{},results:{},outputIds:[]};
 f.provider.video.waitForTask=async({taskId})=>{queries.push(taskId);return {taskId,videoUrl:'https://cdn.example/legacy.mp4'};};
 f.provider.video.generate=async input=>{submits.push(input.duration);await input.onSubmitted('remaining-'+submits.length);return {videoUrl:'https://cdn.example/new.mp4'};};
 assert.deepEqual(f.runner.recoveryInfo(task).unsubmittedSteps,['video:2','video:3']);
 const result=await f.runner.resume(task,{allowNewSubmissions:true});
 assert.deepEqual(queries,['legacy-0','legacy-1']);assert.deepEqual(submits,[15,15]);assert.equal(task.videoPlan.length,4);assert.equal(result.outputs[0].duration,60);assert.equal(result.outputs.length,5);
});

test('恢复clone：全部已提交时无需原素材/上传，仅查询缺失片段并合成；checkpoint可JSON重载', async t => {
 const f=await fixture(t);f.store.assets.get(assetId(2)).duration=40;let submits=0,queries=[];
 f.provider.video.generate=async input=>{const index=++submits;await input.onSubmitted(`resume-clone-${index}`);if(index===3)throw new Error('轮询断开');return{videoUrl:'https://cdn.example/segment.mp4'};};
 f.provider.video.waitForTask=async({taskId})=>{queries.push(taskId);return{taskId,videoUrl:'https://cdn.example/recovered.mp4'};};
 const task=f.runner.validate(draft('clone',{assetIds:[assetId(2)],settings:{duration:40}}));await assert.rejects(f.runner.execute(task),/轮询断开/);assert.equal(submits,3);assert.equal(task.outputs.length,2);
 const oldIds=task.outputs.map(a=>a.id),uploads=f.events.filter(e=>e.startsWith('upload:')).length;
 f.store.assets.get(assetId(2)).archived=true;const restored=JSON.parse(JSON.stringify(task));
 const result=await f.runner.resume(restored);assert.equal(submits,3);assert.deepEqual(queries,['resume-clone-3']);assert.equal(f.events.filter(e=>e.startsWith('upload:')).length,uploads);assert.deepEqual(result.outputs.slice(1,3).map(a=>a.id),oldIds);assert.equal(result.outputs[0].outputRole,'final');assert.equal(result.metadata.recovered,true);
});

test('恢复合成失败：全部片段只读本地，移除模型接口后仍可合成，不能把partial当final', async t => {
 const f=await fixture(t);const compose=f.provider.media.composeClips;f.provider.media.composeClips=async()=>{throw new Error('本地合成失败');};
 const task=f.runner.validate(draft('video',{settings:{duration:60}}));await assert.rejects(f.runner.execute(task),/本地合成失败/);assert.equal(task.outputs.length,2);assert.equal(task.metadata.finalOutputId,null);
 const ids=task.outputs.map(a=>a.id);f.provider.video=undefined;f.provider.media.composeClips=compose;
 const result=await f.runner.resume(task);assert.equal(f.videoCalls.length,2);assert.equal(result.outputs.length,3);assert.deepEqual(result.outputs.slice(1).map(a=>a.id),ids);assert.equal(result.metadata.finalOutputId,result.outputs[0].id);assert.equal(f.runner.recoveryInfo(task).requiresNewSubmissions,false);
});

test('恢复图片：同步无ID结果在下载失败后保留，重试下载不重新生图或上传', async t => {
 const f=await fixture(t);const download=f.provider.media.download;let downloads=0;
 f.provider.media.download=async(...args)=>{if(++downloads===1)throw new Error('下载断开');return download(...args);};
 const task=f.runner.validate(draft('image'));await assert.rejects(f.runner.execute(task),/下载断开/);assert.equal(task.checkpoint.results['image:0:0'].imageUrl,'https://cdn.example/output.png');
 const result=await f.runner.resume(JSON.parse(JSON.stringify(task)));assert.equal(f.imageCalls.length,1);assert.equal(downloads,2);assert.equal(result.outputs.length,1);
});

test('恢复同步编码图片：转码或输出回调失败后从本地文件恢复，JSON checkpoint不嵌字节且不新增生图', async t => {
 for(const failure of ['format','callback']) {
  const f=await fixture(t),local=new MediaFiles({dataDir:f.dataDir}),bytes=Buffer.concat([png,Buffer.alloc(2*1024*1024)]),jpeg=Buffer.from([255,216,255,224,0,16,74,70,73,70,255,217]);
  let submissions=0,saves=0,reads=0,conversions=0,callbacks=0;
  f.provider.image.generate=async()=>{submissions++;return{imageBytes:bytes};};
  f.provider.media.ready=async()=>{await mkdir(join(f.dataDir,'outputs'),{recursive:true});};
  f.provider.media.saveImageBytes=async(...args)=>{saves++;return local.saveImageBytes(...args);};
  f.provider.media.readImageOutput=async(...args)=>{reads++;return local.readImageOutput(...args);};
  f.provider.media.download=async()=>assert.fail('同步图片恢复不能发起远端下载');
  f.provider.media.command=async args=>{conversions++;if(conversions===1)throw new Error('本地格式转换故障');await writeFile(args.at(-1),jpeg);};
  const task=f.runner.validate(draft('image',{settings:{format:failure==='format'?'jpeg':'png'}}));
  await assert.rejects(f.runner.execute(task,{onOutput:async()=>{callbacks++;throw new Error('输出回调故障');}}),failure==='format'?/本地格式转换故障/:/输出回调故障/);
  assert.equal(submissions,1);assert.equal(saves,1);assert.deepEqual(task.checkpoint.taskIds,{});assert.deepEqual(task.checkpoint.pending,{});assert.equal(task.checkpoint.completed['image:0:0'],true);
  const result=task.checkpoint.results['image:0:0'];assert.match(result.localImageUrl,/^\/api\/outputs\/[a-f0-9-]{36}\.png$/);assert.equal(result.imageBytes,undefined);assert.equal(result.imageUrl,undefined);
  assert.deepEqual(await readFile(join(f.dataDir,'outputs',result.localImageUrl.split('/').at(-1))),bytes);
  const serialized=JSON.stringify(task);assert(serialized.length<8192,'2MB图片应保存在文件而非checkpoint');assert(!/imageBytes|"type":"Buffer"|data:image/.test(serialized));
  const restored=JSON.parse(serialized);assert.deepEqual(f.runner.recoveryInfo(restored),{available:true,requiresNewSubmissions:false,unsubmittedSteps:[]});
  if(failure==='callback')f.provider.image=undefined;
  const restoredResult=await f.runner.resume(restored,{onOutput:async()=>{callbacks++;}});assert.equal(restoredResult.outputs.length,1);assert.equal(submissions,1);assert.equal(saves,1);assert.equal(restored.outputs.length,1);
  if(failure==='format'){assert.equal(conversions,2);assert.equal(reads,2);assert.equal(callbacks,1);assert.equal(restoredResult.outputs[0].mime,'image/jpeg');assert.deepEqual(await readFile(join(f.dataDir,'assets',restoredResult.outputs[0].id)),jpeg);}
  else {assert.equal(conversions,0);assert.equal(reads,1);assert.equal(callbacks,1);assert.equal(restoredResult.outputs[0].id,task.outputs[0].id);assert.deepEqual(await readFile(join(f.dataDir,'assets',restoredResult.outputs[0].id)),bytes);}
 }
});

test('恢复安全：未知pending始终409，任务输入修改与旧completed无结果均不能重提', async t => {
 const f=await fixture(t);f.provider.video.waitForTask=async()=>{assert.fail('不应查询不明任务');};
 f.provider.video.generate=async()=>{throw new Error('提交响应断开');};
 const unknown=f.runner.validate(draft('video'));await assert.rejects(f.runner.execute(unknown),/提交响应断开/);await assert.rejects(f.runner.resume(unknown,{allowNewSubmissions:true}),{code:'AMBIGUOUS_UPSTREAM_SUBMISSION'});
 const old=f.runner.validate(draft('image'));old.checkpoint={startedAt:'old',pending:{},taskIds:{},completed:{'image:0:0':true},outputIds:[]};await assert.rejects(f.runner.resume(old),{code:'RECOVERY_RESULT_MISSING'});
 const changed=f.runner.validate(draft('image'));const download=f.provider.media.download;f.provider.media.download=async()=>{throw new Error('download');};await assert.rejects(f.runner.execute(changed));changed.prompt='编辑后的任务';await assert.rejects(f.runner.resume(changed),{code:'RECOVERY_INPUT_CHANGED'});f.provider.media.download=download;
});

test('恢复接口身份：更换服务商/模型/账号不能查询同名taskId，本地已有片段仍可独立合成', async t => {
 const f=await fixture(t);f.provider.video.generate=async input=>{await input.onSubmitted('known-provider-task');throw new Error('轮询断开');};f.provider.video.waitForTask=async()=>{assert.fail('不能在不同模型接口查询旧taskId');};
 const task=f.runner.validate(draft('video'));await assert.rejects(f.runner.execute(task));assert.equal(f.runner.recoveryInfo(task).available,true);
 f.provider.video.model='another-video-model';await assert.rejects(f.runner.resume(task),{code:'RECOVERY_PROVIDER_CHANGED'});assert.equal(task.checkpoint.taskIds.video,'known-provider-task');
});

test('保存取消：写入后取消清理文件，不将素材或task.outputs发布', async t => {
 const f=await fixture(t);await mkdir(join(f.dataDir,'assets'),{recursive:true});const controller=new AbortController();
 // Deterministically deliver cancellation at the first post-write signal check.
 const signal={get aborted(){if(readdirSync(join(f.dataDir,'assets')).length)controller.abort();return controller.signal.aborted;},addEventListener:controller.signal.addEventListener.bind(controller.signal),removeEventListener:controller.signal.removeEventListener.bind(controller.signal),throwIfAborted(){if(this.aborted)controller.signal.throwIfAborted();}};
 const task=f.runner.validate(draft('image'));await assert.rejects(f.runner.execute(task,{signal}),{name:'AbortError'});assert.equal(task.outputs.length,0);assert.equal(f.store.assets.size,3);assert.deepEqual(await readdir(join(f.dataDir,'assets')),[]);assert.equal(f.imageCalls.length,1);
});

test('生成编号：案例/上传/归档别名保持唯一，并行落盘后按实际最大编号分配', async t => {
 const f=await fixture(t);f.store.assets.get(assetId(1)).alias='@图片12';f.store.assets.get(assetId(1)).source='example';f.store.assets.get(assetId(1)).archived=true;
 const tasks=[f.runner.validate(draft('image')),f.runner.validate(draft('image'))];const results=await Promise.all(tasks.map(task=>f.runner.execute(task)));assert.deepEqual(results.map(result=>result.outputs[0].alias).sort(),['@图片13','@图片14']);
});

test('全部15项图片技能：专用素材要求、本地拒绝缺项、默认指令实际进入生成请求并保存文件', async t=>{
  const f=await fixture(t);assert.equal(IMAGE_SKILLS.length,15);
  for(const [index,skill] of IMAGE_SKILLS.entries()){
    const references=skill.requirements.flatMap((req,n)=>Array.from({length:req.min},(_,i)=>{const id=assetId(500+index*20+n*4+i);const asset={id,kind:req.role,name:`${skill.name}-${req.label}-${i}.png`,mime:'image/png'};f.store.assets.set(id,asset);return asset;}));
    if(skill.replacementRequired){const asset={id:assetId(900+index),kind:'product',name:'目标商品.png',mime:'image/png'};f.store.assets.set(asset.id,asset);references.push(asset);}
    const roles=Object.fromEntries(references.map(asset=>[asset.id,asset.kind]));const prompt=skill.needsInstruction?'脚本或改款说明：第一镜商品展示，第二镜人物拿起商品；袖口改为窄袖。':'';
    assert.deepEqual(imageSkillErrors(skill.name,references,roles,prompt),[]);
    const task=f.runner.validate(draft('image',{skill:skill.name,prompt,assetIds:references.map(asset=>asset.id),assetRoles:roles}));
    const result=await f.runner.execute(task);const call=f.imageCalls.at(-1);assert(call.prompt.includes(skill.defaultPrompt));assert.equal(call.referenceFiles.length,references.length);assert.equal(result.outputs.length,1);assert.deepEqual(await readFile(join(f.dataDir,'assets',result.outputs[0].id)),png);
    if(skill.requirements.length)assert.throws(()=>f.runner.validate(draft('image',{skill:skill.name,prompt,assetIds:[],assetRoles:{}})),/需要|请选择/);
    if(skill.needsInstruction)assert.throws(()=>f.runner.validate(draft('image',{skill:skill.name,prompt:'',assetIds:references.map(asset=>asset.id),assetRoles:roles})),/请说明|请提供/);
  }
  assert.match(IMAGE_SKILLS.find(skill=>skill.name==='人物四视图').defaultPrompt,/全身正面、全身侧面、全身背面、脸部正面特写/);
  assert.throws(()=>f.runner.validate(draft('image',{skill:'不存在的技能'})),/技能不支持/);
});

test('套图真实分析协议：实际图像输入、九模块JSON解析，未确认和缺商品都不能开始生成', async t=>{
  let body;let preparedAssets;
  const f=await fixture(t,{config:{analysisKey:'analysis-test-key',analysisBaseUrl:'https://vision.example/v1',analysisModel:'vision-model'},prepareMessages:async input=>{preparedAssets=input.assets;return{content:[{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64'),detail:'low'}}],metadata:{analysisMethod:'images-and-sampled-frames',mediaCount:1,audioTranscribed:false}};},fetchImpl:async(url,options)=>{assert.equal(url,'https://vision.example/v1/chat/completions');body=JSON.parse(options.body);return json(suitePlan());}});
  const planned=f.runner.validate(draft('image-plan',{prompt:'',assetIds:[assetId(1)]}));const result=await f.runner.execute(planned);
  assert.equal(f.imageCalls.length,0);assert.equal(preparedAssets[0].id,assetId(1));assert.equal(body.model,'vision-model');assert.equal(body.response_format.type,'json_object');assert(body.messages.some(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==='image_url')));
  assert.equal(result.metadata.imagePlan.modules.length,9);assert.deepEqual(result.metadata.productAssetIds,[assetId(1)]);assert.equal(JSON.parse(result.text).productName,'绿色瓶装商品');
  assert.throws(()=>f.runner.validate(draft('image-set',{planConfirmed:false})),/请确认/);assert.throws(()=>f.runner.validate(draft('image-set',{imagePlan:undefined})),/先分析/);assert.throws(()=>f.runner.validate(draft('image-set',{assetIds:[]})),/真实商品/);assert.throws(()=>f.runner.validate(draft('image-plan',{assetIds:[]})),/商品图片/);
  const accepted=f.runner.validate(draft('image-set',{imagePlan:result.metadata.imagePlan,modules:[1,1,0,0,0,0,0,0,0]}));const images=await f.runner.execute(accepted);
  assert.equal(images.outputs.length,2);assert.equal(f.imageCalls[0].referenceFiles.length,1);assert.equal(f.imageCalls[1].referenceFiles.length,2);assert.match(f.imageCalls[1].prompt,/本套首张成图/);assert.equal(images.metadata.styleReferenceId,images.outputs[0].id);assert.equal(accepted.checkpoint.styleReferenceId,images.outputs[0].id);
  assert(f.imageCalls.every(call=>call.prompt.includes('商品身份与视觉风格约束')));
});

test('Kimi商品分析：仅K2.5/K2.6关闭思考，保持4096输出上限与严格九模块JSON要求',async t=>{
  for(const model of ['kimi-k2.5','kimi-k2.6','moonshotai/kimi-k2.6','vision-model','kimi-k2-thinking-turbo']){
    let body,calls=0;const f=await fixture(t,{config:{analysisKey:'analysis-test-key',analysisBaseUrl:'https://vision.example/v1',analysisModel:model},fetchImpl:async(_,options)=>{calls++;body=JSON.parse(options.body);return json(suitePlan());}});
    const task=f.runner.validate(draft('image-plan',{assetIds:[assetId(1)],prompt:''}));const result=await f.runner.execute(task);
    assert.equal(calls,1);assert.equal(body.max_tokens,4096);assert.equal(body.stream,true);assert.deepEqual(body.stream_options,{include_usage:true});assert.equal(body.response_format.type,'json_object');
    assert.deepEqual(body.thinking,/kimi-k2\.[56]$/.test(model)?{type:'disabled'}:undefined);
    const system=body.messages[0].content;assert.match(system,/每项prompt最多80字/);assert.match(system,/全部正文最多1300字/);
    const example=JSON.parse(system.split('\n').find(line=>line.startsWith('字段及格式示例')).slice('字段及格式示例（示例内容须替换为实际观察）：'.length));
    assert.equal(example.modules.length,9);assert.deepEqual(example.modules.map(item=>item.name),IMAGE_SET_MODULES);assert(example.modules.every(item=>item.prompt.length<=80));
    assert.equal(result.metadata.imagePlan.modules.length,9);assert.equal(f.imageCalls.length,0);
  }
});

test('兼容文字响应：长度截断、空正文、多choice、拒绝和工具返回依然拒绝且只报告安全诊断',async t=>{
  const sensitive='private-reasoning-should-never-be-saved-'+secret;
  const variants=[
    {choices:[{finish_reason:'length',message:{content:JSON.stringify(suitePlan()),reasoning_content:sensitive}}]},
    {choices:[{finish_reason:'stop',message:{content:' \n',reasoning_content:sensitive}}]},
    {choices:[{finish_reason:'stop',message:{content:'有效正文'}},{finish_reason:'stop',message:{content:sensitive}}]},
    {choices:[{finish_reason:'content_filter',message:{content:'',refusal:sensitive}}]},
    {choices:[{finish_reason:'tool_calls',message:{content:'有效正文',tool_calls:[{arguments:sensitive}]}}]},
    {choices:[{finish_reason:sensitive,message:{content:sensitive,reasoning_content:sensitive}}]},
  ];
  for(const payload of variants){
    let calls=0;const f=await fixture(t,{fetchImpl:async()=>{calls++;return new Response(JSON.stringify(payload));}});const task=f.runner.validate(draft('image-plan',{assetIds:[assetId(1)]}));
    await assert.rejects(f.runner.execute(task),error=>{assert.equal(error.code,'INVALID_RESPONSE');assert.match(error.message,/无效.*不完整.*不会自动重试/);assert(!error.message.includes('private-reasoning'));assert(!error.message.includes(secret));return true;});
    assert.equal(calls,1);assert.equal(task.checkpoint.pending.text,true);assert.equal(task.checkpoint.results.text,undefined);assert(!JSON.stringify(task).includes('private-reasoning'));
    await assert.rejects(f.runner.execute(task),{code:'ALREADY_SUBMITTED'});assert.equal(calls,1);
  }
});

test('非空完整正文可含未保存的思考字段；正文不能从reasoning_content补救',async t=>{
  const reasoning='private-reasoning-omit-this-'+secret;let calls=0;
  const f=await fixture(t,{fetchImpl:async()=>{calls++;return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(suitePlan()),reasoning_content:reasoning}}]}));}});
  const task=f.runner.validate(draft('image-plan',{assetIds:[assetId(1)]}));const result=await f.runner.execute(task);assert.equal(calls,1);assert.equal(result.metadata.imagePlan.modules.length,9);assert(!JSON.stringify(task).includes('private-reasoning'));assert(!JSON.stringify(result).includes('private-reasoning'));
  const empty=await fixture(t,{fetchImpl:async()=>new Response(JSON.stringify({choices:[{finish_reason:'length',message:{content:null,reasoning_content:JSON.stringify(suitePlan())}}]}))});
  await assert.rejects(empty.runner.execute(empty.runner.validate(draft('image-plan',{assetIds:[assetId(1)]}))),error=>error.code==='INVALID_RESPONSE'&&/无效.*不完整.*不会自动重试/.test(error.message));
});

test('套图逐张修改：已有成图是第一参考，修改指令与已确认方案传入，只执行所选一张', async t=>{
  const f=await fixture(t);const source=f.runner.validate(draft('image-set',{modules:[1,1,0,0,0,0,0,0,0]}));const original=await f.runner.execute(source);f.imageCalls.length=0;
  const edited=f.runner.validate(draft('image-set',{modules:[1,1,0,0,0,0,0,0,0],moduleIndex:1,itemIndex:0,sourceImageId:original.outputs[1].id,editInstruction:'只改为海蓝背景，保留人物、商品和文字'}));const result=await f.runner.execute(edited);
  assert.equal(f.imageCalls.length,1);assert.equal(f.imageCalls[0].referenceFiles.length,2);assert.match(f.events[f.events.findIndex(event=>event===`convert:image:${original.outputs[1].id}`)],/convert:image/);assert.match(f.imageCalls[0].prompt,/参考图1是本次需要修改的已有成图/);assert.match(f.imageCalls[0].prompt,/海蓝背景/);assert.equal(result.outputs[0].moduleIndex,1);assert.equal(result.metadata.editedFrom,original.outputs[1].id);
  assert.throws(()=>f.runner.validate(draft('image-set',{sourceImageId:original.outputs[1].id,editInstruction:'修改'})),/指定模块/);assert.throws(()=>f.runner.validate(draft('image-set',{moduleIndex:1,itemIndex:0,sourceImageId:original.outputs[1].id,editInstruction:''})),/修改要求/);
});

test('套图恢复：首图参考与确认方案保留，输入被修改不能绑定到旧任务', async t=>{
  const f=await fixture(t);let attempts=0;
  f.provider.image.generate=async input=>{f.imageCalls.push(input);if(++attempts===2){await input.onSubmitted('second-image');throw new Error('暂时失败');}return{imageUrl:'https://cdn.example/first.png'};};
  f.provider.image.waitForTask=async()=>({taskId:'second-image',imageUrl:'https://cdn.example/second.png'});
  const task=f.runner.validate(draft('image-set',{modules:[1,1,0,0,0,0,0,0,0]}));await assert.rejects(f.runner.execute(task));assert.equal(task.outputs.length,1);assert.equal(task.checkpoint.styleReferenceId,task.outputs[0].id);
  const reloaded=JSON.parse(JSON.stringify(task));const completed=await f.runner.resume(reloaded);assert.equal(completed.outputs.length,2);assert.equal(attempts,2);
  const changed=JSON.parse(JSON.stringify(task));changed.imagePlan.visualStyle='改变风格';assert.equal(f.runner.recoveryInfo(changed).code,'RECOVERY_INPUT_CHANGED');
});

test('套图分析端到端本地验收：FFmpeg创建商品图、实际读取缩放、兼容视觉请求、方案确认后真实文件落盘', async t=>{
  let request;
  const f=await fixture(t,{prepareMessages:prepareCreativeMessages,fetchImpl:async(_url,options)=>{request=JSON.parse(options.body);return json(suitePlan());}});
  await mkdir(join(f.dataDir,'assets'),{recursive:true});const ffmpeg=await findFfmpeg();
  await promisify(execFile)(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y','-f','lavfi','-i','color=c=green:s=96x128','-frames:v','1','-c:v','png','-f','image2',join(f.dataDir,'assets',assetId(1))]);
  const original=await readFile(join(f.dataDir,'assets',assetId(1)));assert(original.length>100);
  const task=f.runner.validate(draft('image-plan',{prompt:'分析此商品的颜色和造型',assetIds:[assetId(1)]}));const planned=await f.runner.execute(task);
  const image=request.messages.flatMap(message=>Array.isArray(message.content)?message.content:[]).find(part=>part.type==='image_url');assert.match(image.image_url.url,/^data:image\/jpeg;base64,/);const bytes=Buffer.from(image.image_url.url.split(',')[1],'base64');assert.equal(bytes[0],255);assert.equal(bytes[1],216);assert(planned.metadata.images===1&&planned.metadata.mediaCount===1);
  const generated=await f.runner.execute(f.runner.validate(draft('image-set',{imagePlan:planned.metadata.imagePlan,modules:[1,0,0,0,0,0,0,0,0]})));assert.deepEqual(await readFile(join(f.dataDir,'assets',generated.outputs[0].id)),png);assert.equal((await readdir(join(f.dataDir,'outputs'))).filter(name=>name.includes('.vision')).length,0);
});

test('编导可空说明但需要可视素材，音频不冒充图像，坏套图方案不自动提交生图', async t=>{
  const f=await fixture(t,{fetchImpl:async()=>json('{"modules":[]}')});
  const director=f.runner.validate(draft('director',{prompt:'',assetIds:[assetId(1)],skill:'口播带货'}));assert.match(director.prompt,/先分析所选素材/);
  assert.throws(()=>f.runner.validate(draft('director',{assetIds:[]})),/至少一张图片/);assert.throws(()=>f.runner.validate(draft('director',{assetIds:[assetId(3)]})),/至少一张图片/);
  const task=f.runner.validate(draft('image-plan',{assetIds:[assetId(1)]}));await assert.rejects(f.runner.execute(task),{code:'INVALID_RESPONSE'});assert.equal(f.imageCalls.length,0);assert.equal(task.checkpoint.completed.text,true);await assert.rejects(f.runner.execute(task),{code:'ALREADY_SUBMITTED'});
});
