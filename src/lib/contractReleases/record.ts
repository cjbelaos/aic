import { appendContractReleases, generateReleaseId, getContractReleases } from "@/lib/contractReleaseSheets";
import { buildContractReleaseRows, releaseRowCount } from "@/lib/contractReleases/lines";
import { getPeriodInfo } from "@/lib/utils/contractRelease.utils";
import type { ContractItem } from "@/types/contract";
import type { ContractLine } from "@/types/deliveryReceipt";

/**
 * Appends a DR's release rows and reads them back, since a failed (or lost)
 * append must not look like success. Returns the rows now on the sheet for the
 * DR; retries once only when none landed. Call while holding the inventory lock
 * (ids from generateReleaseId stay unique).
 */
export async function recordContractReleases(input: {
  drNumber: number;
  lines: ContractLine[];
  contractItems: ContractItem[];
  date: string;
  releasedBy: string;
  remarks?: string;
  advanceDates?: Map<string, string>;
}): Promise<number> {
  const { drNumber } = input;
  const expected = releaseRowCount(input.lines);
  const countFor = async () => (await getContractReleases()).filter((r) => r.drNumber === drNumber && r.status !== "Deleted").length;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      // The last used id is re-read per attempt so a retry numbers its rows after anything written meanwhile.
      const nextId = await generateReleaseId();
      await appendContractReleases(buildContractReleaseRows({
        ...input,
        lastReleaseId: `REL-${Number.parseInt(nextId.slice(4), 10) - 1}`,
        periodOf: (frequency, date) => getPeriodInfo(new Date(date + "T00:00:00"), frequency as ContractItem["frequency"]),
      }));
    } catch (e) {
      console.error(`DR ${drNumber} contract release write failed (attempt ${attempt}):`, e);
    }
    try {
      const count = await countFor();
      if (count >= expected) return count;
      // Never write twice when some rows already landed: report instead.
      if (count > 0) {
        console.error(`DR ${drNumber} has ${count} of ${expected} contract release rows.`);
        return count;
      }
    } catch (e) {
      console.error(`DR ${drNumber} contract release read-back failed (attempt ${attempt}):`, e);
      return 0;
    }
  }
  console.error(`DR ${drNumber} saved but contract release rows were not recorded.`);
  return 0;
}

export const notCountedMessage = (drNumber: number) =>
  `DR #${drNumber} was saved, but it was not counted toward the agreement. Do not release it again; send DR #${drNumber} to an admin.`;
