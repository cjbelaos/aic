import type { Liquidation, ReceiptItem } from "@/types/liquidation";
import type { Miscellaneous } from "@/types/miscellaneous";
import type { FTIRequest } from "@/types/fti";
import type { Bucket } from "@/lib/expenseAnalytics/classify";
import type { DateRange } from "@/lib/expenseAnalytics/periods";

export type DateBasis = "RECEIPT" | "APPROVAL" | "CREATION";
export type SourceFilter = "ALL" | "FTI" | "OTHER";
export type RowStatus = "APPROVED" | "PENDING" | "REJECTED";
export type Scope = "ALL" | number[];

export interface ReportFilters {
  departmentIds: number[];
  range: DateRange;
  basis: DateBasis;
  source: SourceFilter;
  employeeIds?: string[];
  categories?: string[];
  search?: string;
}

export interface ReportUser {
  userId: string;
  fullName: string;
  departmentId: number;
  active: boolean;
}

export interface ReportInput {
  liquidations: Liquidation[];
  receipts: ReceiptItem[];
  misc: Miscellaneous[];
  users: ReportUser[];
  ftiRequests: FTIRequest[];
}

export interface ReceiptRow {
  receiptItemId: string;
  liquidationId: string;
  ownerId: string;
  ownerName: string;
  departmentId: number;
  date: string;
  approvalDate: string | null;
  creationDate: string | null;
  status: RowStatus;
  source: "FTI" | "OTHER";
  controlNo: string;
  description: string;
  category: string;
  /** Miscellaneous description for the code; falls back to the code when it has none. */
  categoryLabel: string;
  bucket: Bucket;
  unclassified: boolean;
  centavos: number;
  imageUrl: string;
  references: string[];
}

export interface DataQuality {
  unresolvedOwners: number;
  badAmounts: number;
}

export interface GroupNode {
  key: string;
  label: string;
  centavos: number;
  receiptCount: number;
  children: GroupNode[];
  receipts?: ReceiptRow[];
}

export type GroupBy = "EMPLOYEE" | "CATEGORY" | "MONTH" | "FTI";
