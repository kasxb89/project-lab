import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTimelineWaveform } from '../src/processing-waveform.mjs';

const assetId='cb5cfe6a-f39a-4d1f-898a-c4ce09785084',url=`/api/assets/${assetId}/file?playback=local`,MAX=24*1024*1024;
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
function fixture({samples=[new Float32Array([0,.1,-.8,.3]),new Float32Array([.4,-.6,0,-.2])],duration=.5,length=samples[0]?.length||4,sampleRate=length/duration,decode}={}){
 const state={fetches:[],decodes:0,closes:0};
 const context={state:'suspended',decodeAudioData:async bytes=>{state.decodes++;assert(bytes instanceof ArrayBuffer);return decode?decode(bytes):{duration,length,sampleRate,numberOfChannels:samples.length,getChannelData:index=>samples[index]};},close:async()=>{state.closes++;context.state='closed';}};
 const fetchImpl=async(address,options)=>{state.fetches.push({address,options});return new Response(new Uint8Array([1,2,3,4]),{headers:{'Content-Type':'audio/wav','Content-Length':'4'}});};
 return{state,context,input:{assetId,url,fetchImpl,createContext:()=>context}};
}
test('waveform returns true max-abs PCM peaks across channels, never activates playback, and closes decode context',async()=>{
 const f=fixture(),result=await loadTimelineWaveform(f.input);
 assert.equal(result.duration,.5);assert.deepEqual(result.peaks,[.4000000059604645,.6000000238418579,.800000011920929,.30000001192092896]);
 assert.equal(f.state.decodes,1);assert.equal(f.state.closes,1);assert.equal(f.state.fetches[0].address,url);assert.equal(f.state.fetches[0].options.credentials,'same-origin');assert.equal(f.state.fetches[0].options.redirect,'error');
});
test('512 max buckets preserve real impulses and silence is allzero rather than a decorative pattern',async()=>{
 const samples=new Float32Array(2048);samples[3]=-.75;samples[2047]=1;
 const f=fixture({samples:[samples],duration:2}),result=await loadTimelineWaveform(f.input);assert.equal(result.peaks.length,512);assert.equal(result.peaks[0],.75);assert.equal(result.peaks[511],1);assert.equal(result.peaks.filter(Boolean).length,2);
 const silent=await loadTimelineWaveform(fixture({samples:[new Float32Array(1024)],duration:2}).input);assert(silent.peaks.every(value=>value===0));
});
test('only the matching local asset file and explicit local-playback query can reach fetch',async()=>{
 const f=fixture();for(const address of ['https://evil.invalid/file',`http://127.0.0.1:5173/api/assets/${assetId}/file`,`//evil.invalid/api/assets/${assetId}/file`,`/api/assets/${assetId}/file?token=private`,`/api/assets/${assetId}/file?playback=local&next=https://evil.invalid`,url+'&playback=local',url+'#fragment',`/api/assets/${assetId}/other/../file`,`/api/assets/${assetId}/download`,`/api/assets/2b5cfe6a-f39a-4d1f-898a-c4ce09785084/file`])await assert.rejects(loadTimelineWaveform({...f.input,url:address}));
 await assert.rejects(loadTimelineWaveform({...f.input,assetId:'../outside'}));assert.equal(f.state.fetches.length,0);
 await loadTimelineWaveform({...f.input,url:`/api/assets/${assetId}/file`});assert.equal(f.state.fetches.length,1);
});
test('declared and streamed byte limits reject before decode, and oversize bodies are cancelled',async()=>{
 for(const declared of [String(MAX+1),'invalid','-1','0']){const f=fixture();let cancels=0;const stream=new ReadableStream({cancel(){cancels++;}});await assert.rejects(loadTimelineWaveform({...f.input,fetchImpl:async()=>new Response(stream,{headers:{'Content-Length':declared}})}));assert.equal(f.state.decodes,0);assert(cancels>0);}
 const f=fixture();let cancelled=0;const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(MAX+1));},cancel(){cancelled++;}});
 await assert.rejects(loadTimelineWaveform({...f.input,fetchImpl:async()=>new Response(stream)}));assert.equal(f.state.decodes,0);assert(cancelled>0);
});
test('a body at exactly24MiB is accepted while a lying content-length and non-media body are rejected',async()=>{
 const f=fixture();await loadTimelineWaveform({...f.input,fetchImpl:async()=>new Response(new Uint8Array(MAX),{headers:{'Content-Type':'audio/wav','Content-Length':String(MAX)}})});assert.equal(f.state.decodes,1);assert.equal(f.state.closes,1);
 for(const headers of [{'Content-Length':'8'},{'Content-Type':'text/html'}]){const invalid=fixture();await assert.rejects(loadTimelineWaveform({...invalid.input,fetchImpl:async()=>new Response(new Uint8Array(4),{headers})}));assert.equal(invalid.state.decodes,0);}
});
test('fetch/read abort cancels an unfinished stream without allocating a decoder',async()=>{
 const f=fixture(),controller=new AbortController(),reading=deferred();let cancels=0;
 const stream=new ReadableStream({pull(){reading.resolve();},cancel(){cancels++;}}),pending=loadTimelineWaveform({...f.input,signal:controller.signal,fetchImpl:async()=>new Response(stream)});await reading.promise;
 controller.abort();await assert.rejects(pending,error=>error.name==='AbortError');assert(cancels>0);assert.equal(f.state.decodes,0);
});
test('abort during native decode discards the late result and closes the context exactly once',async()=>{
 const decode=deferred(),started=deferred(),controller=new AbortController(),f=fixture({decode:()=>{started.resolve();return decode.promise;}}),pending=loadTimelineWaveform({...f.input,signal:controller.signal});await started.promise;controller.abort();decode.resolve({duration:2});
 await assert.rejects(pending,error=>error.name==='AbortError');assert.equal(f.state.closes,1);
});
test('empty/over300s/nonfinite PCM or failed decoding never fabricate peaks and always close the context',async()=>{
 for(const options of [{duration:301},{samples:[]},{samples:[new Float32Array([NaN,0])],duration:1},{decode:async()=>{throw new Error('controlled decoder failure');}}]){const f=fixture(options);await assert.rejects(loadTimelineWaveform(f.input));assert.equal(f.state.closes,1);}
});
