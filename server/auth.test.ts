import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {withTestDb} from "./test-db.ts";
import {migrate} from "./migrate.ts";
import {authCookie, HOUR, login, makeApp, PASSPHRASE, req, T0} from "./test-http.ts";

let db: Awaited<ReturnType<typeof withTestDb>>;
before(async () => {
    db = await withTestDb();
    await migrate(db.pool);
});
after(async () => {
    await db?.drop();
});

test("TN1-S2 right passphrase sets a hardened cookie", async () => {
    const {app} = makeApp(db.pool);
    const res = await app(req("POST", "/api/login", {body: {passphrase: PASSPHRASE}}));
    assert.equal(res.status, 204);

    const raw = res.headers.getSetCookie().find((c) => c.trim().startsWith("timer_auth="));
    assert.ok(raw, "a timer_auth cookie is set");
    const attrs = raw.split(";").slice(1).map((a) => a.trim().toLowerCase());
    assert.ok(attrs.includes("httponly"), `HttpOnly in ${raw}`);
    assert.ok(attrs.includes("secure"), `Secure in ${raw}`);
    assert.ok(attrs.includes("samesite=strict"), `SameSite=Strict in ${raw}`);
    assert.ok(attrs.includes("path=/"), `Path=/ in ${raw}`);
    assert.ok(attrs.includes("max-age=2592000"), `Max-Age=2592000 (30 days, Q3) in ${raw}`);

    const me = await app(req("GET", "/api/me", {cookie: authCookie(res)}));
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), {ok: true});
});

test("TN1-S3 wrong passphrase is refused after a delay", async () => {
    for (const body of [{passphrase: "wrong horse battery staple"}, {}]) {
        const {app, delays} = makeApp(db.pool);
        const res = await app(req("POST", "/api/login", {body}));
        assert.equal(res.status, 401, `status for ${JSON.stringify(body)}`);
        assert.equal(authCookie(res), null, "no auth cookie is set");
        const waited = delays.reduce((a, b) => a + b, 0);
        assert.ok(waited >= 1000, `a delay of at least 1000 ms was requested, got ${JSON.stringify(delays)}`);
    }
});

test("TN1-S4 tampered, foreign and expired cookies are refused", async () => {
    let clock = T0;
    const {app} = makeApp(db.pool, {now: () => clock});
    const good = await login(app);
    assert.equal((await app(req("GET", "/api/me", {cookie: good}))).status, 200, "control: the fresh cookie works");

    const value = good.slice("timer_auth=".length);
    const dot = value.indexOf(".");
    const issued = value.slice(0, dot);
    const sig = value.slice(dot + 1);
    const tamperedIssued = `timer_auth=${Number(issued) + 1}.${sig}`;
    // Flip the first character: the last one of a base64 string can be padding bits only.
    const firstChar = sig[0] === "a" ? "b" : "a";
    const tamperedSig = `timer_auth=${issued}.${firstChar}${sig.slice(1)}`;

    const {app: foreignApp} = makeApp(db.pool, {now: () => clock, cookieSecret: "another-secret-fedcba9876543210"});
    const foreign = await login(foreignApp);

    const expect401 = async (cookie: string, label: string) => {
        const res = await app(req("GET", "/api/sessions", {cookie}));
        assert.equal(res.status, 401, label);
        assert.deepEqual(await res.json(), {error: "unauthenticated"}, label);
    };
    await expect401(tamperedIssued, "tampered issued-ms");
    await expect401(tamperedSig, "tampered signature");
    await expect401(foreign, "signed with another secret");

    clock = T0 + 30 * 24 * HOUR + 1; // past Max-Age (30 days)
    await expect401(good, "expired");
});
