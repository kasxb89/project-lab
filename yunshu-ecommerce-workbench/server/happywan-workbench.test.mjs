import { testScratchRoot } from './testing/owned-task-scratch.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, lstat, readdir, unlink, rmdir, statfs } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createCreativeTools } from './creative-tools.mjs';
import { OwnedMap } from './tenant-context.mjs';

const scratch = join(testScratchRoot(), 'happywan-workbench');
const registryPath = join(scratch, 'task.json');
const secret = 'fixture-happywan-workbench-private-key';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6HhoAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = value => ({ dev: value.dev, inode: value.ino, uid: value.uid, ctimeMs: value.ctimeMs });
let registry, beforeFree;
const saveRegistry = () => writeFile(registryPath, JSON.stringify(registry, null, 2) + '\n');

before(async () => {
  await mkdir(scratch, { recursive: true });
  const entries = await readdir(scratch);
  assert(entries.every(name => name === 'task.json'), '未知叶子不得作为测试缓存清理');
  const stat = await lstat(scratch); assert(stat.isDirectory() && !stat.isSymbolicLink());
  const fs = await statfs(scratch); beforeFree = fs.bavail * fs.bsize;
  registry = { task_id: 'happywan-workbench-adapter-integration', purpose: 'In-memory workbench tests with synthetic PNG/MP4 and mocked supplier only', status: 'active', ephemeral_disposable: true, origin: 'server/happywan-workbench.test.mjs', identity: identity(stat), generated_paths: [] };
  await saveRegistry();
});

after(async () => {
  const fs = await statfs(scratch);
  registry.status = registry.generated_paths.every(item => item.status === 'cleaned') ? 'closed' : 'active';
  registry.observed_free_delta_bytes = fs.bavail * fs.bsize - beforeFree;
  await saveRegistry();
});

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const draft = (model = 'happywan', extra = {}) => ({ tool: 'video', prompt: '白色咖啡杯在自然光下缓慢旋转，保持商品外观', assetIds: [], settings: { modelId: model, ratio: '16:9', resolution: '720p', duration: 5, audio: false }, ...extra });

async function fixture(t, knobs = {}) {
  const dataDir = await mkdtemp(join(scratch, 'run-'));
  const record = { path: dataDir, origin: 'Fresh synthetic in-memory workbench; generated assets only', ephemeral_disposable: true, identity: identity(await lstat(dataDir)), status: 'active', leaves: [] };
  registry.generated_paths.push(record); await saveRegistry();
  const maps = { assets: new Map(), records: new Map(), creativeJobs: new Map() };
  const state = { calls: [], persists: [], duration: knobs.duration ?? 5, postStatus: knobs.postStatus, postNetwork: knobs.postNetwork, postTimeout: knobs.postTimeout, queryNetwork: knobs.queryNetwork, queryStatus: knobs.queryStatus ?? 'SUCCEEDED', preserves: 0, probes: 0 };
  const store = { maps, ...Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, new OwnedMap(map)])), async persist() { state.persists.push(structuredClone([...maps.creativeJobs.values()])); } };
  t.after(async () => {
    // No recursive deletion: each known generated asset must match our exact
    // synthetic bytes and owner, then its registered identity is checked again.
    const entries = await readdir(dataDir);
    assert(entries.every(name => name === 'assets'), '未知测试目录暂留');
    if (entries.includes('assets')) {
      const dir = join(dataDir, 'assets'), dirStat = await lstat(dir);
      assert(dirStat.isDirectory() && !dirStat.isSymbolicLink());
      for (const name of await readdir(dir)) {
        const path = join(dir, name), asset = maps.assets.get(name), stat = await lstat(path);
        assert(asset && stat.isFile() && !stat.isSymbolicLink() && stat.uid === process.getuid());
        const bytes = await readFile(path), sha256 = digest(bytes);
        assert([digest(png), digest(mp4)].includes(sha256));
        const leaf = { path, identity: identity(stat), sha256, size: stat.size, origin: 'Registered synthetic source or generated asset bytes', ephemeral_disposable: true };
        record.leaves.push(leaf); await saveRegistry();
        const current = await lstat(path); assert.deepEqual(identity(current), leaf.identity);
        assert.equal(digest(await readFile(path)), sha256); await unlink(path); leaf.status = 'cleaned';
      }
      await rmdir(dir);
    }
    const current = await lstat(dataDir);
    assert.equal(current.dev, record.identity.dev); assert.equal(current.ino, record.identity.inode); assert.equal(current.uid, record.identity.uid);
    await rmdir(dataDir); record.status = 'cleaned'; await saveRegistry();
  });
  const config = { modelRoutes: Object.fromEntries(['happywan', 'happywan-prime'].map(model => [model, { protocol: 'happywan-videos', model, apiKey: secret, baseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1' }])), pollMs: 1, timeoutMs: knobs.timeoutMs ?? 1000 };
  const media = {
    async ready() {},
    async image() { return { bytes: png, name: 'reference.png', mime: 'image/png' }; },
    async download(url, kind) { assert.equal(kind, 'video'); assert.equal(url, 'https://result.example.test/happywan.mp4'); return { bytes: mp4, mime: 'video/mp4' }; },
    async preserveNativeOutput(output) { state.preserves++; return output; },
    async probeOutput() { state.probes++; return { duration: state.duration + (knobs.probeExtra || 0), width: 1280, height: 720, audio: false }; },
    ...(knobs.videoTrackExtra !== undefined ? { async probeVideoTrack() { return { duration: state.duration + knobs.videoTrackExtra }; } } : {}),
    async normalizeClip() { assert.fail('HappyWan 实际输出不能按用户目标时长裁剪'); },
  };
  const fetchImpl = async (address, options) => {
    assert.equal(new URL(address).origin, 'https://maas.qianwenaiapi.com');
    assert.equal(new Headers(options.headers).get('Authorization'), `Bearer ${secret}`);
    state.calls.push({ address, method: options.method, ...(options.body ? { body: JSON.parse(options.body) } : {}) });
    if (options.method === 'POST') {
      if (state.postStatus) return json({ message: secret }, state.postStatus);
      if (state.postNetwork) throw new Error(secret);
      if (state.postTimeout) return new Promise((_resolve, reject) => { options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }); });
      return json({ output: { task_id: 'happywan_workbench_task', task_status: 'PENDING' } });
    }
    if (state.queryNetwork) { state.queryNetwork = false; throw new Error(secret); }
    return json({ output: { task_id: 'happywan_workbench_task', task_status: state.queryStatus, ...(state.queryStatus === 'SUCCEEDED' ? { video_url: 'https://result.example.test/happywan.mp4' } : { message: secret }) }, ...(state.queryStatus === 'SUCCEEDED' ? { usage: { input_video_duration: 0, output_video_duration: state.duration, SR: 720 } } : {}) });
  };
  const runner = createCreativeTools({ store, dataDir, config, provider: { media, info: () => ({ mode: 'live' }) }, fetchImpl });
  return { runner, store, state, dataDir, async source(kind) { const asset = { id: randomUUID(), kind: kind === 'image' ? 'product' : kind === 'video' ? 'reference' : 'audio', name: '合成测试素材', mime: kind === 'image' ? 'image/png' : kind === 'video' ? 'video/mp4' : 'audio/wav', ...(kind !== 'image' ? { duration: 5 } : {}) }; store.assets.set(asset.id, asset); return asset; }, task(input = draft()) { const task = runner.validate(input); store.creativeJobs.set(task.id, task); return task; } };
}

for (const model of ['happywan', 'happywan-prime']) test(`${model}: workbench route saves local output and actual-output billing after one submit`, async t => {
  const f = await fixture(t), source = await f.source('image');
  const task = f.task(draft(model, { assetIds: [source.id] }));
  const result = await f.runner.execute(task);
  assert.deepEqual(f.state.calls.map(call => call.method), ['POST', 'GET']);
  assert.equal(f.state.calls[0].body.model, model); assert.equal(f.state.calls[0].body.parameters.reference_task_type, 'reference');
  assert.equal(f.state.calls[0].body.input.media[0].url, `data:image/png;base64,${png.toString('base64')}`);
  assert.equal(task.checkpoint.taskIds.video, 'happywan_workbench_task'); assert.deepEqual(task.checkpoint.pending, {});
  assert.equal(result.outputs.length, 1); const asset = result.outputs[0]; assert.equal(asset.mime, 'video/mp4'); assert.equal(asset.duration, 5); assert.equal(asset.ownerId, 'local');
  assert.deepEqual(await readFile(join(f.dataDir, 'assets', asset.id)), mp4);
  assert.deepEqual(result.metadata.nativeBilling, { rule: 'actual_output', actualDuration: 5, reservedDuration: 5, inputVideoDuration: 0, resolution: '720p' });
  assert.equal(result.metadata.pipeline, 'happywan-videos-single'); assert.equal(f.state.preserves, 1); assert.equal(f.state.probes, 1);
  assert(!JSON.stringify({ task, result, snapshots: f.state.persists }).includes(secret));
});

test('45 seconds is accepted and produced without splitting; >45 and timed-media references fail before any submit', async t => {
  const f = await fixture(t, { duration: 45 }), task = f.task(draft('happywan', { settings: { ...draft().settings, duration: 45 } }));
  assert.equal(task.settings.duration, 45); await f.runner.execute(task);
  assert.deepEqual(f.state.calls.map(call => call.method), ['POST', 'GET']); assert.equal(f.state.calls[0].body.parameters.duration, 45); assert.equal(task.videoPlan.length, 1);
  for (const duration of [46, 60]) assert.throws(() => f.runner.validate(draft('happywan', { settings: { ...draft().settings, duration } })), { code: 'MODEL_CAPABILITY_MISMATCH' });
  for (const kind of ['video', 'audio']) { const source = await f.source(kind); assert.throws(() => f.runner.validate(draft('happywan', { assetIds: [source.id] })), { code: 'MODEL_INPUT_UNSUPPORTED' }); }
  assert.equal(f.state.calls.length, 2);
});

test('a single 24fps boundary frame preserves the real clip while billing provider-reported seconds', async t => {
  const f=await fixture(t,{duration:4,probeExtra:1/24}),task=f.task(draft('happywan',{settings:{...draft().settings,duration:4}}));
  const result=await f.runner.execute(task);
  assert.equal(result.outputs[0].duration,4+1/24);
  assert.equal(result.metadata.nativeBilling.actualDuration,4);
  assert.deepEqual(f.state.calls.map(call=>call.method),['POST','GET']);
  const over=await fixture(t,{duration:4,probeExtra:0.1}),bad=over.task(draft('happywan',{settings:{...draft().settings,duration:4}}));
  await assert.rejects(over.runner.execute(bad),{code:'INVALID_OUTPUT'});
  const padded=await fixture(t,{duration:4,probeExtra:0.085,videoTrackExtra:1/24}),audio=padded.task(draft('happywan',{settings:{...draft().settings,duration:4,audio:true}}));
  const kept=await padded.runner.execute(audio);
  assert.equal(kept.outputs[0].duration,4.085);
  assert.equal(kept.metadata.nativeBilling.actualDuration,4);
});

test('confirmed supplier failure persists refundable evidence tied to the saved original task ID', async t => {
  const f = await fixture(t, { queryStatus: 'FAILED' }), task = f.task();
  await assert.rejects(f.runner.execute(task), error => error.code === 'MODEL_TASK_FAILED' && error.taskId === 'happywan_workbench_task' && !error.message.includes(secret));
  assert.equal(task.checkpoint.taskIds.video, 'happywan_workbench_task');
  assert.deepEqual(task.metadata.nativeBilling, { rule: 'actual_output', status: 'FAILED', taskId: task.checkpoint.taskIds.video });
  assert.deepEqual(f.state.calls.map(call => call.method), ['POST', 'GET']); assert.equal(f.store.assets.size, 0);
});

test('explicit HTTP400 submit rejection releases pending without creating refund evidence for an accepted task', async t => {
  const f = await fixture(t, { postStatus: 400 }), task = f.task();
  await assert.rejects(f.runner.execute(task), error => error.code === 'MODEL_REQUEST_FAILED' && !error.message.includes(secret));
  assert.deepEqual(task.checkpoint.pending, {}); assert.deepEqual(task.checkpoint.taskIds, {}); assert.equal(task.metadata.nativeBilling, undefined);
  assert.deepEqual(f.state.calls.map(call => call.method), ['POST']);
});

for (const mode of ['postStatus', 'postNetwork', 'postTimeout']) test(`${mode}: ambiguous submit retains pending and refuses automatic resubmission`, async t => {
  const f = await fixture(t, { [mode]: mode === 'postStatus' ? 500 : true, timeoutMs: mode === 'postTimeout' ? 20 : 1000 }), task = f.task();
  await assert.rejects(f.runner.execute(task), error => !error.message.includes(secret));
  assert.equal(task.checkpoint.pending.video, true); assert.deepEqual(task.checkpoint.taskIds, {}); assert.equal(task.metadata.nativeBilling, undefined);
  await assert.rejects(f.runner.resume(task), error => ['AMBIGUOUS_UPSTREAM_SUBMISSION', 'RECOVERY_TASK_ID_MISSING'].includes(error.code));
  assert.deepEqual(f.state.calls.map(call => call.method), ['POST']);
});

test('resume after a known task query interruption performs GET only and saves the original result', async t => {
  const f = await fixture(t, { queryNetwork: true }), task = f.task();
  await assert.rejects(f.runner.execute(task), error => error.code === 'MODEL_CONNECTION_FAILED');
  assert.equal(task.checkpoint.taskIds.video, 'happywan_workbench_task'); assert.equal(task.checkpoint.pending.video, true);
  const result = await f.runner.resume(task);
  assert.deepEqual(f.state.calls.map(call => call.method), ['POST', 'GET', 'GET']);
  assert.equal(result.outputs.length, 1); assert.equal(task.checkpoint.taskIds.video, 'happywan_workbench_task'); assert.equal(result.metadata.nativeBilling.rule, 'actual_output');
});

test('expired supplier task never writes confirmed-failure refund evidence or repeats its submit', async t => {
  const f = await fixture(t, { queryStatus: 'UNKNOWN' }), task = f.task();
  await assert.rejects(f.runner.execute(task), { code: 'MODEL_TASK_UNCONFIRMED' });
  assert.equal(task.metadata.nativeBilling, undefined); assert.equal(task.checkpoint.pending.video, true);
  await assert.rejects(f.runner.resume(task), { code: 'MODEL_TASK_UNCONFIRMED' });
  assert.deepEqual(f.state.calls.map(call => call.method), ['POST', 'GET', 'GET']);
});
