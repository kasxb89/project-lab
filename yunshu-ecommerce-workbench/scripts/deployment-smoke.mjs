import assert from 'node:assert/strict';
import { mkdtemp, symlink, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Separate temporary cwd prevents index.mjs from loading the real project .env.
// Run the real entry point in live mode without supplier credentials. This
// checks local auth/media persistence and honest unavailable-model metadata;
// it never submits a generation or contacts a supplier.
const root=fileURLToPath(new URL('../',import.meta.url)), cwd=await mkdtemp(join(tmpdir(),'reframe-deployment-smoke-'));
let child,stderr='';
const tokenA=randomBytes(32).toString('hex'), tokenB=randomBytes(32).toString('hex'),secret=randomBytes(40).toString('hex');
const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(done=>probe.close(done));const base=`http://127.0.0.1:${port}`;
const env={PATH:process.env.PATH,NODE_ENV:'production',HOST:'0.0.0.0',PORT:String(port),DATA_DIR:join(cwd,'data'),PROVIDER_MODE:'live',TASK_CONCURRENCY:'1',WORKSPACE_TOKENS:JSON.stringify([{ownerId:'smoke_a',token:tokenA},{ownerId:'smoke_b',token:tokenB}]),WORKSPACE_SESSION_SECRET:secret,ALLOWED_ORIGINS:'https://smoke.example.test'};
async function start() {
  stderr='';child=spawn(process.execPath,[join(root,'server/index.mjs')],{cwd,env,stdio:['ignore','ignore','pipe']});child.stderr.on('data',bytes=>{stderr+=bytes.toString();});
  for(let i=0;i<100;i++) {if(child.exitCode!==null)throw new Error('服务器未启动：'+stderr.slice(-600));try{if((await fetch(base+'/api/health')).ok)return;}catch{}await delay(30);}
  throw new Error('服务器启动超时');
}
async function stop() {if(!child||child.exitCode!==null)return;const exiting=once(child,'exit');child.kill('SIGTERM');await exiting;assert.equal(child.exitCode,0);}
async function request(path,{method='GET',body,token=tokenA,cookie,status=200}={}) {
  const response=await fetch(base+path,{method,headers:{...(cookie?{Cookie:cookie}:token?{Authorization:`Bearer ${token}`}:{ }),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined});
  const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return {value,response};
}
async function upload(token) {
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8S8AAAAASUVORK5CYII=','base64');const form=new FormData();form.append('file',new Blob([bytes],{type:'image/png'}),'smoke.png');form.append('kind','product');form.append('metadata',JSON.stringify({width:1,height:1}));
  const response=await fetch(base+'/api/assets',{method:'POST',headers:{Authorization:`Bearer ${token}`},body:form});assert.equal(response.status,201);return response.json();
}
try {
  await symlink(join(root,'dist'),join(cwd,'dist'),'dir');await start();
  const page=await fetch(base+'/');assert.equal(page.status,200);assert.match(await page.text(),/id="root"/);
  await request('/api/assets',{token:null,status:401});
  const connected=await request('/api/session',{method:'POST',token:null,body:{token:tokenA}});const cookie=connected.response.headers.get('set-cookie').split(';')[0];assert.match(connected.response.headers.get('set-cookie'),/HttpOnly/);
  const a=await upload(tokenA), b=await upload(tokenB);
  const ownFile=await fetch(base+a.url,{headers:{Cookie:cookie}});assert.equal(ownFile.status,200);
  assert.equal((await fetch(base+a.url,{headers:{Authorization:`Bearer ${tokenB}`}})).status,404);
  const provider=(await request('/api/providers')).value;assert.equal(provider.mode,'live');assert.equal(provider.analysisMode,'unavailable');
  const models=(await request('/api/models')).value;assert.ok([...models.images,...models.videos].every(model=>model.executionMode==='unavailable'));
  await stop();await start();
  assert.equal((await request('/api/session',{token:null,cookie})).value.ownerId,'smoke_a');
  assert.equal((await request('/api/assets')).value.length,1);
  for(const path of ['/verification/report.html','/outputs/report.html'])assert.equal((await fetch(base+path)).status,404);
  const [compose,dockerfile,dockerignore]=await Promise.all([readFile(join(root,'docker-compose.yml'),'utf8'),readFile(join(root,'Dockerfile'),'utf8'),readFile(join(root,'.dockerignore'),'utf8')]);
  assert.match(compose,/network_mode: service:workbench/);assert.match(compose,/VOICE_PORT: 4191/);assert.ok(!/4190/.test(compose));
  assert.match(compose,/\.\/\.models\/media-ai:\/app\/\.models\/media-ai:ro/);assert.match(compose,/MEDIA_AI_PYTHON: \/opt\/media-ai\/bin\/python/);assert.match(compose,/MEDIA_AI_MODEL_DIR: \/app\/\.models\/media-ai/);assert.match(dockerfile,/MEDIA_AI_PYTHON=\/opt\/media-ai\/bin\/python/);assert.match(dockerfile,/MEDIA_AI_MODEL_DIR=\/app\/\.models\/media-ai/);assert.match(dockerfile,/COPY media-ai-service \.\/media-ai-service/);assert.match(dockerignore,/^\.models\*/m);
  console.log(JSON.stringify({status:'passed',provider:'live',paidRequests:0,generationTasks:0,supplierRequests:0,entryHttp:200,unauthenticatedApi:401,cookieMedia:200,crossWorkspaceMedia:404,restartCookie:'valid',missingModels:'unavailable',privateReports:404,compose:'statically_checked',dockerBuild:'not_run'},null,2));
} finally {await stop().catch(()=>{child?.kill('SIGKILL');});await rm(cwd,{recursive:true,force:true});}
