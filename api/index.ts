// The single Vercel function: vercel.json rewrites every /api/* request here and the app routes it.
import {appFromEnv} from "../server/db.ts";

const app = appFromEnv();

export const GET = app;
export const POST = app;
