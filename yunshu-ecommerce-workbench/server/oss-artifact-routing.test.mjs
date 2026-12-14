import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from './app.mjs';
import { withOwner } from './tenant-context.mjs';

test('OSS redirect follows owner validation, excludes uploads, and preserves local fallback/HEAD/Range', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-oss-routing-'));
  const calls = [];
  let available = true;
  const app = await createApp({dataDir, ossArtifactBridge: {async redirect(req, res, identity) {
    calls.push({...identity, method: req.method, range: req.headers.range});
    if (!available) return false;
    res.writeHead(307, {Location: 'https://oss.example.invalid/verified-artifact'}); res.end(); return true;
  }}});
  t.after(async () => {await app.close(); await rm(dataDir, {recursive: true, force: true});});
  const address = await app.listen(0), base = `http://127.0.0.1:${address.port}`;
  const generated = randomUUID(), uploaded = randomUUID(), foreign = randomUUID(), playable = randomUUID(), output = `${randomUUID()}.mp4`;
  for (const [id, source] of [[generated,'generated'],[uploaded,'upload']]) {
    app.store.assets.set(id,{id,source,mime:'image/png',name:'图片.png',createdAt:new Date().toISOString()});
    await writeFile(join(dataDir,'assets',id),'local-image');
  }
  withOwner('another-owner',()=>app.store.assets.set(foreign,{id:foreign,source:'generated',mime:'image/png'}));
  app.store.assets.set(playable,{id:playable,source:'generated',mime:'video/mp4',name:'local-preview.mp4',createdAt:new Date().toISOString()});
  await writeFile(join(dataDir,'assets',playable),'local-video');
  withOwner('another-owner',()=>app.store.creativeJobs.set('foreign-job',{id:'foreign-job',outputs:[{url:`/api/outputs/${output}`}]}));
  await mkdir(join(dataDir,'outputs'),{recursive:true});await writeFile(join(dataDir,'outputs',output),'private-video');
  await app.store.persist();
  for (const path of [`/api/assets/${foreign}/file`,`/api/outputs/${output}`]) {
    const response=await fetch(base+path,{redirect:'manual'});assert.equal(response.status,404);assert.equal(calls.length,0);
  }
  const forged=await fetch(`${base}/api/assets/${generated}/file`,{headers:{'X-Workspace-Owner':'another-owner'},redirect:'manual'});
  assert.equal(forged.status,409);assert.equal(calls.length,0);
  const original=await fetch(`${base}/api/assets/${uploaded}/file`,{redirect:'manual'});assert.equal(original.status,200);assert.equal(await original.text(),'local-image');assert.equal(calls.length,0);
  const privatePlayback=await fetch(`${base}/api/assets/${foreign}/file?playback=local`,{redirect:'manual'});assert.equal(privatePlayback.status,404);assert.equal(calls.length,0);
  const playback=await fetch(`${base}/api/assets/${playable}/file?playback=local`,{headers:{Range:'bytes=0-3'},redirect:'manual'});
  assert.equal(playback.status,206);assert.equal(await playback.text(),'loca');assert.equal(playback.headers.get('location'),null);assert.equal(calls.length,0);
  const playbackHead=await fetch(`${base}/api/assets/${playable}/file?playback=local`,{method:'HEAD',redirect:'manual'});assert.equal(playbackHead.status,200);assert.equal(playbackHead.headers.get('content-type'),'video/mp4');assert.equal(calls.length,0);
  const redirect=await fetch(`${base}/api/assets/${generated}/download`,{method:'HEAD',headers:{Range:'bytes=0-3'},redirect:'manual'});
  assert.equal(redirect.status,307);assert.deepEqual(calls[0],{ownerId:'local',namespace:'assets',id:generated,download:true,method:'HEAD',range:'bytes=0-3'});
  available=false;
  const fallback=await fetch(`${base}/api/assets/${generated}/file`,{headers:{Range:'bytes=0-3'},redirect:'manual'});
  assert.equal(fallback.status,206);assert.equal(await fallback.text(),'loca');
  app.store.creativeJobs.set('local-job',{id:'local-job',outputs:[{url:`/api/outputs/${output}`}]});await app.store.persist();
  available=true;
  assert.equal((await fetch(`${base}/api/outputs/${output}`,{redirect:'manual'})).status,307);
  assert.equal(calls.at(-1).namespace,'outputs');assert.equal(calls.at(-1).id,output);
});
