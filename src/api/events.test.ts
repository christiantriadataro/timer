import {test} from "node:test";
import assert from "node:assert/strict";
import {createEventLogger, EVENT_NAMES} from "./events.ts";

interface Sent { at: number; name: string; page: string; sessionId?: number | null; payload?: unknown }

// Manual timers: nothing fires until the test says so.
function harness() {
    const sent: Sent[][] = [];
    const beacons: Sent[][] = [];
    const warnings: string[] = [];
    const timers = new Map<number, { fn: () => void; ms: number }>();
    let nextTimer = 1;
    const logger = createEventLogger({
        send: async (batch: Sent[]) => { sent.push(batch); },
        beacon: (batch: Sent[]) => { beacons.push(batch); return true; },
        setTimer: (fn: () => void, ms: number) => { const id = nextTimer++; timers.set(id, {fn, ms}); return id; },
        clearTimer: (t: unknown) => { timers.delete(t as number); },
        now: () => 1_700_000_000_000,
        warn: (m: string) => { warnings.push(m); },
    });
    const fireTimers = () => { const due = [...timers.values()]; timers.clear(); due.forEach((t) => t.fn()); };
    return {logger, sent, beacons, warnings, timers, fireTimers};
}
const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test("TN2-S6 events batch, debounce and flush on pagehide", async () => {
    const h = harness();
    const names = Array.from({length: 53}, (_, i) => EVENT_NAMES[i % EVENT_NAMES.length]);
    const plain = names.map((n) => n.split(".")[0] === "dashboard" ? "dashboard" : "timer");
    const valid = (i: number) => (["timer.preset", "timer.tag", "dashboard.scale", "dashboard.step", "dashboard.tag", "dashboard.cell", "dashboard.sort", "dashboard.export"].includes(names[i]) ? undefined : {});

    for (let i = 0; i < 3; i++) h.logger.log(names[i], plain[i], valid(i));
    await ticks();
    assert.equal(h.sent.length, 0, "nothing is sent before the debounce");
    assert.ok([...h.timers.values()].some((t) => t.ms === 2000), "a 2 s debounce is scheduled");

    for (let i = 3; i < 53; i++) h.logger.log(names[i], plain[i], valid(i));
    h.fireTimers();
    await h.logger.flush();
    await ticks();

    assert.ok(h.sent.length >= 2);
    for (const batch of h.sent) assert.ok(batch.length >= 1 && batch.length <= 50, `batch of ${batch.length}`);
    const flat = h.sent.flat();
    assert.deepEqual(flat.map((e) => e.name), names, "every event once, in order");
    assert.ok(flat.every((e) => e.at === 1_700_000_000_000));
    assert.deepEqual(flat.map((e) => e.page), plain);
    assert.equal(h.beacons.length, 0);

    // pagehide flushes what is left with sendBeacon, synchronously.
    h.logger.log("nav.dashboard", "timer");
    h.logger.log("dashboard.today", "dashboard");
    h.logger.onPageHide();
    assert.deepEqual(h.beacons.map((b) => b.map((e) => e.name)), [["nav.dashboard", "dashboard.today"]]);
    h.fireTimers();
    await ticks();
    assert.equal(h.sent.flat().length, 53, "beaconed events are not sent again");
});

test("TN2-S7 unknown names and oversized payloads are dropped", async () => {
    assert.deepEqual([...EVENT_NAMES], [
        "timer.play", "timer.pause", "timer.resume", "timer.stop", "timer.finish", "timer.preset", "timer.tag",
        "stopwatch.start", "stopwatch.pause", "stopwatch.resume", "stopwatch.stop", "nav.dashboard", "nav.timer",
        "dashboard.scale", "dashboard.step", "dashboard.today", "dashboard.tag", "dashboard.cell", "dashboard.sort",
        "dashboard.export", "dashboard.import", "auth.login", "auth.logout",
    ]);

    const h = harness();
    h.logger.log("timer.bogus", "timer");
    h.logger.log("timer.tag", "timer", {tag: "x".repeat(3000)});
    assert.equal(h.warnings.length, 2, "each drop warns");
    h.logger.log("timer.play", "timer", {}, 5);
    h.fireTimers();
    await h.logger.flush();
    h.logger.onPageHide();
    await ticks();

    const all = [...h.sent.flat(), ...h.beacons.flat()];
    assert.deepEqual(all.map((e) => e.name), ["timer.play"]);
    assert.equal(all[0].sessionId, 5);
});
