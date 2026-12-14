import test from 'node:test';
import assert from 'node:assert/strict';
import { VIDEO_NAVIGATION } from '../shared/workspace-navigation.mjs';
import { directorSkillIdentity, buildDirectorSystemPrompt, reviewDirectorPlan } from './director-skills.mjs';
import { DIRECTOR_SCENE_PROFILES } from './director-scene-profiles.mjs';
import { validateVideoDirectorPlan } from './video-director-plan.mjs';

test('all 18 navigation choices select distinct authored scene rules, including Chinese aliases',()=>{
  const hashes=new Set();
  for(const selected of VIDEO_NAVIGATION){
    const byId=directorSkillIdentity(selected.id),byName=directorSkillIdentity(selected.name);
    assert.equal(byId.sceneId,selected.id);assert.equal(byId.name,selected.name);assert.deepEqual(byId,byName);
    assert.match(byId.sceneSource.sha256,/^[a-f0-9]{64}$/);hashes.add(byId.hash);
    const prompt=buildDirectorSystemPrompt({skill:selected.id,settings:{duration:25,ratio:'9:16',audio:true}});
    assert(prompt.includes(DIRECTOR_SCENE_PROFILES[selected.id].rules[0]));
    assert(!prompt.includes('## 压力样例'));assert(!prompt.includes('350mL陶瓷杯'));
    for(const other of VIDEO_NAVIGATION.filter(item=>item.id!==selected.id))assert(!prompt.includes(DIRECTOR_SCENE_PROFILES[other.id].rules[0]));
  }
  assert.equal(hashes.size,18);
});

test('new scene beats satisfy the existing director JSON validator without changing media bindings',()=>{
  for(const [id,profile] of Object.entries(DIRECTOR_SCENE_PROFILES)){
    const scenes=profile.beats.map((beat,index)=>({start:index*25/profile.beats.length,end:(index+1)*25/profile.beats.length,title:'当前动作',description:'人物在桌前完成当前动作并保持物件位置。',camera:'中景固定机位',prompt:'A medium static shot shows one clear action at the desk, preserving the subject position and object continuity.',speaker:'',dialogue:'',assetIds:[],subjectIds:[],sound:'',music:'',beat,purpose:'推进当前行动并保留动作终点',continuityIn:'人物坐在桌前，物件放在右手旁',continuityOut:'人物坐在桌前，物件仍在右手旁'}));
    const plan={title:'场景契约检验',summary:'检查现有导演稿契约',visualStyle:'写实自然光',continuity:'人物与桌面保持一致',constraints:'仅文字规划，不调用媒体',audioDirections:'保留环境声空间',audioAssetIds:[],subjects:[],scenes,notes:[]};
    assert.doesNotThrow(()=>validateVideoDirectorPlan(plan,{assets:[],duration:25}),id);
  }
});

test('conversion reviews request a next step, while seeding, signature and lifestyle can end in action',()=>{
  const plan={scenes:[{id:'one',duration:25,description:'继续写手账',purpose:'生活继续',continuityIn:'坐在桌前',continuityOut:'坐在桌前',beat:'resolution',dialogue:'',speaker:''}]};
  for(const skill of ['ecommerce-scene-seeding','local-store-signature-experience','advertising-lifestyle','short-drama-emotional'])assert(!reviewDirectorPlan(plan,{skill}).issues.some(i=>/CTA|INVITATION/.test(i.code)),skill);
  for(const skill of ['ecommerce-promotion-conversion','local-store-group-buy-conversion'])assert(reviewDirectorPlan(plan,{skill}).issues.some(i=>i.code==='CTA_NOT_EXPLICIT'),skill);
  assert.equal(directorSkillIdentity('unknown-client-direction').id,'product-ad');
});

test('reference images keep the existing UUID contract and role/identity distinction',()=>{
  const prompt=buildDirectorSystemPrompt({skill:'short-drama-dialogue',settings:{duration:25,ratio:'9:16',audio:true},assets:[{id:'reference-id',mime:'image/jpeg',role:'person'}]});
  for(const expected of ['人物图不自动成为场景图','图像补充身份','不能备注说未确认','assetIds必须使用真实UUID','只生成供用户确认的导演稿'])assert(prompt.includes(expected),expected);
  assert(!prompt.includes('subjects必须为[]'));
});
