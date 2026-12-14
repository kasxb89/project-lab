import test from 'node:test';
import assert from 'node:assert/strict';
import { partialDirectorPlan } from '../src/director-stream.mjs';
import { directorReferenceLabels } from '../src/director-reference-labels.mjs';
import { mergeCreativeTaskSnapshot } from '../src/creative-task-events.mjs';

test('every UTF-16 JSON prefix renders only actually received fields, including escapes',()=>{
 const source={title:'门店"实录',summary:'真实房间\n光线',subjects:[{id:'room',title:'理疗室',description:'无人物',assetIds:['image1']}],scenes:[{start:0,end:10,title:'进入房间',description:'镜头缓慢推进，保持房间原样。',camera:'固定机位',dialogue:'',assetIds:['image1']}]};
 const text=JSON.stringify(source);
 for(let end=1;end<=text.length;end++){
  const partial=partialDirectorPlan(text.slice(0,end));
  if(partial?.title)assert(source.title.startsWith(partial.title));
  if(partial?.summary)assert(source.summary.startsWith(partial.summary));
  if(partial?.scenes?.[0]?.description)assert(source.scenes[0].description.startsWith(partial.scenes[0].description));
 }
 const final=partialDirectorPlan(text);assert.equal(final.title,source.title);assert.equal(final.scenes[0].description,source.scenes[0].description);assert.equal(final.scenes[0].end,10);
 assert.equal(partialDirectorPlan('{"title":"\\u95e8\\u5e97').title,'门店');
 assert.equal(partialDirectorPlan('{"title":"\\u95e8\\u5e').title,'门');
});

test('partial presentation rejects malformed/huge input and never exposes arbitrary structure',()=>{
 for(const value of [null,'[1,2]','not JSON','{"title":"a"} garbage','{"title":"\\q"}','{"title":"'+ 'a'.repeat(100001)])assert.equal(partialDirectorPlan(value),undefined);
 const partial=partialDirectorPlan('{"__proto__":{"polluted":true},"title":"普通稿","secrets":"不会渲染","scenes":[{"title":"一镜","unknown":"不会渲染"}]}');
 assert.equal(partial.title,'普通稿');assert.equal(partial.secrets,undefined);assert.equal(partial.scenes[0].unknown,undefined);assert.equal({}.polluted,undefined);
});

test('labels follow immutable input IDs and saved subjects, never infer people from alias/category',()=>{
 const assets=[{id:'room',kind:'person',mime:'image/png',alias:'@人物1'},{id:'owner',kind:'person',mime:'image/png',alias:'@人物2'},{id:'audio',mime:'audio/wav'},{id:'video',mime:'video/mp4'}];
 const before=structuredClone(assets),plan={subjects:[{title:'独立理疗室',assetIds:['room']},{title:'店内男士',assetIds:['owner']}]};
 assert.deepEqual([...directorReferenceLabels(plan,assets,['room','owner','audio','video'])],[['room','独立理疗室 · @图片1'],['owner','店内男士 · @图片2'],['audio','@音频1'],['video','@视频1']]);
 assert.equal(directorReferenceLabels(undefined,assets,['room']).get('room'),'@图片1');assert.deepEqual(assets,before);
 assert.equal(directorReferenceLabels({subjects:[{title:'人物A',assetIds:['room']},{title:'房间',assetIds:['room']}]},assets,['room']).get('room'),'@图片1','多个主体共享图片时不能任选一个名称');
});

test('late polling cannot erase live content or roll a completed task back to running',()=>{
 const current={id:'t',status:'running',partialText:'第一段和第二段',updatedAt:'2026-10-28T01:00:01Z'};
 assert.equal(mergeCreativeTaskSnapshot(current,{...current,partialText:'第一段'}),current);
 assert.equal(mergeCreativeTaskSnapshot({...current,status:'succeeded'},{...current,partialText:'第三段'}).status,'succeeded');
 assert.equal(mergeCreativeTaskSnapshot(current,{...current,updatedAt:'2026-10-28T01:00:00Z'}),current);
 assert.equal(mergeCreativeTaskSnapshot(current,{...current,status:'succeeded',text:'完整稿'}).text,'完整稿');
});
