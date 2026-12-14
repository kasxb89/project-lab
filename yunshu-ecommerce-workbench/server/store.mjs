import { mkdir, readFile, chmod, open, unlink, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OwnedMap, LOCAL_OWNER } from './tenant-context.mjs';
import { PostgresPersistence } from './postgres-persistence.mjs';

const COLLECTIONS = ['assets','projects','jobs','records','creativeJobs'];

export class Store {
  constructor(dataDir, { databaseUrl = process.env.DATABASE_URL } = {}) { this.dataDir = dataDir; this.databaseUrl = databaseUrl; this.pending = Promise.resolve(); this.maps = {}; }
  async init() {
    if (!this.databaseUrl && !process.env.NODE_TEST_CONTEXT) throw new Error('请先配置 PostgreSQL DATABASE_URL，再启动工作台');
    let retired = false;
    try { await lstat(join(this.dataDir, 'unified-retired.json')); retired = true; }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('无法核实旧测试库的合并状态'); }
    if (retired) throw new Error('此测试库已合并退役，请使用统一后台，不能重新启用独立钱包');
    await mkdir(join(this.dataDir, 'assets'), { recursive: true });
    await mkdir(join(this.dataDir, 'manifests'), { recursive: true });
    this.lockPath=join(this.dataDir,'instance.lock');
    try { this.lock=await open(this.lockPath,'wx',0o600); }
    catch(error) {
      if(error.code!=='EEXIST') throw error;
      let live=true;
      try { const lock=JSON.parse(await readFile(this.lockPath,'utf8')); process.kill(lock.pid,0); }
      catch(probe) { if(probe.code==='ESRCH') live=false; }
      if(live) throw new Error('同一数据目录已被另一服务实例占用；当前工作区仅支持单实例');
      await unlink(this.lockPath); this.lock=await open(this.lockPath,'wx',0o600);
    }
    await this.lock.writeFile(JSON.stringify({pid:process.pid,createdAt:new Date().toISOString()}));
    let data = {}, migrated;
    if (this.databaseUrl) {
      this.postgres = new PostgresPersistence(this.databaseUrl);
      data = await this.postgres.init(); migrated = true;
    } else {
    const path = join(this.dataDir, 'workspace.sqlite');
    this.database = new DatabaseSync(path); await chmod(path, 0o600);
    this.database.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS resources (kind TEXT NOT NULL, id TEXT NOT NULL, owner_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(kind,id)); CREATE INDEX IF NOT EXISTS resources_owner ON resources(owner_id,kind);');
    migrated = this.database.prepare('SELECT value FROM metadata WHERE key=?').get('schema');
    if (migrated) {
      for (const row of this.database.prepare('SELECT kind,payload FROM resources').all()) (data[row.kind] ||= []).push(JSON.parse(row.payload));
    } else {
      try { data = JSON.parse(await readFile(join(this.dataDir, 'store.json'), 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw new Error(`历史数据无法读取：${error.message}`); }
    }
    }
    for (const kind of COLLECTIONS) {
      this.maps[kind] = new Map((data[kind] || []).map(item => [item.id, { ...item, ownerId: migrated && item.ownerId || LOCAL_OWNER }]));
      this[kind] = new OwnedMap(this.maps[kind]);
    }
    const roleLabels = { image: '图片', product: '商品', person: '人物', background: '背景', audio: '音频', reference: '参考视频', frame: '关键帧' };
    for (const kind of Object.keys(roleLabels)) {
      const assets = [...this.maps.assets.values()].filter(asset => asset.kind === kind);
      const numbered = kind === 'image' ? [...this.maps.assets.values()].filter(asset => /^@图片\d+$/.test(asset.alias || '')) : assets;
      let number = Math.max(0, ...numbered.map(asset => Number(asset.alias?.match(/(\d+)$/)?.[1]) || 0));
      for (const asset of assets) { asset.alias ||= `@${roleLabels[kind]}${++number}`; asset.source ||= 'upload'; }
    }
    // A queued task has never been claimed; running work can already be billed.
    // Preserve confirmed upstream checkpoints, never resubmit running work.
    for (const job of [...this.maps.jobs.values(), ...this.maps.creativeJobs.values()]) {
      job.mode ??= job.result?.mode || job.snapshot?.analysis?.mode || 'unknown';
      if (job.status === 'running') {
        job.status = 'failed'; job.stage = '任务中断'; job.error = '服务已重启；已提交的上游任务不会自动重复提交，请通过原任务恢复查询或核对任务记录。';
        job.updatedAt = new Date().toISOString();
        (job.events ||= []).push({ time: job.updatedAt, message: job.error, progress: job.progress });
        const project = this.maps.projects.get(job.projectId);
        if (project) { project.status = 'failed'; project.updatedAt = job.updatedAt; }
      }
    }
    await this.persist();
  }
  snapshot() { return { schemaVersion: 3, ...Object.fromEntries(COLLECTIONS.map(kind => [kind, [...this.maps[kind].values()]])) }; }
  persist() {
    const snapshot = structuredClone(this.snapshot());
    this.pending = this.pending.catch(() => {}).then(async () => {
      if (this.postgres) return this.postgres.persist(snapshot, COLLECTIONS);
      const insert = this.database.prepare('INSERT INTO resources (kind,id,owner_id,payload) VALUES (?,?,?,?)');
      this.database.exec('BEGIN IMMEDIATE');
      try {
        this.database.exec('DELETE FROM resources');
        for (const kind of COLLECTIONS) for (const item of snapshot[kind]) insert.run(kind, item.id, item.ownerId, JSON.stringify(item));
        this.database.prepare('INSERT OR REPLACE INTO metadata (key,value) VALUES (?,?)').run('schema','3');
        this.database.exec('COMMIT');
      } catch (error) { this.database.exec('ROLLBACK'); throw error; }
    });
    return this.pending;
  }
  async close() { try { await this.pending; } finally { await this.postgres?.close(); this.database?.close(); await this.lock?.close(); if(this.lock)await unlink(this.lockPath).catch(error=>{if(error.code!=='ENOENT')throw error;});this.lock=undefined; } }
}

export function readStoreSnapshot(dataDir) {
  const database = new DatabaseSync(join(dataDir,'workspace.sqlite'), { readOnly: true });
  try {
    const data = Object.fromEntries(COLLECTIONS.map(kind => [kind, []]));
    for (const row of database.prepare('SELECT kind,payload FROM resources').all()) data[row.kind]?.push(JSON.parse(row.payload));
    return { schemaVersion:3, ...data };
  } finally { database.close(); }
}
