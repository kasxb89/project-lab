import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('CPU Whisper shares the configured local inference slot; waiting cancellation submits no worker request', async () => {
  const script = `
    import assert from 'node:assert/strict';
    import {setImmediate as tick} from 'node:timers/promises';
    import {runLocalMedia,localMediaInfo} from './server/media-concurrency.mjs';
    import {LocalSpeechClient} from './server/providers/speech.mjs';
    let release;const hold=runLocalMedia(()=>new Promise(resolve=>{release=resolve;}));await tick();
    let requests=0;
    const client=new LocalSpeechClient({apiKey:'synthetic-local-inference-test-key',fetchImpl:async()=>{requests++;return Response.json({provider:'whisper-local',model:'synthetic-whisper',duration:1,text:'测试',language:'zh',segments:[{start:0,end:1,text:'测试'}]});}});
    const bytes=Buffer.alloc(44);bytes.write('RIFF');bytes.write('WAVE',8);const controller=new AbortController();
    const cancelled=client.transcribe({audio:{bytes,mime:'audio/wav',name:'test.wav'},signal:controller.signal});await tick();
    assert.deepEqual(localMediaInfo(),{maximum:1,active:1,queued:1});assert.equal(requests,0);
    controller.abort();await assert.rejects(cancelled);assert.equal(requests,0);
    release();await hold;const result=await client.transcribe({audio:{bytes,mime:'audio/wav',name:'test.wav'}});assert.equal(result.text,'测试');assert.equal(requests,1);assert.equal(localMediaInfo().active,0);
  `;
  const result=await promisify(execFile)(process.execPath,['--input-type=module','-e',script],{cwd:new URL('..',import.meta.url),env:{...process.env,LOCAL_MEDIA_CONCURRENCY:'1'}});
  assert.equal(result.stderr,'');
});
