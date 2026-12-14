import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.mjs';

test('生产构建入口刷新取最新页面，公开案例视频支持 MIME、范围请求和 HEAD', async t => {
  const root=await mkdtemp(join(tmpdir(),'replica-static-'));
  const staticDir=join(root,'dist');await mkdir(staticDir);
  await writeFile(join(staticDir,'index.html'),'<html>first build</html>');
  await writeFile(join(staticDir,'cases.json'),'[{"id":"case-01"}]');
  const video=Buffer.from('0123456789');await writeFile(join(staticDir,'demo.mp4'),video);
  for (const name of ['verification', 'outputs', 'research', 'scripts', 'server', 'demo']) {
    await mkdir(join(staticDir,name));await writeFile(join(staticDir,name,'report.html'),'TEST-ONLY-NOT-A-PRODUCT');
  }
  const app=await createApp({dataDir:join(root,'data'),staticDir});
  const {port}=await app.listen(0);const base=`http://127.0.0.1:${port}`;
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const first=await fetch(base+'/editor');assert.equal(first.status,200);assert.equal(first.headers.get('cache-control'),'no-cache');assert.match(await first.text(),/first build/);
  await writeFile(join(staticDir,'index.html'),'<html>second build</html>');
  const next=await fetch(base+'/canvas');assert.match(await next.text(),/second build/);
  const cases=await fetch(base+'/cases.json');assert.match(cases.headers.get('content-type'),/^application\/json/);assert.deepEqual(await cases.json(),[{id:'case-01'}]);
  const range=await fetch(base+'/demo.mp4',{headers:{Range:'bytes=2-5'}});assert.equal(range.status,206);assert.equal(range.headers.get('content-type'),'video/mp4');assert.equal(range.headers.get('content-range'),'bytes 2-5/10');assert.equal(await range.text(),'2345');
  const head=await fetch(base+'/demo.mp4',{method:'HEAD'});assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),'10');assert.equal(head.headers.get('accept-ranges'),'bytes');assert.equal(await head.text(),'');
  for (const name of ['verification','outputs','research','scripts','server','demo']) {
    for(const method of ['GET','HEAD']){
      const blocked=await fetch(base+'/'+name+'/report.html',{method});assert.equal(blocked.status,404);assert.doesNotMatch(await blocked.text(),/TEST-ONLY-NOT-A-PRODUCT/);
    }
  }
});
