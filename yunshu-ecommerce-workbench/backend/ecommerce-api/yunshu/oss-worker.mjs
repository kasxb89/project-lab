import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCommerceStats } from './commerce-stats.mjs';
import { commerceRecordFilters, readCommerceRecords } from './commerce-records.mjs';

const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const UUID_PATTERN = new RegExp(`^${UUID}$`);
const OUTPUT_PATTERN = new RegExp(`^/api/outputs/(${UUID}\\.(png|jpg|jpeg|webp|gif|mp4|webm|wav|mp3|ogg|m4a|flac|aac))$`);
const SOURCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const STATUSES = new Set(['pending', 'archiving', 'failed', 'archived']);
const MIMES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac' };
const MEDIA_MIMES = new Set([...Object.values(MIMES), 'audio/x-wav', 'audio/mp3']);
const SCAN_LIMIT = 10_000;
const INTERVAL_MS = 15_000;
const LINK_SECONDS = 300;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = code => Object.assign(new Error(code), { code });
const iso = value => new Date(value).toISOString();
const dateTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : undefined;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validOwner = value => typeof value === 'string' && OWNER_PATTERN.test(value);
const sameOwner = row => validOwner(row.owner_id) && row.payloadId === row.id && (row.payloadOwner === null || row.payloadOwner === row.owner_id);
const finalRole = role => role === undefined || role === null || role === '' || role === 'final';
const safeName = (name, fallback) => typeof name === 'string' && name.trim() && !/[\x00-\x1f\x7f]|https?:\/\//i.test(name) ? basename(name.replaceAll('\\', '/')).slice(0, 160) : fallback;

function projection(fields, document = 'payload') {
  const json = `CASE WHEN json_valid(${document}) THEN ${document} ELSE '{}' END`;
  return Object.entries(fields).map(([alias, path]) => `json_extract(${json}, '$.${path}') AS "${alias}"`).join(',');
}

function validScanCursor(cursor) {
  const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 1024 && !id.includes('\0');
  return plain(cursor) && (cursor.assets === null || validId(cursor.assets)) && ['jobs', 'creativeJobs'].every(kind => cursor[kind] === null || (plain(cursor[kind]) && validId(cursor[kind].id) && Number.isSafeInteger(cursor[kind].outputOffset) && cursor[kind].outputOffset >= 0));
}

const initialScanCursor = () => ({ assets: null, jobs: null, creativeJobs: null });

// Deliberately project only identity, output references and media metadata.
// Store is never imported: no migrations, task recovery or source writes run.
// Each collection makes one bounded page of progress. Reaching its end wraps to
// the start, so newly inserted ids behind a persisted cursor are still found.
export async function readSourceCandidates(source, since, { limit = SCAN_LIMIT, cursor = initialScanCursor(), retryEntries = [] } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > SCAN_LIMIT) throw fail('SOURCE_LIMIT_INVALID');
  if (!validScanCursor(cursor) || !Array.isArray(retryEntries) || retryEntries.length > 32) throw fail('SOURCE_CURSOR_INVALID');
  const databasePath = join(source.dataDir, 'workspace.sqlite');
  if (!(await lstat(databasePath)).isFile()) throw fail('SOURCE_DATABASE_REJECTED');
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=150; PRAGMA trusted_schema=OFF; BEGIN;');
    const nextCursor = initialScanCursor();
    const sinceDate = iso(since);
    const future = document => `(${['createdAt', 'updatedAt', 'result.completedAt'].map(path => `julianday(json_extract(CASE WHEN json_valid(${document}) THEN ${document} ELSE '{}' END,'$.${path}'))>=julianday(?)`).join(' OR ')})`;
    const identity = { payloadId: 'id', payloadOwner: 'ownerId' };
    const jobFields = { ...identity, status: 'status', tool: 'tool', projectId: 'projectId', createdAt: 'createdAt', updatedAt: 'updatedAt', completedAt: 'result.completedAt', resultRole: 'result.outputRole', resultVideo: 'result.videoUrl', resultImage: 'result.imageUrl', resultAudio: 'result.audioUrl', resultOutput: 'result.outputUrl', resultUrl: 'result.url', width: 'result.width', height: 'result.height', duration: 'result.duration' };
    const readTask = database.prepare(`SELECT kind,id,owner_id,${projection(jobFields)} FROM resources WHERE kind IN ('jobs','creativeJobs') AND id=? ORDER BY kind LIMIT 2`);
    const projects = new Map(), byTask = new Map();
    const readProject = database.prepare(`SELECT id,owner_id,${projection(identity)} FROM resources WHERE kind='projects' AND id=?`);
    const refsFor = job => {
      const refs = { taskId: job.id, collection: job.kind };
      if (typeof job.tool === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(job.tool)) refs.tool = job.tool;
      if (UUID_PATTERN.test(job.projectId || '')) {
        if (!projects.has(job.projectId)) { const project = readProject.get(job.projectId); projects.set(job.projectId, project && sameOwner(project) ? project.owner_id : null); }
        if (projects.get(job.projectId) === job.owner_id) refs.projectId = job.projectId;
      }
      return refs;
    };
    const candidates = new Map();
    const add = candidate => {
      if (!validOwner(candidate.ownerId) || !MEDIA_MIMES.has(candidate.mime) || !finalRole(candidate.outputRole)) return;
      const generatedAt = dateTime(candidate.createdAt);
      if (generatedAt === undefined || generatedAt < since) return;
      candidate.createdAt = iso(generatedAt);
      candidate.type = candidate.mime.split('/')[0];
      candidate.name = safeName(candidate.name, candidate.resourceId);
      for (const field of ['width', 'height', 'duration']) if (!Number.isFinite(candidate[field]) || candidate[field] <= 0 || candidate[field] > 1e9) delete candidate[field];
      delete candidate.outputRole;
      const id = hash(JSON.stringify([source.id, candidate.ownerId, candidate.namespace, candidate.resourceId]));
      candidates.set(id, { ...candidate, id, sourceId: source.id });
    };
    const assetFields = { ...identity, source: 'source', name: 'name', mime: 'mime', size: 'size', createdAt: 'createdAt', outputRole: 'outputRole', taskId: 'taskId', tool: 'tool', width: 'width', height: 'height', duration: 'duration' };
    const assetRows = database.prepare(`SELECT id,owner_id,${projection(assetFields)} FROM resources WHERE kind='assets' AND id>? AND json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.source')='generated' AND julianday(json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END,'$.createdAt'))>=julianday(?) ORDER BY id LIMIT ?`).all(cursor.assets || '', sinceDate, limit + 1);
    const assets = assetRows.slice(0, limit);
    nextCursor.assets = assetRows.length > limit ? assets.at(-1).id : null;
    const addAsset = asset => {
      if (!sameOwner(asset) || !UUID_PATTERN.test(asset.id) || asset.source !== 'generated') return;
      let job;
      if (typeof asset.taskId === 'string' && asset.taskId) {
        if (!byTask.has(asset.taskId)) byTask.set(asset.taskId, readTask.all(asset.taskId));
        const matches = byTask.get(asset.taskId);
        // A known task is authoritative even if it is outside this scan's job
        // page or predates the baseline. Ambiguous/mismatched identities fail closed.
        if (matches.length) {
          if (matches.length !== 1 || !sameOwner(matches[0]) || matches[0].owner_id !== asset.owner_id || matches[0].status !== 'succeeded') return;
          job = matches[0];
        }
      }
      add({ namespace: 'assets', resourceId: asset.id, ownerId: asset.owner_id, name: asset.name, mime: asset.mime, size: asset.size, createdAt: asset.createdAt, outputRole: asset.outputRole, width: asset.width, height: asset.height, duration: asset.duration, refs: job ? refsFor(job) : (typeof asset.tool === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(asset.tool) ? { tool: asset.tool } : {}) });
    };
    for (const asset of assets) addAsset(asset);
    const addOutput = (job, value, extra = {}) => {
      if (job.status !== 'succeeded' || !finalRole(extra.outputRole ?? job.resultRole)) return;
      const match = typeof value === 'string' && OUTPUT_PATTERN.exec(value);
      if (!match) return;
      add({ namespace: 'outputs', resourceId: match[1], ownerId: job.owner_id, name: extra.name || match[1], mime: MIMES[match[2]], createdAt: extra.createdAt || job.completedAt || job.updatedAt, outputRole: extra.outputRole, width: extra.width ?? job.width, height: extra.height ?? job.height, duration: extra.duration ?? job.duration, refs: refsFor(job) });
    };
    const outputFields = { url: 'url', imageUrl: 'imageUrl', videoUrl: 'videoUrl', audioUrl: 'audioUrl', outputUrl: 'outputUrl', name: 'name', outputRole: 'outputRole', createdAt: 'createdAt', width: 'width', height: 'height', duration: 'duration' };
    // Point lookup of an already bounded job page happens before json_each.
    // Child outputs have their own bounded budget and continuation offset, so a
    // single large outputs array cannot truncate outputs or block later jobs.
    const readOutputs = database.prepare(`SELECT ${projection(outputFields, 'o.value')} FROM (SELECT payload FROM resources WHERE kind=? AND id=? AND owner_id=? LIMIT 1) r JOIN json_each(CASE WHEN json_valid(r.payload) THEN r.payload ELSE '{}' END,'$.outputs') o WHERE o.type='object' LIMIT ? OFFSET ?`);
    for (const kind of ['jobs', 'creativeJobs']) {
      const previous = cursor[kind];
      const resumeOutputs = previous && previous.outputOffset > 0;
      const jobs = database.prepare(`SELECT kind,id,owner_id,${projection(jobFields)} FROM resources WHERE kind=? AND id${resumeOutputs ? '>=' : '>'}? AND ${future('payload')} ORDER BY id LIMIT ?`).all(kind, previous?.id || '', sinceDate, sinceDate, sinceDate, limit + 1);
      let outputBudget = limit;
      for (const [index, job] of jobs.slice(0, limit).entries()) {
        const offset = resumeOutputs && job.id === previous.id ? previous.outputOffset : 0;
        if (sameOwner(job) && job.status === 'succeeded') {
          for (const key of ['resultVideo', 'resultImage', 'resultAudio', 'resultOutput', 'resultUrl']) addOutput(job, job[key]);
          const rows = readOutputs.all(kind, job.id, job.owner_id, outputBudget + 1, offset);
          for (const output of rows.slice(0, outputBudget)) for (const key of ['url', 'imageUrl', 'videoUrl', 'audioUrl', 'outputUrl']) addOutput(job, output[key], output);
          if (rows.length > outputBudget) {
            nextCursor[kind] = { id: job.id, outputOffset: offset + outputBudget };
            break;
          }
          outputBudget -= rows.length;
        }
        const moreJobs = index + 1 < jobs.length;
        nextCursor[kind] = moreJobs ? { id: job.id, outputOffset: 0 } : null;
        if (!outputBudget) break;
      }
    }
    // Pending/failed work is revalidated by a separately bounded round-robin
    // page. Its backoff is independent of how long a full discovery sweep takes.
    const readAsset = database.prepare(`SELECT id,owner_id,${projection(assetFields)} FROM resources WHERE kind='assets' AND id=? LIMIT 1`);
    const outputUrl = `json_extract(CASE WHEN json_valid(o.value) THEN o.value ELSE '{}' END,`;
    const matchingOutput = database.prepare(`SELECT ${projection(outputFields, 'o.value')} FROM (SELECT payload FROM resources WHERE kind=? AND id=? AND owner_id=? LIMIT 1) r JOIN json_each(CASE WHEN json_valid(r.payload) THEN r.payload ELSE '{}' END,'$.outputs') o WHERE o.type='object' AND (${['url', 'imageUrl', 'videoUrl', 'audioUrl', 'outputUrl'].map(key => `${outputUrl}'$.${key}')=?`).join(' OR ')}) LIMIT 1`);
    for (const entry of retryEntries) {
      if (entry.namespace === 'assets') {
        const asset = readAsset.get(entry.resourceId);
        if (asset?.owner_id === entry.ownerId) addAsset(asset);
        continue;
      }
      if (!['jobs', 'creativeJobs'].includes(entry.refs?.collection) || typeof entry.refs?.taskId !== 'string') continue;
      if (!byTask.has(entry.refs.taskId)) byTask.set(entry.refs.taskId, readTask.all(entry.refs.taskId));
      const matches = byTask.get(entry.refs.taskId), job = matches[0];
      if (matches.length !== 1 || !sameOwner(job) || job.owner_id !== entry.ownerId || job.kind !== entry.refs.collection || job.status !== 'succeeded') continue;
      const url = `/api/outputs/${entry.resourceId}`;
      for (const key of ['resultVideo', 'resultImage', 'resultAudio', 'resultOutput', 'resultUrl']) if (job[key] === url) addOutput(job, url);
      const output = matchingOutput.get(job.kind, job.id, job.owner_id, url, url, url, url, url);
      if (output) addOutput(job, url, output);
    }
    return { candidates: [...candidates.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)), nextCursor };
  } finally { database.close(); }
}

async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw fail('STATE_DIRECTORY_REJECTED');
  await chmod(path, 0o700);
}

async function privateFile(path) {
  const info = await lstat(path);
  if (!info.isFile() || (info.mode & 0o077) || info.uid !== process.getuid?.()) throw fail('PRIVATE_FILE_REJECTED');
  return info;
}

async function atomicJson(path, value) {
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(value)); await file.sync(); }
  finally { await file.close(); }
  try { await rename(temporary, path); }
  catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

function publicEntry(entry) {
  const result = {};
  for (const key of ['id', 'sourceId', 'ownerId', 'namespace', 'resourceId', 'type', 'mime', 'name', 'size', 'status', 'sha256', 'createdAt', 'uploadedAt', 'attempts', 'nextRetryAt', 'errorCode', 'refs', 'width', 'height', 'duration']) if (entry[key] !== undefined) result[key] = entry[key];
  return result;
}

function validResource(namespace, id) {
  return namespace === 'assets' ? UUID_PATTERN.test(id || '') : namespace === 'outputs' && OUTPUT_PATTERN.test(`/api/outputs/${id}`);
}

export async function createOssWorker({ sources, stateDir, store = null, now = Date.now, scanIntervalMs = INTERVAL_MS, retryBaseMs = 30_000, maxUploadsPerScan = 8, scanLimit = SCAN_LIMIT } = {}) {
  if (!Array.isArray(sources) || !sources.length || sources.length > 16 || !isAbsolute(stateDir || '') || !Number.isFinite(scanIntervalMs) || scanIntervalMs < 1 || !Number.isInteger(maxUploadsPerScan) || maxUploadsPerScan < 1 || maxUploadsPerScan > 32 || !Number.isInteger(scanLimit) || scanLimit < 1 || scanLimit > SCAN_LIMIT || !Number.isFinite(retryBaseMs) || retryBaseMs < 1) throw fail('WORKER_CONFIGURATION_INVALID');
  const configured = new Map();
  for (const source of sources) {
    if (!plain(source) || !SOURCE_PATTERN.test(source.id || '') || !isAbsolute(source.dataDir || '') || configured.has(source.id)) throw fail('SOURCE_CONFIGURATION_INVALID');
    const dataDir = await realpath(source.dataDir);
    if (!(await lstat(dataDir)).isDirectory()) throw fail('SOURCE_CONFIGURATION_INVALID');
    configured.set(source.id, { id: source.id, dataDir });
  }
  stateDir = resolve(stateDir);
  await privateDirectory(stateDir);
  const lockPath = join(stateDir, 'worker.lock');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    await privateFile(lockPath);
    let stale = false;
    try { const value = JSON.parse(await readFile(lockPath, 'utf8')); if (!Number.isInteger(value.pid) || value.pid < 1) throw fail('WORKER_LOCK_INVALID'); process.kill(value.pid, 0); }
    catch (probe) { if (probe.code === 'ESRCH') stale = true; else throw fail('WORKER_ALREADY_RUNNING'); }
    if (!stale) throw fail('WORKER_ALREADY_RUNNING');
    await unlink(lockPath); lock = await open(lockPath, 'wx', 0o600);
  }
  let timer, closed = false, scanPromise, closePromise, uploadController, active = 0, lastScanAt = null, lastErrorCode = null;
  const sourceHealth = new Map([...configured.keys()].map(id => [id, { id, status: 'pending', lastScanAt: null, errorCode: null }]));
  const indexPath = join(stateDir, 'index.json');
  let state, token;
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, startedAt: iso(now()) })); await lock.sync();
    try { await privateFile(indexPath); state = JSON.parse(await readFile(indexPath, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw fail('STATE_INVALID'); state = { schema: 1, since: iso(now()), sourceBindings: {}, items: [] }; }
    if (state.schema !== 1 || dateTime(state.since) === undefined || !plain(state.sourceBindings) || !Array.isArray(state.items) || (state.scanCursors !== undefined && !plain(state.scanCursors)) || (state.retryCursors !== undefined && !plain(state.retryCursors))) throw fail('STATE_INVALID');
    state.scanCursors ||= {}; state.retryCursors ||= {};
    for (const cursor of Object.values(state.retryCursors)) if (cursor !== null && !HASH_PATTERN.test(cursor || '')) throw fail('STATE_INVALID');
    for (const cursor of Object.values(state.scanCursors)) if (!validScanCursor(cursor)) throw fail('STATE_INVALID');
    const ids = new Set();
    for (const entry of state.items) {
      if (!plain(entry) || !SOURCE_PATTERN.test(entry.sourceId || '') || !validOwner(entry.ownerId) || !validResource(entry.namespace, entry.resourceId) || entry.id !== hash(JSON.stringify([entry.sourceId, entry.ownerId, entry.namespace, entry.resourceId])) || ids.has(entry.id) || !STATUSES.has(entry.status) || !MEDIA_MIMES.has(entry.mime)) throw fail('STATE_INVALID');
      if (entry.status === 'archived' && (!HASH_PATTERN.test(entry.sha256 || '') || !Number.isSafeInteger(entry.size) || entry.size < 1 || typeof entry.key !== 'string')) throw fail('STATE_INVALID');
      ids.add(entry.id);
      if (entry.status === 'archiving') Object.assign(entry, { status: 'failed', errorCode: 'ARCHIVE_INTERRUPTED', nextRetryAt: iso(now()) });
    }
    for (const source of configured.values()) {
      const binding = hash(source.dataDir);
      if (state.sourceBindings[source.id] && state.sourceBindings[source.id] !== binding) throw fail('SOURCE_BINDING_CHANGED');
      state.sourceBindings[source.id] = binding;
    }
    await atomicJson(indexPath, state); // Persist the future-only baseline before the first scan.
    const tokenPath = join(stateDir, 'service-token');
    try {
      const file = await open(tokenPath, 'wx', 0o600);
      try { await file.writeFile(randomBytes(32).toString('hex')); await file.sync(); } finally { await file.close(); }
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    await privateFile(tokenPath); token = (await readFile(tokenPath, 'utf8')).trim();
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw fail('SERVICE_TOKEN_INVALID');
  } catch (error) { await lock.close(); await unlink(lockPath).catch(() => {}); throw error; }
  const entries = new Map(state.items.map(entry => [entry.id, entry]));
  const tokenDigest = createHash('sha256').update(token).digest();
  const persist = () => atomicJson(indexPath, { ...state, items: [...entries.values()] });

  const scan = async () => {
    const currentCandidates = new Set(), retryCandidates = new Set();
    for (const source of configured.values()) {
      const health = sourceHealth.get(source.id);
      try {
        const retryEntries = [];
        const previous = state.retryCursors[source.id];
        let afterCursor = !previous;
        for (const entry of entries.values()) {
          if (!afterCursor) { if (entry.id === previous) afterCursor = true; continue; }
          if (entry.sourceId === source.id && ['pending', 'failed'].includes(entry.status) && (!entry.nextRetryAt || Date.parse(entry.nextRetryAt) <= now())) retryEntries.push(entry);
          if (retryEntries.length === maxUploadsPerScan) break;
        }
        if (previous && retryEntries.length < maxUploadsPerScan) for (const entry of entries.values()) {
          if (entry.id === previous) break;
          if (entry.sourceId === source.id && ['pending', 'failed'].includes(entry.status) && (!entry.nextRetryAt || Date.parse(entry.nextRetryAt) <= now())) retryEntries.push(entry);
          if (retryEntries.length === maxUploadsPerScan) break;
        }
        // Include the previous item after a complete round, including a queue
        // containing only that item. It must remain retryable after restart.
        if (previous && retryEntries.length < maxUploadsPerScan) {
          const entry = entries.get(previous);
          if (entry?.sourceId === source.id && ['pending', 'failed'].includes(entry.status) && (!entry.nextRetryAt || Date.parse(entry.nextRetryAt) <= now())) retryEntries.push(entry);
        }
        const { candidates, nextCursor } = await readSourceCandidates(source, Date.parse(state.since), { limit: scanLimit, cursor: state.scanCursors[source.id], retryEntries });
        state.scanCursors[source.id] = nextCursor;
        if (retryEntries.length) state.retryCursors[source.id] = retryEntries.at(-1).id;
        const revalidated = new Set(candidates.map(candidate => candidate.id));
        for (const entry of retryEntries) if (revalidated.has(entry.id)) retryCandidates.add(entry.id);
        for (const candidate of candidates) { currentCandidates.add(candidate.id); if (!entries.has(candidate.id)) entries.set(candidate.id, { ...candidate, size: Number.isSafeInteger(candidate.size) && candidate.size > 0 ? candidate.size : 0, status: 'pending', sha256: null, uploadedAt: null, attempts: 0, nextRetryAt: null, errorCode: null }); }
        Object.assign(health, { status: 'ready', lastScanAt: iso(now()), errorCode: null });
      } catch (error) { Object.assign(health, { status: 'unavailable', lastScanAt: iso(now()), errorCode: 'SOURCE_READ_FAILED' }); }
    }
    await persist();
    if (store) {
      let uploads = 0;
      const uploadOrder = function* () { yield* retryCandidates; for (const id of currentCandidates) if (!retryCandidates.has(id)) yield id; };
      for (const id of uploadOrder()) {
        const entry = entries.get(id);
        if (closed || uploads >= maxUploadsPerScan) break;
        if (!configured.has(entry.sourceId) || !['pending', 'failed'].includes(entry.status) || (entry.nextRetryAt && Date.parse(entry.nextRetryAt) > now())) continue;
        const source = configured.get(entry.sourceId);
        if (sourceHealth.get(source.id).status !== 'ready' || !currentCandidates.has(entry.id)) continue;
        uploads++; active = 1;
        Object.assign(entry, { status: 'archiving', attempts: entry.attempts + 1, nextRetryAt: null, errorCode: null });
        await persist();
        try {
          const directory = join(source.dataDir, entry.namespace), filePath = join(directory, entry.resourceId);
          if (!(await lstat(directory)).isDirectory()) throw fail('LOCAL_FILE_REJECTED');
          const before = await lstat(filePath);
          if (!before.isFile() || before.size < 1 || !Number.isSafeInteger(before.size) || (entry.size && before.size !== entry.size)) throw fail('LOCAL_FILE_REJECTED');
          uploadController = new AbortController();
          const archived = await store.uploadFile({ signal: AbortSignal.any([uploadController.signal, AbortSignal.timeout(15 * 60_000)]), sourceId: entry.sourceId, ownerId: entry.ownerId, namespace: entry.namespace, id: entry.resourceId, filePath, mime: entry.mime });
          const after = await lstat(filePath);
          if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw fail('LOCAL_FILE_CHANGED');
          const expectedKey = store.keyFor({ sourceId: entry.sourceId, ownerId: entry.ownerId, namespace: entry.namespace, id: entry.resourceId });
          if (!plain(archived) || archived.key !== expectedKey || archived.size !== before.size || archived.mime !== entry.mime || !HASH_PATTERN.test(archived.sha256 || '') || dateTime(archived.archivedAt) === undefined) throw fail('ARCHIVE_RECEIPT_INVALID');
          Object.assign(entry, { status: 'archived', size: archived.size, key: archived.key, sha256: archived.sha256, uploadedAt: archived.archivedAt, bucket: archived.bucket, errorCode: null, nextRetryAt: null });
        } catch (error) {
          const errorCode = ['LOCAL_FILE_REJECTED', 'LOCAL_FILE_CHANGED', 'ARCHIVE_RECEIPT_INVALID'].includes(error.code) ? error.code : 'ARCHIVE_UPLOAD_FAILED';
          Object.assign(entry, { status: 'failed', errorCode, nextRetryAt: iso(now() + Math.min(3_600_000, retryBaseMs * 2 ** Math.min(entry.attempts - 1, 10))) });
        } finally { active = 0; uploadController = undefined; }
        await persist();
      }
    }
    lastScanAt = iso(now()); lastErrorCode = null;
    return health();
  };
  const scanOnce = () => {
    if (closed) return Promise.reject(fail('WORKER_CLOSED'));
    if (!scanPromise) scanPromise = scan().catch(error => { lastErrorCode = 'SCAN_FAILED'; throw error; }).finally(() => { scanPromise = undefined; });
    return scanPromise;
  };
  const health = () => {
    const queue = { pending: 0, archived: 0, failed: 0, active };
    for (const entry of entries.values()) if (configured.has(entry.sourceId) && entry.status in queue) queue[entry.status]++;
    return { status: 'ok', enabled: Boolean(store), since: state.since, scanIntervalMs, sources: [...sourceHealth.values()].map(value => ({ ...value })), queue, lastScanAt, errorCode: lastErrorCode };
  };
  const link = async (entry, method, download) => {
    if (!store || !entry || !configured.has(entry.sourceId) || entry.status !== 'archived') throw fail('ARTIFACT_NOT_FOUND');
    const expectedKey = store.keyFor({ sourceId: entry.sourceId, ownerId: entry.ownerId, namespace: entry.namespace, id: entry.resourceId });
    if (entry.key !== expectedKey) throw fail('ARTIFACT_NOT_FOUND');
    const url = await store.signedDownload({ key: entry.key, filename: entry.name, disposition: download ? 'attachment' : 'inline', expiresSeconds: LINK_SECONDS, method });
    const parsed = typeof url === 'string' && new URL(url);
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) throw fail('SIGNATURE_INVALID');
    return { url, expiresAt: iso(now() + LINK_SECONDS * 1000) };
  };
  const send = (response, status, body) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); };
  const server = http.createServer(async (request, response) => {
    const provided = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(request.headers.authorization || '')?.[1] || '';
    const received = createHash('sha256').update(provided).digest();
    if (!timingSafeEqual(received, tokenDigest)) { send(response, 401, { error: { code: 'UNAUTHORIZED' } }); return; }
    if (request.method !== 'GET') { send(response, 405, { error: { code: 'METHOD_NOT_ALLOWED' } }); return; }
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.origin !== 'http://127.0.0.1' || request.url.startsWith('//')) throw fail('INVALID_REQUEST');
      const params = url.searchParams;
      for (const key of params.keys()) if (params.getAll(key).length !== 1) throw fail('INVALID_REQUEST');
      if (url.pathname === '/health') { send(response, 200, health()); return; }
      if (url.pathname === '/commerce/stats') {
        if ([...params.keys()].some(key => key !== 'sourceId') || !configured.has(params.get('sourceId'))) throw fail('INVALID_REQUEST');
        try { send(response, 200, await readCommerceStats(configured.get(params.get('sourceId')), now)); }
        catch { send(response, 502, { error: { code: 'COMMERCE_STATS_UNAVAILABLE' } }); }
        return;
      }
      if (url.pathname === '/commerce/records') {
        const selection = commerceRecordFilters(params);
        if (!configured.has(params.get('sourceId'))) throw fail('INVALID_REQUEST');
        try { send(response, 200, await readCommerceRecords(configured.get(params.get('sourceId')), selection, now)); }
        catch { send(response, 502, { error: { code: 'COMMERCE_RECORDS_UNAVAILABLE' } }); }
        return;
      }
      if (url.pathname === '/artifacts') {
        const page = Number(params.get('page') || 1), pageSize = Number(params.get('pageSize') || 25);
        const filters = Object.fromEntries(['type', 'source', 'status', 'search'].map(key => [key, params.get(key) || '']));
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 || (filters.type && !['all', 'image', 'video', 'audio'].includes(filters.type)) || (filters.status && filters.status !== 'all' && !STATUSES.has(filters.status)) || filters.search.length > 200 || /[\x00-\x1f\x7f]/.test(filters.search)) throw fail('INVALID_REQUEST');
        const search = filters.search.toLowerCase();
        const items = [...entries.values()].filter(entry => configured.has(entry.sourceId) && (!filters.type || filters.type === 'all' || entry.type === filters.type) && (!filters.source || filters.source === 'all' || entry.sourceId === filters.source) && (!filters.status || filters.status === 'all' || entry.status === filters.status) && (!search || [entry.name, entry.resourceId, entry.refs?.taskId, entry.refs?.projectId, entry.refs?.tool].some(value => typeof value === 'string' && value.toLowerCase().includes(search)))).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
        send(response, 200, { items: items.slice((page - 1) * pageSize, page * pageSize).map(publicEntry), total: items.length, page, pageSize, since: state.since }); return;
      }
      const method = params.get('method') || 'GET', download = params.get('download') || '0';
      if (!['GET', 'HEAD'].includes(method) || !['0', '1'].includes(download)) throw fail('INVALID_REQUEST');
      const match = /^\/artifacts\/([a-f0-9]{64})\/link$/.exec(url.pathname);
      if (match) { send(response, 200, await link(entries.get(match[1]), method, download === '1')); return; }
      if (url.pathname === '/resolve') {
        const sourceId = params.get('sourceId'), ownerId = params.get('ownerId'), namespace = params.get('namespace'), id = params.get('id');
        if (!SOURCE_PATTERN.test(sourceId || '') || !validOwner(ownerId) || !validResource(namespace, id)) throw fail('INVALID_REQUEST');
        const entry = entries.get(hash(JSON.stringify([sourceId, ownerId, namespace, id])));
        send(response, 200, await link(entry, method, download === '1')); return;
      }
      send(response, 404, { error: { code: 'NOT_FOUND' } });
    } catch (error) { send(response, error.code === 'ARTIFACT_NOT_FOUND' ? 404 : error.code === 'INVALID_REQUEST' ? 400 : 502, { error: { code: error.code === 'ARTIFACT_NOT_FOUND' ? 'ARTIFACT_NOT_FOUND' : error.code === 'INVALID_REQUEST' ? 'INVALID_REQUEST' : 'ARCHIVE_SERVICE_FAILED' } }); }
  });
  server.requestTimeout = 10_000; server.headersTimeout = 10_000;
  return {
    scanOnce, health,
    async listen(port = 4182) { await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', accept); }); return server.address(); },
    start() { if (!timer && !closed) timer = setInterval(() => { scanOnce().catch(() => {}); }, scanIntervalMs); return scanOnce(); },
    close() {
      closePromise ||= (async () => { closed = true; clearInterval(timer); uploadController?.abort(); await scanPromise?.catch(() => {}); if (server.listening) { server.closeIdleConnections(); await new Promise(accept => server.close(accept)); } await lock.close(); await unlink(lockPath).catch(() => {}); })();
      return closePromise;
    },
  };
}

export async function workerFromEnvironment(environment = process.env) {
  let sources;
  try { sources = JSON.parse(environment.YUNSHU_OSS_SOURCES || 'null'); } catch { throw fail('SOURCE_CONFIGURATION_INVALID'); }
  const stateDir = environment.YUNSHU_OSS_STATE || join(dirname(fileURLToPath(import.meta.url)), '.data', 'oss-worker');
  const { loadOssArtifactConfig, createOssArtifactStore } = await import('../../../server/oss-artifacts.mjs');
  const config = await loadOssArtifactConfig(environment);
  const store = config ? createOssArtifactStore(config) : null;
  return createOssWorker({ sources, stateDir, store });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let worker;
  try {
    worker = await workerFromEnvironment();
    if (process.argv.includes('--once')) { const result = await worker.scanOnce(); process.stdout.write(JSON.stringify(result) + '\n'); await worker.close(); }
    else { await worker.listen(); await worker.start(); process.stdout.write('云枢视频归档服务 http://127.0.0.1:4182\n'); for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => worker.close().catch(() => { process.exitCode = 1; })); }
  } catch { await worker?.close().catch(() => {}); process.stderr.write('Archive worker failed; check its private configuration and state\n'); process.exitCode = 1; }
}
