import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import { preferredCatalogModel } from '../shared/canvas-workflow.mjs';
import { normalizeModelParameterSettings } from '../shared/model-parameter-settings.mjs';
import { createCreationDraftSaver } from '../src/creation-draft-save.mjs';

// Exercise the production primary action and new-draft handlers locally.
// There is no browser, upstream request or model generation in this fixture.
const source = await readFile(new URL('../src/CreationWorkspace.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('CreationWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length, 0);
const named = (statements, name) => statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
const workspace = named(ast.statements, 'CreationWorkspace');
const compile = (code, context, result) => new Function(...Object.keys(context), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText + ';return ' + result + ';')(...Object.values(context));
let primary;
const visit = node => {
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === 'button' && node.openingElement.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'className' && attribute.initializer?.text === 'replica-primary') && node.getText(ast).includes('modelSelectionRequired')) primary = node;
  ts.forEachChild(node, visit);
};
visit(workspace);
assert(primary, 'The production creation action must exist');
const text = element => React.Children.toArray(element.props.children).map(child => React.isValidElement(child) ? text(child) : String(child)).join('');
function action(changes = {}) {
  const draft = { settings: { modelId: 'lc-image-2.5-pro', ratio: '1:1', resolution: '2k' }, prompt: '', selected: [], director: false }, before = structuredClone(draft), events = [];
  const context = { React, loading: false, busy: false, disabled: true, modelSelectionRequired: true, hasConnectedModel: true, data: draft, prepareDirector: false,prepareClone:false,characterReplacing:false,isDeep: false, isSet: false, isImage: true, popup: '', quoteCaption: '', setPopup: value => events.push(['popup', value]), submit: () => events.push(['submit']), ...changes };
  const button = compile('const button=(' + primary.getText(ast) + ')', context, 'button');
  return { button, draft, before, events };
}

test('未配置的旧图片模型可直接打开已连接模型列表，不生成、不静默更换草稿模型', () => {
  const h = action();
  assert.equal(h.button.props.disabled, false, 'Missing prompt or skill inputs must not block choosing a model');
  assert.equal(h.button.props['aria-haspopup'], 'dialog');
  assert.match(text(h.button), /^选择已连接模型/);
  h.button.props.onClick();
  assert.deepEqual(h.events, [['popup', 'model']]);
  assert.deepEqual(h.draft, h.before);
});

test('没有已连接模型时仍可查看配置状态；加载和提交期间不开放主操作', () => {
  const empty = action({ hasConnectedModel: false });
  assert.equal(empty.button.props.disabled, false);
  assert.match(text(empty.button), /^查看模型配置当前没有已连接模型/);
  empty.button.props.onClick();
  assert.deepEqual(empty.events, [['popup', 'model']]);
  for (const flag of ['loading', 'busy']) assert.equal(action({ [flag]: true }).button.props.disabled, true);
});

test('已连接模型与编导保持原生成路径和验证，不因模型选择入口跳过校验', () => {
  for (const data of [{ director: false }, { director: true }]) {
    const blocked = action({ data, modelSelectionRequired: false });
    assert.equal(blocked.button.props.disabled, true);
    const ready = action({ data, modelSelectionRequired: false, disabled: false });
    assert.equal(ready.button.props.disabled, false);
    assert.equal(ready.button.props['aria-haspopup'], undefined);
    ready.button.props.onClick();
    assert.deepEqual(ready.events, [['submit']]);
  }
});

test('实际新建草稿保存旧稿后优先已连接图片模型，不改写明确的旧选择', async () => {
  const defaults = compile(named(ast.statements, 'defaults').getText(ast), {}, 'defaults');
  const modelSettings = compile(named(ast.statements, 'modelSettings').getText(ast), { normalizeModelParameterSettings }, 'modelSettings');
  const choices = [
    { id: 'lc-image-2.5-pro', kind: 'image', executionMode: 'unavailable', capabilities: { ratios: ['auto', '1:1'], resolutions: ['1k'], durations: [] } },
    { id: 'toapis-image', kind: 'image', executionMode: 'live', capabilities: { ratios: ['auto', '1:1'], resolutions: ['1k', '2k'], durations: [] } },
  ];
  const old = { ...defaults('image'), prompt: '保留这份明确旧稿', settings: { ...defaults('image').settings, modelId: choices[0].id } }, before = structuredClone(old), saved = [];
  let current = old;
  const context = { defaults, modelSettings, preferredCatalogModel, modelChoices: choices, tool: 'image', flush: async () => saved.push(structuredClone(current)), epoch: { current: 0 }, ids: { current: new Map() }, lastSaved: { current: new Map() }, backup: () => {}, syncDraftPath: () => {}, setBusy: () => {}, setDraftId: () => {}, setSelectedTask: () => {}, setPreviewTab: () => {}, setError: value => { if(value)assert.fail(value); }, message: error => error.message, update: value => { current = typeof value === 'function' ? value(current) : { ...current, ...value }; } };
  const memory=new Map(),draftSaver=createCreationDraftSaver({storage:{getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value)},create:async()=>assert.fail('New draft preparation must not create records'),save:async id=>({id})});
  Object.assign(context,{cacheKey:'model-connect',draftSaver,draftSessions:{current:new Map([[0,draftSaver.open('model-connect',{data:current})]])}});context.startDraftSession=compile(named(workspace.body.statements,'startDraftSession').getText(ast),context,'startDraftSession');
  context.replaceDraft = compile(named(workspace.body.statements, 'replaceDraft').getText(ast), { ...context, ...Object.fromEntries(['setPopup','setPicker','setDirectorPreview','setExampleIndex','setCreditReview','setQuoted','setQuoteError','setQuotePending'].map(name=>[name,()=>{}])) }, 'replaceDraft');
  const newDraft = compile(named(workspace.body.statements, 'newDraft').getText(ast), context, 'newDraft');
  await newDraft();
  assert.deepEqual(saved, [before]);
  assert.deepEqual(old, before);
  assert.equal(current.settings.modelId, 'toapis-image');
  assert.equal(current.prompt, '');
  assert.equal(preferredCatalogModel(choices, 'lc-image-2.5-pro').id, 'lc-image-2.5-pro');
});
