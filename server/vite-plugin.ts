// Mounts the API app under /api/* in `vite` and `vite preview`, so local dev runs the same handlers
// as the Vercel function.
import {existsSync} from "node:fs";
import type {IncomingMessage, ServerResponse} from "node:http";
import type {Connect, Plugin} from "vite";
import type {Handler} from "./app.ts";

type Factory = () => Handler | Promise<Handler>;

// Without a factory the real app is built from env; .env.local supplies it locally (Vite only loads
// .env files for the client, not into the server's process.env).
const fromEnv: Factory = async () => {
    const envFile = new URL("../.env.local", import.meta.url);
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    return (await import("./db.ts")).appFromEnv();
};

async function toRequest(req: IncomingMessage): Promise<Request> {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
        for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, one);
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    return new Request(`http://${req.headers.host ?? "localhost"}${req.url}`, {
        method: req.method,
        headers,
        body: hasBody ? Buffer.concat(chunks) : undefined,
    });
}

async function send(res: ServerResponse, r: Response) {
    res.statusCode = r.status;
    r.headers.forEach((value, key) => {
        if (key !== "set-cookie") res.setHeader(key, value);
    });
    const cookies = r.headers.getSetCookie();
    if (cookies.length) res.setHeader("set-cookie", cookies);
    res.end(Buffer.from(await r.arrayBuffer()));
}

export function apiPlugin(factory: Factory = fromEnv): Plugin {
    let app: Promise<Handler> | undefined;
    const middleware: Connect.NextHandleFunction = (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        app ??= Promise.resolve(factory());
        app.then(async (handle) => send(res, await handle(await toRequest(req)))).catch(next);
    };
    return {
        name: "timer-api",
        configureServer: (server) => void server.middlewares.use(middleware),
        configurePreviewServer: (server) => void server.middlewares.use(middleware),
    };
}
