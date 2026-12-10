// Request builders and login helper for route tests. The app is the single router from server/app.ts.
import type {Pool} from "pg";
import {createApp} from "./app.ts";

export const PASSPHRASE = "correct horse battery staple";
export const COOKIE_SECRET = "test-secret-0123456789abcdef";
// A fixed wall clock for tests: 2026-12-10 09:00 UTC.
export const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
export const MIN = 60_000;
export const HOUR = 60 * MIN;

export type Handler = (request: Request) => Promise<Response>;

export function makeApp(pool: Pool, opts: { now?: () => number; cookieSecret?: string } = {}) {
    const delays: number[] = [];
    const app = createApp({
        pool,
        passphrase: PASSPHRASE,
        cookieSecret: opts.cookieSecret ?? COOKIE_SECRET,
        now: opts.now ?? (() => T0),
        delay: async (ms: number) => {
            delays.push(ms);
        },
    });
    return {app, delays};
}

// body: a value is sent as JSON; a string is sent raw (for malformed JSON).
export function req(method: string, path: string, opts: { body?: unknown; cookie?: string | null } = {}) {
    const headers = new Headers();
    let body: string | undefined;
    if (opts.body !== undefined) {
        headers.set("content-type", "application/json");
        body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    }
    if (opts.cookie) headers.set("cookie", opts.cookie);
    return new Request(`http://test${path}`, {method, headers, body});
}

// The `timer_auth=<value>` pair from a response, or null when none was set.
export function authCookie(res: Response): string | null {
    const raw = res.headers.getSetCookie().find((c) => c.trim().startsWith("timer_auth="));
    return raw ? raw.split(";")[0].trim() : null;
}

export async function login(app: Handler): Promise<string> {
    const res = await app(req("POST", "/api/login", {body: {passphrase: PASSPHRASE}}));
    const cookie = authCookie(res);
    if (res.status !== 204 || !cookie) throw new Error(`login failed: ${res.status}`);
    return cookie;
}
