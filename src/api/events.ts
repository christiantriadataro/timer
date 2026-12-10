// Batches named interaction events (epic § 5.4) to POST /api/events. Best effort: a failed batch
// is dropped with a warning, never retried, so logging can't pile up or block the UI.
import type {ApiEvent} from "./client.ts";

export const EVENT_NAMES = [
    "timer.play", "timer.pause", "timer.resume", "timer.stop", "timer.finish", "timer.preset", "timer.tag",
    "stopwatch.start", "stopwatch.pause", "stopwatch.resume", "stopwatch.stop", "nav.dashboard", "nav.timer",
    "dashboard.scale", "dashboard.step", "dashboard.today", "dashboard.tag", "dashboard.cell", "dashboard.sort",
    "dashboard.export", "dashboard.import", "auth.login", "auth.logout",
] as const;
export type EventName = typeof EVENT_NAMES[number];
export type EventPage = "timer" | "dashboard";

const KNOWN = new Set<string>(EVENT_NAMES);
const MAX_BATCH = 50;
const MAX_PAYLOAD_BYTES = 2048;

export interface EventLoggerDeps {
    send: (batch: ApiEvent[]) => Promise<unknown>;
    beacon: (batch: ApiEvent[]) => boolean;
    setTimer: (fn: () => void, ms: number) => unknown;
    clearTimer: (timer: unknown) => void;
    now: () => number;
    warn: (message: string) => void;
    debounceMs?: number;
}

export function createEventLogger(deps: EventLoggerDeps) {
    let pending: ApiEvent[] = [];
    let timer: unknown = null;
    let sending: Promise<void> = Promise.resolve();

    const cancelTimer = () => {
        if (timer !== null) deps.clearTimer(timer);
        timer = null;
    };

    function take() {
        const all = pending;
        pending = [];
        const batches: ApiEvent[][] = [];
        for (let i = 0; i < all.length; i += MAX_BATCH) batches.push(all.slice(i, i + MAX_BATCH));
        return batches;
    }

    // Sends everything pending, after any batch already on its way, so order is kept.
    function flush(): Promise<void> {
        cancelTimer();
        for (const batch of take()) {
            sending = sending.then(() => deps.send(batch)).then(
                () => undefined,
                (e: unknown) => deps.warn(`[timer events] dropped ${batch.length}: ${e instanceof Error ? e.message : String(e)}`),
            );
        }
        return sending;
    }

    return {
        // Typed for app call sites; the runtime check still guards untyped callers.
        log(name: EventName, page: EventPage, payload?: Record<string, unknown>, sessionId?: number | null) {
            if (!KNOWN.has(name)) { deps.warn(`[timer events] unknown event "${name}" dropped`); return; }
            if (payload !== undefined && new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PAYLOAD_BYTES) {
                deps.warn(`[timer events] "${name}" payload over 2 KB dropped`);
                return;
            }
            pending.push({
                at: deps.now(), name, page,
                ...(sessionId === undefined || sessionId === null ? {} : {sessionId}),
                ...(payload === undefined ? {} : {payload}),
            });
            if (timer === null) timer = deps.setTimer(() => { timer = null; void flush(); }, deps.debounceMs ?? 2000);
        },
        flush,
        // The page may be gone before a fetch finishes; sendBeacon survives unload.
        onPageHide() {
            cancelTimer();
            for (const batch of take()) {
                if (!deps.beacon(batch)) deps.warn(`[timer events] beacon refused ${batch.length}`);
            }
        },
    };
}

export type EventLogger = ReturnType<typeof createEventLogger>;
