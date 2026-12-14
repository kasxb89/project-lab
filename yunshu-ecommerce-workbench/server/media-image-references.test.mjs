import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';
import { ToApisImageClient } from './providers/toapis.mjs';

const run = promisify(execFile);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const imageBudget = 10 * 1024 * 1024;

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-reference-image-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, 'assets'));
  const media = new MediaFiles({ dataDir, ffmpegPath: await findFfmpeg(), fetchImpl: () => assert.fail('图片预处理不得请求网络') });
  await media.ready();
  return { dataDir, media };
}

function texture(length) {
  const bytes = Buffer.allocUnsafe(length);
  let seed = 0x71a229;
  for (let i = 0; i < length; i++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    bytes[i] = seed & 255;
  }
  return bytes;
}

test('高纹理大 JPEG 转 PNG 膨胀后仍带真实参考图上传，预算、比例与 MIME 均正确', async t => {
  const { dataDir, media } = await fixture(t);
  const source = { id: crypto.randomUUID(), name: 'texture-product.jpg' };
  const rawPath = join(dataDir, 'texture.rgb');
  const width = 2386, height = 2802;
  await writeFile(rawPath, texture(width * height * 3));
  await media.command(['-y', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${width}x${height}`, '-i', rawPath, '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '8', '-f', 'image2', media.path(source)]);
  const original = await readFile(media.path(source));
  assert(original.length < imageBudget, '真实 JPEG 输入应小于网关上传上限');
  assert.deepEqual(original.subarray(0, 3), Buffer.from([255, 216, 255]));
  const expanded = await media.converted(source, 'png', ['-frames:v', '1', '-vf', 'format=rgba', '-compression_level', '9']);
  assert(expanded.length > imageBudget, '复现 JPEG 很小但 PNG 超过 10 MB 的故障');

  const reference = await media.image(source);
  assert(reference.bytes.length <= imageBudget);
  assert(reference.bytes.subarray(0, 8).equals(pngSignature));
  assert.equal(reference.mime, 'image/png');
  assert.match(reference.name, /\.png$/);
  const outputWidth = reference.bytes.readUInt32BE(16), outputHeight = reference.bytes.readUInt32BE(20);
  assert(outputWidth <= 2048 && outputHeight <= 2048);
  assert(Math.max(outputWidth, outputHeight) >= 1600, '缩图应保留足够的商品细节');
  assert(Math.abs(outputWidth / outputHeight - width / height) < 0.001);
  assert.deepEqual(await readFile(media.path(source)), original, '预处理不得修改原素材');

  let uploads = 0;
  const client = new ToApisImageClient({ apiKey: 'test-only-key', fetchImpl: async (url, request) => {
    uploads++;
    assert.match(url, /\/uploads\/images$/);
    assert.equal(request.method, 'POST');
    const file = request.body.get('file');
    assert.equal(file.type, 'image/png');
    assert.equal(file.size, reference.bytes.length);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), reference.bytes);
    return Response.json({ success: true, data: { url: 'https://reference.invalid/converted.png' } });
  } });
  assert.equal(await client.upload(reference), 'https://reference.invalid/converted.png');
  assert.equal(uploads, 1, '不得重试上传或转为无参考图生成');
  assert.deepEqual(await readdir(join(dataDir, 'outputs')), [], '所有临时转换与快照应清理');
});

test('透明且不可压缩的 2048 图片按字节继续缩小，保留真实 alpha 而不是转 JPEG', async t => {
  const { dataDir, media } = await fixture(t);
  const source = { id: crypto.randomUUID(), name: 'transparent-texture.png' };
  const rawPath = join(dataDir, 'texture.rgba');
  await writeFile(rawPath, texture(2048 * 2048 * 4));
  await media.command(['-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '2048x2048', '-i', rawPath, '-frames:v', '1', '-c:v', 'png', '-f', 'image2', media.path(source)]);
  assert((await readFile(media.path(source))).length > imageBudget);
  const reference = await media.image(source);
  assert(reference.bytes.length <= imageBudget);
  assert.equal(reference.bytes.readUInt32BE(16), 1600);
  assert.equal(reference.bytes.readUInt32BE(20), 1600);
  assert.equal(reference.bytes[25], 6, 'PNG 编码应保留 RGBA 透明通道');
  const outputPath = join(dataDir, 'verified.png');
  await writeFile(outputPath, reference.bytes);
  const { stdout } = await run(media.ffmpeg, ['-v', 'error', '-i', outputPath, '-vf', 'alphaextract', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], { encoding: 'buffer', maxBuffer: 3 * 1024 * 1024 });
  assert(stdout.some(value => value > 0 && value < 255), '解码后确有半透明像素');
  assert.deepEqual(await readdir(join(dataDir, 'outputs')), []);
});

test('参考图预处理拒绝符号链接、大文件和取消，失败后清理快照', async t => {
  const { dataDir, media } = await fixture(t);
  const outside = join(dataDir, 'outside.jpg');
  await writeFile(outside, 'outside');
  const linked = { id: crypto.randomUUID(), name: 'symlink.jpg' };
  await symlink(outside, media.path(linked));
  await assert.rejects(media.image(linked), /普通图片文件/);
  const large = { id: crypto.randomUUID(), name: 'large.jpg' };
  await writeFile(media.path(large), Buffer.alloc(20 * 1024 * 1024 + 1));
  await assert.rejects(media.image(large), /20 MB/);
  const malformed = { id: crypto.randomUUID(), name: 'invalid.jpg' };
  await writeFile(media.path(malformed), 'not an image');
  await assert.rejects(media.image(malformed), /转换失败/);
  const controller = new AbortController();
  controller.abort(new Error('测试取消'));
  await assert.rejects(media.image(malformed, controller.signal), /测试取消/);
  assert.deepEqual(await readdir(join(dataDir, 'outputs')), []);
});
