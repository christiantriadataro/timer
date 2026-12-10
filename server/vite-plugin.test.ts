import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {apiPlugin} from "./vite-plugin.ts";

test("TN1-S16 vite plugin mounts the handlers", async () => {
    const seen: string[] = [];
    const stub = async (request: Request) => {
        seen.push(`${request.method} ${new URL(request.url).pathname}`);
        if (new URL(request.url).pathname === "/api/me") return Response.json({error: "unauthenticated"}, {status: 401});
        return new Response("not found", {status: 404});
    };
    const server = await createServer({
        configFile: false,
        root: new URL("..", import.meta.url).pathname,
        logLevel: "silent",
        plugins: [apiPlugin(() => stub)],
        server: {port: 0},
    });
    try {
        await server.listen();
        const base = server.resolvedUrls?.local[0];
        assert.ok(base, "the dev server has a local URL");
        const res = await fetch(new URL("/api/me", base));
        assert.equal(res.status, 401);
        assert.match(res.headers.get("content-type") ?? "", /application\/json/);
        assert.deepEqual(await res.json(), {error: "unauthenticated"});
        assert.deepEqual(seen, ["GET /api/me"], "the request reached the mounted handler");
    } finally {
        await server.close();
    }
});
