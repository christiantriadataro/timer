import {test, beforeEach} from "node:test";
import assert from "node:assert/strict";
import init from "@sqlite.org/sqlite-wasm";
import {type Db, endSession, migrate, startSession} from "./sessions.ts";
import {dashboard, outcomes, patterns} from "./stats.ts";

const sqlite3 = await init();
let db: Db;
const MIN = 60_000;
const at = (date: string, hour: number, minute = 0) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hour, minute).getTime();

const timer = (date: string, hour: number, minute: number, minutes: number, status: "finished" | "stopped") => {
    const id = startSession(db, {kind: "focus", plannedSeconds: 1500, now: at(date, hour, minute)});
    endSession(db, id, status, at(date, hour, minute) + minutes * MIN);
};
const stopwatch = (date: string, hour: number, minute: number, minutes: number) => {
    const id = startSession(db, {kind: "focus", mode: "stopwatch", plannedSeconds: null, now: at(date, hour, minute)});
    endSession(db, id, "stopped", at(date, hour, minute) + minutes * MIN);
};

// Week of Mon 2026-11-23. Mon 09 slot: 2 finished + 1 stopped timer + one 40-min stopwatch; Tue 14: a 60-min stopwatch.
const week = () => {
    timer("2026-11-23", 9, 0, 25, "finished");
    timer("2026-11-23", 9, 30, 25, "finished");
    timer("2026-11-23", 9, 56, 1, "stopped");  // hour 9; 1 min focus
    stopwatch("2026-11-23", 9, 58, 40);          // hour 9; runs past 10:00
    stopwatch("2026-11-24", 14, 0, 60);
};

beforeEach(() => {
    db = new sqlite3.oo1.DB(":memory:") as unknown as Db;
    migrate(db);
});

test("TN3-S5 stopwatch counts as focus, not toward completion", () => {
    week();
    const o = outcomes(db, "2026-11-23", "2026-11-29");
    assert.equal(o.started, 5);
    assert.equal(o.completionRate, 2 / 3);
    assert.equal(o.focusMinutes, 25 + 25 + 1 + 40 + 60);

    const d = dashboard(db, "2026-11-29", "week", "2026-11-29");
    assert.equal(d.outcomes.started, 5);
    assert.equal(d.outcomes.completionRate, 2 / 3);
    assert.deepEqual(d.days, [{date: "2026-11-23", minutes: 91}, {date: "2026-11-24", minutes: 60}]);
});

test("TN3-S6 patterns exclude stopwatch from effectiveness and avg", () => {
    week();
    const p = patterns(db, "2026-11-23", "2026-11-29");
    // "usually study" includes the stopwatch minutes
    assert.equal(p.usual[0][9], 25 + 25 + 1 + 40);
    assert.equal(p.usual[1][14], 60);
    // effectiveness counts only the 3 timer sessions in Mon 09 (2 finished / 3 closed)
    assert.equal(p.samples[0][9], 3);
    assert.equal(p.effective[0][9], 2 / 3);
    assert.equal(p.samples[1][14], 0);
    assert.equal(p.effective[1][14], null);
    // avg session over finished + stopped timers only
    assert.equal(p.avgSessionMinutes, (25 + 25 + 1) / 3);
});

test("TN3-S7 stopwatch keeps the streak alive", () => {
    timer("2026-11-24", 9, 0, 25, "finished");
    stopwatch("2026-11-25", 9, 0, 30); // the day's only focus
    timer("2026-11-26", 9, 0, 25, "finished");
    assert.deepEqual(dashboard(db, "2026-11-26").streaks, {current: 3, longest: 3});
});
