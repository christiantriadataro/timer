// Forwards timer events to the API one at a time and in order, so a quick play→pause can't
// reach the server before the start has returned an id. Failures never throw to the caller:
// a 401 goes to onUnauthenticated (login screen), anything else to onError (the banner).
import {ApiError, type ApiClient, type OpenSession, type SessionMode} from "./client.ts";
import {localFields, normalizeTag, type SessionKind} from "../db/sessions.ts";

export interface TrackerHooks {
    onError: (message: string) => void;
    onUnauthenticated: () => void;
    onSuccess?: () => void;
}

export function createTracker(client: ApiClient, hooks: TrackerHooks) {
    let activeId: number | null = null;
    let queue: Promise<unknown> = Promise.resolve();

    // Ordered, and the caller gets the error.
    function serial<T>(task: () => Promise<T>): Promise<T> {
        const run = queue.then(task);
        queue = run.catch(() => undefined);
        return run;
    }

    // Ordered, and the error is reported instead of thrown.
    function run<T>(task: () => Promise<T>): Promise<T | undefined> {
        return serial(task).then(
            (v) => { hooks.onSuccess?.(); return v; },
            (e: unknown) => {
                if (e instanceof ApiError && e.kind === "unauthenticated") hooks.onUnauthenticated();
                else hooks.onError(e instanceof Error && e.message ? e.message : String(e) || "unknown error");
                return undefined;
            },
        );
    }

    return {
        run,
        serial,
        // The open session's id once its start has returned (null before that), for event logging.
        activeId: () => activeId,
        // Play while a session is open resumes it.
        play(kind: SessionKind, plannedSeconds: number | null, tag: string, mode: SessionMode = "timer") {
            const now = Date.now();
            return run(async () => {
                if (activeId !== null) { await client.resume(activeId, now); return; }
                const {local_date, local_hour, local_weekday} = localFields(now);
                const row = await client.start({
                    kind, mode, plannedSeconds, tag: normalizeTag(tag), now,
                    localDate: local_date, localHour: local_hour, localWeekday: local_weekday,
                });
                activeId = row.id;
            });
        },
        pause() {
            const now = Date.now();
            return run(async () => { if (activeId !== null) await client.pause(activeId, now); });
        },
        stop() {
            const now = Date.now();
            return run(async () => {
                const id = activeId;
                activeId = null;
                if (id !== null) await client.stop(id, now);
            });
        },
        finish(endedAt: number) {
            return run(async () => {
                const id = activeId;
                activeId = null;
                if (id !== null) await client.finish(id, endedAt);
            });
        },
        restore() {
            const now = Date.now();
            return run(async (): Promise<OpenSession | null> => {
                const s = await client.open(now);
                activeId = s?.id ?? null;
                return s;
            });
        },
    };
}

export type Tracker = ReturnType<typeof createTracker>;
