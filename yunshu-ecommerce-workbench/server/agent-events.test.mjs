import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createServer, get } from 'node:http';
import { createAgentEventHub } from './agent-events.mjs';
import { HttpError } from './validation.mjs';

class Response extends EventEmitter {
  headersSent = false;
  destroyed = false;
  writableEnded = false;
  writableLength = 0;
  chunks = [];
  times = [];
  headers = {};
  backpressure = false;
  throwOnWrite = false;

  writeHead(status, headers) { this.statusCode = status; this.headers = headers; this.headersSent = true; }
  flushHeaders() { this.headersSent = true; }
  write(chunk) {
    if (this.throwOnWrite) throw new Error('private transport details');
    if (this.destroyed || this.writableEnded) throw new Error('closed response');
    this.chunks.push(String(chunk));
    this.times.push(performance.now());
    if (this.backpressure) this.writableLength += Buffer.byteLength(chunk);
    return !this.backpressure;
  }
  end() { this.writableEnded = true; this.emit('finish'); }
  destroy() { this.destroyed = true; this.emit('close'); }
  drain() { this.writableLength = 0; this.backpressure = false; this.emit('drain'); }
}

function connect(hub, options = {}) {
  const request = options.request || new EventEmitter(), response = options.response || new Response();
  const dispose = hub.subscribe({ request, response, ownerId: 'alice', clientSource: 'web', sessionId: 'session', snapshot: () => ({ id: 'session', runs: [] }), ...options });
  return { request, response, dispose };
}
function events(response, name = 'snapshot') {
  return response.chunks.filter(chunk => chunk.startsWith(`event: ${name}\n`)).map(chunk => JSON.parse(chunk.split('\ndata: ')[1].trim()));
}
async function until(predicate) {
  for (let index = 0; index < 100; index++) { if (predicate()) return; await delay(5); }
  assert.fail('Expected Agent event hub state was not reached');
}
function assertDetached(connection) {
  for (const event of ['aborted', 'error']) assert.equal(connection.request.listenerCount(event), 0);
  for (const event of ['close', 'finish', 'error', 'drain']) assert.equal(connection.response.listenerCount(event), 0);
}

test('initial full snapshot, required SSE headers, per-connection revisions and GET request close semantics', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 1000, minIntervalMs: 10 }); t.after(() => hub.close());
  let view = { id: 'session', runs: [{ status: 'planning' }] }, reads = 0;
  const first = connect(hub, { snapshot: () => { reads++; return view; } });
  assert.equal(reads, 1);
  assert.deepEqual(events(first.response), [{ sessionId: 'session', revision: 1, session: view }]);
  assert.deepEqual(first.response.headers, {
    'Content-Type': 'text/event-stream;charset=utf-8', 'Cache-Control': 'no-cache,no-store,no-transform',
    'X-Accel-Buffering': 'no', Connection: 'keep-alive',
  });
  assert.equal(first.response.statusCode, 200);
  first.request.emit('close'); // IncomingMessage completes before its SSE response does.
  view = { id: 'session', runs: [{ status: 'running' }] };
  hub.publish('alice', 'session');
  await until(() => events(first.response).length === 2);
  assert.deepEqual(events(first.response).map(event => event.revision), [1, 2]);
  assert.deepEqual(events(first.response)[1].session, view);
  first.dispose();
  const reconnect = connect(hub, { snapshot: () => view });
  assert.equal(events(reconnect.response)[0].revision, 1);
  assert.deepEqual(events(reconnect.response)[0].session, view);
  assertDetached(first);
});

test('bursts coalesce and read the latest view only at the rate-limited flush', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 1000, minIntervalMs: 35 }); t.after(() => hub.close());
  let value = 1, reads = 0;
  const connection = connect(hub, { snapshot: () => { reads++; return { value }; } });
  for (let index = 2; index <= 50; index++) { value = index; hub.publish('alice', 'session'); }
  assert.equal(reads, 1);
  await delay(10);
  assert.equal(events(connection.response).length, 1);
  await until(() => events(connection.response).length === 2);
  assert.equal(reads, 2);
  assert.equal(events(connection.response)[1].session.value, 50);
  assert(connection.response.times[1] - connection.response.times[0] >= 35);
  await delay(45);
  assert.equal(events(connection.response).length, 2);
});

test('publishes isolate exact owner and session; trusted client source is metadata only', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 1000, minIntervalMs: 0 }); t.after(() => hub.close());
  const alice = connect(hub), aliceMiniapp = connect(hub, { clientSource: 'miniapp' });
  const bob = connect(hub, { ownerId: 'bob' }), otherSession = connect(hub, { sessionId: 'other' });
  hub.publish('alice', 'session');
  await until(() => events(alice.response).length === 2 && events(aliceMiniapp.response).length === 2);
  assert.equal(events(bob.response).length, 1);
  assert.equal(events(otherSession.response).length, 1);
  hub.publish('alice:session', 'other');
  hub.publish('alice', 'session:other');
  await delay(10);
  assert.equal(events(alice.response).length, 2);
});

test('disconnects only unsubscribe and release capacity, listeners and pending work', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 15, minIntervalMs: 30, maxClientsPerOwner: 1 }); t.after(() => hub.close());
  for (const event of ['close', 'finish', 'aborted', 'error']) {
    let reads = 0;
    const connection = connect(hub, { snapshot: () => { reads++; return { runs: [] }; } });
    hub.publish('alice', 'session');
    const emitter = ['aborted'].includes(event) ? connection.request : connection.response;
    emitter.emit(event, event === 'error' ? new Error('private') : undefined);
    assertDetached(connection);
    const count = connection.response.chunks.length;
    await delay(40);
    assert.equal(reads, 1);
    assert.equal(connection.response.chunks.length, count);
  }
});

test('owner and global stream limits fail before headers and capacity is reclaimed', t => {
  const hub = createAgentEventHub({ maxClientsPerOwner: 2, maxClients: 3 }); t.after(() => hub.close());
  const alice1 = connect(hub), alice2 = connect(hub), bob1 = connect(hub, { ownerId: 'bob' });
  let reads = 0;
  for (const ownerId of ['alice', 'bob']) {
    const response = new Response();
    assert.throws(() => connect(hub, { ownerId, response, snapshot: () => { reads++; return {}; } }), error => error instanceof HttpError && error.status === 429 && error.code === 'AGENT_EVENTS_LIMIT');
    assert.equal(response.headersSent, false);
  }
  assert.equal(reads, 0);
  alice1.response.emit('close');
  const bob2 = connect(hub, { ownerId: 'bob' });
  assert.equal(events(bob2.response).length, 1);
  hub.close(); hub.close();
  for (const connection of [alice1, alice2, bob1, bob2]) assertDetached(connection);
  assert.throws(() => connect(hub), { code: 'AGENT_EVENTS_CLOSED', status: 503 });
});

test('initial oversized UTF-8 snapshot fails safely with HTTP 413 before headers, without consuming a slot', t => {
  const hub = createAgentEventHub({ maxClients: 1, maxEventBytes: 200 }); t.after(() => hub.close());
  const response = new Response();
  assert.throws(() => connect(hub, { response, snapshot: () => ({ text: '汉'.repeat(100) }) }), error => error instanceof HttpError && error.status === 413 && error.code === 'AGENT_EVENTS_TOO_LARGE');
  assert.equal(response.headersSent, false);
  assert.equal(response.chunks.length, 0);
  assert.equal(response.eventNames().length, 0);
  assert.equal(events(connect(hub).response).length, 1);
});

test('initial snapshot exceptions, cyclic values and asynchronous views never leak or send headers', async t => {
  const hub = createAgentEventHub(); t.after(() => hub.close());
  const cycle = {}; cycle.self = cycle;
  for (const snapshot of [() => { throw new Error('SECRET token'); }, () => cycle, () => ({ value: 1n }), () => Promise.reject(new Error('SECRET async')), () => undefined]) {
    const response = new Response();
    assert.throws(() => connect(hub, { response, snapshot }), error => error instanceof HttpError && error.status === 503 && error.code === 'AGENT_EVENTS_SNAPSHOT_FAILED' && !error.message.includes('SECRET'));
    assert.equal(response.headersSent, false);
    assert.equal(response.chunks.length, 0);
  }
  await delay(0);
});

test('later oversize and serialization errors close only the affected listener with a safe error event', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 1000, minIntervalMs: 0, maxEventBytes: 200 }); t.after(() => hub.close());
  for (const failure of ['oversize', 'throw', 'cycle']) {
    let bad = false;
    const broken = connect(hub, { snapshot: () => {
      if (!bad) return { ok: true };
      if (failure === 'oversize') return { text: '汉'.repeat(100) };
      if (failure === 'throw') throw new Error('SECRET provider key');
      const cycle = {}; cycle.self = cycle; return cycle;
    } });
    const healthy = connect(hub, { ownerId: 'bob' });
    bad = true;
    hub.publish('alice', 'session'); hub.publish('bob', 'session');
    await until(() => broken.response.writableEnded && events(healthy.response).length === 2);
    assert.equal(events(broken.response).length, 1);
    const [error] = events(broken.response, 'error');
    assert.equal(error.code, failure === 'oversize' ? 'AGENT_EVENTS_TOO_LARGE' : 'AGENT_EVENTS_SNAPSHOT_FAILED');
    assert.deepEqual(Object.keys(error).sort(), ['code', 'error']);
    assert(!broken.response.chunks.join('').includes('SECRET'));
    assertDetached(broken);
    healthy.dispose();
  }
});

test('backpressure retains no frame queue and resumes with the latest snapshot after drain', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 150, minIntervalMs: 0, maxBufferedBytes: 1000 }); t.after(() => hub.close());
  const response = new Response(); response.backpressure = true;
  let value = 1, reads = 0;
  const connection = connect(hub, { response, snapshot: () => { reads++; return { value }; } });
  for (let index = 2; index <= 30; index++) { value = index; hub.publish('alice', 'session'); }
  await delay(15);
  assert.equal(reads, 1);
  assert.equal(response.chunks.length, 1);
  response.drain();
  await until(() => events(response).length === 2);
  assert.deepEqual(events(response).map(event => event.revision), [1, 2]);
  assert.equal(events(response)[1].session.value, 30);
  assert.equal(response.destroyed, false);
  connection.dispose();
  assertDetached(connection);
});

test('slow, over-buffered and throwing clients cannot block or fail healthy listeners', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 30, minIntervalMs: 0, maxBufferedBytes: 500 }); t.after(() => hub.close());
  const slowResponse = new Response(); slowResponse.backpressure = true;
  const slow = connect(hub, { response: slowResponse });
  const full = connect(hub), throwing = connect(hub), healthy = connect(hub);
  full.response.writableLength = 501;
  throwing.response.throwOnWrite = true;
  hub.publish('alice', 'session');
  await until(() => slow.response.destroyed && full.response.destroyed && throwing.response.destroyed && events(healthy.response).length === 2);
  for (const connection of [slow, full, throwing]) assertDetached(connection);
  assert.equal(events(slow.response).length, 1);
  assert.equal(events(full.response).length, 1);
  assert.equal(healthy.response.destroyed, false);
  assert(!throwing.response.chunks.join('').includes('private'));
});

test('heartbeats are comments only and close cleans all heartbeat/flush/drain work', async () => {
  const hub = createAgentEventHub({ heartbeatMs: 10, minIntervalMs: 100 });
  const connection = connect(hub);
  await until(() => connection.response.chunks.some(chunk => chunk === ': heartbeat\n\n'));
  assert.equal(events(connection.response).length, 1);
  hub.publish('alice', 'session');
  hub.close();
  assert.equal(connection.response.writableEnded, true);
  assertDetached(connection);
  const count = connection.response.chunks.length;
  hub.publish('alice', 'session');
  await delay(115);
  assert.equal(connection.response.chunks.length, count);
});

test('authentication is revalidated before initial views, every flush and idle heartbeat', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 20, minIntervalMs: 0 }); t.after(() => hub.close());
  let reads = 0;
  const initial = new Response();
  assert.throws(() => connect(hub, { response: initial, validate: () => { throw new Error('SECRET token'); }, snapshot: () => { reads++; return {}; } }), error => error.status === 401 && error.code === 'AGENT_EVENTS_ACCESS_DENIED' && !error.message.includes('SECRET'));
  assert.equal(initial.headersSent, false);
  assert.equal(reads, 0);
  let allowed = true;
  const validate = () => { if (!allowed) throw new Error('SECRET revocation details'); };
  const active = connect(hub, { validate, snapshot: () => { reads++; return {}; } });
  const idle = connect(hub, { validate });
  const healthy = connect(hub, { ownerId: 'bob' });
  allowed = false;
  hub.publish('alice', 'session'); hub.publish('bob', 'session');
  await until(() => active.response.writableEnded && idle.response.writableEnded && events(healthy.response).length === 2);
  assert.equal(reads, 1);
  for (const connection of [active, idle]) {
    assert.equal(events(connection.response, 'error')[0].code, 'AGENT_EVENTS_ACCESS_DENIED');
    assert(!connection.response.chunks.join('').includes('SECRET'));
    assertDetached(connection);
  }
  // An idle listener also closes when there are no publications at all.
  allowed = true;
  const heartbeatOnly = connect(hub, { validate });
  allowed = false;
  await until(() => heartbeatOnly.response.writableEnded);
  assert.equal(events(heartbeatOnly.response).length, 1);
  assert.equal(events(heartbeatOnly.response, 'error')[0].code, 'AGENT_EVENTS_ACCESS_DENIED');
  assertDetached(heartbeatOnly);
});

test('real loopback HTTP GET stays subscribed after request end and ends on hub close', async t => {
  const hub = createAgentEventHub({ heartbeatMs: 1000, minIntervalMs: 0 });
  let value = 1;
  const server = createServer((request, response) => hub.subscribe({ request, response, ownerId: 'alice', clientSource: 'web', sessionId: 'session', snapshot: () => ({ value }) }));
  t.after(async () => { hub.close(); await new Promise(resolve => server.close(resolve)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const request = get({ hostname: '127.0.0.1', port: server.address().port, path: '/' });
  const response = await new Promise((resolve, reject) => { request.once('response', resolve); request.once('error', reject); });
  let body = '';
  response.setEncoding('utf8'); response.on('data', chunk => { body += chunk; });
  await until(() => body.includes('"revision":1'));
  value = 2; hub.publish('alice', 'session');
  await until(() => body.includes('"revision":2'));
  assert(body.includes('"session":{"value":2}'));
  const ended = new Promise(resolve => response.once('end', resolve));
  hub.close();
  await ended;
});
