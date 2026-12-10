// Typed fetch wrapper for the § 5.3 API (epic timer-neon). Every failure is an ApiError whose
// `kind` tells the UI what to do: show the login screen, or the "Stats not saving" banner.
import type {SessionKind, SessionRow} from "../db/sessions.ts";

export type SessionMode = "timer" | "stopwatch";
export type ApiErrorKind = "unauthenticated" | "network" | "server" | "request";

export class ApiError extends Error {
    readonly status: number; // 0 for a network failure
    readonly kind: ApiErrorKind;

    constructor(message: string, status: number, kind: ApiErrorKind) {
        super(message);
        this.name = "ApiError";
        this.status = status;
        this.kind = kind;
    }
}

// A § 5.3 Row: every § 5.2 column but import_key.
export type ApiRow = Omit<SessionRow, "planned_seconds"> & { mode: SessionMode; planned_seconds: number | null };
export type OpenSession = ApiRow & { remaining_ms: number | null; ends_at: number | null };

export interface StartInput {
    kind: SessionKind;
    mode: SessionMode;
    plannedSeconds: number | null;
    tag: string | null;
    now: number;
    localDate: string;
    localHour: number;
    localWeekday: number;
}

export interface ApiEvent {
    at: number;
    name: string;
    page: string;
    sessionId?: number | null;
    payload?: unknown;
}

export interface ImportResult {
    imported: number;
    skipped: number;
}

export function createApiClient({fetch: f = (input, init) => fetch(input, init), base = ""}: { fetch?: typeof fetch; base?: string } = {}) {
    // keepalive lets a stop/pause sent just before a reload or tab close still reach the server
    // (browsers cap keepalive bodies at ~64 KB, so only small lifecycle calls use it).
    async function request<T>(method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
        let res: Response;
        try {
            res = await f(base + path, {
                method,
                credentials: "same-origin",
                headers: body === undefined ? undefined : {"content-type": "application/json"},
                body: body === undefined ? undefined : JSON.stringify(body),
                ...(keepalive ? {keepalive: true} : {}),
            });
        } catch (e) {
            throw new ApiError(`can't reach the server (${e instanceof Error ? e.message : String(e)})`, 0, "network");
        }
        const text = await res.text();
        let data: unknown = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON body: keep null */ }
        if (res.ok) return data as T;
        const error = (data as { error?: unknown } | null)?.error;
        const message = typeof error === "string" ? error : `server replied ${res.status}`;
        const kind: ApiErrorKind = res.status === 401 ? "unauthenticated" : res.status >= 500 ? "server" : "request";
        throw new ApiError(message, res.status, kind);
    }

    const lifecycle = (step: "pause" | "resume" | "finish" | "stop") => async (id: number, now: number) =>
        (await request<{ session: ApiRow }>("POST", `/api/sessions/${id}/${step}`, {now}, true)).session;

    return {
        login: (passphrase: string) => request<null>("POST", "/api/login", {passphrase}),
        logout: () => request<null>("POST", "/api/logout"),
        me: () => request<{ ok: true }>("GET", "/api/me"),
        list: async (range?: { from: string; to: string }) => {
            const query = range ? `?from=${range.from}&to=${range.to}` : "";
            return (await request<{ sessions: ApiRow[] }>("GET", `/api/sessions${query}`)).sessions;
        },
        start: async (input: StartInput) => (await request<{ session: ApiRow }>("POST", "/api/sessions", input, true)).session,
        pause: lifecycle("pause"),
        resume: lifecycle("resume"),
        finish: lifecycle("finish"),
        stop: lifecycle("stop"),
        open: async (now: number) => (await request<{ session: OpenSession | null }>("GET", `/api/sessions/open?now=${now}`)).session,
        sendEvents: async (events: ApiEvent[]) => (await request<{ accepted: number }>("POST", "/api/events", {events})).accepted,
        importSessions: (sessions: object[]) => request<ImportResult>("POST", "/api/import", {sessions}),
    };
}

export type ApiClient = ReturnType<typeof createApiClient>;
