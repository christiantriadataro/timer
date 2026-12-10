// Throwaway-schema helper for DB tests (epic Q2): one schema per test file on the Neon `test` branch.
import {existsSync} from "node:fs";
import pg from "pg";

const ENV_FILE = new URL("../.env.test.local", import.meta.url);
let counter = 0;

export async function withTestDb(): Promise<{ pool: pg.Pool; schema: string; drop(): Promise<void> }> {
    if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
    const url = process.env.TEST_DATABASE_URL;
    if (!url) throw new Error("TEST_DATABASE_URL is not set: put it in apps/timer/.env.test.local (Neon `test` branch)");

    const schema = `t_${process.pid}_${++counter}_${process.hrtime.bigint()}`;
    const admin = new pg.Client({connectionString: url});
    await admin.connect();
    try {
        await admin.query(`CREATE SCHEMA "${schema}"`);
    } finally {
        await admin.end();
    }

    const pool = new pg.Pool({connectionString: url, options: `-c search_path=${schema}`, max: 4});
    return {
        pool,
        schema,
        async drop() {
            try {
                await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
            } finally {
                await pool.end();
            }
        },
    };
}
