import {useRef, useState} from "react";
import {eventLog, sessionTracker} from "../db/sessionTracker.ts";
import {localFields} from "../db/sessions.ts";

// Download the sessions as a .sqlite file, or add a .sqlite backup's sessions to the server
// (closed ones only; sessions already there are skipped, so importing twice is harmless).
function Backup({onRestored}: { onRestored: () => void }) {
    const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);

    const exportDb = async () => {
        eventLog.log("dashboard.export", "dashboard", {kind: "sqlite"});
        setBusy(true);
        setMessage(null);
        try {
            const bytes = await sessionTracker.exportDb();
            const url = URL.createObjectURL(new Blob([bytes as BlobPart], {type: "application/vnd.sqlite3"}));
            const a = document.createElement("a");
            a.href = url;
            a.download = `timer-${localFields(Date.now()).local_date}.sqlite`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setMessage({kind: "ok", text: `Backup downloaded (${Math.ceil(bytes.byteLength / 1024)} KB).`});
        } catch (e) {
            setMessage({kind: "error", text: `Export failed: ${e instanceof Error ? e.message : String(e)}`});
        } finally {
            setBusy(false);
        }
    };

    const importFile = async (file: File) => {
        eventLog.log("dashboard.import", "dashboard");
        setBusy(true);
        setMessage(null);
        try {
            const {imported, skipped} = await sessionTracker.importDb(new Uint8Array(await file.arrayBuffer()));
            setMessage({kind: "ok", text: `Imported ${imported} session${imported === 1 ? "" : "s"} from ${file.name}; ${skipped} already saved.`});
            onRestored();
        } catch (e) {
            setMessage({kind: "error", text: `Import failed: ${e instanceof Error ? e.message : String(e)}`});
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="backup">
            <div className="backup-actions">
                <button type="button" className="backup-button" onClick={exportDb} disabled={busy}>Download backup (.sqlite)</button>
                <button type="button" className="backup-button" onClick={() => fileInput.current?.click()} disabled={busy}>
                    Import a .sqlite backup…
                </button>
                <input
                    ref={fileInput}
                    type="file"
                    accept=".sqlite,.sqlite3,.db,application/vnd.sqlite3,application/x-sqlite3"
                    className="sr-only"
                    aria-label="Choose a backup file to import"
                    data-testid="restore-input"
                    onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = ""; // allow choosing the same file again
                        if (f) importFile(f);
                    }}
                />
            </div>
            {message && (
                <p className={`backup-message backup-message--${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>
                    {message.text}
                </p>
            )}
        </div>
    );
}

export default Backup;
