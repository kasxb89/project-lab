import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { creativeQuoteLabel, creativeQuoteNeedsConfirmation, formatCreativeRmb, validCreativePricing, validCreativeQuote } from '../src/account-api.ts';
import { createCanvasQuoteQueue } from '../src/canvas-quote-queue.mjs';
import { agentToolCost } from '../src/agent-tool-view.mjs';

const quote = changes => ({ enabled: false, chargeable: false, credits: 0, availableCredits: 0, sufficientBalance: true, components: [], tool: 'image', fingerprint: 'a'.repeat(64), requiresConfirmation: true, pricing: { currency: 'CNY', totalRmb: 0.100001, reservedRmb: 0.100001, estimated: false, outputCount: 1, policyVersion: 'ycapi-cost-plus-v1' }, ...changes });
const compile = (source, context, result) => new Function(...Object.keys(context), ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText+';return '+result+';')(...Object.values(context));
const componentSource=await readFile(new URL('../src/CreativeQuoteDetails.tsx',import.meta.url),'utf8');
const componentCode=ts.transpileModule(componentSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText;
const componentExports={};
new Function('React','require','exports',componentCode)(React,id=>{
  if(id==='./account-api')return {formatCreativeRmb,validCreativePricing,validCreativeQuote};
  if(id==='react')return React;
  if(/^\.\/[\w-]+\.css$/.test(id))return {};
  throw new Error('Unexpected quote component dependency: '+id);
},componentExports);
const Details=componentExports.default;
const detailsHtml=value=>renderToStaticMarkup(React.createElement(Details,{quote:value}));
const visibleText=markup=>markup.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();

test('人民币报价在积分关闭时仍显示六位售价并要求确认，不能显示免费或忽略价变', () => {
  const value = quote(); assert.equal(validCreativeQuote(value), true); assert.equal(creativeQuoteNeedsConfirmation(value), true); assert.equal(creativeQuoteNeedsConfirmation(value, value), false);
  assert.match(creativeQuoteLabel(value), /¥0\.100001/); assert.doesNotMatch(creativeQuoteLabel(value), /免费|0 积分|未启用/);
  assert.equal(creativeQuoteNeedsConfirmation(quote({ fingerprint: 'b'.repeat(64) }), value), true);
  assert.equal(creativeQuoteNeedsConfirmation(quote({ pricing: { ...value.pricing, totalRmb: 0.2, reservedRmb: 0.2 } }), value), true);
  for (const pricing of [{ ...value.pricing, currency: 'USD' }, { ...value.pricing, totalRmb: NaN }, { ...value.pricing, reservedRmb: 0 }, { ...value.pricing, estimated: undefined }]) {
    assert.equal(validCreativeQuote(quote({ pricing })), false);
    const rendered=detailsHtml(quote({pricing}));assert.match(rendered,/role="alert"/);assert.match(rendered,/费用尚未确认/);assert.doesNotMatch(rendered,/¥|NaN|本次最多预占/);
  }
  assert.match(agentToolCost({ quote: value }), /本次售价 ¥0\.100001/);
  const charged=quote({enabled:true,chargeable:true,credits:100.01,availableCredits:500});
  assert.match(agentToolCost({quote:charged}),/预占 100.01 积分，当前可用 500 积分/);
  assert.doesNotMatch(agentToolCost({quote:value}),/预占 0 积分/);
  assert.match(agentToolCost({ quote: quote({ pricing: { ...value.pricing, estimated: true, reservedRmb: 1 } }) }), /最高预占 ¥1\.00/);
  assert.equal(validCreativeQuote(quote({pricing:undefined})),false);
  assert.equal(creativeQuoteNeedsConfirmation(quote({requiresConfirmation:false})),true,'人民币报价不能只靠关闭积分或省略flag跳过可见确认');
  assert.equal(creativeQuoteNeedsConfirmation(quote({requiresConfirmation:false,reason:'query_only'})),false,'纯查询不创建新请求、不重复确认');
  const reordered=Object.fromEntries(Object.entries(value.pricing).reverse());reordered.checkedAt='transport-clock';
  assert.equal(creativeQuoteNeedsConfirmation(quote({pricing:reordered}),value),false,'字段顺序和非计费时间不能造成确认循环');
  assert.equal(validCreativeQuote(quote({pricing:{...value.pricing,outputDurationSeconds:5,totalOutputSeconds:19}})),false);
});

test('费用详情使用服务器CNY金额，预估与最高预占区分，关闭钱包不渲染假0积分', async () => {
  const html = detailsHtml(quote()); assert.match(html, /¥0\.100001/); assert.match(html, /输出数量/); assert.doesNotMatch(html, /0\.00 积分|采购|成本/);
});

test('视频详情同时保留六位预估、最高预占、真实输出秒数及待核对说明',()=>{
  const value=quote({enabled:true,chargeable:true,credits:789.01,availableCredits:1234.56,pricing:{currency:'CNY',totalRmb:0.123456,reservedRmb:0.789001,estimated:true,outputCount:2,outputDurationSeconds:5,totalOutputSeconds:10,policyVersion:'ycapi-cost-plus-v1'}});
  assert.equal(validCreativeQuote(value),true);
  const rendered=visibleText(detailsHtml(value));
  for(const text of ['预估售价','¥0.123456','最高预占金额','¥0.789001','789.01 积分','1234.56 积分','输出数量','2 段','共 10 秒'])assert(rendered.includes(text),text);
  assert.match(rendered,/最高不超过.*预占金额/);
  assert.match(rendered,/已知未提交的失败会退回/);
  assert.match(rendered,/结果未知或部分完成时保留待核对/);
  assert.doesNotMatch(rendered,/免费|已结算|文本上游/);
  const walletClosed=detailsHtml({...value,enabled:false,chargeable:false,credits:0,availableCredits:0});
  assert.match(walletClosed,/¥0\.123456/);assert.match(walletClosed,/¥0\.789001/);
  assert.doesNotMatch(walletClosed,/0\.00 积分|免费/);
});

test('无原生售价的既有报价继续显示服务端积分明细，不由布局重算金额',()=>{
  const value=quote({enabled:true,chargeable:true,requiresConfirmation:false,pricing:undefined,credits:7.51,availableCredits:101.23,components:[{quantity:3,unit:'second',unitPrice:2.5,credits:7.51}]});
  assert.equal(validCreativeQuote(value),true);
  const rendered=visibleText(detailsHtml(value));
  assert.match(rendered,/7\.51 积分/);assert.match(rendered,/101\.23 积分/);
  assert.match(rendered,/费用明细/);assert.match(rendered,/3 秒.*2\.50.*7\.51 积分/);
  assert.match(rendered,/提交时由服务端预占积分/);assert.match(rendered,/结果未知或部分完成时保留待核对/);
  assert.doesNotMatch(rendered,/¥|售价|免费|7\.50 积分/);
});

test('画布16并发报价按可见顺序单项批准，过期点击不批准下一项，取消阻止未确认提交', async () => {
  let visible = []; const queue = createCanvasQuoteQueue(reviews => visible = reviews), source = quote();
  const first = queue.request('第一节点', source), second = queue.request('第二节点', quote({ fingerprint: 'b'.repeat(64) }));
  const rejected = assert.rejects(second, /取消/); source.pricing.totalRmb = 999;
  assert.equal(visible.length, 2); assert.equal(visible[0].quote.pricing.totalRmb, 0.100001); assert.equal(queue.approve(visible[1].id), false);
  const id = visible[0].id; assert.equal(queue.approve(id), true); assert.equal((await first).fingerprint, 'a'.repeat(64)); assert.equal(queue.approve(id), false);
  queue.cancel(); await rejected; assert.equal(visible.length, 0);
});

test('画布确认后重新获取同参数价格，变化则再次展示，新输入或切换画布后不提交', async () => {
  const source = await readFile(new URL('../src/CanvasWorkspace.tsx', import.meta.url), 'utf8'), ast = ts.createSourceFile('CanvasWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'CanvasWorkspace');
  const declaration = component.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []).find(node => node.name.getText(ast) === 'confirmCanvasQuote');
  const shown = [], queue = { current: { request: async (title, value) => { shown.push(value.fingerprint); return value; } } };
  const confirm = compile('const '+declaration.getText(ast), { validCreativeQuote, creativeQuoteNeedsConfirmation, quoteQueue: queue }, 'confirmCanvasQuote');
  let loads = 0; const result = await confirm(async () => quote({ fingerprint: (loads++ ? 'b' : 'a').repeat(64) }), '图片节点', () => {});
  assert.equal(result.fingerprint, 'b'.repeat(64)); assert.equal(loads, 3); assert.deepEqual(shown, ['a'.repeat(64), 'b'.repeat(64)]);
  let active = true; queue.current.request = async (_title, value) => { active = false; return value; };
  await assert.rejects(confirm(async () => quote(), '图片节点', () => { if (!active) throw new Error('画布已切换'); }), /画布已切换/);
});
