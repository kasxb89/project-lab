import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeEditorModels,readyNativeEditor,nativeEditPreparation,nativeEditRequest,waitForEditPreparation,editorTaskCategory} from '../src/processing-native-edit.mjs';
const model={id:'wan-3.0',name:'Wan 3.0',configured:true,configurationStatus:'ready',executionMode:'live',capabilities:{maxImages:5,maxVideos:1,maxReferenceDuration:30,resolutions:['720p','1080p'],advanced:{taskTypes:['reference','edit']}}};
const output={id:'prepared-video',mime:'video/mp4',duration:2};

test('视频编辑由catalog能力识别，H3普通生成和未配置模型不冒充可执行编辑',()=>{
 const h3={...model,id:'h3',capabilities:{...model.capabilities,advanced:{taskTypes:['reference']}}};
 const missing={...model,id:'wan-prime',configured:false,configurationStatus:'missing-credentials',executionMode:'unavailable'};
 assert.deepEqual(nativeEditorModels({videos:[h3,model,missing]}).map(item=>item.id),['wan-3.0','wan-prime']);
 assert.equal(readyNativeEditor(h3),false);assert.equal(readyNativeEditor(missing),false);assert.equal(readyNativeEditor(model),true);
});

test('AI编辑先准备真实片段入出点/速度/音量，native提交不用duration且保持edit/adaptive结构',()=>{
 const preparation=nativeEditPreparation({uid:'clip-a',id:'source-a',start:5,end:9,speed:2,volume:.5},true);
 assert.deepEqual(preparation.clips,[{id:'source-a',start:5,end:9,speed:2,volume:.5}]);assert.equal(preparation.settings.resolution,'original');
 const request=nativeEditRequest({model,resolution:'720p',prompt:' 替换背景 ',video:output,references:[{id:'image-1',mime:'image/png'}]});
 assert.deepEqual(request.assetIds,['prepared-video','image-1']);assert.equal(request.prompt,'替换背景');assert.equal(request.settings.ratio,'adaptive');assert.deepEqual(request.settings.native,{taskType:'edit'});assert.equal('duration' in request.settings,false);
 assert.throws(()=>nativeEditRequest({model:{...model,configured:false},resolution:'720p',prompt:'x',video:output}),/尚未配置/);
 assert.throws(()=>nativeEditRequest({model,resolution:'4K',prompt:'x',video:output}),/分辨率/);
});

test('准备任务失败或编辑对象变更时终止，不返回可提交模型的伪片段',async()=>{
 let valid=true,polls=0;
 const video=await waitForEditPreparation('prep',{fetchTask:async()=>({status:++polls===1?'running':'succeeded',outputs:[output]}),isCurrent:()=>valid,delay:async()=>{}});
 assert.equal(video.id,'prepared-video');assert.equal(polls,2);
 await assert.rejects(waitForEditPreparation('prep',{fetchTask:async()=>{valid=false;return {status:'succeeded',outputs:[output]};},isCurrent:()=>valid,delay:async()=>{}}),/编辑对象已变更/);
 await assert.rejects(waitForEditPreparation('prep',{fetchTask:async()=>({status:'failed',error:'真实准备失败'}),isCurrent:()=>true,delay:async()=>{}}),/真实准备失败/);
});

test('剪辑任务页包含显式原生AI编辑及四种处理，排除普通参考生成',()=>{
 assert.equal(editorTaskCategory({tool:'video',settings:{native:{taskType:'edit'}},prompt:'编辑'}),'editor');
 assert.equal(editorTaskCategory({tool:'video',settings:{native:{taskType:'reference'}},prompt:'生成'}),null);
 assert.equal(editorTaskCategory({tool:'quality',settings:{},prompt:'增强'}),'quality');
 assert.equal(editorTaskCategory({tool:'erase',settings:{},prompt:'片段字幕擦除'}),'subtitle');
 assert.equal(editorTaskCategory({tool:'erase',settings:{},prompt:'片段水印擦除'}),'watermark');
});

test('字幕/水印历史按持久元数据分类，旧任务prompt保持兼容',()=>{
 for(const category of ['subtitle','watermark'])assert.equal(editorTaskCategory({tool:'erase',prompt:'',settings:{eraseCategory:category}}),category);
 assert.equal(editorTaskCategory({tool:'erase',prompt:'字幕擦除',settings:{}}),'subtitle');
 assert.equal(editorTaskCategory({tool:'erase',prompt:'',settings:{}}),'watermark');
 assert.equal(editorTaskCategory({tool:'quality',prompt:'字幕',settings:{eraseCategory:'subtitle'}}),'quality');
});
