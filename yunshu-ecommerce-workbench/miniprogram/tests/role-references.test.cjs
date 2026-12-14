const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use check.mjs');
const {addRoleBinding,validateRoleBindings,retainedRoleBindings}=require(path.join(build,'lib/role-references.js'));
const {blankClone,normalizeClone,cloneInput}=require(path.join(build,'lib/clone.js'));
const {blankDirector,directorBinding,directorInput,changeDirector,normalizeDirector}=require(path.join(build,'lib/director.js'));
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const image={id:id(1),kind:'person',name:'角色正面',mime:'image/png',url:'/api/assets/'+id(1)+'/file',size:200,createdAt:''},audio={...image,id:id(2),kind:'audio',mime:'audio/wav',duration:10},video={...image,id:id(3),kind:'reference',mime:'video/mp4',duration:10};
const role={id:id(10),type:'role',title:'演员',archived:false,data:{authorized:true,imageIds:[id(1),null,null,null,null,null],audioId:id(2)}};
test('角色引用只带完整图片和真实身份，不将参考录音悄悄加入模型素材',()=>{
 const next=addRoleBinding({...blankClone(),assetIds:[id(3)]},role.id,[role],[image,audio,video],15);
 assert.deepEqual(next.assetIds,[id(3),id(1)]);assert.deepEqual(next.roleIds,[role.id]);assert.equal(next.assetRoles[id(1)],'person');validateRoleBindings(next.roleIds,next.assetIds,next.assetRoles,[role],[image,audio,video]);
 assert.throws(()=>validateRoleBindings(next.roleIds,next.assetIds,next.assetRoles,[{...role,data:{...role.data,authorized:false}}],[image,audio,video]),/授权/);
 assert.throws(()=>validateRoleBindings(next.roleIds,[id(3)],{},[role],[image,audio,video]),/不完整/);assert.throws(()=>addRoleBinding(blankClone(),role.id,[role],[image,{...audio,archived:true}],15),/录音/);
 assert.deepEqual(retainedRoleBindings([role.id],[],[role]),[]);assert.deepEqual(retainedRoleBindings([role.id],[id(1)],[role]),[role.id]);
});
test('角色身份完整进入复刻/编导请求，持久化不会丢失，身份改变使旧导演稿失效',()=>{
 const clone=addRoleBinding({...blankClone(),modelId:'model',duration:10,assetIds:[id(3)]},role.id,[role],[image,audio,video],15),model={id:'model',kind:'video',executionMode:'live',capabilities:{ratios:['9:16'],resolutions:['480p'],durations:[10],maxImages:9,maxVideos:3,maxAudio:3}};
 assert.deepEqual(cloneInput(normalizeClone(clone),model,[image,audio,video]).roleIds,[role.id]);
 const base=blankDirector(),director=addRoleBinding(base,role.id,[role],[image,audio],50);assert.deepEqual(directorInput(normalizeDirector(director),[image,audio]).roleIds,[role.id]);assert.notEqual(directorBinding(base),directorBinding(director));const changed=changeDirector({...director,plan:{title:'旧稿'},binding:directorBinding(director)},{roleIds:[]});assert.equal(changed.plan,null);
 assert.throws(()=>normalizeClone({...clone,roleIds:['bad']}),/绑定/);assert.throws(()=>normalizeDirector({...director,roleIds:Array(11).fill(role.id)}),/绑定/);
});
