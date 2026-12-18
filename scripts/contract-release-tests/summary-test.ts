import assert from "node:assert/strict";
import { releaseSummary } from "../../src/lib/contractReleases/summary.ts";

const items = [
  { contractItemId: "I1", productName: "Salt", unit: "SK", owedNow: 28 },
  { contractItemId: "I2", productName: "Filter", unit: "PC", owedNow: 2 },
  { contractItemId: "I3", productName: "Cartridge", unit: "PC", owedNow: 0 },
];
const row = (contractItemId: string, quantity: number, unit: string, advance = 0) => ({ contractItemId, quantity, advance, unit });

// Everything owed goes out.
assert.deepEqual(releaseSummary(items, [row("I1", 28, "SK"), row("I2", 2, "PC")]), {
  releasing: [{ unit: "SK", qty: 28 }, { unit: "PC", qty: 2 }], remaining: [], skipped: [],
});
// A zeroed line and a removed line are both left off and still owed.
assert.deepEqual(releaseSummary(items, [row("I1", 0, "SK")]), {
  releasing: [], remaining: [{ unit: "SK", qty: 28 }, { unit: "PC", qty: 2 }], skipped: ["Salt", "Filter"],
});
// Partial, over-release with an advance, and an extra item (delivered, not counted).
assert.deepEqual(releaseSummary(items, [row("I1", 20, "SK"), row("I2", 5, "PC", 1), row("", 3, "PC")]), {
  releasing: [{ unit: "SK", qty: 20 }, { unit: "PC", qty: 9 }], remaining: [{ unit: "SK", qty: 8 }], skipped: [],
});
