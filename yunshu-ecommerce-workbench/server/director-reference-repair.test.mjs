import test from 'node:test';
import assert from 'node:assert/strict';
import { directorReferenceRepairInfo, prepareDirectorReferenceRepair, applyDirectorReferenceRepair } from './director-reference-repair.mjs';
import { validateVideoDirectorPlan, compileVideoDirectorPrompt } from './video-director-plan.mjs';
import { buildVideoReferenceBindings } from './video-reference-bindings.mjs';

const assets=[{id:'room',mime:'image/png'},{id:'staff',mime:'image/png'},{id:'detail',mime:'image/png'}];
const plan=()=>({title:'保留原稿',summary:'原剧情',subjects:[{id:'staff',title:'工作人员',description:'原人物',assetIds:['staff']},{id:'unused',title:'原未出镜定义',description:'保留原定义',assetIds:['detail']}],scenes:[{start:0,end:10,title:'进入房间',description:'原动作一',camera:'原机位',dialogue:'原台词一',prompt:'Original shot one.',assetIds:['room'],subjectIds:[]},{start:10,end:25,title:'原咨询镜头',description:'原动作二',camera:'原机位二',dialogue:'原台词二',prompt:'Original shot two.',assetIds:['staff'],subjectIds:['staff']}],notes:['原提示']});
const task=()=>({id:'original-task',tool:'director',mode:'live',status:'failed',assetIds:assets.map(asset=>asset.id),settings:{duration:25},checkpoint:{completed:{text:true},results:{text:{content:JSON.stringify(plan()),textUsage:{usage:{prompt_tokens:123}}}}}});

test('explicit local supporting repair covers missing image without rewriting original story or adding subjects',()=>{
 const source=task(),before=structuredClone(source),info=directorReferenceRepairInfo(source,assets);assert.deepEqual(info.missingAssetIds,['detail']);
 const repair=prepareDirectorReferenceRepair(source,{fingerprint:info.fingerprint,sceneId:'director-scene-2',assetIds:['detail']},assets),fixed=applyDirectorReferenceRepair(source,repair,assets);
 assert.deepEqual(source,before);assert.deepEqual(fixed.subjects,plan().subjects);assert.deepEqual(fixed.scenes[1].subjectIds,['staff']);assert.deepEqual(fixed.scenes[1].supportingAssetIds,['detail']);
 for(const [index,scene]of fixed.scenes.entries())for(const key of ['start','end','title','description','camera','dialogue','prompt'])assert.deepEqual(scene[key],plan().scenes[index][key]);
 assert.deepEqual(validateVideoDirectorPlan(fixed,{assets,duration:25}),fixed);
 const bindings=buildVideoReferenceBindings(assets.map(asset=>({...asset,type:'image'}))),compiled=compileVideoDirectorPrompt(fixed,{bindings});
 assert.match(compiled,/本镜辅助参考：<Picture 3>/);assert.match(compiled,/不引入新人物、动作、台词或镜头/);assert.doesNotMatch(compiled,/本镜必须呈现的视觉参考：[^\n]*<Picture 3>/);assert.doesNotMatch(compiled,/<Subject 2>/);
});

test('repair rejects incomplete response, foreign/archived/audio references, timeline edits and stale fingerprints',()=>{
 for(const mutation of [value=>delete value.checkpoint.completed.text,value=>value.status='running',value=>value.mode='mock',value=>{const p=plan();p.scenes[1].start=11;value.checkpoint.results.text.content=JSON.stringify(p);},value=>{const p=plan();p.subjects[0].assetIds=[];value.checkpoint.results.text.content=JSON.stringify(p);}]){
  const source=task();mutation(source);assert.equal(directorReferenceRepairInfo(source,assets),undefined);
 }
 const source=task(),info=directorReferenceRepairInfo(source,assets),base={fingerprint:info.fingerprint,sceneId:'director-scene-2',assetIds:['detail']};
 for(const input of [{...base,fingerprint:'0'.repeat(64)},{...base,sceneId:'new-scene'},{...base,assetIds:['foreign']},{...base,assetIds:[]},{...base,assetIds:['detail','detail']},{...base,dialogue:'forged'}])assert.throws(()=>prepareDirectorReferenceRepair(source,input,assets),{code:'DIRECTOR_REFERENCE_REPAIR_INVALID'});
 for(const patch of [{archived:true},{mime:'audio/wav'}])assert.equal(directorReferenceRepairInfo(source,assets.map(asset=>asset.id==='detail'?{...asset,...patch}:asset)),undefined);
 const repair=prepareDirectorReferenceRepair(source,base,assets);source.checkpoint.results.text.content+=' ';assert.throws(()=>applyDirectorReferenceRepair(source,repair,assets),{code:'DIRECTOR_REFERENCE_REPAIR_INVALID'});
});

test('auxiliary binding is strict and cannot weaken an existing subject identity or introduce an unselected asset',()=>{
 const fixed=plan();fixed.scenes[1].assetIds.push('detail');fixed.scenes[1].supportingAssetIds=['staff'];assert.throws(()=>validateVideoDirectorPlan(fixed,{assets,duration:25}),/身份参考/);
 fixed.scenes[1].supportingAssetIds=['foreign'];assert.throws(()=>validateVideoDirectorPlan(fixed,{assets,duration:25}));
});
