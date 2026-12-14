import test from 'node:test';
import assert from 'node:assert/strict';
import {createDirectorFullChainFixture} from './director-full-chain-fixture.mjs';
import {DIRECTOR_RUNTIME_SKILL} from './director-runtime-skill.mjs';

test('H3 media model context survives the real material-to-director boundary without native generation preflight', {timeout: 60_000}, async t => {
  const f = await createDirectorFullChainFixture();
  t.after(() => f.close());
  const image = await f.upload({path:f.referenceImagePath,mime:'image/png',kind:'product'});
  const video = await f.upload({path:f.referenceVideoPath,mime:'video/mp4',kind:'reference'});
  const input = {
    tool:'director',prompt:'为商品图片和参考视频写4秒中文导演稿，成片静音。',skill:'促销转化',
    assetIds:[image.id,video.id],assetRoles:{[image.id]:'product',[video.id]:'reference'},
    settings:{modelId:'ycapi-minimax-h3',duration:4,ratio:'16:9',resolution:'768p',audio:false,language:'中文'},
  };
  const quote = await f.api('/creative/quote',{body:input});
  assert.equal(f.state.textPosts.length,0);
  assert.equal(f.state.estimates.length,0);
  assert.equal(f.state.uploads.length,0,'planning must not upload references to the video provider');
  const task = await f.waitJob((await f.api('/creative/jobs',{body:{...input,quoteFingerprint:quote.fingerprint},expected:202})).id);
  assert.equal(task.status,'succeeded',task.error);
  assert.equal(task.settings.modelId,'ycapi-minimax-h3');
  assert.equal(task.settings.duration,4);
  assert.equal(task.settings.audio,false);
  assert.equal(task.metadata.directorSkill.source.bodySha256,DIRECTOR_RUNTIME_SKILL.bodySha256);
  const prepared=task.metadata.directorInput||task.metadata;
  assert.equal(prepared.images,1);assert.equal(prepared.videos,1);assert.equal(prepared.audioTranscribed,true);
  assert(f.state.textPosts.find(post=>post.kind==='director').body.messages[0].content.includes(DIRECTOR_RUNTIME_SKILL.body));
  assert.equal(f.state.generations.length,0);
  assert.equal(f.state.estimates.length,0);
  assert.equal(f.state.uploads.length,0);
});
