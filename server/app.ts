// The single router for every /api route (epic § 5.3). Shared by the Vercel function (api/index.ts),
// the Vite dev/preview plugin and the tests.
import type pg from "pg";
import {clearCookie, FAIL_DELAY_MS, issueCookie, MIN_SECRET_LENGTH, REFRESH_AFTER_MS, safeEqual, verify} from "./auth.ts";
import {insertEvents, parseEvents} from "./events.ts";
import {importSessions, parseImport} from "./import.ts";
import {act, ACTIONS, listSessions, openSession, startSession} from "./sessions.ts";
import {date, HttpError, int, oneOf, parseStart, readJson} from "./validate.ts";

export interface AppDeps {
    pool: pg.Pool;
    passphrase: string;
    cookieSecret: string;
    now: () => number;
    delay: (ms: number) => Promise<void>;
}

export type Handler = (request: Request) => Promise<Response>;

const json = (status: number, body: unknown) => Response.json(body, {status});
const noContent = (cookie: string) => new Response(null, {status: 204, headers: {"set-cookie": cookie}});

export function createApp(deps: AppDeps): Handler {
    const {pool} = deps;
    const configured = deps.passphrase.length >= MIN_SECRET_LENGTH && deps.cookieSecret.length >= MIN_SECRET_LENGTH;

    async function login(request: Request): Promise<Response> {
        // Q4: a short passphrase or secret would make brute force or forgery cheap, so refuse to run.
        if (!configured) {
            console.warn(`login is disabled: TIMER_PASSPHRASE and TIMER_COOKIE_SECRET need at least ${MIN_SECRET_LENGTH} characters`);
            return json(503, {error: "misconfigured"});
        }
        const body = await readJson(request);
        const given = typeof body.passphrase === "string" ? body.passphrase : "";
        if (!safeEqual(given, deps.passphrase)) {
            await deps.delay(FAIL_DELAY_MS);
            return json(401, {error: "unauthenticated"});
        }
        return noContent(issueCookie(deps.cookieSecret, deps.now()));
    }

    async function route(request: Request, path: string, query: URLSearchParams): Promise<Response> {
        const m = request.method;
        if (path === "/api/me" && m === "GET") return json(200, {ok: true});
        if (path === "/api/logout" && m === "POST") return noContent(clearCookie());
        if (path === "/api/sessions" && m === "GET") {
            const from = query.get("from"), to = query.get("to");
            return json(200, {sessions: await listSessions(pool, from === null ? null : date(from, "from"), to === null ? null : date(to, "to"))});
        }
        if (path === "/api/sessions" && m === "POST") {
            return json(201, {session: await startSession(pool, parseStart(await readJson(request)))});
        }
        if (path === "/api/sessions/open" && m === "GET") {
            const now = query.get("now");
            return json(200, {session: await openSession(pool, int(now === null || now === "" ? NaN : Number(now), "now"))});
        }
        const action = /^\/api\/sessions\/(\d+)\/([a-z]+)$/.exec(path);
        if (action && m === "POST") {
            const body = await readJson(request);
            const id = int(Number(action[1]), "id", 1);
            return json(200, {session: await act(pool, id, oneOf(action[2], "action", ACTIONS), int(body.now, "now"))});
        }
        if (path === "/api/events" && m === "POST") {
            return json(202, {accepted: await insertEvents(pool, parseEvents(await readJson(request)))});
        }
        if (path === "/api/import" && m === "POST") {
            return json(200, await importSessions(pool, parseImport(await readJson(request))));
        }
        return json(404, {error: "not found"});
    }

    return async (request) => {
        const url = new URL(request.url);
        try {
            if (url.pathname === "/api/login") {
                return request.method === "POST" ? await login(request) : json(405, {error: "method not allowed"});
            }
            const issued = verify(request.headers.get("cookie"), deps.cookieSecret, deps.now());
            if (issued === null) return json(401, {error: "unauthenticated"});
            const res = await route(request, url.pathname, url.searchParams);
            if (deps.now() - issued > REFRESH_AFTER_MS && url.pathname !== "/api/logout") {
                res.headers.append("set-cookie", issueCookie(deps.cookieSecret, deps.now()));
            }
            return res;
        } catch (err) {
            if (err instanceof HttpError) return json(err.status, {error: err.message});
            const code = (err as { code?: unknown } | null)?.code;
            // Postgres data (22xxx) and constraint (23xxx) errors are bad input; a second open session
            // from a concurrent start (unique violation) is a conflict.
            if (code === "23505") return json(409, {error: "conflict: another session changed at the same time"});
            if (typeof code === "string" && /^2[23]/.test(code)) return json(400, {error: (err as Error).message});
            console.error(err);
            return json(500, {error: "internal error"});
        }
    };
}
