import {modelParameterDescription,modelParameterOptionLabel} from '../src/model-parameter-copy.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { createApp } from './app.mjs';
import { createModelCatalog } from './provider-catalog.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { canvasTaskInput, validateCanvasGeneration } from '../shared/canvas-workflow.mjs';
import { modelMaterialRequirements, modelParameterFields, updateModelParameter, normalizeModelParameterSettings, modelParameterErrors } from '../shared/model-parameter-settings.mjs';
import { stagedVideoTargetDurationRange, validStagedVideoTargetDuration } from '../shared/video-duration-limits.mjs';
import { H3_MAX_TARGET_DURATION, h3GenerationDurationLimit, videoDurationHint, videoTargetDurationRange } from '../shared/video-duration-limits.mjs';

const catalog=()=>createModelCatalog({provider:{info:()=>({mode:'live'}),video:{baseUrl:'https://h3.invalid',model:'MiniMax-H3'}},config:{videoKey:'synthetic-h3-key',videoBaseUrl:'https://h3.invalid',videoModel:'MiniMax-H3'}});
const componentSource=(await readFile(new URL('../src/ModelParameterSettings.tsx',import.meta.url),'utf8')).replace(/^import .*\n/gm,'').replace('export default function','function').replace(/^export interface /gm,'interface ');
const compiledComponent=ts.transpileModule(componentSource,{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText.replace(/^export /gm,'');
const Component=new Function('React','modelMaterialRequirements','modelParameterFields','updateModelParameter','videoDurationHint','stagedVideoTargetDurationRange','validStagedVideoTargetDuration','modelParameterDescription','modelParameterOptionLabel',compiledComponent+';return ModelParameterSettings;')(React,modelMaterialRequirements,modelParameterFields,updateModelParameter,videoDurationHint,stagedVideoTargetDurationRange,validStagedVideoTargetDuration,modelParameterDescription,modelParameterOptionLabel);
const walk=element=>!React.isValidElement(element)?[]:typeof element.type==='function'?walk(element.type(element.props)):[element,...React.Children.toArray(element.props.children).flatMap(walk)];
function parameterHarness(model, initial){
 let settings=structuredClone(initial);
 const render=()=>Component({settings,setSettings:change=>settings=change(settings),model});
 return{get settings(){return settings;},render,controls:()=>walk(render()),html:()=>renderToStaticMarkup(render())};
}
test('H3目录：六比例、四分辨率、按规格单次限额和4–240目标明确分离；新增提示不使旧任务身份漂移',()=>{
 const c=catalog(),model=c.get('minimax-h3');
 assert.equal(model.capabilities.ratios.length,6);assert.deepEqual(model.capabilities.resolutions,['480p','768P','1080p','2K']);
 assert.deepEqual(Object.fromEntries(Object.entries(model.capabilities.generationDurationLimits).map(([resolution,limit])=>[resolution,limit.max])),{'480p':30,'768P':30,'1080p':30,'2K':15});
 assert.deepEqual(videoTargetDurationRange(model.capabilities),{min:4,max:240});assert.equal(h3GenerationDurationLimit('1080P').max,30);assert.equal(h3GenerationDurationLimit('2k').max,15);
 assert.equal(c.fingerprint('minimax-h3'),'cfabdcae991a6d6a02c5ac8234b5d003a07d0c8921d06d48e525ae48cd99ce2c','加入单次限额展示元数据前后的modelBinding保持一致');
 model.capabilities.generationDurationLimits['1080p'].max=1;assert.equal(c.get('minimax-h3').capabilities.generationDurationLimits['1080p'].max,30);
});
test('H3画布：25s/60s/240s是目标，可按段实现；3/241/非整数拒绝，不把单次上限当目标限制',()=>{
 const model=catalog().get('minimax-h3');
 const node={id:'n',type:'video',prompt:'商品展示',text:'',assetIds:[],dependencies:[],settings:{modelId:model.id,ratio:'9:16',resolution:'2K',duration:25,audio:false}};
 for(const duration of [25,60,240])assert.equal(canvasTaskInput({...node,settings:{...node.settings,duration}},[node],[],model).settings.duration,duration);
 for(const duration of [3,241,4.5])assert.throws(()=>validateCanvasGeneration({...node,settings:{...node.settings,duration}},model),/目标时长/);
 assert.match(videoDurationHint(model,'1080p'),/目标时长 4–240 秒.*单次上限 30 秒.*按段生成后合成/);assert.match(videoDurationHint(model,'2K'),/单次上限 15 秒/);
});
test('H3 Creation实际设置UI：目标25秒保留，1080p显示单次30，切2K显示15但不静默改目标',async()=>{
 const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=ast.statements.find(item=>ts.isFunctionDeclaration(item)&&item.name?.text==='SettingsPanel');
 const javascript=ts.transpileModule(node.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
 const Panel=new Function('React','videoDurationHint','videoTargetDurationRange','H3_MAX_TARGET_DURATION','ModelParameterSettings',javascript+';return SettingsPanel;')(React,videoDurationHint,videoTargetDurationRange,H3_MAX_TARGET_DURATION,Component);
 let settings={ratio:'9:16',resolution:'1080p',duration:25,audio:false};const model=catalog().get('minimax-h3'),render=()=>Panel({settings,setSettings:update=>settings=update(settings),model,image:false,clone:false,director:false});
 let html=renderToStaticMarkup(render());assert.match(html,/<option[^>]*selected="">25秒<\/option>/);assert.match(html,/目标时长 4–240 秒.*1080p.*单次上限 30 秒/);assert.match(html,/>4min<\/option>/);
 walk(render()).find(element=>element.type==='button'&&element.props.children==='2K').props.onClick();
 assert.equal(settings.duration,25);html=renderToStaticMarkup(render());assert.match(html,/<option[^>]*selected="">25秒<\/option>/);assert.match(html,/2K.*单次上限 15 秒/);
 const canvas=await readFile(new URL('../src/CanvasWorkspace.tsx',import.meta.url),'utf8');assert.match(canvas,/<ModelParameterSettings settings=\{node.settings\} model=\{model\}/);
});

test('H3长时长选择仅显示半分钟档，旧自定义秒值保留；点击分钟标签仍提交精确秒数',()=>{
 const model=catalog().get('minimax-h3'),initial=normalizeModelParameterSettings({duration:60,ratio:'9:16',resolution:'768P',audio:true},model),before=structuredClone(initial);
 const f=parameterHarness(model,initial),select=()=>f.controls().find(node=>node.type==='select'&&node.props['aria-label']==='生成时长');
 const choices=()=>React.Children.toArray(select().props.children).filter(node=>node.props.value!=='');
 assert.equal(choices().length,92,'4–90每秒一项，再加120/150/180/210/240五档');
 assert.deepEqual(choices().slice(-5).map(node=>node.props.children),['2min','2.5min','3min','3.5min','4min']);
 assert.equal(choices().find(node=>node.props.children==='90秒').props.children,'90秒');
 assert.deepEqual(f.settings,before,'展示标签不修改已保存参数');
 const twoAndHalf=choices().find(node=>node.props.children==='2.5min');select().props.onChange({target:{value:String(twoAndHalf.props.value)}});
 assert.equal(f.settings.duration,150);assert.equal(f.settings.providerParams.duration,150);assert.deepEqual(modelParameterErrors(model,f.settings),[]);
 assert.equal(React.Children.toArray(select().props.children).find(node=>node.props.value===select().props.value).props.children,'2.5min');
 assert.equal(modelParameterFields(model,f.settings).find(field=>field.key==='duration').options.length,237,'仅精简UI，不改能力或请求schema');
 for(const [duration,label] of [[91,'1min31s（已保存）'],[100,'1min40s（已保存）'],[135,'2min15s（已保存）']]){
  const exact=parameterHarness(model,normalizeModelParameterSettings({...initial,duration,providerParams:{...initial.providerParams,duration}},model));
  const control=exact.controls().find(node=>node.type==='select'&&node.props['aria-label']==='生成时长'),saved=React.Children.toArray(control.props.children).find(node=>node.props.value===control.props.value);
  assert.equal(saved.props.children,label);assert.equal(exact.settings.duration,duration);assert.equal(exact.settings.providerParams.duration,duration);assert.deepEqual(modelParameterErrors(model,exact.settings),[]);
 }
});

test('两个H3的生成数量保留整数上下限，小数原样标错并由现有提交校验拒绝',()=>{
 const native={...createYcapiCatalog().get('ycapi-minimax-h3'),executionMode:'live'};
 for(const model of [catalog().get('minimax-h3'),native]){
  const initial=normalizeModelParameterSettings({duration:10,targetDuration:10,count:1},model),f=parameterHarness(model,initial),count=()=>f.controls().find(node=>node.type==='input'&&node.props['aria-label']==='生成数量');
  assert.equal(count().props.step,1);assert.equal(count().props.inputMode,'numeric');assert.equal(count().props.min,1);assert.equal(count().props.max,model.capabilities.outputCount.max);
  count().props.onChange({target:{value:'1.5'}});
  assert.equal(f.settings.count,1.5);assert.equal(f.settings.providerParams.count,1.5,'不能四舍五入或截断为整数');assert.equal(count().props['aria-invalid'],true);assert.match(f.html(),/生成数量必须是整数，不支持小数/);
  assert(modelParameterErrors(model,f.settings).some(error=>error.includes('生成数量')));
  count().props.onChange({target:{value:'1'}});assert.equal(f.settings.count,1);assert.equal(count().props['aria-invalid'],undefined);assert.deepEqual(modelParameterErrors(model,f.settings),[]);
 }
 const long=parameterHarness(native,normalizeModelParameterSettings({targetDuration:150,count:1},native));
 assert.equal(long.controls().find(node=>node.type==='input'&&node.props['aria-label']==='生成数量').props.max,1,'拼接长片仍然仅支持1条');
});

test('原生H3保留任意整数秒目标并说明分钟，其他模型的时长选项及数量呈现不变',()=>{
 const model={...createYcapiCatalog().get('ycapi-minimax-h3'),executionMode:'live'},f=parameterHarness(model,normalizeModelParameterSettings({targetDuration:150,count:1},model));
 assert.match(f.html(),/每段最多 15 秒，按镜头和对白安全边界/);assert.match(f.html(),/最多 16 段/);assert.match(f.html(),/末段按剩余时长，不足 4 秒时按原生最短时长生成后裁剪/);assert.doesNotMatch(f.html(),/分段固定 15 秒|按单次 15 秒分段/);
 const target=()=>f.controls().find(node=>node.type==='input'&&node.props['aria-label']==='目标成片时长（秒）');
 assert.equal(target().props.value,150);assert.match(f.html(),/目标成片：2.5min/);
 target().props.onChange({target:{value:'135'}});assert.equal(f.settings.targetDuration,135);assert.equal(f.settings.duration,15);assert.equal(Number(f.settings.providerParams.duration),15);assert.match(f.html(),/目标成片：2min15s/);assert.deepEqual(modelParameterErrors(model,f.settings),[]);
 target().props.onChange({target:{value:'135.5'}});assert.equal(f.settings.targetDuration,135.5);assert.equal(target().props['aria-invalid'],true);assert(modelParameterErrors(model,f.settings).some(error=>error.includes('整数')));
 const other={...catalog().get('minimax-h3'),id:'unrelated-model'},initial=normalizeModelParameterSettings({duration:120},other),unrelated=parameterHarness(other,initial);
 const duration=unrelated.controls().find(node=>node.type==='select'&&node.props['aria-label']==='生成时长'),options=React.Children.toArray(duration.props.children).filter(node=>node.props.value!=='');
 assert.equal(options.length,237);assert.equal(options.find(node=>node.props.value===duration.props.value).props.children,'120');assert.equal(unrelated.controls().find(node=>node.type==='input'&&node.props['aria-label']==='生成数量').props.inputMode,undefined);
});

test('H3真实App+假HTTP：1080p目标25s只创建1段；2K目标25s创建2段再合成，未调用真实上游',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'h3-duration-')),creates=[],composes=[];
 const mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(12)]);
 const file=async()=>{const name=crypto.randomUUID()+'.mp4';await mkdir(join(dataDir,'outputs'),{recursive:true});await writeFile(join(dataDir,'outputs',name),mp4);return {name,bytes:mp4,mime:'video/mp4',url:'/api/outputs/'+name};};
 const media={ready:async()=>{},download:async()=>file(),normalizeClip:async(output,settings)=>({...output,duration:settings.duration}),composeClips:async(clips,settings)=>{composes.push(clips.length);return {...await file(),duration:settings.duration};}};
 const fetchImpl=async(address,options={})=>{const url=new URL(String(address));assert.equal(url.hostname,'h3.invalid');if(options.method==='POST'){assert.equal(url.pathname,'/v2/video_generation');const body=JSON.parse(options.body);creates.push(body);return Response.json({task_id:'fake-'+creates.length});}assert.match(url.pathname,/^\/v2\/query\/video_generation\/fake-\d+$/);return Response.json({task:{status:'Success',content:{url:'https://media.invalid/fake.mp4'}}});};
 const app=await createApp({dataDir,providerMode:'live',providerConfig:{videoBaseUrl:'https://h3.invalid',videoKey:'synthetic-h3-key',videoModel:'MiniMax-H3',pollMs:0,timeoutMs:1000},fetchImpl,mediaFiles:media});
 t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});const {port}=await app.listen(0),base='http://127.0.0.1:'+port;
 for(const [resolution,expected] of [['1080p',1],['2K',2]]){
  const before=creates.length,response=await fetch(base+'/api/creative/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tool:'video',prompt:'受控商品展示',assetIds:[],settings:{modelId:'minimax-h3',ratio:'9:16',resolution,duration:25,audio:false}})});assert.equal(response.status,202);let task=await response.json();
  for(let n=0;n<200&&['queued','running'].includes(task.status);n++){await delay(5);task=await fetch(base+'/api/creative/jobs/'+task.id).then(response=>response.json());}
  assert.equal(task.status,'succeeded',task.error);assert.equal(creates.length-before,expected);assert.equal(task.metadata.segmentCount,expected);assert.equal(task.outputs[0].duration,25);
  assert.deepEqual(creates.slice(before).map(body=>body.duration),expected===1?[25]:[13,13]);
 }
 assert.deepEqual(composes,[2]);
});
