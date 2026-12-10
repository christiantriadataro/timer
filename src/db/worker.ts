// Reads the sessions left in the old browser database (OPFS, pre-Neon) once, for the local
// migration. OPFS sync access handles only exist in workers. Replies {rows} (null when there is
// no old database) or {error}; the caller terminates the worker, which releases the handles.
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import type {Db} from "./sessions.ts";
import {allSessions} from "./stats.ts";

const DB_FILE = "/timer.sqlite3";

async function read() {
    const sqlite3 = await sqlite3InitModule();
    const pool = await sqlite3.installOpfsSAHPoolVfs({name: "timer"});
    if (!pool.getFileNames().includes(DB_FILE)) return null;
    const db = new pool.OpfsSAHPoolDb(DB_FILE);
    try {
        const hasTable = db.selectValue("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'");
        return hasTable ? allSessions(db as unknown as Db) : null;
    } finally {
        db.close();
    }
}

const post = (message: unknown) => (self as unknown as Worker).postMessage(message);
read().then(
    (rows) => post({rows}),
    (error: unknown) => post({error: error instanceof Error ? `${error.name} ${error.message}` : String(error)}),
);
