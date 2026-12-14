import test from 'node:test';
import assert from 'node:assert/strict';
import { swapVideoFrameOrder, videoMaterialGroups, videoMaterialSlots } from '../src/video-material-slots.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';

test('ordinary video slots retain reference/background images and videos in image slot',()=>{
 const assets=[{id:'product',mime:'image/png'},{id:'scene',mime:'image/jpeg'},{id:'ref',mime:'image/png'},{id:'clip',mime:'video/mp4'},{id:'person',mime:'image/png'},{id:'voice',mime:'audio/wav'}];
 const groups=videoMaterialGroups(assets,{product:'product',scene:'background',ref:'reference',clip:'reference',person:'person',voice:'audio'});
 assert.deepEqual(groups.product.map(asset=>asset.id),['product','scene','ref','clip']);
 assert.deepEqual(groups.person.map(asset=>asset.id),['person']);
 assert.deepEqual(groups.audio.map(asset=>asset.id),['voice']);
 assert.equal(Object.values(groups).flat().length,assets.length);
});

test('model-dependent slots only offer supported media and separate reference videos from images',()=>{
 const none=videoMaterialSlots([],{},undefined);assert.deepEqual(none,[]);
 const imagesOnly=videoMaterialSlots([],{}, {maxImages:1,maxVideos:0,maxAudio:0});assert.deepEqual(imagesOnly.map(slot=>slot.purpose),['product','person']);
 const multi=videoMaterialSlots([],{}, {maxImages:9,maxVideos:3,maxAudio:3});assert.deepEqual(multi.map(slot=>slot.purpose),['product','person','reference','audio']);
 const source=[{id:'clip',mime:'video/mp4'},{id:'cup',mime:'image/png'}],groups=videoMaterialGroups(source,{clip:'reference',cup:'product'},true);assert.deepEqual(groups.product,[source[1]]);assert.deepEqual(groups.reference,[source[0]]);
 const retained=videoMaterialSlots(source,{clip:'reference',cup:'product'},{maxImages:1,maxVideos:0,maxAudio:0});assert.equal(retained.find(slot=>slot.purpose==='reference').limit,0,'unsupported old references remain removable');
});
test('slot placement updates from actual purpose without modifying the selection',()=>{
 const assets=[{id:'a',mime:'image/png'},{id:'b',mime:'image/png'}],roles={a:'person',b:'product'};
 const groups=videoMaterialGroups(assets,roles);
 assert.deepEqual(groups.person,[assets[0]]);assert.deepEqual(groups.product,[assets[1]]);
 assert.deepEqual(assets.map(asset=>asset.id),['a','b']);assert.deepEqual(roles,{a:'person',b:'product'});
 assert.deepEqual(videoMaterialGroups([],{}),{product:[],person:[],audio:[]});
});
test('YCAPI modes change limits, required slots and URL tool inputs immediately',()=>{
 const catalog=createYcapiCatalog(),h3=catalog.get('ycapi-minimax-h3'),first={providerParams:{mode:'first-frame'}};
 const empty=videoMaterialSlots([],{},h3.capabilities,{model:h3,settings:first});
 assert.deepEqual(empty.map(slot=>slot.type),['image','image']);assert.equal(empty[0].min,1);assert.equal(empty[0].limit,1);assert.equal(empty[0].label,'首帧图片');
 const selected=videoMaterialSlots([{id:'i',mime:'image/png'}],{},h3.capabilities,{model:h3,settings:first});assert.ok(selected.every(slot=>slot.atCapacity));
 const text=videoMaterialSlots([],{},h3.capabilities,{model:h3,settings:{providerParams:{mode:'text-to-video'}}});assert.deepEqual(text,[]);
 const retained=videoMaterialSlots([{id:'old',mime:'video/mp4'}],{},h3.capabilities,{model:h3,settings:first});assert.equal(retained.find(slot=>slot.type==='video').limit,0);
 const tool=catalog.get('ycapi-aliyun-video-superres'),slots=videoMaterialSlots([],{},tool.capabilities,{model:tool,settings:{}});assert.equal(slots.length,1);assert.equal(slots[0].requirementKey,'url');assert.equal(slots[0].label,'源视频');assert.equal(slots[0].min,1);
});
test('swapping frame order only reorders the two actual images and preserves all selected IDs',()=>{
 const assets=[{id:'video',mime:'video/mp4'},{id:'first',mime:'image/jpeg'},{id:'audio',mime:'audio/wav'},{id:'last',mime:'image/png'}];
 assert.deepEqual(swapVideoFrameOrder(assets),['video','last','audio','first']);assert.deepEqual(assets.map(asset=>asset.id),['video','first','audio','last']);
 assert.deepEqual(swapVideoFrameOrder(assets.slice(0,2)),['video','first']);
});
