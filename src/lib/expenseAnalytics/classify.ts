export type Bucket = "GAS" | "TOLL" | "MISC";

/**
 * Receipt category is the Miscellaneous code. Fuel/toll matching mirrors the print
 * document's FTI comparison (liquidation-print-document.tsx) so both agree.
 */
export function classifyReceipt(
  code: string,
  misc: ReadonlyMap<string, string>,
): { bucket: Bucket; miscCode: string; unclassified: boolean } {
  const lower = code.toLowerCase();
  const desc = (misc.get(code) || code).toLowerCase();
  if (lower === "fuel" || desc.includes("fuel") || desc.includes("gasoline")) {
    return { bucket: "GAS", miscCode: code, unclassified: false };
  }
  if (lower === "rfid" || lower.includes("toll") || desc.includes("rfid") || desc.includes("toll")) {
    return { bucket: "TOLL", miscCode: code, unclassified: false };
  }
  return { bucket: "MISC", miscCode: code, unclassified: !misc.has(code) };
}
