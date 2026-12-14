import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createAgentSessionState } from '../src/agent-session-state.mjs';
const source = await readFile(new URL('../src/AgentCloudWorkspace.tsx', import.meta.url), 'utf8'), ast = ts.createSourceFile('AgentCloudWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const workspace = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'AgentCloudWorkspace'), declarations = workspace.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const compile = (name, context) => new Function(...Object.keys(context), ts.transpileModule('const ' + declarations.find(node => node.name.getText(ast) === name).getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';return ' + name + ';')(...Object.values(context));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture(records = async () => []) {
  const sessionState = createAgentSessionState(); sessionState.select('original-session');
  const state = { attachments: ['old'], roles: { 'old-role': ['old'] }, busy: false, picker: true, error: '' };
  const context = { mounted: { current: true }, sessionState: { current: sessionState }, workspaceApi: { records }, setAttachments: value => { state.attachments = value; }, setRoleAssetIds: value => { state.roles = typeof value === 'function' ? value(state.roles) : value; }, setBusy: value => { state.busy = value; }, setError: value => { state.error = value; }, setPicker: value => { state.picker = value; } };
  return { state, sessionState, select: compile('selectReferences', context) };
}
test('Agent picker wiring supplies current preselection and opts in to clearing without changing other picker callers', () => {
  const pickers = []; const visit = node => { if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === 'AssetPicker') pickers.push(node); ts.forEachChild(node, visit); }; visit(workspace);
  assert.equal(pickers.length, 1); const attributes = Object.fromEntries(pickers[0].attributes.properties.map(attribute => [attribute.name?.getText(ast), attribute.initializer?.getText(ast)]));
  assert.equal(attributes.initialSelectedIds, '{attachments}'); assert.equal('allowEmptySelection' in attributes, true); assert.match(attributes.initialRoleIds, /roleAssetIds/);
});
test('Agent confirmation replaces references in picker order, removes unchecked files, and empty confirmation clears files and roles', async () => {
  const f = fixture(); await f.select([{ id: 'second' }, { id: 'first' }, { id: 'second' }]);
  assert.deepEqual(f.state.attachments, ['second', 'first']); assert.deepEqual(f.state.roles, {}); assert.equal(f.state.picker, false);
  await f.select([]); assert.deepEqual(f.state.attachments, []); assert.deepEqual(f.state.roles, {});
});
test('only explicitly selected complete authorized roles survive replacement; stale bindings are not merged back', async () => {
  const f = fixture(async () => [{ id: 'new-role', data: { imageIds: ['a', 'b'], authorized: true } }]);
  await f.select([{ id: 'b' }, { id: 'a' }], ['new-role']); assert.deepEqual(f.state.attachments, ['b', 'a']); assert.deepEqual(f.state.roles, { 'new-role': ['a', 'b'] });
  await assert.rejects(f.select([{ id: 'a' }], ['new-role']), /角色素材已改变/); assert.deepEqual(f.state.attachments, ['b', 'a']);
  await f.select([{ id: 'a' }, { id: 'b' }], []); assert.deepEqual(f.state.roles, {}, 'identical pictures alone must not imply role authorization');
});
test('a delayed role check cannot replace the new conversation selection or release its busy state', async () => {
  const pending = deferred(), f = fixture(() => pending.promise), selecting = f.select([{ id: 'a' }], ['new-role']);
  assert.equal(f.state.busy, true); f.sessionState.select('new-session'); f.state.attachments = ['new-session-file']; f.state.roles = {}; f.state.busy = true;
  pending.resolve([{ id: 'new-role', data: { imageIds: ['a'], authorized: true } }]); await selecting;
  assert.deepEqual(f.state.attachments, ['new-session-file']); assert.equal(f.state.busy, true);
});
