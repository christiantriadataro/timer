import {test} from "node:test";
import assert from "node:assert/strict";
import {migrateLocal} from "./migrate-local.ts";

const local = (id: number, status: string) => ({
    id, kind: "focus", planned_seconds: 1500, tag: null, started_at: 1_700_000_000_000 + id * 3_600_000,
    ended_at: status === "running" ? null : 1_700_000_000_000 + id * 3_600_000 + 1_500_000, status,
    focused_ms: status === "running" ? 0 : 1_500_000, pause_count: 0, paused_ms: 0,
    segment_started_at: status === "running" ? 1_700_000_000_000 + id * 3_600_000 : null, paused_at: null,
    local_date: "2026-11-24", local_hour: 9, local_weekday: 2,
});

test("TN2-S8 local sessions migrate once", async () => {
    const rows = [local(1, "finished"), local(2, "stopped"), local(3, "running"), local(4, "finished")];
    const posted: object[][] = [];
    let migrated = false;
    const opts = {
        readLocalRows: async () => rows,
        importSessions: async (batch: object[]) => { posted.push(batch); return {imported: batch.length, skipped: 0}; },
        flag: {get: () => migrated, set: () => { migrated = true; }},
    };

    assert.deepEqual(await migrateLocal(opts), {imported: 3, skipped: 0});
    assert.equal(posted.length, 1);
    const sent = posted[0] as Record<string, unknown>[];
    assert.equal(sent.length, 3);
    assert.deepEqual(sent.map((r) => r.started_at).sort(), [rows[0], rows[1], rows[3]].map((r) => r.started_at).sort());
    assert.ok(sent.every((r) => r.status === "finished" || r.status === "stopped"), "the open session is not posted");
    assert.equal(migrated, true);

    assert.equal(await migrateLocal(opts), null);
    assert.equal(posted.length, 1, "a second run posts nothing");
});
