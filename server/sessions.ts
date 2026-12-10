// Session lifecycle in Postgres: the timer-stats lifecycle math (src/db/sessions.ts), run server-side.
// Every change happens in one transaction that locks the rows it reads (SELECT … FOR UPDATE).
import type pg from "pg";
import {HttpError, type Kind, type Mode, type StartInput} from "./validate.ts";

export type Status = "running" | "paused" | "finished" | "stopped";

export interface Row {
    id: number;
    kind: Kind;
    mode: Mode;
    planned_seconds: number | null;
    tag: string | null;
    started_at: number;
    ended_at: number | null;
    status: Status;
    focused_ms: number;
    pause_count: number;
    paused_ms: number;
    segment_started_at: number | null;
    paused_at: number | null;
    local_date: string;
    local_hour: number;
    local_weekday: number;
}

// Every column but import_key. BIGINTs come back from pg as strings; float8 is exact for epoch ms and
// ids, so they reach JSON as numbers. to_char avoids pg turning DATE into a timezone-shifted Date.
export const ROW = `id::float8 AS id, kind, mode, planned_seconds, tag, started_at::float8 AS started_at,
    ended_at::float8 AS ended_at, status, focused_ms::float8 AS focused_ms, pause_count,
    paused_ms::float8 AS paused_ms, segment_started_at::float8 AS segment_started_at,
    paused_at::float8 AS paused_at, to_char(local_date, 'YYYY-MM-DD') AS local_date, local_hour, local_weekday`;

// A stopwatch never expires but is stopped at 99h59m (TN-8).
export const STOPWATCH_CAP_MS = (99 * 60 + 59) * 60_000;

type Client = pg.PoolClient;

export async function tx<T>(pool: pg.Pool, fn: (c: Client) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
        await c.query("BEGIN");
        const out = await fn(c);
        await c.query("COMMIT");
        return out;
    } catch (err) {
        await c.query("ROLLBACK");
        throw err;
    } finally {
        c.release();
    }
}

const isOpen = (r: Row) => r.status === "running" || r.status === "paused";
const limitMs = (r: Row) => (r.planned_seconds === null ? STOPWATCH_CAP_MS : r.planned_seconds * 1000);
const runningMs = (r: Row, now: number) =>
    r.status === "running" && r.segment_started_at !== null ? Math.max(0, now - r.segment_started_at) : 0;
const remainingMs = (r: Row, now: number) => Math.max(0, limitMs(r) - r.focused_ms - runningMs(r, now));

async function update(c: Client, id: number, set: string, values: unknown[]): Promise<Row> {
    const {rows} = await c.query<Row>(`UPDATE sessions SET ${set} WHERE id = $1 RETURNING ${ROW}`, [id, ...values]);
    return rows[0];
}

async function lock(c: Client, id: number): Promise<Row> {
    const {rows} = await c.query<Row>(`SELECT ${ROW} FROM sessions WHERE id = $1 FOR UPDATE`, [id]);
    if (!rows[0]) throw new HttpError(404, `session ${id} not found`);
    return rows[0];
}

function end(c: Client, r: Row, status: "finished" | "stopped", at: number): Promise<Row> {
    const focused = Math.min(limitMs(r), r.focused_ms + runningMs(r, at));
    const paused = r.paused_ms + (r.status === "paused" && r.paused_at !== null ? Math.max(0, at - r.paused_at) : 0);
    return update(c, r.id, "status = $2, ended_at = $3, focused_ms = $4, paused_ms = $5, segment_started_at = NULL, paused_at = NULL",
        [status, at, focused, paused]);
}

export async function listSessions(pool: pg.Pool, from: string | null, to: string | null): Promise<Row[]> {
    const {rows} = await pool.query<Row>(
        `SELECT ${ROW} FROM sessions
         WHERE ($1::date IS NULL OR local_date >= $1::date) AND ($2::date IS NULL OR local_date <= $2::date)
         ORDER BY started_at, id`,
        [from, to],
    );
    return rows;
}

export function startSession(pool: pg.Pool, s: StartInput): Promise<Row> {
    return tx(pool, async (c) => {
        const open = await c.query<Row>(`SELECT ${ROW} FROM sessions WHERE status IN ('running','paused') FOR UPDATE`);
        for (const r of open.rows) await end(c, r, "stopped", s.now);
        const {rows} = await c.query<Row>(
            `INSERT INTO sessions (kind, mode, planned_seconds, tag, started_at, status, segment_started_at, local_date, local_hour, local_weekday)
             VALUES ($1, $2, $3, $4, $5, 'running', $5, $6, $7, $8) RETURNING ${ROW}`,
            [s.kind, s.mode, s.plannedSeconds, s.tag, s.now, s.localDate, s.localHour, s.localWeekday],
        );
        return rows[0];
    });
}

export const ACTIONS = ["pause", "resume", "finish", "stop"] as const;
export type Action = (typeof ACTIONS)[number];

// Idempotent: an action that does not apply to the row's state (e.g. pausing a paused or closed
// session) returns the row unchanged.
export function act(pool: pg.Pool, id: number, action: Action, now: number): Promise<Row> {
    return tx(pool, async (c) => {
        const r = await lock(c, id);
        if (!isOpen(r)) return r;
        switch (action) {
            case "pause":
                if (r.status !== "running") return r;
                return update(c, id, "status = 'paused', focused_ms = $2, pause_count = pause_count + 1, segment_started_at = NULL, paused_at = $3",
                    [Math.min(limitMs(r), r.focused_ms + runningMs(r, now)), now]);
            case "resume":
                if (r.status !== "paused") return r;
                return update(c, id, "status = 'running', paused_ms = paused_ms + $2, paused_at = NULL, segment_started_at = $3",
                    [Math.max(0, now - (r.paused_at ?? now)), now]);
            case "finish":
                // Ends at the planned end, never later.
                return end(c, r, "finished", r.status === "running" ? Math.min(now, runOutAt(r, now)) : now);
            case "stop":
                return end(c, r, "stopped", now);
        }
    });
}

// When a running session hits its limit: the planned end for a timer, the 99h59m cap for a stopwatch.
const runOutAt = (r: Row, now: number) => (r.segment_started_at ?? now) + limitMs(r) - r.focused_ms;

export type OpenRow = Row & { remaining_ms: number | null; ends_at: number | null };

// Server version of reconcile: a timer that ran out is finished at its real end, a stopwatch past the
// cap is stopped at the cap, and any extra open row is stopped. Returns what is still open, or null.
export function openSession(pool: pg.Pool, now: number): Promise<OpenRow | null> {
    return tx(pool, async (c) => {
        const {rows} = await c.query<Row>(
            `SELECT ${ROW} FROM sessions WHERE status IN ('running','paused') ORDER BY started_at DESC, id DESC FOR UPDATE`);
        for (const stale of rows.slice(1)) await end(c, stale, "stopped", now);
        const r = rows[0];
        if (!r) return null;
        const left = remainingMs(r, now);
        const stopwatch = r.mode === "stopwatch";
        if (r.status === "running" && left === 0) {
            await end(c, r, stopwatch ? "stopped" : "finished", runOutAt(r, now));
            return null;
        }
        return {
            ...r,
            remaining_ms: stopwatch ? null : left,
            ends_at: r.status === "running" && !stopwatch ? now + left : null,
        };
    });
}
