// Applies pending server/migrations over the direct (unpooled) Neon URL: `pnpm migrate`.
import {existsSync} from "node:fs";
import pg from "pg";
import {migrate} from "../server/migrate.ts";

const envFile = new URL("../.env.local", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const connectionString = process.env.DATABASE_URL_UNPOOLED;
if (!connectionString) {
    console.error("DATABASE_URL_UNPOOLED is not set (put it in .env.local)");
    process.exit(1);
}

const pool = new pg.Pool({connectionString, max: 1});
try {
    const applied = await migrate(pool);
    console.log(applied.length ? `applied: ${applied.join(", ")}` : "up to date");
} finally {
    await pool.end();
}
