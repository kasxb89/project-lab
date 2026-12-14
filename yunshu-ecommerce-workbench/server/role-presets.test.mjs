import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRolePresets, ROLE_PRESET_CATEGORIES } from './role-presets.mjs';
import { OwnedMap, withOwner } from './tenant-context.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
import { createApp } from './app.mjs';

const exec = promisify(execFile);
async function fixture(t, options={}) {
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-role-presets-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const presetDir=join(dataDir,'presets');await mkdir(presetDir);
  const backing={assets:new Map(),records:new Map()};let saved=0;
  const store={assets:new OwnedMap(backing.assets),records:new OwnedMap(backing.records),async persist(){saved++;if(options.failPersist)throw new Error('controlled-storage-failure');}};
  const helper=createRolePresets({store,dataDir,presetDir});
  const prepare=async (ids=['young-female'])=>{
    const file=join(presetDir,'portrait.png');
    await exec(await findFfmpeg(),['-v','error','-y','-f','lavfi','-i','color=c=beige:s=96x128','-frames:v','1','-c:v','png','-f','image2',file]);
    const bytes=await readFile(file);
    for(const id of ids)await writeFile(join(presetDir,id+'.png'),bytes);
    await writeFile(join(presetDir,'role-presets.json'),JSON.stringify({version:1,presets:ids.map(id=>({id,file:id+'.png',description:'AI 虚构参考，可直接复用。'}))}));
    return bytes;
  };
  return {helper,dataDir,presetDir,store,backing,prepare,saved:()=>saved};
}

test('八种类别清单未就绪时禁用，未知或未生成的人物不能导入',async t=>{
  const {helper,store,saved}=await fixture(t);
  const list=await helper.list();assert.equal(list.length,8);assert.deepEqual(list.map(item=>item.id),ROLE_PRESET_CATEGORIES.map(item=>item.id));
  assert(list.every(item=>item.available===false&&item.trained===false&&!item.imageUrl));
  await assert.rejects(helper.use('unknown'),{status:404,code:'ROLE_PRESET_NOT_FOUND'});
  await assert.rejects(helper.use('young-female'),{status:409,code:'ROLE_PRESET_UNAVAILABLE'});
  assert.equal(store.assets.size,0);assert.equal(store.records.size,0);assert.equal(saved(),0);
});

test('真实 PNG 导入私有文件、类别及可直接引用角色；重复点击复用，归档后可重新建立',async t=>{
  const {helper,store,dataDir,prepare,saved}=await fixture(t);const bytes=await prepare();
  const list=await helper.list();assert.equal(list[0].available,true);assert.equal(list[0].imageUrl,'/presets/young-female.png');assert.equal(list[0].width,96);assert.equal(list[0].height,128);
  const imported=await helper.use('young-female');assert.equal(imported.reused,false);assert.equal(imported.asset.kind,'person');assert.equal(imported.asset.alias,'@人物1');assert.equal(imported.asset.source,'generated');assert.equal(imported.asset.tool,'role-preset');
  assert.deepEqual(await readFile(join(dataDir,'assets',imported.asset.id)),bytes);assert.equal(imported.asset.url,'/api/assets/'+imported.asset.id+'/file');
  assert.equal(imported.role.type,'role');assert.equal(imported.role.data.category,'年轻女性');assert.equal(imported.role.data.storageMode,'local-reference');assert.equal(imported.role.data.authorized,true);assert.equal(imported.role.data.synthetic,true);assert.equal(imported.role.data.trained,false);
  assert.deepEqual(imported.role.data.imageIds,[imported.asset.id,null,null,null,null,null]);assert.equal(saved(),1);
  const reused=await helper.use('young-female');assert.equal(reused.reused,true);assert.equal(reused.role.id,imported.role.id);assert.equal(store.assets.size,1);assert.equal(saved(),1);
  imported.asset.archived=true;const renewed=await helper.use('young-female');assert.notEqual(renewed.asset.id,imported.asset.id);assert.equal(renewed.asset.alias,'@人物2');assert.equal(renewed.reused,false);assert.equal(saved(),2);
});

test('并发同类去重与不同类稳定引用，实际图片不串工作空间',async t=>{
  const {helper,prepare,backing}=await fixture(t);await prepare(['young-female','young-male']);
  const [first,duplicate,male]=await withOwner('tenant-a',()=>Promise.all([helper.use('young-female'),helper.use('young-female'),helper.use('young-male')]));
  assert.equal(first.role.id,duplicate.role.id);assert.notEqual(first.asset.alias,male.asset.alias);assert.equal(backing.assets.size,2);assert.equal(backing.records.size,2);
  const separate=await withOwner('tenant-b',()=>helper.use('young-female'));assert.notEqual(first.role.id,separate.role.id);assert.notEqual(first.asset.id,separate.asset.id);assert.equal(separate.asset.alias,'@人物1');
  assert.equal(await withOwner('tenant-a',()=>helper.use('young-female')).then(value=>value.role.id),first.role.id);assert.equal(backing.assets.size,3);
});

test('持久化失败回滚文件与索引，不留下不能用的参考记录',async t=>{
  const {helper,prepare,store,dataDir}=await fixture(t,{failPersist:true});await prepare();
  await assert.rejects(helper.use('young-female'),/controlled-storage-failure/);assert.equal(store.assets.size,0);assert.equal(store.records.size,0);assert.deepEqual(await readdir(join(dataDir,'assets')),[]);
});

test('损坏图片、路径逃逸、软链接及损坏清单均不显示可用按钮',async t=>{
  const {helper,presetDir,prepare}=await fixture(t);const bytes=await prepare();
  await writeFile(join(presetDir,'young-female.png'),bytes.subarray(0,50));assert.equal((await helper.list())[0].available,false);
  await writeFile(join(presetDir,'young-female.png'),Buffer.from(bytes).fill(0,33));assert.equal((await helper.list())[0].available,false);
  await writeFile(join(presetDir,'role-presets.json'),JSON.stringify({version:1,presets:[{id:'young-female',file:'../portrait.png'}]}));assert.equal((await helper.list())[0].available,false);
  await rm(join(presetDir,'young-female.png'));await symlink(join(presetDir,'portrait.png'),join(presetDir,'young-female.png'));await writeFile(join(presetDir,'role-presets.json'),JSON.stringify({version:1,presets:[{id:'young-female',file:'young-female.png'}]}));assert.equal((await helper.list())[0].available,false);
  await writeFile(join(presetDir,'role-presets.json'),'{broken');assert((await helper.list()).every(item=>!item.available));
});

test('人物预设 HTTP：八张真实预置图片、添加后资产文件可读取、修改类别及重启复用',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'yunshu-role-presets-http-'));let app=await createApp({dataDir,providerMode:'mock'}),address=await app.listen(0);
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  let base='http://127.0.0.1:'+address.port;
  const call=async (path,body)=>{const response=await fetch(base+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});assert.equal(response.status,body?201:200);return response.json();};
  const presets=await call('/api/role-presets');assert.equal(presets.length,8);assert(presets.every(item=>item.available&&item.width>=64&&item.height>=64));
  const imported=await call('/api/role-presets/athletic-female/use',{});assert.equal(imported.role.data.category,'运动女性');
  const media=await fetch(base+imported.asset.url);assert.equal(media.status,200);assert.equal(media.headers.get('Content-Type'),'image/png');const bytes=Buffer.from(await media.arrayBuffer());assert(bytes.length>1000);assert.deepEqual(bytes.subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
  const update=await fetch(base+'/api/records/role/'+imported.role.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:{...imported.role.data,category:'成熟女性'}})});assert.equal(update.status,200);
  await app.close();app=await createApp({dataDir,providerMode:'mock'});address=await app.listen(0);base='http://127.0.0.1:'+address.port;
  const reused=await call('/api/role-presets/athletic-female/use',{});assert.equal(reused.reused,true);assert.equal(reused.role.id,imported.role.id);assert.equal(reused.role.data.category,'成熟女性');assert.deepEqual(await readFile(join(dataDir,'assets',reused.asset.id)),bytes);
  assert.equal((await call('/api/assets')).filter(item=>item.tool==='role-preset').length,1);assert.equal((await call('/api/records/role')).length,1);
});
