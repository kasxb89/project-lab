import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareEditorProcessingInput,processedClipReplacement} from '../src/processing-editor-processing.mjs';

const source={id:'long-source',mime:'video/mp4',duration:90,width:3840,height:2160};
const clip={uid:'clip-a',id:source.id,start:50,end:54,speed:2,volume:.4};
const cropped={id:'actual-crop',mime:'video/mp4',duration:2,width:3840,height:2160};
const erasedInput={id:'actual-2k-crop',mime:'video/mp4',duration:2,width:2048,height:1152};
function workflow(overrides={}){
 const calls=[],assets=[];
 const dependencies={generate:async request=>{calls.push(['generate',request]);return {id:'local-preparation',status:'running',outputs:[]};},fetchTask:async id=>{calls.push(['poll',id]);return {id,status:'succeeded',outputs:[cropped]};},prepareVideo:async(id,options)=>{calls.push(['prepare',id,options]);return erasedInput;},isCurrent:()=>true,onAsset:asset=>assets.push(asset),delay:async()=>{},...overrides};
 return {calls,assets,dependencies};
}

test('长源中的短选片先真实裁剪速度/入出点/音量，再以裁片准备2K擦除源',async()=>{
 const f=workflow();
 const input=await prepareEditorProcessingInput({clip,asset:source,tool:'erase',settings:{processingMethod:'ai'},audio:true},f.dependencies);
 assert.equal(input.id,'actual-2k-crop');
 assert.deepEqual(f.calls[0][1].clips,[{id:source.id,start:50,end:54,speed:2,volume:.4}]);
 assert.deepEqual(f.calls[0][1].settings,{resolution:'original',ratio:'original',fps:'original',audio:true});
 assert.deepEqual(f.calls.find(call=>call[0]==='prepare'),['prepare','actual-crop',{profile:'erase'}]);
 assert.deepEqual(f.assets.map(asset=>asset.id),['actual-crop','actual-2k-crop']);
});

test('专业增强不能悄悄缩小超1080源，预检在创建裁片任务之前拒绝',async()=>{
 const f=workflow();
 await assert.rejects(prepareEditorProcessingInput({clip,asset:source,tool:'quality',settings:{processingMethod:'ai',version:'professional',resolution:'1080p'}},f.dependencies),/源画面最多/);
 assert.equal(f.calls.length,0);
 // Basic quality still accepts the actual 4K interval and does not call the erase downscaler.
 const result=await prepareEditorProcessingInput({clip,asset:source,tool:'quality',settings:{processingMethod:'basic'}},f.dependencies);
 assert.equal(result.id,'actual-crop');assert.equal(f.calls.some(call=>call[0]==='prepare'),false);
});

test('实际裁片元数据重新预检，未知源元数据不能绕过专业增强输入上限',async()=>{
 const f=workflow();
 await assert.rejects(prepareEditorProcessingInput({clip,asset:{...source,width:undefined,height:undefined},tool:'quality',settings:{processingMethod:'ai'}},f.dependencies),/源画面最多/);
 assert.equal(f.calls.filter(call=>call[0]==='generate').length,1);
});

test('所选片段切换或编辑时，迟到裁片和准备响应不能继续后续处理',async()=>{
 let current=true;const f=workflow({fetchTask:async()=>{current=false;return {status:'succeeded',outputs:[cropped]};},isCurrent:()=>current});
 await assert.rejects(prepareEditorProcessingInput({clip,asset:source,tool:'erase',settings:{}},f.dependencies),/所选片段已变更/);
 assert.equal(f.calls.some(call=>call[0]==='prepare'),false);
 current=true;const g=workflow({prepareVideo:async()=>{current=false;return erasedInput;},isCurrent:()=>current});
 await assert.rejects(prepareEditorProcessingInput({clip,asset:source,tool:'erase',settings:{}},g.dependencies),/所选片段已变更/);
});

test('时长限制按变速后的选片计算，替换以实际结果从0开始且不会二次变速/增益',async()=>{
 const f=workflow();
 await assert.rejects(prepareEditorProcessingInput({clip:{...clip,start:0,end:20,speed:.5},asset:source,tool:'erase',settings:{}},f.dependencies),/30 秒以内的所选片段/);
 assert.equal(f.calls.length,0);
 const output={id:'processed-video',mime:'video/mp4',duration:2.04};
 assert.deepEqual(processedClipReplacement(clip,output),{uid:'clip-a',id:'processed-video',start:0,end:2.04,speed:1,volume:1});
 assert.throws(()=>processedClipReplacement(clip,{...output,duration:0}),/真实时长/);
});
