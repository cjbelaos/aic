import { manilaToday } from "@/lib/liquidation-returns";

export type DateRange = { from: string; to: string };
export type ComparisonMode = "PREVIOUS_PERIOD" | "PREVIOUS_YEAR" | "CUSTOM" | "NONE";
export type Preset = "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR";

const DAY = 86_400_000;
const utc = (s: string) => Date.parse(`${s}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const days = (r: DateRange) => Math.round((utc(r.to) - utc(r.from)) / DAY) + 1;
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based
const pad = (n: number) => String(n).padStart(2, "0");

/** Normalises a stored date or timestamp to a Manila calendar date. Zone-less timestamps are UTC. */
export function toManilaDate(value: string | undefined): string | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return Number.isNaN(utc(text)) ? null : text;
  const zoneless = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const date = new Date(zoneless ? `${zoneless[1]}T${zoneless[2].padStart(2, "0")}:${zoneless[3]}:${zoneless[4] ?? "00"}Z` : text);
  return Number.isNaN(date.getTime()) ? null : manilaToday(date);
}

export function resolvePreset(preset: Preset, today: string): DateRange {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  if (preset === "THIS_YEAR") return { from: `${y}-01-01`, to: `${y}-12-31` };
  const [ty, tm] = preset === "THIS_MONTH" ? [y, m] : m === 1 ? [y - 1, 12] : [y, m - 1];
  return { from: `${ty}-${pad(tm)}-01`, to: `${ty}-${pad(tm)}-${pad(monthEnd(ty, tm))}` };
}

/** Elapsed days for an ongoing period, capped later at the comparison period's end. */
function elapsed(current: DateRange, today: string): number {
  const end = current.to > today ? today : current.to;
  return Math.max(1, days({ from: current.from, to: end < current.from ? current.from : end }));
}

export function comparisonRange(
  current: DateRange,
  mode: ComparisonMode,
  today: string,
  custom?: DateRange,
): DateRange | null {
  if (mode === "NONE") return null;
  if (mode === "CUSTOM") return custom ?? null;
  const n = elapsed(current, today);
  const y = Number(current.from.slice(0, 4));
  const m = Number(current.from.slice(5, 7));
  const wholeMonth = current.from.endsWith("-01") &&
    current.from.slice(0, 7) === current.to.slice(0, 7) && Number(current.to.slice(8)) === monthEnd(y, m);
  let full: DateRange;
  if (mode === "PREVIOUS_YEAR") {
    const clamp = (s: string) => {
      const yy = Number(s.slice(0, 4)) - 1, mm = Number(s.slice(5, 7)), dd = Number(s.slice(8));
      return `${yy}-${pad(mm)}-${pad(Math.min(dd, monthEnd(yy, mm)))}`;
    };
    full = { from: clamp(current.from), to: clamp(current.to) };
  } else if (wholeMonth) {
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
    full = { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${pad(monthEnd(py, pm))}` };
  } else {
    const len = days(current);
    full = { from: iso(utc(current.from) - len * DAY), to: iso(utc(current.from) - DAY) };
  }
  const cappedTo = iso(Math.min(utc(full.to), utc(full.from) + (n - 1) * DAY));
  return { from: full.from, to: current.to > today ? cappedTo : full.to };
}
