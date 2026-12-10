import {test} from "node:test";
import assert from "node:assert/strict";
import {chooseStopwatch} from "./menu.ts";
import {formatStopwatch, stopwatchElapsed} from "./display.ts";

test("TN3-S8 choosing stopwatch stops the running timer", () => {
    // A 25-min timer is running.
    const next = chooseStopwatch({timer: "PLAY", mode: "timer"});
    assert.deepEqual(next, {stopActive: true, mode: "stopwatch", time: 0, timer: "PAUSE"});

    // A paused session is also stopped; nothing open means nothing to stop.
    assert.equal(chooseStopwatch({timer: "PAUSE", mode: "timer"}).stopActive, true);
    assert.equal(chooseStopwatch({timer: "STOP", mode: "timer"}).stopActive, false);

    // Display reads 00:00 before play, then counts up after play.
    const t0 = 1_764_000_000_000;
    assert.equal(formatStopwatch(stopwatchElapsed({focusedMs: next.time, segmentStartedAt: null, now: t0})), "00:00");
    assert.equal(formatStopwatch(stopwatchElapsed({focusedMs: 0, segmentStartedAt: t0, now: t0 + 5000})), "00:05");
    assert.equal(formatStopwatch(stopwatchElapsed({focusedMs: 0, segmentStartedAt: t0, now: t0 + 65_000})), "01:05");
});
