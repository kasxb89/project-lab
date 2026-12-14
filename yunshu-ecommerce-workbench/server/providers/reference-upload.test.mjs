import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { uploadModelReference } from './reference-upload.mjs';

const fixture = extra => ({ assetId: '40000000-0000-4000-8000-000000000001', modelId: 'seedance-2.5', protocol: 'ark-videos', kind: 'video', file: { bytes: Buffer.from('controlled-reference-bytes'), mime: 'video/mp4', name: 'source.mp4' }, bridge: { baseUrl: 'https://upload.invalid/objects', apiKey: 'fixture-upload-secret' }, ...extra });

test('私有上传桥接：真实字节、MIME及摘要随表单发送，稳定幂等键绑定内容且不传模型凭据', async () => {
  const calls = [];
  const fetchImpl = async (address, options) => {
    assert.equal(address, 'https://upload.invalid/objects'); assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error');
    const headers = new Headers(options.headers); assert.equal(headers.get('Authorization'), 'Bearer fixture-upload-secret');
    const body = options.body, file = body.get('file'), bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(body.get('assetId'), fixture().assetId); assert.equal(body.get('protocol'), 'ark-videos'); assert.equal(body.get('modelId'), 'seedance-2.5'); assert.equal(body.get('kind'), 'video'); assert.equal(file.type, 'video/mp4');
    assert.equal(body.get('sha256'), createHash('sha256').update(bytes).digest('hex')); assert.deepEqual([...body.keys()].sort(), ['assetId', 'file', 'kind', 'modelId', 'protocol', 'sha256']);
    calls.push({ key: headers.get('Idempotency-Key'), bytes }); return Response.json({ url: 'asset://uploaded_reference' });
  };
  assert.equal(await uploadModelReference(fixture({ fetchImpl })), 'asset://uploaded_reference');
  await uploadModelReference(fixture({ fetchImpl }));
  await uploadModelReference(fixture({ fetchImpl, file: { ...fixture().file, bytes: Buffer.from('different-reference-content') } }));
  assert.equal(calls[0].key, calls[1].key); assert.notEqual(calls[0].key, calls[2].key); assert.deepEqual(calls[0].bytes, fixture().file.bytes);
});

test('私有上传桥接：未配置、无效返回地址、超大返回和网络中断不会假装上传成功或自动重发', async () => {
  let calls = 0;
  await assert.rejects(uploadModelReference(fixture({ bridge: {}, fetchImpl: () => { calls++; } })), { code: 'REFERENCE_UPLOAD_REQUIRED', status: 503 }); assert.equal(calls, 0);
  for (const result of [{ url: 'http://127.0.0.1/private.mp4' }, { url: '/api/assets/private' }, { url: 'mm_file://fake' }, { url: 'https://user:fixture-upload-secret@public.example/file' }]) {
    await assert.rejects(uploadModelReference(fixture({ fetchImpl: async () => { calls++; return Response.json(result); } })), error => error.code === 'INVALID_INPUT' && !error.message.includes('fixture-upload-secret'));
  }
  await assert.rejects(uploadModelReference(fixture({ fetchImpl: async () => Response.json({ url: 'https://media.example/' + 'x'.repeat(17000) }) })), { code: 'INVALID_RESPONSE' });
  const before = calls;
  await assert.rejects(uploadModelReference(fixture({ fetchImpl: async () => { calls++; throw new Error('fixture-upload-secret https://internal.invalid'); } })), error => error.code === 'MODEL_CONNECTION_FAILED' && !/fixture-upload-secret|internal/.test(error.message));
  assert.equal(calls, before + 1);
});

test('私有上传桥接：预取消不请求，Wan可使用返回的OSS地址且不能将其冒充Ark资产', async () => {
  const controller = new AbortController(); controller.abort(); let calls = 0;
  await assert.rejects(uploadModelReference(fixture({ signal: controller.signal, fetchImpl: () => { calls++; } })), { name: 'AbortError' }); assert.equal(calls, 0);
  const fetchImpl = async () => { calls++; return Response.json({ url: 'oss://controlled-bucket/voice.wav' }); };
  assert.equal(await uploadModelReference(fixture({ protocol: 'dashscope-videos', modelId: 'wan-3.0', kind: 'audio', fetchImpl })), 'oss://controlled-bucket/voice.wav');
  await assert.rejects(uploadModelReference(fixture({ fetchImpl })), { code: 'INVALID_INPUT' }); assert.equal(calls, 2);
});
