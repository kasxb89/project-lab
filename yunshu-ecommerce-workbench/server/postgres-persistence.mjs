import pg from "pg";
import { createHash } from "node:crypto";

const resourceFingerprint = (ownerId, payload) =>
  createHash("sha256").update(JSON.stringify(ownerId)).update("\0").update(payload).digest("hex");

/** One writer owns the in-memory workspace; PostgreSQL commits each snapshot atomically. */
export class PostgresPersistence {
  constructor(connectionString) {
    const url = new URL(connectionString);
    if (!["postgres:", "postgresql:"].includes(url.protocol))
      throw new Error("DATABASE_URL 必须使用 PostgreSQL");
    this.client = new pg.Client({
      connectionString,
      connectionTimeoutMillis: 5000,
      application_name: "yunshu-video",
    });
    this.client.on("error", () => {
      this.failed = true;
    });
    this.committed = new Map();
  }
  async init() {
    await this.client.connect();
    const lock = await this.client.query(
      "SELECT pg_try_advisory_lock(hashtextextended(current_database() || ':' || current_schema() || ':yunshu-workspace', 0)) AS acquired",
    );
    if (!lock.rows[0].acquired) throw new Error("同一 PostgreSQL 工作区仅支持单实例写入");
    await this.client.query(
      "CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS resources (kind TEXT NOT NULL, id TEXT NOT NULL, owner_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(kind,id)); CREATE INDEX IF NOT EXISTS resources_owner ON resources(owner_id,kind);",
    );
    const metadata = new Map(
      (
        await this.client.query(
          "SELECT key,value FROM metadata WHERE key IN ('wallet_authority','schema')",
        )
      ).rows.map((row) => [row.key, row.value]),
    );
    const authority = metadata.get("wallet_authority");
    if (authority === "ecommerce-api" && process.env.WALLET_BACKEND !== "ecommerce-api")
      throw new Error("此工作区已迁移到 ecommerce-api 钱包，禁止恢复旧的本地扣费模式");
    const data = {};
    for (const row of (
      await this.client.query("SELECT kind,id,owner_id,payload FROM resources ORDER BY kind,id")
    ).rows) {
      const item = JSON.parse(row.payload);
      (data[row.kind] ||= []).push(item);
      if (!this.committed.has(row.kind)) this.committed.set(row.kind, new Map());
      this.committed
        .get(row.kind)
        .set(row.id, resourceFingerprint(row.owner_id, JSON.stringify(item)));
    }
    this.schemaVersion = metadata.get("schema");
    return data;
  }
  async persist(snapshot, collections) {
    if (this.failed) throw new Error("PostgreSQL 连接已中断，请重新启动工作台");
    const committed = new Map(this.committed),
      changed = [],
      removed = new Map();
    for (const kind of collections) {
      const previous = this.committed.get(kind) || new Map(),
        next = new Map();
      for (const item of snapshot[kind]) {
        if (next.has(item.id)) throw new Error("工作区快照包含重复资源标识");
        const payload = JSON.stringify(item),
          fingerprint = resourceFingerprint(item.ownerId, payload);
        next.set(item.id, fingerprint);
        if (previous.get(item.id) !== fingerprint)
          changed.push([kind, item.id, item.ownerId, payload]);
      }
      const ids = [...previous.keys()].filter((id) => !next.has(id));
      if (ids.length) removed.set(kind, ids);
      committed.set(kind, next);
    }
    if (!changed.length && !removed.size && this.schemaVersion === "3") return;
    await this.client.query("BEGIN");
    try {
      for (const [kind, ids] of removed) {
        for (let start = 0; start < ids.length; start += 250) {
          await this.client.query("DELETE FROM resources WHERE kind=$1 AND id=ANY($2::text[])", [
            kind,
            ids.slice(start, start + 250),
          ]);
        }
      }
      for (let start = 0; start < changed.length; start += 250) {
        const parameters = [],
          rows = changed.slice(start, start + 250).map((item) => {
            const offset = parameters.length;
            parameters.push(...item);
            return `($${offset + 1},$${offset + 2},$${offset + 3},$${offset + 4})`;
          });
        await this.client.query(
          "INSERT INTO resources (kind,id,owner_id,payload) VALUES " +
            rows.join(",") +
            " ON CONFLICT (kind,id) DO UPDATE SET owner_id=EXCLUDED.owner_id,payload=EXCLUDED.payload WHERE resources.owner_id IS DISTINCT FROM EXCLUDED.owner_id OR resources.payload IS DISTINCT FROM EXCLUDED.payload",
          parameters,
        );
      }
      await this.client.query(
        "INSERT INTO metadata (key,value) VALUES ('schema','3') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value WHERE metadata.value IS DISTINCT FROM EXCLUDED.value",
      );
      await this.client.query("COMMIT");
      // A failed write must keep the last durable baseline so the next queued
      // snapshot retries every uncommitted insert, update and deletion.
      this.committed = committed;
      this.schemaVersion = "3";
    } catch (error) {
      await this.client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }
  async close() {
    await this.client.end();
  }
}
