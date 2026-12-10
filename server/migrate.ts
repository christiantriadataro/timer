// Applies server/migrations/NNN-*.sql in name order, each in its own transaction, recording it in
// schema_migrations. Returns the names applied by this run ([] when already up to date).
import {readdir, readFile} from "node:fs/promises";
import type pg from "pg";

const DIR = new URL("./migrations/", import.meta.url);

export async function migrate(pool: pg.Pool): Promise<string[]> {
    await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        name       TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const done = new Set((await pool.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    const files = (await readdir(DIR)).filter((f) => /^\d{3}-.*\.sql$/.test(f)).sort();

    const applied: string[] = [];
    for (const name of files) {
        if (done.has(name)) continue;
        const sql = await readFile(new URL(name, DIR), "utf8");
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query(sql);
            await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
            await client.query("COMMIT");
            applied.push(name);
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    }
    return applied;
}
