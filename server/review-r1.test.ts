import {after, before, beforeEach, test} from "node:test";
import assert from "node:assert/strict";
import {withTestDb} from "./test-db.ts";
import {migrate} from "./migrate.ts";
import {createApp} from "./app.ts";
import {authCookie, COOKIE_SECRET, type Handler, HOUR, login, makeApp, MIN, req, T0} from "./test-http.ts";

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

const DAY = 24 * HOUR;

const count = async (table: "sessions" | "events") =>
    (await db.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

const startBody = {
    kind: "focus", mode: "timer", plannedSeconds: 25 * 60, tag: "DSA", now: T0,
    localDate: "2026-12-10", localHour: 9, localWeekday: 4,
};

test("TN1-S17 import skips rows already created through the API", async () => {
    const started = await app(req("POST", "/api/sessions", {body: startBody, cookie}));
    assert.equal(started.status, 201);
    const {session} = await started.json();
    const stopped = await app(req("POST", `/api/sessions/${session.id}/stop`, {body: {now: T0 + 10 * MIN}, cookie}));
    assert.equal(stopped.status, 200);

    const listed = await app(req("GET", "/api/sessions", {cookie}));
    assert.equal(listed.status, 200);
    const {sessions} = await listed.json();
    assert.equal(sessions.length, 1);

    const res = await app(req("POST", "/api/import", {body: {sessions}, cookie}));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {imported: 0, skipped: 1});
    assert.equal(await count("sessions"), 1, "no duplicate row");
});

test("TN1-S18 every route except login needs the cookie", async () => {
    const routes: [string, string, unknown?][] = [
        ["POST", "/api/sessions/1/pause", {now: T0}],
        ["POST", "/api/sessions/1/resume", {now: T0}],
        ["POST", "/api/sessions/1/finish", {now: T0}],
        ["POST", "/api/sessions/1/stop", {now: T0}],
        ["GET", `/api/sessions/open?now=${T0}`],
        ["GET", "/api/me"],
        ["POST", "/api/logout"],
        ["GET", "/api/sessions"],
        ["POST", "/api/sessions", startBody],
        ["POST", "/api/events", {events: [{at: T0, name: "timer.play", page: "timer"}]}],
        ["POST", "/api/import", {sessions: []}],
    ];
    for (const [method, path, body] of routes) {
        const res = await app(req(method, path, {body}));
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.deepEqual(await res.json(), {error: "unauthenticated"}, `${method} ${path}`);
    }
    assert.equal(await count("sessions"), 0);
    assert.equal(await count("events"), 0);
});

test("TN1-S19 cookies older than a day are refreshed", async () => {
    let clock = T0 - 2 * DAY;
    const {app: timed} = makeApp(db.pool, {now: () => clock});
    const old = await login(timed);
    clock = T0 - HOUR;
    const young = await login(timed);
    clock = T0;

    const oldRes = await timed(req("GET", "/api/me", {cookie: old}));
    assert.equal(oldRes.status, 200);
    const refreshed = oldRes.headers.getSetCookie().find((c) => c.trim().startsWith("timer_auth="));
    assert.ok(refreshed, "the old cookie gets a fresh Set-Cookie");
    const issued = Number(/^timer_auth=(\d+)\./.exec(refreshed.trim())?.[1]);
    assert.ok(issued > T0 - 2 * DAY, "a newer issued time");
    assert.equal(issued, T0);
    assert.match(refreshed, /Max-Age=2592000/);

    const youngRes = await timed(req("GET", "/api/me", {cookie: young}));
    assert.equal(youngRes.status, 200);
    assert.equal(authCookie(youngRes), null, "the young cookie is not refreshed");
});

test("TN1-S20 a short passphrase refuses every login", async () => {
    const short = "fifteen-chars!!";
    assert.equal(short.length, 15);
    const weak = createApp({pool: db.pool, passphrase: short, cookieSecret: COOKIE_SECRET, now: () => T0, delay: async () => {}});
    const res = await weak(req("POST", "/api/login", {body: {passphrase: short}}));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), {error: "misconfigured"});
    assert.equal(authCookie(res), null, "no cookie");
});

test("TN1-S21 me and logout", async () => {
    const me = await app(req("GET", "/api/me", {cookie}));
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), {ok: true});

    const out = await app(req("POST", "/api/logout", {cookie}));
    assert.equal(out.status, 204);
    const cleared = out.headers.getSetCookie().find((c) => c.trim().startsWith("timer_auth="));
    assert.ok(cleared, "logout sets a timer_auth cookie");
    assert.match(cleared, /Max-Age=0(;|$)/);

    const after = await app(req("GET", "/api/me", {cookie: cleared.split(";")[0].trim()}));
    assert.equal(after.status, 401);
});

test("TN1-S22 oversized payloads are rejected, unknown sessionId is nulled", async () => {
    const tag = "x".repeat(2049 - '{"tag":""}'.length);
    assert.equal(Buffer.byteLength(JSON.stringify({tag})), 2049);
    const big = await app(req("POST", "/api/events", {body: {events: [{at: T0, name: "timer.tag", page: "timer", payload: {tag}}]}, cookie}));
    assert.equal(big.status, 400);
    assert.equal(await count("events"), 0, "nothing stored");

    const orphan = await app(req("POST", "/api/events", {body: {events: [{at: T0, name: "timer.play", page: "timer", sessionId: 999999}]}, cookie}));
    assert.equal(orphan.status, 202);
    const {rows} = await db.pool.query("SELECT session_id FROM events");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].session_id, null);
});
