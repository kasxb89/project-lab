import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMediaFile } from '../src/media.ts';
import { assetTool, assetSource, toolOptions } from '../src/asset-tools.ts';

test('资产上传前校验支持GIF/AVIF/OGG/AAC且拒绝伪扩展名和超限文件',()=>{
  for(const [kind,name,mime] of [['product','photo.gif','image/gif'],['person','photo.avif','image/avif'],['audio','voice.ogg','audio/ogg'],['audio','voice.aac','audio/aac'],['audio','recording.webm','audio/webm']]) {
    assert.doesNotThrow(()=>validateMediaFile(kind,new File([new Uint8Array([1,2,3])],name,{type:mime})));
  }
  assert.throws(()=>validateMediaFile('product',new File(['<svg/>'],'photo.svg',{type:'image/svg+xml'})),/格式不支持/);
  assert.throws(()=>validateMediaFile('audio',new File(['x'],'fake.wav',{type:'image/png'})),/格式不支持/);
  assert.throws(()=>validateMediaFile('product',{name:'photo.png',type:'image/png',size:20*1024*1024+1}),/20 MB/);
});

test('生成结果筛选取真实工具来源，基础/神经本地处理均识别为本地来源',()=>{
  assert.equal(assetTool({tool:'image'}),'image');assert.equal(assetTool({tool:'image',processing:{tool:'quality',method:'onnx-local'}}),'quality');
  assert.equal(assetSource({source:'generated',processing:{method:'onnx-local'}}),'local');assert.equal(assetSource({source:'generated',processing:{method:'ffmpeg-local'}}),'local');
  assert.equal(assetSource({source:'generated'}),'generated');assert.equal(assetSource({source:'upload'}),'upload');
  const values=toolOptions.map(([value])=>value);assert(values.includes('frames'));assert(values.includes('speech'));assert(values.includes('voice-convert'));
});
