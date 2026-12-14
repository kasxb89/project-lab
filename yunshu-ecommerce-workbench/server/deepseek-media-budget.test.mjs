import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deepseekMediaBudget, DEEPSEEK_MEDIA_BUDGET_LIMITS as limits } from './deepseek-media-budget.mjs';
const headers = { png: Buffer.from([137,80,78,71,13,10,26,10]), jpeg: Buffer.from([255,216,255,224,0,16]), gif: Buffer.from('GIF89a'), webp: Buffer.from([82,73,70,70,4,0,0,0,87,69,66,80]) };
const data = (format = 'png', bytes = headers[format]) => 'data:image/' + format + ';base64,' + bytes.toString('base64');
const part = (url = data(), detail) => ({ type: 'image_url', image_url: { url, ...(detail === undefined ? {} : { detail }) } });
const body = (changes = {}) => ({ model: 'deepseek-flash', stream: false, max_tokens: 512, messages: [{ role: 'user', content: [{ type: 'text', text: '请分析这张图片。' }, part()] }], ...changes });
const budget = changes => deepseekMediaBudget({ requestBody: JSON.stringify(body(changes)) });
const rejected = candidate => assert.throws(() => deepseekMediaBudget(candidate), error => error.status === 503 && error.code === 'TEXT_PRICE_UNAVAILABLE');

test('exact request hash and UTF8 body size are frozen while image data is excluded from the conservative text budget', () => {
  const object = body(), requestBody = JSON.stringify(object), result = deepseekMediaBudget({ requestBody });
  const nonImage = structuredClone(object); nonImage.messages[0].content[1].image_url.url = '';
  assert.equal(result.requestHash, createHash('sha256').update(requestBody).digest('hex'));
  assert.equal(result.requestBytes, Buffer.byteLength(requestBody)); assert.equal(result.textBytes, Buffer.byteLength(JSON.stringify(nonImage)));
  assert.equal(result.imageCount, 1); assert.equal(result.imageInputTokenUpperBound, 1024); assert.equal(result.framingTokens, 4096); assert.equal(result.maxInputTokens, result.textBytes + 4096 + 1024); assert.equal(result.maxOutputTokens, 512);
  assert.equal(result.totalImageBytes, 8); assert.equal(result.images[0].sha256, createHash('sha256').update(headers.png).digest('hex'));
  assert.deepEqual({ index: result.images[0].index, messageIndex: result.images[0].messageIndex, partIndex: result.images[0].partIndex }, { index: 0, messageIndex: 0, partIndex: 1 });
  assert.equal(JSON.stringify(object), requestBody, 'caller input is never rewritten'); assert(!JSON.stringify(result).includes('base64'));
});
test('large base64 payloads change actual request bytes/hash but do not become text input tokens', () => {
  const bigger = Buffer.alloc(128 * 1024); headers.png.copy(bigger);
  const small = budget(), large = budget({ messages: [{ role: 'user', content: [{ type: 'text', text: '请分析这张图片。' }, part(data('png', bigger))] }] });
  assert(large.requestBytes > small.requestBytes + 100000); assert.equal(large.textBytes, small.textBytes); assert.equal(large.maxInputTokens, small.maxInputTokens); assert.notEqual(large.requestHash, small.requestHash);
});
test('all supported actual image signatures and detail values are recognized in ordered content positions', () => {
  const formats = ['jpeg','png','gif','webp'], result = budget({ messages: [{ role: 'system', content: '视觉分析' }, { role: 'user', content: formats.map((format, index) => part(data(format), ['low','high','original','auto'][index])) }] });
  assert.equal(result.imageCount, 4); assert.equal(result.imageInputTokenUpperBound, 4096); assert.deepEqual(result.images.map(image => image.mime), formats.map(format => 'image/' + format));
  assert.deepEqual(result.images.map(image => image.partIndex), [0,1,2,3]); assert(result.images.every(image => image.messageIndex === 1));
  const mismatch = budget({ messages: [{ role: 'user', content: [part(data('png', headers.jpeg))] }] }); assert.equal(mismatch.images[0].declaredMime, 'image/png'); assert.equal(mismatch.images[0].mime, 'image/jpeg', 'actual content determines format, never the declaration alone');
  const gif87 = budget({ messages: [{ role: 'user', content: [part(data('gif', Buffer.from('GIF87a')))] }] }); assert.equal(gif87.images[0].mime, 'image/gif');
});
test('text strings, mixed arrays, Chinese and emoji count UTF8 bytes correctly without claiming an exact tokenizer count', () => {
  const messages = [{ role: 'system', content: '系统说明' }, { role: 'assistant', content: [{ type: 'text', text: '此前文字' }] }, { role: 'user', content: [{ type: 'text', text: '中文😀' }, part()] }];
  const result = budget({ messages }), empty = structuredClone(messages); empty[2].content[0].text = '';
  assert.equal(result.textBytes - budget({ messages: empty }).textBytes, Buffer.byteLength('中文😀'));
  assert(result.textBytes >= Buffer.byteLength('系统说明此前文字中文😀'));
  const plain = budget({ messages: [{ role: 'user', content: '只有文字' }] }); assert.equal(plain.imageCount, 0); assert.equal(plain.imageInputTokenUpperBound, 0); assert.equal(plain.maxInputTokens, plain.textBytes + 4096);
  const pretty = JSON.stringify(body(), null, 2), compact = JSON.stringify(body()); assert.notEqual(deepseekMediaBudget({ requestBody: pretty }).requestHash, deepseekMediaBudget({ requestBody: compact }).requestHash);
});
test('request must use exact supported model, bounded explicit output budget, no tools and verified streaming options', () => {
  for (const patch of [{ model: 'deepseek-v4-flash-vision-exp' }, { stream: true }, { max_tokens: undefined }, { max_tokens: 0 }, { max_tokens: 32769 }, { max_tokens: 1.5 }, { max_tokens: 128, max_completion_tokens: 129 }, { tools: [] }, { tool_choice: 'auto' }, { callback_url: 'https://outside.example' }, { thinking: { type: 'invalid' } }, { response_format: { type: 'unknown' } }]) rejected({ requestBody: JSON.stringify(body(patch)) });
  rejected({ modelId: 'other', requestBody: JSON.stringify(body()) }); rejected({ requestBody: body() }); rejected({ requestBody: '{"model":"deepseek-flash","max_tokens":NaN}' });
  assert.equal(budget({ max_tokens: 32768 }).maxOutputTokens, 32768); assert.equal(budget({ max_tokens: undefined, max_completion_tokens: 256 }).maxOutputTokens, 256);
  assert.equal(budget({ max_tokens: 256, max_completion_tokens: 256 }).maxOutputTokens, 256);
});
test('unknown image blocks, remote URLs, file references, tool-call messages and non-user images are rejected', () => {
  const contents = [[{ type: 'input_image', image_url: data() }], [{ type: 'file', file_id: 'file-api-remote' }], [{ type: 'file', file_data: data() }], [{ type: 'audio', audio: 'opaque' }], [part('https://outside.example/image.png')], [part('file:///private/image.png')], [{ type: 'text', text: 'hidden', image_url: data() }], [{ type: 'image_url', image_url: { url: data(), headers: { Authorization: 'hidden' } } }], [part(data(), 'unbounded')], []];
  for (const content of contents) rejected({ requestBody: JSON.stringify(body({ messages: [{ role: 'user', content }] })) });
  for (const role of ['system','assistant','tool','developer']) rejected({ requestBody: JSON.stringify(body({ messages: [{ role, content: [part()] }] })) });
  rejected({ requestBody: JSON.stringify(body({ messages: [{ role: 'assistant', content: '', tool_calls: [] }] })) });
});
test('base64 must be canonical and actual magic must match a supported image type', () => {
  for (const url of ['data:image/png;base64,', 'data:image/png;base64,====', 'data:image/png;base64,AAAA=', 'data:image/png;base64,AB==', 'data:image/png;base64,SGVsbG8_', 'data:image/png;base64,SGVs\nbG8=', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,' + Buffer.from('<script>bad</script>').toString('base64'), 'data:image/png,not-base64']) rejected({ requestBody: JSON.stringify(body({ messages: [{ role: 'user', content: [part(url)] }] })) });
});
test('nonfinite/unknown control values cannot hide inside an otherwise known request field', () => {
  for (const patch of [{ temperature: 'NaN' }, { top_p: null }, { stop: [1] }, { stop: { tool_calls: [] } }, { reasoning_effort: 1 }, { thinking: { type: 'disabled', extra: true } }]) rejected({ requestBody: JSON.stringify(body(patch)) });
  const invalid = JSON.stringify(body({ temperature: 1 })).replace('"temperature":1', '"temperature":1e999'); rejected({ requestBody: invalid });
});
test('official 600-image maximum and conservative million-token input upper bound are enforced', () => {
  const content = Array.from({ length: 600 }, () => part()), result = budget({ messages: [{ role: 'user', content }] }); assert.equal(result.imageCount, 600); assert.equal(result.imageInputTokenUpperBound, 600 * 1024);
  rejected({ requestBody: JSON.stringify(body({ messages: [{ role: 'user', content: [...content, part()] }] })) });
  rejected({ requestBody: JSON.stringify(body({ messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(limits.maxInputTokens) }, part()] }] })) });
});
test('48 MiB exact request-body boundary includes base64/envelope and rejects oversized body before parsing', () => {
  const compact = JSON.stringify(body()), exact = compact + ' '.repeat(limits.maxRequestBytes - Buffer.byteLength(compact));
  assert.equal(deepseekMediaBudget({ requestBody: exact }).requestBytes, limits.maxRequestBytes);
  assert.throws(() => deepseekMediaBudget({ requestBody: exact + ' ' }), /48 MiB/);
});
test('32 MiB decoded-image boundary is separate from encoded body size', () => {
  const bytes = Buffer.alloc(limits.maxImageBytes + 1); headers.png.copy(bytes);
  const oversized = JSON.stringify(body({ messages: [{ role: 'user', content: [part(data('png', bytes))] }] })); assert(Buffer.byteLength(oversized) < limits.maxRequestBytes); assert.throws(() => deepseekMediaBudget({ requestBody: oversized }), /32 MiB/);
  const exact = budget({ messages: [{ role: 'user', content: [part(data('png', bytes.subarray(0, limits.maxImageBytes)))] }] }); assert.equal(exact.images[0].bytes, limits.maxImageBytes); assert.equal(exact.imageInputTokenUpperBound, 1024);
  assert.equal(limits.maxTotalImageBytes, 64 * 1024 * 1024);
});
