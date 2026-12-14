import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import { createProvider } from './providers/index.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
async function port() { const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const value=server.address().port;await new Promise(done=>server.close(done));return value; }

test('服务运行配置完整写入示例，原生分析与声音可选参数传到实际适配器且构造不请求模型',async()=>{
 const [source,example]=await Promise.all([readFile(join(root,'server/index.mjs'),'utf8'),readFile(join(root,'.env.example'),'utf8')]);
 const documented=new Set([...example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(match=>match[1]));
 const referenced=new Set([...source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)|optionalNumber\('([A-Z][A-Z0-9_]*)'/g)].map(match=>match[1]||match[2]));
 assert.deepEqual([...referenced].filter(name=>!documented.has(name)),[]);
 let requests=0;const provider=createProvider({mode:'live',dataDir:tmpdir(),fetchImpl:async()=>{requests++;throw new Error('No network allowed in config test');},config:{analysisProvider:'gemini',analysisBaseUrl:'http://127.0.0.1:12345/v1beta',analysisKey:'configuration-test-only',analysisModel:'gemini-fixture',analysisFps:2,analysisMaxOutputTokens:4096,analysisTimeoutMs:3000,analysisPollMs:250,speechProvider:'local-http',speechBaseUrl:'http://127.0.0.1:4191',speechKey:'configuration-test-only',speechTimeoutMs:7000}});
 assert.equal(provider.analysis.fps,2);assert.equal(provider.analysis.maxOutputTokens,4096);assert.equal(provider.analysis.timeoutMs,3000);assert.equal(provider.analysis.pollMs,250);assert.equal(provider.speech.timeoutMs,7000);assert.equal(requests,0);
});

test('配置示例默认live且缺模型诚实不可用；mock与越界FPS在启动前拒绝',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'reframe-runtime-config-')),example=await readFile(join(root,'.env.example'),'utf8'),listenPort=await port();let child;
 const stop=async()=>{if(child&&child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');await ended;}};
 t.after(async()=>{await stop();await rm(directory,{recursive:true,force:true});});
 await writeFile(join(directory,'.env'),example.replace('SPEECH_PROVIDER=local-http','SPEECH_PROVIDER=minimax'));
 const env={PATH:process.env.PATH,PORT:String(listenPort),DATA_DIR:join(directory,'data')};let errors='';
 child=spawn(process.execPath,[join(root,'server/index.mjs')],{cwd:directory,env,stdio:['ignore','ignore','pipe']});child.stderr.on('data',data=>{errors+=data.toString();});
 let healthy=false;for(let n=0;n<100;n++){if(child.exitCode!==null)assert.fail('Example configuration did not start: '+errors);try{healthy=(await fetch(`http://127.0.0.1:${listenPort}/api/health`)).ok;if(healthy)break;}catch{}await delay(20);}assert(healthy,'Example configuration start timed out');
 const provider=await fetch(`http://127.0.0.1:${listenPort}/api/providers`).then(r=>r.json());assert.equal(provider.mode,'live');assert.equal(provider.analysisMode,'unavailable');
 await stop();assert.equal(child.exitCode,0);
 child=spawn(process.execPath,[join(root,'server/index.mjs')],{cwd:directory,env:{...env,PROVIDER_MODE:'mock',NODE_TEST_CONTEXT:'child-v8'},stdio:['ignore','ignore','pipe']});errors='';child.stderr.on('data',data=>{errors+=data.toString();});await once(child,'exit');assert.notEqual(child.exitCode,0);assert.match(errors,/模拟|PROVIDER_MODE/);
 child=spawn(process.execPath,[join(root,'server/index.mjs')],{cwd:directory,env:{...env,ANALYSIS_VIDEO_FPS:'6'},stdio:['ignore','ignore','pipe']});errors='';child.stderr.on('data',data=>{errors+=data.toString();});await once(child,'exit');assert.notEqual(child.exitCode,0);assert.match(errors,/ANALYSIS_VIDEO_FPS/);
});
