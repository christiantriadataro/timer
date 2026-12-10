import type {SessionMode} from "../db/sessions.ts";

// The "Stopwatch" menu item: an open (running or paused) session is stopped, like picking a
// preset, and the display resets to 00:00 waiting for play.
export function chooseStopwatch({timer}: { timer: string; mode: SessionMode }) {
    return {stopActive: timer !== "STOP", mode: "stopwatch" as const, time: 0, timer: "PAUSE" as const};
}
