/**
 * Sales Invoice PDFs use `SI-{No.}-{Customer} (MM-DD-YYYY).pdf`.
 * Service Invoices use `SR-{No.}-{Customer} (PMS {period}) (MM-DD-YYYY).{ext}`, without
 * the PMS part when the invoice is not PMS.
 * Other scans use `{DR|SI}-{MM}-{DD}-{YYYY}-{No.}-{Customer}.{ext}`.
 * Dependency-free so the rename script can load it too.
 */

export type ScannedCopyPrefix = "DR" | "SR" | "SI";

/** Reads a stored sheet date (`YYYY-MM-DD…` or `M/D/YYYY`) into zero-padded parts. */
export function scanDateParts(stored: string): { mm: string; dd: string; yyyy: string } | null {
  const value = String(stored ?? "").trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const [yyyy, month, day] = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3], us[1], us[2]] : [];
  if (!yyyy) return null;
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { mm: String(m).padStart(2, "0"), dd: String(d).padStart(2, "0"), yyyy };
}

/** Keeps the text as written; only characters that break file names become spaces. */
export function sanitizeFileNamePart(value: string): string {
  return String(value ?? "").replace(/[/\\:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
}

const EXTENSIONS: Record<string, string> = { pdf: ".pdf", jpg: ".jpg", jpeg: ".jpg", png: ".png", webp: ".webp" };
const MIME_EXTENSIONS: Record<string, string> = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };

export function scanExtension(fileName: string, mimeType?: string): string {
  const fromName = /\.([a-z0-9]+)$/i.exec(String(fileName ?? ""))?.[1]?.toLowerCase();
  return (fromName && EXTENSIONS[fromName]) || (mimeType && MIME_EXTENSIONS[mimeType]) || ".pdf";
}

/** Today's date in Manila (UTC+8, no DST) as `YYYY-MM-DD`. */
export function manilaIsoDate(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTH = "\\b(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEP(?:T(?:EMBER)?)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)\\b";
// After a month: an abbreviation's dot, a day or day range ("5", "1-31"), then the year.
const DAY = "(?:\\s*\\b\\d{1,2}(?:ST|ND|RD|TH)?(?:\\s*[-–]\\s*\\d{1,2}(?:ST|ND|RD|TH)?)?\\b)?";
const DATE = `${MONTH}\\.?${DAY}(?:\\s*,?\\s*\\b(20\\d{2})\\b)?`;
const FIRST = new RegExp(DATE, "g");
/** The next month of a range or list, read where the previous one ended. */
const NEXT = new RegExp(`\\s*(,\\s*(?:\\bAND\\b|&)?|\\bTO\\b|\\bAND\\b|&|-|–|/)\\s*${DATE}`, "y");

/** A month position is `year * 12 + month` (January = 0), so periods compare and wrap across years. */
const monthOf = (token: string) => MONTHS.indexOf(token.slice(0, 3));
const at = (month: number, year: string | number) => Number(year) * 12 + month;
const firstFrom = (month: number, start: number) => start + ((month - (start % 12) + 12) % 12);
const lastUntil = (month: number, end: number) => end - (((end % 12) - month + 12) % 12);

/** The year that puts `month` closest to `anchor`; a tie takes the earlier one. */
function closest(month: number, anchor: number): number {
  const year = Math.floor(anchor / 12);
  return [year - 1, year, year + 1]
    .map((candidate) => at(month, candidate))
    .reduce((best, next) => (Math.abs(next - anchor) < Math.abs(best - anchor) ? next : best));
}

type Named = { month: number; year?: string };

/** The months named together from `first` on, e.g. "OCTOBER, NOVEMBER AND DECEMBER 2026". */
function span(text: string, first: RegExpExecArray): Named[] {
  const months: Named[] = [{ month: monthOf(first[1]), year: first[2] }];
  NEXT.lastIndex = first.index + first[0].length;
  for (let next = NEXT.exec(text); next; next = NEXT.exec(text)) {
    const [, separator, token, year] = next;
    const previous = months[months.length - 1];
    // The verb "may" ("and may require parts") is followed by a word; only "to May" overrides that.
    if (token === "MAY" && !year && separator.trim() !== "TO" && /^\s+[A-Z]/.test(text.slice(NEXT.lastIndex))) break;
    // After a year, a bare comma only continues the list with the following month.
    if (separator.trim() === "," && previous.year && monthOf(token) !== (previous.month + 1) % 12) break;
    months.push({ month: monthOf(token), year });
  }
  return months;
}

/** First and last month a line bills. A range or list wins over a lone month earlier in the line. */
function linePeriod(text: string, anchor: number): [number, number] | null {
  let single: Named | undefined;
  for (const match of text.matchAll(FIRST)) {
    const months = span(text, match);
    if (months.length > 1) {
      const from = months[0];
      const to = months[months.length - 1];
      const start = from.year ? at(from.month, from.year) : to.year ? lastUntil(from.month, at(to.month, to.year)) : closest(from.month, anchor);
      return [start, to.year ? at(to.month, to.year) : firstFrom(to.month, start)];
    }
    // "may" is also an ordinary word ("parts may be replaced").
    if (match[1] === "MAY" && !match[2] && !/\b(OF|FOR|PMS)\s+$/.test(text.slice(0, match.index))) continue;
    single ??= months[0];
  }
  if (!single) return null;
  const month = single.year ? at(single.month, single.year) : closest(single.month, anchor);
  return [month, month];
}

/** The month or months a PMS invoice bills, from its first line naming one, else the invoice date's month. */
export function pmsPeriod(descriptions: readonly string[], date: { mm: string; yyyy: string }): { label: string; source: "line" | "invoice-date" } {
  const anchor = at(Number(date.mm) - 1, date.yyyy);
  let period: [number, number] | null = null;
  for (const line of descriptions) {
    period = linePeriod(String(line ?? "").toUpperCase(), anchor);
    if (period) break;
  }
  const [start, end] = period ?? [anchor, anchor];
  const name = (value: number) => MONTHS[value % 12];
  const year = (value: number) => Math.floor(value / 12);
  const label = start === end
    ? `${name(start)} ${year(start)}`
    : year(start) === year(end)
      ? `${name(start)}-${name(end)} ${year(end)}`
      : `${name(start)} ${year(start)}-${name(end)} ${year(end)}`;
  return { label, source: period ? "line" : "invoice-date" };
}

/** Builds the name; a record without a usable date is named with `today` (Manila) and flagged. */
export function scannedCopyFileName(input: {
  prefix: ScannedCopyPrefix;
  date: string;
  number: string;
  customer: string;
  extension: string;
  today?: string;
  /** Line descriptions of a PMS Service Invoice; leave out when the invoice is not PMS. */
  pmsLines?: readonly string[];
}): { name: string; usedToday: boolean; periodSource?: "line" | "invoice-date" } {
  const parts = scanDateParts(input.date);
  const date = parts ?? scanDateParts(input.today ?? manilaIsoDate())!;
  const formattedDate = `${date.mm}-${date.dd}-${date.yyyy}`;
  const number = sanitizeFileNamePart(input.number);
  const customer = sanitizeFileNamePart(input.customer);
  const pms = input.prefix === "SR" && input.pmsLines ? pmsPeriod(input.pmsLines, date) : undefined;
  const numberFirst = input.prefix === "SR" || (input.prefix === "SI" && input.extension === ".pdf");
  const base = numberFirst
    ? [[input.prefix, number, customer].filter(Boolean).join("-"), pms && `(PMS ${pms.label})`, `(${formattedDate})`].filter(Boolean).join(" ")
    : [input.prefix, formattedDate, number, customer].filter(Boolean).join("-");
  return { name: `${base}${input.extension}`, usedToday: !parts, ...(pms && { periodSource: pms.source }) };
}

export function driveFileIdFromLink(link: string): string | null {
  const value = String(link ?? "");
  if (!/^https:\/\/(drive|docs)\.google\.com\//i.test(value)) return null;
  return /\/d\/([a-zA-Z0-9_-]+)/.exec(value)?.[1] ?? /[?&]id=([a-zA-Z0-9_-]+)/.exec(value)?.[1] ?? null;
}
