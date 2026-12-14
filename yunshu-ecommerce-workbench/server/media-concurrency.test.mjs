import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { MediaConcurrency, ResourceSlots, runLocalMedia, localMediaInfo, withMediaAdmissionGroup } from './media-concurrency.mjs';
import { TaskQueue } from './task-queue.mjs';
import { withOwner, currentOwner } from './tenant-context.mjs';
import { MetasoSubmissionRejectedError } from './providers/metaso.mjs';
import { createApp } from './app.mjs';
import { trackSubmissionFetch, withSubmissionTracking } from './submission-context.mjs';
import { createProvider } from './providers/index.mjs';

const identity = 'a'.repeat(64), imageIdentity = 'b'.repeat(64);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const until = async predicate => { const deadline = Date.now() + 5000; while (Date.now() < deadline) { if (predicate()) return; await delay(1); } assert.fail('controlled concurrency did not reach expected state'); };
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
async function setup(t, maximum = 16) {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-concurrency-')), gate = new MediaConcurrency({ dataDir, maximum });
  await gate.ready(); t.after(async () => { await gate.close(); await rm(dataDir, { recursive: true, force: true }); });
  const state = { posts: 0, active: 0, peak: 0, waits: new Map(), completed: new Set(), owners: [], queryFailure: false, networkFailure: false, reject: false };
  const request = gate.fetch(async (url, options = {}) => {
    if (options.method === 'POST') {
      state.posts++; if (state.networkFailure) throw new TypeError('controlled connection lost');
      if (state.reject) throw new MetasoSubmissionRejectedError('controlled explicit rejection', { httpStatus: 400 });
      const id = 'controlled_' + state.posts; state.active++; state.peak = Math.max(state.active, state.peak); state.owners.push(currentOwner()); state.waits.set(id, deferred()); return json({ task_id: id });
    }
    const id = new URL(url).pathname.split('/').at(-1); return json({ task: { status: state.queryFailure ? 'failed' : state.completed.has(id) ? 'succeeded' : 'running' } });
  });
  const raw = { model: 'controlled',
    async generate(input) { if (input.invalid) throw new Error('controlled invalid input'); const result = await request('https://controlled.invalid/v2/video_generation', { method: 'POST', signal: input.signal }); const { task_id } = await result.json(); await input.onSubmitted?.(task_id); await state.waits.get(task_id).promise; return { taskId: task_id }; },
    async waitForTask(input) { const result = await request('https://controlled.invalid/v2/query/video_generation/' + input.taskId, { signal: input.signal }); const body = await result.json(); if (body.task.status !== 'succeeded') throw new Error('controlled query unresolved or failed'); return { taskId: input.taskId }; },
  };
  const client = gate.wrapClient(raw, { kind: 'video', identity });
  const finish = id => { state.completed.add(id); state.active--; state.waits.get(id).resolve(); };
  return { dataDir, gate, state, client, raw, finish, request };
}

test('shared image/video admission is at most16 across owners,17 waits, uploads are not nested admission', async t => {
  const f = await setup(t), image = f.gate.wrapClient(f.raw, { kind: 'image', identity: imageIdentity });
  const jobs = Array.from({ length: 32 }, (_, i) => withOwner(i % 2 ? 'alice' : 'bob', () => (i % 2 ? image : f.client).generate()));
  await until(() => f.state.posts === 16); assert.equal(f.state.peak, 16); assert.equal(f.gate.info().queued, 16);
  for (let i = 1; i <= 16; i++) f.finish('controlled_' + i);
  await until(() => f.state.posts === 32); for (let i = 17; i <= 32; i++) f.finish('controlled_' + i);
  await Promise.all(jobs); assert.equal(f.state.peak, 16); assert.equal(f.gate.info().active, 0); assert.equal(f.gate.info().unresolved, 0); assert.deepEqual(new Set(f.state.owners), new Set(['alice', 'bob']));
});

test('preflight withoutPOST and cancellation while queued release safely and explicitly mark not sent', async t => {
  const f = await setup(t, 1); await assert.rejects(f.client.generate({ invalid: true }), error => error.mediaRequestNotSent === true); assert.equal(f.state.posts, 0); assert.equal(f.gate.info().unresolved, 0);
  const first = f.client.generate(); await until(() => f.state.posts === 1);
  const controller = new AbortController(), second = f.client.generate({ signal: controller.signal }); await until(() => f.gate.info().queued === 1); controller.abort(); await assert.rejects(second, error => error.mediaRequestNotSent === true); assert.equal(f.state.posts, 1);
  f.finish('controlled_1'); await first; assert.equal(f.gate.info().active, 0);
});

test('admit is reentrant before durable checkpoint, wrappedgenerate does not deadlock on the same slot', async t => {
  const f = await setup(t, 1); let checkpoint = 0;
  const work = f.gate.admit(async () => { checkpoint++; return f.client.generate(); }); await until(() => f.state.posts === 1); f.finish('controlled_1'); await work; assert.equal(checkpoint, 1); assert.equal(f.state.peak, 1);
});

test('cancelled submitted task retains lease across restart, pauses creates and query reuses/releases original hashedID', async t => {
  const f = await setup(t, 1), controller = new AbortController(); let confirmed;
  const original = withOwner('alice', () => f.client.generate({ signal: controller.signal, onSubmitted: taskId => { confirmed = taskId; } }));
  await until(() => !!confirmed); controller.abort(); await assert.rejects(original); assert.equal(f.gate.info().unresolved, 1);
  const held = await readFile(join(f.dataDir, 'media-generation-leases.json'), 'utf8'); assert(!held.includes(confirmed)); assert.match(held, /"taskKey":"[a-f0-9]{64}"/);
  await assert.rejects(f.client.generate(), error => error.code === 'MEDIA_GENERATION_UNCERTAIN' && error.mediaRequestNotSent); assert.equal(f.state.posts, 1);
  const restored = new MediaConcurrency({ dataDir: f.dataDir, maximum: f.gate.maximum }); await restored.ready(); t.after(() => restored.close()); assert.equal(restored.info().unresolved, 1);
  const queryClient = restored.wrapClient({ async waitForTask({ taskId }) { return { taskId }; } }, { kind: 'video', identity });
  await withOwner('bob', () => queryClient.waitForTask({ taskId: confirmed })); assert.equal(restored.info().unresolved, 1, 'other owner cannot release a lease');
  await withOwner('alice', () => queryClient.waitForTask({ taskId: confirmed })); assert.equal(restored.info().unresolved, 0); assert.equal(f.state.posts, 1);
  const stored = await readFile(join(f.dataDir, 'media-generation-leases.json'), 'utf8'); assert(!stored.includes(confirmed), 'only task ID digests are persisted');
  f.finish('controlled_1');
});

test('unknownPOST withoutID remains failclosed after restart, no arbitrary query frees it', async t => {
  const f = await setup(t, 1); f.state.networkFailure = true;
  await assert.rejects(f.client.generate(), /connection lost/); assert.equal(f.state.posts, 1); assert.equal(f.gate.info().unresolved, 1);
  const restored = new MediaConcurrency({ dataDir: f.dataDir, maximum: f.gate.maximum }); await restored.ready(); t.after(() => restored.close());
  const other = restored.wrapClient({ async generate() { assert.fail('must not submit'); }, async waitForTask() { return {}; } }, { kind: 'video', identity });
  await other.waitForTask({ taskId: 'unrelated' }); assert.equal(restored.info().unresolved, 1); await assert.rejects(other.generate(), error => error.code === 'MEDIA_GENERATION_UNCERTAIN');
});

test('explicit known rejection releases, persistence failure beforePOST sends zero requests', async t => {
  const f = await setup(t); f.state.reject = true; await assert.rejects(f.client.generate(), error => error instanceof MetasoSubmissionRejectedError); assert.equal(f.gate.info().unresolved, 0);
  const g = new MediaConcurrency(); g.persist = async () => { throw new Error('controlled disk failure'); };
  let posts = 0; const fetcher = g.fetch(async () => { posts++; return json({}); }); const client = g.wrapClient({ generate: () => fetcher('https://controlled.invalid/v2/video_generation', { method: 'POST' }) }, { kind: 'video', identity });
  await assert.rejects(client.generate(), error => error.mediaRequestNotSent); assert.equal(posts, 0); assert.equal(g.info().unresolved, 0);
});

test('known terminalfailed query releases but running query/network failure retains unresolved occupancy', async t => {
  const f = await setup(t), controller = new AbortController(); let id;
  const first = f.client.generate({ signal: controller.signal, onSubmitted: taskId => { id = taskId; } }); await until(() => !!id); controller.abort(); await assert.rejects(first);
  await assert.rejects(f.client.waitForTask({ taskId: id })); assert.equal(f.gate.info().unresolved, 1);
  f.state.queryFailure = true; await assert.rejects(f.client.waitForTask({ taskId: id })); assert.equal(f.gate.info().unresolved, 0); f.finish(id);
});

test('local processing limits2 while remote16 parents can dispatch children without nesting top-levelqueue', async () => {
  const local = new ResourceSlots(2), queue = new TaskQueue(), remote = new MediaConcurrency(); let active = 0, peak = 0;
  const jobs = Array.from({ length: 16 }, (_, i) => queue.enqueue('parent-' + i, () => Promise.all(Array.from({ length: 2 }, () => remote.admit(() => local.run(async () => { active++; peak = Math.max(peak, active); await tick(); active--; }))))));
  await Promise.all(jobs); assert.equal(peak, 2); assert.equal(remote.info().active, 0); assert.equal(queue.info().active, 0); await queue.close(); await remote.close();
  await Promise.all(Array.from({ length: 3 }, () => runLocalMedia(async () => { assert(localMediaInfo().active <= 2); await tick(); }))); assert.equal(localMediaInfo().active, 0);
  assert.throws(() => new TaskQueue({ concurrency: 17 }), /1–16/); assert.equal(new TaskQueue().concurrency, 16);
});

test('oneunknown occupies onlyoneslot, unrelated newrequests continue in remaining15 capacity', async t => {
 const f=await setup(t);f.state.networkFailure=true;await assert.rejects(f.client.generate());assert.equal(f.gate.info().unresolved,1);assert.equal(f.gate.info().creationPaused,false);f.state.networkFailure=false;
 const jobs=Array.from({length:16},()=>f.client.generate());await until(()=>f.state.posts===16);assert.equal(f.gate.info().active,15);assert.equal(f.gate.info().queued,1);for(let i=2;i<=16;i++)f.finish('controlled_'+i);await until(()=>f.state.posts===17);f.finish('controlled_17');await Promise.all(jobs);assert.equal(f.state.peak,15);assert.equal(f.gate.info().unresolved,1);
});

test('health exposes only enforced nonsecret runtime capacities; top-level configuration rejects17', async t => {
 const dataDir=await mkdtemp(join(tmpdir(),'yunshu-runtime-capacity-'));const app=await createApp({dataDir});t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});const {port}=await app.listen(0);const health=await fetch('http://127.0.0.1:'+port+'/api/health').then(r=>r.json());
 assert.equal(health.runtime.tasks.concurrency,16);assert.equal(health.runtime.generation.maximum,16);assert.equal(health.runtime.localMedia.maximum,2);assert.doesNotMatch(JSON.stringify(health),/ownerId|identity|taskKey|apiKey|baseUrl/);await assert.rejects(createApp({dataDir:join(dataDir,'rejected'),taskConcurrency:17}),/1–16/);
});

test('billing boundary fails beforefetch: noPOST and nofalse unresolved lease, same checkpoint remains explicitly unsent', async () => {
 const gate=new MediaConcurrency();let posts=0;const request=gate.fetch(trackSubmissionFetch(async()=>{posts++;return json({});}));const client=gate.wrapClient({generate:()=>request('https://controlled.invalid/v2/video_generation',{method:'POST'})},{kind:'video',identity});
 await assert.rejects(withSubmissionTracking(()=>{throw new Error('controlled billing persistence');},()=>client.generate()),error=>error.mediaRequestNotSent===true);assert.equal(posts,0);assert.equal(gate.info().unresolved,0);await gate.close();
});

test('realQuotaFallback adapter maps prefixedID to rawquery ID; definitivefailed query releases knownlease withoutanotherPOST', async t => {
 const f=await setup(t);let creates=0,mode='network',confirmed;
 const provider=createProvider({mode:'live',dataDir:f.dataDir,mediaConcurrency:f.gate,config:{imageProvider:'poryf',imageBaseUrl:'https://primary.invalid/v1',imageKey:'synthetic-primary',imageModel:'gpt-image-2',imageFallbackBaseUrl:'https://secondary.invalid/v1',imageFallbackKey:'synthetic-secondary',pollMs:1,timeoutMs:1000},fetchImpl:async(url,options)=>{
   if(String(url).startsWith('https://primary.invalid'))return new Response(JSON.stringify({error:{code:'insufficient_user_quota'}}),{status:429,headers:{'content-type':'application/json'}});
   if(options.method==='POST'){creates++;return json({id:'raw-known',status:'queued'});}
   if(mode==='network')throw new TypeError('controlled readlost');return json({id:'raw-known',status:'failed',error:{message:'controlled failed'}});
 }});
 await assert.rejects(provider.image.generate({prompt:'controlled',onSubmitted:id=>{confirmed=id;}}));assert.equal(confirmed,'toapis_raw-known');assert.equal(f.gate.info().unresolved,1);assert.equal(creates,1);
 mode='failed';await assert.rejects(provider.image.waitForTask({taskId:confirmed}));assert.equal(f.gate.info().unresolved,0);assert.equal(creates,1);
});

test('firstgroup failure stops queued siblings beforePOST; independent groups remain usable, firstunknown error is never markedunsent', async () => {
 const gate=new MediaConcurrency({maximum:1});let posts=0;const request=gate.fetch(trackSubmissionFetch(async()=>{posts++;return json({});}));const client=gate.wrapClient({generate:()=>request('https://controlled.invalid/v2/video_generation',{method:'POST'})},{kind:'video',identity});
 const results=await withMediaAdmissionGroup(()=>withSubmissionTracking(()=>{throw new Error('controlled boundary write');},()=>Promise.allSettled([client.generate(),client.generate()])));
 assert.equal(posts,0);assert(results.every(result=>result.status==='rejected'));assert.equal(results[1].reason.code,'MEDIA_GROUP_STOPPED');assert.equal(gate.info().unresolved,0);
 await client.generate();assert.equal(posts,1,'a new independent request is allowed');await gate.close();
 const unknownGate=new MediaConcurrency({maximum:1}), original=new TypeError('controlled unknownPOST');const failFetch=unknownGate.fetch(async()=>{throw original;});const unknownClient=unknownGate.wrapClient({generate:()=>failFetch('https://controlled.invalid/v2/video_generation',{method:'POST'})},{kind:'video',identity});
 const unresolved=await withMediaAdmissionGroup(()=>Promise.allSettled([unknownClient.generate(),unknownClient.generate()]));assert.equal(unresolved[0].reason,original);assert.notEqual(original.mediaRequestNotSent,true);assert.equal(unresolved[1].reason.mediaRequestNotSent,true);assert.equal(unknownGate.info().unresolved,1);await unknownGate.close();
});
