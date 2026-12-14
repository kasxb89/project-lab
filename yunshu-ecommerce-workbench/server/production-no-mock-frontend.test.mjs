import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { containsSimulation, rejectSimulation, productionResponse } from '../src/production-response.mjs';
import { consumeAgentSessionEvents } from '../src/agent-session-events.mjs';
import { buildQuoteDisplayContext } from '../src/quote-display-context.mjs';
import { creativeQuoteLabel, validCreativeQuote, validCreativePricing, formatCreativeRmb } from '../src/account-api.ts';
import { connectedCreativeModel } from '../src/director-availability.mjs';

const task = changes => ({ id: 'task', mode: 'live', status: 'succeeded', tool: 'image', outputs: [], ...changes });
const quote = changes => ({ enabled: true, chargeable: true, credits: 150, availableCredits: 1000, sufficientBalance: true, components: [], fingerprint: 'verified-price', tool: 'image', pricing: { currency: 'CNY', totalRmb: .15, reservedRmb: .15, estimated: false, policyVersion: 'ycapi-cost-plus-v1', outputCount: 1 }, ...changes });

test('actual execution provenance is checked, never text inside an ordinary prompt', () => {
  for (const value of [task({ mode: 'mock' }), { result: { mode: 'mock' } }, { analysis: { mode: 'mock' } }, { snapshot: { analysis: { mode: 'mock' } } }, { sceneOutputs: { a: { mode: 'mock' } } }, { runs: [{ mode: 'live', steps: [{ task: task({ mode: 'mock' }) }] }] }, { planner: task({ mode: 'mock' }) }, { data: { chatSessions: [{ messages: [{ mode: 'mock' }] }] } }]) {
    assert.equal(containsSimulation(value), true); assert.throws(() => rejectSimulation(value), { code: 'PRODUCTION_SIMULATION_FORBIDDEN' });
  }
  const real = { mode: 'live', prompt: 'Explain the word mock and simulate a customer conversation', synthetic: true, source: 'upload' };
  assert.equal(containsSimulation(real), false); assert.equal(rejectSimulation(real), real);
});

test('mixed historical task lists quarantine fake and unverified results without writing or relabeling source objects', () => {
  const items = [task(), task({ id: 'local', mode: 'local' }), task({ id: 'legacy', mode: 'mock' }), task({ id: 'unknown', mode: undefined })], original = structuredClone(items);
  for (const path of ['/api/jobs', '/api/creative/jobs']) assert.deepEqual(productionResponse(path, items).map(item => item.id), ['task', 'local']);
  assert.deepEqual(items, original);
});

test('mock models become explicitly unavailable, never live or selectable by a successful configuration claim', () => {
  const fake = { id: 'model', executionMode: 'mock', configured: true, configurationStatus: 'ready' }, source = { images: [fake], videos: [] }, original = structuredClone(source);
  const result = productionResponse('/api/models', source);
  assert.equal(result.images[0].executionMode, 'unavailable'); assert.equal(result.images[0].configured, false); assert.match(result.images[0].mockReason, /禁止/); assert.deepEqual(source, original);
});

test('single create, read, retry, resume and cancel task responses fail closed without real/local provenance', () => {
  for (const path of ['/api/creative/jobs', '/api/creative/jobs/id', '/api/creative/jobs/id/resume', '/api/creative/jobs/id/retry', '/api/creative/jobs/id/cancel', '/api/jobs/id', '/api/jobs/id/resume', '/api/jobs/id/retry', '/api/jobs/id/cancel', '/api/projects/id/analyze', '/api/projects/id/generate', '/api/roles/id/speech']) {
    for (const mode of ['mock', undefined]) assert.throws(() => productionResponse(path, task({ mode })));
    assert.equal(productionResponse(path, task()).mode, 'live'); assert.equal(productionResponse(path, task({ mode: 'local' })).mode, 'local');
  }
});

test('provider failures and missing mode do not default to mock or falsely confirmed live', () => {
  for (const provider of [{}, { mode: 'mock' }, { mode: 'live', analysisMode: 'mock' }]) assert.throws(() => productionResponse('/api/providers', provider));
  const unavailable = { mode: 'live', configured: false, analysisMode: 'unavailable' }; assert.equal(productionResponse('/api/providers', unavailable), unavailable);
});

test('explicit manual storyboards stay manual; mock or unverified analysis/results cannot be opened as real projects', () => {
  const manual = { id: 'manual', analysis: { mode: 'manual', scenes: [] } }, draft = { id: 'draft' }, real = { id: 'real', analysis: { mode: 'live' }, result: { mode: 'live' } };
  for (const item of [manual, draft, real]) assert.equal(productionResponse('/api/projects/id', item), item);
  const items = [manual, real, { id: 'fake', result: { mode: 'mock' } }, { id: 'unknown', analysis: { scenes: [] } }]; assert.deepEqual(productionResponse('/api/projects', items).map(item => item.id), ['manual', 'real']);
  for (const item of items.slice(2)) assert.throws(() => productionResponse('/api/projects/id', item));
});

test('HTTP Agent snapshots and SSE snapshots both reject simulated nested task output', async () => {
  const session = { id: 'session', runs: [{ id: 'run', mode: 'live', steps: [{ task: task({ mode: 'mock', text: 'fake output' }) }] }] };
  assert.throws(() => productionResponse('/api/agent/sessions/session', session));
  assert.throws(() => productionResponse('/api/agent/requests/id', { session }));
  assert.throws(() => productionResponse('/api/agent/sessions/session', { id: 'session', runs: [{ steps: [] }] }));
  const bytes = new TextEncoder().encode('event: snapshot\ndata: ' + JSON.stringify({ sessionId: 'session', revision: 1, session }) + '\n\n'), snapshots = [];
  await assert.rejects(consumeAgentSessionEvents({ sessionId: 'session', body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }), onSnapshot: value => snapshots.push(value) }), { code: 'PRODUCTION_SIMULATION_FORBIDDEN' });
  assert.equal(snapshots.length, 0);
});

test('zero-priced mock quotes are invalid, blocked on the API boundary and never display financial metrics', async () => {
  assert.equal(validCreativeQuote(quote({ reason: 'mock' })), false); assert.throws(() => productionResponse('/api/creative/quote', quote({ reason: 'mock' })));
  assert.match(creativeQuoteLabel(quote(), true), /不可用/); assert.doesNotMatch(creativeQuoteLabel(quote(), true), /0 积分|不扣除/);
  const source = await readFile(new URL('../src/CreativeQuoteDetails.tsx', import.meta.url), 'utf8'), exports = {};
  new Function('React', 'require', 'exports', ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText)(React, name => {
    if (name === './account-api') return { validCreativePricing, formatCreativeRmb };
    if (name.endsWith('.css')) return {};
    throw new Error(name);
  }, exports);
  const context = buildQuoteDisplayContext({ quote: quote(), mock: true }), markup = renderToStaticMarkup(React.createElement(exports.default, { quote: quote(), context }));
  assert.match(markup, /禁止模拟报价/); assert.doesNotMatch(markup, /¥|1000|150|本次最多预占|当前余额/);
});

test('production workbench has no demo generator, sample uploads or simulation fallback; API boundaries and model controls are wired', async () => {
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
  const app = await read('src/App.tsx'), media = await read('src/media.ts');
  assert.doesNotMatch(app + media, /createDemoMedia|loadDemo|recordDemoVideo|drawDemoFrame|sample-botanical|\/demo\//);
  assert.doesNotMatch(app, /'mock'|模拟流程|载入演示|用演示项目/);
  assert.match(app, /useState<'live' \| 'unavailable'>\('unavailable'\)/); assert.match(app, /analysisMode !== 'live'\)\{notify/); assert.match(app, /人工分镜/);
  for (const file of ['src/api.ts', 'src/workspace-api.ts', 'src/account-api.ts']) assert.match(await read(file), /productionResponse\(/, file);
  assert.match(await read('src/CreationWorkspace.tsx'), /modelUnavailable=!connectedCreativeModel\(selectedModel\)/);
  for(const model of [undefined,{configured:true,configurationStatus:'ready',executionMode:'mock'},{configured:false,configurationStatus:'ready',executionMode:'live'},{configured:true,configurationStatus:'mapping-required',executionMode:'live'}])assert.equal(connectedCreativeModel(model),false,'Missing, simulated or unconfigured models remain blocked');
  assert.match(await read('src/CanvasWorkspace.tsx'), /disabled=\{item.executionMode!=='live'\}/);
  assert.match(await read('src/AgentCloudWorkspace.tsx'), /containsSimulation\(run\)/);
});

test('unconfigured real analysis returns before extracting, uploading or starting any request', async () => {
  const source = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8'), ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'App'), declaration = component.body.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'analyze');
  const notices = [], analyze = new Function('analysisMode', 'notify', 'setBusy', ts.transpileModule(declaration.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText + ';return analyze;')('unavailable', (...values) => notices.push(values), () => assert.fail('Unconfigured analysis began media processing'));
  await analyze(); assert.deepEqual(notices, [['视频分析接口尚未配置，无法分析分镜。', true]]);
});

test('a simulated task injected into canvas state cannot render assets, text, downloads or execution controls', async () => {
  const source = await readFile(new URL('../src/CanvasWorkspace.tsx', import.meta.url), 'utf8'), ast = ts.createSourceFile('CanvasWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let render;
  const visit = node => { if (ts.isCallExpression(node) && node.expression.getText(ast) === 'nodes.map' && node.arguments[0]?.getText(ast).includes('正式环境禁止此模拟结果')) render = node.arguments[0]; ts.forEachChild(node, visit); }; visit(ast); assert(render);
  const callback = new Function('React', 'tasks', ts.transpileModule('const render=' + render.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText + ';return render;')(React, [task({ mode: 'mock', id: 'fake', text: 'fabricated answer', outputs: [{ url: 'https://fake.example/output.mp4' }] })]);
  const markup = renderToStaticMarkup(callback({ id: 'node', taskId: 'fake', title: '保留节点名称', outputText: 'fabricated answer', outputIds: ['fake-asset'], x: 0, y: 0 }));
  assert.match(markup, /保留节点名称/); assert.match(markup, /禁止此模拟结果/); assert.doesNotMatch(markup, /fabricated|fake\.example|video|img|textarea|button|下载/);
});
