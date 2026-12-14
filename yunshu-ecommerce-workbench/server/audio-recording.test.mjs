import test from 'node:test';
import assert from 'node:assert/strict';
import { startAudioCapture, validateRoleRecordingDuration } from '../src/audio-recording.ts';

function fixture(mime='audio/webm;codecs=opus') {
  let device,callback,time=0,released=0,cleared=0;const results=[],errors=[],elapsed=[];
  class Recorder {
    static isTypeSupported(value){return value===mime;}
    constructor(_stream,options){this.mimeType=options?.mimeType||mime;this.state='inactive';device=this;}
    start(){this.state='recording';}
    stop(){if(this.state!=='recording')return;this.state='inactive';this.ondataavailable?.({data:new Blob(['actual microphone bytes'])});this.onstop?.();}
  }
  const options={acquire:async()=>({getTracks:()=>[{stop(){released++;}}]}),Recorder,onResult:file=>results.push(file),onError:error=>errors.push(error),onElapsed:seconds=>elapsed.push(seconds),now:()=>time,every:cb=>{callback=cb;return 1;},clear:()=>{cleared++;}};
  return {options,results,errors,elapsed,get device(){return device;},get released(){return released;},get cleared(){return cleared;},tick(seconds){time=seconds*1000;callback();}};
}

test('角色录音：实际字节和原生格式交付，停止后立即释放设备且不重复保存',async()=>{
  for(const [mime,extension] of [['audio/webm;codecs=opus','.webm'],['audio/mp4','.m4a'],['audio/ogg;codecs=opus','.ogg']]) {
    const f=fixture(mime),session=await startAudioCapture(f.options);f.tick(10);session.stop();session.stop();
    assert.equal(f.results.length,1);assert.equal(await f.results[0].text(),'actual microphone bytes');assert(f.results[0].name.endsWith(extension));
    assert.equal(f.released,1);assert.equal(f.cleared,1);assert.deepEqual(f.elapsed,[10]);assert.equal(f.errors.length,0);
  }
});

test('角色录音：30秒自动停止、退出丢弃录音、设备错误不制造结果',async()=>{
  const maximum=fixture();await startAudioCapture(maximum.options);maximum.tick(31);assert.equal(maximum.results.length,1);assert.deepEqual(maximum.elapsed,[30]);assert.equal(maximum.released,1);
  const cancelled=fixture(),session=await startAudioCapture(cancelled.options);session.cancel();assert.equal(cancelled.results.length,0);assert.equal(cancelled.released,1);
  const failed=fixture();await startAudioCapture(failed.options);failed.device.onerror();assert.equal(failed.results.length,0);assert.equal(failed.errors.length,1);assert.equal(failed.released,1);
});

test('角色录音：拒绝设备权限或过短/超时素材时明确失败',async()=>{
  const f=fixture();await assert.rejects(startAudioCapture({...f.options,acquire:async()=>{throw new Error('用户拒绝麦克风');}}),/拒绝麦克风/);assert.equal(f.results.length,0);
  for(const value of [0,2.9,NaN,30.6])assert.throws(()=>validateRoleRecordingDuration(value),/录音/);
  for(const value of [3,10,30])assert.doesNotThrow(()=>validateRoleRecordingDuration(value));
});
