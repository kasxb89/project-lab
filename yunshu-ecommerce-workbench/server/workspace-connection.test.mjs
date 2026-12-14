import test from 'node:test';
import assert from 'node:assert/strict';
import { connectWorkspace, needsWorkspaceConnection } from '../src/workspace-connection.mjs';

test('工作区访问码入口只拦截缺少已验证工作区的非账号登录状态', () => {
  assert.equal(needsWorkspaceConnection({ required: false }), true);
  assert.equal(needsWorkspaceConnection({}), true);
  assert.equal(needsWorkspaceConnection({ required: false, workspaceOwnerId: '' }), true);
  assert.equal(needsWorkspaceConnection({ workspaceOwnerId: 'local' }), false);
  assert.equal(needsWorkspaceConnection({ required: false, workspaceOwnerId: 'tester-1' }), false);
  assert.equal(needsWorkspaceConnection({ required: false, ownerId: 'tester-2' }), false);
  assert.equal(needsWorkspaceConnection({ required: true, authenticated: false }), false);
});

test('访问码仅通过同源会话 POST 传递，获得工作区身份后才允许刷新', async () => {
  let calls = 0;
  const session = await connectWorkspace(' fixture-access-code-at-least-24 ', async (url, options) => {
    calls++;
    assert.equal(url, '/api/session');
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(options.body), { token: 'fixture-access-code-at-least-24' });
    return Response.json({ ownerId: 'tester' });
  });
  assert.equal(calls, 1);
  assert.equal(session.ownerId, 'tester');
  await assert.rejects(connectWorkspace('', async () => { throw new Error('不应发送请求'); }), /请输入/);
  await assert.rejects(connectWorkspace('invalid', async () => new Response('', { status: 401 })), /访问码无效/);
  await assert.rejects(connectWorkspace('invalid', async () => Response.json({})), /连接未完成/);
});
