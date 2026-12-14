import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {formatCreativeRmb,validCreativePricing} from '../src/account-api.ts';

const source=await readFile(new URL('../src/CreativeQuoteDetails.tsx',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
const module={exports:{}};
new Function('module','exports','require','React',compiled)(module,module.exports,id=>{
  if(id==='./account-api')return{formatCreativeRmb,validCreativePricing};
  if(id==='./creative-quote-details.css')return{};
  throw new Error('Unexpected import: '+id);
},React);
const Details=module.exports.default;
const expand=element=>!React.isValidElement(element)?element:typeof element.type==='function'?expand(element.type(element.props)):React.cloneElement(element,{},...React.Children.toArray(element.props.children).map(expand));
const walk=element=>!React.isValidElement(element)?[]:[element,...React.Children.toArray(element.props.children).flatMap(walk)];
const text=element=>!React.isValidElement(element)?String(element??''):React.Children.toArray(element.props.children).map(text).join('');
const quote=changes=>({enabled:true,chargeable:true,credits:53.6,availableCredits:3999.77,sufficientBalance:true,components:[],tool:'director',fingerprint:'fixture-no-submission',...changes});
const pricing=changes=>({kind:'text',currency:'CNY',totalRmb:.00000004,reservedRmb:.0536,estimated:true,policyVersion:'fixture',creditsPerCny:1000,inputMode:'prepared-media',imageCount:3,imageInputTokenUpperBound:3072,maxInputTokens:4000,maxOutputTokens:6000,ratesPerMillionTokens:{peak:{cacheHit:.04,cacheMiss:2,output:8},offPeak:{cacheHit:.02,cacheMiss:1,output:4}},...changes});

test('费用层级：主区只突出预算和余额，token/费率/完整规则默认折叠且微额不丢',()=>{
  const root=expand(Details({quote:quote({pricing:pricing()})})),elements=walk(root);
  assert.equal(root.type,'section');assert.equal(root.props.className,'creative-quote-details');
  const summary=elements.find(element=>element.props.className==='cqd-summary');assert.equal(React.Children.count(summary.props.children),2);
  assert.match(text(summary),/本次最多预占53\.60积分/);assert.match(text(summary),/当前余额3999\.77积分/);
  const disclosure=elements.find(element=>element.type==='details');assert(disclosure);assert.notEqual(disclosure.props.open,true);
  assert.match(text(disclosure),/3072 tokens/);assert.match(text(disclosure),/4000 tokens/);assert.match(text(disclosure),/6000 tokens/);assert.match(text(disclosure),/高峰.*空闲/);assert.match(text(disclosure),/结果未知时不会自动重新收费/);
  const visible=React.Children.toArray(root.props.children).filter(element=>!React.isValidElement(element)||element.type!=='details').map(text).join('');
  assert.match(visible,/¥0\.00000004/);assert.match(visible,/输入图片3 张/);assert.doesNotMatch(visible,/tokens|适用峰谷|百万/);
  assert(elements.filter(element=>element.type==='dl').every(element=>element.props.className==='cqd-list'),'nested lists retain their isolated layout class');
});

test('扣费关闭仍显示真实人民币，已核实和待核对状态不互相误称',()=>{
  const disabled=expand(Details({quote:quote({enabled:false,chargeable:false,credits:0,pricing:pricing()})}));
  assert.match(text(disabled),/¥0\.00000004/);assert.doesNotMatch(text(disabled),/0\.00积分/);assert.match(text(disabled),/积分扣费未启用/);
  const actual=pricing({estimated:false,actualRatePeriod:'peak',actualUsage:{prompt_tokens:5,prompt_cache_hit_tokens:2,prompt_cache_miss_tokens:3,completion_tokens:1,total_tokens:6}});
  assert.match(text(expand(Details({quote:quote({pricing:actual})}))),/已按实际用量结算/);
  const review={...actual};delete review.actualRatePeriod;
  const pending=text(expand(Details({quote:quote({pricing:review})})));assert.match(pending,/费用待核对/);assert.doesNotMatch(pending,/已按实际.*结算/);
});

test('非法文本或视频价格只显示确认错误，合法视频不凭缺少时长编造为图片',()=>{
  for(const invalid of [pricing({totalRmb:NaN}),{kind:'video',currency:'CNY',totalRmb:1,reservedRmb:-1,estimated:true,outputCount:1,policyVersion:'fixture'}]){
    const rendered=expand(Details({quote:quote({pricing:invalid})}));assert(walk(rendered).some(element=>element.props.role==='alert'));assert.doesNotMatch(text(rendered),/NaN|53\.60|3999\.77/);
  }
  const video={kind:'video',currency:'CNY',totalRmb:.100001,reservedRmb:.100001,estimated:false,outputCount:1,policyVersion:'fixture'};
  assert.match(text(expand(Details({quote:quote({tool:'video',pricing:video})}))),/输出数量1 段/);
});
