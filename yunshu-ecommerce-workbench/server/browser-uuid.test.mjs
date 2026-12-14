import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { installBrowserUuid } from '../src/browser-uuid.mjs';

test('非安全上下文以CSPRNG生成RFC4122 v4 UUID，版本/variant位和接收者正确', () => {
  let calls = 0;
  const cryptoApi = {
    getRandomValues(bytes) {
      assert.equal(this, cryptoApi);
      assert(bytes instanceof Uint8Array);
      assert.equal(bytes.length, 16);
      calls++;
      bytes.fill(0xff);
      return bytes;
    },
  };
  assert.equal(installBrowserUuid(cryptoApi), cryptoApi);
  assert.equal(cryptoApi.randomUUID(), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
  const borrowed = cryptoApi.randomUUID;
  assert.equal(borrowed(), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
  assert.equal(calls, 2);
});

test('已有原生randomUUID保留引用且不调用getRandomValues，不重复安装', () => {
  const native = function randomUUID() { assert.equal(this, cryptoApi); return 'native'; };
  const cryptoApi = { randomUUID: native, getRandomValues() { assert.fail('不得替换或调用原生UUID实现'); } };
  installBrowserUuid(cryptoApi);
  assert.equal(cryptoApi.randomUUID, native);
  assert.equal(cryptoApi.randomUUID(), 'native');
  const fallbackCrypto = { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) };
  installBrowserUuid(fallbackCrypto);
  const fallback = fallbackCrypto.randomUUID;
  installBrowserUuid(fallbackCrypto);
  assert.equal(fallbackCrypto.randomUUID, fallback);
});

test('多次UUID格式合法且不重复，每次均来自安全随机数接口', () => {
  let calls = 0;
  const cryptoApi = { getRandomValues(bytes) { calls++; return webcrypto.getRandomValues(bytes); } };
  installBrowserUuid(cryptoApi);
  const values = Array.from({ length: 1000 }, () => cryptoApi.randomUUID());
  for (const value of values) assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(new Set(values).size, values.length);
  assert.equal(calls, values.length);
});

test('缺少CSPRNG时明确失败，不使用Math.random生成弱标识', () => {
  for (const cryptoApi of [null, {}, { getRandomValues: null }]) {
    assert.throws(() => installBrowserUuid(cryptoApi), /不支持安全随机数生成/);
  }
  const failure = new Error('CSPRNG unavailable');
  const cryptoApi = { getRandomValues() { throw failure; } };
  installBrowserUuid(cryptoApi);
  assert.throws(() => cryptoApi.randomUUID(), error => error === failure);
});
