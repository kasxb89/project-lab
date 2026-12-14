import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,truncate,readFile,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn as spawnProcess} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import ts from 'typescript';
import {executeAiMediaTask} from './providers/ai-media.mjs';
import {executeVisionMediaTask,VISION_MODELS} from './providers/vision-media.mjs';
import {runLocalMedia,localMediaInfo} from './media-concurrency.mjs';
import {HttpError} from './validation.mjs';
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};};
async function until(check){for(let i=0;i<2000;i++){if(check())return;await delay(1);}assert.fail('等待本地并发槽超时');}
async function fixture(t){
 const dataDir=await mkdtemp(join(tmpdir(),'local-ai-slots-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));const modelDir=join(dataDir,'models');await mkdir(modelDir);await mkdir(join(dataDir,'assets'));
 // Sparse, deliberately non-model files exercise readiness before an injected
 // worker. No model inference, Python process or external request is executed.
 for(const [file,size] of [['realesr-general-x4v3.onnx',4866428],['lama-fp32.onnx',208044816],[VISION_MODELS['face-privacy'].file,VISION_MODELS['face-privacy'].bytes]]){await writeFile(join(modelDir,file),'controlled readiness fixture');await truncate(join(modelDir,file),size);}
 const source={id:crypto.randomUUID(),mime:'image/png',kind:'product',name:'controlled.png'};await writeFile(join(dataDir,'assets',source.id),'controlled source fixture');const store={assets:new Map([[source.id,source]]),async persist(){}};
 const run=(kind,runImpl,signal)=>kind==='vision'?executeVisionMediaTask({id:crypto.randomUUID(),tool:'face-privacy',assetIds:[source.id],settings:{autoDetectFaces:true}},{dataDir,store,signal,config:{pythonPath:process.execPath,modelDir},runImpl}):executeAiMediaTask({id:crypto.randomUUID(),tool:kind==='lama'?'erase':'quality',assetIds:[source.id],settings:{processingMethod:'ai',...(kind==='lama'?{regions:[{x:0,y:0,width:.2,height:.2}]}:{})}},{dataDir,store,signal,config:{pythonPath:process.execPath,modelDir},runImpl});
 return{dataDir,run};
}

test('16个LaMa/ESRGAN/vision实际execute入口共用2槽，推理失败释放名额且不落伪结果',async t=>{
 const f=await fixture(t),blocked=deferred();let active=0,peak=0,started=0;const inference=async()=>{active++;started++;peak=Math.max(peak,active);try{await blocked.promise;throw new Error('受控推理失败');}finally{active--;}};
 const jobs=Array.from({length:16},(_,i)=>f.run(['lama','quality','vision'][i%3],inference).then(()=>assert.fail('不能生成伪结果'),error=>error));await until(()=>started===2);assert.equal(localMediaInfo().active,2);assert.equal(started,2);blocked.resolve();const errors=await Promise.all(jobs);assert.equal(started,16);assert.equal(peak,2);assert(errors.every(error=>/受控推理失败/.test(error.message)));assert.equal(localMediaInfo().active,0);assert.equal(localMediaInfo().queued,0);assert.deepEqual(await readdir(join(f.dataDir,'outputs')),[]);
});

test('AI/vision排队取消不运行worker，排队超前失败后后续仍可执行',async t=>{
 const f=await fixture(t),hold=deferred();let started=0;const worker=async()=>{started++;await hold.promise;throw new Error('受控任务结束');};
 const one=f.run('quality',worker).catch(e=>e),two=f.run('vision',worker).catch(e=>e);await until(()=>started===2);const controller=new AbortController(),queued=f.run('lama',()=>assert.fail('取消的排队任务不得启动Python'),controller.signal).catch(e=>e);await until(()=>localMediaInfo().queued===1);controller.abort();const rejected=await queued;assert.match(rejected.message,/停止|abort/i);assert.equal(started,2);assert.equal(localMediaInfo().queued,0);hold.resolve();await Promise.all([one,two]);assert.equal(localMediaInfo().active,0);
 let after=false;await assert.rejects(f.run('vision',async()=>{after=true;throw new Error('仍可启动后续');}),/仍可启动后续/);assert.equal(after,true);assert.equal(localMediaInfo().active,0);
});

const rifeSource=await readFile(new URL('./providers/neural-interpolation.mjs',import.meta.url),'utf8'),rifeAst=ts.createSourceFile('neural-interpolation.mjs',rifeSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),rifeFunctions=rifeAst.statements.filter(node=>ts.isFunctionDeclaration(node)&&['command','rawCommand'].includes(node.name?.text)).map(node=>node.getText(rifeAst)).join('\n');
function rifeCommands(){let active=0,peak=0,starts=0;const spawn=(...args)=>{active++;starts++;peak=Math.max(peak,active);const child=spawnProcess(...args);let counted=false;const finish=()=>{if(!counted){counted=true;active--;}};child.once('close',finish);child.once('error',finish);return child;};const failure=(message,code='INTERPOLATION_FAILED',status=503)=>new HttpError(status,message,code),check=signal=>{if(signal?.aborted)throw failure('神经插帧已停止','CANCELLED',499);},command=new Function('runLocalMedia','spawn','check','failure',rifeFunctions+';return command;')(runLocalMedia,spawn,check,failure);return{command,get starts(){return starts;},get active(){return active;},get peak(){return peak;}};}

test('RIFE真实command进程与AI推理共享2槽，编码/探测也受限，失败不遗留占用',async t=>{
 const f=await fixture(t),hold=deferred();let entered=false;const first=f.run('quality',async()=>{entered=true;await hold.promise;throw new Error('释放受控推理');}).catch(e=>e);await until(()=>entered);const rife=rifeCommands(),jobs=Array.from({length:16},(_,i)=>rife.command(process.execPath,['-e',i===3?'process.exit(7)':'setTimeout(()=>{},5)']).catch(e=>e));await until(()=>rife.starts===1);assert.equal(localMediaInfo().active,2);assert.equal(rife.starts,1,'AI已占1槽时RIFE只能启动1个进程');hold.resolve();await first;const results=await Promise.all(jobs);assert.equal(rife.starts,16);assert(rife.peak<=2);assert(results.some(result=>result instanceof Error));assert.equal(rife.active,0);assert.equal(localMediaInfo().active,0);assert.equal(localMediaInfo().queued,0);
});

test('RIFE排队取消不spawn，当前已有进程结束后仍释放2槽',async()=>{
 const hold=deferred(),keepers=[runLocalMedia(()=>hold.promise),runLocalMedia(()=>hold.promise)];await until(()=>localMediaInfo().active===2);const rife=rifeCommands(),controller=new AbortController(),queued=rife.command(process.execPath,['-e','process.exit(0)'],{signal:controller.signal}).catch(e=>e);await until(()=>localMediaInfo().queued===1);controller.abort();const error=await queued;assert(error instanceof Error);assert.equal(rife.starts,0);hold.resolve();await Promise.all(keepers);assert.equal(localMediaInfo().active,0);
});
