import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import { directorDurationChoices, directorPlanningDurationIssue, creationLanguageLabel } from '../src/director-availability.mjs';

const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const compile=(text,context,result)=>new Function(...Object.keys(context),ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+result+';')(...Object.values(context));
const functionNode=name=>ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
const declaration=name=>ast.statements.flatMap(node=>ts.isVariableStatement(node)?[...node.declarationList.declarations]:[]).find(node=>node.name.getText(ast)===name);
const IMAGE_RATIOS=compile('const '+declaration('IMAGE_RATIOS').getText(ast),{},'IMAGE_RATIOS'),LANGUAGES=compile('const '+declaration('LANGUAGES').getText(ast),{},'LANGUAGES');
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const base={modelId:'toapis-image',ratio:'auto',resolution:'1K',imageResolution:'1k',duration:6,audio:true,format:'png',quality:'high',language:'中文'};
const model={id:'declared-image',capabilities:{ratios:['9:16','16:9','1:1','3:4','4:3','4:5','21:9','auto'],resolutions:['1k','2k','4k'],durations:[],qualities:['standard','high','ultra'],outputFormats:['png','jpeg','webp']}};
const ImageSettingsPanel=compile(functionNode('ImageSettingsPanel').getText(ast),{React,IMAGE_RATIOS,LANGUAGES,creationLanguageLabel},'ImageSettingsPanel');
function fixture(selectedModel=model){let settings={...base};const render=()=>ImageSettingsPanel({settings,model:selectedModel,setSettings:change=>settings=change(settings)});const button=label=>walk(render()).find(node=>node.type==='button'&&node.props['aria-label']===label);return{render,button,get settings(){return settings;}};}

test('紧凑图片设置主比例按原站六项排列，实际模型额外比例保留在更多设置',()=>{
 const h=fixture(),tree=h.render(),main=walk(tree).find(node=>node.props.className==='creation-image-ratios'),extra=walk(tree).find(node=>node.type==='details');
 assert.deepEqual(walk(main).filter(node=>node.type==='button').map(node=>node.props['aria-label']),['图片比例 自适应','图片比例 16:9','图片比例 4:3','图片比例 1:1','图片比例 3:4','图片比例 9:16']);
 assert(walk(extra).some(node=>node.props['aria-label']==='图片比例 4:5'));assert(walk(extra).some(node=>node.props['aria-label']==='图片比例 21:9'));
 h.button('图片比例 16:9').props.onClick();assert.deepEqual(h.settings,{...base,ratio:'16:9'});assert.equal(h.button('图片比例 16:9').props['aria-pressed'],true);
 h.button('图片比例 4:5').props.onClick();assert.equal(h.settings.ratio,'4:5');
});

test('分辨率和真实输出格式同步到生成设置；WebP、画质和文案设置仍可操作',()=>{
 const h=fixture();h.button('图片分辨率 2K').props.onClick();assert.equal(h.settings.resolution,'2k');assert.equal(h.settings.imageResolution,'2k');assert.equal(h.button('图片分辨率 2K').props['aria-pressed'],true);
 h.button('图片格式 JPEG').props.onClick();assert.equal(h.settings.format,'jpeg');h.button('图片格式 WEBP').props.onClick();assert.equal(h.settings.format,'webp');
 const buttonByText=text=>walk(h.render()).find(node=>node.type==='button'&&node.props.children===text);buttonByText('超高').props.onClick();buttonByText('英文').props.onClick();assert.equal(h.settings.quality,'ultra');assert.equal(h.settings.language,'英文');assert.equal(h.settings.modelId,'toapis-image');assert.equal(h.settings.duration,6);
});

test('比例/分辨率只显示当前模型支持项目，不为来源外观伪造不可用能力',()=>{
 const h=fixture({id:'limited',capabilities:{ratios:['16:9','1:1'],resolutions:['2k'],durations:[]}}),buttons=walk(h.render()).filter(node=>node.type==='button');
 assert.deepEqual(buttons.map(node=>node.props['aria-label']).filter(value=>value?.startsWith('图片比例 ')),['图片比例 16:9','图片比例 1:1']);assert.deepEqual(buttons.map(node=>node.props['aria-label']).filter(value=>value?.startsWith('图片分辨率 ')),['图片分辨率 2K']);assert.equal(h.button('图片比例 9:16'),undefined);
});

test('紧凑面板仅由图片创作显式启用；商详、视频及编导继续走原参数面板',()=>{
 const SettingsPanel=compile(functionNode('SettingsPanel').getText(ast),{React,ImageSettingsPanel,ModelParameterSettings:()=>null,IMAGE_RATIOS,LANGUAGES,directorDurationChoices,directorPlanningDurationIssue,creationLanguageLabel},'SettingsPanel');
 const props={settings:base,setSettings:()=>{},image:true,clone:false,director:false,model};assert.equal(SettingsPanel({...props,compact:true}).type,ImageSettingsPanel);assert.equal(SettingsPanel(props).props.className,'replica-settings');assert.equal(SettingsPanel({...props,image:false,compact:true}).props.className,'replica-settings');assert.equal(SettingsPanel({...props,image:false,director:true,compact:true}).props.className,'replica-settings');
});

test('没有声明画质或输出格式的模型不显示固定的高低档和格式按钮',()=>{
 const h=fixture({id:'no-quality',capabilities:{ratios:['1:1'],resolutions:['1k'],durations:[]}}),buttons=walk(h.render()).filter(node=>node.type==='button');
 assert(!buttons.some(node=>String(node.props['aria-label']||'').startsWith('图片格式 ')));
 assert(!buttons.some(node=>['标准','高','超高'].includes(node.props.children)));
});
