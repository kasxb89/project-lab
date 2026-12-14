// OpenAI-compatible SSE framing, including DeepSeek's usage on the final chunk:
// https://api-docs.deepseek.com/api/create-chat-completion/
const USAGE_KEYS = ['prompt_tokens', 'completion_tokens', 'total_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export class ChatCompletionResponseError extends Error {
  constructor(message, code = 'INVALID_RESPONSE') {
    super(message);
    this.name = code === 'CANCELLED' ? 'AbortError' : 'ChatCompletionResponseError';
    this.code = code;
    // Callers persist this evidence even when no complete answer was received.
    // Never attach upstream content, reasoning, errors, or credentials.
    this.usagePayload = { usage: {} };
  }
}

/**
 * Read one upstream response without retries. Only an explicit caller-provided
 * onDelta receives content; planners and structured tasks must omit onDelta.
 * A stream is complete only after finish_reason=stop and data: [DONE].
 */
export async function readChatCompletionResponse(response, { signal, onDelta, secrets = [], maxBytes = 1024 * 1024, maxContentChars = 100000 } = {}) {
  if (signal !== undefined && !(signal instanceof AbortSignal) || onDelta !== undefined && typeof onDelta !== 'function' || !Array.isArray(secrets) || secrets.some(value => typeof value !== 'string') || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(maxContentChars) || maxContentChars < 1) throw new TypeError('Invalid chat response reader options');
  const forbidden = [...new Set(secrets.filter(Boolean))];
  const conflictingUsage = new Set();
  let reader, bytes = 0, content = '', pendingDisclosure = '', usage = {}, model, modelConflict = false, finishReason;
  let doneSeen = false, sawChoice = false, forbiddenOutput = false, invalidProtocol = false, upstreamError = false;
  const failure = (message = '文字接口返回了无效、过大或不完整的响应；请核对原任务，不会自动重试', code) => new ChatCompletionResponseError(message, code);
  const evidence = () => ({ ...(model && !modelConflict ? { model } : {}), usage: { ...usage }, ...(conflictingUsage.size ? { usageConflicted: true } : {}) });
  const aborted = () => failure('已停止等待文字流；上游请求可能已提交，请核对原任务', 'CANCELLED');
  const bounded = promise => {
    if (!signal) return promise;
    if (signal.aborted) { Promise.resolve(promise).catch(() => {}); return Promise.reject(aborted()); }
    return new Promise((resolve, reject) => {
      const cancel = () => { signal.removeEventListener('abort', cancel); reject(aborted()); };
      signal.addEventListener('abort', cancel, { once: true });
      Promise.resolve(promise).then(value => { signal.removeEventListener('abort', cancel); signal.aborted ? reject(aborted()) : resolve(value); }, error => { signal.removeEventListener('abort', cancel); reject(signal.aborted ? aborted() : error); });
    });
  };
  const recordEvidence = payload => {
    if (typeof payload?.model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(payload.model) && !forbidden.some(value => payload.model.includes(value))) {
      if (model && model !== payload.model) modelConflict = true;
      model = payload.model;
    }
    if (object(payload?.usage)) {
      // Empty/partial usage chunks must not erase facts already received. A
      // contradictory counter is ambiguous, not a newer amount we can guess:
      // remove that field so existing settlement remains pending review.
      const counters = USAGE_KEYS.filter(key => Object.hasOwn(payload.usage, key)).map(key => [key, payload.usage[key]]);
      if (object(payload.usage.prompt_tokens_details) && Object.hasOwn(payload.usage.prompt_tokens_details, 'cached_tokens')) counters.push(['prompt_cache_hit_tokens', payload.usage.prompt_tokens_details.cached_tokens]);
      for (const [key, value] of counters) {
        if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000 || Object.hasOwn(usage, key) && usage[key] !== value) {
          conflictingUsage.add(key); delete usage[key]; invalidProtocol = true;
        } else if (!conflictingUsage.has(key)) usage[key] = value;
      }
    }
  };
  const publish = async (delta, final = false) => {
    pendingDisclosure += delta;
    if (forbidden.some(value => pendingDisclosure.includes(value))) throw failure('文字接口正文包含内部凭据，已停止展示；请核对原任务');
    // Hold only a suffix that could still become a credential across chunks.
    // Ordinary tokens can be published immediately without a fake typing timer.
    let held = 0;
    if (!final) for (const secret of forbidden) for (let size = Math.min(secret.length - 1, pendingDisclosure.length); size > held; size--) {
      if (pendingDisclosure.endsWith(secret.slice(0, size))) { held = size; break; }
    }
    const safe = pendingDisclosure.slice(0, pendingDisclosure.length - held);
    pendingDisclosure = held ? pendingDisclosure.slice(-held) : '';
    if (safe && onDelta) {
      try { await bounded(Promise.resolve().then(() => onDelta(safe))); }
      catch (error) { if (signal?.aborted) throw aborted(); throw failure('流式文字保存或传递失败；请核对原任务，不会自动重试', 'STREAM_CALLBACK_FAILED'); }
    }
  };
  const append = async delta => {
    if (typeof delta !== 'string') throw failure();
    if (content.length + delta.length > maxContentChars) throw failure('文字接口正文超过本地长度上限；请核对原任务，不会自动重试');
    content += delta;
    if (!forbiddenOutput && !invalidProtocol && !upstreamError) await publish(delta);
  };
  const consumeEvent = async data => {
    if (!data.trim()) return;
    if (data.trim() === '[DONE]') { doneSeen = true; return; }
    let payload; try { payload = JSON.parse(data); } catch { throw failure(); }
    if (!object(payload)) throw failure();
    recordEvidence(payload);
    if (payload.error) { upstreamError = true; return; }
    if (!Array.isArray(payload.choices) || payload.choices.length > 1) throw failure();
    if (!payload.choices.length) {
      if (!object(payload.usage)) throw failure();
      return; // OpenAI usage-only terminal chunk.
    }
    const choice = payload.choices[0], delta = choice?.delta;
    if (!object(choice) || choice.index !== undefined && choice.index !== 0 || !object(delta)) throw failure();
    sawChoice = true;
    if (delta.role !== undefined && delta.role !== 'assistant') invalidProtocol = true;
    if (delta.tool_calls != null || delta.function_call != null || delta.refusal != null && delta.refusal !== '') forbiddenOutput = true;
    // reasoning_content/reasoning are deliberately neither stored nor emitted.
    if (delta.content != null && typeof delta.content !== 'string') throw failure();
    if (finishReason !== undefined && delta.content) invalidProtocol = true;
    if (choice.finish_reason != null) {
      if (finishReason !== undefined && finishReason !== choice.finish_reason) invalidProtocol = true;
      finishReason = choice.finish_reason;
    }
    if (delta.content) await append(delta.content);
  };
  const completion = () => ({ ...evidence(), choices: [{ finish_reason: finishReason, message: { role: 'assistant', content } }] });
  const cancelBody = () => {
    try { void Promise.resolve(reader ? reader.cancel() : response?.body?.cancel()).catch(() => {}); } catch { /* Cleanup failures must not replace the original evidence. */ }
  };
  try {
    if (signal?.aborted) throw aborted();
    if (!response || typeof response.ok !== 'boolean' || !response.body?.getReader || Number(response.headers?.get('content-length')) > maxBytes) throw failure();
    reader = response.body.getReader();
    const isSse = response.ok && /^text\/event-stream\b/i.test(response.headers?.get('content-type') || '');
    if (!isSse) {
      const chunks = [];
      for (;;) {
        const part = await bounded(reader.read());
        if (part.done) break;
        if (!(part.value instanceof Uint8Array) || (bytes += part.value.byteLength) > maxBytes) throw failure();
        chunks.push(part.value);
      }
      let payload;
      try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
      catch { if (response.ok) throw failure(); }
      recordEvidence(payload);
      if (!response.ok) return payload === undefined ? undefined : { ...evidence(), ...(payload?.error ? { error: true } : {}) };
      const choice = payload?.choices?.[0], message = choice?.message;
      // Some legacy JSON adapters omit finish_reason entirely. Preserve that
      // existing contract, but do not accept malformed falsy terminal values.
      if (!object(payload) || payload.error || !Array.isArray(payload.choices) || payload.choices.length !== 1 || !object(message) || message.role !== undefined && message.role !== 'assistant' || message.refusal || message.tool_calls || message.function_call || choice.finish_reason != null && choice.finish_reason !== 'stop' || typeof message.content !== 'string' || !message.content.trim() || modelConflict || invalidProtocol) throw failure();
      finishReason = choice.finish_reason;
      if (message.content.length > maxContentChars) throw failure('文字接口正文超过本地长度上限；请核对原任务，不会自动重试');
      content = message.content;
      await publish(content, true);
      return completion();
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let lineBuffer = '', dataLines = [];
    const line = async value => {
      if (value === '') { const data = dataLines.join('\n'); dataLines = []; await consumeEvent(data); return; }
      if (value.startsWith(':')) return;
      const separator = value.indexOf(':'), name = separator < 0 ? value : value.slice(0, separator);
      let data = separator < 0 ? '' : value.slice(separator + 1);
      if (data.startsWith(' ')) data = data.slice(1);
      if (name === 'data') dataLines.push(data);
    };
    const feed = async (text, end = false) => {
      lineBuffer += text;
      for (;;) {
        const delimiter = /\r\n|\r|\n/.exec(lineBuffer);
        if (!delimiter || !end && delimiter[0] === '\r' && delimiter.index === lineBuffer.length - 1) break;
        const value = lineBuffer.slice(0, delimiter.index);
        lineBuffer = lineBuffer.slice(delimiter.index + delimiter[0].length);
        await line(value);
        if (doneSeen) return;
      }
      // SSE events are dispatched by an empty line, never by EOF. Incomplete
      // data: [DONE] text is not proof that the upstream finished its stream.
    };
    while (!doneSeen) {
      const part = await bounded(reader.read());
      if (part.done) { await feed(decoder.decode(), true); break; }
      if (!(part.value instanceof Uint8Array) || (bytes += part.value.byteLength) > maxBytes) throw failure();
      await feed(decoder.decode(part.value, { stream: true }));
    }
    if (!doneSeen || !sawChoice || finishReason !== 'stop' || !content.trim() || forbiddenOutput || invalidProtocol || upstreamError || modelConflict) throw failure();
    await publish('', true);
    cancelBody(); // [DONE] is authoritative; do not wait on an idle HTTP socket.
    return completion();
  } catch (error) {
    cancelBody();
    const result = error instanceof ChatCompletionResponseError ? error : signal?.aborted ? aborted() : failure();
    result.usagePayload = evidence();
    throw result;
  } finally { try { reader?.releaseLock(); } catch { /* An aborted pending read can settle asynchronously. */ } }
}
