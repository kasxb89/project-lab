import { DatabaseSync, backup } from 'node:sqlite';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, readdir, lstat, chmod, copyFile, rename, unlink, stat } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planUnifiedStoreMigration } from '../server/unified-store-migration.mjs';
import { loadUnifiedLocalRuntime } from '../server/unified-local-runtime.mjs';

const kinds = ['assets', 'projects', 'jobs', 'records', 'creativeJobs'];
const directories = ['assets', 'outputs', 'manifests', 'text-inputs'];
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = code => { const error = new Error(code); error.code = code; throw error; };
const absent = error => error?.code === 'ENOENT';
async function exists(path) { try { return await lstat(path); } catch (error) { if (absent(error)) return null; throw error; } }
async function privateDirectory(path) { await mkdir(path, { recursive: true, mode: 0o700 }); const value = await lstat(path); if (!value.isDirectory() || value.isSymbolicLink()) fail('UNSAFE_DIRECTORY'); await chmod(path, 0o700); }
async function atomicJson(path, value) { await privateDirectory(dirname(path)); const temporary = path + '.' + randomUUID() + '.tmp'; let file; try { file = await open(temporary, 'wx', 0o600); await file.writeFile(JSON.stringify(value, null, 2) + '\n'); await file.sync(); await file.close(); file = undefined; await rename(temporary, path); } finally { await file?.close(); await unlink(temporary).catch(() => {}); } }
async function privateJson(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat(); if (!before.isFile() || before.mode & 0o077 || before.nlink !== 1 || before.size > 16384) fail('INCOMPLETE_UNIFIED_CONFIGURATION');
    const bytes = Buffer.alloc(16385); let length = 0;
    for (;;) { const part = await file.read(bytes, length, bytes.length - length, length); if (!part.bytesRead) break; length += part.bytesRead; if (length === bytes.length) fail('INCOMPLETE_UNIFIED_CONFIGURATION'); }
    const after = await file.stat(); if (length !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs) fail('INCOMPLETE_UNIFIED_CONFIGURATION');
    return JSON.parse(bytes.subarray(0, length).toString('utf8'));
  } catch { fail('INCOMPLETE_UNIFIED_CONFIGURATION'); } finally { await file?.close(); }
}
async function assertStopped(directory) {
  const lock = await exists(join(directory, 'instance.lock')); if (!lock) return;
  if (!lock.isFile() || lock.isSymbolicLink() || lock.size > 4096) fail('UNSAFE_STORE_LOCK');
  let value; try { value = JSON.parse(await readFile(join(directory, 'instance.lock'), 'utf8')); } catch { fail('INVALID_STORE_LOCK'); }
  if (!Number.isSafeInteger(value.pid) || value.pid < 1) fail('INVALID_STORE_LOCK');
  try { process.kill(value.pid, 0); fail('STORE_RUNNING'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
function rows(database) {
  return database.prepare('SELECT kind,id,owner_id,payload FROM resources ORDER BY kind,id').all().map(row => {
    let value; try { value = JSON.parse(row.payload); } catch { fail('INVALID_RESOURCE_JSON'); }
    if (!kinds.includes(row.kind) || row.id !== value.id || row.owner_id !== value.ownerId) fail('RESOURCE_OWNER_MISMATCH');
    return { kind: row.kind, id: row.id, ownerId: row.owner_id, value };
  });
}
function readDatabase(path) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000');
    const resourceRows = rows(database), snapshot = { schemaVersion: 3, ...Object.fromEntries(kinds.map(kind => [kind, resourceRows.filter(row => row.kind === kind).map(row => row.value)])) };
    return { snapshot, fingerprint: hash(JSON.stringify(resourceRows)), metadata: Object.fromEntries(database.prepare('SELECT key,value FROM metadata').all().map(row => [row.key, row.value])) };
  } finally { database.close(); }
}
async function fileHash(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const before = await file.stat({ bigint: true }); if (!before.isFile() || before.size > 2n * 1024n * 1024n * 1024n) fail('UNSAFE_MEDIA_FILE');
    const sum = createHash('sha256'), buffer = Buffer.allocUnsafe(256 * 1024); let offset = 0;
    for (;;) { const part = await file.read(buffer, 0, buffer.length, offset); if (!part.bytesRead) break; offset += part.bytesRead; if (BigInt(offset) > before.size) fail('MEDIA_CHANGED'); sum.update(buffer.subarray(0, part.bytesRead)); }
    const after = await file.stat({ bigint: true });
    if (before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || BigInt(offset) !== before.size) fail('MEDIA_CHANGED');
    return { bytes: offset, sha256: sum.digest('hex') };
  } finally { await file?.close(); }
}
async function mediaManifest(directory) {
  const result = [];
  for (const group of directories) {
    const location = join(directory, group), info = await exists(location); if (!info) continue;
    if (!info.isDirectory() || info.isSymbolicLink()) fail('UNSAFE_MEDIA_DIRECTORY');
    for (const entry of (await readdir(location, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/.test(entry.name)) fail('UNSAFE_MEDIA_FILE');
      result.push({ group, name: entry.name, ...await fileHash(join(location, entry.name)) });
    }
  }
  return result;
}
async function copiedFile(source, target, expected, onCreated = () => {}) {
  await privateDirectory(dirname(target)); await copyFile(source, target, constants.COPYFILE_EXCL); onCreated(); await chmod(target, 0o600);
  const actual = await fileHash(target); if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) fail('MEDIA_COPY_MISMATCH');
}

export async function unifyLocalDatabases({ root, secondaryOwnerId, migrationId, confirmedMerge = false, nowMs = Date.now(), dryRun = false, failAt } = {}) {
  if (typeof root !== 'string' || !/^user_[a-f0-9-]{36}$/.test(secondaryOwnerId || '') || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(migrationId || '') || confirmedMerge !== true || !Number.isSafeInteger(nowMs)) fail('EXPLICIT_TEST_ACCOUNT_MERGE_REQUIRED');
  const primaryDirectory = resolve(root, '.data'), secondaryDirectory = join(primaryDirectory, 'wechat-local');
  for (const path of [primaryDirectory, secondaryDirectory]) { const info = await lstat(path); if (!info.isDirectory() || info.isSymbolicLink()) fail('UNSAFE_DIRECTORY'); }
  const primaryPath = join(primaryDirectory, 'workspace.sqlite'), secondaryPath = join(secondaryDirectory, 'workspace.sqlite');
  const primary = readDatabase(primaryPath), secondary = readDatabase(secondaryPath), markerKey = 'unified-local-migration:' + migrationId;
  if (primary.metadata[markerKey]) {
    const marker = JSON.parse(primary.metadata[markerKey]);
    if (marker.sourceFingerprint !== secondary.fingerprint || marker.secondaryOwnerId !== secondaryOwnerId || marker.canonicalOwnerId !== 'local') fail('MIGRATION_MARKER_MISMATCH');
    let configured; try { configured = await loadUnifiedLocalRuntime({ root, host: '127.0.0.1', port: 4174, dataDir: primaryDirectory }); } catch { fail('INCOMPLETE_UNIFIED_CONFIGURATION'); }
    const login = await privateJson(join(primaryDirectory, 'unified-backend/operator-login.private.json')), retired = await privateJson(join(secondaryDirectory, 'unified-retired.json'));
    if (!configured?.enabled || configured.identityConfig.localTestAccess.id !== login.capabilityId || configured.identityConfig.localTestAccess.codeHash !== hash(login.code || '') || configured.identityConfig.localTestAccess.expiresAtMs !== login.expiresAtMs || retired.version !== 1 || retired.migrationId !== migrationId || retired.canonicalDataDir !== primaryDirectory) fail('INCOMPLETE_UNIFIED_CONFIGURATION');
    return { alreadyApplied: true, report: marker.report };
  }
  const planned = planUnifiedStoreMigration({ primarySnapshot: primary.snapshot, secondarySnapshot: secondary.snapshot, secondaryOwnerId, canonicalOwnerId: 'local', migrationId, nowMs });
  const primaryFiles = await mediaManifest(primaryDirectory), secondaryFiles = await mediaManifest(secondaryDirectory);
  for (const file of secondaryFiles) { const collision = primaryFiles.find(item => item.group === file.group && item.name === file.name); if (collision && (collision.sha256 !== file.sha256 || collision.bytes !== file.bytes)) fail('MEDIA_ID_COLLISION'); }
  if (dryRun) return { dryRun: true, report: planned.report, files: { primary: primaryFiles.length, secondary: secondaryFiles.length } };
  await assertStopped(primaryDirectory); await assertStopped(secondaryDirectory);
  const runtimeDirectory = join(primaryDirectory, 'unified-backend'), runtimeFile = join(runtimeDirectory, 'runtime.json');
  if (await exists(runtimeFile) || await exists(join(secondaryDirectory, 'unified-retired.json'))) fail('UNEXPECTED_UNIFIED_CONFIGURATION');
  const backupDirectory = join(primaryDirectory, 'unification-backups', migrationId);
  if (await exists(backupDirectory)) fail('BACKUP_DIRECTORY_ALREADY_EXISTS');
  await privateDirectory(backupDirectory);
  const backupPaths = { primary: join(backupDirectory, 'primary.sqlite'), secondary: join(backupDirectory, 'secondary.sqlite') };
  for (const [name, path] of [['primary', primaryPath], ['secondary', secondaryPath]]) { const database = new DatabaseSync(path, { readOnly: true }); try { await backup(database, backupPaths[name]); await chmod(backupPaths[name], 0o600); } finally { database.close(); } }
  for (const [name, directory, manifest] of [['primary', primaryDirectory, primaryFiles], ['secondary', secondaryDirectory, secondaryFiles]]) for (const file of manifest) await copiedFile(join(directory, file.group, file.name), join(backupDirectory, 'files', name, file.group, file.name), file);
  await atomicJson(join(backupDirectory, 'manifest.json'), { version: 1, migrationId, createdAt: new Date(nowMs).toISOString(), primaryFingerprint: primary.fingerprint, secondaryFingerprint: secondary.fingerprint, files: { primary: primaryFiles, secondary: secondaryFiles }, report: planned.report });
  if (failAt === 'after-backup') fail('INJECTED_MIGRATION_FAILURE');
  const stage = join(backupDirectory, 'candidate.sqlite'); await copyFile(backupPaths.primary, stage); await chmod(stage, 0o600);
  const candidate = new DatabaseSync(stage);
  const marker = { version: 1, migrationId, secondaryOwnerId, canonicalOwnerId: 'local', sourceFingerprint: secondary.fingerprint, appliedAt: new Date(nowMs).toISOString(), report: planned.report };
  try {
    candidate.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE; DELETE FROM resources;');
    const insert = candidate.prepare('INSERT INTO resources(kind,id,owner_id,payload) VALUES(?,?,?,?)');
    for (const kind of kinds) for (const value of planned.snapshot[kind]) insert.run(kind, value.id, value.ownerId, JSON.stringify(value));
    candidate.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run(markerKey, JSON.stringify(marker));
    candidate.exec('COMMIT');
  } catch (error) { try { candidate.exec('ROLLBACK'); } catch {} throw error; } finally { candidate.close(); }
  const staged = readDatabase(stage);
  if (kinds.some(kind => staged.snapshot[kind].length !== planned.snapshot[kind].length)) fail('CANDIDATE_VERIFICATION_FAILED');
  const added = []; let published = false;
  try {
    for (const file of secondaryFiles) {
      if (primaryFiles.some(item => item.group === file.group && item.name === file.name)) continue;
      const target = join(primaryDirectory, file.group, file.name); await copiedFile(join(secondaryDirectory, file.group, file.name), target, file, () => added.push(target));
    }
    if (failAt === 'after-file-copy') fail('INJECTED_MIGRATION_FAILURE');
    await assertStopped(primaryDirectory); await assertStopped(secondaryDirectory);
    if (readDatabase(primaryPath).fingerprint !== primary.fingerprint || readDatabase(secondaryPath).fingerprint !== secondary.fingerprint) fail('DATABASE_CHANGED_DURING_MIGRATION');
    // Explicitly checkpoint/leave WAL mode before replacing the database inode.
    const original = new DatabaseSync(primaryPath);
    try { original.exec('PRAGMA busy_timeout=5000;'); const result = original.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); if (result?.busy) fail('DATABASE_READERS_BUSY'); original.exec('PRAGMA journal_mode=DELETE'); } finally { original.close(); }
    if (await exists(primaryPath + '-wal') || await exists(primaryPath + '-shm')) fail('DATABASE_WAL_NOT_CLOSED');
    await rename(stage, primaryPath); published = true;
    if (failAt === 'after-publish') fail('INJECTED_MIGRATION_FAILURE');
    const code = randomBytes(32).toString('base64url'), capabilityId = randomUUID(), expiresAtMs = nowMs + 24 * 60 * 60 * 1000;
    await atomicJson(join(runtimeDirectory, 'operator-login.private.json'), { version: 1, capabilityId, code, expiresAtMs });
    await atomicJson(runtimeFile, { version: 1, enabled: true, canonicalOwnerId: 'local', identityFile: '.env.wechat.local', webLogin: { id: capabilityId, codeHash: hash(code), expiresAtMs } });
    await atomicJson(join(secondaryDirectory, 'unified-retired.json'), { version: 1, migrationId, canonicalDataDir: primaryDirectory, retiredAt: new Date(nowMs).toISOString() });
    await atomicJson(join(backupDirectory, 'applied.json'), marker);
    return { alreadyApplied: false, report: planned.report, backupDirectory };
  } catch (error) {
    if (published) {
      const restore = join(backupDirectory, 'restore.sqlite'); await copyFile(backupPaths.primary, restore); await chmod(restore, 0o600); await rename(restore, primaryPath);
      await unlink(runtimeFile).catch(() => {}); await unlink(join(runtimeDirectory, 'operator-login.private.json')).catch(() => {}); await unlink(join(secondaryDirectory, 'unified-retired.json')).catch(() => {});
    }
    for (const path of added.reverse()) await unlink(path).catch(() => {});
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), ownerIndex = args.indexOf('--secondary-owner'), idIndex = args.indexOf('--migration-id');
  try { const result = await unifyLocalDatabases({ root: resolve(fileURLToPath(new URL('../', import.meta.url))), secondaryOwnerId: args[ownerIndex + 1], migrationId: args[idIndex + 1], confirmedMerge: args.includes('--confirmed-test-account-merge'), dryRun: !args.includes('--apply') }); console.log(JSON.stringify(result, null, 2)); }
  catch (error) { console.error(error.code || 'LOCAL_UNIFICATION_FAILED'); process.exitCode = 1; }
}
