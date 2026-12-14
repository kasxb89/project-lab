import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createApp} from './app.mjs';
import {findFfmpeg} from './providers/media-files.mjs';
const run=promisify(execFile);
async function fixture(t){
  const directory=await mkdtemp(join(tmpdir(),'yunshu-audio-http-'));
  const alice='audio-inspect-alice-secret-test-only',bob='audio-inspect-bob-secret-test-only';
  const options={dataDir:directory,providerMode:'mock',stepMs:0,providerConfig:{},sessionConfig:{tokens:[{ownerId:'alice',token:alice},{ownerId:'bob',token:bob}],secret:'audio-inspection-test-secret-at-least-32-characters'},fetchImpl:async()=>assert.fail('Audio inspection must not request external services')};
  let app,base;
  const start=async()=>{app=await createApp(options);base='http://127.0.0.1:'+(await app.listen(0)).port;};await start();
  t.after(async()=>{await app?.close();await rm(directory,{recursive:true,force:true});});
  const headers=token=>token?{Authorization:'Bearer '+token}:{};
  const call=async(route,{token=alice,method='GET',body,status=200}={})=>{
    const result=await fetch(base+'/api'+route,{method,headers:{...headers(token),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    const value=await result.json();assert.equal(result.status,status,JSON.stringify(value));return value;
  };
  const upload=async(bytes,metadata={})=>{const form=new FormData();form.set('file',new Blob([bytes],{type:'audio/wav'}),'reference.wav');form.set('kind','audio');form.set('metadata',JSON.stringify(metadata));const response=await fetch(base+'/api/assets',{method:'POST',headers:headers(alice),body:form});const value=await response.json();assert.equal(response.status,201,JSON.stringify(value));return value;};
  const audioPath=join(directory,'reference.wav');
  await run(await findFfmpeg(),['-nostdin','-v','error','-f','lavfi','-i','sine=frequency=440:sample_rate=16000','-t','1.25','-c:a','pcm_s16le',audioPath],{timeout:10000});
  return{call,upload,alice,bob,bytes:await readFile(audioPath),get app(){return app;},restart:async()=>{await app.close();await start();}};
}
test('音频核验HTTP：无duration导入后取得真实时长，owner隔离且跨重启保留',async t=>{
  const env=await fixture(t),asset=await env.upload(env.bytes);assert.equal(asset.duration,undefined);
  await env.call('/assets/'+asset.id+'/inspect-audio',{token:null,method:'POST',body:{},status:401});
  await env.call('/assets/'+asset.id+'/inspect-audio',{token:env.bob,method:'POST',body:{},status:404});
  await env.call('/assets/'+asset.id+'/inspect-audio',{method:'POST',body:{duration:100},status:400});
  const result=await env.call('/assets/'+asset.id+'/inspect-audio',{method:'POST',body:{}});
  assert.equal(result.id,asset.id);assert(Math.abs(result.duration-1.25)<.025);assert.equal(result.mime,'audio/wav');
  assert.equal((await env.call('/assets',{token:env.bob})).length,0);
  await env.restart();assert.equal((await env.call('/assets'))[0].duration,result.duration);
});
test('音频核验HTTP：坏文件与持久化失败均保留原metadata，可明确重新核验',async t=>{
  const env=await fixture(t),bad=Buffer.alloc(64);bad.write('RIFF',0);bad.write('WAVE',8);
  const invalid=await env.upload(bad,{duration:12});await env.call('/assets/'+invalid.id+'/inspect-audio',{method:'POST',body:{},status:415});
  assert.equal((await env.call('/assets')).find(asset=>asset.id===invalid.id).duration,12);
  const valid=await env.upload(env.bytes,{duration:99}),persist=env.app.store.persist.bind(env.app.store);let fail=true;
  env.app.store.persist=()=>{if(fail){fail=false;return Promise.reject(new Error('controlled audio metadata persistence failure'));}return persist();};
  await env.call('/assets/'+valid.id+'/inspect-audio',{method:'POST',body:{},status:500});
  assert.equal((await env.call('/assets')).find(asset=>asset.id===valid.id).duration,99);
  const corrected=await env.call('/assets/'+valid.id+'/inspect-audio',{method:'POST',body:{}});assert(Math.abs(corrected.duration-1.25)<.025);
});
