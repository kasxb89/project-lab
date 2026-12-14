import { testScratchRoot } from './testing/owned-task-scratch.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { mkdir, lstat, readdir, writeFile, unlink, rmdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createApp } from './app.mjs';

test('PostgreSQL app boots the private runtime and routes admin inventory and live concurrency without browser credentials', { skip: !process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_URL || !process.env.CODEX_TASK_SCRATCH }, async t => {
  const scratch=resolve(process.env.CODEX_TASK_SCRATCH);assert.equal(scratch,testScratchRoot());
  const root=await lstat(scratch);assert.equal(root.isSymbolicLink(),false);
  const dataDir=join(scratch,'channel-bridge-app-test'),receipt=join(scratch,'channel-bridge-app-test.receipt.json');
  await mkdir(dataDir,{mode:0o700});const identity=await lstat(dataDir);
  await writeFile(receipt,JSON.stringify({task_id:'ecommerce-full-link-20261210',origin:'Fresh synthetic PostgreSQL application integration test; no production or profile copy',status:'active',ephemeral_disposable:true,path:dataDir,dev:identity.dev,ino:identity.ino,uid:identity.uid,ctimeMs:identity.ctimeMs}),{flag:'wx',mode:0o600});
  const admin=new pg.Client({connectionString:process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_URL});let app,created=false;
  t.after(async()=>{
    await app?.close();if(created)await admin.query('DROP SCHEMA workbench_control_app_bridge CASCADE');await admin.end();
    const current=await lstat(dataDir);assert.equal(current.ino,identity.ino);assert.equal(current.dev,identity.dev);assert.equal(current.uid,identity.uid);assert.equal(current.isSymbolicLink(),false);
    const clean=async directory=>{for(const name of await readdir(directory)){const path=join(directory,name),entry=await lstat(path);assert.equal(entry.isSymbolicLink(),false);assert.equal(entry.uid,identity.uid);assert.equal(entry.dev,identity.dev);if(entry.isDirectory()){await clean(path);await rmdir(path);}else{assert.equal(entry.isFile(),true);await unlink(path);}}};await clean(dataDir);await rmdir(dataDir);await unlink(receipt);
  });
  await admin.connect();const info=(await admin.query('SELECT current_database() AS name,(SELECT oid FROM pg_database WHERE datname=current_database()) AS oid')).rows[0];assert(info.name.startsWith('codex_')); assert.equal(info.name, process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_NAME); assert.equal(Number(info.oid), Number(process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_OID));
  await admin.query('CREATE SCHEMA workbench_control_app_bridge');created=true;
  const url=new URL(process.env.WORKBENCH_CONTROL_APP_TEST_DATABASE_URL);url.searchParams.set('options','-c search_path=workbench_control_app_bridge');
  const hash=value=>createHash('sha256').update(value).digest('hex'),wallet={enabled:true,baseUrl:'http://127.0.0.1:4181/api/yunshu-video/wallet',key:'synthetic-service-key-with-32-characters'};
  let key='synthetic-supplier-a',tasks=2;
  const config=()=>{const channels=[{modelId:'deepseek-v4.1-flash',channelId:2,kind:'text',protocol:'openai-chat-completions',baseUrl:'https://maas.qianwenaiapi.com/compatible-mode/v1',model:'deepseek-v4.1-flash',apiKey:key},{modelId:'happywan',channelId:3,kind:'video',protocol:'happywan-videos',baseUrl:'https://video.fixture.invalid/api/v1',model:'happywan',apiKey:key},{modelId:'qwen3-tts-flash',channelId:4,kind:'audio',protocol:'qwen-tts',baseUrl:'https://voice.fixture.invalid/api/v1',model:'qwen3-tts-flash',apiKey:key},{modelId:'yunshu-internal-gpt-image-2',channelId:1,kind:'image',protocol:'toapis-images',baseUrl:'https://image.fixture.invalid/v1',model:'gpt-image-2',apiKey:key}];return{schema:1,source:'ecommerce-api',revision:hash(JSON.stringify(channels)),models:channels.map(c=>c.modelId),channels,concurrency:{schema:1,revision:hash(`workbench-concurrency:1:${tasks}:1:1`),tasks,generation:1,localMedia:1}};};
  app=await createApp({dataDir,databaseUrl:url.href,providerConfig:{workbenchControlEnabled:true,commerce:{wallet,billing:{enabled:true}}},fetchImpl:async address=>{assert.equal(new URL(address).pathname,'/api/yunshu-video/wallet/runtime-config');return Response.json(config());},ossArtifactBridge:null});
  const address=await app.listen(0),base='http://127.0.0.1:'+address.port,headers={Authorization:`Bearer ${wallet.key}`};
  let models=await fetch(base+'/api/models').then(r=>r.json());assert.deepEqual(models.images.map(m=>m.id),['toapis-image']);assert.deepEqual(models.videos.map(m=>m.id),['happywan']);assert.deepEqual(models.audios.map(m=>m.id),['qwen3-tts-flash']);assert.equal(models.audios[0].configured,true);assert.doesNotMatch(JSON.stringify(models),/synthetic|apiKey|baseUrl|fixture/);
  const old=await fetch(base+'/api/internal/workbench/concurrency',{headers}).then(r=>r.json());assert.equal(old.queue.concurrency,2);key='synthetic-supplier-b';tasks=1;
  const next=await fetch(base+'/api/internal/workbench/concurrency',{headers}).then(r=>r.json());assert.equal(next.queue.concurrency,1);assert.notEqual(next.channelRevision,old.channelRevision);assert.equal(next.channelUpdatePending,false);assert.doesNotMatch(JSON.stringify(next),/synthetic|apiKey|baseUrl/);
  assert.equal((await fetch(base+'/api/internal/workbench/tasks')).status,401);assert.equal((await fetch(base+'/api/internal/workbench/tasks',{headers:{...headers,Origin:''}})).status,403);
  const id='10000000-0000-4000-8000-000000000001';app.store.maps.creativeJobs.set(id,{id,ownerId:'owner-one',tool:'video',status:'failed',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),prompt:'private-prompt',checkpoint:{apiKey:'private'}});await app.store.persist();
  const inventory=await fetch(base+'/api/internal/workbench/tasks',{headers}).then(r=>r.json());assert.equal(inventory.items.length,1);assert.equal(inventory.items[0].id,id);assert.doesNotMatch(JSON.stringify(inventory),/private|prompt|checkpoint/);
  assert.equal(await lstat(join(dataDir,'workspace.sqlite')).catch(()=>null),null);
  await app.close();app=undefined;
  // A cancelled/unknown paid submission still owns its original provider slot.
  // A later channel edit must not replace those private query credentials.
  await writeFile(join(dataDir,'media-generation-leases.json'),JSON.stringify({version:1,leases:[{id:'20000000-0000-4000-8000-000000000001',kind:'image',identity:hash('synthetic-prior-identity'),ownerId:'owner-one'}]}),{mode:0o600});
  app=await createApp({dataDir,databaseUrl:url.href,providerConfig:{workbenchControlEnabled:true,commerce:{wallet,billing:{enabled:true}}},fetchImpl:async()=>Response.json(config()),ossArtifactBridge:null});
  const restoredAddress=await app.listen(0),restoredBase='http://127.0.0.1:'+restoredAddress.port;
  const restored=await fetch(restoredBase+'/api/internal/workbench/concurrency',{headers}).then(r=>r.json());
  assert.equal(restored.generation.unresolved,1);key='synthetic-supplier-c';
  const held=await fetch(restoredBase+'/api/internal/workbench/concurrency',{headers}).then(r=>r.json());
  assert.equal(held.channelUpdatePending,true);assert.equal(held.channelRevision,restored.channelRevision);
});
