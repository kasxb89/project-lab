import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { boundedMap } from './bounded-workers.mjs';

test('有界16并发且乱序完成仍按输入顺序返回', async () => {
  let active = 0, maximum = 0;
  const result = await boundedMap(Array.from({length:40},(_,i)=>i),16,async value=>{
    maximum=Math.max(maximum,++active);await delay((17-value%17)%5);active--;return value*2;
  });
  assert.equal(maximum,16);assert.equal(active,0);assert.deepEqual(result,Array.from({length:40},(_,i)=>i*2));
});
test('失败停止领取新任务，等待所有已启动的任务完成持久化后才reject', async () => {
  const started=[],finished=[];
  await assert.rejects(boundedMap([0,1,2,3,4],2,async value=>{
    started.push(value);if(value===0){await delay(1);throw new Error('先失败');}await delay(12);finished.push(value);
  }),/先失败/);
  assert.deepEqual(started,[0,1]);assert.deepEqual(finished,[1]);
});
test('预先取消零启动；空任务和非法并发值', async () => {
  const controller=new AbortController();controller.abort();let calls=0;
  await assert.rejects(boundedMap([1],16,async()=>calls++,{signal:controller.signal}),{name:'AbortError'});assert.equal(calls,0);
  assert.deepEqual(await boundedMap([],16,async()=>{}),[]);
  await assert.rejects(boundedMap([1],17,async()=>{}),/1–16/);
});
