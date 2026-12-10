import type {Scale, SessionSummary} from "../db/stats.ts";

const toDate = (date: string) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));

export const formatDate = (date: string, opts: Intl.DateTimeFormatOptions = {weekday: "short", month: "short", day: "numeric", year: "numeric"}) =>
    toDate(date).toLocaleDateString(undefined, opts);

export const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, {hour: "2-digit", minute: "2-digit"});

// Drill-down and log cells (spec § 5.5): a stopwatch run shows "Stopwatch" and elapsed minutes, no "/ planned".
export const kindLabel = (s: SessionSummary) => (s.mode === "stopwatch" ? "Stopwatch" : s.kind === "focus" ? "Focus" : "Break");
export const minutesLabel = (s: SessionSummary) => (s.planned_seconds === null
    ? `${Math.round(s.focused_ms / 60000)} min`
    : `${Math.round(s.focused_ms / 60000)} / ${Math.round(s.planned_seconds / 60)} min`);

export const hourLabel =(h: number) => `${String(h).padStart(2, "0")}:00`;

// "Thu, Nov 26, 2026" · "Nov 23 – Nov 29, 2026" · "November 2026" · "last 12 months"
export function periodLabel(scale: Scale, from: string, to: string, today: string) {
    switch (scale) {
        case "day": return formatDate(from);
        case "week": return `${formatDate(from, {month: "short", day: "numeric"})} – ${formatDate(to, {month: "short", day: "numeric", year: "numeric"})}`;
        case "month": return formatDate(from, {month: "long", year: "numeric"});
        case "year": return from <= today && today <= to ? "the last 12 months"
            : `${formatDate(from, {month: "short", year: "numeric"})} – ${formatDate(to, {month: "short", year: "numeric"})}`;
    }
}
