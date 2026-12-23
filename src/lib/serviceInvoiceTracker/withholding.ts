/** Whether a customer withholds tax, judged from what they paid on the accounting tracker. Safe for client import. */
export type WithholdingHint =
  | { status: "withholds"; rate: 1 | 2; lastInvoiceNo: string }
  | { status: "full" | "mixed"; lastInvoiceNo: string };

const HEADERS: Record<number, string> = { 3: "Invoice No.", 4: "Customer Name", 9: "Total Amount", 12: "Net Amount", 13: "Paid Amount", 16: "Payment Date" };
const RECENT = 3;

/** The tracker spells some customers with extra spaces or missing periods. */
export const customerKey = (name: unknown) => String(name ?? "").toUpperCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Percent withheld, or undefined when the payment is a lump sum, a partial or otherwise unclear. */
function withheldRate(total: unknown, net: unknown, paid: unknown): 0 | 1 | 2 | undefined {
  if (typeof total !== "number" || typeof net !== "number" || typeof paid !== "number" || !(total > 0) || !(paid > 0)) return undefined;
  if (Math.abs(total - net) < 0.01) return undefined; // no EWT on this invoice
  const base = total / 1.12;
  const expected: [0 | 1 | 2, number][] = [[0, total], [1, total - base * 0.01], [2, total - base * 0.02], [2, total * 0.98]];
  const [rate, amount] = expected.reduce((best, next) => Math.abs(paid - next[1]) < Math.abs(paid - best[1]) ? next : best);
  return Math.abs(paid - amount) <= 1 ? rate : undefined;
}

/** Hints by customerKey. `rows` is the Service Invoice tab from A1, unformatted. Customers with no clear payment are absent. */
export function withholdingHints(rows: unknown[][]): Record<string, WithholdingHint> {
  if (Object.entries(HEADERS).some(([index, name]) => rows[0]?.[Number(index)] !== name)) throw new Error("Service Invoice tracker headers changed.");
  const payments = new Map<string, { invoiceNo: string; paidOn: number; rate: 0 | 1 | 2 }[]>();
  for (const row of rows.slice(1)) {
    const key = customerKey(row[4]);
    const rate = withheldRate(row[9], row[12], row[13]);
    if (!key || rate === undefined) continue;
    payments.set(key, [...(payments.get(key) ?? []), { invoiceNo: String(row[3] ?? ""), paidOn: Number(row[16]) || 0, rate }]);
  }
  return Object.fromEntries([...payments].map(([key, list]): [string, WithholdingHint] => {
    const recent = list.sort((a, b) => b.paidOn - a.paidOn || Number(b.invoiceNo) - Number(a.invoiceNo)).slice(0, RECENT);
    const { rate, invoiceNo: lastInvoiceNo } = recent[0];
    if (recent.some(payment => (payment.rate === 0) !== (rate === 0))) return [key, { status: "mixed", lastInvoiceNo }];
    return [key, rate === 0 ? { status: "full", lastInvoiceNo } : { status: "withholds", rate, lastInvoiceNo }];
  }));
}
