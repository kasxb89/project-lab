import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Store } from './store.mjs';
import { createExamples, normalizeExampleOperation } from './examples.mjs';
import { createApp } from './app.mjs';
import { findFfmpeg } from './providers/media-files.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC5sAAAAASUVORK5CYII=', 'base64');
const source = name => `https://daai-asset.da-ai.vip/discover/curated/${name}`;
const node = (id, type, overrides = {}) => ({ id, type, title: id, text: '', prompt: '', x: 100, y: 200, assetIds: [], dependencies: [], settings: { ratio: '9:16', resolution: '768P', imageResolution: '2k', duration: 6, audio: true }, exampleSources: [], ...overrides });
const draft = (id, references, prompt = '完整提示词') => ({ id, kind: 'image', title: '公开图片 | 测试', prompt, referenceImages: references.map(src => ({ src })), ratio: '1:1', resolution: '2K', duration: 6 });

async function fixture(t, cases, catalog = [], knobs = {}) {
  const root = await mkdtemp(join(tmpdir(), 'reframe-examples-')), dataDir = join(root, 'data'), publicDir = join(root, 'public');
  await mkdir(join(publicDir, 'source'), { recursive: true });
  const store = new Store(dataDir); await store.init();
  const requests = [];
  const fetchImpl = async (src, options) => {
    const url = new URL(src); assert.equal(url.origin, 'https://daai-asset.da-ai.vip'); assert(!url.username && !url.password);
    assert.equal(options.method, undefined, '案例导入只能GET公开素材'); assert.equal(options.redirect, 'error'); assert(options.signal);
    requests.push(src); await delay(knobs.delay ?? 0);
    return knobs.reply ? knobs.reply(src) : new Response(png, { headers: { 'Content-Type': 'image/png' } });
  };
  const examples = createExamples({ store, dataDir, publicDir, cases, catalog, fetchImpl, config: knobs.config });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await store.close(); } };
  t.after(async () => { await close(); await rm(root, { recursive: true, force: true }); });
  return { root, dataDir, publicDir, store, examples, requests, fetchImpl, close };
}

test('案例草稿：保留完整提示词，按原引用位置改写真实alias，重复来源不复制素材', async t => {
  const first = source('a.png'), second = source('b.png');
  const prompt = '首图@图片1；次图@图片2；同源再次@图片3。\n最后一行不能丢失。';
  const env = await fixture(t, [draft('case-01', [first, second, first], prompt)], [], { delay: 10 });
  const oldId = crypto.randomUUID(); env.store.assets.set(oldId, { id: oldId, kind: 'product', alias: '@图片12', archived: true });
  const [one, two] = await Promise.all([env.examples.apply('case-01'), env.examples.apply('case-01')]);
  assert.equal(env.requests.length, 2); assert.equal(env.store.assets.size, 3); assert.notEqual(one.record.id, two.record.id);
  assert.deepEqual(one.record.data.selected, two.record.data.selected); assert.equal(one.record.data.selected.length, 2);
  assert.equal(one.record.data.prompt, '首图@图片13；次图@图片14；同源再次@图片13。\n最后一行不能丢失。');
  assert.equal(one.record.type, 'draft'); assert.match(one.route, /^\/toolbox\/image-generation\?draft=/);
  for (const id of one.record.data.selected) { const asset = env.store.assets.get(id); assert.equal(asset.url, `/api/assets/${id}/file`); assert.equal(asset.origin, 'example'); assert.equal(asset.source, 'upload'); assert.deepEqual(await readFile(join(env.dataDir, 'assets', id)), png); }
  env.store.assets.get(one.record.data.selected[0]).url=`/api/assets/${one.record.data.selected[0]}`;await env.examples.apply('case-01');assert.equal(env.store.assets.get(one.record.data.selected[0]).url,`/api/assets/${one.record.data.selected[0]}/file`);assert.equal(env.requests.length,2);
  assert.equal(env.store.creativeJobs.size, 0); assert.equal(env.store.jobs.size, 0);
  await env.close();
  const restored = new Store(env.dataDir);
  try { await restored.init(); assert.equal(restored.records.size, 3); assert.equal(restored.records.get(one.record.id).data.prompt, one.record.data.prompt); }
  finally { await restored.close(); }
});

test('案例画布：节点与依赖连接重映射，完整文本/原位置关系保留，海报不充当视频', async t => {
  const original = [node('image', 'image', { x: -200, y: 30, exampleSources: [source('a.png')] }), node('script', 'text', { x: 700, y: -50, text: '第一段\n\n' + '逐镜动作、声音和表情。'.repeat(900) }), node('video', 'video', { x: 900, y: 400, dependencies: ['image', 'script'], exampleSources: [source('poster.png')], examplePreviewUrl: source('poster.png') })];
  const env = await fixture(t, [{ id: 'case-02', kind: 'canvas', title: '完整流程 | 案例', nodes: original }]);
  const result = await env.examples.apply('case-02'), copied = result.record.data.nodes;
  assert.equal(copied.length, original.length); assert(copied.every(item => !original.some(before => before.id === item.id)));
  assert.deepEqual(copied[2].dependencies, [copied[0].id, copied[1].id]); assert.equal(copied[1].text, original[1].text);
  assert.equal(copied[1].x - copied[0].x, original[1].x - original[0].x); assert.equal(Math.min(...copied.map(item => item.x)), 80); assert.equal(Math.min(...copied.map(item => item.y)), 90);
  assert.deepEqual(copied[2].assetIds, []); assert.equal(copied[2].exampleNeedsVideo, true); assert.equal(copied[2].exampleNeedsUpload, true); assert.match(result.warnings[0], /预览图不作为视频/);
  assert.equal(env.requests.length, 1); assert.deepEqual(original[0].assetIds, []); assert.equal(original[0].id, 'image');
  assert.match(result.route, /^\/canvas\/[a-f0-9-]{36}$/); assert.equal(env.store.creativeJobs.size, 0);
});

test('案例导入失败：首图失败不把第二图映射为首图，节点与workflow仍可编辑', async t => {
  const missing = source('missing.png'), success = source('good.png');
  const env = await fixture(t, [draft('case-01', [missing, success], '使用@图片1和@图片2'), { id: 'case-02', kind: 'canvas', title: '失败仍保留', nodes: [node('lost', 'image', { exampleSources: [missing], prompt: '保留@图片1' }), node('downstream', 'video', { dependencies: ['lost'], prompt: '完整执行要求' })] }], [], { reply: src => src === missing ? new Response('unavailable', { status: 503 }) : new Response(png) });
  const result = await env.examples.apply('case-01'); assert.equal(result.record.data.prompt, '使用[待上传图片1]和@图片1'); assert.equal(result.record.data.exampleOriginalPrompt, '使用@图片1和@图片2');
  assert.equal(result.record.data.selected.length, 1); assert.equal(result.warnings.length, 1); assert.match(result.warnings[0], /missing.png/);
  // Missing reference 1 must not accidentally bind to the successful image's alias.
  const canvas = await env.examples.apply('case-02'); assert.equal(canvas.record.data.nodes.length, 2); assert.equal(canvas.record.data.nodes[0].prompt, '保留[待上传图片1]');
  assert.equal(canvas.record.data.nodes[0].exampleNeedsUpload, true); assert.deepEqual(canvas.record.data.nodes[0].assetIds, []); assert.deepEqual(canvas.record.data.nodes[1].dependencies, [canvas.record.data.nodes[0].id]);
  assert(canvas.warnings.some(text => text.includes('missing.png'))); assert.equal(env.store.records.size, 2); assert.equal(env.store.creativeJobs.size, 0);
});

test('案例源去重与缓存：查询参数变体复用同一素材，命中本地cache不发网络', async t => {
  const src = source('same.png'), env = await fixture(t, [draft('case-01', [src]), draft('case-02', [src + '?x-tos-process=resize'])], [{ url: src + '?x-tos-process=thumbnail', path: '/source/safe.png' }]);
  await writeFile(join(env.publicDir, 'source/safe.png'), png);
  const first = await env.examples.apply('case-01'), second = await env.examples.apply('case-02');
  assert.equal(env.requests.length, 0); assert.equal(env.store.assets.size, 1); assert.deepEqual(first.record.data.selected, second.record.data.selected);
  assert.equal(second.record.data.prompt, '完整提示词');
});

test('案例视频草稿：完整60秒参数保留，不在应用时截成30秒或提交生成任务',async t=>{
  const env=await fixture(t,[{...draft('case-01',[],'完整60秒多镜头脚本'),kind:'video',duration:60,resolution:'768P',ratio:'9:16'}]);
  const result=await env.examples.apply('case-01');assert.equal(result.record.data.settings.duration,60);assert.equal(result.record.data.prompt,'完整60秒多镜头脚本');assert.match(result.route,/video-generation/);assert.equal(env.store.creativeJobs.size,0);assert.equal(env.requests.length,0);
});

test('案例边界：未知ID404，非HTTPS/错host/带凭证或端口均不请求外部地址', async t => {
  const unsafe = ['http://daai-asset.da-ai.vip/a0.png', 'https://evil.invalid/a1.png', 'https://daai-asset.da-ai.vip.evil.invalid/a2.png', 'https://user:pass@daai-asset.da-ai.vip/a3.png', 'https://daai-asset.da-ai.vip:444/a4.png', '不是URL'];
  const env = await fixture(t, [draft('case-01', unsafe)]);
  await assert.rejects(env.examples.apply('case-99'), error => error.status === 404); assert.equal(env.store.records.size, 0); assert.equal(env.requests.length, 0);
  const result = await env.examples.apply('case-01'); assert.equal(result.warnings.length, unsafe.length); assert.deepEqual(result.record.data.selected, []); assert.equal(env.requests.length, 0); assert.equal(env.store.assets.size, 0);
});

test('案例缓存路径：拒绝父目录、非source、逃逸symlink和超大文件，保留缺失警告', async t => {
  const sources = ['traversal', 'non-source', 'symlink', 'large'].map(name => source(name + '.png'));
  const env = await fixture(t, [draft('case-01', sources)], sources.map((url, index) => ({ url, path: ['/source/../../outside.png', '/outside.png', '/source/escape.png', '/source/large.png'][index] })));
  await writeFile(join(env.root, 'outside.png'), png); await symlink(join(env.root, 'outside.png'), join(env.publicDir, 'source/escape.png'));
  await writeFile(join(env.publicDir, 'source/large.png'), ''); await truncate(join(env.publicDir, 'source/large.png'), 100 * 1024 * 1024 + 1);
  const result = await env.examples.apply('case-01'); assert.equal(result.warnings.length, 4); assert.deepEqual(result.record.data.selected, []); assert.equal(env.requests.length, 0); assert.equal(env.store.assets.size, 0);
});

test('案例媒体真实性：有效视频实际解码登记，PNG假视频与坏文件不生成资产', async t => {
  const ffmpeg = await findFfmpeg(), run = promisify(execFile); try { await run(ffmpeg, ['-version']); } catch { t.skip('FFmpeg 未安装'); return; }
  const urls = [source('real.mp4'), source('poster.mp4'), source('broken.png')];
  const env = await fixture(t, [{ id: 'case-01', kind: 'canvas', title: '真实视频', nodes: urls.map((url, index) => node('node-' + index, index === 2 ? 'image' : 'video', { exampleSources: [url] })) }], urls.map((url, index) => ({ url, path: ['/source/real.mp4', '/source/poster.png', '/source/broken.png'][index] })), { config: { ffmpegPath: ffmpeg } });
  await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:size=160x120:rate=24', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', join(env.publicDir, 'source/real.mp4')], { timeout: 20000 });
  await writeFile(join(env.publicDir, 'source/poster.png'), png); await writeFile(join(env.publicDir, 'source/broken.png'), 'invalid media');
  const result = await env.examples.apply('case-01'); assert.equal(env.store.assets.size, 1); const actual = [...env.store.assets.values()][0]; assert.equal(actual.kind, 'reference'); assert.equal(actual.mime, 'video/mp4'); assert(Math.abs(actual.duration - 2) < 0.04);
  assert.equal(result.record.data.nodes[0].exampleNeedsVideo, false); assert.equal(result.record.data.nodes[1].exampleNeedsVideo, true); assert.equal(result.record.data.nodes[2].exampleNeedsUpload, true); assert.equal(env.requests.length, 0);
});

test('公开catalog HTTP：curated case apply只保存完整画布与可读文件，客户端不能注入URLs或模型任务', async t => {
  const cases = JSON.parse(await readFile(new URL('../public/source/cases.json', import.meta.url), 'utf8')), captured = cases.find(item => item.id === 'case-02');
  const root = await mkdtemp(join(tmpdir(), 'reframe-examples-http-')); let requests = 0;
  const app = await createApp({ dataDir: root, providerMode: 'mock', fetchImpl: async src => { const url=new URL(src);assert.equal(url.origin, 'https://daai-asset.da-ai.vip'); requests++; return /\.(png|jpe?g|webp)$/.test(url.pathname)?new Response(png):new Response('unavailable', { status: 503 }); } });
  const address = await app.listen(0), base = `http://127.0.0.1:${address.port}`; t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
  const response = await fetch(base + '/api/examples/case-02/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://evil.invalid', tool: 'image', prompt: 'client replacement' }) }); assert.equal(response.status, 201);
  const result = await response.json(); assert.equal(result.record.data.nodes.length, captured.nodes.length); assert.equal(result.record.data.exampleId, captured.id);
  for (const original of captured.nodes.filter(item => item.type === 'text')) assert.equal(result.record.data.nodes.find(item => item.title === original.title).text, original.text);
  assert.equal(app.store.creativeJobs.size, 0); assert.equal(app.store.jobs.size, 0); assert.equal(app.store.records.size, 1);
  assert(app.store.assets.size > 0, '公开案例图片须保存成可读取的本地文件');
  for (const asset of app.store.assets.values()) { const file = await fetch(base + asset.url); assert.equal(file.status, 200); assert.equal(Number(file.headers.get('content-length')), asset.size); }
  const missing = await fetch(base + '/api/examples/case-99/apply', { method: 'POST' }); assert.equal(missing.status, 404); assert.equal(app.store.records.size, 1);
  assert(requests <= captured.nodes.flatMap(node=>node.exampleSources||[]).length);
  // Cached public files avoid a request; any unavailable input remains explicit.
});

test('视频同款保留图片与声音各自的引用编号，原音轨实际解码，不调用生成模型',async t=>{
  const ffmpeg=await findFfmpeg(),run=promisify(execFile);try{await run(ffmpeg,['-version']);}catch{t.skip('FFmpeg 未安装');return;}
  const image=source('ref_0.png'),audio=source('ref_1.wav');
  const env=await fixture(t,[{...draft('case-01',[image],'图片@图片1；原声音@声音1和@音频1'),kind:'video',referenceAudio:[{src:audio}]}],[{url:image,path:'/source/image.png'},{url:audio,path:'/source/voice.wav'}],{config:{ffmpegPath:ffmpeg}});
  await writeFile(join(env.publicDir,'source/image.png'),png);
  await run(ffmpeg,['-y','-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=4','-c:a','pcm_s16le',join(env.publicDir,'source/voice.wav')],{timeout:20000});
  const result=await env.examples.apply('case-01'),assets=result.record.data.selected.map(id=>env.store.assets.get(id));
  assert.equal(assets.length,2);const actual=assets.find(asset=>asset.kind==='audio');assert.equal(actual.mime,'audio/wav');assert(Math.abs(actual.duration-4)<.04);assert.equal(actual.alias,'@音频1');assert.equal(result.record.data.prompt,'图片@图片1；原声音@音频1和@音频1');assert.equal(result.record.data.assetRoles[actual.id],'audio');assert.equal(env.store.creativeJobs.size,0);assert.equal(env.requests.length,0);
});

test('全部17个公开画布：每个节点完整文本与全部连线保真，缺失输入保留且不冒充产物',async t=>{
 const sourceCases=JSON.parse(await readFile(new URL('../public/source/cases.json',import.meta.url),'utf8')),canvases=sourceCases.filter(item=>item.kind==='canvas');assert.equal(canvases.length,17);
 const before=structuredClone(canvases),env=await fixture(t,canvases,[],{reply:()=>new Response('公开输入不可用',{status:404})});let nodes=0,edges=0,texts=0;
 for(const original of canvases){
  const result=await env.examples.apply(original.id),copied=result.record.data.nodes;assert.equal(copied.length,original.nodes.length,original.id);const ids=new Map(original.nodes.map((node,index)=>[node.id,copied[index].id]));assert.equal(new Set(copied.map(node=>node.id)).size,copied.length);
  for(const [index,node]of original.nodes.entries()){
   const clone=copied[index];assert.notEqual(clone.id,node.id);assert.equal(clone.title,node.title);assert.equal(clone.text,node.text,`${original.id}/${node.id}完整文本`);assert.equal(clone.exampleOriginalPrompt,node.prompt||'');
   for(const parent of node.dependencies)assert(ids.has(parent),`${original.id}源连线不能指向丢失节点`);
   assert.deepEqual(clone.dependencies,node.dependencies.map(parent=>ids.get(parent)),`${original.id}/${node.id}连线`);assert.deepEqual(clone.assetIds,[]);assert.equal(clone.outputIds,undefined);assert.equal(clone.taskId,undefined);
   const expected=normalizeExampleOperation(structuredClone(node));
   if(expected.exampleSources?.some(src=>expected.type==='image'?!/\.(mp4|mov|webm)(\?|$)/i.test(src):expected.type==='video'?/\.(mp4|mov|webm)(\?|$)/i.test(src):false)||expected.type==='video'&&!expected.operation&&!expected.prompt?.trim()&&(!expected.dependencies.length||!!expected.exampleSources?.length)||expected.type==='image'&&!expected.prompt?.trim()&&!expected.dependencies.length&&!expected.exampleSources?.length)assert.equal(clone.exampleNeedsUpload,true,`${original.id}/${node.id}缺失输入警告`);
   if(/逐秒拆分/.test(node.title))assert.equal(clone.operation,'frames');
   if(/脚本拆解/.test(node.title))assert.equal(clone.operation,'chat');
   if(index){assert.equal(clone.x-copied[0].x,node.x-original.nodes[0].x);assert.equal(clone.y-copied[0].y,node.y-original.nodes[0].y);}
   nodes++;edges+=node.dependencies.length;if(node.type==='text')texts++;
  }
  assert(result.warnings.length>0);assert.equal(result.record.data.exampleId,original.id);assert.equal(result.record.type,'canvas');
 }
 assert.equal(nodes,174);assert.equal(texts,20);assert(edges>200,'完整采集应保留所有17个画布的可见连线');assert.deepEqual(canvases,before);assert.equal(env.store.records.size,17);assert.equal(env.store.assets.size,0);assert.equal(env.store.creativeJobs.size,0);assert.equal(env.store.jobs.size,0);
 const original=canvases.find(item=>item.id==='case-02'),record=[...env.store.records.values()].find(item=>item.data.exampleId==='case-02'),missing=record.data.nodes[original.nodes.findIndex(item=>item.id==='node-10')];assert.equal(missing.exampleNeedsUpload,true);assert(record.data.warnings.some(message=>message.includes(missing.title)&&message.includes('需上传素材')));
});
