import { performance } from 'node:perf_hooks';
import { HttpError } from './validation.mjs';

const ERRORS = {
  snapshot: { code: 'AGENT_EVENTS_SNAPSHOT_FAILED', error: 'Agent 会话快照暂时不可用，请重新连接' },
  size: { code: 'AGENT_EVENTS_TOO_LARGE', error: 'Agent 会话快照超过传输上限' },
  slow: { code: 'AGENT_EVENTS_SLOW_CLIENT', error: 'Agent 会话连接接收过慢，请重新连接' },
  access: { code: 'AGENT_EVENTS_ACCESS_DENIED', error: 'Agent 会话访问权限已失效，请重新登录' },
};
const HEADERS = {
  'Content-Type': 'text/event-stream;charset=utf-8',
  'Cache-Control': 'no-cache,no-store,no-transform',
  'X-Accel-Buffering': 'no',
  Connection: 'keep-alive',
};

/** Read-only full snapshots. Authentication and public-view filtering belong to the caller. */
export function createAgentEventHub({
  heartbeatMs = 15000,
  minIntervalMs = 100,
  maxClientsPerOwner = 8,
  maxClients = 128,
  maxEventBytes = 4 * 1024 * 1024,
  maxBufferedBytes = 4 * 1024 * 1024,
} = {}) {
  for (const [name, value] of Object.entries({ heartbeatMs, minIntervalMs, maxClientsPerOwner, maxClients, maxEventBytes, maxBufferedBytes })) {
    if (!Number.isSafeInteger(value) || value < (name === 'minIntervalMs' ? 0 : 1) || (['heartbeatMs', 'minIntervalMs'].includes(name) && value > 2147483647)) {
      throw new RangeError(`Invalid Agent event hub option: ${name}`);
    }
  }

  const clients = new Set(), owners = new Map();
  let closed = false;

  function detach(client) {
    if (!client.attached) return;
    client.attached = false;
    clients.delete(client);
    const owner = owners.get(client.ownerId), session = owner?.sessions.get(client.sessionId);
    session?.delete(client);
    if (session?.size === 0) owner.sessions.delete(client.sessionId);
    if (owner && --owner.count === 0) owners.delete(client.ownerId);
    clearTimeout(client.flushTimer);
    clearTimeout(client.blockedTimer);
    clearInterval(client.heartbeatTimer);
    client.flushTimer = client.blockedTimer = client.heartbeatTimer = null;
    client.dirty = false;
    client.request.off('aborted', client.onDisconnect);
    client.request.off('error', client.onDisconnect);
    client.response.off('close', client.onDisconnect);
    client.response.off('finish', client.onDisconnect);
    client.response.off('error', client.onResponseError);
    client.response.off('drain', client.onDrain);
  }

  function buffered(response) {
    const value = response.writableLength ?? 0;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : Infinity;
  }

  function end(client, error) {
    if (!client.attached) return;
    const { response } = client;
    detach(client);
    if (response.destroyed || response.writableEnded) return;
    try {
      // A congested connection must never gain another queued frame, even an error frame.
      if (client.blocked || buffered(response) > maxBufferedBytes) {
        response.destroy();
        return;
      }
      if (error) {
        const frame = `event: error\ndata: ${JSON.stringify(error)}\n\n`;
        if (buffered(response) + Buffer.byteLength(frame) > maxBufferedBytes || response.write(frame) === false) {
          response.destroy();
          return;
        }
      }
      response.end();
    } catch {
      try { response.destroy(); } catch { /* A failed transport is already detached. */ }
    }
  }

  function snapshotFrame(client, revision) {
    let json;
    try {
      const session = client.snapshot();
      if (!session || typeof session !== 'object' || Array.isArray(session) || typeof session.then === 'function') {
        // The API is deliberately synchronous; never serialize an unresolved promise as a view.
        if (session instanceof Promise) session.catch(() => {});
        throw new Error('Invalid snapshot');
      }
      json = JSON.stringify({ sessionId: client.sessionId, revision, session });
    } catch {
      throw new HttpError(503, ERRORS.snapshot.error, ERRORS.snapshot.code);
    }
    if (Buffer.byteLength(json) > maxEventBytes) throw new HttpError(413, ERRORS.size.error, ERRORS.size.code);
    return `event: snapshot\ndata: ${json}\n\n`;
  }

  function validateAccess(client) {
    try {
      const value = client.validate?.();
      if (value && typeof value.then === 'function') {
        if (value instanceof Promise) value.catch(() => {});
        throw new Error('Validation must be synchronous');
      }
    } catch {
      throw new HttpError(401, ERRORS.access.error, ERRORS.access.code);
    }
  }

  function write(client, frame) {
    const { response } = client;
    if (!client.attached) return false;
    if (response.destroyed || response.writableEnded) { detach(client); return false; }
    try {
      if (buffered(response) + Buffer.byteLength(frame) > maxBufferedBytes) {
        end(client, ERRORS.slow);
        return false;
      }
      const ready = response.write(frame);
      if (!client.attached) return false;
      if (buffered(response) > maxBufferedBytes) {
        end(client, ERRORS.slow);
        return false;
      }
      if (ready === false) {
        client.blocked = true;
        // One accepted frame may wait for drain; no snapshot or heartbeat is queued behind it.
        client.blockedTimer = setTimeout(() => end(client, ERRORS.slow), heartbeatMs);
        client.blockedTimer.unref?.();
      }
      return true;
    } catch {
      end(client, ERRORS.snapshot);
      return false;
    }
  }

  function schedule(client) {
    if (!client.attached || !client.dirty || client.blocked || client.flushTimer) return;
    const wait = Math.max(0, Math.ceil(client.lastSnapshotAt + minIntervalMs - performance.now()));
    client.flushTimer = setTimeout(() => {
      client.flushTimer = null;
      if (!client.attached || client.blocked || !client.dirty) return;
      if (performance.now() < client.lastSnapshotAt + minIntervalMs) { schedule(client); return; }
      client.dirty = false;
      let frame;
      try { validateAccess(client); frame = snapshotFrame(client, client.revision + 1); }
      catch (error) {
        end(client, error.code === ERRORS.size.code ? ERRORS.size : error.code === ERRORS.access.code ? ERRORS.access : ERRORS.snapshot);
        return;
      }
      if (write(client, frame)) {
        client.revision++;
        client.lastSnapshotAt = performance.now();
        schedule(client);
      }
    }, wait);
    client.flushTimer.unref?.();
  }

  function subscribe({ request, response, ownerId, clientSource, sessionId, snapshot, validate }) {
    if (closed) throw new HttpError(503, 'Agent 会话事件服务已停止', 'AGENT_EVENTS_CLOSED');
    if (typeof ownerId !== 'string' || !ownerId || typeof sessionId !== 'string' || !sessionId || typeof snapshot !== 'function' || (validate !== undefined && typeof validate !== 'function')) {
      throw new HttpError(400, 'Agent 会话事件参数无效', 'AGENT_EVENTS_INPUT');
    }
    const owner = owners.get(ownerId);
    if (clients.size >= maxClients || (owner?.count || 0) >= maxClientsPerOwner) {
      throw new HttpError(429, 'Agent 会话连接数已达上限，请关闭其他连接后重试', 'AGENT_EVENTS_LIMIT');
    }
    if (request.aborted || response.destroyed || response.writableEnded) return () => {};
    const client = {
      request, response, ownerId, clientSource, sessionId, snapshot, validate,
      attached: false, dirty: false, blocked: false, revision: 0, lastSnapshotAt: 0,
      flushTimer: null, heartbeatTimer: null, blockedTimer: null,
    };
    // Serialize before sending headers so an oversized initial view remains a normal HTTP 413.
    validateAccess(client);
    const initial = snapshotFrame(client, 1);
    client.onDisconnect = () => detach(client);
    client.onResponseError = () => end(client);
    client.onDrain = () => {
      if (!client.attached) return;
      client.blocked = false;
      clearTimeout(client.blockedTimer);
      client.blockedTimer = null;
      schedule(client);
    };
    let bucket = owner;
    if (!bucket) { bucket = { count: 0, sessions: new Map() }; owners.set(ownerId, bucket); }
    let session = bucket.sessions.get(sessionId);
    if (!session) { session = new Set(); bucket.sessions.set(sessionId, session); }
    session.add(client);
    bucket.count++;
    clients.add(client);
    client.attached = true;
    request.on('aborted', client.onDisconnect);
    request.on('error', client.onDisconnect);
    response.on('close', client.onDisconnect);
    response.on('finish', client.onDisconnect);
    response.on('error', client.onResponseError);
    response.on('drain', client.onDrain);
    try {
      response.writeHead(200, HEADERS);
      response.flushHeaders?.();
    } catch {
      end(client);
      return () => {};
    }
    if (write(client, initial)) {
      client.revision = 1;
      client.lastSnapshotAt = performance.now();
      client.heartbeatTimer = setInterval(() => {
        try { validateAccess(client); }
        catch { end(client, ERRORS.access); return; }
        if (!client.blocked) write(client, ': heartbeat\n\n');
      }, heartbeatMs);
      client.heartbeatTimer.unref?.();
    }
    return () => end(client);
  }

  function publish(ownerId, sessionId) {
    if (closed) return;
    for (const client of owners.get(ownerId)?.sessions.get(sessionId) || []) {
      client.dirty = true;
      schedule(client);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const client of clients) end(client);
  }

  return { subscribe, publish, close };
}
