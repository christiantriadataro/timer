import {test} from "node:test";
import assert from "node:assert/strict";
import {formatStopwatch, stopwatchElapsed} from "./display.ts";

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

test("TN3-S1 MM:SS under an hour, HH:MM with h after", () => {
    const cases: [number, string][] = [
        [0, "00:00"],
        [59 * SEC, "00:59"],
        [59 * MIN + 59 * SEC, "59:59"],
        [HOUR, "01:00 h"],
        [12 * HOUR + 34 * MIN + 56 * SEC, "12:34 h"],
        [99 * HOUR + 59 * MIN + 59 * SEC, "99:59 h"],
    ];
    for (const [ms, text] of cases) assert.equal(formatStopwatch(ms), text, `${ms} ms`);
    // floors, never rounds up
    assert.equal(formatStopwatch(59 * SEC + 999), "00:59");
    assert.equal(formatStopwatch(HOUR - 1), "59:59");
});

test("TN3-S2 elapsed comes from wall-clock segments", () => {
    const T = 1_764_000_000_000;
    // Ran T..T+5m (5 min banked), paused until T+8m, running again since T+8m; read at T+10m.
    assert.equal(stopwatchElapsed({focusedMs: 5 * MIN, segmentStartedAt: T + 8 * MIN, now: T + 10 * MIN}), 7 * MIN);
    // While paused, elapsed is the banked time regardless of the clock.
    assert.equal(stopwatchElapsed({focusedMs: 5 * MIN, segmentStartedAt: null, now: T + 7 * MIN}), 5 * MIN);
    assert.equal(stopwatchElapsed({focusedMs: 5 * MIN, segmentStartedAt: null, now: T + 99 * MIN}), 5 * MIN);
});
