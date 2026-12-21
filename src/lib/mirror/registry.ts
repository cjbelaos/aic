import { SHEET_COLUMNS } from "@/lib/db/sheetColumns.generated";

/**
 * Which tabs the Sheets mirror keeps in step with the database (plan 2026-12-18-sheets-mirror).
 * The list comes from SHEET_COLUMNS, so a table added to the schema map is mirrored automatically
 * and the capture test fails until it has its trigger.
 */
export type MirrorWorkbook = "database" | "clientDirectory" | "fti" | "newflow";

export interface MirrorTab {
  tab: string;
  /** Schema-qualified table, e.g. "aic.users". */
  table: string;
  /** Column that identifies a record: the tab's pk, or "id" when it has none. */
  keyColumn: string;
  workbook: MirrorWorkbook;
  /** Environment variable holding the workbook's spreadsheet ID. */
  spreadsheetEnv: string;
  /** 0-based sheet columns that hold formulas; the mirror never writes them. */
  protectedColumns: number[];
  /** Set when a change to this table also changes a tracker row: the queue and the column naming the document. */
  trackerQueue?: { queue: string; parentColumn: string };
}

/**
 * Tabs the mirror neither writes nor deletes: they stay on Sheets as they are today.
 * "Toll Matrix Table" is a positional grid (no per-record columns), is edited by hand and almost
 * never changes, so it is left on Sheets too (ledger ruling, Task 2).
 */
export const SKIPPED_TABS: readonly string[] = [
  "ScheduleCalendar",
  "ReceiptItems_Accounting",
  "DeliveryReceiptForm",
  "ServiceInvoiceForm",
  "PurchaseOrderForm",
  "Config",
  "Toll Matrix Table",
];

// Everything not listed here is in the Database workbook with no formula columns.
// Formula columns come from docs/superpowers/migration/06-mirror-inventory.md.
const OVERRIDES: Record<string, Partial<Pick<MirrorTab, "workbook" | "spreadsheetEnv" | "protectedColumns">>> = {
  MOA: { protectedColumns: [4] }, // column E "Status"
};

/** Tabs whose rows feed a tracker (the document is queued at save time by the trigger, even for a deleted child row). */
export const TRACKER_QUEUES = {
  serviceInvoices: "Tracker:ServiceInvoices",
  salesInvoices: "Tracker:SalesInvoices",
  salesOrders: "Tracker:SalesOrders",
  proformas: "Tracker:ProformaInvoices",
} as const;
const TRACKER_FEEDS: Record<string, { queue: string; parentColumn: string }> = {
  ServiceInvoices: { queue: TRACKER_QUEUES.serviceInvoices, parentColumn: "invoice_no" },
  ServiceInvoiceItems: { queue: TRACKER_QUEUES.serviceInvoices, parentColumn: "invoice_no" },
  SalesInvoices: { queue: TRACKER_QUEUES.salesInvoices, parentColumn: "invoice_no" },
  SalesInvoiceItems: { queue: TRACKER_QUEUES.salesInvoices, parentColumn: "invoice_no" },
  SalesOrders: { queue: TRACKER_QUEUES.salesOrders, parentColumn: "sales_order_id" },
  SalesOrderItems: { queue: TRACKER_QUEUES.salesOrders, parentColumn: "sales_order_id" },
  SalesOrderFulfillments: { queue: TRACKER_QUEUES.salesOrders, parentColumn: "sales_order_id" },
  SalesOrderDocuments: { queue: TRACKER_QUEUES.salesOrders, parentColumn: "sales_order_id" },
  SalesOrderDocumentLinks: { queue: TRACKER_QUEUES.salesOrders, parentColumn: "sales_order_id" },
  ProformaInvoices: { queue: TRACKER_QUEUES.proformas, parentColumn: "id" },
};

const WORKBOOK_ENV: Record<MirrorWorkbook, string> = {
  database: "GOOGLE_SHEET_ID_DATABASE",
  clientDirectory: "SERVICE_INVOICE_DIRECTORY_SPREADSHEET_ID",
  fti: "GOOGLE_SHEET_ID_FTI",
  newflow: "GOOGLE_SHEET_ID_NEWFLOW",
};

function build(tab: string): MirrorTab {
  const def = SHEET_COLUMNS[tab];
  const override = OVERRIDES[tab] ?? {};
  const workbook = override.workbook ?? "database";
  return {
    tab,
    table: def.table,
    keyColumn: def.pk ?? "id",
    workbook,
    spreadsheetEnv: override.spreadsheetEnv ?? WORKBOOK_ENV[workbook],
    protectedColumns: override.protectedColumns ?? [],
    ...(TRACKER_FEEDS[tab] ? { trackerQueue: TRACKER_FEEDS[tab] } : {}),
  };
}

export function mirrorTabs(): MirrorTab[] {
  return Object.keys(SHEET_COLUMNS).filter((tab) => !SKIPPED_TABS.includes(tab)).map(build);
}

export function mirrorTab(tab: string): MirrorTab {
  if (SKIPPED_TABS.includes(tab) || !SHEET_COLUMNS[tab]) throw new Error(`"${tab}" is not a mirrored tab.`);
  return build(tab);
}
