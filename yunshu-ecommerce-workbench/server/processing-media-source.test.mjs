import test from 'node:test';
import assert from 'node:assert/strict';
import {processingPlaybackUrl} from '../src/processing-media-source.mjs';
const id='85168d72-9e27-44a6-a2f8-18ca56dea667',asset={id,mime:'audio/wav',url:'/api/assets/'+id+'/file'};
test('Processing混音素材仅派生owned同源local字节路由，不修改原始资产/模型/下载url',()=>{
 const before=structuredClone(asset);assert.equal(processingPlaybackUrl(asset),asset.url+'?playback=local');assert.deepEqual(asset,before);
 assert.equal(processingPlaybackUrl({...asset,mime:'video/mp4',url:'http://127.0.0.1:5173'+asset.url},{origin:'http://127.0.0.1:5173'}),asset.url+'?playback=local');
});
test('不把外部地址、任意本地路径、其他assetID或图片作为混音local来源',()=>{
 for(const patch of [{url:'https://example.com'+asset.url},{url:'/etc/file.wav'},{url:'/api/assets/6a181b7f-96fa-4d01-831d-3c9c9979ffcd/file'},{id:'../secrets'},{mime:'image/png'},{url:asset.url+'#fragment'}])assert.equal(processingPlaybackUrl({...asset,...patch}),'');
});
