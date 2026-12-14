import {agentSubmissionTestContext,agentSubmissionTestResponse} from './agent-submission-test-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as tick } from 'node:timers/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { validateAgentPreferences } from '../shared/agent-preferences.mjs';
import { createAgentSessionState, agentSessionPath } from '../src/agent-session-state.mjs';
import { appliedDirectorDocument } from '../src/applied-director-document.mjs';
import { directorReferenceLabels } from '../src/director-reference-labels.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { connectedCreativeModel } from '../src/director-availability.mjs';
import { updateModelParameter } from '../shared/model-parameter-settings.mjs';

const parse = (name, source) => ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const source = await readFile(new URL('../src/AgentPreferences.tsx', import.meta.url), 'utf8'), ast = parse('AgentPreferences.tsx', source);
assert.equal(ast.parseDiagnostics.length, 0);
const code = ast.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(ast).replace(/^export default\s+/, '')).join('\n');
const compile = (text, context, result) => new Function(...Object.keys(context), ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText + ';return ' + result + ';')(...Object.values(context));
const walk = node => !React.isValidElement(node) ? [] : [node, ...React.Children.toArray(node.props.children).flatMap(walk)];
const label = node => React.Children.toArray(node?.props.children).map(child => typeof child === 'string' || typeof child === 'number' ? child : React.isValidElement(child) ? label(child) : '').join('');
const video = (id, resolutions = ['480p', '768P', '1080p', '2K'], patch = {}) => ({ id, name: id, kind: 'video', configured: true, configurationStatus: 'ready', executionMode: 'live', capabilities: { ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], resolutions, durations: [4, 6, 10, 15] }, ...patch });
const image = (id, patch = {}) => ({ id, name: id, kind: 'image', configured: true, configurationStatus: 'ready', executionMode: 'live', capabilities: { ratios: ['auto', '16:9', '4:3', '1:1', '3:4', '9:16'], resolutions: ['1k', '2k', '4k'], durations: [], qualities: ['standard','high','ultra'], outputFormats: ['png','jpeg','webp'] }, ...patch });
const catalog = { images: [image('image-live'), image('image-unconfigured', { executionMode: 'unavailable' })], videos: [video('h3'), video('preview-only', ['720p'], { executionMode: 'unavailable' })] };
const NativeModelSettings = props => React.createElement('section', { 'data-native-model': props.model.id });

function harness(request = async () => catalog, initial = {}) {
  const slots = [], effects = [], afterUnmount = [], requests = [], changes = []; let cursor = 0, tree, live = true;
  const useState = initial => { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], next => { if (!live) afterUnmount.push(index); slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; };
  const useEffect = (effect, deps) => { const index = cursor++, before = slots[index]; if (!before || deps.some((value, i) => value !== before.deps[i])) effects.push(() => { before?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; }); };
  const icon = props => React.createElement('svg', props), Component = compile(code, { React, useState, useEffect, validateAgentPreferences, connectedCreativeModel, Check: icon, Image: icon, Video: icon, SlidersHorizontal: icon, ModelParameterSettings: NativeModelSettings, workspaceRequest: (...args) => { requests.push(args); return request(...args); } }, 'AgentPreferences');
  const props = { value: initial, onChange: next => { props.value = validateAgentPreferences(next); changes.push(props.value); }, children: React.createElement('p', null, '原审批内容') };
  const render = () => { cursor = 0; tree = Component(props); return tree; };
  const flush = async () => { for (let i = 0; i < 4; i++) { for (const effect of effects.splice(0)) effect(); await tick(); render(); } return tree; };
  const button = text => walk(tree).find(node => node.type === 'button' && (node.props['aria-label'] === text || label(node) === text));
  const selectTab = async text => { button(text).props.onClick(); render(); await flush(); };
  const unmount = () => { live = false; for (const slot of slots) slot?.cleanup?.(); };
  render(); return { props, render, flush, button, selectTab, requests, changes, unmount, afterUnmount, get tree() { return tree; } };
}

test('三个真实tab切换，智能为unset；只GET模型目录，不创建任务', async () => {
  const h = harness(); await h.flush();
  assert.deepEqual(walk(h.tree).filter(node => node.props.role === 'tab').map(label), ['审批偏好', '视频偏好', '图片偏好']);
  assert.match(renderToStaticMarkup(h.tree), /原审批内容/);
  await h.selectTab('图片偏好'); assert(!renderToStaticMarkup(h.tree).includes('原审批内容'));
  assert.equal(h.button('偏好图片模型 image-unconfigured'), undefined);
  h.button('偏好图片模型 image-live').props.onClick(); h.render();
  assert.deepEqual(h.props.value, { image: { modelIds: ['image-live'] } });
  h.button('偏好图片比例 3:4').props.onClick(); h.render();
  const format = walk(h.tree).find(node => node.type === 'fieldset' && label(node).startsWith('输出格式'));
  walk(format).find(node => node.type === 'button' && label(node) === 'JPEG').props.onClick(); h.render();
  assert.equal(h.props.value.image.format, 'jpeg'); assert.equal(h.props.value.image.ratio, '3:4');
  h.button('智能匹配模型由 Agent 根据任务选择合适的模型').props.onClick(); h.render();
  assert.equal(h.props.value.image.modelIds, undefined);
  assert.deepEqual(h.requests, [['/api/models']]);
});

test('H3只暴露实际分辨率，模型多选使用能力交集且切模型清理失效选择', async () => {
  const supplied = { ...catalog, videos: [video('h3'), video('restricted', ['1080p'])] }, h = harness(async () => supplied);
  await h.flush(); await h.selectTab('视频偏好');
  assert.equal(h.button('720P'), undefined, '未配置/不支持的720p不可冒充可用参数。');
  h.button('偏好视频模型 h3').props.onClick(); h.render();
  assert(h.button('768P')); assert(h.button('2K'));
  h.button('768P').props.onClick(); h.render(); assert.equal(h.props.value.video.resolution, '768P');
  h.button('偏好视频模型 restricted').props.onClick(); h.render();
  assert.deepEqual(h.props.value.video.modelIds, ['h3', 'restricted']); assert.equal(h.props.value.video.resolution, undefined);
  assert(h.button('1080P')); assert.equal(h.button('480P'), undefined); assert.equal(h.button('768P'), undefined);
  const duration = walk(h.tree).find(node => node.type === 'input' && node.props.type === 'range'); duration.props.onChange({ target: { value: '6' } }); h.render();
  assert.equal(h.props.value.video.duration, 6); const snapped = walk(h.tree).find(node => node.type === 'input' && node.props.type === 'range'); snapped.props.onChange({ target: { value: '8' } }); h.render(); assert.equal(h.props.value.video.duration, 6, '稀疏能力时长吸附到可用值'); walk(h.tree).find(node => node.type === 'input' && node.props.type === 'range').props.onChange({ target: { value: '0' } });
  assert.equal(h.props.value.video.duration, undefined); h.render();
  for (const [key, expected] of [['ArrowRight', 4], ['ArrowUp', 6], ['ArrowLeft', 4], ['Home', undefined], ['End', 15]]) {
    walk(h.tree).find(node => node.type === 'input' && node.props.type === 'range').props.onKeyDown({ key, preventDefault() {} }); h.render(); assert.equal(h.props.value.video.duration, expected, '键盘需越过不支持的时长');
  }
  assert.deepEqual(h.requests, [['/api/models']]);
});

test('图片真实分辨率/画质/格式传值，智能逐项清理且保留另一类偏好', async () => {
  const h = harness(undefined, { video: { duration: 6 } }); await h.flush(); await h.selectTab('图片偏好');
  for (const text of ['2K', '超高', 'PNG']) { h.button(text).props.onClick(); h.render(); }
  assert.deepEqual(h.props.value, { video: { duration: 6 }, image: { imageResolution: '2k', quality: 'ultra', format: 'png' } });
  const quality = walk(h.tree).find(node => node.type === 'fieldset' && label(node).startsWith('图片画质'));
  walk(quality).find(node => node.type === 'button' && label(node) === '智能').props.onClick();
  assert.equal(h.props.value.image.quality, undefined); assert.equal(h.props.value.video.duration, 6);
});

test('图片偏好随模型能力交集变化，不提供未声明的画质或格式', async () => {
  const original=image('full'), restricted=image('restricted',{capabilities:{...original.capabilities,qualities:['high'],outputFormats:['jpeg']}}), unknown=image('unknown',{capabilities:{ratios:['1:1'],resolutions:['1k'],durations:[]}});
  const h=harness(async()=>({...catalog,images:[original,restricted,unknown]}));await h.flush();await h.selectTab('图片偏好');
  h.button('偏好图片模型 full').props.onClick();h.render();h.button('超高').props.onClick();h.render();h.button('PNG').props.onClick();h.render();
  h.button('偏好图片模型 restricted').props.onClick();h.render();assert.equal(h.props.value.image.quality,undefined);assert.equal(h.props.value.image.format,undefined);assert.equal(h.button('超高'),undefined);assert.equal(h.button('PNG'),undefined);assert(h.button('高'));assert(h.button('JPEG'));
  h.button('偏好图片模型 unknown').props.onClick();h.render();assert.equal(h.button('高'),undefined);assert.equal(h.button('JPEG'),undefined);
});

test('62款单模型偏好只显示一次原生参数，不混入可制造alias冲突的通用控件', async () => {
  const actual = createYcapiCatalog({ config: { ycapi: { apiKey: 'offline-ui-fixture' } } }).list();
  const all = [...actual.images, ...actual.videos]; assert.equal(all.length, 62);
  for (const descriptor of all) {
    const h = harness(async () => actual, { [descriptor.kind]: { modelIds: [descriptor.id] } });
    await h.flush(); await h.selectTab(descriptor.kind === 'image' ? '图片偏好' : '视频偏好');
    const native = walk(h.tree).filter(node => node.type === NativeModelSettings);
    assert.equal(native.length, 1, descriptor.id);
    assert.equal(walk(h.tree).some(node => ['agpref-ratios', 'agpref-options', 'agpref-duration'].some(name => String(node.props.className || '').split(' ').includes(name))), false, descriptor.id);
    assert.equal(native[0].props.model.id, descriptor.id);
    assert.deepEqual(Object.keys(native[0].props.model.paramSchema).sort(), Object.entries(descriptor.paramSchema).filter(([, field]) => field.type !== 'string').map(([key]) => key).sort(), descriptor.id);
    assert.deepEqual(h.requests, [['/api/models']], 'opening preferences must never quote or generate');
    h.unmount();
  }
});

test('智能匹配能选择任一实际模型支持的偏好，明确多选仍只提供共同档位', async () => {
  const actual = createYcapiCatalog({ config: { ycapi: { apiKey: 'offline-ui-fixture' } } }).list();
  const h = harness(async () => actual); await h.flush(); await h.selectTab('图片偏好');
  assert(h.button('偏好图片比例 16:9')); assert(h.button('4K'));
  h.button('偏好图片比例 16:9').props.onClick(); h.render(); assert.equal(h.props.value.image.ratio, '16:9');
  const mixed = harness(async () => ({ ...catalog, videos: [video('upper', ['768P', '1080p']), video('lower', ['768p'])] }));
  await mixed.flush(); await mixed.selectTab('视频偏好');
  mixed.button('偏好视频模型 upper').props.onClick(); mixed.render(); mixed.button('偏好视频模型 lower').props.onClick(); mixed.render();
  assert(mixed.button('768P')); assert.equal(mixed.button('1080P'), undefined);
});

test('只有超过原站小集合的智能选项换行，短列表保留单行且合法选项仍可选', async () => {
  const actual = createYcapiCatalog({ config: { ycapi: { apiKey: 'offline-ui-fixture' } } }).list();
  const expanded = harness(async () => actual); await expanded.flush(); await expanded.selectTab('图片偏好');
  const long = walk(expanded.tree).filter(node => node.type === 'fieldset').map(node => node.props.className);
  assert(long.includes('agpref-ratios agpref-ratios-long')); assert(long.includes('agpref-options agpref-options-long'));
  expanded.button('偏好图片比例 3:1').props.onClick(); expanded.render(); assert.equal(expanded.props.value.image.ratio, '3:1');
  const basic = image('basic', { capabilities: { ratios: ['16:9', '1:1'], resolutions: ['1k', '2k'], durations: [], qualities: ['standard', 'high'], outputFormats: ['png', 'jpeg'] } });
  const compact = harness(async () => ({ images: [basic], videos: [] })); await compact.flush(); await compact.selectTab('图片偏好');
  assert.equal(walk(compact.tree).filter(node => node.type === 'fieldset').some(node => String(node.props.className).includes('-long')), false);
  compact.button('偏好图片比例 16:9').props.onClick(); compact.render(); assert.equal(compact.props.value.image.ratio, '16:9');
});

test('单模型原生修改回写一致的别名与参数；旧H3长片偏好保持目标与单段时长分离', async () => {
  const actual = createYcapiCatalog({ config: { ycapi: { apiKey: 'offline-ui-fixture' } } }).list();
  const h = harness(async () => actual, { image: { modelIds: ['ycapi-gpt-image-2'], ratio: '1:1', imageResolution: '1K', quality: 'high', count: 3, providerParams: { aspect_ratio: '1:1', resolution: '1K', quality: 'high', count: 3 } } });
  await h.flush(); await h.selectTab('图片偏好');
  const native = walk(h.tree).find(node => node.type === NativeModelSettings);
  native.props.setSettings(current => updateModelParameter(current, native.props.model, 'aspect_ratio', '9:16')); h.render();
  assert.equal(h.props.value.image.ratio, '9:16'); assert.equal(h.props.value.image.providerParams.aspect_ratio, '9:16');
  assert.equal(h.props.value.image.providerParams.count, 3); assert.equal(h.props.value.image.quality, 'high');
  const long = harness(async () => actual, { video: { modelIds: ['ycapi-minimax-h3'], duration: 240, providerParams: { duration: '15' } } });
  await long.flush(); await long.selectTab('视频偏好');
  const staged = walk(long.tree).find(node => node.type === NativeModelSettings);
  assert.equal(staged.props.settings.targetDuration, 240); assert.equal(staged.props.settings.duration, 15);
  staged.props.setSettings(current => updateModelParameter(current, staged.props.model, 'resolution', '2k'));
  assert.equal(long.props.value.video.targetDuration, 240); assert.equal(long.props.value.video.duration, 15); assert.equal(Number(long.props.value.video.providerParams.duration), 15);
});

test('模型读取失败明确重试；迟到GET在卸载后不写状态；tabs键盘选择与焦点同步', async () => {
  let calls = 0; const h = harness(async () => { if (++calls === 1) throw new Error('目录暂不可用'); return catalog; }); await h.flush(); await h.selectTab('视频偏好');
  assert.match(renderToStaticMarkup(h.tree), /目录暂不可用/); h.button('重新读取模型').props.onClick(); h.render(); await h.flush(); assert.equal(calls, 2);
  const focus = [], tab = h.button('视频偏好'); tab.props.onKeyDown({ key: 'ArrowRight', preventDefault() {}, currentTarget: { parentElement: { querySelector: selector => ({ focus: () => focus.push(selector) }) } } }); h.render();
  assert.match(focus[0], /image/); assert.equal(h.button('图片偏好').props['aria-selected'], true);
  let resolve; const late = harness(() => new Promise(done => { resolve = done; })); await late.flush(); late.unmount(); resolve(catalog); await tick(); assert.deepEqual(late.afterUnmount, []);
});

const workspaceSource = await readFile(new URL('../src/AgentCloudWorkspace.tsx', import.meta.url), 'utf8'), workspaceAst = parse('AgentCloudWorkspace.tsx', workspaceSource);
const component = workspaceAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'AgentCloudWorkspace');
const declarations = component.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const declaration = (name, context) => compile('const ' + declarations.find(node => node.name.getText(workspaceAst) === name).getText(workspaceAst), context, name);
test('添加与偏好弹层点击外部关闭，Esc恢复触发器焦点；监听随关闭释放', () => {
  const effect = component.body.statements.find(node => ts.isExpressionStatement(node) && node.expression.expression?.getText(workspaceAst) === 'useEffect' && node.getText(workspaceAst).includes('[addMenu,approvalMenu]')).expression.arguments[0];
  for (const adding of [true, false]) {
    const listeners = new Map(), changes = [], focused = [], inside = {};
    const ref = (name, content = null) => ({ current: { contains: target => target === content, focus: () => focused.push(name), querySelector: () => ({ focus: () => focused.push('first-item') }) } });
    const cleanup = compile('const effect=' + effect.getText(workspaceAst), {
      addMenu: adding, approvalMenu: !adding, addTrigger: ref('add'), addDialog: ref('add-dialog', inside), approvalTrigger: ref('preferences'), approvalDialog: ref('preferences-dialog'),
      setAddMenu: value => changes.push(['add', value]), setApprovalMenu: value => changes.push(['preferences', value]),
      document: { addEventListener: (name, handler) => listeners.set(name, handler), removeEventListener: name => listeners.delete(name) },
    }, 'effect')();
    assert.deepEqual(focused, adding ? ['first-item'] : []);
    listeners.get('pointerdown')({ target: inside }); assert.deepEqual(changes, []);
    listeners.get('pointerdown')({ target: {} }); assert.deepEqual(changes, [['add', false], ['preferences', false]]);
    listeners.get('keydown')({ key: 'Escape', preventDefault() {} }); assert.equal(focused.at(-1), adding ? 'add' : 'preferences');
    cleanup(); assert.equal(listeners.size, 0);
  }
});
const directorSource=await readFile(new URL('../src/DirectorComposer.tsx',import.meta.url),'utf8'),directorAst=parse('DirectorComposer.tsx',directorSource);
const DirectorScript=compile(directorAst.statements.filter(node=>ts.isFunctionDeclaration(node)&&['ReferenceButtons','DirectorScript'].includes(node.name?.text)).map(node=>node.getText(directorAst).replace(/^export\s+/, '')).join('\n'),{React,directorReferenceLabels,typeOf:asset=>asset.mime.split('/')[0]},'DirectorScript');

test('实际工作区偏好存储可刷新恢复，坏JSON/非法字段安全回默认；写入失败不伪称已保存', () => {
  const init = declarations.find(node => node.name.getText(workspaceAst) === '[preferences,setPreferences]').initializer;
  const load = raw => compile('const result=' + init.getText(workspaceAst), { useState: fn => fn(), validateAgentPreferences, workspaceStorageKey: value => 'owner:' + value, localStorage: { getItem: key => { assert.equal(key, 'owner:agentCloud.preferences'); return raw; } } }, 'result');
  const pref = { image: { modelIds: ['image-live'], ratio: '3:4', format: 'jpeg' }, video: { duration: 6 } };
  assert.deepEqual(load(JSON.stringify(pref)), pref); assert.deepEqual(load('bad-json'), {}); assert.deepEqual(load('{"video":{"duration":0}}'), {});
  const effect = component.body.statements.find(node => ts.isExpressionStatement(node) && node.expression.expression?.getText(workspaceAst) === 'useEffect' && node.getText(workspaceAst).includes('JSON.stringify(validateAgentPreferences(preferences))')).expression.arguments[0];
  const writes = [], errors = [];
  const save = storage => compile('const effect=' + effect.getText(workspaceAst), { preferences: pref, validateAgentPreferences, workspaceStorageKey: value => 'owner:' + value, localStorage: storage, setError: value => errors.push(value) }, 'effect')();
  save({ setItem: (key, value) => writes.push([key, JSON.parse(value)]) }); assert.deepEqual(writes, [['owner:agentCloud.preferences', pref]]);
  save({ setItem() { throw new Error('blocked'); } }); assert.match(errors.at(-1), /未能保存在此浏览器/);
});

test('真实create/messages发送快照带偏好；默认空对象仍可纯文本发送', async () => {
  for (const id of ['', 'existing-session']) for (const preferences of [{}, { video: { modelIds: ['h3'], ratio: '9:16', resolution: '480p', duration: 6 }, image: { imageResolution: '2k', quality: 'high' } }]) {
    const guard = createAgentSessionState(); guard.select(id); const calls = [];
    const send = declaration('send', { ...agentSubmissionTestContext(), React, sessionState: { current: guard }, mounted: { current: true }, agentSessionPath, onNavigate() {}, submitting: { current: false }, locked: false, loading: false, prompt: '只回复文字', attachments: [], roleAssetIds: {}, preferences, validateAgentPreferences, approval: 'request', titleRevision: { current: 0 }, setBusy() {}, setError(error) { if(error)assert.fail(error); }, setApprovalMenu() {}, setAddMenu() {}, id, endpoint: '/api/agent/sessions', post: body => ({ method: 'POST', body: JSON.stringify(body) }), workspaceRequest: async (path, options) => { calls.push({ path, body: JSON.parse(options.body) }); return agentSubmissionTestResponse({id:id||'created'},JSON.parse(options.body),id?'message':'create'); }, adopt() {}, protectTitle: value => value, setPrompt() {}, setAttachments() {}, setRoleAssetIds() {}, summaries: async () => {}, errorText: error => error.message });
    await send(); assert.equal(calls.length, 1); assert.deepEqual(calls[0].body.preferences, preferences); assert.equal(calls[0].body.prompt, '只回复文字'); assert.equal(calls[0].path, '/api/agent/sessions' + (id ? '/' + id + '/messages' : ''));
  }
});

test('完成的导演稿作为可见结果展示并复制完整正文；普通文字不重复输出导演卡', () => {
  const AgentMessage = props => React.createElement('p', null, props.text), copies = [];
  const directorTextNode = workspaceAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'directorResultText');
  const directorResultText = compile(directorTextNode.getText(workspaceAst), { appliedDirectorDocument }, 'directorResultText');
  const plan = { title: '完整导演稿', summary: '不可隐藏的概述', scenes: [{ start: 0, end: 6, title: '开场', description: '杯子靠近窗边', dialogue: '保留完整最后一句台词。', camera: '固定', assetIds: [] }] };
  const task = { id: 'director-output', status: 'succeeded', assetIds: [], outputs: [], metadata: { director: plan }, text: JSON.stringify(plan) };
  const run = { id: 'run', status: 'succeeded', steps: [{ id: 'director-step', title: '编导', tool: 'director', prompt: '编写导演稿', task }] };
  const context = { React, AgentMessage, DirectorScript, directorResultText, assets: [], copyButton: (key, text, label) => { copies.push({ key, text, label }); return React.createElement('button', null, label); }, busy: false, latest: run, locked: false, loading: false, rejectedAgentTool: () => false, statusNames: {}, Wrench: () => null, LoaderCircle: () => null, setPreviewAsset() {} };
  const render = declaration('renderToolsRun', context), tree = render(run, false, false, 0), nodes = walk(tree), visible = nodes.find(node => node.props.className === 'agc-director-result');
  assert(visible); assert.equal(visible.props['aria-label'], '导演稿'); assert(walk(visible).some(node => node.type === DirectorScript));
  const html=renderToStaticMarkup(visible);assert.match(html,/保留完整最后一句台词/);assert.match(html,/杯子靠近窗边/);assert.match(html,/镜头1｜0–6s/);
  assert.match(copies[0].text, /保留完整最后一句台词/); assert.match(copies[0].text, /杯子靠近窗边/); assert.equal(copies[0].label, '复制导演稿');
  plan.scenes[0].description='<img src=x onerror=alert(1)>';assert.match(renderToStaticMarkup(render(run,false,false,0)), /&lt;img src=x onerror=alert\(1\)&gt;/);
  run.steps[0].tool = 'text'; run.steps[0].task = { ...task, metadata: {}, text: '单独文字答复' };
  const ordinary = walk(render(run, false, false, 0)); assert(!ordinary.some(node => node.props.className === 'agc-director-result')); assert.equal(ordinary.filter(node => node.type === AgentMessage).length, 1);
});

test('偏好仅展示configured/live/ready模型，旧禁用选择保留并提示而不偷换', async () => {
 const ready=video('happywan',['480p']),unconfigured=video('pretend-live',['720p'],{configured:false}),stale=video('old-h3',['1080p'],{configurationStatus:'missing-route'});
 const h=harness(async()=>({images:[],videos:[unconfigured,stale,ready]}),{video:{modelIds:['old-h3'],resolution:'1080p'}});
 await h.flush();await h.selectTab('视频偏好');
 assert.equal(h.button('偏好视频模型 pretend-live'),undefined);assert.equal(h.button('偏好视频模型 old-h3'),undefined);assert(h.button('偏好视频模型 happywan'));
 assert.match(renderToStaticMarkup(h.tree),/部分偏好模型当前不可用/);assert.deepEqual(h.props.value.video.modelIds,['old-h3']);assert.equal(h.button('1080P'),undefined);
 h.button('智能匹配模型由 Agent 根据任务选择合适的模型').props.onClick();h.render();assert.equal(h.props.value.video,undefined);
});
