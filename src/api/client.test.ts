import {test} from "node:test";
import assert from "node:assert/strict";
import {ApiError, createApiClient} from "./client.ts";
import {createTracker} from "./tracker.ts";

interface Call { method: string; path: string; body: unknown }

const row = (id: number, status = "running") => ({
    id, kind: "focus", mode: "timer", planned_seconds: 1500, tag: "DSA", started_at: 1, ended_at: null, status,
    focused_ms: 0, pause_count: 0, paused_ms: 0, segment_started_at: 1, paused_at: null,
    local_date: "2026-12-10", local_hour: 9, local_weekday: 4,
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers: {"content-type": "application/json"}});

// A fetch that records every request; `reply` decides the response (or a promise of one).
function recorder(reply: (call: Call) => Response | Promise<Response>) {
    const calls: Call[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const call = {
            method: (init?.method ?? "GET").toUpperCase(),
            path: new URL(url, "http://localhost").pathname,
            body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body ?? null,
        };
        calls.push(call);
        return reply(call);
    }) as typeof fetch;
    return {calls, fetch};
}

const hooks = () => {
    const errors: string[] = [];
    let unauthenticated = 0;
    return {
        errors,
        unauthCount: () => unauthenticated,
        hooks: {onError: (m: string) => { errors.push(m); }, onUnauthenticated: () => { unauthenticated++; }},
    };
};
const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test("TN2-S1 lifecycle calls are serialised and carry the new id", async () => {
    let releaseStart!: () => void;
    const startHeld = new Promise<void>((r) => { releaseStart = r; });
    const {calls, fetch} = recorder(async (call) => {
        if (call.path === "/api/sessions") { await startHeld; return json(201, {session: row(42)}); }
        return json(200, {session: row(42)});
    });
    const h = hooks();
    const tracker = createTracker(createApiClient({fetch}), h.hooks);

    // Fired without awaiting, as the UI does on quick clicks.
    const done = [
        tracker.play("focus", 1500, "DSA", "timer"),
        tracker.pause(),
        tracker.play("focus", 1500, "DSA", "timer"), // play while paused resumes
        tracker.stop(),
    ];
    await ticks();
    assert.equal(calls.length, 1, "later calls wait until the start has returned an id");
    releaseStart();
    await Promise.all(done);

    assert.deepEqual(calls.map((c) => [c.method, c.path]), [
        ["POST", "/api/sessions"],
        ["POST", "/api/sessions/42/pause"],
        ["POST", "/api/sessions/42/resume"],
        ["POST", "/api/sessions/42/stop"],
    ]);
    const start = calls[0].body as Record<string, unknown>;
    assert.equal(start.kind, "focus");
    assert.equal(start.mode, "timer");
    assert.equal(start.plannedSeconds, 1500);
    assert.equal(start.tag, "DSA");
    for (const key of ["now", "localHour", "localWeekday"]) assert.equal(typeof start[key], "number", key);
    assert.match(String(start.localDate), /^\d{4}-\d{2}-\d{2}$/);
    for (const c of calls.slice(1)) assert.equal(typeof (c.body as {now: unknown}).now, "number");
    assert.deepEqual(h.errors, []);
});

test("TN2-S2 401 surfaces as unauthenticated", async () => {
    const {fetch} = recorder(() => json(401, {error: "unauthenticated"}));
    const client = createApiClient({fetch});
    const input = {kind: "focus", mode: "timer", plannedSeconds: 1500, tag: null, now: 1, localDate: "2026-12-10", localHour: 9, localWeekday: 4};
    for (const call of [() => client.me(), () => client.start(input), () => client.pause(7, 2), () => client.list(), () => client.sendEvents([])]) {
        await assert.rejects(call(), (e: unknown) => {
            assert.ok(e instanceof ApiError);
            assert.equal(e.status, 401);
            assert.equal(e.kind, "unauthenticated");
            return true;
        });
    }

    const h = hooks();
    const tracker = createTracker(client, h.hooks);
    await tracker.play("focus", 1500, "DSA", "timer");
    assert.equal(h.unauthCount(), 1);
    assert.deepEqual(h.errors, [], "not a generic error");
});

test("TN2-S3 network and server errors reach the banner", async () => {
    const offline = createApiClient({fetch: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch});
    await assert.rejects(offline.pause(7, 2), (e: unknown) => e instanceof ApiError && e.kind === "network");
    const broken = createApiClient({fetch: recorder(() => json(500, {error: "boom"})).fetch});
    await assert.rejects(broken.stop(7, 2), (e: unknown) => e instanceof ApiError && e.kind === "server" && e.status === 500);

    // Through the tracker: the banner hook gets a message and the caller never sees a throw.
    let failNext = 2;
    const {calls, fetch} = recorder(() => {
        if (failNext === 2) { failNext--; throw new TypeError("Failed to fetch"); }
        if (failNext === 1) { failNext--; return json(500, {error: "boom"}); }
        return json(201, {session: row(9)});
    });
    const h = hooks();
    const tracker = createTracker(createApiClient({fetch}), h.hooks);
    await assert.doesNotReject(tracker.play("focus", 1500, "DSA", "timer"));
    await assert.doesNotReject(tracker.play("focus", 1500, "DSA", "timer"));
    assert.equal(h.errors.length, 2);
    for (const m of h.errors) assert.ok(typeof m === "string" && m.length > 0);
    assert.equal(h.unauthCount(), 0);

    // The queue keeps working after failures, so the countdown's later calls still go out.
    await tracker.play("focus", 1500, "DSA", "timer");
    await tracker.pause();
    assert.deepEqual(calls.slice(-2).map((c) => c.path), ["/api/sessions", "/api/sessions/9/pause"]);
    assert.equal(h.errors.length, 2);
});
