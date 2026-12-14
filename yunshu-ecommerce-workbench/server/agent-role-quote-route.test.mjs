import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app.mjs';
import { createYcapiCatalog } from './ycapi-catalog.mjs';
import { validateAgentPlan } from './agent-workflow.mjs';
import { findFfmpeg } from './providers/media-files.mjs';
const run = promisify(execFile);

test('real Agent route quoteAgentTask retains explicit MJ roles through actual media probing, creative parse and synthetic upstream quote', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-agent-roles-route-')), calls = [];
  const config = { textKey: 'synthetic-role-route-no-text-submission', ycapi: { apiKey: 'synthetic-role-route-no-real-provider' } };
  const app = await createApp({ dataDir, providerMode: 'live', providerConfig: config, fetchImpl: async (url, options = {}) => {
    const path = new URL(url).pathname;
    if (path === '/v1/files') { calls.push({ path }); return Response.json({ url: 'https://owned-upload.example.invalid/reference-' + calls.length + '.png' }); }
    if (path === '/v1/pricing-estimate') { const body = JSON.parse(options.body); calls.push({ path, body }); return Response.json({ effective_total_rmb: .2, required_freeze_rmb: .2, billing_mode: 'fixed_amount', price_basis: { billing_unit: 'per_call' }, channels: [{ lane: 'mj_imagine@TEST:default', is_delivery_head: true }] }); }
    assert.fail('This test prohibits every real or synthetic generation/text submission: ' + path);
  } });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + (await app.listen(0)).port;
  const api = async (path, body, expected = 200) => { const response = await fetch(base + '/api' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const value = await response.json(); assert.equal(response.status, expected, JSON.stringify(value)); return value; };
  const { stdout: png } = await run(await findFfmpeg(), ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=512x512', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'], { encoding: 'buffer', timeout: 10000, maxBuffer: 1024 * 1024 });
  const assets = Array.from({ length: 2 }, (_, index) => ({ id: crypto.randomUUID(), kind: 'product', name: 'owned-' + index + '.png', mime: 'image/png', size: png.length, width: 512, height: 512, url: '/unused-local-only', createdAt: new Date().toISOString() }));
  for (const asset of assets) { await writeFile(join(dataDir, 'assets', asset.id), png); app.store.assets.set(asset.id, asset); } await app.store.persist();
  const selected = assets.map(asset => asset.id), roles = { [selected[0]]: 'character-reference', [selected[1]]: 'style-reference' };
  const session = await api('/agent/sessions', { prompt: 'MJ v6 使用所选角色和风格参考', assetIds: selected, approvalMode: 'request' }, 201);
  // Seed a validated already-reviewed plan, keeping planning unsubmitted. The
  // HTTP execution approval below exercises the real private quoteAgentTask.
  const catalog = createYcapiCatalog({ config }), list = catalog.list(), plan = validateAgentPlan({ summary: '只生成已确认的一张图', steps: [{ id: 'image', title: 'MJ 角色风格图片', tool: 'image', prompt: '白色陶瓷杯', assetIds: selected, assetRoles: roles, dependsOn: [], settings: { modelId: 'ycapi-mj_imagine', providerParams: { mode: 'text-to-image', version: '6', count: 1 } } }] }, selected, [...list.images, ...list.videos], [], { assets });
  const stored = app.store.records.get(session.id).data.runs[0]; stored.plan = plan; stored.steps = structuredClone(plan.steps); stored.planApproved = true; stored.executionApproved = false; stored.status = 'awaiting_approval'; stored.approvalScope = 'tools'; stored.modelBindings = { 'model:ycapi-mj_imagine': catalog.fingerprint('ycapi-mj_imagine') }; await app.store.persist();
  await api('/agent/sessions/' + session.id + '/approve', { runId: stored.id, stage: 'execute' },202);
  let pending;
  for (let index = 0; index < 100; index++) { const latest = await api('/agent/sessions/' + session.id), current = latest.runs[0]; if (current.status === 'failed') assert.fail(current.errorCode + ': ' + current.error); if (current.status === 'awaiting_tool_approval') { pending = current.pendingToolApproval; break; } await delay(5); }
  assert(pending, 'the real route reaches media approval without dispatching generation'); assert.deepEqual(pending.assetRoles, roles); assert.equal(pending.referenceCount, 2);
  const estimate = calls.find(call => call.path === '/v1/pricing-estimate'); assert(estimate); assert.equal(estimate.body.model, 'mj_imagine'); assert.equal(estimate.body.params.cref, 'https://owned-upload.example.invalid/reference-1.png'); assert.equal(estimate.body.params.sref, 'https://owned-upload.example.invalid/reference-2.png'); assert.equal(estimate.body.params.images, undefined);
  assert.equal(app.store.creativeJobs.size, 0, 'neither a planner nor a media task was created'); assert.equal(calls.filter(call => call.path === '/v1/pricing-estimate').length, 1);
});
