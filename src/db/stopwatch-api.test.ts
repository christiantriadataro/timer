import {test} from "node:test";
import assert from "node:assert/strict";
import {loadMemoryDb} from "../api/memory-db.ts";
import {allSessions, dashboard} from "./stats.ts";

const MIN = 60_000;
const at = (date: string, hour: number, minute = 0) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hour, minute).getTime();

// API Row shape (epic § 5.3): every § 5.2 column but import_key, numbers as numbers, local_date as YYYY-MM-DD.
const row = (id: number, mode: "timer" | "stopwatch", date: string, weekday: number, hour: number, minute: number, minutes: number, status: "finished" | "stopped") => ({
    id, kind: "focus", mode, tag: null, planned_seconds: mode === "timer" ? 1500 : null,
    started_at: at(date, hour, minute), ended_at: at(date, hour, minute) + minutes * MIN,
    status, focused_ms: minutes * MIN, pause_count: 0, paused_ms: 0, segment_started_at: null, paused_at: null,
    local_date: date, local_hour: hour, local_weekday: weekday,
});

// Week of Mon 2026-11-23 (same facts as stopwatch-stats.test.ts): Mon 09 slot holds 2 finished + 1 stopped
// timer and a 40-min stopwatch; Tue 14 holds a 60-min stopwatch.
const ROWS = [
    row(1, "timer", "2026-11-23", 1, 9, 0, 25, "finished"),
    row(2, "timer", "2026-11-23", 1, 9, 30, 25, "finished"),
    row(3, "timer", "2026-11-23", 1, 9, 56, 1, "stopped"),
    row(4, "stopwatch", "2026-11-23", 1, 9, 58, 40, "stopped"),
    row(5, "stopwatch", "2026-11-24", 2, 14, 0, 60, "stopped"),
];

test("TN3-S9 API stopwatch rows keep mode and stay out of completion", async () => {
    const db = await loadMemoryDb(ROWS);

    // mode survives the loader (a dropped column would default every row to 'timer')
    assert.deepEqual(allSessions(db).map((r) => [r.id, r.mode, r.planned_seconds]),
        [[1, "timer", 1500], [2, "timer", 1500], [3, "timer", 1500], [4, "stopwatch", null], [5, "stopwatch", null]]);

    const d = dashboard(db, "2026-11-29", "week", "2026-11-29");
    assert.deepEqual(d.log.map((s) => s.mode), ["timer", "timer", "timer", "stopwatch", "stopwatch"]);

    // focus includes stopwatch minutes
    assert.equal(d.outcomes.started, 5);
    assert.equal(d.outcomes.focusMinutes, 25 + 25 + 1 + 40 + 60);
    assert.deepEqual(d.days, [{date: "2026-11-23", minutes: 91}, {date: "2026-11-24", minutes: 60}]);
    assert.equal(d.patterns.usual[0][9], 91);
    assert.equal(d.patterns.usual[1][14], 60);

    // completion, effectiveness and avg session are timers only
    assert.equal(d.outcomes.finished, 2);
    assert.equal(d.outcomes.stopped, 1);
    assert.equal(d.outcomes.completionRate, 2 / 3);
    assert.equal(d.patterns.samples[0][9], 3);
    assert.equal(d.patterns.effective[0][9], 2 / 3);
    assert.equal(d.patterns.samples[1][14], 0);
    assert.equal(d.patterns.effective[1][14], null);
    assert.equal(d.patterns.avgSessionMinutes, (25 + 25 + 1) / 3);
    db.close();
});
