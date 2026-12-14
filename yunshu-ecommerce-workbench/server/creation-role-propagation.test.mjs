import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Invoke the production TSX handlers, rather than duplicating their requests.
// Submissions are captured locally; no model, browser or network is involved.
const source = await readFile(new URL('../src/CreationWorkspace.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('CreationWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length, 0);
const named = (statements, name) => statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
const workspace = named(ast.statements, 'CreationWorkspace');
const modules = ['首图 / 主视觉','场景图 / 使用','卖点图 / 功效','细节图 / 材质','包装图 / 到手','收尾图 / CTA','成分图 / 配料','结构图 / 功能','对比图 / 痛点'];
const compile = (code, context, result) => new Function(...Object.keys(context), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText + ';return ' + result + ';')(...Object.values(context));
const roleFilter = named(ast.statements, 'validTaskRoleIds');
const validTaskRoleIds = roleFilter && compile(roleFilter.getText(ast), {}, 'validTaskRoleIds');
const person = { id: 'person-image', kind: 'person', mime: 'image/png' };
const product = { id: 'product-image', kind: 'product', mime: 'image/png' };
const validRole = () => ({ id: 'chosen-role', type: 'role', archived: false, data: { authorized: true, imageIds: [person.id, null], audioId: 'unused-voice', sourceVideoId: 'unused-audit-video' } });
const plan = { title: '已确认导演稿', scenes: [{ start: 0, end: 4, assetIds: [person.id, product.id] }] };
const imagePlan = { productName: '商品', modules: modules.map(name => ({ name, prompt: '保留同一人物与商品' })) };
const previous = (changes = {}) => ({ id: 'source-task', prompt: '原需求', assetIds: [product.id, person.id], assetRoles: { [product.id]: 'product', [person.id]: 'person' }, roleIds: ['chosen-role'], settings: { ratio: '9:16', duration: 4 }, modules: modules.map((name, index) => ({ name, count: index === 0 ? 1 : 0 })), metadata: { director: plan, imagePlan }, ...changes });

function harness(handler, { assets = [person, product], roles = [validRole()] } = {}) {
  const form = { current: { selected: ['other-image'], roleIds: ['unrelated-current-role'], skill: '', warnings: [], settings: {}, counts: [1,0,0,0,0,0,0,0,0], imagePlan } };
  const submissions = [];
  let error = '';
  const context = { form, assets, selectedModel:undefined, roleRecords: roles, validTaskRoleIds, MODULES: modules, setError: value => { error = value; }, setPopup: () => {}, setPreviewTab: () => {}, update: change => { form.current = typeof change === 'function' ? change(form.current) : { ...form.current, ...change }; }, submit: async input => { submissions.push(input); } };
  const invoke = compile(named(workspace.body.statements, handler).getText(ast), context, handler);
  return { form, submissions, get error() { return error; }, async run(task) { if (handler === 'redo') { await invoke(task, { id: 'existing-output', moduleIndex: 0, itemIndex: 0 }, '只改背景'); return submissions.at(-1); } invoke(task); return form.current; } };
}

for (const handler of ['applyScript', 'applyImagePlan', 'redo']) {
  test(handler + ' preserves the explicit authorized role and its selected references', async () => {
    const task = previous(), untouched = structuredClone(task), h = harness(handler), result = await h.run(task);
    assert.deepEqual(result.roleIds, ['chosen-role']);
    assert.deepEqual(result.assetIds || result.selected, [product.id, person.id]);
    assert.deepEqual(result.assetRoles, task.assetRoles);
    assert.deepEqual(task, untouched, 'Applying or editing must not rewrite the historical task.');
    assert(!result.assetIds?.includes('unused-voice'));
    assert(!result.selected?.includes('unused-audit-video'));
    assert.equal(h.error, '');
    assert.equal(h.submissions.length, handler === 'redo' ? 1 : 0, 'Applying a plan must never generate.');
  });

  for (const [name, changes] of [
    ['missing role', { roles: [] }],
    ['archived role', { roles: [{ ...validRole(), archived: true }] }],
    ['revoked authorization', { roles: [{ ...validRole(), data: { ...validRole().data, authorized: false } }] }],
    ['changed role references', { roles: [{ ...validRole(), data: { ...validRole().data, imageIds: ['another-person'] } }] }],
    ['archived selected image', { assets: [{ ...person, archived: true }, product] }],
    ['missing selected image', { assets: [product] }],
    ['wrong media type', { assets: [{ ...person, mime: 'video/mp4' }, product] }],
  ]) {
    test(handler + ' drops ' + name + ' without inheriting the current draft role', async () => {
      const result = await harness(handler, changes).run(previous());
      assert.deepEqual(result.roleIds, []);
    });
  }

  test(handler + ' does not retain a role when its image was removed or repurposed', async () => {
    for (const task of [previous({ assetIds: [product.id], assetRoles: { [product.id]: 'product' } }), previous({ assetRoles: { [product.id]: 'product', [person.id]: 'background' } })]) {
      const result = await harness(handler).run(task);
      assert.deepEqual(result.roleIds, []);
    }
  });

  test(handler + ' deduplicates source role IDs and never invents IDs for old tasks', async () => {
    const h = harness(handler), result = await h.run(previous({ roleIds: ['chosen-role', 'chosen-role', 'unrelated-current-role'] }));
    assert.deepEqual(result.roleIds, ['chosen-role']);
    const old = previous(); delete old.roleIds;
    assert.deepEqual((await h.run(old)).roleIds, []);
  });
}
