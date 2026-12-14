import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectVideo, validateMediaFile } from '../src/media.ts';
import { readFile } from 'node:fs/promises';

test('AVI前置校验接受常见MIME与无MIME，仍拒绝不匹配类型和超限', () => {
  for (const type of ['video/x-msvideo', 'video/avi', 'video/msvideo', '', 'application/octet-stream']) assert.doesNotThrow(() => validateMediaFile('reference', new File(['RIFF0000AVI '], 'source.AVI', { type })));
  assert.throws(() => validateMediaFile('reference', new File(['x'], 'fake.avi', { type: 'image/png' })), /格式不支持/);
  assert.throws(() => validateMediaFile('reference', { name: 'long.avi', type: 'video/x-msvideo', size: 100 * 1024 * 1024 + 1 }), /100 MB/);
});

test('AVI元数据通过工作区认证请求真实服务端探测，不尝试浏览器AVI解码', async () => {
  const originalFetch = globalThis.fetch, originalDocument = globalThis.document, calls = [];
  globalThis.document = { createElement: () => assert.fail('AVI must not be handed to the browser decoder') };
  globalThis.fetch = async (url, options) => { calls.push({ url: String(url), options }); return new Response(JSON.stringify({ duration: 2.5, width: 640, height: 480 }), { status: 200, headers: { 'Content-Type': 'application/json' } }); };
  try {
    assert.deepEqual(await inspectVideo(new File(['RIFF0000AVI '], 'source.avi', { type: 'video/x-msvideo' })), { duration: 2.5, width: 640, height: 480 });
    assert.equal(calls[0].url, '/api/video/inspect'); assert.equal(calls[0].options.method, 'POST'); assert.equal(calls[0].options.credentials, 'same-origin'); assert(calls[0].options.body instanceof FormData);
  } finally { globalThis.fetch = originalFetch; globalThis.document = originalDocument; }
});

test('视频素材选择与API准备入口接受AVI，画质增强不会被隐式压缩', async () => {
  const picker = await readFile(new URL('../src/AssetPicker.tsx', import.meta.url), 'utf8'), api = await readFile(new URL('../src/api.ts', import.meta.url), 'utf8');
  assert.match(picker, /\.mp4,\.mov,\.avi,\.webm/); assert.match(api, /prepareVideo:[^\n]*prepare-video/);
  assert.doesNotMatch(api.slice(api.indexOf('async upload(')), /prepareVideo|profile:\s*'erase'/);
});
