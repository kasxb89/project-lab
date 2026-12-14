import { testScratchRoot } from './testing/owned-task-scratch.mjs';
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,lstat,readdir,readFile,writeFile,unlink,rmdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {MediaFiles,findFfmpeg} from './providers/media-files.mjs';

const run=promisify(execFile),scratch=join(testScratchRoot(), 'character-replacement-probe');
const receiptPath=join(scratch,'task.json'),identity=s=>({dev:s.dev,ino:s.ino,uid:s.uid,size:s.size,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs}),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
let receipt,ffmpeg;
const save=()=>writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n');
before(async()=>{
  await mkdir(scratch,{recursive:true});const stat=await lstat(scratch);
  assert(stat.isDirectory()&&!stat.isSymbolicLink());assert((await readdir(scratch)).every(name=>name==='task.json'));
  receipt={task_id:'character-replacement-probe',origin:'Fresh synthetic lavfi MP4; no user media, network, database or model calls',status:'active',ephemeral_disposable:true,identity:identity(stat),artifacts:[]};await save();
  ffmpeg=await findFfmpeg();
});
after(async()=>{receipt.status=receipt.artifacts.every(a=>a.status==='cleaned')?'closed':'active';await save();});

test('source proof uses real video bytes and rejects unsupported frame rates or dimensions',async t=>{
  const dataDir=join(scratch,'run-'+randomUUID()),record={path:dataDir,status:'planned',origin:'Only synthetic FFmpeg fixtures',ephemeral_disposable:true,leaves:[]};
  receipt.artifacts.push(record);await save();await mkdir(dataDir);record.identity=identity(await lstat(dataDir));
  record.assetsPath=join(dataDir,'assets');await save();await mkdir(record.assetsPath);record.assetsIdentity=identity(await lstat(record.assetsPath));await save();
  t.after(async()=>{
    assert((await readdir(dataDir)).every(name=>name==='assets'));
    assert((await readdir(record.assetsPath)).every(name=>record.leaves.some(leaf=>leaf.path===join(record.assetsPath,name))));
    for(const leaf of record.leaves){const stat=await lstat(leaf.path);assert(stat.isFile()&&!stat.isSymbolicLink());assert.deepEqual(identity(stat),leaf.identity);assert.equal(sha(await readFile(leaf.path)),leaf.sha256);await unlink(leaf.path);leaf.status='cleaned';await save();}
    const assetsStat=await lstat(record.assetsPath);assert.equal(assetsStat.ino,record.assetsIdentity.ino);assert.equal(assetsStat.dev,record.assetsIdentity.dev);await rmdir(record.assetsPath);
    const current=await lstat(dataDir);assert.equal(current.ino,record.identity.ino);assert.equal(current.dev,record.identity.dev);await rmdir(dataDir);record.status='cleaned';await save();
  });
  const media=new MediaFiles({dataDir,ffmpegPath:ffmpeg});media.ffmpeg=ffmpeg;
  const source=async({fps=24,size='320x240'}={})=>{
    const id=randomUUID(),path=join(record.assetsPath,id),leaf={path,status:'planned',origin:'lavfi solid red frames, 2.25 seconds, H264',ephemeral_disposable:true};record.leaves.push(leaf);await save();
    await run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-n','-f','lavfi','-i',`color=c=red:size=${size}:rate=${fps}`,'-t','2.25','-c:v','libx264','-pix_fmt','yuv420p','-an','-movflags','+faststart','-f','mp4',path],{timeout:20000,maxBuffer:1024*1024});
    leaf.identity=identity(await lstat(path));leaf.sha256=sha(await readFile(path));leaf.status='active';await save();
    return{id,mime:'video/mp4',name:'synthetic-source',duration:40,width:999,height:999,fps:1};
  };
  const valid=await source(),proof=await media.characterReplacementVideo(valid);
  assert.equal(proof.duration,2.25);assert.equal(proof.width,320);assert.equal(proof.height,240);assert.equal(proof.fps,24);
  assert.equal(proof.sha256,sha(await readFile(join(record.assetsPath,valid.id))));assert.equal(proof.identity.ino,String((await lstat(join(record.assetsPath,valid.id))).ino));
  for(const invalid of [{fps:12},{size:'128x128'}])await assert.rejects(media.characterReplacementVideo(await source(invalid)),/24–60fps/);
  await assert.rejects(media.characterReplacementVideo({...valid,mime:'video/webm'}),/MP4或MOV/);
});
