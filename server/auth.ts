// Passphrase login and the signed cookie (epic § 5.3, Q3, Q4).
// Cookie timer_auth = "<issued-ms>.<base64url HMAC-SHA256(secret, issued-ms)>".
import {createHash, createHmac, timingSafeEqual} from "node:crypto";

export const COOKIE = "timer_auth";
export const MAX_AGE_S = 30 * 24 * 60 * 60;
const MAX_AGE_MS = MAX_AGE_S * 1000;
// An authenticated request with a cookie older than this gets a fresh one (Q3: refreshed on use).
export const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
export const MIN_SECRET_LENGTH = 16;
export const FAIL_DELAY_MS = 1000;

const ATTRS = "HttpOnly; Secure; SameSite=Strict; Path=/";

const sign = (secret: string, issued: string) => createHmac("sha256", secret).update(issued).digest("base64url");

export const issueCookie = (secret: string, now: number) =>
    `${COOKIE}=${now}.${sign(secret, String(now))}; ${ATTRS}; Max-Age=${MAX_AGE_S}`;

export const clearCookie = () => `${COOKIE}=; ${ATTRS}; Max-Age=0`;

// Equal-length digests let timingSafeEqual compare inputs of any length in constant time.
export const safeEqual = (a: string, b: string) =>
    timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

function readCookie(header: string | null): string | null {
    for (const part of (header ?? "").split(";")) {
        const eq = part.indexOf("=");
        if (eq > 0 && part.slice(0, eq).trim() === COOKIE) return part.slice(eq + 1).trim();
    }
    return null;
}

// The cookie's issue time when it is genuine and unexpired, otherwise null.
export function verify(cookieHeader: string | null, secret: string, now: number): number | null {
    if (secret.length < MIN_SECRET_LENGTH) return null;
    const value = readCookie(cookieHeader);
    const dot = value?.indexOf(".") ?? -1;
    if (!value || dot < 1) return null;
    const issued = value.slice(0, dot);
    if (!/^\d+$/.test(issued) || !safeEqual(value.slice(dot + 1), sign(secret, issued))) return null;
    return now - Number(issued) < MAX_AGE_MS ? Number(issued) : null;
}
