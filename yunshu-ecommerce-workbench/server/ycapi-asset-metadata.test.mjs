import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {findFfmpeg} from './providers/media-files.mjs';
import {prepareYcapiAssets} from './ycapi-asset-metadata.mjs';
const run=promisify(execFile),id='e0634441-67cd-48ab-ad3a-b2ca2a138279';
async function fixture(t,mime){const dataDir=await mkdtemp(join(tmpdir(),'ycapi-metadata-'));await mkdir(join(dataDir,'assets'));t.after(()=>rm(dataDir,{recursive:true,force:true}));const asset={id,name:'reference',mime,width:9999,height:9999,duration:999,size:1};const store={assets:new Map([[id,asset]]),persist:async()=>{}};return{dataDir,asset,store,config:{ffmpegPath:await findFfmpeg()},input:{tool:mime.startsWith('image')?'image':'video',assetIds:[id],settings:{modelId:'ycapi-any'}}};}
test('YCAPI metadata comes from actual server-side media, overriding client dimensions and timing',async t=>{const f=await fixture(t,'video/mp4');await run(f.config.ffmpegPath,['-v','error','-f','lavfi','-i','color=c=white:s=128x96:r=24','-t','1','-an','-c:v','libx264','-f','mp4',join(f.dataDir,'assets',id)]);await prepareYcapiAssets(f);assert.equal(f.asset.width,128);assert.equal(f.asset.height,96);assert.equal(f.asset.fps,24);assert(Math.abs(f.asset.duration-1)<.05);assert(f.asset.size>1);});
test('streamed WebM recording without container duration is measured by bounded decoding',async t=>{const f=await fixture(t,'audio/webm');const {stdout}=await run(f.config.ffmpegPath,['-v','error','-f','lavfi','-i','sine=frequency=300:sample_rate=16000','-t','2','-c:a','libopus','-f','webm','pipe:1'],{encoding:'buffer',maxBuffer:1024*1024});await writeFile(join(f.dataDir,'assets',id),stdout);await prepareYcapiAssets(f);assert(f.asset.duration>1.9&&f.asset.duration<2.2);});
test('metadata preflight rejects symlink references and never touches files for unrelated tools',async t=>{const f=await fixture(t,'image/png'),outside=join(f.dataDir,'outside');await writeFile(outside,'private');await symlink(outside,join(f.dataDir,'assets',id));await assert.rejects(prepareYcapiAssets(f));await prepareYcapiAssets({...f,input:{tool:'director',assetIds:[id],settings:{modelId:'ycapi-any'}}});});
