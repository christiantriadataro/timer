// POST /api/import: closed sessions from the old in-browser store. import_key = started_at:kind:mode
// makes a repeat import skip what is already there. The row's own `id` is ignored (Postgres assigns it).
import type pg from "pg";
import {bad, date, int, isObj, KINDS, MODES, type Obj, oneOf, plan, tag} from "./validate.ts";

export const MAX_IMPORT = 5000;

function parseRow(v: unknown, i: number) {
    if (!isObj(v)) throw bad(`sessions[${i}] must be an object`);
    const at = (name: string) => `sessions[${i}].${name}`;
    const kind = oneOf(v.kind, at("kind"), KINDS);
    // Rows from the v1 browser schema have no mode column.
    const mode = v.mode === undefined ? "timer" : oneOf(v.mode, at("mode"), MODES);
    const started_at = int(v.started_at, at("started_at"));
    return {
        kind,
        mode,
        planned_seconds: plan(kind, mode, v.planned_seconds),
        tag: tag(v.tag),
        started_at,
        ended_at: int(v.ended_at, at("ended_at"), started_at),
        status: oneOf(v.status, `${at("status")} (closed sessions only)`, ["finished", "stopped"] as const),
        focused_ms: int(v.focused_ms, at("focused_ms")),
        pause_count: int(v.pause_count, at("pause_count"), 0, 2_147_483_647),
        paused_ms: int(v.paused_ms, at("paused_ms")),
        local_date: date(v.local_date, at("local_date")),
        local_hour: int(v.local_hour, at("local_hour"), 0, 23),
        local_weekday: int(v.local_weekday, at("local_weekday"), 1, 7),
        import_key: `${started_at}:${kind}:${mode}`,
    };
}

export function parseImport(body: Obj) {
    const list = body.sessions;
    if (!Array.isArray(list) || list.length > MAX_IMPORT) throw bad(`sessions must be an array of at most ${MAX_IMPORT}`);
    return list.map(parseRow);
}

// One statement with the rows as a single JSON parameter (5000 rows would overflow pg's bind-parameter
// limit as separate values). ON CONFLICT DO NOTHING with no target skips a row clashing on import_key or on
// the natural key (migration 002), so rows first created through the API are skipped too, as are in-batch duplicates.
export async function importSessions(pool: pg.Pool, rows: ReturnType<typeof parseImport>) {
    const {rowCount} = await pool.query(
        `INSERT INTO sessions (kind, mode, planned_seconds, tag, started_at, ended_at, status, focused_ms, pause_count,
                               paused_ms, local_date, local_hour, local_weekday, import_key)
         SELECT kind, mode, planned_seconds, tag, started_at, ended_at, status, focused_ms, pause_count,
                paused_ms, local_date, local_hour, local_weekday, import_key
         FROM jsonb_to_recordset($1::jsonb) AS r(kind text, mode text, planned_seconds int, tag text, started_at bigint,
              ended_at bigint, status text, focused_ms bigint, pause_count int, paused_ms bigint, local_date date,
              local_hour smallint, local_weekday smallint, import_key text)
         ON CONFLICT DO NOTHING`,
        [JSON.stringify(rows)],
    );
    const imported = rowCount ?? 0;
    return {imported, skipped: rows.length - imported};
}
