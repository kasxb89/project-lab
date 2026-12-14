import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadUnifiedLocalRuntime } from './unified-local-runtime.mjs';
import { createWechatLocalRuntime } from '../scripts/start-wechat-local.mjs';

const identity="AUTH_SECRET='controlled-unified-secret-at-least-32-characters'\nWECHAT_MINIPROGRAM_APP_ID='wx0123456789abcdef'\nWECHAT_MINIPROGRAM_APP_SECRET='0123456789abcdef0123456789abcdef'\nPAYMENT_BRIDGE_KEY='excluded-payment'\nREDEEM_CODES='invalid'\nIMAGE_API_KEY='excluded-model'\n";
const manifest=()=>({version:1,enabled:true,canonicalOwnerId:'local',identityFile:'.env.wechat.local',webLogin:{id:'00000000-0000-4000-8000-000000000001',codeHash:'a'.repeat(64),expiresAtMs:Date.now()+60000}});
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'yunshu-unified-config-'));t.after(()=>rm(root,{recursive:true,force:true}));const directory=join(root,'.data/unified-backend');await mkdir(directory,{recursive:true,mode:0o700});const runtime=join(directory,'runtime.json'),privateIdentity=join(root,'.env.wechat.local');await writeFile(runtime,JSON.stringify(manifest()),{mode:0o600});await writeFile(privateIdentity,identity,{mode:0o600});return{root,runtime,privateIdentity,load:extra=>loadUnifiedLocalRuntime({root,host:'127.0.0.1',port:4174,dataDir:join(root,'.data'),environment:{},...extra})};}

test('private unified runtime forces one authenticated local owner and narrowly imports Mini Program identity',async t=>{
 const f=await fixture(t),runtime=await f.load({environment:{AUTH_REQUIRED:'0',AUTH_SECRET:'must-not-win',WORKSPACE_TOKENS:'unsafe',PAYMENT_BRIDGE_KEY:'excluded'}});
 assert.equal(runtime.enabled,true);assert.equal(runtime.identityRequired,true);assert.deepEqual(runtime.sessionConfig,{tokens:[]});assert.equal(runtime.identityConfig.secret,'controlled-unified-secret-at-least-32-characters');assert.deepEqual(runtime.identityConfig.wechat,{appId:'wx0123456789abcdef',appSecret:'0123456789abcdef0123456789abcdef'});assert.deepEqual(runtime.identityConfig.localTestAccess,{...JSON.parse(await readFile(f.runtime,'utf8')).webLogin,ownerId:'local'});
 assert.deepEqual(Object.keys(runtime.identityConfig).sort(),['localTestAccess','secret','wechat']);assert.equal(runtime.providerConfig,undefined);assert.equal(Object.isFrozen(runtime.identityConfig.localTestAccess),true);assert.equal(Object.isFrozen(runtime.sessionConfig.tokens),true);
});
test('missing/disabled remains legacy, LAN explicitly stays isolated without even reading unified credentials',async t=>{
 const f=await fixture(t);assert.equal(await f.load({environment:{LAN_OPEN_ACCESS:'1'},openImpl:()=>assert.fail('LAN must not read unified files')}),null);
 await writeFile(f.runtime,JSON.stringify({version:1,enabled:false}),{mode:0o600});assert.equal(await f.load(),null);await rm(f.runtime);assert.equal(await f.load(),null);
});
test('enabled capability refuses wrong deployment roots, listeners, malformed schema and traversal',async t=>{
 const f=await fixture(t);
 for(const patch of [{host:'0.0.0.0'},{host:'192.168.1.1'},{port:4175},{dataDir:join(f.root,'.data/other')}])await assert.rejects(f.load(patch),/统一测试后台/);
 for(const patch of [{version:2},{canonicalOwnerId:'user_other'},{identityFile:'../.env'},{identityFile:'/tmp/identity'},{extra:true},{webLogin:{...manifest().webLogin,codeHash:'bad'}},{webLogin:{...manifest().webLogin,expiresAtMs:NaN}}]){await writeFile(f.runtime,JSON.stringify({...manifest(),...patch}));await assert.rejects(f.load(),/统一测试后台/);}
});
test('runtime and identity both require bounded regular current-user 0600 files, without symlink following or secret errors',async t=>{
 const f=await fixture(t);
 for(const path of [f.runtime,f.privateIdentity]){await chmod(path,0o644);await assert.rejects(f.load(),/统一测试后台/);await chmod(path,0o600);}
 await writeFile(f.privateIdentity,'controlled-never-echo');await assert.rejects(f.load(),error=>/统一测试后台/.test(error.message)&&!error.message.includes('controlled-never-echo'));
 await writeFile(f.privateIdentity,identity);const linked=f.privateIdentity+'.real';await writeFile(linked,identity,{mode:0o600});await rm(f.privateIdentity);await symlink(linked,f.privateIdentity);await assert.rejects(f.load(),/统一测试后台/);await rm(f.privateIdentity);await writeFile(f.privateIdentity,identity,{mode:0o600});
 await writeFile(f.runtime,'x'.repeat(16385));await assert.rejects(f.load(),/统一测试后台/);
});
test('unified Mini Program startup creates only the proxy, never a Store/app or legacy credential reader',async()=>{
 const events=[],server={once(){return this;},removeListener(){},listen(port,host,done){events.push(['listen',port,host]);done();},address(){return{port:4183};},close(done){events.push(['close']);done();},closeAllConnections(){events.push(['disconnect']);}};
 const runtime=await createWechatLocalRuntime({root:'/controlled',environment:{LAN_OPEN_ACCESS:'1'},loadUnifiedImpl:async options=>{assert.equal(options.port,4174);assert.equal(options.dataDir,'/controlled/.data');assert.notEqual(options.environment.LAN_OPEN_ACCESS,'1','4183 must not bypass unified mode through an inherited LAN flag');return{enabled:true};},lstatImpl:()=>assert.fail('valid unified mode does not consult a retired database'),readLegacyOptionsImpl:()=>assert.fail('must not read private legacy files'),createAppImpl:()=>assert.fail('must not instantiate Store'),createProxyImpl:()=>{events.push(['proxy']);return server;}});
 assert.equal(runtime.mode,'unified-proxy');await runtime.listen(4183,'127.0.0.1');await runtime.close();assert.deepEqual(events,[['proxy'],['listen',4183,'127.0.0.1'],['close'],['disconnect']]);
});
test('invalid unified configuration never falls back to a second writer; absent configuration retains explicit legacy options',async()=>{
 await assert.rejects(createWechatLocalRuntime({root:'/controlled',loadUnifiedImpl:async()=>{throw Error('invalid-private-runtime');},readLegacyOptionsImpl:()=>assert.fail('must fail closed'),createAppImpl:()=>assert.fail('must not create Store')}),/invalid-private-runtime/);
 const options={dataDir:'/controlled/.data/wechat-local',providerMode:'mock'},app={listen(){},close(){}};let created=0;
 const legacy=await createWechatLocalRuntime({root:'/controlled',environment:{},loadUnifiedImpl:async()=>null,lstatImpl:async()=>{throw Object.assign(Error('absent'),{code:'ENOENT'});},readLegacyOptionsImpl:async()=>options,createAppImpl:async value=>{assert.equal(value,options);created++;return app;},createProxyImpl:()=>assert.fail('legacy is explicit only when no switch')});assert.equal(legacy.mode,'legacy-isolated');assert.equal(legacy.options,options);assert.equal(created,1);assert.equal(legacy.close,app.close);
});
test('retired Mini Program database cannot restart a separate wallet after the runtime switch disappears',async()=>{
 for(const unavailable of [false,true])await assert.rejects(createWechatLocalRuntime({root:'/controlled',environment:{},loadUnifiedImpl:async()=>null,lstatImpl:async path=>{assert.equal(path,'/controlled/.data/wechat-local/unified-retired.json');if(unavailable)throw Object.assign(Error('private-path-must-not-echo'),{code:'EACCES'});return{};},readLegacyOptionsImpl:()=>assert.fail('must not load legacy identity'),createAppImpl:()=>assert.fail('must not reopen retired Store')}),error=>/不能.*独立钱包/.test(error.message)&&!error.message.includes('private-path-must-not-echo'));
});

test('production rejects an enabled local test-login manifest instead of opening a test account', async t => {
  const f=await fixture(t);
  await assert.rejects(f.load({environment:{NODE_ENV:'production'}}),/生产环境禁止本地测试登录/);
});
