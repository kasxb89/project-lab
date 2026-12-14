import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadHappyWanReference } from './happywan-reference-upload.mjs';

const policy = () => ({ upload_host: 'https://dashscope-file-test.oss-cn-beijing.aliyuncs.com', upload_dir: 'dashscope-instant/test/2026-12-10/upload', policy: 'synthetic-policy', signature: 'synthetic-signature', oss_access_key_id: 'synthetic-upload-key', x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true', expire_in_seconds: 300, max_file_size_mb: 100 });
const input = () => ({ assetId: 'synthetic-video', file: { bytes: new Uint8Array([0, 1, 2, 3]), mime: 'video/mp4', name: '../../private-name.mp4' }, modelId: 'happywan-prime', route: { model: 'happywan-prime', protocol: 'happywan-videos', baseUrl: 'https://channel.example.test/api/v1', apiKey: 'synthetic-provider-key' } });

test('private model upload uses configured channel; OSS receives scoped form and no provider authorization', async () => {
  const calls = [];
  const url = await uploadHappyWanReference({ ...input(), fetchImpl: async (address, options) => {
    calls.push({ address: String(address), options });
    if (calls.length === 1) return Response.json({ data: policy() });
    assert.equal(options.headers?.Authorization, undefined);
    assert.equal(options.redirect, 'error');
    assert.equal(options.body.get('x-oss-object-acl'), 'private');
    assert.equal(options.body.get('x-oss-forbid-overwrite'), 'true');
    assert.equal([...options.body.keys()].at(-1), 'file');
    assert.match(options.body.get('file').name, /^[a-f0-9]{64}\.mp4$/);
    assert.deepEqual(new Uint8Array(await options.body.get('file').arrayBuffer()), input().file.bytes);
    return new Response(null, { status: 200 });
  } });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].address, 'https://channel.example.test/api/v1/uploads?action=getPolicy&model=happywan-prime');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer synthetic-provider-key');
  assert.match(url, /^oss:\/\/dashscope-instant\/test\/2026-12-10\/upload\/[a-f0-9]{64}\.mp4$/);
});

test('untrusted host, public ACL, traversal and size overflow never upload the original file', async () => {
  for (const changed of [{ upload_host: 'http://127.0.0.1/private' }, { upload_host: 'https://other.example.test/' }, { upload_host: 'https://dashscope-file-test.oss-cn-beijing.aliyuncs.com/private' }, { x_oss_object_acl: 'public-read' }, { upload_dir: 'dashscope-instant/../private' }, { max_file_size_mb: 0 }, { expire_in_seconds: 0 }]) {
    let calls = 0;
    await assert.rejects(uploadHappyWanReference({ ...input(), fetchImpl: async () => { calls++; return Response.json({ data: { ...policy(), ...changed } }); } }), { code: 'INVALID_RESPONSE' });
    assert.equal(calls, 1);
  }
});

test('OSS errors omit credentials and never cause a model generation or automatic retry', async () => {
  let calls = 0;
  await assert.rejects(uploadHappyWanReference({ ...input(), fetchImpl: async () => ++calls === 1 ? Response.json({ data: policy() }) : new Response('synthetic-provider-key synthetic-policy', { status: 403 }) }), error => error.code === 'REFERENCE_UPLOAD_FAILED' && error.upstreamStatus === 403 && !/synthetic/.test(error.message));
  assert.equal(calls, 2);
});

test('model mismatch and nonvideo inputs are rejected before any network call', async () => {
  for (const changed of [{ modelId: 'happywan' }, { file: { bytes: new Uint8Array([1]), mime: 'image/png' } }]) {
    await assert.rejects(uploadHappyWanReference({ ...input(), ...changed, fetchImpl: async () => assert.fail('No network expected') }), { code: 'INVALID_INPUT' });
  }
});

test('accepted HappyWan channel aliases normalize to the same native upload endpoint', async () => {
  for (const pathname of ['', '/', '/compatible-mode/v1', '/api/v1/']) {
    const value = input(); value.route.baseUrl = 'https://channel.example.test' + pathname;
    let calls = 0;
    await uploadHappyWanReference({ ...value, fetchImpl: async address => {
      if (++calls === 1) { assert.equal(String(address), 'https://channel.example.test/api/v1/uploads?action=getPolicy&model=happywan-prime'); return Response.json({data:policy()}); }
      return new Response(null, {status:200});
    } });
    assert.equal(calls, 2);
  }
});
