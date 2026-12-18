import { FrequencyType } from "./contract";

export interface ContractRelease {
  id: string; // REL-0001
  contractItemId: string; // CTI-0001
  contractId: string; // CTR-0001 (denormalized)
  periodYear: number; // 2026
  periodMonth: number; // 1 (1-12)
  periodQuarter: number; // 1 (1-4)
  frequency: FrequencyType; // "Monthly" | "Quarterly"
  releaseDate: string; // "2026-01-10"
  quantity: number; // 3
  releasedBy: string; // "john.doe"
  remarks?: string; // "Partial delivery"
  status: "Completed" | "Pending" | "Cancelled" | "Deleted";
  drNumber?: number; // Linked Delivery Receipt number (e.g., 3620)
}

export interface ContractPeriodSummary {
  periodId: string; // PER-CTI-0001-2026-01
  contractItemId: string; // CTI-0001
  contractId: string; // CTR-0001
  productCode: string; // SU-SALT50-0464
  periodYear: number; // 2026
  periodMonth: number; // 1
  periodQuarter: number; // 1
  frequency: FrequencyType; // "Monthly"
  entitledQty: number; // 7
  releasedQty: number; // 7
  releaseCount: number; // 3
  firstReleaseDate?: string; // "2026-01-05"
  lastReleaseDate?: string; // "2026-01-28"
  status: "Completed" | "Partial" | "Overdue" | "Pending";
  daysToComplete?: number; // 23
  periodStart: string; // "2026-01-01"
  periodEnd: string; // "2026-01-31"
}

export interface LedgerPeriod extends ContractPeriodSummary {
  shortfall: number;
}

export interface ItemLedger {
  contractItemId: string;
  contractId: string;
  productCode: string;
  productId: string;
  frequency: string;
  entitledQty: number;
  periods: LedgerPeriod[]; // oldest first
  owedNow: number; // sum of shortfall over all generated periods
  openPeriods: number; // periods with shortfall > 0
  oldestOpen: string; // "YYYY-MM" of oldest open period, "" if none
  extraQty: number;
  /** Starts of the next two periods after today; [] when none follows. */
  upcoming: string[];
  /** Already delivered in advance for upcoming[0]. */
  advancedQty: number;
}

export interface BacklogCustomer {
  companyId: string;
  companyName: string;
  owedQty: number; // all units added up; only for sorting
  owed: { unit: string; qty: number }[];
  overduePeriods: number;
  oldestOverdue: string; // "YYYY-MM", "" when nothing is overdue yet
  agreementCount: number; // agreements with something owed
}

export interface ItemLedgerView extends ItemLedger {
  productName: string;
  unit: string;
}

export interface AgreementLedger {
  contractId: string;
  /** The agreement's FOR client (Contracts column Q); "" when none. A release DR must carry it. */
  forCompanyId: string;
  agreementType: "Contract" | "PO" | "Continuous";
  poNumber: string;
  description: string;
  startDate: string;
  endDate: string;
  items: ItemLedgerView[];
}

export interface LinkedDr {
  drNumber: number;
  date: string;
  status: string;
  itemCount: number;
  contractId: string;
  driveFileLink?: string;
}

export interface CustomerLedger {
  companyId: string;
  companyName: string;
  agreements: AgreementLedger[];
  linkedDrs: LinkedDr[];
}
