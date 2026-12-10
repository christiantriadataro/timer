// POST /api/events: named interaction events (epic § 5.4). One bad event rejects the whole batch.
import type pg from "pg";
import {bad, int, isObj, type Obj, oneOf} from "./validate.ts";

// Each name with the only payload fields it may carry.
export const EVENTS: Record<string, readonly string[]> = {
    "timer.play": [], "timer.pause": [], "timer.resume": [], "timer.stop": [], "timer.finish": [],
    "timer.preset": ["seconds", "kind"], "timer.tag": ["tag"],
    "stopwatch.start": [], "stopwatch.pause": [], "stopwatch.resume": [], "stopwatch.stop": [],
    "nav.dashboard": [], "nav.timer": [],
    "dashboard.scale": ["scale"], "dashboard.step": ["dir"], "dashboard.today": [], "dashboard.tag": ["tag"],
    "dashboard.cell": ["from", "to", "hour"], "dashboard.sort": ["key", "dir"], "dashboard.export": ["kind"],
    "dashboard.import": [], "auth.login": [], "auth.logout": [],
};

export const MAX_BATCH = 50;
const MAX_PAYLOAD_BYTES = 2048;

interface Event {
    at: number;
    name: string;
    page: string;
    sessionId: number | null;
    payload: string;
}

function parseEvent(v: unknown, i: number): Event {
    if (!isObj(v)) throw bad(`events[${i}] must be an object`);
    const name = v.name;
    if (typeof name !== "string" || !Object.hasOwn(EVENTS, name)) throw bad(`events[${i}].name is not a known event`);
    const payload = v.payload ?? {};
    if (!isObj(payload)) throw bad(`events[${i}].payload must be an object`);
    const extra = Object.keys(payload).find((k) => !EVENTS[name].includes(k));
    if (extra) throw bad(`events[${i}].payload.${extra} is not allowed for ${name}`);
    const json = JSON.stringify(payload);
    if (Buffer.byteLength(json) > MAX_PAYLOAD_BYTES) throw bad(`events[${i}].payload is over ${MAX_PAYLOAD_BYTES} bytes`);
    return {
        at: int(v.at, `events[${i}].at`),
        name,
        page: oneOf(v.page, `events[${i}].page`, ["timer", "dashboard"] as const),
        sessionId: v.sessionId === undefined || v.sessionId === null ? null : int(v.sessionId, `events[${i}].sessionId`, 1),
        payload: json,
    };
}

export function parseEvents(body: Obj): Event[] {
    const list = body.events;
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_BATCH) throw bad(`events must be an array of 1–${MAX_BATCH}`);
    return list.map(parseEvent);
}

// One INSERT, so the batch is stored whole or not at all. A sessionId matching no session is stored as NULL.
export async function insertEvents(pool: pg.Pool, events: Event[]): Promise<number> {
    const {rowCount} = await pool.query(
        `INSERT INTO events (at, name, page, session_id, payload)
         SELECT e.at, e.name, e.page, s.id, e.payload
         FROM unnest($1::bigint[], $2::text[], $3::text[], $4::bigint[], $5::jsonb[]) AS e(at, name, page, session_id, payload)
         LEFT JOIN sessions s ON s.id = e.session_id`,
        [events.map((e) => e.at), events.map((e) => e.name), events.map((e) => e.page), events.map((e) => e.sessionId), events.map((e) => e.payload)],
    );
    return rowCount ?? 0;
}
