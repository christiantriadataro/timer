// In-memory SQLite (no OPFS) holding the rows GET /api/sessions returned, so the dashboard keeps
// running the existing src/db/stats.ts queries unchanged. Also reads and writes .sqlite backups.
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import {type Db, migrate, SCHEMA_VERSION, type SessionRow} from "../db/sessions.ts";
import {allSessions} from "../db/stats.ts";
import {validateBackup} from "../db/backup.ts";

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
export type MemoryDb = Db & { close(): void; pointer?: number };
type Bind = (string | number | null)[];

let sqlite3: Sqlite3 | null = null;
let loading: Promise<Sqlite3> | null = null;
const ready = () => (loading ??= sqlite3InitModule().then((s) => (sqlite3 = s)));

const objects = (db: Db, sql: string, bind: Bind = []) => db.exec({sql, bind, rowMode: "object", returnValue: "resultRows"});

// Copies each row's columns that the local schema has; unknown ones (a newer server) are ignored,
// and a column the row lacks takes the schema default.
export async function loadMemoryDb(rows: object[]): Promise<MemoryDb> {
    const s = await ready();
    const db = new s.oo1.DB(":memory:") as unknown as MemoryDb;
    try {
        migrate(db);
        const known = objects(db, "PRAGMA table_info(sessions)").map((c) => String(c.name));
        db.exec("BEGIN");
        for (const row of rows as Record<string, unknown>[]) {
            const columns = known.filter((c) => c in row);
            objects(db, `INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
                columns.map((c) => row[c] ?? null) as Bind);
        }
        db.exec("COMMIT");
        return db;
    } catch (e) {
        db.close();
        throw e;
    }
}

// The whole database as .sqlite file bytes.
export function exportMemoryDb(db: MemoryDb): Uint8Array {
    if (!sqlite3 || db.pointer === undefined) throw new Error("database is not open");
    return sqlite3.capi.sqlite3_js_db_export(db.pointer);
}

// Every session in a .sqlite backup, read in memory. Throws with a user-facing message for a bad file.
export async function readBackupRows(bytes: Uint8Array): Promise<SessionRow[]> {
    const problem = validateBackup(bytes, SCHEMA_VERSION);
    if (problem) throw new Error(problem);
    const s = await ready();
    const db = new s.oo1.DB();
    const p = s.wasm.allocFromTypedArray(bytes);
    const flags = s.capi.SQLITE_DESERIALIZE_FREEONCLOSE | s.capi.SQLITE_DESERIALIZE_RESIZEABLE;
    try {
        if (s.capi.sqlite3_deserialize(db.pointer!, "main", p, bytes.length, bytes.length, flags) !== 0) {
            throw new Error("That file couldn't be opened as a database.");
        }
        return allSessions(db as unknown as Db);
    } catch (e) {
        throw new Error(`That file couldn't be read as timer data (${e instanceof Error ? e.message : String(e)}).`);
    } finally {
        db.close();
    }
}
