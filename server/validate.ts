// Input validation for the API. Every failure is an HttpError(400) so bad input never becomes a 500.

export class HttpError extends Error {
    status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

export const bad = (message: string) => new HttpError(400, message);

export type Obj = Record<string, unknown>;

export async function readJson(request: Request): Promise<Obj> {
    let body: unknown;
    try {
        body = await request.json();
    } catch {
        throw bad("malformed JSON body");
    }
    if (!isObj(body)) throw bad("the body must be a JSON object");
    return body;
}

export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export function int(v: unknown, name: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) {
        throw bad(`${name} must be an integer between ${min} and ${max}`);
    }
    return v;
}

export function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[]): T {
    if (!allowed.includes(v as T)) throw bad(`${name} must be one of ${allowed.join(", ")}`);
    return v as T;
}

export const TAG_MAX_LENGTH = 40;

export function tag(v: unknown): string | null {
    if (v === null || v === undefined) return null;
    if (typeof v !== "string") throw bad("tag must be a string or null");
    const t = v.trim();
    if (t.length > TAG_MAX_LENGTH) throw bad(`tag must be at most ${TAG_MAX_LENGTH} characters`);
    return t === "" ? null : t;
}

export function date(v: unknown, name: string): string {
    const t = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN;
    // The round trip rejects dates like 2026-02-30 that parse by rolling over.
    if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v) throw bad(`${name} must be a YYYY-MM-DD date`);
    return v as string;
}

export const KINDS = ["focus", "break"] as const;
export const MODES = ["timer", "stopwatch"] as const;
export type Kind = (typeof KINDS)[number];
export type Mode = (typeof MODES)[number];

// planned_seconds is NULL exactly for the stopwatch, and the stopwatch is always focus (epic § 5.2).
export function plan(kind: Kind, mode: Mode, planned: unknown): number | null {
    if (mode === "timer") return int(planned, "plannedSeconds", 1, 2_147_483_647);
    if (planned !== null && planned !== undefined) throw bad("a stopwatch has no planned length");
    if (kind !== "focus") throw bad("a stopwatch is always focus");
    return null;
}

export interface StartInput {
    kind: Kind;
    mode: Mode;
    plannedSeconds: number | null;
    tag: string | null;
    now: number;
    localDate: string;
    localHour: number;
    localWeekday: number;
}

export function parseStart(body: Obj): StartInput {
    const kind = oneOf(body.kind, "kind", KINDS);
    const mode = body.mode === undefined ? "timer" : oneOf(body.mode, "mode", MODES);
    return {
        kind,
        mode,
        plannedSeconds: plan(kind, mode, body.plannedSeconds),
        tag: tag(body.tag),
        now: int(body.now, "now"),
        localDate: date(body.localDate, "localDate"),
        localHour: int(body.localHour, "localHour", 0, 23),
        localWeekday: int(body.localWeekday, "localWeekday", 1, 7),
    };
}
