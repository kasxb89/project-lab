import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

// Exercise the actual TSX editor and draft updater without mounting the entire
// workspace (which would load assets, quotes and task polling).
const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8');
const parsed=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const declaration=(statements,name)=>statements.flatMap(statement=>ts.isVariableStatement(statement)?[...statement.declarationList.declarations]:[]).find(item=>ts.isIdentifier(item.name)&&item.name.text===name);
const compile=(text,names,values,result)=>new Function(...names,ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+'\nreturn '+result+';')(...values);
const MODULES=compile('const '+declaration(parsed.statements,'MODULES').getText(parsed),[],[],'MODULES');
const editorNode=parsed.statements.find(statement=>ts.isFunctionDeclaration(statement)&&statement.name?.text==='ImagePlanEditor');
const ImagePlanEditor=compile(editorNode.getText(parsed),['React','MODULES'],[React,MODULES],'ImagePlanEditor');
const workspace=parsed.statements.find(statement=>ts.isFunctionDeclaration(statement)&&statement.name?.text==='CreationWorkspace');
const updaterText='const '+declaration(workspace.body.statements,'update').getText(parsed);
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const confirmButton=tree=>walk(tree).find(node=>node.type==='button');
const planFixture=()=>({productName:'真实商品',productDescription:'已核对商品外观',sellingPoints:['已核对的卖点'],audience:'目标用户',visualStyle:'统一自然光',identityConstraints:'保留商品外观',modules:MODULES.map((name,index)=>({name,prompt:index===0?'首图方案':''}))});
const render=(plan,counts,onChange=()=>{},onConfirm=()=>{})=>ImagePlanEditor({plan,counts,onChange,onConfirm});

test('套图编辑器：九模块保留，0张空方案不阻止确认并明确显示未启用',()=>{
 const plan=planFixture(),counts=[2,0,0,0,0,0,0,0,0],tree=render(plan,counts),html=renderToStaticMarkup(tree);
 assert.equal(confirmButton(tree).props.disabled,false);
 assert.equal((html.match(/未启用（0张）/g)||[]).length,8);
 assert.ok(html.includes('已启用（2张）'));
 assert.equal(walk(tree).filter(node=>node.type==='textarea'&&String(node.props['aria-label']).endsWith('方案')).length,9);
 assert.equal(walk(tree).some(node=>node.props.role==='alert'),false);
});

test('套图编辑器：0→正数撤销旧确认，空方案须补写或重新分析，补写后可重新确认',()=>{
 const form={current:{imagePlan:planFixture(),planConfirmed:true,counts:[2,0,0,0,0,0,0,0,0],prompt:'商品需求',selected:['product'],assetRoles:{product:'product'},settings:{},director:false,autoDirector:false}};
 const update=compile(updaterText,['form','setData','isSet'],[form,()=>{},true],'update');
 const previousPlan=form.current.imagePlan;
 update(draft=>({...draft,counts:draft.counts.map((count,index)=>index===4?1:count)}));
 assert.equal(form.current.planConfirmed,false);
 assert.equal(form.current.imagePlan,previousPlan,'数量变化保留已有商品事实和模块文案');
 let tree=render(form.current.imagePlan,form.current.counts,plan=>update({imagePlan:plan,planConfirmed:false}),()=>update({planConfirmed:true}));
 assert.equal(confirmButton(tree).props.disabled,true);
 assert.match(renderToStaticMarkup(tree),/包装图 \/ 到手。请补写方案，或关闭此窗口后重新分析商品/);
 const field=walk(tree).find(node=>node.type==='textarea'&&node.props['aria-label']===MODULES[4]+'方案');
 assert.equal(field.props['aria-invalid'],true);
 field.props.onChange({target:{value:'包装图的已核对方案'}});
 tree=render(form.current.imagePlan,form.current.counts,()=>{},()=>update({planConfirmed:true}));
 assert.equal(confirmButton(tree).props.disabled,false);
 confirmButton(tree).props.onClick();
 assert.equal(form.current.planConfirmed,true);
 update(draft=>({...draft,counts:draft.counts.map((count,index)=>index===4?0:count)}));
 assert.equal(form.current.planConfirmed,false,'改变数量后再次明确确认，不沿用旧批准');
 assert.equal(form.current.imagePlan.modules[4].prompt,'包装图的已核对方案');
});

test('套图编辑器：启用模块空白/缺失仍拒绝，禁用后无需补写，商品事实校验保持',()=>{
 const plan=planFixture(),counts=[1,0,0,0,0,0,0,0,1];
 plan.modules[8].prompt='  \n ';
 assert.equal(confirmButton(render(plan,counts)).props.disabled,true);
 plan.modules.pop();
 assert.equal(confirmButton(render(plan,counts)).props.disabled,true);
 counts[8]=0;
 assert.equal(confirmButton(render(plan,counts)).props.disabled,false);
 plan.productDescription=' ';
 assert.equal(confirmButton(render(plan,counts)).props.disabled,true);
});

test('历史方案实际应用：首图1其余0恢复原数量和图片设置，不偷换不可用模型；旧数量缺失需核对，结构错误拒绝',()=>{
 const form={current:{counts:[2,2,1,1,0,0,0,0,0],prompt:'空白表单',selected:[],assetRoles:{},roleIds:[],settings:{modelId:'toapis-image',ratio:'3:4',language:'中文',imageResolution:'1k'},warnings:[],director:false,autoDirector:false}};
 const update=compile(updaterText,['form','setData','isSet'],[form,()=>{},true],'update');
 const applyNode=workspace.body.statements.find(statement=>ts.isFunctionDeclaration(statement)&&statement.name?.text==='applyImagePlan');
 let popup='',error='';
 const apply=compile(applyNode.getText(parsed),['update','setPopup','setError','MODULES'],[update,value=>popup=value,value=>error=value,MODULES],'applyImagePlan');
 const previous={id:'actual-history-plan',prompt:'只安排首图1张',assetIds:['actual-product'],assetRoles:{'actual-product':'product'},settings:{modelId:'removed-image-model',ratio:'1:1',language:'无文案',imageResolution:'2k',resolution:'2K'},modules:MODULES.map((name,index)=>({name,count:index===0?1:0})),metadata:{imagePlan:planFixture()}};
 apply(previous);
 assert.deepEqual(form.current.counts,[1,0,0,0,0,0,0,0,0]);
 assert.deepEqual(form.current.selected,previous.assetIds);assert.deepEqual(form.current.assetRoles,previous.assetRoles);
 assert.equal(form.current.prompt,previous.prompt);assert.equal(form.current.planTaskId,previous.id);assert.equal(form.current.planConfirmed,false);
 assert.equal(form.current.settings.modelId,'removed-image-model','显式已不可用模型保留，不静默替换为当前live模型');
 for(const key of ['ratio','language','imageResolution','resolution'])assert.equal(form.current.settings[key],previous.settings[key]);
 assert.equal(confirmButton(render(form.current.imagePlan,form.current.counts)).props.disabled,false,'真实一张计划不再被空白默认的其他启用模块阻止');
 assert.equal(popup,'plan');assert.equal(error,'');assert.deepEqual(form.current.warnings,[]);
 const actualSettings={...previous.settings,resolution:'768P',imageResolution:'1k',ratio:'9:16',format:'png'};
 apply({...previous,settings:actualSettings});
 assert.equal(form.current.settings.resolution,'1K');assert.equal(form.current.settings.imageResolution,'1k');
 assert.equal(form.current.settings.modelId,previous.settings.modelId);assert.equal(form.current.settings.language,previous.settings.language);
 let settingsSummary;
 const findSummary=node=>{if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(parsed)==='strong'&&node.getText(parsed).includes('data.settings.resolution')&&node.getText(parsed).includes('toUpperCase()'))settingsSummary=node;else ts.forEachChild(node,findSummary);};
 findSummary(workspace);
 const Summary=compile('function Summary(){return '+settingsSummary.getText(parsed)+';}',['React','data','isImage','characterReplacing','retailSettingsSummary'],[React,form.current,true,false,undefined],'Summary');
 assert.equal(renderToStaticMarkup(React.createElement(Summary)),'<strong>9:16 · 1K · PNG</strong>','真实768P+imageResolution1k组合在图片设置摘要显示1K');
 form.current.counts=[2,2,1,1,0,0,0,0,0];
 const legacy={...previous};delete legacy.modules;apply(legacy);
 assert.deepEqual(form.current.counts,[2,2,1,1,0,0,0,0,0]);assert.match(form.current.warnings.join(''),/未保存结构化模块数量.*保留当前数量.*逐项核对/);
 for(const modules of [previous.modules.slice(1),previous.modules.map((module,index)=>({...module,name:MODULES[(index+1)%9]})),previous.modules.map((module,index)=>({...module,count:index===0?9:0}))]){
   const before=form.current;popup='';apply({...previous,modules});
   assert.equal(form.current,before);assert.equal(popup,'');assert.match(error,/名称、顺序或数量无效/);
 }
});
