import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loginLocalTest } from '../src/local-test-login.mjs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
const code = 'R'.repeat(42) + 'Q';
test('local login client sends only entered code to same-origin POST and never chooses owner/source', async () => {
  let request;
  const result = await loginLocalTest(code, async (path, init) => { request = { path, init }; return Response.json({ authenticated: true, ownerId: 'local', expiresAt: '2026-10-27T12:00:00Z' }); });
  assert.equal(request.path, '/api/auth/local-test/login'); assert.equal(request.init.method, 'POST'); assert.equal(request.init.credentials, 'same-origin'); assert.deepEqual(JSON.parse(request.init.body), { code }); assert.equal(result.ownerId, 'local');
  await assert.rejects(loginLocalTest({ code, ownerId: 'other' }, async () => assert.fail('invalid shape must not send')));
  for (const status of [401, 403, 503]) await assert.rejects(loginLocalTest(code, async () => Response.json({ error: 'untrusted ' + code }, { status })), error => !error.message.includes(code));
});
test('local login gate renders an empty password field with no code persistence and disabled initial submit', async () => {
  const source = await readFile(new URL('../src/LocalTestLogin.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const require = path => path === 'react' ? React : path === 'lucide-react' ? { KeyRound: () => React.createElement('span') } : path === './local-test-login.mjs' ? { loginLocalTest } : {};
  new Function('require', 'module', 'exports', 'React', code)(require, module, module.exports, React);
  const markup = renderToStaticMarkup(React.createElement(module.exports.default, { expiresAt: '2026-10-27T12:00:00Z' }));
  assert.match(markup, /本地测试账号登录/); assert.match(markup, /type="password"/); assert.match(markup, /autoComplete="off"/); assert.match(markup, /value=""/); assert.match(markup, /disabled=""/);
  assert.doesNotMatch(markup, /ownerId|codeHash|Bearer/);
});

test('local login clears the entered code before waiting, blocks double submit and never writes browser storage or URL', async t => {
  const source = await readFile(new URL('../src/LocalTestLogin.tsx', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const hooks = []; let cursor = 0, requests = 0, reloads = 0, finish;
  const fakeReact = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), useState(initial) { const at = cursor++; if (!(at in hooks)) hooks[at] = initial; return [hooks[at], value => { hooks[at] = typeof value === 'function' ? value(hooks[at]) : value; }]; }, useRef(initial) { const at = cursor++; if (!(at in hooks)) hooks[at] = { current: initial }; return hooks[at]; } };
  const module = { exports: {} }, require = path => path === 'react' ? fakeReact : path === 'lucide-react' ? { KeyRound: () => null } : path === './local-test-login.mjs' ? { loginLocalTest } : {};
  new Function('require', 'module', 'exports', 'React', js)(require, module, module.exports, fakeReact);
  const prior = Object.fromEntries(['fetch', 'location', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, descriptor] of Object.entries(prior)) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; });
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async (_path, input) => { requests++; assert.deepEqual(JSON.parse(input.body), { code }); return new Promise(resolve => { finish = resolve; }); } });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new Proxy({ reload() { reloads++; } }, { get(target, key) { if (key !== 'reload') throw new Error('URL must not receive the code'); return target[key]; } }) });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: new Proxy({}, { get() { throw new Error('code cannot be persisted in browser storage'); } }) });
  const render = () => { cursor = 0; return module.exports.default({}); };
  const find = (node, type) => { if (!node || typeof node !== 'object') return; if (node.type === type) return node; for (const child of (node.props?.children || []).flat(Infinity)) { const found = find(child, type); if (found) return found; } };
  find(render(), 'input').props.onChange({ target: { value: code } });
  const form = find(render(), 'form'); form.props.onSubmit({ preventDefault() {} }); form.props.onSubmit({ preventDefault() {} });
  assert.equal(requests, 1); assert.equal(find(render(), 'input').props.value, ''); assert.equal(find(render(), 'button').props.disabled, true);
  finish(Response.json({ authenticated: true, ownerId: 'local' }));
  await new Promise(resolve => setImmediate(resolve)); assert.equal(reloads, 1); assert.equal(requests, 1); assert.equal(find(render(), 'input').props.value, '');
});
