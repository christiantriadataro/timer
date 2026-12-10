import {test} from "node:test";
import assert from "node:assert/strict";
import init from "@sqlite.org/sqlite-wasm";
import {type Db, endSession, migrate, pauseSession, resumeSession, SCHEMA_VERSION, startSession} from "../db/sessions.ts";
import {allSessions, dashboard} from "../db/stats.ts";
import {validateBackup} from "../db/backup.ts";

const sqlite3 = await init();
const MIN = 60_000;
const at = (date: string, hour = 9) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hour).getTime();

// Loaded lazily so the fixture self-checks below run (and prove the fixtures) before the missing module fails.
const memoryDb = () => import("./memory-db.ts");

// API Row shape (epic § 5.3): every § 5.2 column but import_key, numbers as numbers, local_date as YYYY-MM-DD.
const apiRow = (r: Record<string, unknown>) => ({
    mode: "timer", tag: null, pause_count: 0, paused_ms: 0, segment_started_at: null, paused_at: null, ...r,
});
const ROWS = [
    // TIMER-0006: a midnight session counts on its start day.
    apiRow({id: 1, kind: "focus", planned_seconds: 1500, started_at: at("2026-11-24", 23) + 50 * MIN, ended_at: at("2026-11-24", 23) + 75 * MIN,
        status: "finished", focused_ms: 25 * MIN, local_date: "2026-11-24", local_hour: 23, local_weekday: 2}),
    apiRow({id: 2, kind: "focus", planned_seconds: 1500, tag: "DSA", started_at: at("2026-11-25", 9), ended_at: at("2026-11-25", 9) + 20 * MIN,
        status: "finished", focused_ms: 20 * MIN, local_date: "2026-11-25", local_hour: 9, local_weekday: 3}),
    // Paused 2 minutes, stopped after 10 focused minutes.
    apiRow({id: 3, kind: "focus", planned_seconds: 1500, started_at: at("2026-11-25", 11), ended_at: at("2026-11-25", 11) + 12 * MIN,
        status: "stopped", focused_ms: 10 * MIN, pause_count: 1, paused_ms: 2 * MIN, local_date: "2026-11-25", local_hour: 11, local_weekday: 3}),
    // Breaks don't colour the graph.
    apiRow({id: 4, kind: "break", planned_seconds: 600, started_at: at("2026-11-26", 9), ended_at: at("2026-11-26", 9) + 10 * MIN,
        status: "finished", focused_ms: 10 * MIN, local_date: "2026-11-26", local_hour: 9, local_weekday: 4}),
];

// The same sessions written through the existing lifecycle into a plain in-memory database.
function plainDb() {
    const db = new sqlite3.oo1.DB(":memory:") as unknown as Db;
    migrate(db);
    let id = startSession(db, {kind: "focus", plannedSeconds: 1500, now: at("2026-11-24", 23) + 50 * MIN});
    endSession(db, id, "finished", at("2026-11-24", 23) + 75 * MIN);
    id = startSession(db, {kind: "focus", plannedSeconds: 1500, tag: "DSA", now: at("2026-11-25", 9)});
    endSession(db, id, "finished", at("2026-11-25", 9) + 20 * MIN);
    id = startSession(db, {kind: "focus", plannedSeconds: 1500, now: at("2026-11-25", 11)});
    pauseSession(db, id, at("2026-11-25", 11) + 5 * MIN);
    resumeSession(db, id, at("2026-11-25", 11) + 7 * MIN);
    endSession(db, id, "stopped", at("2026-11-25", 11) + 12 * MIN);
    id = startSession(db, {kind: "break", plannedSeconds: 600, now: at("2026-11-26", 9)});
    endSession(db, id, "finished", at("2026-11-26", 9) + 10 * MIN);
    return db;
}

// The TIMER-0006 facts these sessions produce.
function assertFacts(db: Db) {
    const year = dashboard(db, "2026-11-26");
    assert.deepEqual(year.days, [{date: "2026-11-24", minutes: 25}, {date: "2026-11-25", minutes: 30}]);
    assert.deepEqual(year.streaks, {current: 2, longest: 2});
    const week = dashboard(db, "2026-11-26", "week", "2026-11-26");
    assert.equal(week.outcomes.started, 3);
    assert.equal(week.outcomes.finished, 2);
    assert.equal(week.outcomes.stopped, 1);
    assert.equal(week.outcomes.completionRate, 2 / 3);
    assert.equal(week.outcomes.pausedSessions, 1);
    assert.equal(week.outcomes.pausedMinutes, 2);
    assert.equal(week.outcomes.focusMinutes, 55);
    assert.equal(dashboard(db, "2026-11-26", "day", "2026-11-25").hours?.[11], 10);
    assert.deepEqual(dashboard(db, "2026-11-26", "week", "2026-11-26", "DSA").tags, [{tag: "DSA", sessions: 1, minutes: 20}]);
}

const views = (db: Db) => [
    dashboard(db, "2026-11-26"),
    dashboard(db, "2026-11-26", "week", "2026-11-26"),
    dashboard(db, "2026-11-26", "day", "2026-11-25"),
    dashboard(db, "2026-11-26", "month", "2026-11-26", "DSA"),
];

// Opens exported bytes as a database, to read back what a backup file contains.
function openBytes(bytes: Uint8Array) {
    const db = new sqlite3.oo1.DB();
    const p = sqlite3.wasm.allocFromTypedArray(bytes);
    const flags = sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE;
    assert.equal(sqlite3.capi.sqlite3_deserialize(db.pointer!, "main", p, bytes.length, bytes.length, flags), 0);
    return db as unknown as Db;
}

test("TN2-S4 API rows load into in-memory SQLite and stats match", async () => {
    const plain = plainDb();
    assertFacts(plain); // fixture self-check

    const {loadMemoryDb} = await memoryDb();
    const db = await loadMemoryDb(ROWS);
    assertFacts(db);
    assert.deepEqual(views(db), views(plain));
    assert.deepEqual(allSessions(db), allSessions(plain));
});

test("TN2-S5 loader tolerates extra columns", async () => {
    const {loadMemoryDb} = await memoryDb();
    const rows = ROWS.map((r) => ({...r, mode: "timer", future_column: "x", another_unknown: 7}));
    const db = await loadMemoryDb(rows);
    const loaded = allSessions(db) as unknown as Record<string, unknown>[];
    assert.equal(loaded.length, 4);
    for (const row of loaded) {
        assert.ok(!("future_column" in row));
        assert.ok(!("another_unknown" in row));
    }
    const third = loaded.find((r) => r.id === 3)!;
    assert.equal(third.kind, "focus");
    assert.equal(third.status, "stopped");
    assert.equal(third.focused_ms, 10 * MIN);
    assert.equal(third.pause_count, 1);
    assert.equal(third.paused_ms, 2 * MIN);
    assert.equal(third.local_date, "2026-11-25");
    assert.equal(loaded.find((r) => r.id === 2)!.tag, "DSA");
    assertFacts(db);
});

test("TN2-S9 backup export is built from API rows", async () => {
    // Self-check of the read-back helper on a plain export.
    assert.equal(allSessions(openBytes(sqlite3.capi.sqlite3_js_db_export(plainDb() as never))).length, 4);

    const {loadMemoryDb, exportMemoryDb} = await memoryDb();
    const bytes = exportMemoryDb(await loadMemoryDb(ROWS));
    assert.ok(bytes instanceof Uint8Array);
    assert.equal(validateBackup(bytes, SCHEMA_VERSION), null);
    const restored = openBytes(bytes);
    assert.deepEqual(allSessions(restored).map((r) => [r.id, r.kind, r.status, r.focused_ms, r.local_date]),
        ROWS.map((r) => [r.id, r.kind, r.status, r.focused_ms, r.local_date]));
});
