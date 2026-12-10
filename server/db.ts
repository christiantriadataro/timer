// Production wiring: one pg Pool per function instance on the pooled DATABASE_URL, and the app built from env.
import {attachDatabasePool} from "@vercel/functions";
import pg from "pg";
import {createApp, type Handler} from "./app.ts";

let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
    if (pool) return pool;
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    pool = new pg.Pool({connectionString});
    // Keeps the function alive until idle connections are closed (Vercel Fluid compute).
    attachDatabasePool(pool);
    return pool;
}

export function appFromEnv(): Handler {
    return createApp({
        pool: getPool(),
        passphrase: process.env.TIMER_PASSPHRASE ?? "",
        cookieSecret: process.env.TIMER_COOKIE_SECRET ?? "",
        now: Date.now,
        delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
}
