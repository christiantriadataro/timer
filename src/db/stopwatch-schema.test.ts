import {test} from "node:test";
import assert from "node:assert/strict";
import init from "@sqlite.org/sqlite-wasm";
import {type Db, SCHEMA_VERSION, endSession, migrate, pauseSession, resumeSession, startSession} from "./sessions.ts";

const sqlite3 = await init();
const fresh = () => new sqlite3.oo1.DB(":memory:") as unknown as Db;
const MIN = 60_000;
const HOUR = 60 * MIN;

// Verbatim v1 schema (src/db/sessions.ts SCHEMA_V1 at schema version 1).
const SCHEMA_V1 = `
CREATE TABLE sessions (
  id                 INTEGER PRIMARY KEY,
  kind               TEXT    NOT NULL CHECK (kind IN ('focus','break')),
  planned_seconds    INTEGER NOT NULL CHECK (planned_seconds > 0),
  tag                TEXT,
  started_at         INTEGER NOT NULL,
  ended_at           INTEGER,
  status             TEXT    NOT NULL CHECK (status IN ('running','paused','finished','stopped')),
  focused_ms         INTEGER NOT NULL DEFAULT 0,
  pause_count        INTEGER NOT NULL DEFAULT 0,
  paused_ms          INTEGER NOT NULL DEFAULT 0,
  segment_started_at INTEGER,
  paused_at          INTEGER,
  local_date         TEXT    NOT NULL,
  local_hour         INTEGER NOT NULL,
  local_weekday      INTEGER NOT NULL
);
CREATE INDEX sessions_date ON sessions(local_date);
CREATE INDEX sessions_status ON sessions(status);
PRAGMA user_version = 1;
`;

const COLS = "kind, planned_seconds, tag, started_at, ended_at, status, focused_ms, local_date, local_hour, local_weekday";
const insert = (db: Db, mode: string | null, planned: string) => db.exec(
    `INSERT INTO sessions (${COLS}${mode ? ", mode" : ""})
     VALUES ('focus', ${planned}, NULL, 1000, 2000, 'finished', 1000, '2026-11-24', 9, 2${mode ? `, '${mode}'` : ""})`);

const assertV2Rules = (db: Db) => {
    assert.equal(Number(db.selectValue("PRAGMA user_version")), 2);
    // mode defaults to 'timer'
    insert(db, null, "1500");
    assert.equal(db.selectValue("SELECT mode FROM sessions ORDER BY id DESC LIMIT 1"), "timer");
    // NULL planned only for stopwatch; stopwatch must have NULL planned; mode is constrained
    assert.throws(() => insert(db, "timer", "NULL"));
    assert.throws(() => insert(db, null, "NULL"));
    assert.throws(() => insert(db, "stopwatch", "1500"));
    assert.throws(() => insert(db, "lap", "1500"));
    insert(db, "stopwatch", "NULL");
    assert.deepEqual(
        db.exec({sql: "SELECT mode, planned_seconds FROM sessions ORDER BY id DESC LIMIT 1", rowMode: "object", returnValue: "resultRows"})
            .map((r) => ({...r})),
        [{mode: "stopwatch", planned_seconds: null}]);
};

test("TN3-S3 schema v2 adds mode and nullable planned", () => {
    assert.equal(SCHEMA_VERSION, 2);

    // v1 database with one existing row upgrades in place.
    const v1 = fresh();
    v1.exec(SCHEMA_V1);
    insert(v1, null, "1500");
    migrate(v1);
    const kept = v1.exec({sql: "SELECT id, planned_seconds, status, focused_ms, mode FROM sessions WHERE id = 1", rowMode: "object", returnValue: "resultRows"})
        .map((r) => ({...r}));
    assert.deepEqual(kept, [{id: 1, planned_seconds: 1500, status: "finished", focused_ms: 1000, mode: "timer"}]);
    assertV2Rules(v1);

    // Empty database lands directly on v2.
    const empty = fresh();
    migrate(empty);
    assertV2Rules(empty);
});

test("TN3-S4 stopwatch lifecycle has no planned cap", () => {
    const db = fresh();
    migrate(db);
    const T = new Date(2026, 10, 24, 9).getTime();
    const id = startSession(db, {kind: "focus", mode: "stopwatch", plannedSeconds: null, now: T});
    pauseSession(db, id, T + 2 * HOUR);
    resumeSession(db, id, T + 2 * HOUR + 10 * MIN);
    endSession(db, id, "stopped", T + 5 * HOUR + 10 * MIN);
    const row = db.exec({sql: "SELECT mode, planned_seconds, status, focused_ms, paused_ms, pause_count FROM sessions WHERE id = ?", bind: [id], rowMode: "object", returnValue: "resultRows"})
        .map((r) => ({...r}));
    assert.deepEqual(row, [{mode: "stopwatch", planned_seconds: null, status: "stopped", focused_ms: 5 * HOUR, paused_ms: 10 * MIN, pause_count: 1}]);
});
