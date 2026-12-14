import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { MediaFiles, findFfmpeg } from './providers/media-files.mjs';

const run = promisify(execFile);

test('H3真实本地短尾拼接失败后跨重启复用原段，按首段像素合成16秒且不重复提交', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-h3-local-proof-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  await mkdir(join(dataDir, 'outputs'));
  const ffmpeg = await findFfmpeg();
  try { await run(ffmpeg, ['-version']); } catch { t.skip('此回归需要本地 FFmpeg'); return; }
  const source = async (duration, color) => {
    const path = join(dataDir, `${color}.mp4`);
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=64x36:rate=30`, '-t', String(duration), '-c:v', 'libx264', '-preset', 'ultrafast', path], { timeout: 20000 });
    return await readFile(path);
  };
  const sources = { 15: await source(15, 'red'), 4: await source(4, 'blue') };
  const records = new Map(); let submissions = 0, estimates = 0, polls = 0;
  const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(address);
    if (url.hostname === 'artifacts.example.invalid') {
      const taskId = url.pathname.slice(1).replace(/\.mp4$/, ''); return new Response(sources[records.get(taskId).duration], { headers: { 'content-type': 'video/mp4' } });
    }
    assert.equal(url.hostname, 'upstream.example.invalid', 'test must never reach another host');
    if (url.pathname === '/v1/pricing-estimate') {
      estimates++; const body = JSON.parse(options.body), seconds = Number(body.params.duration);
      return json({ effective_total_rmb: seconds * .01, required_freeze_rmb: seconds * .01, billing_mode: 'fixed_amount', price_basis: { output_duration_sec: seconds }, channels: [{ lane: 'minimax-h3@FIXTURE:default', is_delivery_head: true }] });
    }
    if (url.pathname === '/v1/videos/generations') {
      const body = JSON.parse(options.body), id = `h3_proof_${++submissions}`; records.set(id, { duration: Number(body.duration), clientRequestId: body.client_request_id }); return json({ task_id: id, status: 'pending' });
    }
    const id = /^\/v1\/tasks\/(h3_proof_\d+)$/.exec(url.pathname)?.[1];
    if (id) {
      polls++;
      assert([...app.store.maps.creativeJobs.values()].some(task => Object.values(task.checkpoint?.taskIds || {}).includes(id)), 'original upstream ID must be durable before polling');
      return json({ task_id: id, status: 'completed', is_final: true, output_url: `https://artifacts.example.invalid/${id}.mp4`, billing: { actual_cost_credits: 0.1 } });
    }
    assert.fail(`unrecognized fixture endpoint ${url.pathname}`);
  };
  const media = new MediaFiles({ dataDir, ffmpegPath: ffmpeg, fetchImpl });
  const compose = media.composeClips.bind(media); let failCompositionOnce = true;
  media.composeClips = async (...args) => { if (failCompositionOnce) { failCompositionOnce = false; throw new Error('controlled local compositor interruption'); } return compose(...args); };
  const config = { ycapi: { enabled: true, apiKey: 'synthetic-h3-fixture-not-live', baseUrl: 'https://upstream.example.invalid', pollMs: 1, timeoutMs: 1000, maxWaitMs: 2000 }, commerce: { billing: { enabled: false } } };
  const startApp = async () => { app = await createApp({ dataDir, providerMode: 'live', providerConfig: config, fetchImpl, mediaFiles: media, ossArtifactBridge: null }); await app.listen(0); };
  await startApp();
  const api = async (path, body, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value;
  };
  const wait = async id => { for (let i = 0; i < 500; i++) { const value = await api(`/creative/jobs/${id}`); if (!['queued', 'running'].includes(value.status)) return value; await delay(10); } assert.fail('local H3 proof timed out'); };
  const input = { tool: 'video', prompt: 'Two approved color shots', assetIds: [], settings: { modelId: 'ycapi-minimax-h3', targetDuration: 16, providerParams: { mode: 'text-to-video', duration: 15, resolution: '2k', aspect_ratio: '16:9', count: 1 } } };
  const quote = await api('/creative/quote', input); assert.equal(quote.pricing.totalRmb, 1.79);
  const started = await api('/creative/jobs', { ...input, quoteFingerprint: quote.fingerprint }, 202);
  const interrupted = await wait(started.id); assert.equal(interrupted.status, 'failed'); assert.equal(submissions, 2); assert.equal(interrupted.outputs.length, 2);
  const originalIds = Object.values(app.store.maps.creativeJobs.get(started.id).checkpoint.taskIds);
  const priorEstimates = estimates, priorPolls = polls;
  await app.close(); app = null; await startApp();
  await api(`/creative/jobs/${started.id}/resume`, {}, 202);
  const finished = await wait(started.id); assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.outputs.length, 3); assert.equal(finished.outputs[0].outputRole, 'final');
  assert.equal(submissions, 2); assert.equal(estimates, priorEstimates); assert.equal(polls, priorPolls, 'saved original segments require neither polling nor re-generation');
  assert.deepEqual(Object.values(app.store.maps.creativeJobs.get(started.id).checkpoint.taskIds), originalIds);
  const finalAsset = finished.outputs[0]; assert.equal(finalAsset.width, 64); assert.equal(finalAsset.height, 36);
  const name = `${crypto.randomUUID()}.mp4`; await writeFile(join(dataDir, 'outputs', name), await readFile(join(dataDir, 'assets', finalAsset.id)));
  const probe = await media.probeOutput({ name }), picture = await media.probeVideoTrack({ name });
  assert.equal(picture.duration, 16); assert.equal(picture.packets, 480); assert.equal(probe.width, 64); assert.equal(probe.height, 36); assert.equal(probe.audio, true);
});

test('H3真实HTTP静音：单段去音失败恢复不重发，4秒与16秒拼接均实际无音轨并保像素', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-h3-silent-proof-')); let app;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const ffmpeg = await findFfmpeg();
  const sources = {};
  for (const seconds of [4, 15]) {
    const path = join(dataDir, `synthetic-with-audio-${seconds}.mp4`);
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=green:size=64x36:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path], { timeout: 20000 });
    sources[seconds] = await readFile(path);
  }
  const receipts = new Map(); let submits = 0, estimates = 0;
  const json = value => Response.json(value);
  const fetchImpl = async (address, options = {}) => {
    const url = new URL(address);
    if (url.hostname === 'silent-artifacts.example.invalid') return new Response(sources[receipts.get(url.pathname.slice(1)).duration], { headers: { 'content-type': 'video/mp4' } });
    assert.equal(url.hostname, 'silent-upstream.example.invalid', 'only controlled fixture endpoints are permitted');
    if (url.pathname === '/v1/pricing-estimate') {
      estimates++; const { params } = JSON.parse(options.body), seconds = Number(params.duration);
      assert.equal(params.generate_audio, undefined); assert.equal(params.audio, undefined);
      return json({ effective_total_rmb: seconds * .01, required_freeze_rmb: seconds * .01, billing_mode: 'fixed_amount', price_basis: { output_duration_sec: seconds }, channels: [{ lane: 'minimax-h3@SILENT:fixture', is_delivery_head: true }] });
    }
    if (url.pathname === '/v1/videos/generations') {
      const body = JSON.parse(options.body), id = `silent_${++submits}`;
      assert.equal(body.generate_audio, undefined); assert.equal(body.audio, undefined);
      receipts.set(id, { duration: Number(body.duration), body }); return json({ task_id: id, status: 'pending' });
    }
    const id = /^\/v1\/tasks\/(silent_\d+)$/.exec(url.pathname)?.[1];
    if (id) return json({ task_id: id, status: 'completed', is_final: true, output_url: `https://silent-artifacts.example.invalid/${id}`, billing: { actual_cost_rmb: receipts.get(id).duration * .01 } });
    assert.fail(`unexpected fixture endpoint ${url.pathname}`);
  };
  const media = new MediaFiles({ dataDir, ffmpegPath: ffmpeg, fetchImpl }), mute = media.mute.bind(media);
  let interruptMuteOnce = true;
  media.mute = async (...args) => { if (interruptMuteOnce) { interruptMuteOnce = false; throw new Error('controlled local audio-removal interruption'); } return mute(...args); };
  app = await createApp({ dataDir, providerMode: 'live', providerConfig: { ycapi: { enabled: true, apiKey: 'synthetic-silence-not-live', baseUrl: 'https://silent-upstream.example.invalid', pollMs: 1, timeoutMs: 1000, maxWaitMs: 2000 }, commerce: { billing: { enabled: false } } }, fetchImpl, mediaFiles: media, ossArtifactBridge: null });
  await app.listen(0); const base = `http://127.0.0.1:${app.server.address().port}/api`;
  const api = async (path, body, status = 200) => { const response = await fetch(base + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value; };
  const wait = async id => { for (let index = 0; index < 400; index++) { const task = await api(`/creative/jobs/${id}`); if (!['queued', 'running'].includes(task.status)) return task; await delay(10); } assert.fail('controlled silent task timed out'); };
  for (const targetDuration of [4, 16]) {
    const input = { tool: 'video', prompt: 'A synthetic green test card', assetIds: [], settings: { modelId: 'ycapi-minimax-h3', targetDuration, audio: false, providerParams: { mode: 'text-to-video', duration: String(Math.min(15, targetDuration)), resolution: '2k', aspect_ratio: '16:9', count: 1 } } };
    const quote = await api('/creative/quote', input), created = await api('/creative/jobs', { ...input, quoteFingerprint: quote.fingerprint }, 202);
    let finished = await wait(created.id);
    if (targetDuration === 4) {
      assert.equal(finished.status, 'failed'); assert.equal(submits, 1); assert.equal(finished.recovery.requiresNewSubmissions, false);
      const quotedBefore = estimates;
      await api(`/creative/jobs/${created.id}/resume`, {}, 202); finished = await wait(created.id);
      assert.equal(submits, 1, 'local audio-removal recovery must not create another video'); assert.equal(estimates, quotedBefore, 'query-only recovery keeps the original quote');
    }
    assert.equal(finished.status, 'succeeded', finished.error); assert.equal(finished.settings.audio, false);
    const response = await fetch(base + `/assets/${finished.outputs[0].id}/file`); assert.equal(response.status, 200);
    const name = `${crypto.randomUUID()}.mp4`; await writeFile(join(dataDir, 'outputs', name), new Uint8Array(await response.arrayBuffer()));
    const actual = await media.probeOutput({ name }), picture = await media.probeVideoTrack({ name });
    assert.equal(actual.audio, false); assert.equal(actual.width, 64); assert.equal(actual.height, 36); assert.equal(picture.duration, targetDuration); assert.equal(picture.packets, targetDuration * 30);
    await run(ffmpeg, ['-v', 'error', '-i', join(dataDir, 'outputs', name), '-f', 'null', '-'], { timeout: 20000 });
  }
  assert.equal(submits, 3, 'one4-second task plus the15+4-second staged film, with no repeated generation');
});
