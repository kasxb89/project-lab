import { testScratchRoot } from './testing/owned-task-scratch.mjs';
import { resolve, sep } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { PostgresPersistence } from "./postgres-persistence.mjs";
import { createModelAvailability } from "./model-availability.mjs";
import { createWorkspaceRoutes } from "./workspace-routes.mjs";

const databaseUrl = process.env.ECOMMERCE_PERSISTENCE_TEST_DATABASE_URL;
const collections = ["assets", "projects", "jobs", "records", "creativeJobs"];

test(
  "PG incremental snapshots keep unchanged rows, exact deletions, rollback retry and restart durable",
  { skip: !databaseUrl },
  async (t) => {
    const expectedOid = Number(process.env.ECOMMERCE_PERSISTENCE_TEST_DATABASE_OID);
    assert(
      Number.isSafeInteger(expectedOid) && expectedOid > 0,
      "Explicit synthetic PG identity is required",
    );
    const receiptPath = process.env.ECOMMERCE_PERSISTENCE_TEST_RECEIPT;
    assert(
      receiptPath && resolve(receiptPath).startsWith(
        testScratchRoot() + sep,
      ),
    );
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    const schema = "redis_perf_" + randomUUID().replaceAll("-", "");
    let schemaOid, persistence;
    t.after(async () => {
      try {
        await persistence?.close();
        if (schemaOid) {
          const actual = (
            await admin.query(
              "SELECT oid,pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname=$1",
              [schema],
            )
          ).rows[0];
          assert.deepEqual(actual, { oid: schemaOid, owner: process.env.ECOMMERCE_PERSISTENCE_TEST_DATABASE_OWNER });
          await admin.query("DROP SCHEMA " + schema + " CASCADE");
          receipt.schema.status = "dropped after OID/owner verification";
        }
      } finally {
        await admin.end();
        receipt.status = "closed";
        await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
      }
    });
    const identity = (
      await admin.query(
        "SELECT oid,datname,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()",
      )
    ).rows[0];
    assert.equal(identity.oid, expectedOid);
    assert(identity.datname.startsWith("codex_ecommerce_"));
    assert.equal(identity.owner, process.env.ECOMMERCE_PERSISTENCE_TEST_DATABASE_OWNER);
    await admin.query("CREATE SCHEMA " + schema);
    schemaOid = (await admin.query("SELECT oid FROM pg_namespace WHERE nspname=$1", [schema]))
      .rows[0].oid;
    if (receipt.schema) (receipt.schemas ||= []).push(receipt.schema);
    receipt.schema = {
      name: schema,
      oid: schemaOid,
      owner: identity.owner,
      databaseOid: expectedOid,
      origin: "Fresh schema, generated records only; no copied real data",
      status: "active",
    };
    receipt.status = "active";
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
    const url = new URL(databaseUrl);
    url.searchParams.set("options", "-c search_path=" + schema);
    const start = async () => {
      persistence = new PostgresPersistence(url.href);
      return persistence.init();
    };
    assert.deepEqual(await start(), {});
    const competing = new PostgresPersistence(url.href);
    try {
      await assert.rejects(competing.init(), /仅支持单实例/);
    } finally {
      await competing.close();
    }
    const snapshot = Object.fromEntries(
      collections.map((kind) => [
        kind,
        Array.from({ length: 100 }, (_, index) => ({
          id: "item-" + index,
          ownerId: "alice",
          title: kind + ":" + index,
        })),
      ]),
    );
    const rows = async () =>
      (
        await admin.query(
          "SELECT kind,id,owner_id,payload,xmin::text AS xmin FROM " +
            schema +
            ".resources ORDER BY kind,id",
        )
      ).rows;
    await persistence.persist(snapshot, collections);
    const initial = await rows();
    assert.equal(initial.length, 500);
    const metadataXmin = (
      await admin.query("SELECT xmin::text AS xmin FROM " + schema + ".metadata WHERE key='schema'")
    ).rows[0].xmin;
    let resourceWrites = 0;
    const originalQuery = persistence.client.query.bind(persistence.client);
    persistence.client.query = (...args) => {
      if (/^(INSERT INTO|DELETE FROM) resources/.test(args[0])) resourceWrites++;
      return originalQuery(...args);
    };
    await persistence.persist(structuredClone(snapshot), collections);
    assert.equal(resourceWrites, 0);
    assert.deepEqual(await rows(), initial);
    assert.equal(
      (
        await admin.query(
          "SELECT xmin::text AS xmin FROM " + schema + ".metadata WHERE key='schema'",
        )
      ).rows[0].xmin,
      metadataXmin,
    );
    snapshot.records[0].title = "one changed record";
    await persistence.persist(snapshot, collections);
    const oneChanged = await rows();
    assert.equal(oneChanged.filter((row, index) => row.xmin !== initial[index].xmin).length, 1);
    assert.equal(resourceWrites, 1);
    snapshot.assets.splice(3, 1);
    snapshot.projects.push({ id: "new-project", ownerId: "bob", title: "new row" });
    await persistence.persist(snapshot, collections);
    let durable = await rows();
    assert(!durable.some((row) => row.kind === "assets" && row.id === "item-3"));
    assert.equal(
      durable.filter((row) => row.id === "item-3").length,
      4,
      "same ID in other collections must survive",
    );
    assert.equal(
      durable.find((row) => row.kind === "projects" && row.id === "new-project").owner_id,
      "bob",
    );
    snapshot.assets.splice(3, 1);
    snapshot.records[1].title = "retry after failed transaction";
    snapshot.records.push({ id: "invalid-row", ownerId: null });
    await assert.rejects(persistence.persist(snapshot, collections), { code: "23502" });
    assert.deepEqual(await rows(), durable, "a failed upsert also rolls back the exact deletion");
    snapshot.records.pop();
    await persistence.persist(snapshot, collections);
    durable = await rows();
    assert(!durable.some((row) => row.kind === "assets" && row.id === "item-4"));
    assert.equal(
      JSON.parse(durable.find((row) => row.kind === "records" && row.id === "item-1").payload)
        .title,
      "retry after failed transaction",
    );
    await admin.query(
      "CREATE FUNCTION " +
        schema +
        ".reject_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.payload::jsonb->>'rejectCommit'='yes' THEN RAISE EXCEPTION 'synthetic deferred commit rejection' USING ERRCODE='23514'; END IF; RETURN NEW; END $$",
    );
    await admin.query(
      "CREATE CONSTRAINT TRIGGER reject_commit AFTER INSERT OR UPDATE ON " +
        schema +
        ".resources DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION " +
        schema +
        ".reject_commit()",
    );
    snapshot.records[2].rejectCommit = "yes";
    snapshot.records[3].title = "retry after failed commit";
    await assert.rejects(persistence.persist(snapshot, collections), { code: "23514" });
    assert.deepEqual(await rows(), durable);
    delete snapshot.records[2].rejectCommit;
    await persistence.persist(snapshot, collections);
    durable = await rows();
    assert.equal(
      JSON.parse(durable.find((row) => row.kind === "records" && row.id === "item-3").payload)
        .title,
      "retry after failed commit",
    );
    snapshot.projects[0].ownerId = "carol";
    await persistence.persist(snapshot, collections);
    assert.equal(
      (await rows()).find((row) => row.kind === "projects" && row.id === "item-0").owner_id,
      "carol",
    );
    await persistence.close();
    persistence = undefined;
    const restored = await start();
    assert.deepEqual(
      Object.fromEntries(
        collections.map((kind) => [kind, restored[kind].sort((a, b) => a.id.localeCompare(b.id))]),
      ),
      Object.fromEntries(
        collections.map((kind) => [kind, snapshot[kind].sort((a, b) => a.id.localeCompare(b.id))]),
      ),
    );
    durable = await rows();
    await persistence.persist(restored, collections);
    assert.deepEqual(await rows(), durable, "restart baseline must not rewrite resources");
    receipt.verification = {
      generatedRows: 500,
      unchangedResourceWrites: 0,
      singleChangeResourceWrites: 1,
      untouchedXminPreserved: 499,
      exactDeletion: true,
      rollbackRetry: true,
      failedCommitRetry: true,
      restart: true,
      singleWriter: true,
    };
  },
);

test("ordinary model-directory GET shares the existing TTL and fails closed after expiry", async () => {
  let now = 0,
    reads = 0,
    enabled = ["happywan"],
    fail = false;
  const availability = createModelAvailability({
    wallet: {
      enabled: true,
      baseUrl: "http://127.0.0.1:4381/api/yunshu-video/wallet",
      key: "synthetic-service-key-only",
    },
    now: () => now,
    fetchImpl: async () => {
      reads++;
      return fail
        ? new Response("", { status: 503 })
        : Response.json({ schema: 1, source: "ecommerce-api", models: enabled });
    },
  });
  const maps = Object.fromEntries(collections.map((kind) => [kind, new Map()]));
  const store = { maps, ...maps, persist: async () => {} };
  let result;
  const routes = createWorkspaceRoutes({
    store,
    dataDir: process.env.CODEX_TASK_SCRATCH || "unused-synthetic-data",
    provider: { info: () => ({ mode: "live" }) },
    config: { modelAvailability: availability },
    modelCatalog: {
      list: () => ({ videos: availability.allows("happywan") ? [{ id: "happywan" }] : [] }),
    },
    json: (_response, value) => {
      result = value;
    },
  });
  try {
    const get = () =>
      routes.handle({}, {}, "/api/models", "GET", new URL("http://127.0.0.1/api/models"));
    await get();
    await get();
    assert.equal(reads, 1);
    assert.deepEqual(result, { videos: [{ id: "happywan" }] });
    enabled = [];
    now = 5001;
    await get();
    assert.equal(reads, 2);
    assert.deepEqual(result, { videos: [] });
    fail = true;
    now += 5001;
    await assert.rejects(get(), { code: "MODEL_AVAILABILITY_UNAVAILABLE" });
    assert.equal(reads, 3);
    assert.equal(availability.allows("happywan"), false);
  } finally {
    await routes.close();
  }
});
