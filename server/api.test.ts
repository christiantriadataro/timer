import {after, before, beforeEach, test} from "node:test";
import assert from "node:assert/strict";
import {withTestDb} from "./test-db.ts";
import {migrate} from "./migrate.ts";
import {type Handler, HOUR, login, makeApp, MIN, req, T0} from "./test-http.ts";

let db: Awaited<ReturnType<typeof withTestDb>>;
let app: Handler;
let cookie: string;

before(async () => {
    db = await withTestDb();
    await migrate(db.pool);
    app = makeApp(db.pool).app;
    cookie = await login(app);
});
beforeEach(async () => {
    await db.pool.query("TRUNCATE sessions, events RESTART IDENTITY CASCADE");
});
after(async () => {
    await db?.drop();
});

type Row = Record<string, unknown> & { id: number };

const count = async (table: "sessions" | "events") =>
    (await db.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

const startBody = (over: Record<string, unknown> = {}) => ({
    kind: "focus",
    mode: "timer",
    plannedSeconds: 25 * 60,
    tag: "DSA",
    now: T0,
    localDate: "2026-12-10",
    localHour: 9,
    localWeekday: 4,
    ...over,
});

async function start(over: Record<string, unknown> = {}): Promise<Row> {
    const res = await app(req("POST", "/api/sessions", {body: startBody(over), cookie}));
    assert.equal(res.status, 201);
    return (await res.json()).session;
}

async function act(id: number, action: string, now: number): Promise<Row> {
    const res = await app(req("POST", `/api/sessions/${id}/${action}`, {body: {now}, cookie}));
    assert.equal(res.status, 200, `${action} at ${now - T0} ms`);
    return (await res.json()).session;
}

async function list(query = ""): Promise<Row[]> {
    const res = await app(req("GET", `/api/sessions${query}`, {cookie}));
    assert.equal(res.status, 200);
    return (await res.json()).sessions;
}

async function open(now: number): Promise<(Row & { remaining_ms?: number | null; ends_at?: number | null }) | null> {
    const res = await app(req("GET", `/api/sessions/open?now=${now}`, {cookie}));
    assert.equal(res.status, 200);
    return (await res.json()).session;
}

const closedRow = (i: number) => ({
    id: i + 1,
    kind: "focus",
    mode: "timer",
    planned_seconds: 1500,
    tag: i === 0 ? "DSA" : null,
    started_at: T0 - (i + 1) * 24 * HOUR,
    ended_at: T0 - (i + 1) * 24 * HOUR + 25 * MIN,
    status: "finished",
    focused_ms: 25 * MIN,
    pause_count: 0,
    paused_ms: 0,
    segment_started_at: null,
    paused_at: null,
    local_date: `2026-12-0${9 - i}`,
    local_hour: 9,
    local_weekday: ((2 - i + 7) % 7) + 1, // 2026-12-09 is a Wednesday (3), Monday = 1
});

test("TN1-S5 every protected route needs the cookie", async () => {
    const calls = [
        req("GET", "/api/sessions"),
        req("POST", "/api/sessions", {body: startBody()}),
        req("POST", "/api/events", {body: {events: [{at: T0, name: "timer.play", page: "timer"}]}}),
        req("POST", "/api/import", {body: {sessions: [closedRow(0)]}}),
    ];
    for (const r of calls) {
        const res = await app(r);
        assert.equal(res.status, 401, `${r.method} ${new URL(r.url).pathname}`);
        assert.deepEqual(await res.json(), {error: "unauthenticated"});
    }
    assert.equal(await count("sessions"), 0);
    assert.equal(await count("events"), 0);
});

test("TN1-S6 start creates a running session", async () => {
    const res = await app(req("POST", "/api/sessions", {body: startBody(), cookie}));
    assert.equal(res.status, 201);
    const {session} = await res.json();
    assert.equal(typeof session.id, "number");
    assert.equal(session.status, "running");
    assert.equal(session.kind, "focus");
    assert.equal(session.mode, "timer");
    assert.equal(session.planned_seconds, 1500);
    assert.equal(session.tag, "DSA");
    assert.equal(session.started_at, T0);
    assert.equal(session.segment_started_at, T0);
    assert.equal(session.ended_at, null);
    assert.equal(session.focused_ms, 0);
    assert.equal(session.local_date, "2026-12-10");
    assert.equal(session.local_hour, 9);
    assert.equal(session.local_weekday, 4);
    assert.ok(!("import_key" in session), "import_key is never returned");
    assert.equal(await count("sessions"), 1);
});

test("TN1-S7 starting stops the open session", async () => {
    const first = await start();
    const second = await start({now: T0 + 10 * MIN, tag: null});

    const rows = await list();
    const a = rows.find((r) => r.id === first.id)!;
    const b = rows.find((r) => r.id === second.id)!;
    assert.equal(a.status, "stopped");
    assert.equal(a.ended_at, T0 + 10 * MIN);
    assert.equal(a.focused_ms, 10 * MIN);
    assert.equal(b.status, "running");
    assert.equal(rows.filter((r) => r.status === "running" || r.status === "paused").length, 1);
});

test("TN1-S8 pause/resume/stop accounting", async () => {
    const s = await start();
    await act(s.id, "pause", T0 + 5 * MIN);
    await act(s.id, "resume", T0 + 8 * MIN);
    await act(s.id, "pause", T0 + 10 * MIN);
    await act(s.id, "resume", T0 + 11 * MIN);
    const done = await act(s.id, "stop", T0 + 12 * MIN);
    assert.equal(done.status, "stopped");
    assert.equal(done.focused_ms, 8 * MIN);
    assert.equal(done.pause_count, 2);
    assert.equal(done.paused_ms, 4 * MIN);
    assert.equal(done.ended_at, T0 + 12 * MIN);
});

test("TN1-S9 finish caps at planned and is idempotent", async () => {
    const s = await start();
    const done = await act(s.id, "finish", T0 + 40 * MIN);
    assert.equal(done.status, "finished");
    assert.equal(done.focused_ms, 25 * MIN);
    assert.equal(done.ended_at, T0 + 25 * MIN);

    const again = await act(s.id, "finish", T0 + 50 * MIN);
    assert.deepEqual(again, done, "a second finish changes nothing");
});

test("TN1-S10 open-session reconcile", async () => {
    const ranOut = await start();
    assert.equal(await open(T0 + 30 * MIN), null, "a timer that ran out is not open");
    const finished = (await list()).find((r) => r.id === ranOut.id)!;
    assert.equal(finished.status, "finished");
    assert.equal(finished.ended_at, T0 + 25 * MIN, "finished at its real end");
    assert.equal(finished.focused_ms, 25 * MIN);

    const running = await start({now: T0 + 31 * MIN});
    const now = T0 + 41 * MIN;
    const got = await open(now);
    assert.ok(got, "the still-running timer is returned");
    assert.equal(got.id, running.id);
    assert.equal(got.status, "running");
    assert.equal(got.remaining_ms, 15 * MIN);
    assert.equal(got.ends_at, now + 15 * MIN);
});

test("TN1-S11 stopwatch never expires, caps at 99h59m", async () => {
    const sw = await start({mode: "stopwatch", plannedSeconds: null, tag: null});
    assert.equal(sw.mode, "stopwatch");
    assert.equal(sw.planned_seconds, null);

    const later = await open(T0 + 2 * HOUR);
    assert.ok(later, "still open 2 h later");
    assert.equal(later.id, sw.id);
    assert.equal(later.status, "running");
    assert.equal(later.remaining_ms ?? null, null, "a stopwatch has no remaining_ms");

    const cap = 99 * HOUR + 59 * MIN;
    assert.equal(await open(T0 + 100 * HOUR), null, "stopped once past the cap");
    const row = (await list()).find((r) => r.id === sw.id)!;
    assert.equal(row.status, "stopped");
    assert.equal(row.ended_at, T0 + cap);
    assert.equal(row.focused_ms, cap);
});

test("TN1-S12 invalid starts are rejected with 400", async () => {
    const bad: [string, unknown][] = [
        ["unknown kind", startBody({kind: "nap"})],
        ["stopwatch with a planned length", startBody({mode: "stopwatch", plannedSeconds: 1500})],
        ["tag of 41 chars", startBody({tag: "x".repeat(41)})],
        ["non-numeric now", startBody({now: "soon"})],
        ["malformed JSON", '{"kind": "focus", '],
    ];
    for (const [label, body] of bad) {
        const res = await app(req("POST", "/api/sessions", {body, cookie}));
        assert.equal(res.status, 400, label);
        const json = await res.json();
        assert.equal(typeof json.error, "string", label);
        assert.ok(json.error.length > 0, `${label}: a message`);
    }
    assert.equal(await count("sessions"), 0, "nothing written");
});

test("TN1-S13 list filters by date range", async () => {
    const dates = ["2026-12-01", "2026-12-05", "2026-12-09"];
    for (const [i, localDate] of dates.entries()) {
        await start({localDate, now: T0 + i * HOUR});
    }
    await db.pool.query("UPDATE sessions SET import_key = 'k' || id");

    const all = await list();
    assert.equal(all.length, 3);

    const rows = await list("?from=2026-12-02&to=2026-12-08");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].local_date, "2026-12-05");
    for (const r of all) {
        assert.match(String(r.local_date), /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(!("import_key" in r), "import_key is never returned");
    }
    assert.deepEqual(all.map((r) => r.local_date).sort(), dates);
});

test("TN1-S14 events: valid batch stored, bad batch rejected whole", async () => {
    const valid = [
        {at: T0, name: "timer.play", page: "timer"},
        {at: T0 + 1000, name: "dashboard.scale", page: "dashboard", payload: {scale: "week"}},
    ];
    const ok = await app(req("POST", "/api/events", {body: {events: valid}, cookie}));
    assert.equal(ok.status, 202);
    assert.deepEqual(await ok.json(), {accepted: 2});
    assert.equal(await count("events"), 2);

    const mixed = [{at: T0 + 2000, name: "nav.timer", page: "dashboard"}, {at: T0 + 3000, name: "timer.explode", page: "timer"}];
    const bad = await app(req("POST", "/api/events", {body: {events: mixed}, cookie}));
    assert.equal(bad.status, 400);
    assert.equal(await count("events"), 2, "none of the bad batch is stored");

    const tooMany = Array.from({length: 51}, (_, i) => ({at: T0 + i, name: "timer.play", page: "timer"}));
    const big = await app(req("POST", "/api/events", {body: {events: tooMany}, cookie}));
    assert.equal(big.status, 400);
    assert.equal(await count("events"), 2);
});

test("TN1-S15 import is idempotent and closed-only", async () => {
    const rows = [0, 1, 2].map(closedRow);
    const first = await app(req("POST", "/api/import", {body: {sessions: rows}, cookie}));
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), {imported: 3, skipped: 0});

    const again = await app(req("POST", "/api/import", {body: {sessions: rows}, cookie}));
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), {imported: 0, skipped: 3});
    assert.equal(await count("sessions"), 3);

    const openRow = {...closedRow(3), status: "running", ended_at: null, segment_started_at: T0 - 4 * 24 * HOUR};
    const bad = await app(req("POST", "/api/import", {body: {sessions: [openRow]}, cookie}));
    assert.equal(bad.status, 400);
    assert.equal(await count("sessions"), 3);
});
