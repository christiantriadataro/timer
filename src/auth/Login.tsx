import {type FormEvent, type ReactNode, useEffect, useState, useSyncExternalStore} from "react";
import {ApiError} from "../api/client.ts";
import {sessionTracker} from "../db/sessionTracker.ts";

// Single passphrase (epic TN-2); the server sets an HttpOnly cookie on success.
function Login() {
    const [passphrase, setPassphrase] = useState("");
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setProblem(null);
        try {
            await sessionTracker.login(passphrase); // on success the gate swaps this screen out
        } catch (err) {
            setProblem(err instanceof ApiError && err.kind === "unauthenticated"
                ? "Wrong passphrase."
                : `Couldn't log in: ${err instanceof Error ? err.message : String(err)}`);
            setBusy(false);
        }
    };

    return (
        <main className="login">
            <form className="login-form" onSubmit={submit}>
                <h1 className="login-title">Focus timer</h1>
                <p className="login-note">This timer is private.</p>
                {/* Lets password managers file the passphrase under a stable account name. */}
                <input type="text" name="username" autoComplete="username" value="timer" readOnly hidden/>
                <label className="login-label" htmlFor="login-passphrase">Passphrase</label>
                <input id="login-passphrase" type="password" name="password" autoComplete="current-password" autoFocus required
                       className="login-input" value={passphrase} onChange={(e) => setPassphrase(e.target.value)}/>
                <button type="submit" className="login-button" disabled={busy || passphrase === ""}>
                    {busy ? "Checking…" : "Log in"}
                </button>
                {problem && <p role="alert" className="login-error">{problem}</p>}
            </form>
        </main>
    );
}

// Shows the app only while logged in: GET /api/me on load, and any 401 later returns here.
export function RequireLogin({children}: { children: ReactNode }) {
    const auth = useSyncExternalStore(sessionTracker.subscribe, sessionTracker.getAuth);
    useEffect(() => { sessionTracker.checkAuth(); }, []);
    if (auth === "checking") return <main className="login"><p className="login-status" role="status">Loading…</p></main>;
    if (auth === "out") return <Login/>;
    return children;
}

export default Login;
