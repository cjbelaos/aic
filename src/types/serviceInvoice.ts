import type { DiscountSettings } from "../lib/discounts.ts";
export type InvoicePaymentStatus = "unpaid" | "partial" | "full";
export interface InvoiceTrackingFields {
  serviceContext?: import("../lib/serviceInvoicePresentation").ServiceInvoiceContext;
  invoiceKind?: "service" | "sales";
  assignedPicUserId?: string;
  assignedPicName?: string;
  discountSettings?: DiscountSettings;
  discountAmount?: number;
  /** Withholding tax applied to this invoice. Absent on invoices saved before the option existed, which keep it. */
  withholdingApplied?: boolean;
  paymentStatus?: InvoicePaymentStatus;
  scannedFileLink?: string;
  scannedStatus?: "scanned" | "not_scanned";
  scanVerificationPending?: boolean;
  statusReason?: string;
  /** Accounting tracker copy state (ServiceInvoices col T metadata `trackerSync.status`). */
  trackerSyncStatus?: "synced" | "failed" | "needs_review";
}

export interface ServiceInvoiceItem {
  includedInPackage?: boolean;
  /** Render-only row; never persisted as an invoice charge. */
  notation?: boolean;
  salesOrderItemId?: string;
  discountSettings?: DiscountSettings;
  discountAmount?: number;
  productId?: string;
  productCategoryId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount?: number;
}

export interface CreateServiceInvoicePayload {
  assignedPicUserId?: string;
  billingMode?: "REGULAR" | "PMS_CONTRACT";
  manualCategories?: string[];
  discountSettings?: DiscountSettings;
  /** Apply withholding tax (2% service, 1% sales). Defaults to off for new invoices. */
  withholdingApplied?: boolean;
  /** Invoice number typed from the physical paper. Required, must be unique. */
  invoiceNo: string;
  date: string;
  /** Company ID of a Customer/Both company. */
  customerId: string;
  preparedBy: string;
  items: ServiceInvoiceItem[];
  status?: string; // "draft" for save-without-print, "created" default
  /** Contract ID that originated this SI (e.g., for PMS monthly fee). */
  contractId?: string;
  /** Linked Delivery Receipt number. */
  drNumber?: number | null;
  /** Service Invoices without a DR: the center (a company billed through the customer) where the work was done. */
  serviceLocationId?: string;
  /** Optional direct Sales Order link for services that do not have a DR. */
  salesOrderId?: string | null;
  /** Customer PO Number. A linked Delivery Receipt is the source of truth. */
  referenceMode?: "SALES_ORDER" | "TR_NUMBER";
  poNo?: string;
  /** Sales Order Number or legacy TR Number. A linked Delivery Receipt is the source of truth. */
  trNo?: string;
  /** @deprecated Legacy name of `assignedTechnicianUserId`; still accepted. */
  deliveredById?: string;
  /** @deprecated Legacy display-name snapshot; the server resolves the name. */
  deliveredByName?: string;
  /**
   * Service Technician: who performs the service (ServiceInvoices column M; the
   * display name in column N is server-resolved from the Users sheet). Required to
   * finalize. A linked DR's deliverer never overrides it on Service Invoices; on
   * Sales Invoices a linked DR's deliverer still wins.
   */
  assignedTechnicianUserId?: string;
}

export interface ServiceInvoiceResponse extends InvoiceTrackingFields {
  success: boolean;
  invoiceNo: string;
  date: string;
  companyName: string;
  address: string;
  tin: string;
  preparedBy: string;
  preparedByPosition?: string;
  items: ServiceInvoiceItem[];
  status: string;
  printUrl?: string;
  pdfBase64?: string;
  driveFileLink?: string;
  contractId?: string;
  drNumber?: number;
  salesOrderId?: string;
  referenceMode?: "SALES_ORDER" | "TR_NUMBER";
  poNo?: string;
  trNo?: string;
  /** @deprecated The assigned technician is `assignedTechnicianUserId` (column M). */
  deliveredById?: string;
  deliveredByName?: string;
  assignedTechnicianUserId?: string;
  assignedTechnicianName?: string;
  serviceReportId?: string;
  serviceReportStatus?: string;
  manualCompletionStatus?: "COMPLETED" | "REVERSED";
  manualCompletionDate?: string;
  manualCompletionTechnicianId?: string;
  manualCompletionTechnicianName?: string;
  manualCompletionNotes?: string;
  manualCompletionFulfillmentIds?: string[];
  trackerAssignmentOutcome?: "created" | "updated" | "unchanged" | "already_returned" | "unassigned";
  trackerAssignmentWarning?: string;
  replacesInvoiceNo?: string;
  replacementInvoiceNo?: string;
}

export interface ServiceInvoiceSummary extends InvoiceTrackingFields {
  billingMode?: "REGULAR" | "PMS_CONTRACT";
  manualCategories?: string[];
  categorySource?: "automatic" | "manual" | "uncategorized";
  /** Derived from the linked Sales Order, or PMS for a contract-only invoice. */
  category?: string;
  invoiceNo: string;
  date: string;
  customerId: string;
  companyName: string;
  preparedBy: string;
  createdAt: string;
  status: string;
  driveFileLink?: string;
  createdBy?: string;
  /** Full name of the `createdBy` user, resolved for the list. */
  createdByName?: string;
  updatedBy?: string;
  updatedByName?: string;
  updatedAt?: string;
  items: ServiceInvoiceItem[];
  contractId?: string;
  drNumber?: number;
  salesOrderId?: string;
  referenceMode?: "SALES_ORDER" | "TR_NUMBER";
  poNo?: string;
  trNo?: string;
  /** @deprecated The assigned technician is `assignedTechnicianUserId` (column M). */
  deliveredById?: string;
  deliveredByName?: string;
  assignedTechnicianUserId?: string;
  assignedTechnicianName?: string;
  serviceReportId?: string;
  serviceReportStatus?: string;
  manualCompletionStatus?: "COMPLETED" | "REVERSED";
  manualCompletionDate?: string;
  manualCompletionTechnicianId?: string;
  manualCompletionTechnicianName?: string;
  manualCompletionNotes?: string;
  manualCompletionFulfillmentIds?: string[];
  trackerAssignmentOutcome?: "created" | "updated" | "unchanged" | "already_returned" | "unassigned";
  trackerAssignmentWarning?: string;
  replacesInvoiceNo?: string;
  replacementInvoiceNo?: string;
}
