import test from 'node:test';
import assert from 'node:assert/strict';
import { MediaConcurrency } from './media-concurrency.mjs';
import { HappyWanVideoClient } from './providers/happywan.mjs';
import { ToApisImageClient } from './providers/toapis.mjs';

function fixture(kind, respond) {
  const gate = new MediaConcurrency({ maximum: 1 }); let posts = 0;
  const fetchImpl = gate.fetch(async (url, input) => { if (input.method === 'POST') posts++; return respond(url,input); });
  const raw = kind === 'video'
    ? new HappyWanVideoClient({baseUrl:'https://vendor.invalid/api/v1',apiKey:'synthetic-only-key',model:'happywan',pollMs:1,fetchImpl})
    : new ToApisImageClient({baseUrl:'https://vendor.invalid/v1',apiKey:'synthetic-only-key',pollMs:1,fetchImpl});
  const client = gate.wrapClient(raw,{kind,identity:'a'.repeat(64)});
  const input = kind === 'video' ? {content:[{type:'text',text:'White cup'}],duration:4,resolution:'480p'} : {prompt:'White cup',resolution:'1k'};
  return {gate,client,input,posts:()=>posts};
}

test('definite image/video creation rejection releases capacity; ambiguous server failure keeps it held', async () => {
  for (const kind of ['image','video']) for (const status of [400,500]) {
    const f=fixture(kind,()=>new Response('',{status}));
    await assert.rejects(f.client.generate(f.input));
    assert.equal(f.posts(),1);
    assert.equal(f.gate.info().unresolved,status===400?0:1);
    assert.equal(f.gate.info().creationPaused,status===500);
    await f.gate.close();
  }
});

test('a bound native HappyWan terminal FAILED query releases its running lease', async () => {
  const f=fixture('video',(url,input)=>Response.json({output:{task_id:'confirmed-video',task_status:input.method==='POST'?'PENDING':'FAILED'}}));
  await assert.rejects(f.client.generate(f.input),{code:'MODEL_TASK_FAILED'});
  assert.equal(f.posts(),1);assert.equal(f.gate.info().unresolved,0);
  await f.gate.close();
});

test('a confirmed refunded ToAPIs failure in the initial task response releases capacity', async () => {
  const f=fixture('image',()=>Response.json({id:'confirmed-image',status:'failed',billing:{status:'refunded',credits:'0',cost_usd:'0.00'}}));
  await assert.rejects(f.client.generate(f.input),{code:'TASK_FAILED'});
  assert.equal(f.posts(),1);assert.equal(f.gate.info().unresolved,0);
  await f.gate.close();
});

test('a read error after receiving the native task ID retains the lease and never resubmits', async () => {
  const f=fixture('video',(url,input)=>input.method==='POST'?Response.json({output:{task_id:'uncertain-video',task_status:'PENDING'}}):new Response('',{status:400}));
  await assert.rejects(f.client.generate(f.input));
  assert.equal(f.gate.info().unresolved,1);
  await assert.rejects(f.client.waitForTask({taskId:'uncertain-video'}));
  assert.equal(f.posts(),1);assert.equal(f.gate.info().unresolved,1);
  await f.gate.close();
});
