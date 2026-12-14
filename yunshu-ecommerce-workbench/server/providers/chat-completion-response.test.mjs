import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { readChatCompletionResponse, ChatCompletionResponseError } from './chat-completion-response.mjs';

const model = 'deepseek-flash';
const usage = { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19, prompt_cache_hit_tokens: 2, prompt_cache_miss_tokens: 10 };
const chunk = (content, extra = {}) => ({ model, choices: [{ index: 0, delta: { content }, finish_reason: null }], ...extra });
const finish = (reason = 'stop', extra = {}) => ({ model, choices: [{ index: 0, delta: {}, finish_reason: reason }], ...extra });
const frame = payload => `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
const done = frame('[DONE]');
const deferred = () => { let resolve; const promise = new Promise(yes => resolve = yes); return { promise, resolve }; };
function response(parts, { headers = {}, open = false } = {}) {
  const stats = { cancels: 0, releases: 0, reads: 0 }, queue = parts.map(value => typeof value === 'string' ? Buffer.from(value) : value);
  const body = new ReadableStream({ pull(controller) { if (queue.length) controller.enqueue(queue.shift()); else if (!open) controller.close(); } });
  const getReader = body.getReader.bind(body), cancel = body.cancel.bind(body);
  body.cancel = (...args) => { stats.cancels++; return cancel(...args); };
  body.getReader = () => { const reader = getReader(), read = reader.read.bind(reader), cancelRead = reader.cancel.bind(reader), release = reader.releaseLock.bind(reader); reader.read = () => { stats.reads++; return read(); }; reader.cancel = (...args) => { stats.cancels++; return cancelRead(...args); }; reader.releaseLock = () => { stats.releases++; return release(); }; return reader; };
  return { response: new Response(body, { headers: { 'Content-Type': 'text/event-stream', ...headers } }), stats };
}

test('真实本机HTTP分块：首段在上游close前交付，最终标准payload与usage保持原值', async t => {
  const allowFinish = deferred(), firstDelta = deferred(), deltas = [], requests = [];
  let ended = false;
  const server = createServer(async (request, reply) => {
    let body = ''; for await (const value of request) body += value;
    requests.push(JSON.parse(body));
    reply.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    reply.write(frame(chunk('第一段真实输出。')));
    await allowFinish.promise;
    reply.write(frame(chunk('第二段真实输出。')));
    reply.end(frame(finish('stop', { usage })) + done); ended = true;
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { allowFinish.resolve(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const input = { model, stream: true, stream_options: { include_usage: true }, max_tokens: 256, messages: [{ role: 'user', content: '公开受控流式测试' }] };
  const upstream = await fetch(`http://127.0.0.1:${server.address().port}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const reading = readChatCompletionResponse(upstream, { onDelta: value => { deltas.push(value); firstDelta.resolve(); } });
  await Promise.race([firstDelta.promise, delay(1500).then(() => assert.fail('未在上游结束前收到真实delta'))]);
  assert.equal(ended, false); assert.deepEqual(deltas, ['第一段真实输出。']);
  allowFinish.resolve(); const result = await reading;
  assert.equal(result.choices[0].message.content, '第一段真实输出。第二段真实输出。'); assert.deepEqual(result.usage, usage); assert.equal(result.model, model); assert.deepEqual(requests, [input]); assert.equal(deltas.join(''), result.choices[0].message.content);
});

test('UTF8逐字节、跨chunk CRLF、多行data和注释均保持真实中文内容', async () => {
  const first = JSON.stringify(chunk('你好，世界🌏。')).replace(',"choices"', ',\r\ndata: "choices"');
  const wire = ': keepalive\r\nevent: message\r\ndata: ' + first + '\r\n\r\n' + frame(finish('stop', { usage })).replaceAll('\n', '\r\n') + done.replaceAll('\n', '\r\n');
  const f = response([...Buffer.from(wire)].map(value => Uint8Array.of(value))), deltas = [];
  const output = await readChatCompletionResponse(f.response, { onDelta: value => deltas.push(value) });
  assert.equal(output.choices[0].message.content, '你好，世界🌏。'); assert.equal(deltas.join(''), '你好，世界🌏。'); assert.deepEqual(output.usage, usage); assert.equal(f.stats.cancels, 1); assert.equal(f.stats.releases, 1); assert.equal(f.response.body.locked, false);
});

test('OpenAI usage-only与DeepSeek最终finish chunk均保留计费字段，推理内容永不存储/透传', async () => {
  for (const usageOnly of [true, false]) {
    const f = response([frame({ model, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'PRIVATE_REASONING' }, finish_reason: null }] }), frame(chunk('正文')), frame(finish('stop', usageOnly ? {} : { usage })), ...(usageOnly ? [frame({ model, choices: [], usage })] : []), done]), deltas = [];
    const output = await readChatCompletionResponse(f.response, { onDelta: value => deltas.push(value) });
    assert.deepEqual(output.usage, usage); assert.deepEqual(deltas, ['正文']); assert.doesNotMatch(JSON.stringify(output), /PRIVATE_REASONING|reasoning/);
  }
});

for (const [name, parts] of [
  ['缺DONE', [frame(chunk('部分正文')), frame(finish('stop', { usage }))]],
  ['缺stop', [frame(chunk('部分正文', { usage })), done]],
  ['DONE未封帧', [frame(chunk('部分正文')), frame(finish('stop', { usage })), 'data: [DONE]']],
  ['截断length', [frame(chunk('部分正文')), frame(finish('length', { usage })), done]],
  ['仅DONE', [done]],
  ['空白正文', [frame(chunk(' ')), frame(finish('stop', { usage })), done]],
  ['多份choices', [frame({ model, choices: [{ index: 0, delta: { content: 'a' } }, { index: 1, delta: { content: 'b' } }], usage }), done]],
  ['错误choice index', [frame({ model, choices: [{ index: 1, delta: { content: 'a' } }], usage }), done]],
  ['破损JSON', ['data: {broken}\n\n']],
]) test(`流式${name}严格失败且释放reader，已有usage不变造为零`, async () => {
  const f = response(parts);
  await assert.rejects(readChatCompletionResponse(f.response), error => error instanceof ChatCompletionResponseError && error.code === 'INVALID_RESPONSE' && objectUsage(error.usagePayload.usage));
  assert.equal(f.stats.cancels, 1); assert.equal(f.stats.releases, 1); assert.equal(f.response.body.locked, false);
});
function objectUsage(value) { return value && typeof value === 'object' && !Array.isArray(value); }

test('tool/refusal/function_call不透出，最终仍拒绝；保留后到的真实usage', async () => {
  for (const forbidden of [{ tool_calls: [{ function: { arguments: 'PRIVATE_TOOL_ARGUMENTS' } }] }, { refusal: 'PRIVATE_REFUSAL' }, { function_call: { arguments: 'PRIVATE_FUNCTION_ARGUMENTS' } }]) {
    const f = response([frame({ model, choices: [{ index: 0, delta: { ...forbidden, content: '不得展示的附带正文' }, finish_reason: null }] }), frame(finish('stop', { usage })), done]), deltas = [];
    await assert.rejects(readChatCompletionResponse(f.response, { onDelta: value => deltas.push(value) }), error => { assert.deepEqual(error.usagePayload, { model, usage }); assert.doesNotMatch(JSON.stringify(error), /PRIVATE_|不得展示/); return error.code === 'INVALID_RESPONSE'; });
    assert.deepEqual(deltas, []); assert.equal(f.stats.releases, 1);
  }
});

test('上游error不泄露原始错误正文，保留已上报usage并拒绝伪成功', async () => {
  const f = response([frame({ model, usage, error: { message: 'PRIVATE_UPSTREAM_DETAIL' } }), done]), deltas = [];
  await assert.rejects(readChatCompletionResponse(f.response, { onDelta: value => deltas.push(value) }), error => { assert.deepEqual(error.usagePayload, { model, usage }); assert.doesNotMatch(error.message + JSON.stringify(error), /PRIVATE_UPSTREAM_DETAIL/); return true; }); assert.deepEqual(deltas, []);
});

test('跨delta内部凭据在任何部分泄露前拒绝，不吞正常前缀相似文字', async () => {
  const secret = 'sk-private-fixture-secret', f = response([frame(chunk('安全前文 sk-pr')), frame(chunk('ivate-fixture-secret 危险后文')), frame(finish('stop', { usage })), done]), deltas = [];
  await assert.rejects(readChatCompletionResponse(f.response, { secrets: [secret], onDelta: value => deltas.push(value) }), error => { assert.doesNotMatch(error.message + JSON.stringify(error), /sk-private|危险后文/); return true; }); assert.deepEqual(deltas, ['安全前文 ']); assert.equal(f.stats.cancels, 1);
  const other = response([frame(chunk('a')), frame(chunk('b')), frame(chunk('x')), frame(finish()), done]), output = [];
  const result = await readChatCompletionResponse(other.response, { secrets: ['abc'], onDelta: value => output.push(value) }); assert.equal(output.join(''), 'abx'); assert.equal(result.choices[0].message.content, 'abx'); assert.deepEqual(result.usage, {}, '缺失usage保留待核对，不能编造零tokens');
});

test('非SSE JSON兼容仅在完整响应后回调一次，并剔除reasoning且保留原usage', async () => {
  const deltas = [], input = { model, usage, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '正常正文 s', reasoning_content: 'PRIVATE_REASONING' } }] };
  const output = await readChatCompletionResponse(Response.json(input), { secrets: ['sk-fixture-key'], onDelta: value => deltas.push(value) });
  assert.deepEqual(deltas, ['正常正文 s']); assert.deepEqual(output.usage, usage); assert.doesNotMatch(JSON.stringify(output), /reasoning|PRIVATE_/);
  const partial = response([JSON.stringify(input).slice(0, 30)], { headers: { 'Content-Type': 'application/json' } }); await assert.rejects(readChatCompletionResponse(partial.response, { onDelta: () => assert.fail('破损JSON不能假冒流式输出') }));
});

test('JSON拒绝/tool/凭据内容不回调，HTTP错误仅保留安全usage证据', async () => {
  for (const patch of [{ refusal: 'PRIVATE_REFUSAL' }, { tool_calls: [] }, { content: 'sk-fixture-key' }]) {
    const input = { model, usage, choices: [{ finish_reason: 'stop', message: { content: 'normal', ...patch } }] };
    await assert.rejects(readChatCompletionResponse(Response.json(input), { secrets: ['sk-fixture-key'], onDelta: () => assert.fail('非法正文不能透传') }), error => { assert.deepEqual(error.usagePayload, { model, usage }); return true; });
  }
  const output = await readChatCompletionResponse(Response.json({ model, usage, error: { message: 'PRIVATE_UPSTREAM' } }, { status: 401 }), { onDelta: () => assert.fail('错误响应不能展示') }); assert.deepEqual(output, { model, usage, error: true });
});

test('maxBytes与maxContentChars是硬边界，content-length过大也取消body', async () => {
  for (const [options, f] of [[{ maxBytes: 10 }, response([frame(chunk('oversized'))])], [{ maxContentChars: 2 }, response([frame(chunk('三个字')), frame(finish()), done])], [{ maxBytes: 10 }, response([], { headers: { 'Content-Length': '1000' } })]]) {
    await assert.rejects(readChatCompletionResponse(f.response, options)); assert.equal(f.stats.cancels, 1); assert.equal(f.response.body.locked, false);
  }
});

test('断流和模型混合不丢已收到的usage；错误无内部正文', async () => {
  const partial = response([frame(chunk('部分回答')), frame(finish('stop', { usage }))]);
  await assert.rejects(readChatCompletionResponse(partial.response), error => { assert.deepEqual(error.usagePayload, { model, usage }); return error.code === 'INVALID_RESPONSE'; });
  const mixed = response([frame(chunk('回答')), frame({ ...finish('stop', { usage }), model: 'other-model' }), done]);
  await assert.rejects(readChatCompletionResponse(mixed.response), error => { assert.deepEqual(error.usagePayload, { usage }, '模型证据不一致时不冒充已核价模型'); return true; });
});

test('后到空/部分usage不擦除已知字段，冲突字段不冒充可结算证据', async () => {
  const partial = response([frame(chunk('正文')), frame(finish('stop', { usage })), frame({ model, choices: [], usage: {} }), frame({ model, choices: [], usage: { total_tokens: 19 } }), done]);
  assert.deepEqual((await readChatCompletionResponse(partial.response)).usage, usage);
  const conflict = response([frame(chunk('正文')), frame(finish('stop', { usage })), frame({ model, choices: [], usage: { completion_tokens: 9 } }), done]);
  await assert.rejects(readChatCompletionResponse(conflict.response), error => { const known = { ...usage }; delete known.completion_tokens; assert.deepEqual(error.usagePayload, { model, usage: known, usageConflicted: true }); assert.equal(Object.hasOwn(error.usagePayload.usage, 'completion_tokens'), false); return true; });
});

test('JSON保留已有未提供终止原因的兼容契约，但false/0/空串不能伪装stop', async () => {
  const payload = reason => ({ model, usage, choices: [{ ...(reason === undefined ? {} : { finish_reason: reason }), message: { content: '完整JSON正文' } }] });
  for (const reason of [undefined, null]) assert.equal((await readChatCompletionResponse(Response.json(payload(reason)))).choices[0].message.content, '完整JSON正文');
  for (const reason of [false, 0, '']) await assert.rejects(readChatCompletionResponse(Response.json(payload(reason)), { onDelta: () => assert.fail('错误终止原因不可展示') }));
});

test('Abort取消未结束的reader并释放锁，失败callback不泄露异常且不重试', async () => {
  const controller = new AbortController(), first = deferred(), f = response([frame(chunk('首段'))], { open: true });
  const operation = readChatCompletionResponse(f.response, { signal: controller.signal, onDelta: () => first.resolve() });
  await first.promise; controller.abort(); await assert.rejects(operation, error => error.code === 'CANCELLED' && error.name === 'AbortError'); assert.equal(f.stats.cancels, 1); assert.equal(f.stats.releases, 1); assert.equal(f.response.body.locked, false);
  const broken = response([frame(chunk('首段')), frame(finish()), done]); let calls = 0;
  await assert.rejects(readChatCompletionResponse(broken.response, { onDelta: () => { calls++; throw new Error('PRIVATE_CALLBACK'); } }), error => { assert.doesNotMatch(error.message + JSON.stringify(error), /PRIVATE_CALLBACK/); return error.code === 'STREAM_CALLBACK_FAILED'; }); assert.equal(calls, 1); assert.equal(broken.stats.cancels, 1); assert.equal(broken.stats.releases, 1);
});

test('async onDelta按顺序等待，不在前一段保存完成前发后一段', async () => {
  const entered = deferred(), allowSave = deferred(), events = [], f = response([frame(chunk('一')), frame(chunk('二')), frame(finish('stop', { usage })), done]);
  const pending = readChatCompletionResponse(f.response, { onDelta: async value => { events.push('start:' + value); if (value === '一') { entered.resolve(); await allowSave.promise; } events.push('saved:' + value); } });
  await entered.promise; assert.deepEqual(events, ['start:一']); allowSave.resolve(); const output = await pending;
  assert.deepEqual(events, ['start:一', 'saved:一', 'start:二', 'saved:二']); assert.equal(output.choices[0].message.content, '一二');
});

test('无效UTF8和真正reader网络异常严格失败并保留此前收到的usage', async () => {
  const invalid = response([frame(chunk('首段', { usage })), Uint8Array.of(0xff), done]);
  await assert.rejects(readChatCompletionResponse(invalid.response), error => { assert.deepEqual(error.usagePayload, { model, usage }); return error.code === 'INVALID_RESPONSE'; }); assert.equal(invalid.stats.releases, 1);
  let reads = 0;
  const broken = new Response(new ReadableStream({ pull(controller) { if (!reads++) controller.enqueue(Buffer.from(frame(chunk('首段', { usage })))); else controller.error(new Error('PRIVATE_NETWORK_DETAIL')); } }), { headers: { 'Content-Type': 'text/event-stream' } });
  await assert.rejects(readChatCompletionResponse(broken), error => { assert.deepEqual(error.usagePayload, { model, usage }); assert.doesNotMatch(error.message + JSON.stringify(error), /PRIVATE_NETWORK_DETAIL/); return true; }); assert.equal(broken.body.locked, false);
});
