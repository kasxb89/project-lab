import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { nativeQualityRequest, nativeQualitySnapshot, NATIVE_QUALITY_LIMITS } from '../src/processing-native-quality.mjs';
import { createProcessingTaskReceipt } from '../src/processing-task-receipt.mjs';
const source = await readFile(new URL('../src/ProcessingWorkspace.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('ProcessingWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const workspace = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'ProcessingWorkspace');
const declarations = workspace.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
const compile = (name, context) => new Function(...Object.keys(context), ts.transpileModule('const ' + declarations.find(node => node.name.getText(ast) === name).getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText + ';return ' + name + ';')(...Object.values(context));
const accountSource = (await readFile(new URL('../src/account-api.ts', import.meta.url), 'utf8')).replace(/^import .*\n/gm, '');
const accountJs = ts.transpileModule(accountSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/^export /gm, '');
const { validCreativeQuote, creativeQuoteNeedsConfirmation } = new Function(accountJs + ';return {validCreativeQuote,creativeQuoteNeedsConfirmation};')();
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const model = { id: 'ycapi-aliyun-video-superres', kind: 'video', protocol: 'ycapi', configured: true, configurationStatus: 'ready', executionMode: 'live' };
const quotation = changes => ({ enabled: true, chargeable: true, credits: 2, availableCredits: 10, sufficientBalance: true, components: [{ unit: 'second', quantity: 2, unitPrice: 1, credits: 2 }], tool: 'video', modelId: model.id, fingerprint: 'review-fresh-price', requiresConfirmation: true, pricing: { currency: 'CNY', totalRmb: .22, reservedRmb: .22, estimated: true, outputCount: 1, outputDurationSeconds: 2, totalOutputSeconds: 2, policyVersion: 'synthetic-test' }, ...changes });
function fixture({ quoteImpl, generateImpl } = {}) {
  const video = { id: crypto.randomUUID(), mime: 'video/mp4', size: 1000, width: 720, height: 480, duration: 2, fps: 24 }, settings = { version: 'model', modelBitrate: 10 }, draft = { tool: 'quality', sourceId: video.id, clips: [], audioTracks: [], regions: [], settings }, session = { ready: true, scope: '/quality-review', token: 'one', recordId: 'record-one', version: 0 };
  const state = { quotes: [], requests: [], reads: 0, tasks: [], busy: '', popup: 'quality-credit', review: null };
  const context = { path: session.scope, mounted: { current: true }, draftSession: { current: session }, draftRef: { current: draft }, sourceSelection: { current: 0 }, assetsRef: { current: [video] }, selectedClipRef: { current: '' }, nativeQualityOperation: { current: null }, nativeQualityUiEpoch: { current: 0 }, nativeQualityRequest, nativeQualitySnapshot, NATIVE_QUALITY_LIMITS, validCreativeQuote, creativeQuoteNeedsConfirmation, createProcessingTaskReceipt, taskReceiptKey: () => 'review-receipt', localStorage: { setItem: () => {} },
    setBusy: change => { state.busy = typeof change === 'function' ? change(state.busy) : change; }, setError: value => { state.error = value; }, setQualityCreditReview: value => { state.review = value; }, setPopup: value => { state.popup = value; }, setTasks: change => { state.tasks = typeof change === 'function' ? change(state.tasks) : change; }, setTaskId: () => {}, setPlaying: () => {}, setResultPreview: () => {}, setEditorPending: () => {}, setNotice: () => {},
    accountApi: { quote: async request => { state.quotes.push(request); return quoteImpl ? quoteImpl() : quotation(); } }, workspaceApi: { generate: async request => { state.requests.push(request); return generateImpl ? generateImpl(request) : { id: 'accepted-quality-review', ...request, status: 'queued', outputs: [] }; }, tasks: async () => { state.reads++; return state.tasks; } },
  };
  const operation = { scope: session.scope, session, revision: 0, sourceEpoch: 0, sourceId: video.id, snapshot: nativeQualitySnapshot({ scope: session.scope, video, bitrate: 10 }), draft: structuredClone(draft), request: nativeQualityRequest({ model, video, assets: [video] }) };
  context.nativeQualityOperation.current = operation;
  context.qualityOperationCurrent = compile('qualityOperationCurrent', context);
  return { state, context, operation, commit: compile('commitNativeQuality', context), close: compile('closeQualityCredit', context) };
}
test('independent review: closing during a fresh quote cancels approval and never reaches a model POST', async () => {
  const pending = deferred(), f = fixture({ quoteImpl: () => pending.promise });
  const committing = f.commit(f.operation, quotation()); await tick(); assert.equal(f.state.quotes.length, 1);
  f.close(); assert.equal(f.context.nativeQualityOperation.current, null);
  pending.resolve(quotation()); await committing; assert.equal(f.state.requests.length, 0); assert.equal(f.state.popup, null);
});
test('independent review: closing after model POST preserves the accepted-or-unknown lock and cannot reopen submission', async () => {
  const pending = deferred(), f = fixture({ generateImpl: () => pending.promise });
  const committing = f.commit(f.operation, quotation()); await tick(); assert.equal(f.state.requests.length, 1); assert.equal(f.operation.submitted, true);
  f.close(); assert.equal(f.context.nativeQualityOperation.current, f.operation, 'closing UI must not erase a submitted operation lock');
  await f.commit(f.operation, quotation()); assert.equal(f.state.requests.length, 1, 'double confirmation while pending cannot issue another POST');
  pending.reject(new TypeError('controlled unknown response')); await assert.rejects(committing, /核对任务队列/); await tick(); assert.equal(f.context.nativeQualityOperation.current, f.operation); assert.equal(f.state.reads, 1);
  await assert.rejects(f.commit(f.operation, quotation()), /未重复提交/); assert.equal(f.state.requests.length, 1);
});
test('independent review: a positive balance smaller than quoted credits is insufficient even if a loose flag says true', async () => {
  const quoted = quotation({ availableCredits: 1, credits: 2, sufficientBalance: true }), f = fixture({ quoteImpl: () => quoted });
  assert.equal(validCreativeQuote(quoted), true, 'the shared shape validator does not itself assert the balance relation');
  await f.commit(f.operation, quoted); assert.equal(f.state.requests.length, 0); assert.equal(f.state.popup, 'quality-credit');
});
