import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {withTestDb} from "./test-db.ts";
import {migrate} from "./migrate.ts";

let db: Awaited<ReturnType<typeof withTestDb>>;
before(async () => {
    db = await withTestDb();
});
after(async () => {
    await db?.drop();
});

test("TN1-S1 migrations apply once and are idempotent", async () => {
    const first = await migrate(db.pool);
    assert.ok(Array.isArray(first) && first.length >= 1, "the first run applies the pending migrations");
    assert.ok(first.some((name) => name.startsWith("001")), "migration 001 is among those applied");

    const {rows: tables} = await db.pool.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
        [db.schema],
    );
    assert.deepEqual(tables.map((r) => r.table_name), ["events", "schema_migrations", "sessions"]);

    const {rows: [{n}]} = await db.pool.query("SELECT count(*)::int AS n FROM schema_migrations");
    assert.equal(n, first.length, "each applied migration is recorded");

    const second = await migrate(db.pool);
    assert.deepEqual(second, [], "the second run applies nothing");
    const {rows: [{n: after2}]} = await db.pool.query("SELECT count(*)::int AS n FROM schema_migrations");
    assert.equal(after2, first.length);
});
