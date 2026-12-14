import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { anonymousLanOwner } from './lan-access.mjs';
import { createWorkspaceSession } from './workspace-session.mjs';
import { createApp } from './app.mjs';

const token = 'test-only-credential-at-least-24-characters';
const lan = { enabled: true, host: '192.168.1.154', port: 4175, tokens: [], identityRequired: false, allowedOrigins: ['http://192.168.1.154:4175'], interfaces: { en0: [{ address: '192.168.1.154', family: 'IPv4', internal: false }] } };

test('免码部署只接受本机私网地址、独立来源和显式启用', () => {
  assert.equal(anonymousLanOwner(lan), 'lan_test');
  assert.equal(anonymousLanOwner({ ...lan, enabled: false }), undefined);
  for (const host of ['0.0.0.0', '127.0.0.1', '8.8.8.8', '192.168.1.99', 'localhost', undefined]) {
    assert.throws(() => anonymousLanOwner({ ...lan, host }));
  }
  for (const override of [{ identityRequired: true }, { tokens: [{ ownerId: 'a', token }] }, { allowedOrigins: [] }, { allowedOrigins: ['http://untrusted.invalid'] }, { allowedOrigins: [...lan.allowedOrigins, 'http://localhost:4175'] }]) {
    assert.throws(() => anonymousLanOwner({ ...lan, ...override }));
  }
});

test('默认本机与受控工作区认证不变', () => {
  assert.equal(createWorkspaceSession().authenticate({ headers: {} }), 'local');
  const session = createWorkspaceSession({ tokens: [{ ownerId: 'lan_test', token }], secret: 'x'.repeat(32) });
  assert.throws(() => session.authenticate({ headers: {} }), error => error.status === 401);
  assert.equal(session.authenticate({ headers: { authorization: `Bearer ${token}` } }), 'lan_test');
  assert.throws(() => createWorkspaceSession({ anonymousOwnerId: '../invalid' }));
  assert.throws(() => createWorkspaceSession({ anonymousOwnerId: 'lan_test', tokens: [{ ownerId: 'lan_test', token }], secret: 'x'.repeat(32) }));
});

test('免码后无需 cookie 即可进入原 lan_test 工作区，保留来源校验和数据', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-open-lan-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  app = await createApp({ dataDir, sessionConfig: { tokens: [{ ownerId: 'lan_test', token }], secret: 'x'.repeat(32) } });
  let address = await app.listen(0);
  let base = `http://127.0.0.1:${address.port}`;
  assert.equal((await fetch(base + '/api/assets')).status, 401);
  const saved = await fetch(base + '/api/records/draft', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ title: '原测试草稿', data: { content: '保存的内容' } }) });
  assert.equal(saved.status, 201);
  const draft = await saved.json();
  await app.close(); app = undefined;
  app = await createApp({ dataDir, sessionConfig: { anonymousOwnerId: 'lan_test', allowedOrigins: lan.allowedOrigins } });
  address = await app.listen(0); base = `http://127.0.0.1:${address.port}`;
  const status = await (await fetch(base + '/api/auth/status')).json();
  assert.equal(status.workspaceOwnerId, 'lan_test');
  assert.equal(status.required, false);
  assert.equal((await fetch(base + '/api/assets')).status, 200);
  const drafts = await (await fetch(base + '/api/records/draft')).json();
  assert.equal(drafts[0].id, draft.id);
  assert.equal(drafts[0].data.content, '保存的内容');
  const session = await (await fetch(base + '/api/session', { method: 'POST', headers: { Origin: lan.allowedOrigins[0] } })).json();
  assert.equal(session.ownerId, 'lan_test');
  assert.equal((await fetch(base + '/api/assets', { headers: { Origin: 'http://untrusted.invalid' } })).status, 403);
});
