// One-time move of the sessions in the old browser database (OPFS) to Neon (epic Q1).
// readLocalRows resolves null when there is nothing to move and throws when it can't read,
// so an unreadable database is retried next time instead of being marked done.
import type {ImportResult} from "./client.ts";

interface LocalRow {
    status: string;
}

export interface MigrateLocalDeps<R extends LocalRow> {
    readLocalRows: () => Promise<R[] | null>;
    importSessions: (rows: R[]) => Promise<ImportResult>;
    flag: { get: () => boolean; set: () => void };
}

// Returns what was imported, or null when the migration already ran.
export async function migrateLocal<R extends LocalRow>({readLocalRows, importSessions, flag}: MigrateLocalDeps<R>): Promise<ImportResult | null> {
    if (flag.get()) return null;
    // The import only takes closed sessions; an open one was never finished, so it is left behind.
    const closed = ((await readLocalRows()) ?? []).filter((r) => r.status === "finished" || r.status === "stopped");
    const result = closed.length > 0 ? await importSessions(closed) : {imported: 0, skipped: 0};
    flag.set();
    return result;
}
