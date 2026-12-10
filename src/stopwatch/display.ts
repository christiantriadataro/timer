// Count-up display for the stopwatch. Times are ms.
const pad = (n: number) => String(n).padStart(2, "0");

// MM:SS under an hour, then HH:MM with an "h" marker; always floors.
export function formatStopwatch(ms: number) {
    const s = Math.floor(ms / 1000);
    if (s < 3600) return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)} h`;
}

// Banked focus plus the running segment, from the wall clock so ticks can't drift.
// segmentStartedAt is null while paused.
export function stopwatchElapsed({focusedMs, segmentStartedAt, now}: { focusedMs: number; segmentStartedAt: number | null; now: number }) {
    return focusedMs + (segmentStartedAt === null ? 0 : Math.max(0, now - segmentStartedAt));
}
