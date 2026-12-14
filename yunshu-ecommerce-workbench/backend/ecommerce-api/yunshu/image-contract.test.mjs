import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ToApisImageClient } from '../../../server/providers/toapis.mjs';
import * as plugin from './toapis-image-plugin.js';
import * as baseline from '../deploy/instance/toapis-image-plugin.js';

const RELAY_KEY = 'fixture-relay-key';
const VENDOR_KEY = 'fixture-vendor-key';
const MODEL = 'yunshu-internal-gpt-image-2';
const IMAGE = 'https://files.toapis.com/generated/fixture.png';
const complete = id => ({ id, object: 'generation.task', model: 'gpt-image-2', status: 'completed', result: { data: [{ url: IMAGE }] } });
const decode = body => plugin.native.decodeSubmit({ body: { kind: 'json', value: { model: MODEL, prompt: '商品主图', ...body } } });

// This fixture exercises the actual Web client over loopback HTTP and the
// uploadable plugin's real hooks. It simulates persistence; owner isolation,
// leases, settlement and the real Go host are tested separately by that host.
async function gateway(t, { pollResults } = {}) {
  const submissions = [];
  const queries = [];
  const tasks = new Map();
  const errors = [];
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    try {
      assert.equal(request.headers.authorization, `Bearer ${RELAY_KEY}`);
      if (request.method === 'POST' && request.url === '/toapis/v1/images/generations') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks));
        const intent = plugin.native.decodeSubmit({ body: { kind: 'json', value: input } });
        const context = { model: MODEL, requestBody: intent.requestBody, baseUrl: 'https://toapis.cn', apiKey: VENDOR_KEY };
        const descriptor = plugin.buildSubmitRequest(context);
        submissions.push(descriptor);
        const upstreamID = `vendor_task_${submissions.length}`;
        const parsed = plugin.parseSubmitResponse(context, { statusCode: 200, body: { id: upstreamID, object: 'generation.task', status: 'queued', progress: 0 } });
        const task = { task_id: `public_task_${submissions.length}`, status: 'SUBMITTED', progress: '0%', created_at: 123, data: parsed.taskData };
        tasks.set(task.task_id, { task, context: { taskId: parsed.taskId, apiKey: VENDOR_KEY, baseUrl: 'https://toapis.cn', state: parsed.state }, reads: 0 });
        response.end(JSON.stringify(plugin.native.renderSubmit({}, task)));
        return;
      }
      const match = /^\/toapis\/v1\/images\/generations\/([a-zA-Z0-9_-]+)$/.exec(request.url);
      const entry = match && tasks.get(match[1]);
      if (request.method !== 'GET' || !entry) {
        response.writeHead(404); response.end('{}'); return;
      }
      queries.push(plugin.buildQueryRequest(entry.context));
      const values = pollResults || [id => ({ id, object: 'generation.task', status: 'in_progress', progress: 35 }), complete];
      const makeBody = values[Math.min(entry.reads++, values.length - 1)];
      const body = makeBody(entry.context.taskId);
      const parsed = plugin.parseTaskResult(entry.context, body);
      entry.task.data = body;
      if (parsed.status !== 'UNKNOWN') entry.task.status = parsed.status;
      if (parsed.progress) entry.task.progress = parsed.progress;
      response.end(JSON.stringify(plugin.native.renderTask({}, entry.task)));
    } catch (error) {
      errors.push(error);
      response.writeHead(400);
      response.end(JSON.stringify(plugin.native.error({}, error)));
    }
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const baseUrl = `http://127.0.0.1:${server.address().port}/toapis/v1`;
  const client = new ToApisImageClient({ baseUrl, apiKey: RELAY_KEY, model: MODEL, pollMs: 1, timeoutMs: 2000 });
  return { baseUrl, client, submissions, queries, tasks, errors };
}

test('Web客户端通过云枢图片插件文生图，稳定公网结果和一次提交', async t => {
  const fixture = await gateway(t);
  const submitted = [];
  const result = await fixture.client.generate({ prompt: '商品展示图', onSubmitted: id => submitted.push(id) });
  assert.deepEqual(result, { taskId: 'public_task_1', imageUrl: IMAGE });
  assert.deepEqual(submitted, ['public_task_1']);
  assert.equal(fixture.submissions.length, 1);
  assert.deepEqual(fixture.submissions[0].body, { model: 'gpt-image-2', prompt: '商品展示图', n: 1, resolution: '2k', response_format: 'url', size: '1:1' });
  assert.equal(fixture.submissions[0].headers.Authorization, `Bearer ${VENDOR_KEY}`);
  assert.equal(fixture.queries.length, 2);
  assert.ok(fixture.queries.every(query => query.method === 'GET' && query.url === 'https://toapis.cn/v1/images/generations/vendor_task_1'));
  assert.equal(JSON.stringify(result).includes(VENDOR_KEY), false);
  assert.equal(fixture.errors.length, 0);
});

test('14张参考图保持顺序，公共HTTP/HTTPS、9:16与2K准确传给供应商', async t => {
  const fixture = await gateway(t, { pollResults: [complete] });
  const references = Array.from({ length: 14 }, (_, index) => `${index === 0 ? 'http' : 'https'}://images.example.com/reference-${index}.png`);
  await fixture.client.generate({ prompt: '保持商品外观和镜头一致', referenceUrls: references, ratio: '9:16', resolution: '2K' });
  assert.deepEqual(fixture.submissions[0].body.reference_images, references);
  assert.equal(fixture.submissions[0].body.size, '9:16');
  assert.equal(fixture.submissions[0].body.resolution, '2k');
  assert.equal(fixture.submissions[0].body.response_format, 'url');
  assert.equal(fixture.submissions[0].body.n, 1);
  assert.equal(fixture.submissions.length, 1);
});

test('未知上游状态保留原任务ID，恢复仅查询已提交任务且不重复POST', async t => {
  const fixture = await gateway(t, { pollResults: [id => ({ id, object: 'generation.task', status: 'unrecognized', progress: 99 }), complete] });
  let taskId;
  await assert.rejects(fixture.client.generate({ prompt: '可恢复图片', onSubmitted: id => { taskId = id; } }), error => error.code === 'INVALID_RESPONSE' && error.taskId === 'public_task_1');
  assert.equal(taskId, 'public_task_1');
  const entry = fixture.tasks.get(taskId);
  assert.equal(entry.task.status, 'SUBMITTED');
  const rendered = plugin.native.renderTask({}, entry.task);
  assert.equal(rendered.status, 'unknown');
  assert.equal(rendered.result, undefined);
  assert.equal(rendered.error, undefined);
  assert.deepEqual(await fixture.client.waitForTask({ taskId }), { taskId, imageUrl: IMAGE });
  assert.equal(fixture.submissions.length, 1);
  assert.equal(fixture.queries.length, 2);
  assert.ok(fixture.queries.every(query => query.url.endsWith('/vendor_task_1')));
});

test('n、15张参考图、私有地址和不支持的输出设置在上游提交之前拒绝', async t => {
  const fixture = await gateway(t);
  const privateURLs = [
    'http://127.0.0.1/a.png', 'http://127.1/a.png', 'http://2130706433/a.png', 'http://0x7f000001/a.png',
    'http://0177.0.0.1/a.png', 'http://192.168.18.5/a.png', 'http://10.0.0.1/a.png', 'http://172.16.1.1/a.png',
    'http://169.254.169.254/a.png', 'http://100.64.0.1/a.png', 'http://localhost./a.png', 'http://printer.local/a.png',
    'http://metadata.google.internal/a.png', 'http://[::1]/a.png', 'http://[::ffff:127.0.0.1]/a.png',
    'http://[fc00::1]/a.png', 'https://user:password@images.example.com/a.png', 'file:///tmp/a.png',
    'data:image/png;base64,AA==', 'https://%31%32%37.0.0.1/a.png', 'https://images.example.com\\@127.0.0.1/a.png',
  ];
  const inputs = [
    ...[0, -1, 2, '1', null].map(n => ({ n })),
    { reference_images: Array(15).fill('https://images.example.com/a.png') },
    ...privateURLs.map(url => ({ reference_images: [url] })),
    { size: '1024x1024' }, { size: '2:2' }, { size: '1:1', aspect_ratio: '9:16' },
    { resolution: '1080p' }, { response_format: 'b64_json' },
  ];
  for (const input of inputs) {
    const response = await fetch(`${fixture.baseUrl}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${RELAY_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: 'invalid input must not submit', ...input }) });
    assert.equal(response.status, 400, JSON.stringify(input));
    assert.equal((await response.text()).includes(VENDOR_KEY), false);
  }
  assert.equal(fixture.submissions.length, 0);
  assert.equal(fixture.queries.length, 0);
  assert.throws(() => plugin.buildSubmitRequest({ requestBody: { prompt: 'bypass', n: 2 } }), /one image/);
});

test('公开IP/域名允许，未知状态与伪完成均不成为可展示终态', () => {
  for (const url of ['https://8.8.8.8/a.png', 'https://[2001:4860:4860::8888]/a.png', 'https://images.example.com:8443/a.png']) assert.equal(decode({ reference_images: [url] }).requestBody.reference_images[0], url);
  const context = { taskId: 'vendor_task_1', apiKey: VENDOR_KEY };
  const cases = [
    { id: 'vendor_task_1', object: 'generation.task', status: 'surprise' },
    { id: 'wrong_id', object: 'generation.task', status: 'completed', result: { data: [{ url: IMAGE }] } },
    { id: 'vendor_task_1', object: 'generation.task', status: 'completed', result: { data: [] } },
    { id: 'vendor_task_1', object: 'generation.task', status: 'completed', result: { data: [{ url: `https://files.toapis.com/a.png?api_key=${VENDOR_KEY}` }] } },
  ];
  for (const body of cases) assert.equal(plugin.parseTaskResult(context, body).status, 'UNKNOWN');
  for (const status of ['UNKNOWN', 'FAILURE', 'SUBMITTED']) {
    const rendered = plugin.native.renderTask({}, { task_id: 'public_task_1', status, data: cases[0], progress: '99%' });
    assert.equal(rendered.status, 'unknown');
    assert.equal(rendered.error, undefined);
    assert.equal(rendered.result, undefined);
  }
});

test('客户端响应仅投影公开字段，上游错误与凭据不进入输出', () => {
  const context = { taskId: 'vendor_task_1', apiKey: VENDOR_KEY, requestBody: { n: 1, resolution: '2k' } };
  const failed = { id: 'vendor_task_1', object: 'generation.task', status: 'failed', error: { code: VENDOR_KEY, message: `Bearer ${VENDOR_KEY} private prompt` } };
  const parsed = plugin.parseSubmitResponse(context, { body: failed });
  assert.equal(parsed.immediate.reason, 'Image generation failed');
  assert.equal(plugin.parseTaskResult(context, failed).reason, 'Image generation failed');
  const error = plugin.native.renderTask({}, { task_id: 'public_task_1', status: 'FAILURE', fail_reason: VENDOR_KEY, data: failed });
  const success = plugin.native.renderTask({}, { task_id: 'public_task_1', status: 'SUCCESS', data: { ...complete('public_task_1'), result: { secret: VENDOR_KEY, data: [{ url: IMAGE, metadata: VENDOR_KEY }] }, headers: { Authorization: VENDOR_KEY } } });
  assert.deepEqual(success.result, { data: [{ url: IMAGE }] });
  assert.equal(JSON.stringify([error, success, plugin.native.error({}, { code: VENDOR_KEY, message: VENDOR_KEY })]).includes(VENDOR_KEY), false);
  const result = plugin.parseSubmitResponse(context, { body: { id: 'vendor_task_1', object: 'generation.task', status: 'mystery' } });
  assert.equal(result.immediate, undefined);
  assert.equal(result.taskId, 'vendor_task_1');
});

test('版本与计费元数据明确，原有数量/分辨率计量规则保持一致', () => {
  assert.equal(plugin.meta.key, 'toapis-image');
  assert.equal(plugin.meta.version, '1.3.0');
  assert.deepEqual(plugin.meta.models, [MODEL]);
  assert.deepEqual(plugin.meta.usageSchema, baseline.meta.usageSchema);
  assert.deepEqual(plugin.meta.usageExamples, baseline.meta.usageExamples);
  const context = { requestBody: { n: 1, resolution: '2k' } };
  assert.deepEqual(plugin.extractUsage(context), baseline.extractUsage(context));
  for (const body of [complete('vendor_task_1'), { result: { data: [{ url: IMAGE }, { revised_prompt: 'no image payload' }] } }, { result: { data: [] } }]) {
    for (const state of [undefined, { resolution: '2k' }]) assert.deepEqual(plugin.extractUsageOnComplete({ state }, {}, body), baseline.extractUsageOnComplete({ state }, {}, body));
  }
});
