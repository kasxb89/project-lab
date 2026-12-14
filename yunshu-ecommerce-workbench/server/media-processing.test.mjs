import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { validateMediaTask, executeMediaTask } from './media-processing.mjs';

const run = promisify(execFile);
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-local-tools-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets')); const ffmpeg = await findFfmpeg();
  try { await run(ffmpeg, ['-version']); } catch { t.skip('本机没有 FFmpeg，本地处理测试需要安装 FFmpeg。'); return; }
  const media = new MediaFiles({ dataDir, ffmpegPath: ffmpeg }); await media.ready();
  const store = { assets: new Map(), saves: 0, async persist() { this.saves++; } };
  const create = async (mime, kind, args, name) => {
    const asset = { id: crypto.randomUUID(), kind, mime, name, alias: kind === 'reference' ? '@参考视频1' : '@商品1', source: 'upload' };
    await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', ...args, '-f', mime === 'image/png' ? 'image2' : 'mp4', media.path(asset)], { timeout: 20000 });
    store.assets.set(asset.id, asset); return asset;
  };
  const source = await create('video/mp4', 'reference', ['-f', 'lavfi', '-i', 'color=red:size=160x120:rate=24:duration=2', '-f', 'lavfi', '-i', 'color=blue:size=160x120:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[video]', '-map', '[video]', '-map', '2:a', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac'], 'red-blue.mp4');
  const blue = await create('video/mp4', 'reference', ['-f', 'lavfi', '-i', 'color=blue:size=320x180:rate=25', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast'], 'silent-blue.mp4');
  const picture = await create('image/png', 'product', ['-f', 'lavfi', '-i', 'color=red:size=320x240', '-vf', 'drawbox=x=100:y=80:w=60:h=40:color=white:t=fill', '-frames:v', '1', '-c:v', 'png'], 'label.png');
  const execute = async input => {
    const task = { ...validateMediaTask(input, store), id: crypto.randomUUID() }; const published = [];
    const result = await executeMediaTask(task, { dataDir, store, provider: { config: { ffmpegPath: ffmpeg } }, signal: new AbortController().signal, onProgress: async () => {}, onOutput: async output => published.push(output) });
    assert.deepEqual(result.outputs, published); return result;
  };
  const describe = async asset => { try { return (await run(ffmpeg, ['-hide_banner', '-i', media.path(asset)])).stderr; } catch (error) { return error.stderr; } };
  const pixel = async (asset, x, y, time = 0) => (await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', media.path(asset), '-frames:v', '1', '-vf', `crop=2:2:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer', timeout: 20000 })).stdout;
  return { dataDir, ffmpeg, media, store, source, blue, picture, execute, describe, pixel };
}

test('本地质量处理：720p/30fps实际运动插帧，持久化真实视频及传统处理来源', async t => {
  const env = await fixture(t); if (!env) return;
  const original = await readFile(env.media.path(env.source));
  const result = await env.execute({ tool: 'quality', assetIds: [env.source.id], settings: { resolution: '720p', fps: 30, interpolation: true, denoise: false, sharpen: false } });
  const output = result.outputs[0]; const details = await env.describe(output);
  assert.equal(result.mode, 'local'); assert.equal(output.source, 'generated'); assert.equal(output.processing.method, 'ffmpeg-local'); assert.match(output.processing.label, /未执行 AI 模型修复/);
  assert.equal(output.width, 960); assert.equal(output.height, 720); assert.match(details, /30 fps/); assert.match(details, /Audio: aac/);
  assert(Math.abs(output.duration - 4) < 0.1); assert.equal(env.store.assets.get(output.id), output);
  assert.deepEqual(await readFile(env.media.path(env.source)), original); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('本地区域处理：去除白色标志与用户指定局部模糊，区域外画面保持', async t => {
  const env = await fixture(t); if (!env) return;
  const sourceCenter = await env.pixel(env.picture, 120, 100); assert(sourceCenter[1] > 240);
  const erased = (await env.execute({ tool: 'erase', assetIds: [env.picture.id], settings: { regions: [{ x: 98, y: 78, width: 64, height: 44, unit: 'pixels' }] } })).outputs[0];
  const center = await env.pixel(erased, 120, 100); assert(center[0] > 180 && center[1] < 60, `白色区域应填为背景红色：${[...center]}`);
  const outside = await env.pixel(env.picture, 10, 10); const erasedOutside = await env.pixel(erased, 10, 10);
  assert(outside.every((channel, index) => Math.abs(channel - erasedOutside[index]) <= 3), '区域外仅容许颜色格式转换误差');
  const blurred = (await env.execute({ tool: 'face-privacy', assetIds: [env.picture.id], settings: { regions: [{ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }] } })).outputs[0];
  const edge = await env.pixel(blurred, 100, 100); assert(edge[1] < 220 && edge[1] > 20, `指定区域内边缘应模糊：${[...edge]}`);
  const blurredOutside = await env.pixel(blurred, 10, 10);
  assert(outside.every((channel, index) => Math.abs(channel - blurredOutside[index]) <= 3)); assert.match(blurred.processing.label, /未执行自动人脸识别/);
});

test('本地剪辑：按顺序裁剪、2倍速度、静音和无声片音轨补齐，输出3秒/90帧', async t => {
  const env = await fixture(t); if (!env) return;
  const result = await env.execute({ tool: 'editor', clips: [{ id: env.source.id, start: 0, end: 2, speed: 2, volume: 0 }, { id: env.blue.id, start: 0, end: 2, speed: 1, volume: 1 }],
    settings: { ratio: '1:1', resolution: '480p', fps: 30, audio: true } });
  const output = result.outputs[0]; const details = await env.describe(output); assert.equal(output.width, 480); assert.equal(output.height, 480);
  assert(Math.abs(output.duration - 3) < 0.04); assert.match(details, /Audio: aac.*48000 Hz.*stereo/);
  const red = await env.pixel(output, 240, 240, 0.5); const blue = await env.pixel(output, 240, 240, 2);
  assert(red[0] > 180 && red[2] < 60); assert(blue[2] > 180 && blue[0] < 60);
  const { stdout } = await env.media.command(['-i', env.media.path(output), '-map', '0:v:0', '-an', '-progress', 'pipe:1', '-nostats', '-f', 'null', '-']);
  assert.equal(Number([...stdout.matchAll(/^frame=(\d+)$/gm)].at(-1)?.[1]), 90);
  const pcm = (await run(env.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', env.media.path(output), '-map', '0:a:0', '-f', 's16le', '-ac', '1', 'pipe:1'], { encoding: 'buffer', timeout: 20000 })).stdout;
  let maximum = 0; for (let index = 0; index < pcm.length - 1; index += 2) maximum = Math.max(maximum, Math.abs(pcm.readInt16LE(index)));
  assert(maximum < 10, `静音与无声输入拼接后的音频应静音，最大样本 ${maximum}`);
});

test('本地剪辑真实混轨：延时、裁剪、变速、重叠和音量作用于PCM，成片不被音轨拉长',async t=>{
  const env=await fixture(t);if(!env)return;
  const makeTone=async frequency=>{
    const asset={id:crypto.randomUUID(),kind:'audio',mime:'audio/wav',name:`tone-${frequency}.wav`,source:'upload',duration:999};
    await run(env.ffmpeg,['-y','-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i',`sine=frequency=${frequency}:sample_rate=48000:duration=3`,'-c:a','pcm_s16le','-f','wav',env.media.path(asset)],{timeout:20000});
    env.store.assets.set(asset.id,asset);return asset;
  };
  const first=await makeTone(440),second=await makeTone(880);
  const settings={ratio:'1:1',resolution:'480p',fps:30,audio:true,audioTracks:[
    {id:first.id,start:0.5,end:2.5,offset:1,volume:0.5,speed:1},
    {id:second.id,start:0,end:2,offset:2,volume:0.5,speed:2},
    {id:second.id,start:0,end:2,offset:3.5,volume:0,speed:1},
  ]};
  const result=await env.execute({tool:'editor',clips:[{id:env.blue.id},{id:env.blue.id}],settings});
  const output=result.outputs[0];assert(Math.abs(output.duration-4)<0.04);assert.match(await env.describe(output),/Audio: aac.*48000 Hz.*stereo/);
  const pcm=(await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',env.media.path(output),'-map','0:a:0','-f','s16le','-ac','1','-ar','48000','pipe:1'],{encoding:'buffer',timeout:20000})).stdout;
  const rms=(start,end)=>{let sum=0,count=0;for(let offset=Math.round(start*48000)*2;offset<Math.min(pcm.length,Math.round(end*48000)*2);offset+=2){sum+=pcm.readInt16LE(offset)**2;count++;}return Math.sqrt(sum/count);};
  assert(rms(0.2,0.8)<5,'offset前没有额外音轨');
  const single=rms(1.2,1.8),overlap=rms(2.2,2.8);assert(single>600&&single<1900,`0.5音量后RMS ${single}`);assert(overlap>single*1.25&&overlap<single*1.6,`不同频率重叠需要真正混合：${single}/${overlap}`);
  assert(rms(3.2,3.8)<5,'两段音轨在结束后静音，0音量轨不增加声音');
  assert.deepEqual(output.processing.sourceAssetIds.sort(),[env.blue.id,first.id,second.id].sort());
  assert.throws(()=>validateMediaTask({tool:'editor',assetIds:[first.id],settings:{}},env.store),/至少一个视频片段/);
  await assert.rejects(env.execute({tool:'editor',clips:[{id:env.blue.id}],settings:{audioTracks:[{id:first.id,end:3.2}]} }),/实际时长/);
  await assert.rejects(env.execute({tool:'editor',clips:[{id:env.blue.id}],settings:{audioTracks:[{id:first.id,end:1,offset:2}]} }),/起点/);
});

test('本地剪辑全局静音：无论原片或独立音轨均不输出音轨，非法轨道在执行前拒绝',async t=>{
  const env=await fixture(t);if(!env)return;
  const result=await env.execute({tool:'editor',assetIds:[env.source.id],clips:[{id:env.source.id,start:0,end:2}],settings:{resolution:'480p',audio:false,audioTracks:[{id:env.source.id,start:0,end:2,offset:0,volume:2,speed:1}]}});
  assert.doesNotMatch(await env.describe(result.outputs[0]),/Audio:/);assert(Math.abs(result.outputs[0].duration-2)<0.04);
  for(const invalid of [{offset:-1},{speed:0},{volume:3},{start:2,end:1}])assert.throws(()=>validateMediaTask({tool:'editor',assetIds:[env.source.id],settings:{audioTracks:[{id:env.source.id,...invalid}]}},env.store),/音频/);
  await assert.rejects(env.execute({tool:'editor',assetIds:[env.blue.id],settings:{audioTracks:[{id:env.blue.id}]} }),/没有可解码的音轨/);
});

test('真实抽帧：逐秒时间戳与场景切换关键帧均来自原视频且资产别名稳定', async t => {
  const env = await fixture(t); if (!env) return;
  const seconds = await env.execute({ tool: 'frames', assetIds: [env.source.id], settings: { mode: 'per-second', interval: 1 } });
  assert.deepEqual(seconds.outputs.map(output => output.timestamp), [0, 1, 2, 3]);
  assert(seconds.outputs.every(output => output.kind === 'frame' && output.mime === 'image/png'));
  assert.equal(seconds.outputs[0].alias, '@关键帧1'); assert.equal(seconds.outputs[3].alias, '@关键帧4');
  const cuts = await env.execute({ tool: 'frames', assetIds: [env.source.id], settings: { mode: 'keyframes', threshold: 0.3 } });
  assert.equal(cuts.outputs.length, 2); assert(Math.abs(cuts.outputs[0].timestamp) < 0.01); assert(Math.abs(cuts.outputs[1].timestamp - 2) < 0.1);
  assert.equal(cuts.outputs[0].alias, '@关键帧5'); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('分镜拼图：实际抽帧组成带时间戳图片，保存帧引用并可供下游使用',async t=>{
  const env=await fixture(t);if(!env)return;
  const result=await env.execute({tool:'frames',assetIds:[env.source.id],settings:{mode:'per-second',interval:1,contactSheet:true,columns:2}});
  const frames=result.outputs.filter(output=>!output.contactSheet),sheet=result.outputs.find(output=>output.contactSheet);
  assert.equal(frames.length,4);assert(sheet);assert.equal(sheet.mime,'image/png');assert.equal(sheet.width,480);assert.equal(sheet.height,408);
  assert.deepEqual(sheet.timestamps,[0,1,2,3]);assert.deepEqual(sheet.sourceFrameIds,frames.map(frame=>frame.id));assert.equal(result.metadata.contactSheet,sheet.id);assert.equal(result.metadata.frameCount,4);
  const top=await env.pixel(sheet,60,60),bottom=await env.pixel(sheet,60,264);
  assert(top[0]>180&&top[2]<40,'第一行来自红色原片');assert(bottom[2]>180&&bottom[0]<40,'第二行来自蓝色原片');
  const label=await env.pixel(sheet,10,186);assert(label.every(channel=>channel>200),'拼图包含真实绘制的序号和时间戳标签');
  const keyframes=await env.execute({tool:'frames',assetIds:[env.source.id],settings:{mode:'keyframes',contactSheet:true,columns:4}});
  assert.equal(keyframes.outputs.length,3);assert.deepEqual(keyframes.outputs.at(-1).timestamps,[0,2]);
  assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});

test('画质场景实际改变像素，专业版强制AI执行且不会退回基础滤镜',async t=>{
  const env=await fixture(t);if(!env)return;
  const standard={tool:'quality',assetIds:[env.picture.id],settings:{resolution:'original',denoise:false,sharpen:false,category:'AIGC',version:'standard'}};
  const source=(await env.execute(standard)).outputs[0];
  const drama=await env.execute({...standard,settings:{...standard.settings,category:'短剧'}});
  assert.notDeepEqual(await readFile(env.media.path(source)),await readFile(env.media.path(drama.outputs[0])),'短剧对比和饱和度配置必须改变实际输出');
  assert.equal(drama.metadata.category,'短剧');assert.equal(drama.metadata.neural,false);
  const professional=validateMediaTask({...standard,settings:{...standard.settings,version:'professional',processingMethod:'basic'}},env.store);
  assert.equal(professional.settings.processingMethod,'ai');assert.equal(professional.settings.version,'professional');
  await assert.rejects(env.execute(professional),/AI 处理需由本地模型/);
  assert.throws(()=>validateMediaTask({...standard,settings:{category:'任意名称'}},env.store),/增强场景/);
  assert.throws(()=>validateMediaTask({tool:'frames',assetIds:[env.source.id],settings:{contactSheet:'true'}},env.store),/拼图设置/);
  assert.throws(()=>validateMediaTask({tool:'frames',assetIds:[env.source.id],settings:{columns:1.5}},env.store),/列数/);
});

test('标准画质增强接受真实5分钟素材，保持完整时长与原音轨',async t=>{
  const env=await fixture(t);if(!env)return;
  const long={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'five-minutes.mp4',duration:1};
  await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-f','lavfi','-i','color=c=0x7091ab:s=64x48:r=1',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','300','-c:v','libx264','-preset','ultrafast','-c:a','aac','-f','mp4',env.media.path(long)],{timeout:20000});
  env.store.assets.set(long.id,long);
  const result=await env.execute({tool:'quality',assetIds:[long.id],settings:{resolution:'original',category:'UGC',fps:'original'}});
  assert(Math.abs(result.outputs[0].duration-300)<0.1);assert.match(await env.describe(result.outputs[0]),/Audio: aac/);
  assert.equal(result.metadata.category,'UGC');assert.equal(result.outputs[0].width,64);assert.equal(result.outputs[0].height,48);
});

test('角色候选帧：1秒真实视频均匀抽取12张供手选，帧数量/来源时点不依赖登记时长',async t=>{
  const env=await fixture(t);if(!env)return;
  const short={id:crypto.randomUUID(),kind:'reference',mime:'video/mp4',name:'short.mp4',duration:999};
  await run(env.ffmpeg,['-y','-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x120:rate=24:duration=1','-c:v','libx264','-preset','ultrafast','-f','mp4',env.media.path(short)],{timeout:20000});env.store.assets.set(short.id,short);
  const result=await env.execute({tool:'frames',assetIds:[short.id],settings:{mode:'samples',count:12}});
  assert.equal(result.outputs.length,12);assert.equal(result.outputs[0].timestamp,0);assert(Math.abs(result.outputs.at(-1).timestamp-23/24)<0.001);
  for(const [index,output]of result.outputs.entries()){assert.equal(output.kind,'frame');assert.equal(output.mime,'image/png');assert.equal(output.processing.tool,'frames');assert.deepEqual(output.processing.sourceAssetIds,[short.id]);assert(output.timestamp<1);if(index)assert(output.timestamp>result.outputs[index-1].timestamp);}
  assert.notDeepEqual(await readFile(env.media.path(result.outputs[0])),await readFile(env.media.path(result.outputs.at(-1))), '不同时点的运动画面必须来自实际视频');
  for(const count of[0,61,1.5])assert.throws(()=>validateMediaTask({tool:'frames',assetIds:[short.id],settings:{mode:'samples',count}},env.store),/数量/);
});

test('角色候选帧：音轨比画面长时按真实视频帧取样，末帧可解码且不伪造音频尾画面', async t => {
  const env = await fixture(t); if (!env) return;
  const source = { id: crypto.randomUUID(), kind: 'reference', mime: 'video/mp4', name: 'audio-tail.mp4', duration: 999 };
  await run(env.ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=30:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-f', 'mp4', env.media.path(source)], { timeout: 20000 });
  env.store.assets.set(source.id, source);
  assert(await env.media.duration(source) >= 3, '回归素材的容器确实含更长音轨');
  const result = await env.execute({ tool: 'frames', assetIds: [source.id], settings: { mode: 'samples', count: 12 } });
  assert.equal(result.outputs.length, 12);
  assert(Math.abs(result.outputs.at(-1).timestamp - 59 / 30) < 0.00001);
  assert(result.outputs.every(output => output.timestamp < 2));
  const finalFrame = result.outputs.at(-1);
  const actualFinalFrame = await env.media.frameAt(source, 59 / 30 - 0.00001);
  assert.deepEqual(await readFile(env.media.path(finalFrame)), actualFinalFrame.bytes, '末帧图片必须来自最后实际画面');
  const seconds = await env.execute({ tool: 'frames', assetIds: [source.id], settings: { mode: 'per-second', interval: 1 } });
  assert.deepEqual(seconds.outputs.map(output => output.timestamp), [0, 1]);
  await assert.rejects(env.execute({ tool: 'frames', assetIds: [source.id], settings: { mode: 'samples', count: 12, end: 3 } }), /实际画面时长/);
  assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});

test('角色音频参考：真实原音轨裁剪为2秒WAV，无声片明确失败且不制造声音',async t=>{
  const env=await fixture(t);if(!env)return;
  const result=await env.execute({tool:'extract-audio',assetIds:[env.source.id],settings:{start:1,end:3}}),output=result.outputs[0];
  assert.equal(output.kind,'audio');assert.equal(output.mime,'audio/wav');assert(Math.abs(output.duration-2)<0.04);assert.equal(output.width,undefined);assert.equal(output.processing.tool,'extract-audio');assert.deepEqual(output.processing.sourceAssetIds,[env.source.id]);assert.match(output.processing.label,/未执行语音克隆/);
  const details=await env.describe(output);assert.match(details,/Audio: pcm_s16le.*48000 Hz.*(?:stereo|2 channels)/);assert.doesNotMatch(details,/Video:/);
  const pcm=(await run(env.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-i',env.media.path(output),'-f','s16le','-ac','1','pipe:1'],{encoding:'buffer',timeout:20000})).stdout;
  assert(pcm.length>48000*2*1.95);assert(pcm.some(byte=>byte!==0),'真实音轨必须含原声信号');
  const count=env.store.assets.size;await assert.rejects(env.execute({tool:'extract-audio',assetIds:[env.blue.id]}),/没有可解码的音轨/);assert.equal(env.store.assets.size,count);
  await assert.rejects(env.execute({tool:'extract-audio',assetIds:[env.source.id],settings:{end:5}}),/实际时长/);
  assert.throws(()=>validateMediaTask({tool:'extract-audio',assetIds:[env.picture.id]},env.store),/含音轨/);assert.deepEqual(await readdir(join(env.dataDir,'outputs')),[]);
});

test('运动参考：保存真实灰度视频，明确未执行姿态或深度提取', async t => {
  const env = await fixture(t); if (!env) return;
  const result = await env.execute({ tool: 'action-reference', assetIds: [env.source.id], settings: { style: 'grayscale', audio: false } });
  const output = result.outputs[0]; const color = await env.pixel(output, 50, 50, 0.5);
  assert(Math.max(...color) - Math.min(...color) < 4); assert.match(output.processing.label, /未执行姿态.*深度估计/); assert.doesNotMatch(await env.describe(output), /Audio:/);
});

test('本地任务校验与取消：非法速度、矩形、实际来源范围均拒绝且不发布伪结果', async t => {
  const env = await fixture(t); if (!env) return;
  const inputs = [
    { tool: 'editor', clips: [{ id: env.source.id, speed: 0 }] },
    { tool: 'editor', clips: [{ id: env.source.id, start: 2, end: 1 }] },
    { tool: 'erase', assetIds: [env.source.id], settings: { regions: [{ x: 0.9, y: 0, width: 0.2, height: 0.1 }] } },
    { tool: 'face-privacy', assetIds: [env.source.id], settings: {} },
    { tool: 'frames', assetIds: [env.picture.id] },
  ];
  for (const input of inputs) assert.throws(() => validateMediaTask(input, env.store));
  const count = env.store.assets.size;
  await assert.rejects(env.execute({ tool: 'editor', clips: [{ id: env.source.id, start: 0, end: 5 }] }), /超出.*实际时长/);
  await assert.rejects(env.execute({ tool: 'frames', assetIds: [env.source.id], settings: { interval: 0.1, maxFrames: 5 } }), /超过.*上限/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(executeMediaTask({ tool: 'action-reference', assetIds: [env.source.id] }, { dataDir: env.dataDir, store: env.store, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(env.store.assets.size, count); assert.deepEqual(await readdir(join(env.dataDir, 'outputs')), []);
});
