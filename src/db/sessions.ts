// Session lifecycle against SQLite. Pure functions over a db handle so they run in the
// browser worker (OPFS) and in Node tests (in-memory) alike. Times are epoch ms.

export type SessionKind = "focus" | "break";
export type SessionStatus = "running" | "paused" | "finished" | "stopped";
export type SessionMode = "timer" | "stopwatch";

export interface SessionRow {
    id: number;
    kind: SessionKind;
    mode: SessionMode;
    planned_seconds: number | null; // null for the stopwatch
    tag: string | null;
    started_at: number;
    ended_at: number | null;
    status: SessionStatus;
    focused_ms: number;
    pause_count: number;
    paused_ms: number;
    segment_started_at: number | null;
    paused_at: number | null;
    local_date: string;
    local_hour: number;
    local_weekday: number;
}

export interface ActiveSession extends SessionRow {
    remaining_ms: number;
    // Absolute end (epoch ms) while running, null while paused. The UI derives remaining time from
    // this when the reply arrives, so worker start-up latency can't inflate the restored countdown.
    ends_at: number | null;
}

// The subset of sqlite-wasm's oo1.DB this module uses.
export interface Db {
    exec(opts: { sql: string; bind?: (string | number | null)[]; rowMode: "object"; returnValue: "resultRows" }): Record<string, unknown>[];
    exec(sql: string): unknown;
    selectValue(sql: string, bind?: (string | number | null)[]): unknown;
}

export const TAG_MAX_LENGTH = 40;

// The stopwatch's ceiling (99h59m, the most the HH:MM display can show).
export const STOPWATCH_MAX_MS = (99 * 60 + 59) * 60_000;

// v2 (spec § 5.2): `mode`, and planned_seconds is NULL exactly for the stopwatch.
const sessionsTable = (name: string) => `
CREATE TABLE ${name} (
  id                 INTEGER PRIMARY KEY,
  kind               TEXT    NOT NULL CHECK (kind IN ('focus','break')),
  mode               TEXT    NOT NULL DEFAULT 'timer' CHECK (mode IN ('timer','stopwatch')),
  planned_seconds    INTEGER CHECK (planned_seconds > 0),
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
  local_weekday      INTEGER NOT NULL,
  CHECK ((mode = 'stopwatch') = (planned_seconds IS NULL)),
  CHECK (mode = 'timer' OR kind = 'focus')
);`;
const INDEXES = `
CREATE INDEX sessions_date ON sessions(local_date);
CREATE INDEX sessions_status ON sessions(status);`;
const V1_COLUMNS = `id, kind, planned_seconds, tag, started_at, ended_at, status, focused_ms, pause_count, paused_ms,
  segment_started_at, paused_at, local_date, local_hour, local_weekday`;

// Highest PRAGMA user_version this build understands; backups from a newer schema are refused.
export const SCHEMA_VERSION = 2;

export function migrate(db: Db) {
    const version = Number(db.selectValue("PRAGMA user_version"));
    if (version >= SCHEMA_VERSION) return;
    // SQLite can't relax NOT NULL or add a table CHECK in place, so v1 → v2 rebuilds the table.
    const steps = version < 1
        ? `${sessionsTable("sessions")} ${INDEXES}`
        : `${sessionsTable("sessions_v2")}
           INSERT INTO sessions_v2 (${V1_COLUMNS}) SELECT ${V1_COLUMNS} FROM sessions;
           DROP TABLE sessions;
           ALTER TABLE sessions_v2 RENAME TO sessions; ${INDEXES}`;
    db.exec("BEGIN");
    try {
        db.exec(`${steps} PRAGMA user_version = ${SCHEMA_VERSION};`);
        db.exec("COMMIT");
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

const rows = (db: Db, sql: string, bind: (string | number | null)[] = []) =>
    db.exec({sql, bind, rowMode: "object", returnValue: "resultRows"}) as unknown as SessionRow[];

const getSession = (db: Db, id: number) => {
    const row = rows(db, "SELECT * FROM sessions WHERE id = ?", [id])[0];
    if (!row) throw new Error(`session ${id} not found`);
    return row;
};

export function normalizeTag(tag: string | null | undefined) {
    const t = (tag ?? "").trim().slice(0, TAG_MAX_LENGTH);
    return t === "" ? null : t;
}

// Local calendar fields at start; a session belongs to the day it started (spec Q14). Monday = 1 (Q9).
export function localFields(now: number) {
    const d = new Date(now);
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
        local_date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        local_hour: d.getHours(),
        local_weekday: ((d.getDay() + 6) % 7) + 1,
    };
}

// A timer runs to its planned length; a stopwatch never expires except at its 99h59m ceiling.
const limitMs = (row: SessionRow) => (row.planned_seconds === null ? STOPWATCH_MAX_MS : row.planned_seconds * 1000);
// Focus time is capped at the planned length for a timer only; the stopwatch is uncapped.
const capFocus = (row: SessionRow, focused: number) =>
    (row.planned_seconds === null ? focused : Math.min(row.planned_seconds * 1000, focused));

export function remainingMs(row: SessionRow, now: number) {
    const running = row.status === "running" && row.segment_started_at !== null ? now - row.segment_started_at : 0;
    return Math.max(0, limitMs(row) - row.focused_ms - running);
}

export function startSession(db: Db, input: { kind: SessionKind; mode?: SessionMode; plannedSeconds: number | null; tag?: string | null; now: number }) {
    // Never leave two open sessions: anything still open is stopped first.
    for (const open of rows(db, "SELECT * FROM sessions WHERE status IN ('running','paused')")) {
        endSession(db, open.id, "stopped", input.now);
    }
    const {local_date, local_hour, local_weekday} = localFields(input.now);
    db.exec({
        sql: `INSERT INTO sessions (kind, mode, planned_seconds, tag, started_at, status, segment_started_at, local_date, local_hour, local_weekday)
              VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
        bind: [input.kind, input.mode ?? "timer", input.plannedSeconds, normalizeTag(input.tag), input.now, input.now, local_date, local_hour, local_weekday],
        rowMode: "object", returnValue: "resultRows",
    });
    return Number(db.selectValue("SELECT last_insert_rowid()"));
}

export function pauseSession(db: Db, id: number, now: number) {
    const row = getSession(db, id);
    if (row.status !== "running") return;
    const focused = capFocus(row, row.focused_ms + (now - (row.segment_started_at ?? now)));
    db.exec({
        sql: `UPDATE sessions SET status = 'paused', focused_ms = ?, pause_count = pause_count + 1,
              segment_started_at = NULL, paused_at = ? WHERE id = ?`,
        bind: [focused, now, id], rowMode: "object", returnValue: "resultRows",
    });
}

export function resumeSession(db: Db, id: number, now: number) {
    const row = getSession(db, id);
    if (row.status !== "paused") return;
    db.exec({
        sql: `UPDATE sessions SET status = 'running', paused_ms = paused_ms + ?, paused_at = NULL,
              segment_started_at = ? WHERE id = ?`,
        bind: [now - (row.paused_at ?? now), now, id], rowMode: "object", returnValue: "resultRows",
    });
}

export function endSession(db: Db, id: number, status: "finished" | "stopped", now: number) {
    const row = getSession(db, id);
    if (row.status === "finished" || row.status === "stopped") return;
    const running = row.status === "running" ? now - (row.segment_started_at ?? now) : 0;
    const focused = capFocus(row, row.focused_ms + running);
    const paused = row.paused_ms + (row.status === "paused" ? now - (row.paused_at ?? now) : 0);
    db.exec({
        sql: `UPDATE sessions SET status = ?, ended_at = ?, focused_ms = ?, paused_ms = ?,
              segment_started_at = NULL, paused_at = NULL WHERE id = ?`,
        bind: [status, now, focused, paused, id], rowMode: "object", returnValue: "resultRows",
    });
}

// On app load: finish a running timer that ran out while the app was closed (at the moment
// it actually ran out), stop a stopwatch that hit its ceiling, and return whatever is still
// open so the UI can pick it up.
export function reconcile(db: Db, now: number): ActiveSession | null {
    const open = rows(db, "SELECT * FROM sessions WHERE status IN ('running','paused') ORDER BY started_at DESC");
    for (const stale of open.slice(1)) endSession(db, stale.id, "stopped", now);
    const row = open[0];
    if (!row) return null;
    const left = remainingMs(row, now);
    if (row.status === "running" && left === 0) {
        const endedAt = (row.segment_started_at ?? now) + limitMs(row) - row.focused_ms;
        endSession(db, row.id, row.mode === "stopwatch" ? "stopped" : "finished", endedAt);
        return null;
    }
    return {...row, remaining_ms: left, ends_at: row.status === "running" ? now + left : null};
}
