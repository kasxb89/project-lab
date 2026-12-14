const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const {SessionStore}=require(path.join(build,'lib/session.js')),{HttpClient}=require(path.join(build,'lib/http.js')),{WorkspaceApi}=require(path.join(build,'lib/workspace.js'));
const {directorRepairInfo,directorRepairSaved}=require(path.join(build,'lib/director-recovery.js'));
const {cloneWorkbenchDraft}=require(path.join(build,'pages/clone/workbench-draft.js'));
const {blankClone}=require(path.join(build,'lib/clone.js'));
const {newWorkProject,validateWorkInputs,bindWorkRole}=require(path.join(build,'lib/workbench.js'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
test('辅助绑定API使用既有鉴权与owner，严格原ID路径、原hash及遗漏图，不执行报价或生成',async()=>{
  const memory=new Map(),calls=[],platform={getStorageSync:k=>memory.get(k),setStorageSync:(k,v)=>memory.set(k,v),removeStorageSync:k=>memory.delete(k),request:options=>{calls.push(options);options.success({statusCode:200,data:{id:id(1)}});}};
  const sessions=new SessionStore(platform,'https://video.example.test');sessions.save({token:'ysmp_'+'a'.repeat(43),ownerId:'user_a',expiresAt:new Date(Date.now()+86400000).toISOString()});
  const api=new WorkspaceApi(platform,new HttpClient(platform,'https://video.example.test',sessions),sessions,'https://video.example.test');
  const input={fingerprint:'a'.repeat(64),sceneId:'original-scene',assetIds:[id(2)]};await api.directorReferences(id(1),input);
  assert.equal(calls.length,1);assert.equal(calls[0].method,'POST');assert.equal(calls[0].url,'https://video.example.test/api/creative/jobs/'+id(1)+'/director-references');assert.deepEqual(calls[0].data,input);
  assert.equal(calls[0].header.Authorization,'Bearer ysmp_'+'a'.repeat(43));assert.equal(calls[0].header['X-Workspace-Owner'],'user_a');
  for(const invalid of [{...input,fingerprint:''},{...input,assetIds:[id(2),id(2)]},{...input,assetIds:['foreign']},{...input,sceneId:''}])assert.throws(()=>api.directorReferences(id(1),invalid));
  sessions.clear();await assert.rejects(api.directorReferences(id(1),input),error=>error.status===401);assert.equal(calls.length,1);
});
test('普通中性图只有明确替换用途才转入工作台，角色显式绑定不改图片kind/alias',()=>{
  const video={id:id(1),kind:'reference',name:'原视频',mime:'video/mp4',duration:25},image={id:id(2),kind:'image',name:'衣服与环境',mime:'image/png',alias:'@图片7'};
  const assets=[video,image],before=structuredClone(assets),draft={...blankClone(),assetIds:[video.id,image.id],assetRoles:{[video.id]:'reference',[image.id]:'background'}};
  const info={mode:'live',configured:true,imageModel:'image-test',videoModel:'video-test'},work=cloneWorkbenchDraft(draft,assets,info);
  assert.equal(work.assetRoles[image.id],'background');validateWorkInputs(work,assets);assert.deepEqual(assets,before);
  assert.throws(()=>cloneWorkbenchDraft({...draft,assetRoles:{[image.id]:'reference'}},assets,info),/用途/);
  assert.throws(()=>validateWorkInputs({...work,assetRoles:{[image.id]:'reference'}},assets),/用途/);
  const role={id:id(3),title:'明确授权人物',archived:false,data:{authorized:true,imageIds:[image.id]}};
  const bound=bindWorkRole(newWorkProject(info),role,assets);assert.equal(bound.assetRoles[image.id],'person');assert.deepEqual(assets,before);
});
test('恢复DTO必须完整匹配原任务和原稿范围；saved回执必须无模型请求',()=>{
  const info={fingerprint:'a'.repeat(64),missingAssetIds:[id(2)],scenes:[{id:'s',title:'原镜头',start:0,end:25}]};
  const task={id:id(1),tool:'director',mode:'live',status:'failed',assetIds:[id(2)],settings:{duration:25},recovery:{available:true,requiresNewSubmissions:false,directorReferenceRepair:info}};
  assert.deepEqual(directorRepairInfo(task),info);
  assert.equal(directorRepairInfo({...task,settings:{duration:15}}),undefined);
  assert.equal(directorRepairInfo({...task,recovery:{...task.recovery,requiresNewSubmissions:true}}),undefined);
  const expected={fingerprint:info.fingerprint,sceneId:'s',assetIds:[id(2)]},saved={...task,directorReferenceRepair:{version:1,...expected,purpose:'supporting-reference',modelRequests:0}};
  assert.equal(directorRepairSaved(saved,expected),true);assert.equal(directorRepairSaved({...saved,directorReferenceRepair:{...saved.directorReferenceRepair,modelRequests:1}},expected),false);
});
