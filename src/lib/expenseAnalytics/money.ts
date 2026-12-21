/** Integer-centavo helpers. Receipt amounts are summed in centavos, never as floats. */

/** Parses a Sheets cell into centavos. Blank is 0; garbage or negative is null (excluded and counted). */
export function toCentavos(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  if (typeof value === "string") {
    const text = value.replace(/[,\s]/g, "");
    if (text === "") return 0;
    if (!/^-?\d*\.?\d+$|^-?\d+\.$/.test(text)) return null;
    value = Number(text);
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

const peso = new Intl.NumberFormat("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatPeso(centavos: number): string {
  return `₱${peso.format(centavos / 100)}`;
}
