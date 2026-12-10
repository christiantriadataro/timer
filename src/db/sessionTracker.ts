// Main-thread side of the session store: the timer talks to the API (epic timer-neon § 5.3) through
// one ordered queue, the dashboard queries an in-memory copy of the server's rows, and the UI
// subscribes to the last error (the "Stats not saving" banner) and to the login state.
import {ApiError, createApiClient, type ImportResult, type SessionMode} from "../api/client.ts";
import {createTracker} from "../api/tracker.ts";
import {createEventLogger} from "../api/events.ts";
import {exportMemoryDb, loadMemoryDb, type MemoryDb, readBackupRows} from "../api/memory-db.ts";
import {migrateLocal} from "../api/migrate-local.ts";
import {localFields, type SessionKind, type SessionRow} from "./sessions.ts";
import {allSessions, dashboard, type Scale, sessionsIn, type TagFilter} from "./stats.ts";

export const api = createApiClient();

export const eventLog = createEventLogger({
    send: (batch) => api.sendEvents(batch),
    beacon: (batch) => navigator.sendBeacon("/api/events", new Blob([JSON.stringify({events: batch})], {type: "application/json"})),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as number),
    now: () => Date.now(),
    warn: (m) => console.warn(m),
});
addEventListener("pagehide", () => eventLog.onPageHide());

export type AuthState = "checking" | "in" | "out";
let auth: AuthState = "checking";
let error: string | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function setError(message: string | null) {
    error = message;
    if (message) console.error("[timer stats]", message);
    notify();
}

function setAuth(next: AuthState) {
    auth = next;
    notify();
}

const tracker = createTracker(api, {
    onError: setError,
    onUnauthenticated: () => setAuth("out"),
    onSuccess: () => { if (error) setError(null); },
});

const IMPORT_LIMIT = 5000; // rows per POST /api/import
async function importAll(rows: object[]): Promise<ImportResult> {
    const total = {imported: 0, skipped: 0};
    for (let i = 0; i < rows.length; i += IMPORT_LIMIT) {
        const r = await api.importSessions(rows.slice(i, i + IMPORT_LIMIT));
        total.imported += r.imported;
        total.skipped += r.skipped;
    }
    return total;
}

// The pre-Neon OPFS database, read once in a worker; null when this browser never had one.
function readLocalRows(): Promise<SessionRow[] | null> {
    if (!navigator.storage?.getDirectory) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL("./worker.ts", import.meta.url), {type: "module"});
        worker.onmessage = ({data}: MessageEvent<{ rows?: SessionRow[] | null; error?: string }>) => {
            worker.terminate();
            if (data.error !== undefined) reject(new Error(data.error));
            else resolve(data.rows ?? null);
        };
        worker.onerror = (e) => {
            worker.terminate();
            reject(new Error(e.message || "the old-database reader failed to load"));
        };
    });
}

const MIGRATED_KEY = "timer.migratedLocal";
// Logged in: move the old local sessions to the server once (epic Q1), then show the app.
async function enter() {
    try {
        const result = await migrateLocal({
            readLocalRows,
            importSessions: importAll,
            flag: {get: () => localStorage.getItem(MIGRATED_KEY) !== null, set: () => localStorage.setItem(MIGRATED_KEY, new Date().toISOString())},
        });
        if (result) console.info(`[timer] local sessions moved to the server: ${result.imported} imported, ${result.skipped} already there`);
    } catch (e) {
        // Not marked done, so the next load tries again (e.g. an old tab still holds the database).
        console.error("[timer] local sessions not moved yet; retrying on the next load:", e);
    }
    setAuth("in");
}

let checking: Promise<void> | null = null;
let open = false; // a session is open, as far as the calls made so far go (play vs resume)
let acted = false; // the user started/stopped something since load
let memDb: MemoryDb | null = null;

// The dashboard's in-memory copy; reloaded from the API when `fresh` or not loaded yet.
// Only called inside the tracker queue, so a reload never closes a db another query is using.
async function currentDb(fresh = false) {
    if (fresh || !memDb) {
        const next = await loadMemoryDb(await api.list());
        memDb?.close();
        memDb = next;
    }
    return memDb;
}

export const sessionTracker = {
    // plannedSeconds is null for the stopwatch (mode 'stopwatch').
    play(kind: SessionKind, plannedSeconds: number | null, tag: string, mode: SessionMode = "timer") {
        acted = true;
        open = true;
        return tracker.play(kind, plannedSeconds, tag, mode);
    },
    pause: () => tracker.pause(),
    stop() {
        acted = true;
        open = false;
        return tracker.stop();
    },
    finish(endedAt: number) {
        acted = true;
        open = false;
        return tracker.finish(endedAt);
    },
    // The mount-time restore can answer after the user has already pressed play (a slow first
    // request); its stale result must not overwrite what the user did since.
    async restore() {
        const s = await tracker.restore();
        if (acted) return null;
        open = Boolean(s);
        return s;
    },
    hasOpenSession: () => open,
    sessionId: () => tracker.activeId(),
    dashboard(scale: Scale, anchor: string, tag: TagFilter, fresh = false) {
        return tracker.run(async () => dashboard(await currentDb(fresh), localFields(Date.now()).local_date, scale, anchor, tag));
    },
    sessions(from: string, to: string, hour: number | null, tag: TagFilter) {
        return tracker.run(async () => sessionsIn(await currentDb(), from, to, hour, tag));
    },
    allSessions() {
        return tracker.run(async () => allSessions(await currentDb()));
    },
    // The backup UI shows these errors inline, so they are thrown rather than sent to the banner.
    exportDb() {
        return tracker.serial(async () => exportMemoryDb(await currentDb()));
    },
    // Adds a .sqlite backup's closed sessions to the server; ones already there are skipped.
    importDb(bytes: Uint8Array) {
        return tracker.serial(async () => {
            const rows = (await readBackupRows(bytes)).filter((r) => r.status === "finished" || r.status === "stopped");
            const result = await importAll(rows);
            memDb?.close();
            memDb = null;
            return result;
        });
    },
    checkAuth() {
        return (checking ??= api.me().then(enter, (e: unknown) => {
            if (e instanceof ApiError && e.kind === "unauthenticated") return setAuth("out");
            // Server unreachable: show the app; its calls will raise the banner.
            setError(e instanceof Error ? e.message : String(e));
            setAuth("in");
        }));
    },
    // Throws (wrong passphrase, server down) so the login form can say why.
    async login(passphrase: string) {
        await api.login(passphrase);
        eventLog.log("auth.login", "timer");
        await enter();
    },
    async logout() {
        eventLog.log("auth.logout", "dashboard");
        await eventLog.flush(); // after logout the API refuses events
        try {
            await api.logout();
            memDb?.close();
            memDb = null;
            setAuth("out");
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    },
    subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
    getError: () => error,
    getAuth: () => auth,
};
