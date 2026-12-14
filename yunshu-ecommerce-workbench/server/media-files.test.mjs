import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, access, symlink } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaFiles, findFfmpeg, saveGeneratedImage } from './providers/media-files.mjs';

const run = promisify(execFile);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
async function setup(t, fetchImpl) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-media-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  const ffmpeg = await findFfmpeg();
  try { await run(ffmpeg, ['-version']); }
  catch { t.skip('本机没有可运行的 FFmpeg；本地媒体转换测试需要安装 FFmpeg。'); return null; }
  const media = new MediaFiles({ dataDir, ffmpegPath: ffmpeg, fetchImpl });
  await media.ready();
  async function create(format, args, name = `sample.${format}`) {
    const asset = { id: crypto.randomUUID(), name };
    await run(ffmpeg, ['-y', '-nostdin', '-hide_banner', '-loglevel', 'error', ...args, '-f', format, media.path(asset)], { timeout: 20000, maxBuffer: 1024 * 1024 });
    return asset;
  }
  async function describe(path) {
    try { return (await run(ffmpeg, ['-hide_banner', '-i', path], { maxBuffer: 1024 * 1024 })).stderr; }
    catch (error) { return error.stderr || ''; }
  }
  return { dataDir, media, ffmpeg, create, describe };
}

const videoInput = ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24'];
const audioInput = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'];

test('编码模型图片真实解码并保存，只发布本地链接且不额外访问网络',async t=>{
  let network=0;const env=await setup(t,async()=>{network++;throw Error('不应下载');});if(!env)return;
  const source=await env.create('image2',['-f','lavfi','-i','color=c=blue:s=80x120','-frames:v','1','-c:v','png']);
  const bytes=await readFile(env.media.path(source));
  const result=await saveGeneratedImage(env.media,{imageBytes:bytes},undefined);
  assert.match(result.url,/^\/api\/outputs\/[\w-]+\.png$/);assert.deepEqual((await env.media.readImageOutput(result.url)).bytes,bytes);assert.equal(network,0);
  const decoded=await run(env.ffmpeg,['-hide_banner','-loglevel','error','-i',join(env.dataDir,'outputs',result.name),'-f','null','-']);assert.equal(decoded.stderr,'');
  const before=await readdir(join(env.dataDir,'outputs'));
  for(const invalid of [Buffer.from('not image'),Buffer.alloc(20*1024*1024+1)])await assert.rejects(env.media.saveImageBytes(invalid));
  const controller=new AbortController();controller.abort();await assert.rejects(env.media.saveImageBytes(bytes,controller.signal));
  assert.deepEqual(await readdir(join(env.dataDir,'outputs')),before);
});

test('媒体文件：FFmpeg ready、4 秒 MP4 时长、WebM→H.264 MP4 和 PNG 正规化', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create, describe, dataDir } = env;
  await access(join(dataDir, 'outputs'));
  const mp4 = await create('mp4', [...videoInput, ...audioInput, '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-pix_fmt', 'yuv420p']);
  assert(Math.abs(await media.duration(mp4) - 4) < 0.1);
  const converted = await media.video(mp4);
  assert.equal(converted.mime, 'video/mp4');
  assert.equal(converted.bytes.toString('ascii', 4, 8), 'ftyp');
  const output = { id: crypto.randomUUID(), name: 'converted.mp4' };
  await writeFile(media.path(output), converted.bytes);
  const details = await describe(media.path(output));
  assert.match(details, /Video: h264/); assert.match(details, /30 fps/); assert.match(details, /Audio: aac/);
  const image = await create('image2', ['-f', 'lavfi', '-i', 'color=c=0x74956b:size=4500x1000', '-frames:v', '1', '-c:v', 'png']);
  const normalized = await media.image(image);
  assert.equal(normalized.mime, 'image/png'); assert(normalized.bytes.subarray(0, 8).equals(pngSignature));
  assert(normalized.bytes.readUInt32BE(16) <= 4096); assert(normalized.bytes.readUInt32BE(20) <= 4096);
  assert.equal((await readdir(join(dataDir, 'outputs'))).length, 0, '临时转换文件应删除');
});

test('媒体文件：录制式 WebM Duration N/A 使用解码进度测时并转 MP4', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create, describe, dataDir } = env;
  const webm = await create('webm', [...videoInput, '-t', '4', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-live', '1']);
  const header = await describe(media.path(webm));
  assert.match(header, /Duration: N\/A/, '测试输入应模拟浏览器录制时缺失容器时长');
  const actual = await media.duration(webm);
  assert(actual >= 3.8 && actual <= 4.1, `WebM fallback 时长 ${actual}`);
  const normalized = await media.video(webm);
  assert.equal(normalized.mime, 'video/mp4'); assert.equal(normalized.bytes.toString('ascii', 4, 8), 'ftyp');
  assert(normalized.duration >= 3.8 && normalized.duration <= 4.1);
  assert.equal((await readdir(join(dataDir, 'outputs'))).length, 0);
});

test('媒体文件：4 秒 WAV 转 MP3、成片保存 outputs 并移除音轨', async t => {
  let resultBytes;
  const env = await setup(t, async () => new Response(resultBytes, { headers: { 'Content-Type': 'video/mp4' } })); if (!env) return;
  const { media, create, describe, dataDir } = env;
  const wav = await create('wav', [...audioInput, '-t', '4', '-c:a', 'pcm_s16le']);
  const audio = await media.audio(wav);
  assert.equal(audio.mime, 'audio/mpeg'); assert(Math.abs(audio.duration - 4) < 0.1); assert(audio.bytes.length > 1000);
  const mp4 = await create('mp4', [...videoInput, ...audioInput, '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-pix_fmt', 'yuv420p']);
  resultBytes = await readFile(media.path(mp4));
  const saved = await media.download('https://result.example/video.mp4', 'video');
  assert.match(saved.url, /^\/api\/outputs\/[a-f0-9-]+\.mp4$/);
  assert.deepEqual(await readFile(join(dataDir, 'outputs', saved.name)), resultBytes);
  assert.match(await describe(join(dataDir, 'outputs', saved.name)), /Audio: aac/);
  const muted = await media.mute(saved);
  assert.match(await describe(join(dataDir, 'outputs', muted.name)), /Video: h264/);
  assert.doesNotMatch(await describe(join(dataDir, 'outputs', muted.name)), /Audio:/);
  assert.notEqual(muted.name, saved.name);
});

test('媒体下载：拒绝 HTML、声明超限、流中超限、下载中断且不写 outputs', async t => {
  const env = await setup(t); if (!env) return;
  const { dataDir, ffmpeg } = env;
  const make = fetchImpl => new MediaFiles({ dataDir, ffmpegPath: ffmpeg, fetchImpl });
  await assert.rejects(make(async () => new Response('<html>gateway error</html>')).download('https://result.example/file', 'video'), /有效的图片或 MP4/);
  await assert.rejects(make(async () => new Response('small', { headers: { 'Content-Length': String(20 * 1024 * 1024 + 1) } })).download('https://result.example/file', 'image'), /保存上限/);
  const overLimit = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(21 * 1024 * 1024)); controller.close(); } });
  await assert.rejects(make(async () => new Response(overLimit)).download('https://result.example/file', 'image'), /保存上限/);
  const signal = new AbortController();
  const interrupted = make(async (_, options) => {
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue(pngSignature);
      options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
      setTimeout(() => signal.abort(new DOMException('测试主动中断下载', 'AbortError')), 5);
    } });
    return new Response(stream);
  });
  await assert.rejects(interrupted.download('https://result.example/file', 'image', signal.signal), { name: 'AbortError' });
  await assert.rejects(make(async () => new Response('x')).download('file:///etc/passwd', 'image'), /HTTP/);
  assert.deepEqual(await readdir(join(dataDir, 'outputs')), []);
});

test('媒体文件：拒绝过短/过长视频、无音轨输入及非法素材 ID', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create } = env;
  assert.throws(() => media.path({ id: '../outside', name: 'x' }), /ID 无效/);
  for (const seconds of [1, 16]) {
    const asset = await create('mp4', [...videoInput, '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast']);
    await assert.rejects(media.video(asset), /2–15 秒/);
  }
  const silent = await create('mp4', [...videoInput, '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast']);
  await assert.rejects(media.audio(silent), /素材转换失败/);
});

async function saveOutput(env, asset) {
  const output = { name: `${crypto.randomUUID()}.mp4` };
  const bytes = await readFile(env.media.path(asset));
  await writeFile(join(env.dataDir, 'outputs', output.name), bytes);
  return { output, bytes };
}
async function countFrames(media, path) {
  const { stdout } = await media.command(['-i', path, '-map', '0:v:0', '-an', '-progress', 'pipe:1', '-nostats', '-f', 'null', '-']);
  return Number([...stdout.matchAll(/^frame=(\d+)$/gm)].at(-1)?.[1]);
}

test('成片整理：24fps 的 5 秒视频截到 4 秒/96 帧，尺寸不变、去音轨且保留原文件', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create, describe, dataDir } = env;
  const asset = await create('mp4', [...videoInput, ...audioInput, '-t', '5', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-pix_fmt', 'yuv420p']);
  const { output, bytes } = await saveOutput(env, asset);
  const finalized = await media.finalize(output, { duration: 4, audio: false });
  assert.match(finalized.name, /^[a-f0-9-]{36}\.mp4$/);
  assert.equal(finalized.url, `/api/outputs/${finalized.name}`);
  assert.notEqual(finalized.name, output.name);
  const path = join(dataDir, 'outputs', finalized.name);
  const header = await describe(path);
  assert.match(header, /Duration: 00:00:04\.00/);
  assert.match(header, /Video: h264.*320x240/);
  assert.match(header, /24 fps/);
  assert.doesNotMatch(header, /Audio:/);
  assert.equal(await countFrames(media, path), 96);
  assert.deepEqual(await readFile(join(dataDir, 'outputs', output.name)), bytes);
  assert.equal((await readdir(join(dataDir, 'outputs'))).length, 2);

  const withAudio = await media.finalize(output, { duration: 4, audio: true });
  const audioHeader = await describe(join(dataDir, 'outputs', withAudio.name));
  assert.match(audioHeader, /Audio: aac/);
  assert.match(audioHeader, /Duration: 00:00:04\.0[0-5]/);
});

test('成片整理：短片不会补帧到请求时长；保留音轨设置兼容无音轨素材', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create, describe, dataDir } = env;
  const asset = await create('mp4', [...videoInput, '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast']);
  const { output } = await saveOutput(env, asset);
  const finalized = await media.finalize(output, { duration: 4, audio: true });
  const path = join(dataDir, 'outputs', finalized.name);
  assert.match(await describe(path), /Duration: 00:00:02\.00/);
  assert.equal(await countFrames(media, path), 48);
});

test('成片整理：非法文件名、时长和音轨参数在执行 FFmpeg 前拒绝', async () => {
  const media = new MediaFiles({ dataDir: '/not-used' });
  media.command = async () => assert.fail('非法参数不应执行 FFmpeg');
  const valid = { name: `${crypto.randomUUID()}.mp4` };
  for (const name of [undefined, '', '../outside.mp4', '/tmp/out.mp4', 'sample.mp4', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png', `${valid.name}/more`]) {
    await assert.rejects(media.finalize({ name }, { duration: 4, audio: false }), /文件名/);
  }
  for (const duration of [undefined, null, NaN, Infinity, -Infinity, 0, -1, '4', true]) {
    await assert.rejects(media.finalize(valid, { duration, audio: false }), /时长/);
  }
  for (const audio of [undefined, null, 'false', 0]) {
    await assert.rejects(media.finalize(valid, { duration: 4, audio }), /音轨/);
  }
});

test('成片整理：转换失败或中途取消清理新文件，原输入保留', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create, dataDir } = env;
  const outputDir = join(dataDir, 'outputs');
  const broken = { name: `${crypto.randomUUID()}.mp4` };
  await writeFile(join(outputDir, broken.name), 'invalid MP4');
  await assert.rejects(media.finalize(broken, { duration: 4, audio: false }), /素材转换失败/);
  assert.deepEqual(await readdir(outputDir), [broken.name]);
  await rm(join(outputDir, broken.name));

  const asset = await create('mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24', '-t', '5', '-c:v', 'libx264', '-preset', 'ultrafast']);
  const { output, bytes } = await saveOutput(env, asset);
  const controller = new AbortController();
  const watcher = watch(outputDir, (_, name) => {
    if (name && String(name) !== output.name) controller.abort(new DOMException('测试取消成片整理', 'AbortError'));
  });
  try {
    await assert.rejects(media.finalize(output, { duration: 4, audio: false }, controller.signal), { name: 'AbortError' });
  } finally { watcher.close(); }
  assert(controller.signal.aborted, '应在新成片文件创建后取消真实 FFmpeg 进程');
  assert.deepEqual(await readdir(outputDir), [output.name]);
  assert.deepEqual(await readFile(join(outputDir, output.name)), bytes);
  const preAborted = new AbortController(); preAborted.abort();
  await assert.rejects(media.finalize(output, { duration: 4, audio: false }, preAborted.signal), { name: 'AbortError' });
  assert.deepEqual(await readdir(outputDir), [output.name]);
});

async function cacheSetup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-cache-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'outputs'));
  const media = new MediaFiles({ dataDir, fetchImpl: async () => assert.fail('读取本地缓存不得发送网络请求') });
  return { media, dataDir };
}

test('分镜缓存：本地 PNG/JPG/WebP 读取字节和 MIME 正确，源文件不变', async t => {
  const { media, dataDir } = await cacheSetup(t);
  for (const [extension, bytes, mime] of [
    ['png', Buffer.concat([pngSignature, Buffer.from('cached PNG')]), 'image/png'],
    ['jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01]), 'image/jpeg'],
    ['webp', Buffer.from('RIFF\x04\x00\x00\x00WEBP'), 'image/webp'],
  ]) {
    const name = `${crypto.randomUUID()}.${extension}`;
    const path = join(dataDir, 'outputs', name);
    const url = `/api/outputs/${name}`;
    await writeFile(path, bytes);
    const output = await media.readImageOutput(url);
    assert.equal(output.name, name); assert.equal(output.url, url); assert.equal(output.mime, mime);
    assert.deepEqual(output.bytes, bytes);
    assert.deepEqual(await readFile(path), bytes);
  }
  assert.equal((await readdir(join(dataDir, 'outputs'))).length, 3);
});

test('分镜缓存：严格拒绝非本地 UUID、遍历、查询参数与内容格式不符', async t => {
  const { media, dataDir } = await cacheSetup(t);
  const id = crypto.randomUUID();
  for (const url of [undefined, null, `/api/outputs/sample.png`, `/api/outputs/../${id}.png`, `/api/outputs/%2e%2e/${id}.png`, `https://example.com/api/outputs/${id}.png`, `/api/outputs/${id}.mp4`, `/api/outputs/${id}.jpeg`, `/api/outputs/${id}.png?token=x`, `/api/outputs/${id}.png#fragment`, `/api/outputs/${id}.png\n`]) {
    await assert.rejects(media.readImageOutput(url), /地址无效/);
  }
  const mismatched = `${id}.jpg`;
  await writeFile(join(dataDir, 'outputs', mismatched), pngSignature);
  await assert.rejects(media.readImageOutput(`/api/outputs/${mismatched}`), /格式不符/);
  const html = `${crypto.randomUUID()}.png`;
  await writeFile(join(dataDir, 'outputs', html), '<html>not image</html>');
  await assert.rejects(media.readImageOutput(`/api/outputs/${html}`), /格式不符/);
  await assert.rejects(media.readImageOutput(`/api/outputs/${crypto.randomUUID()}.png`), /无法读取/);

  const outside = join(dataDir, 'outside.png');
  await writeFile(outside, pngSignature);
  const linked = `${crypto.randomUUID()}.png`;
  await symlink(outside, join(dataDir, 'outputs', linked));
  await assert.rejects(media.readImageOutput(`/api/outputs/${linked}`), /无法读取/);
  assert.deepEqual(await readFile(outside), pngSignature);
});

test('分镜缓存：20 MB 上限和取消拒绝，已有图片不改变', async t => {
  const { media, dataDir } = await cacheSetup(t);
  const name = `${crypto.randomUUID()}.png`;
  const path = join(dataDir, 'outputs', name);
  const url = `/api/outputs/${name}`;
  const large = Buffer.alloc(20 * 1024 * 1024 + 1); pngSignature.copy(large);
  await writeFile(path, large);
  await assert.rejects(media.readImageOutput(url), /20 MB/);
  await writeFile(path, large.subarray(0, -1));
  assert.equal((await media.readImageOutput(url)).bytes.length, 20 * 1024 * 1024);
  const controller = new AbortController(); controller.abort(new DOMException('测试取消缓存读取', 'AbortError'));
  await assert.rejects(media.readImageOutput(url, controller.signal), { name: 'AbortError' });
  const during = new AbortController();
  const reading = media.readImageOutput(url, during.signal);
  setImmediate(() => during.abort(new DOMException('测试读取中取消', 'AbortError')));
  await assert.rejects(reading, { name: 'AbortError' });
  assert.equal((await readFile(path)).length, 20 * 1024 * 1024);
  assert.deepEqual(await readdir(join(dataDir, 'outputs')), [name]);
});

test('逐镜参考：短镜扩展真实上下文至两秒，长来源裁剪且非法区间拒绝', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create } = env;
  const reference = await create('mp4', [...videoInput, '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast']);
  const short = await media.referenceClip(reference, { start: 0.2, end: 0.7 });
  assert.equal(short.duration, 2); assert.equal(short.sourceStart, 0); assert.equal(short.sourceEnd, 2);
  const later = await media.referenceClip(reference, { start: 17, end: 20 });
  assert.equal(later.duration, 3); assert.equal(later.sourceStart, 17); assert(later.bytes.length > 1000);
  await assert.rejects(media.referenceClip(reference, { start: 0, end: 16 }), /15 秒.*拆分/);
  await assert.rejects(media.referenceClip(reference, { start: 19, end: 21 }), /超出/);
  await assert.rejects(media.referenceClip(reference, { start: -1, end: 2 }), /无效/);
});

test('逐镜合成：不同尺寸、有声与无声片段统一480方形/30fps，并按红→蓝顺序导出4.5秒', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create, describe, dataDir } = env;
  const red = await create('mp4', ['-f', 'lavfi', '-i', 'color=c=red:size=320x240:rate=24', ...audioInput, '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac']);
  const blue = await create('mp4', ['-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=25', '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast']);
  const redSaved = await saveOutput(env, red); const blueSaved = await saveOutput(env, blue);
  const settings = { ratio: '1:1', resolution: '480p', audio: true };
  const first = await media.normalizeClip(redSaved.output, { ...settings, duration: 2 });
  const second = await media.normalizeClip(blueSaved.output, { ...settings, duration: 2.5 });
  assert.match(await describe(join(dataDir, 'outputs', second.name)), /Audio: aac/);
  const before = await readdir(join(dataDir, 'outputs'));
  const result = await media.composeClips([{ url: first.url, duration: 2, end: 2 }, { url: second.url, duration: 2.5, end: 4.5 }], { ...settings, duration: 4.5 });
  const path = join(dataDir, 'outputs', result.name); const details = await describe(path);
  assert.match(details, /Duration: 00:00:04\.50/); assert.match(details, /Video: h264.*480x480/); assert.match(details, /30 fps/); assert.match(details, /Audio: aac.*48000 Hz.*stereo/);
  assert.equal(await countFrames(media, path), 135);
  // FFmpeg's binary stdout is returned as a string by execFile; request a buffer
  // for exact pixel channel values instead of interpreting UTF-8 replacements.
  const sample = async time => (await run(env.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', path, '-frames:v', '1', '-vf', 'crop=2:2:239:239,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer', timeout: 20000 })).stdout;
  const opening = await sample(0.5); const closing = await sample(3);
  assert(opening[0] > 180 && opening[2] < 50, `首镜应为红色：${[...opening]}`);
  assert(closing[2] > 180 && closing[0] < 50, `第二镜应为蓝色：${[...closing]}`);
  assert.equal((await readdir(join(dataDir, 'outputs'))).length, before.length + 1, '合成临时标准化视频应清理');
  assert.deepEqual(await readFile(join(dataDir, 'outputs', redSaved.output.name)), redSaved.bytes, '原生成视频应保留');
});

test('逐镜视频：短于目标拒绝补帧，严格本地地址读取及取消不创建成片', async t => {
  const env = await setup(t); if (!env) return;
  const { media, create, dataDir } = env;
  const source = await create('mp4', [...videoInput, '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast']);
  const { output, bytes } = await saveOutput(env, source);
  await assert.rejects(media.normalizeClip(output, { duration: 2, ratio: '1:1', resolution: '480p', audio: false }), /短于.*重生成/);
  const url = `/api/outputs/${output.name}`;
  assert.deepEqual((await media.readVideoOutput(url)).bytes, bytes);
  for (const invalid of ['https://example.com/video.mp4', '/api/outputs/../outside.mp4', `${url}?download=1`]) await assert.rejects(media.readVideoOutput(invalid), /地址无效/);
  const controller = new AbortController(); controller.abort();
  const before = await readdir(join(dataDir, 'outputs'));
  await assert.rejects(media.composeClips([{ url, duration: 4 }], { duration: 4, ratio: '1:1', resolution: '480p', audio: false }, controller.signal), { name: 'AbortError' });
  assert.deepEqual(await readdir(join(dataDir, 'outputs')), before);
});

test('原生像素合成保持首段320x240，不按2K标签放大；音轨开关和真实时间轴有效', async t => {
  const env = await setup(t); if (!env) return;
  const first = await env.create('mp4', ['-f', 'lavfi', '-i', 'color=c=red:size=320x240:rate=30', ...audioInput, '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac']);
  const second = await env.create('mp4', ['-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=30', '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast']);
  const a = await saveOutput(env, first), b = await saveOutput(env, second);
  const clips = [{ url: `/api/outputs/${a.output.name}`, duration: 2, start: 0, end: 2 }, { url: `/api/outputs/${b.output.name}`, duration: 2, start: 2, end: 4 }];
  for (const audio of [true, false]) {
    const result = await env.media.composeClips(clips, { duration: 4, ratio: '4:3', resolution: '2K', width: 320, height: 240, audio });
    const actual = await env.media.probeOutput(result); assert.equal(actual.width, 320); assert.equal(actual.height, 240); assert.equal(actual.audio, audio); assert(Math.abs(actual.duration - 4) < 0.08); assert.equal((await env.media.probeVideoTrack(result)).duration, 4);
  }
  for (const dimensions of [{ width: 321, height: 240 }, { width: 320 }, { width: 320, height: 180 }]) assert.throws(() => env.media.clipDimensions({ ratio: '4:3', resolution: '2K', ...dimensions }), /尺寸|比例/);
  await assert.rejects(env.media.composeClips([{ ...clips[0], start: 1 }, clips[1]], { duration: 4, ratio: '4:3', resolution: '2K', width: 320, height: 240, audio: false }), /顺序.*时间轴/);
});

test('H3完整240秒16段真实FFmpeg拼接保持64x36和7200帧，红蓝镜头顺序不变', async t => {
  const env = await setup(t); if (!env) return;
  const source = async color => saveOutput(env, await env.create('mp4', ['-f', 'lavfi', '-i', `color=c=${color}:size=64x36:rate=30`, '-t', '15', '-c:v', 'libx264', '-preset', 'ultrafast']));
  const red = await source('red'), blue = await source('blue');
  const clips = Array.from({ length: 16 }, (_, index) => ({ url: `/api/outputs/${(index % 2 ? blue : red).output.name}`, duration: 15, start: index * 15, end: (index + 1) * 15 }));
  const result = await env.media.composeClips(clips, { duration: 240, ratio: '16:9', resolution: '2K', width: 64, height: 36, audio: false });
  const actual = await env.media.probeOutput(result), picture = await env.media.probeVideoTrack(result);
  assert.equal(actual.width, 64); assert.equal(actual.height, 36); assert.equal(actual.audio, false); assert.equal(picture.duration, 240); assert.equal(picture.packets, 7200);
  const sample = async time => (await run(env.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-ss', String(time), '-i', join(env.dataDir, 'outputs', result.name), '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer', timeout: 20000 })).stdout;
  const opening = await sample(1), second = await sample(16), last = await sample(226);
  assert(opening[0] > 180 && opening[2] < 60); assert(second[2] > 180 && second[0] < 60); assert(last[2] > 180 && last[0] < 60);
});
