import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {characterReplacementModel,characterReplacementIssue,characterReplacementRequest} from '../src/clone-reconstruction.mjs';
import {cloneRequestPrompt,clonePromptBudget} from '../src/clone-modes.mjs';

const model={id:'happywan',protocol:'happywan-videos',capabilities:{maxVideos:0,resolutions:['480p','720p','1080p'],characterReplacement:{maxImages:1,maxVideos:1,minSourceDuration:2,maxSourceDuration:45}}};
const video={id:'source-video',mime:'video/mp4',size:100000,duration:4.125,width:640,height:480},person={id:'target-person',mime:'image/png',size:2000};
const roles={[video.id]:'reference',[person.id]:'person'};
const draft={tool:'clone',skill:'元素替换',prompt:'替换左侧穿白衣的人，其他人物不变。',selected:[video.id,person.id],assetRoles:roles,roleIds:['stale-cloud-role'],director:true,directorPlan:{scenes:[{}]},directorTaskId:'old-script',cloneReferenceId:'old-source',settings:{modelId:'happywan',duration:20,ratio:'9:16',resolution:'480p',audio:false,characterReplacement:true,cloneReconstruction:true,native:{draftSourceTaskId:'old'},providerParams:{duration:20},targetDuration:120}};
const source=await readFile(new URL('../src/CreationWorkspace.tsx',import.meta.url),'utf8'),ast=ts.createSourceFile('CreationWorkspace.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
assert.equal(ast.parseDiagnostics.length,0);
const workspace=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='CreationWorkspace');
function compile(name,scope,outer=false){const declaration=(outer?ast.statements:workspace.body.statements).find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);return new Function(...Object.keys(scope),ts.transpileModule(declaration.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText+';return '+name)(...Object.values(scope));}

test('人物替换独立能力不开放普通视频参考；限制一段原视频和一张人物照片',()=>{
 assert.equal(characterReplacementModel(model),true);assert.equal(model.capabilities.maxVideos,0);
 assert.equal(characterReplacementModel({...model,capabilities:{maxVideos:10}}),false);
 assert.equal(characterReplacementIssue(model,[video,person],roles),undefined);
 for(const [assets,assetRoles] of [[[person],roles],[[video],roles],[[video,person,{...person,id:'extra'}],roles],[[video,person,{id:'audio',mime:'audio/wav'}],roles],[[video,person],{...roles,[person.id]:'product'}]])assert(characterReplacementIssue(model,assets,assetRoles));
 for(const change of [{duration:1.9},{duration:45.1},{mime:'video/webm'},{size:200*1024*1024+1}])assert(characterReplacementIssue(model,[{...video,...change},person],roles));
});

test('实际前台创建请求直接编辑原视频，保留小数时长，清除重建、导演和旧原生参数',()=>{
 const before=structuredClone(draft),request=compile('creationRequest',{tool:'clone',assets:[video,person],characterReplacementRequest})(draft);
 assert.deepEqual(request,characterReplacementRequest(draft,[video,person]));assert.equal(request.tool,'clone');assert.equal(request.skill,'元素替换');assert.equal(request.settings.characterReplacement,true);assert.equal(request.settings.duration,4.125);
 for(const key of ['cloneReconstruction','native','providerParams','targetDuration'])assert.equal(request.settings[key],undefined);
 for(const key of ['directorPlan','directorTaskId','cloneAnalysisTaskId','cloneReferenceId'])assert.equal(request[key],undefined);
 assert.deepEqual(request.assetIds,[video.id,person.id]);assert.deepEqual(request.assetRoles,roles);assert.deepEqual(request.roleIds,[]);assert.deepEqual(draft,before);
 for(const text of ['@视频1','@图1','场景','动作','镜头运动','剪辑节奏','其他人物'])assert(request.prompt.includes(text),text);
 assert(request.prompt.endsWith(draft.prompt));assert.doesNotMatch(request.prompt,/抽帧|脚本重建/);
});

test('人物替换提示词预算包含固定场景与运镜约束，不截断用户指定主人公',()=>{
 const budget=clonePromptBudget('元素替换',4000),prompt='人'.repeat(budget.inputMaxLength);
 assert.equal(cloneRequestPrompt('元素替换',prompt).length,4000);assert.equal(clonePromptBudget('元素替换',4000,prompt).error,undefined);assert(clonePromptBudget('元素替换',4000,prompt+'多').error);
});

test('真实人物替换设置显示原片尺寸和小数时长，只允许改分辨率与声音',()=>{
 const Settings=compile('CharacterReplacementSettings',{React},true),changes=[],element=Settings({settings:draft.settings,setSettings:change=>changes.push(change(draft.settings)),model,source:video});
 const html=renderToStaticMarkup(element);assert.match(html,/640 × 480/);assert.match(html,/4\.125 秒/);assert.match(html,/沿用原视频/);assert.doesNotMatch(html,/type="range"|type="number"/);
 const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)],nodes=walk(element),selects=nodes.filter(node=>node.type==='select');
 assert.equal(selects.length,1);assert.equal(selects[0].props.id,'character-replacement-resolution');selects[0].props.onChange({target:{value:'720p'}});assert.equal(changes[0].resolution,'720p');assert.equal(changes[0].duration,20,'此处不伪造上游的-1时长或修改原片元数据');
 const audio=nodes.find(node=>node.type==='input');assert.equal(audio.props.type,'checkbox');audio.props.onChange({target:{checked:true}});assert.equal(changes[1].audio,true);
});
