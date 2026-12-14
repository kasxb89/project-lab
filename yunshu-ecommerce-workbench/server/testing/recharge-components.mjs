import React from 'react';
import ts from 'typescript';
import { readFile } from 'node:fs/promises';
import { rechargeOffer, validRechargePolicy } from '../../src/recharge-amount.mjs';

const source=await readFile(new URL('../../src/RechargeAmountForm.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('RechargeAmountForm.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
if(ast.parseDiagnostics.length)throw new Error('Recharge component parse failed');
const body=ast.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(ast).replace(/^export\s+/,'' )).join('\n');
const code=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
const icon=props=>React.createElement('svg',props);
const components=new Function('React','CreditCard','RefreshCw','rechargeOffer','validRechargePolicy',code+';return {RechargeAmountForm,RechargeOrderDetails};')(React,icon,icon,rechargeOffer,validRechargePolicy);
export const {RechargeAmountForm,RechargeOrderDetails}=components;
