"use client";
import { DatePickerInput, parseDateValue, MonthPickerInput } from "@/components/ui/date-picker";
import { InvoiceDiscountEditor } from "@/components/invoice-discount-editor";
import { InvoiceItemsTally } from "@/components/invoice-items-tally";
import { defaultDiscount } from "@/lib/discounts";
import { invoiceItemsDiffer, invoiceItemsForDelivery, printOverflowMessage, salesOrderInvoiceItems } from "@/lib/serviceInvoicePresentation";
import { printedLineCount } from "@/components/service-invoice-print-document";
import { invoiceTotals } from "@/lib/serviceInvoiceDiscounts";
import { customerKey, type WithholdingHint } from "@/lib/serviceInvoiceTracker/withholding";
import { SERVICE_INVOICE_PROFILE, type BatchInvoiceInfo } from "@/lib/scannedInvoiceBatch";

import { InvoiceReferenceTypeSelector } from "@/components/delivery-release-reference-field";
import { isNoChargeDelivery, type InvoiceReferenceMode } from "@/lib/deliveryReference";
import type { DeliveryReceiptSummary } from "@/types/deliveryReceipt";

/** Linked DR choices. No-charge DRs (warranty, gift, sample) are never billed. */
function billableDrOptions(drs: DeliveryReceiptSummary[]): { value: string; label: string }[] {
  return drs
    .filter((d) => !isNoChargeDelivery(d))
    .map((d) => ({ value: String(d.drNumber), label: `DR #${d.drNumber} — ${d.companyName} (${d.date})` }));
}

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ColumnDef } from "@tanstack/react-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { InvoiceCategoryPicker } from "@/components/invoice-category-picker";
import ServiceInvoiceReporting from "@/components/service-invoice-reporting";
import ServiceInvoiceTrackerSync from "@/components/service-invoice-tracker-sync";
import {
  buildServiceInvoiceSummaryReport,
  reportRange,
} from "@/lib/serviceInvoiceSummary";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { PAYMENT_LABELS } from "@/lib/serviceInvoiceTracking";
import {
  MANUAL_INVOICE_CATEGORIES,
  SALES_INVOICE_CATEGORIES,
  matchesInvoiceFilters,
  UNASSIGNED_TECHNICIAN,
} from "@/lib/serviceInvoiceFilters";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { ScanStatus } from "@/components/scan-status";
import { manilaToday } from "@/lib/contractStatus";
import { EntityTable } from "@/components/ui/entity-table";
import { ExplainedBadge, FieldError, FormSection, LoadFailure } from "@/components/register-parts";
import { Checkbox } from "@/components/ui/checkbox";
import { DocumentRegisterHeader } from "@/components/document-register-header";
import { SuccessDialog } from "@/components/ui/success-dialog";
import { PageFrame } from "@/components/layout/page-frame";
import { cn } from "@/lib/utils";
import { shortcutAction } from "@/lib/shortcuts";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Plus,
  SlidersHorizontal,
  ChevronDown,
  Trash2,
  Loader2,
  Eye,
  Pencil,
  ExternalLink,
  Upload,
  FileText,
  CheckCircle2,
  RotateCcw,
  MoreHorizontal,
  X,
  Check,
  FileStack,
  FilePlus,
  Ban,
} from "lucide-react";
import { toast } from "sonner";
import { useCanUploadScans } from "@/hooks/use-can-upload-scans";
import { BulkScanUploadDialog } from "@/components/bulk-scan-upload-dialog";

import companyService from "@/lib/services/company.service";
import { reuseFor } from "@/lib/reuseFor";
import { isAdvancePmsItem, pmsContractForDelivery, pmsInvoiceItem, type InvoiceBillingMode } from "@/lib/serviceInvoiceBilling";
import { pmsCycleAnchor } from "@/lib/contractBillingPeriod";
import { effectiveContractStatus } from "@/lib/contractStatus";
import type { ContractRelease } from "@/types/contract-release";
import type { Contract } from "@/types/contract";
import contractService from "@/lib/services/contract.service";
import deliveryService from "@/lib/services/delivery.service";
import userService from "@/lib/services/user.service";
import { createInvoiceService } from "@/lib/services/service-invoice.service";
import serviceReportService from "@/lib/services/service-report.service";
import salesOrderService, {
  type OrderRowView,
} from "@/lib/services/sales-order.service";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { REPORT_TYPE_LABELS } from "@/lib/serviceReports/labels";
import type { ServiceReportType } from "@/types/serviceReport";
import { ServiceInvoicePreviewModal } from "@/components/service-invoice-preview-modal";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { statusTone } from "@/lib/statusTone";
import { suggestNextInvoiceNo } from "@/lib/nextInvoiceNo";
import {
  ServiceInvoiceResponse,
  ServiceInvoiceSummary,
} from "@/types/serviceInvoice";

interface LineItem {
  includedInPackage?: boolean;
  salesOrderItemId?: string;
  productId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
}

const EMPTY_LINE_ITEM: LineItem = {
  description: "",
  quantity: 1,
  unitPrice: 0,
};

const ITEM_GRID = "sm:grid-cols-[minmax(12rem,1fr)_6rem_7rem_7rem_2.25rem]";

/** Line-item rows shared by Create and Edit. Rows stack as cards on phones. */
function InvoiceItemRows({ items, showPackage, showErrors, onUpdate, onRemove }: {
  items: LineItem[];
  showPackage: boolean;
  showErrors?: boolean;
  onUpdate: (index: number, field: keyof LineItem, value: string | number | boolean) => void;
  onRemove: (index: number) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="space-y-2">
      <div className={`hidden gap-2 px-1 text-sm font-medium text-muted-foreground sm:grid ${ITEM_GRID}`}>
        <div>Item / Description</div>
        <div>Qty</div>
        <div>Unit Price</div>
        <div className="text-right">Amount</div>
        <div />
      </div>
      {items.map((item, idx) => {
        const badQty = !!showErrors && !(Number(item.quantity) > 0);
        return (
          <div key={idx} className={`grid grid-cols-2 gap-2 rounded-md border p-3 sm:items-start sm:rounded-none sm:border-0 sm:p-0 ${ITEM_GRID}`}>
            <div className="col-span-2 space-y-1 sm:col-span-1">
              <Label className="sm:sr-only" htmlFor={`item-desc-${idx}`}>Item / Description</Label>
              <Input
                id={`item-desc-${idx}`}
                className="uppercase"
                value={item.description}
                placeholder="Description (saved in capitals)"
                onChange={(e) => onUpdate(idx, "description", e.target.value.toUpperCase())}
              />
              {showPackage && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={!!item.includedInPackage} onChange={(e) => onUpdate(idx, "includedInPackage", e.target.checked)} />
                  Included in package
                </label>
              )}
            </div>
            <div className="space-y-1">
              <Label className="sm:sr-only" htmlFor={`item-qty-${idx}`}>Qty</Label>
              <Input
                id={`item-qty-${idx}`}
                type="number"
                min="1"
                aria-invalid={badQty || undefined}
                value={item.quantity}
                onChange={(e) => onUpdate(idx, "quantity", parseFloat(e.target.value) || 0)}
              />
            </div>
            <div className="space-y-1">
              <Label className="sm:sr-only" htmlFor={`item-price-${idx}`}>Unit Price</Label>
              <Input
                id={`item-price-${idx}`}
                type="number"
                min="0"
                step="0.01"
                disabled={item.includedInPackage}
                value={item.includedInPackage ? "" : item.unitPrice}
                onChange={(e) => onUpdate(idx, "unitPrice", parseFloat(e.target.value) || 0)}
              />
            </div>
            <div className="flex items-center justify-between gap-2 sm:block sm:pt-2 sm:text-right">
              <span className="text-sm text-muted-foreground sm:hidden">Amount</span>
              <span className="text-sm tabular-nums text-muted-foreground">
                {item.includedInPackage ? "" : (item.quantity * item.unitPrice).toLocaleString("en-PH", { style: "currency", currency: "PHP" })}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="col-span-2 justify-self-end text-destructive sm:col-span-1"
              aria-label={`Remove item ${idx + 1}`}
              onClick={() => onRemove(idx)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}

/** Quarter labels for a quarterly PMS invoice: the invoice date's quarter and the next (advance). */
function pmsQuarterLabels(date: string, contract: Contract | undefined): { current: string; advance: string } | undefined {
  if (!contract || contract.serviceFeeFrequency !== "Quarterly") return undefined;
  try {
    const label = (advance: boolean) => pmsInvoiceItem(date, 0, "Quarterly", pmsCycleAnchor(contract), advance).description.replace(/^PMS FOR THE QUARTER OF /, "");
    return { current: label(false), advance: label(true) };
  } catch { return undefined; }
}

function InvoiceBillingFields({ invoiceKind = "service", mode, contractId, customerId, contracts, categories, automatic, onModeChange, onContractChange, onCategoriesChange, date, pmsItem, onAdvanceChange }: {
  invoiceKind?: "service" | "sales";
  mode: InvoiceBillingMode; contractId: string; customerId: string; contracts: Contract[];
  categories: string[]; automatic: boolean;
  onModeChange: (mode: InvoiceBillingMode) => void;
  onContractChange: (id: string) => void;
  onCategoriesChange: (categories: string[]) => void;
  /** Invoice date and current PMS line, for the quarterly billing-period choice. */
  date: string; pmsItem?: { description: string };
  onAdvanceChange: (advance: boolean) => void;
}) {
  const options = contracts.filter(c => c.companyId === customerId && ((effectiveContractStatus(c) === "Active" && (c.monthlyServiceFee ?? 0) > 0) || c.id === contractId));
  const selectedContract = contracts.find(c => c.id === contractId);
  const quarters = mode === "PMS_CONTRACT" ? pmsQuarterLabels(date, selectedContract) : undefined;
  const advance = !!selectedContract && isAdvancePmsItem(pmsItem, date, selectedContract);
  return <div className="grid grid-cols-1 items-start gap-4 rounded-md border p-4 md:grid-cols-2">
    <div className="min-w-0 space-y-1.5">
    <Label>Billing type</Label>
    <Select value={mode} onValueChange={value => onModeChange(value as InvoiceBillingMode)}>
      <SelectTrigger className="w-full" aria-label="Billing type"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="REGULAR">Regular invoice</SelectItem>
        {invoiceKind === "service" && <SelectItem value="PMS_CONTRACT">PMS (preventive maintenance) contract billing</SelectItem>}
      </SelectContent>
    </Select>
    <p className="text-sm text-muted-foreground">Changing the billing type clears the items and any linked DR or Sales Order.</p>
    </div>
    <div className="min-w-0 space-y-1.5">
    {mode === "PMS_CONTRACT" ? <>
      <Label>PMS contract *</Label>
      <SearchableSelect value={contractId} onValueChange={onContractChange} disabled={!customerId} options={options.map(c => ({ value: c.id, label: `${c.id}${c.description ? ` — ${c.description}` : ""} — ₱${Number(c.monthlyServiceFee).toLocaleString("en-PH")} / ${c.serviceFeeFrequency === "Quarterly" ? "quarter" : "month"}` }))} placeholder="Select PMS contract" />
      {contractId && <Button type="button" variant="ghost" size="sm" className="h-8 px-1 text-sm" onClick={() => onContractChange("")}>Clear contract</Button>}
      {!options.length && <p className="text-sm text-muted-foreground">No active contract with a service fee is available for this customer.</p>}
      {quarters && <div className="space-y-1.5 pt-1">
        <Label>Billing period</Label>
        <Select value={advance ? "advance" : "current"} onValueChange={value => onAdvanceChange(value === "advance")}>
          <SelectTrigger className="w-full" aria-label="Billing period"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="current">This quarter: {quarters.current}</SelectItem>
            <SelectItem value="advance">Advance PMS, next quarter: {quarters.advance}</SelectItem>
          </SelectContent>
        </Select>
      </div>}
      <p className="text-sm text-muted-foreground">Contract charge only. Bill additional services and parts separately.</p>
    </> : automatic && invoiceKind === "service" ? <><Label>Invoice category</Label><p className="text-sm text-muted-foreground">Category follows the linked Sales Order.</p></> : <>
      <InvoiceCategoryPicker categories={invoiceKind === "sales" ? SALES_INVOICE_CATEGORIES : MANUAL_INVOICE_CATEGORIES} values={categories} onChange={values => {
        if (values.includes("PMS") && values.length > 1) {
          const pmsPicked = values.at(-1) === "PMS";
          toast.info(pmsPicked ? "PMS is billed on its own, so the other categories were cleared." : "PMS can't be combined with other categories, so PMS was removed.");
          onCategoriesChange(pmsPicked ? ["PMS"] : values.filter(value => value !== "PMS"));
        } else onCategoriesChange(values);
      }} />
      <p className="text-sm text-muted-foreground">{invoiceKind === "sales" ? "Select one or more categories (required)." : "Select one or more. Bill non-contract PMS separately from other categories."}</p>
    </>}
    </div>
  </div>;
}

/** Each payment update is several Sheets requests against a shared per-minute quota. */
const BULK_PAY_LIMIT = 20;

export default function ServiceInvoicesClient({
  isAdmin, viewOnly, invoiceKind = "service",
}: {
  isAdmin: boolean; viewOnly: boolean; invoiceKind?: "service" | "sales";
}) {
  // Export and Summary are read-only, so the view-only role gets them too.
  const canReport = isAdmin || viewOnly;
  const isSales = invoiceKind === "sales";
  const invoiceLabel = isSales ? "Sales Invoice" : "Service Invoice";
  const invoicePath = `/dashboard/${invoiceKind}-invoices`;
  const serviceInvoiceService = useMemo(() => createInvoiceService(invoiceKind), [invoiceKind]);
  const categoryChoices = isSales ? SALES_INVOICE_CATEGORIES : MANUAL_INVOICE_CATEGORIES;
  const [loadedOrderItemsId, setLoadedOrderItemsId] = useState("");
  const [loadedEditOrderItemsId, setLoadedEditOrderItemsId] = useState("");
  const [orderItemsError, setOrderItemsError] = useState("");
  const [assignedPicUserId, setAssignedPicUserId] = useState("");
  const [editAssignedPicUserId, setEditAssignedPicUserId] = useState("");
  const router = useRouter();
  const searchParams = useSearchParams();
  const viewDrRaw = searchParams.get("viewDR");
  const activeTab =
    canReport && searchParams.get("tab") === "summary" ? "summary" : "invoices";
  const changeTab = (tab: string) => {
    const query = new URLSearchParams(searchParams.toString());
    if (tab === "summary") query.set("tab", tab);
    else query.delete("tab");
    router.replace(
      `${invoicePath}${query.size ? `?${query}` : ""}`,
      { scroll: false },
    );
  };

  /* List state */
  const [invoices, setInvoices] = useState<ServiceInvoiceSummary[]>([]);
  const [loading, setLoading] = useState(true);
  /** Service Report type per report id (best effort; never blocks the list). */
  const [reportTypeByReportId, setReportTypeByReportId] = useState<
    Record<string, ServiceReportType>
  >({});

  const reportTypeLabelFor = useCallback(
    (reportId?: string): string => {
      if (!reportId) return "";
      const type = reportTypeByReportId[reportId];
      return type ? ` (${REPORT_TYPE_LABELS[type]})` : "";
    },
    [reportTypeByReportId],
  );

  useEffect(() => {
    if (viewOnly) return;
    void serviceReportService
      .list()
      .then((result) => {
        const map: Record<string, ServiceReportType> = {};
        for (const row of result.rows ?? [])
          map[row.report.serviceReportId] = row.report.reportType;
        setReportTypeByReportId(map);
      })
      .catch(() => {});
  }, [viewOnly]);

  /* Reference data (customers only) */
  const [companies, setCompanies] = useState<any[]>([]);

  /* Create modal state */
  const [modalOpen, setModalOpen] = useState(false);
  const [createdMessage, setCreatedMessage] = useState("");
  const [createStep, setCreateStep] = useState<1 | 2 | 3>(1);
  const createScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { createScrollRef.current?.scrollTo({ top: 0 }); }, [createStep]);
  const [createdTitle, setCreatedTitle] = useState("Congratulations");
  const [highlightNo, setHighlightNo] = useState("");
  useEffect(() => {
    if (!highlightNo || createdMessage) return;
    const timer = window.setTimeout(() => setHighlightNo(""), 8000);
    return () => window.clearTimeout(timer);
  }, [highlightNo, createdMessage]);
  /** Inline errors appear after a failed save and clear themselves as fields are fixed. */
  const [showErrors, setShowErrors] = useState<"draft" | "final" | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [pendingCustomer, setPendingCustomer] = useState<string | null>(null);
  const [editPendingCustomer, setEditPendingCustomer] = useState<string | null>(null);
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [refDetailsOpen, setRefDetailsOpen] = useState(false);
  const [replaceConfirm, setReplaceConfirm] = useState<{ title?: string; message: string; keepLabel?: string; confirmLabel?: string; run: () => void | Promise<void> } | null>(null);
  const [voidTarget, setVoidTarget] = useState<ServiceInvoiceSummary | null>(null);
  const [quickVoidReason, setQuickVoidReason] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [endTarget, setEndTarget] = useState<ServiceInvoiceSummary | null>(null);
  /** Lookup load failures, with a counter that re-runs the loaders on Retry. */
  const [preparedByFailed, setPreparedByFailed] = useState(false);
  const [drOptionsFailed, setDrOptionsFailed] = useState(false);
  const [soOptionsFailed, setSoOptionsFailed] = useState(false);
  const [optionsReload, setOptionsReload] = useState(0);
  const [companiesFailed, setCompaniesFailed] = useState(false);
  /** The invoice being prepared from a DR: the form is open but not yet filled in. */
  const [prefillState, setPrefillState] = useState<"idle" | "loading" | "failed">("idle");
  const prefillKey = isSales ? "salesInvoicePrefill" : "siPrefill";
  // The effects below all need the same lists; each is fetched once and shared.
  // A failed fetch rejects, so it is never mistaken for an empty list.
  const [lists] = useState(() => ({
    drs: reuseFor(() => deliveryService.getAll({ throwOnError: true }), 10_000),
    companies: reuseFor(() => companyService.getAll({ throwOnError: true }), 10_000),
    contracts: reuseFor(() => contractService.getAll(), 10_000),
    releases: reuseFor(async (): Promise<ContractRelease[]> => {
      const response = await fetch("/api/contract-releases");
      if (!response.ok) throw new Error("Failed to load contract releases.");
      return response.json();
    }, 10_000),
  }));
  /** Each DR's signed-scan link (empty when unscanned) and Sales Order, for the references shown under the customer. */
  const [drRefs, setDrRefs] = useState<ReadonlyMap<number, { scan: string; salesOrderId?: string; salesOrderNo?: string }>>(() => new Map());
  useEffect(() => {
    let cancelled = false;
    lists.drs.get().then((drs) => {
      if (!cancelled) setDrRefs(new Map(drs.map((dr) => [dr.drNumber, { scan: dr.scannedFileLink ?? "", salesOrderId: dr.salesOrderId, salesOrderNo: dr.salesOrderNo }])));
    }).catch(() => { /* The DR number still shows; only its scan state and Sales Order are unknown. */ });
    return () => { cancelled = true; };
  }, [lists, invoices]);
  /** Edit dialog: inline errors after a failed save, plus a discard guard. */
  const [editShowErrors, setEditShowErrors] = useState(false);
  const [editDiscardOpen, setEditDiscardOpen] = useState(false);
  const editBaseline = useRef("");
  const editBaselineStage = useRef(0);
  const [invoiceNo, setInvoiceNo] = useState("");
  /** The next number after the highest saved one. Offered as a button, never filled in. */
  const [suggestedInvoiceNo, setSuggestedInvoiceNo] = useState("");
  const [listFailed, setListFailed] = useState(false);
  const createBaseline = useRef("");
  const createBaselineStage = useRef(0);
  const [selectedCustomer, setSelectedCustomer] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(
    new Date().toISOString().split("T")[0],
  );
  const [preparedBy, setPreparedBy] = useState("");
  const [discountSettings, setDiscountSettings] = useState(defaultDiscount());
  const [editDiscountSettings, setEditDiscountSettings] =
    useState(defaultDiscount());
  /** The user's own choice. On Service Invoices it counts only for the customer it was made for. */
  const [withholdingChoice, setWithholdingChoice] = useState<{ customerId: string; applied: boolean } | null>(null);
  /** Payment history by customer: null while loading. */
  const [withholdingHints, setWithholdingHints] = useState<Record<string, WithholdingHint> | "failed" | null>(null);
  const [editWithholdingApplied, setEditWithholdingApplied] = useState(false);
  const [editDrLoading, setEditDrLoading] = useState(false);
  const [editServiceBranch, setEditServiceBranch] = useState<{ companyId: string; companyName: string } | null>(null);
  const [editBillingCustomer, setEditBillingCustomer] = useState("");
  const [drLoading, setDrLoading] = useState(false);
  const [drLoadError, setDrLoadError] = useState("");
  const [serviceBranch, setServiceBranch] = useState<{ companyId: string; companyName: string } | null>(null);
  const loadedDr = useRef("");
  const [lineItems, setLineItems] = useState<LineItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [printing, setPrinting] = useState(false);

  const [referenceMode, setReferenceMode] =
    useState<InvoiceReferenceMode | null>(null);
  const [editReferenceMode, setEditReferenceMode] =
    useState<InvoiceReferenceMode>("SALES_ORDER");

  /* Linked DR */
  const [linkedDrNumber, setLinkedDrNumber] = useState("");
  const [linkedSalesOrderId, setLinkedSalesOrderId] = useState("");
  const [selectedContractId, setSelectedContractId] = useState("");
  /** Service Invoice with no DR: the center the work was done at, billed through the customer. */
  const [serviceLocationId, setServiceLocationId] = useState("");
  const [billingMode, setBillingMode] = useState<InvoiceBillingMode>("REGULAR");
  const [createCategories, setCreateCategories] = useState<string[]>([]);
  const [drCustomers, setDrCustomers] = useState<Record<string, string>>({});
  const [drSalesOrders, setDrSalesOrders] = useState<Record<string, string>>({});
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [editBillingMode, setEditBillingMode] = useState<InvoiceBillingMode>("REGULAR");
  const [editContractId, setEditContractId] = useState("");
  const [drOptions, setDrOptions] = useState<
    { value: string; label: string }[]
  >([]);
  const [salesOrderOptions, setSalesOrderOptions] = useState<
    { value: string; label: string }[]
  >([]);
  const [salesOrdersById, setSalesOrdersById] = useState<
    Record<string, OrderRowView["order"]>
  >({});
  /* Assigned technician (ServiceInvoices M/N). Inherited from a linked DR. */
  const [technicianId, setTechnicianId] = useState("");
  const [technicianName, setTechnicianName] = useState("");
  const [drDeliveredByName, setDrDeliveredByName] = useState("");
  const [poNo, setPoNo] = useState("");
  const [trNo, setTrNo] = useState("");
  const [deliveryUsers, setDeliveryUsers] = useState<
    { value: string; label: string }[]
  >([]);
  const [deliveryUsersLoading, setDeliveryUsersLoading] = useState(true);
  const [deliveryUsersError, setDeliveryUsersError] = useState("");
  const retryLoads = () => {
    Object.values(lists).forEach((list) => list.clear());
    setDeliveryUsersError("");
    setDeliveryUsersLoading(true);
    setOptionsReload((n) => n + 1);
  };

  /* Invoice details modal */
  const [viewSi, setViewSi] = useState<ServiceInvoiceResponse | null>(null);
  const [previewTab, setPreviewTab] = useState<"details" | "print">("details");
  const [previewing, setPreviewing] = useState<string | null>(null);

  /* Edit modal state */
  const [editTarget, setEditTarget] = useState<ServiceInvoiceSummary | null>(
    null,
  );
  const [editDate, setEditDate] = useState("");
  const [editStatus, setEditStatus] = useState("created");
  const [editManualCategories, setEditManualCategories] = useState<string[]>(
    [],
  );
  const [categoryTarget, setCategoryTarget] =
    useState<ServiceInvoiceSummary | null>(null);
  const [manualCategories, setManualCategories] = useState<string[]>([]);
  const [savingCategory, setSavingCategory] = useState(false);
  const [editInvoiceNo, setEditInvoiceNo] = useState("");
  const [paymentTarget, setPaymentTarget] =
    useState<ServiceInvoiceSummary | null>(null);
  const [paymentValue, setPaymentValue] = useState("unpaid");
  const [savingPayment, setSavingPayment] = useState(false);
  const [cancelTarget, setCancelTarget] =
    useState<ServiceInvoiceSummary | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const [correctingInvoiceNo, setCorrectingInvoiceNo] = useState<string | null>(
    null,
  );
  const [editLineItems, setEditLineItems] = useState<LineItem[]>([]);
  // Current SO / DR lines for a draft corrected copy, to flag items copied from a since-changed order.
  const [correctedCopySource, setCorrectedCopySource] = useState<{ label: string; items: LineItem[] } | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editDrNumber, setEditDrNumber] = useState("");
  const [editSalesOrderId, setEditSalesOrderId] = useState("");
  const [editTechnicianId, setEditTechnicianId] = useState("");
  const [editTechnicianName, setEditTechnicianName] = useState("");
  const [editDrDeliveredByName, setEditDrDeliveredByName] = useState("");
  const [editPoNo, setEditPoNo] = useState("");
  const [editTrNo, setEditTrNo] = useState("");
  const [completionTarget, setCompletionTarget] =
    useState<ServiceInvoiceSummary | null>(null);
  const [completionDate, setCompletionDate] = useState("");
  const [completionTechnicianId, setCompletionTechnicianId] = useState("");
  const [completionNotes, setCompletionNotes] = useState("");
  const [completingService, setCompletingService] = useState(false);
  const [reversalTarget, setReversalTarget] =
    useState<ServiceInvoiceSummary | null>(null);
  const [reversalDate, setReversalDate] = useState("");
  const [reversalNotes, setReversalNotes] = useState("");

  /* Delete */
  const [deleteTarget, setDeleteTarget] =
    useState<ServiceInvoiceSummary | null>(null);

  /* Scanned invoice upload */
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<string | null>(null);
  const canUploadScans = useCanUploadScans();
  const [bulkScanOpen, setBulkScanOpen] = useState(false);
  const bulkScanRecords = useMemo(() => {
    const map = new Map<string, BatchInvoiceInfo>();
    for (const invoice of invoices) {
      const total = invoiceTotals(invoice).grandTotal.toLocaleString("en-PH", { style: "currency", currency: "PHP" });
      map.set(invoice.invoiceNo, {
        invoiceNo: invoice.invoiceNo,
        companyName: invoice.companyName,
        detail: `${total} · ${invoice.status}`,
        status: invoice.status,
        hasScan: invoice.scannedStatus === "scanned",
      });
    }
    return map;
  }, [invoices]);

  const fetchList = useCallback(async () => {
    try {
      const data = await serviceInvoiceService.getAll();
      setInvoices(data);
      setListFailed(false);
    } catch (err) {
      console.error("Error loading service invoices:", err);
      setListFailed(true);
      toast.error("Failed to load service invoices.");
    } finally {
      setLoading(false);
    }
  }, [serviceInvoiceService]);

  /* Upload a scanned Service Invoice for a specific invoice number */
  const handleUploadClick = (invoiceNo: string) => {
    setUploadTarget(invoiceNo);
    fileInputRef.current?.click();
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !uploadTarget) return;
    setUploading(true);
    try {
      const result = await serviceInvoiceService.uploadScanned(
        uploadTarget,
        file,
      );
      toast.success(`Scanned ${invoiceLabel} uploaded for ${uploadTarget}.`);
      if (result.statusWarning) toast.warning(result.statusWarning);
      if (result.trackerWarning) toast.warning(result.trackerWarning);
      setInvoices((prev) =>
        prev.map((inv) =>
          inv.invoiceNo === uploadTarget
            ? {
                ...inv,
                driveFileLink: result.fileLink,
                scannedFileLink: result.fileLink,
                scannedStatus: "scanned",
                scanVerificationPending: false,
              }
            : inv,
        ),
      );
      fetchList();
    } catch (err: any) {
      toast.error(
        err?.response?.data?.error ||
          err?.message ||
          "Failed to upload scanned invoice.",
      );
    } finally {
      setUploading(false);
      setUploadTarget(null);
    }
  };

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  useEffect(() => {
    if (viewOnly) return;
    lists.drs
      .get()
      .then((allDrs) => { setDrOptions(billableDrOptions(allDrs)); setDrOptionsFailed(false); })
      .catch(() => { setDrOptions([]); setDrOptionsFailed(true); });
  }, [viewOnly, optionsReload, lists]);

  /* Read DR prefill from sessionStorage (set by DR preview modal "Create SI" button) */
  useEffect(() => {
    if (viewOnly) return;
    let active = true;
    (async () => {
      try {
        const raw = sessionStorage.getItem(prefillKey);
        if (!raw) return;
        const prefill = JSON.parse(raw);
        if (!prefill.drNumber) return;

        // Open at once with the DR linked. It stays stored until everything has loaded,
        // so Retry can finish the job and nothing is billed from a half-filled form.
        setPrefillState("loading");
        setLinkedDrNumber(String(prefill.drNumber));
        setModalOpen(true);

        const [allCos, allDrs] = await Promise.all([lists.companies.get(), lists.drs.get()]);
        // Cancelling the form removes the stored DR.
        if (!active || !sessionStorage.getItem(prefillKey)) return;
        const customers = allCos.filter(
          (c: any) => c.companyType === "Customer" || c.companyType === "Both",
        );
        setDrOptions(billableDrOptions(allDrs));

        const dr = allDrs.find(d => d.drNumber === Number(prefill.drNumber));
        if (dr && isNoChargeDelivery(dr)) {
          sessionStorage.removeItem(prefillKey);
          setPrefillState("idle");
          setLinkedDrNumber("");
          setModalOpen(false);
          toast.error("A no-charge DR can't be billed.");
          return;
        }
        const customer = customers.find(c => c.companyId === dr?.companyId) ||
          customers.find(c => c.companyName === prefill.companyName);
        if (customer && dr && !dr.salesOrderId) {
          const [releases, availableContracts] = await Promise.all([
            lists.releases.get(),
            lists.contracts.get(),
          ]);
          if (!active || !sessionStorage.getItem(prefillKey)) return;
          const contract = pmsContractForDelivery(dr.drNumber, customer.companyId, releases, availableContracts);
          setContracts(availableContracts);
          if (!isSales && contract) {
            const item = pmsInvoiceItem(new Date().toISOString().split("T")[0], contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract));
            setBillingMode("PMS_CONTRACT");
            setSelectedContractId(contract.id);
            setCreateCategories([]);
            setReferenceMode("TR_NUMBER");
            setLinkedSalesOrderId("");
            setLineItems([item]);
          }
        }
        if (customer) setSelectedCustomer(customer.companyId);

        sessionStorage.removeItem(prefillKey);
        setPrefillState("idle");
      } catch {
        if (active) setPrefillState("failed");
      }
    })();
    return () => { active = false; };
  }, [isSales, viewOnly, prefillKey, lists, optionsReload]);

  /* Eligible application users for manual Service Invoice handover. */
  useEffect(() => {
    if (viewOnly) return;
    userService
      .getAllUsers()
      .then((users) =>
        setDeliveryUsers(
          users
            .filter((user) => user.userId && user.fullName.trim())
            .map((user) => ({ value: user.userId, label: user.fullName })),
        ),
      )
      .catch((error) =>
        setDeliveryUsersError(
          error instanceof Error
            ? error.message
            : "Failed to load eligible users.",
        ),
      )
      .finally(() => setDeliveryUsersLoading(false));
  }, [viewOnly, optionsReload]);

  /* Load customers + current user for PreparedBy */
  useEffect(() => {
    lists.companies
      .get()
      .then((all) => {
        setCompaniesFailed(false);
        setCompanies(
          all.filter(
            (c) => c.companyType === "Customer" || c.companyType === "Both",
          ),
        );
      })
      .catch(() => { setCompaniesFailed(true); toast.error("Failed to load customers."); });
    (async () => {
      try {
        const response = await fetch("/api/auth/me");
        if (!response.ok) throw new Error("profile");
        const data = await response.json();
        const name = String(data.result?.fullName || "").trim();
        setPreparedBy(name);
        setPreparedByFailed(!name);
      } catch {
        setPreparedByFailed(true);
      }
    })();
  }, [optionsReload, lists]);

  /* Derived options */
  // A center billed through a registered company is never the customer of a Service Invoice.
  const createCustomerOptions = useMemo(
    () => companies.filter((c) => isSales || !c.billingCompanyId).map((c) => ({ value: c.companyId, label: c.companyName })),
    [companies, isSales],
  );
  const serviceLocationOptions = useMemo(
    () => (isSales || !selectedCustomer ? [] : companies.filter((c) => c.billingCompanyId === selectedCustomer && c.status === "active").map((c) => ({ value: c.companyId, label: c.companyName }))),
    [companies, isSales, selectedCustomer],
  );
  useEffect(() => {
    if (!modalOpen || isSales) return;
    let active = true;
    serviceInvoiceService.getWithholdingHints()
      .then((hints) => { if (active) setWithholdingHints(hints); })
      .catch(() => { if (active) setWithholdingHints((current) => current && current !== "failed" ? current : "failed"); });
    return () => { active = false; };
  }, [modalOpen, isSales, serviceInvoiceService]);

  /* Withholding follows the customer's payment history until the user sets it for that customer. */
  const withholdingCustomer = companies.find((c) => c.companyId === selectedCustomer);
  const withholdingHint = withholdingCustomer && withholdingHints && withholdingHints !== "failed"
    ? withholdingHints[customerKey(withholdingCustomer.companyName)] : undefined;
  // Sales Invoices have no hint, so there the choice stands whatever the customer.
  const ownWithholding = withholdingChoice && (isSales || withholdingChoice.customerId === selectedCustomer) ? withholdingChoice : null;
  const withholdingApplied = ownWithholding ? ownWithholding.applied : !isSales && withholdingHint?.status === "withholds";
  const withholdingPending = !isSales && !!selectedCustomer && !ownWithholding && withholdingHints === null;
  const withholdingNote = isSales || !selectedCustomer ? ""
    : withholdingHints === null ? "Checking payment history…"
    : withholdingHints === "failed" ? "Could not read the payment history. Set this yourself."
    : !withholdingHint ? "No clear payment history. Ask the customer if they withhold tax."
    : withholdingHint.status === "withholds" ? `This customer withholds tax. Last payment: SI ${withholdingHint.lastInvoiceNo}, ${withholdingHint.rate}% withheld.${withholdingHint.rate === 1 ? " The invoice still prints 2%." : ""}`
    : withholdingHint.status === "full" ? `This customer pays in full. Last payment: SI ${withholdingHint.lastInvoiceNo}.`
    : "Recent payments differ: some with tax withheld, some in full. Confirm with the customer.";

  const customerOptions = useMemo(
    () =>
      companies.map((c) => ({
        value: c.companyId,
        label: c.companyName,
      })),
    [companies],
  );

  // Refresh options without replacing the billing selection or DR prefill.
  useEffect(() => {
    if (!modalOpen && !editTarget) return;
    let cancelled = false;
    void Promise.all([lists.drs.get(), lists.contracts.get()]).then(([drs, available]) => {
      if (cancelled) return;
      setDrOptions(billableDrOptions(drs));
      setContracts(available);
      setDrSalesOrders(Object.fromEntries(drs.map(d => [String(d.drNumber), d.salesOrderId || ""])));
      setDrCustomers(Object.fromEntries(drs.map(d => [String(d.drNumber), d.companyId])));
      setDrOptionsFailed(false);
    }).catch(() => { setDrOptionsFailed(true); toast.error("Failed to load invoice billing options."); });
    return () => { cancelled = true; };
  }, [modalOpen, editTarget, optionsReload, lists]);

  useEffect(() => {
    if (!isSales || !modalOpen || !linkedSalesOrderId) return;
    let active = true;
    salesOrderService.get(linkedSalesOrderId).then(detail => {
      if (!active) return;
      setOrderItemsError("");
      setLineItems(salesOrderInvoiceItems(detail.items));
      setCreateCategories(detail.category.split(" / ").filter(category => SALES_INVOICE_CATEGORIES.some(allowed => allowed === category)));
    }).catch(() => { if (active) { setOrderItemsError("Failed to load Sales Order items. Reselect the order to retry."); toast.error("Failed to load Sales Order items. Reselect the order to retry."); } }).finally(() => { if (active) setLoadedOrderItemsId(linkedSalesOrderId); });
    return () => { active = false; };
  }, [isSales, modalOpen, linkedSalesOrderId]);

  useEffect(() => {
    if (!isSales || !editTarget || !editSalesOrderId || editSalesOrderId === editTarget.salesOrderId) return;
    let active = true;
    salesOrderService.get(editSalesOrderId).then(detail => {
      if (!active) return;
      setOrderItemsError("");
      setEditLineItems(salesOrderInvoiceItems(detail.items));
      setEditManualCategories(detail.category.split(" / ").filter(category => SALES_INVOICE_CATEGORIES.some(allowed => allowed === category)));
    }).catch(() => { if (active) { setOrderItemsError("Failed to load Sales Order items. Reselect the order to retry."); toast.error("Failed to load Sales Order items."); } }).finally(() => { if (active) setLoadedEditOrderItemsId(editSalesOrderId); });
    return () => { active = false; };
  }, [isSales, editTarget, editSalesOrderId]);

  useEffect(() => {
    setCorrectedCopySource(null);
    if (!editTarget?.replacesInvoiceNo || editTarget.status !== "draft" || editTarget.billingMode === "PMS_CONTRACT" || editTarget.contractId) return;
    let active = true;
    (async () => {
      const dr = editTarget.drNumber ? (await lists.drs.get()).find(row => row.drNumber === editTarget.drNumber) : undefined;
      const orderId = dr ? dr.salesOrderId : editTarget.salesOrderId;
      const order = orderId ? await salesOrderService.get(orderId) : undefined;
      if (!active) return;
      if (dr && !isSales) setCorrectedCopySource({ label: `DR #${dr.drNumber}${order ? ` / ${order.order.salesOrderNo}` : ""}`, items: invoiceItemsForDelivery(dr.items, order?.items) });
      else if (order) setCorrectedCopySource({ label: order.order.salesOrderNo, items: salesOrderInvoiceItems(order.items) });
    })().catch(() => { /* The notice is advisory; the save still validates against the SO. */ });
    return () => { active = false; };
  }, [editTarget, isSales, lists]);

  const loadingOrderItems = isSales && modalOpen && !!linkedSalesOrderId && loadedOrderItemsId !== linkedSalesOrderId;
  const loadingEditOrderItems = isSales && !!editTarget && !!editSalesOrderId && editSalesOrderId !== editTarget.salesOrderId && loadedEditOrderItemsId !== editSalesOrderId;

  /* Defaults apply once per selection; re-renders must not overwrite user edits. */
  useEffect(() => {
    if (!linkedDrNumber) { loadedDr.current = ""; setServiceBranch(null); setDrLoadError(""); setDrLoading(false); return; }
    if (!modalOpen || !companies.length || loadedDr.current === linkedDrNumber) return;
    let active = true;
    setDrLoading(true); setDrLoadError("");
    lists.drs.get().then(async drs => {
      const dr = drs.find(d => d.drNumber === Number(linkedDrNumber));
      if (!dr) throw new Error("Delivery Receipt not found.");
      const branch = companies.find(c => c.companyId === dr.companyId);
      const payerId = !isSales ? branch?.billingCompanyId || dr.companyId : dr.companyId;
      if (!companies.some(c => c.companyId === payerId && c.status === "active" && c.companyType !== "Supplier")) throw new Error("The DR billing customer is unavailable. Update the company mapping.");
      const order = !isSales && billingMode !== "PMS_CONTRACT" && dr.salesOrderId ? await salesOrderService.get(dr.salesOrderId) : undefined;
      if (!active) return;
      setSelectedCustomer(payerId);
      // companyId stays the DR company (contract / SO owner); the label shows the FOR client when set.
      const site = dr.forCompanyId ? companies.find(c => c.companyId === dr.forCompanyId) : undefined;
      setServiceBranch({ companyId: dr.companyId, companyName: site?.companyName || dr.companyName });
      if (!isSales && billingMode !== "PMS_CONTRACT") setLineItems(invoiceItemsForDelivery(dr.items, order?.items));
      loadedDr.current = linkedDrNumber;
    }).catch(error => { if (active) { setDrLoadError(error.message); toast.error(error.message); } })
      .finally(() => { if (active) setDrLoading(false); });
    return () => { active = false; };
  }, [linkedDrNumber, companies, modalOpen, isSales, billingMode, lists, optionsReload]);

  /* A linked DR supplies references and its deliverer (shown read-only). For
     sales invoices the DR also owns the technician; a service invoice's
     Service Technician is always picked explicitly. */
  useEffect(() => {
    if (!linkedDrNumber) { setDrDeliveredByName(""); return; }
    const selected = lists.drs
      .get()
      .then((drs) =>
        drs.find((dr) => dr.drNumber === parseInt(linkedDrNumber, 10)),
      );
    selected
      .then((dr) => {
        if (dr) {
          setReferenceMode(dr.salesOrderId ? "SALES_ORDER" : "TR_NUMBER");
          setLinkedSalesOrderId(dr.salesOrderId || "");
        }
        setDrDeliveredByName(dr?.deliveredBy || "");
        if (isSales) {
          setTechnicianId(dr?.deliveredById || "");
          setTechnicianName(dr?.deliveredBy || "");
        }
        setPoNo(dr?.poNo || "");
        setTrNo(dr?.trNo || "");
      })
      .catch(() => {
        setDrDeliveredByName("");
        if (isSales) {
          setTechnicianId("");
          setTechnicianName("");
        }
      });
  }, [linkedDrNumber, isSales, lists, optionsReload]);

  useEffect(() => {
    if (!modalOpen && !editTarget) return;
    salesOrderService
      .list({ pageSize: 1000, view: "all" })
      .then((result) => {
        const orders = result.rows
          .filter(
            (row) =>
              row.order.orderStatus === "CONFIRMED" ||
              row.order.orderStatus === "ON_HOLD",
          )
          .map((row) => row.order);
        setSoOptionsFailed(false);
        setSalesOrderOptions(
          orders.map((order) => ({
            value: order.salesOrderId,
            label: `${order.salesOrderNo} — ${order.customerNameSnapshot}`,
          })),
        );
        setSalesOrdersById(
          Object.fromEntries(
            orders.map((order) => [order.salesOrderId, order]),
          ),
        );
      })
      .catch(() => {
        setSalesOrderOptions([]);
        setSalesOrdersById({});
        setSoOptionsFailed(true);
      });
  }, [modalOpen, editTarget, optionsReload]);

  useEffect(() => {
    if (!linkedSalesOrderId || linkedDrNumber) return;
    const order = salesOrdersById[linkedSalesOrderId];
    if (!order) return;
    setSelectedCustomer(order.customerId);
    if (referenceMode !== "SALES_ORDER") return;
    setPoNo(order.customerPONo || "");
    setTrNo(order.salesOrderNo || "");
  }, [linkedSalesOrderId, linkedDrNumber, salesOrdersById, referenceMode]);

  useEffect(() => {
    if (!editDrNumber) { setEditDrDeliveredByName(""); return; }
    lists.drs
      .get()
      .then((drs) =>
        drs.find((dr) => dr.drNumber === parseInt(editDrNumber, 10)),
      )
      .then((dr) => {
        if (dr) {
          setEditReferenceMode(dr.salesOrderId ? "SALES_ORDER" : "TR_NUMBER");
          setEditSalesOrderId(dr.salesOrderId || "");
        }
        setEditDrDeliveredByName(dr?.deliveredBy || "");
        if (isSales) {
          setEditTechnicianId(dr?.deliveredById || "");
          setEditTechnicianName(dr?.deliveredBy || "");
        }
        setEditPoNo(dr?.poNo || "");
        setEditTrNo(dr?.trNo || "");
      })
      .catch(() => {
        setEditDrDeliveredByName("");
        if (isSales) {
          setEditTechnicianId("");
          setEditTechnicianName("");
        }
      });
  }, [editDrNumber, isSales, lists, optionsReload]);

  useEffect(() => {
    if (
      !editSalesOrderId ||
      editDrNumber ||
      editReferenceMode !== "SALES_ORDER"
    )
      return;
    const order = salesOrdersById[editSalesOrderId];
    if (!order) return;
    setEditPoNo(order.customerPONo || "");
    setEditTrNo(order.salesOrderNo || "");
  }, [editSalesOrderId, editDrNumber, salesOrdersById, editReferenceMode]);

  // One year ahead allows advance billing and still catches a mistyped year.
  const today = manilaToday();
  const maxInvoiceDate = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`.replace(/-02-29$/, "-02-28");

  /* Table columns */
  const startTrackerSync = useRef<() => void>(null);
  const [bulkPay, setBulkPay] = useState<{ invoiceNos: string[]; clear: () => void } | null>(null);
  const [bulkPaying, setBulkPaying] = useState(false);
  const canBulkPay = isAdmin && !viewOnly;
  const columns: ColumnDef<ServiceInvoiceSummary>[] = useMemo(
    () => [
      ...(canBulkPay ? [{
        id: "select",
        meta: { className: "w-[3%]" },
        header: ({ table }) => (
          <Checkbox
            aria-label="Select all unpaid invoices on this page"
            disabled={!table.getRowModel().rows.some((row) => row.getCanSelect())}
            checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
            onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked === true)}
          />
        ),
        cell: ({ row }) => row.getCanSelect() ? (
          <Checkbox
            aria-label={`Select #${row.original.invoiceNo}`}
            checked={row.getIsSelected()}
            onCheckedChange={(checked) => row.toggleSelected(checked === true)}
          />
        ) : null,
      } satisfies ColumnDef<ServiceInvoiceSummary>] : []),
      {
        accessorKey: "invoiceNo",
        header: "Invoice No.",
        meta: { className: "w-[8%]" },
        cell: ({ getValue }) => (
          <span className="font-semibold tabular-nums">
            {String(getValue())}
          </span>
        ),
      },
      {
        accessorKey: "date",
        header: "Date",
        meta: { className: "w-[11%]" },
        cell: ({ row }) => {
          const raw = String(row.original.date ?? "");
          const d = new Date(raw + (raw.length === 10 ? "T00:00:00" : ""));
          const assigned = isSales ? row.original.assignedPicName : row.original.assignedTechnicianName;
          return (
            <div className="flex flex-col">
              <span>{Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "numeric" })}</span>
              <span className="text-xs text-muted-foreground">{assigned ? `${isSales ? "PIC" : "Tech"}: ${assigned}` : "Unassigned"}</span>
            </div>
          );
        },
      },
      {
        accessorKey: "companyName",
        header: "Customer",
        meta: { className: "w-[22%]" },
        cell: ({ row }) => {
          const invoice = row.original;
          const label = String(invoice.category || "Uncategorized");
          const editable =
            !viewOnly &&
            (isSales || invoice.categorySource !== "automatic") &&
            (label === "Uncategorized" ||
              invoice.categorySource === "manual") &&
            !["cancelled", "void", "deleted"].includes(invoice.status);
          return (
            <div className="flex flex-col items-start">
              <span className="line-clamp-2" title={invoice.companyName}>{invoice.companyName}</span>
              {editable ? (
                <button
                  type="button"
                  className="max-w-full truncate rounded-sm text-xs text-muted-foreground underline decoration-dotted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title="Update invoice category"
                  onClick={(event) => {
                    event.stopPropagation();
                    setManualCategories(invoice.manualCategories ?? []);
                    setCategoryTarget(invoice);
                  }}
                >
                  {label}
                </button>
              ) : (
                <span className="text-xs text-muted-foreground">{label}</span>
              )}
              {(() => {
                const dr = invoice.drNumber != null ? drRefs.get(invoice.drNumber) : undefined;
                // The invoice's own Sales Order link wins; otherwise it comes through its DR.
                const orderId = invoice.salesOrderId || dr?.salesOrderId;
                const ownNo = /^AIC-SO-/i.test(invoice.trNo ?? "") ? invoice.trNo : undefined;
                const orderNo = invoice.salesOrderId ? ownNo : dr?.salesOrderNo || ownNo;
                if (invoice.drNumber == null && !orderId) return null;
                const linkClass = "rounded-sm underline decoration-dotted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
                return (
                  <span className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                    {invoice.drNumber != null && (
                      <>
                        <button
                          type="button"
                          className={linkClass}
                          title={`Open DR #${invoice.drNumber}`}
                          aria-label={`Open linked DR ${invoice.drNumber}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            router.push(`/dashboard/delivery-releases?view=${invoice.drNumber}`);
                          }}
                        >
                          DR {invoice.drNumber}
                        </button>
                        {dr && <ScanStatus compact link={dr.scan || undefined} label={`Open signed scan for DR ${invoice.drNumber}`} />}
                      </>
                    )}
                    {invoice.drNumber != null && orderId && <span aria-hidden>·</span>}
                    {orderId && (
                      <button
                        type="button"
                        className={linkClass}
                        title={orderNo ? `Open Sales Order ${orderNo}` : "Open Sales Order"}
                        aria-label={orderNo ? `Open linked Sales Order ${orderNo}` : "Open linked Sales Order"}
                        onClick={(event) => {
                          event.stopPropagation();
                          router.push(`/dashboard/sales-orders/${orderId}`);
                        }}
                      >
                        SO{orderNo ? ` ${/^AIC-SO-\d{4}-(\d+)$/i.exec(orderNo)?.[1] ?? orderNo}` : ""}
                      </button>
                    )}
                  </span>
                );
              })()}
            </div>
          );
        },
      },
      {
        accessorKey: "paymentStatus",
        header: "Payment",
        meta: { className: "w-[12%]" },
        enableSorting: false,
        cell: ({ row }) => {
          const invoice = row.original;
          const payment = invoice.paymentStatus ?? "unpaid";
          const paymentBadge = statusTone(payment === "full" ? "paid" : payment);
          return (
            <div className="flex flex-wrap items-center gap-1">
              {isAdmin && invoice.status === "created" ? (
                <button
                  type="button"
                  className="inline-flex min-h-8 cursor-pointer items-center rounded-md hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title="Update payment"
                  aria-label={`Update payment for #${invoice.invoiceNo}, currently ${PAYMENT_LABELS[payment]}`}
                  onClick={() => {
                    setPaymentTarget(invoice);
                    setPaymentValue(payment);
                  }}
                >
                  <Badge variant={paymentBadge}>
                    {PAYMENT_LABELS[payment]}
                    <ChevronDown className="ml-1 h-3 w-3" />
                  </Badge>
                </button>
              ) : (
                <Badge variant={paymentBadge}>{PAYMENT_LABELS[payment]}</Badge>
              )}
              {(invoice.trackerSyncStatus === "failed" || invoice.trackerSyncStatus === "needs_review") && (
                <ExplainedBadge
                  label={invoice.trackerSyncStatus === "failed" ? "Not on tracker" : "Tracker: needs review"}
                  variant={invoice.trackerSyncStatus === "failed" ? "destructive" : "outline"}
                  className={invoice.trackerSyncStatus === "failed" ? undefined : "border-warning/40 text-warning"}
                >
                  <p>
                    {invoice.trackerSyncStatus === "failed"
                      ? "Could not copy to the accounting tracker."
                      : "The tracker row was filled or edited by hand, so the app left it unchanged. Check the row first."}
                  </p>
                  {isAdmin && !viewOnly && (
                    <Button size="sm" variant="outline" onClick={() => startTrackerSync.current?.()}>
                      Sync to tracker
                    </Button>
                  )}
                </ExplainedBadge>
              )}
            </div>
          );
        },
      },
      {
        id: "total",
        accessorFn: (invoice) => invoiceTotals(invoice).grandTotal,
        meta: { className: "w-[11%] text-right" },
        header: "Total",
        cell: ({ row }) => {
          const total = invoiceTotals(row.original).grandTotal;
          return (
            <span className="tabular-nums">
              {total.toLocaleString("en-PH", {
                style: "currency",
                currency: "PHP",
              })}
            </span>
          );
        },
      },
      {
        accessorKey: "status",
        header: "Status",
        meta: { className: "w-[12%]" },
        cell: ({ getValue, row }) => {
          const s = String(getValue() ?? "created");
          const map: Record<
            string,
            {
              label: string;
              variant: "default" | "secondary" | "outline" | "destructive" | "success" | "info";
            }
          > = {
            created: { label: "Created", variant: statusTone("created") },
            draft: { label: "Draft", variant: statusTone("draft") },
            void: { label: "Void", variant: "outline" },
            deleted: { label: "Deleted", variant: "destructive" },
            cancelled: { label: "Cancelled", variant: statusTone("cancelled") },
          };
          const cfg = map[s] || map.created;
          const linkedNo =
            row.original.replacementInvoiceNo || row.original.replacesInvoiceNo;
          return (
            <div className="flex flex-col items-start gap-1 md:flex-row md:flex-wrap md:items-center md:gap-x-1.5">
              {row.original.statusReason
                ? <ExplainedBadge label={<>{s === "cancelled" && <Ban className="size-3" aria-hidden />}{cfg.label}</>} variant={cfg.variant}><p>{row.original.statusReason}</p></ExplainedBadge>
                : <Badge variant={cfg.variant}>{s === "cancelled" && <Ban className="size-3" aria-hidden />}{cfg.label}</Badge>}
              {row.original.scanVerificationPending && !(row.original.scannedStatus === "scanned" && row.original.scannedFileLink) ? (
                <ExplainedBadge label="Scan unverified">
                  <p>The existing attachment could not be verified. Upload a scan to confirm.</p>
                </ExplainedBadge>
              ) : (
                <ScanStatus
                  link={row.original.scannedStatus === "scanned" ? row.original.scannedFileLink : undefined}
                  scanned={row.original.scannedStatus === "scanned"}
                  label={`Open scanned copy of #${row.original.invoiceNo} (opens in new tab)`}
                />
              )}
              {linkedNo && (
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs"
                  onClick={() => {
                    const linked = invoices.find(
                      (invoice) => invoice.invoiceNo === linkedNo,
                    );
                    if (linked?.status === "draft" && !viewOnly) setEditTarget(linked);
                    else if (linked)
                      void serviceInvoiceService
                        .getPreview(linkedNo)
                        .then(setViewSi)
                        .catch(() =>
                          toast.error("Failed to load linked invoice."),
                        );
                  }}
                >
                  {row.original.replacementInvoiceNo
                    ? `Replacement #${linkedNo}`
                    : `Replaces #${linkedNo}`}
                </Button>
              )}
            </div>
          );
        },
      },
      {
        id: "lastUpdated",
        accessorFn: (invoice) => invoice.updatedAt || invoice.createdAt,
        header: "Created / updated",
        meta: { className: "w-[13%]" },
        cell: ({ row }) => {
          const { createdAt, createdByName, updatedAt, updatedByName } = row.original;
          const day = (value?: string) => {
            const date = new Date(value ?? "");
            return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "numeric" });
          };
          const stamp = new Date(updatedAt || createdAt || "");
          return (
            <div className="flex flex-col text-xs" title={Number.isNaN(stamp.getTime()) ? undefined : `Last updated ${stamp.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })}${updatedByName ? ` by ${updatedByName}` : ""}`}>
              <span className="text-foreground">{[createdByName || "—", day(createdAt)].filter(Boolean).join(" · ")}</span>
              {updatedAt && <span className="text-muted-foreground">{["Updated", day(updatedAt), updatedByName && `by ${updatedByName}`].filter(Boolean).join(" ")}</span>}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: "Actions",
        meta: { className: "w-[9%]" },
        cell: ({ row }) => {
          const draft = row.original.status === "draft";
          const locked =
            row.original.status === "deleted" ||
            row.original.status === "void" ||
            row.original.status === "cancelled";
          return (
            <div className="flex items-center gap-1">
              {draft && !viewOnly ? (
                <Button variant="outline" size="sm" aria-label={`Resume draft ${invoiceLabel} ${row.original.invoiceNo}`} onClick={() => setEditTarget(row.original)}>Resume</Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={previewing !== null}
                  aria-label={`Open ${invoiceLabel} ${row.original.invoiceNo}`}
                  onClick={async () => {
                  setPreviewing(row.original.invoiceNo);
                  try {
                    const preview = await serviceInvoiceService.getPreview(
                      row.original.invoiceNo,
                    );
                    setViewSi(preview);
                  } catch {
                    toast.error("Failed to load invoice details.");
                  } finally {
                    setPreviewing(null);
                  }
                }}
                >
                  {previewing === row.original.invoiceNo && <Loader2 className="h-4 w-4 animate-spin" />}
                  Open
                </Button>
              )}
              {(row.original.driveFileLink || (!viewOnly && (!locked || canUploadScans || !isSales))) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-10 w-10 text-muted-foreground hover:text-foreground md:h-8 md:w-8"
                          title="More actions"
                          aria-label={`More actions for ${invoiceLabel} ${row.original.invoiceNo}`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {!viewOnly && !locked && !draft && (
                          <DropdownMenuItem onClick={() => setEditTarget(row.original)}>
                            <Pencil className="mr-2 h-4 w-4" />
                            Edit {invoiceLabel}
                          </DropdownMenuItem>
                        )}
                        {draft && !viewOnly && (
                          <DropdownMenuItem
                            disabled={previewing !== null}
                            onClick={() => void serviceInvoiceService.getPreview(row.original.invoiceNo).then(setViewSi).catch(() => toast.error("Failed to load invoice details."))}
                          >
                            <Eye className="mr-2 h-4 w-4" />
                            Preview draft
                          </DropdownMenuItem>
                        )}
                        {row.original.driveFileLink && (
                          <DropdownMenuItem onClick={() => window.open(row.original.driveFileLink, "_blank")}>
                            <ExternalLink className="mr-2 h-4 w-4" />
                            View stored attachment (opens in new tab)
                          </DropdownMenuItem>
                        )}
                        {!viewOnly && (<>
                        {canUploadScans && (
                          <DropdownMenuItem
                            disabled={uploading}
                            onClick={() => handleUploadClick(row.original.invoiceNo)}
                          >
                            {uploading && uploadTarget === row.original.invoiceNo ? (
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            ) : (
                              <Upload className="mr-2 h-4 w-4" />
                            )}
                            Upload scanned {invoiceLabel}
                          </DropdownMenuItem>
                        )}
                        {!isSales && (row.original.serviceReportId ? (
                          <DropdownMenuItem
                            onClick={() => router.push(`/dashboard/service-reports/${row.original.serviceReportId}`)}
                          >
                            <FileText className="mr-2 h-4 w-4" />
                            View Service Report{reportTypeLabelFor(row.original.serviceReportId)}
                          </DropdownMenuItem>
                        ) : (
                          <>
                            <DropdownMenuItem
                              disabled={!row.original.assignedTechnicianUserId}
                              onClick={() => router.push(`/dashboard/service-reports/new?invoiceNo=${encodeURIComponent(row.original.invoiceNo)}&type=GENERAL`)}
                            >
                              <FilePlus className="mr-2 h-4 w-4" />
                              Create General Service Report
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={!row.original.assignedTechnicianUserId}
                              onClick={() => router.push(`/dashboard/service-reports/new?invoiceNo=${encodeURIComponent(row.original.invoiceNo)}&type=WATER_TREATMENT`)}
                            >
                              <FilePlus className="mr-2 h-4 w-4" />
                              Create Water Treatment Service Report
                            </DropdownMenuItem>
                            {!row.original.assignedTechnicianUserId && (
                              <p className="px-2 pb-1 text-sm text-muted-foreground">Assign a technician to create a Service Report.</p>
                            )}
                          </>
                        ))}
                        {!isSales && row.original.salesOrderId &&
                          (row.original.manualCompletionStatus === "COMPLETED" ? (
                            <DropdownMenuItem
                              onClick={() => {
                                setReversalTarget(row.original);
                                setReversalDate(new Date().toISOString().split("T")[0]);
                                setReversalNotes("");
                              }}
                            >
                              <RotateCcw className="mr-2 h-4 w-4 text-warning" />
                              Reverse manual service completion
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              onClick={() => openManualCompletion(row.original)}
                            >
                              <CheckCircle2 className="mr-2 h-4 w-4 text-success" />
                              Mark service complete
                            </DropdownMenuItem>
                          ))}
                        {!locked && (
                          <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onClick={() => setEndTarget(row.original)}
                          >
                            <Trash2 className="mr-2 h-4 w-4" />
                            End invoice…
                          </DropdownMenuItem>
                          </>
                        )}
                        </>)}
                      </DropdownMenuContent>
                    </DropdownMenu>
              )}
            </div>
          );
        },
      },
    ],
    [invoiceLabel, isSales, serviceInvoiceService, canBulkPay,
      previewing,
      uploading,
      uploadTarget,
      canUploadScans,
      invoices,
      isAdmin,
      viewOnly,
      reportTypeLabelFor,
      router,
      drRefs,
    ],
  );
  /* When arriving with ?viewDR=<dr#>, only show the Service Invoices (SRs)
     linked to that Delivery Receipt. */
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterCustomers, setFilterCustomers] = useState<string[]>([]);
  const [filterDateFrom, setFilterDateFrom] = useState("");
  const [filterDateTo, setFilterDateTo] = useState("");
  const [filterMonth, setFilterMonth] = useState("");
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");
  const [filterCategories, setFilterCategories] = useState<string[]>([]);
  const [filterPayments, setFilterPayments] = useState<string[]>([]);
  const [filterScanned, setFilterScanned] = useState<string[]>([]);
  const [filterTechnicians, setFilterTechnicians] = useState<string[]>([]);
  const [filterStatuses, setFilterStatuses] = useState<string[]>([]);
  const [filterCreators, setFilterCreators] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const invalidRange = !!(
    (filterDateFrom && filterDateTo && filterDateFrom > filterDateTo) ||
    (createdFrom && createdTo && createdFrom > createdTo)
  );
  const customerFilterOptions = useMemo(
    () =>
      [
        ...new Map(
          invoices.map((invoice) => [
            invoice.customerId,
            { value: invoice.customerId, label: invoice.companyName },
          ]),
        ).values(),
      ].sort((a, b) => a.label.localeCompare(b.label)),
    [invoices],
  );
  const createdPresetValue = (() => {
    if (!createdFrom && !createdTo) return "";
    for (const key of ["today", "week", "month"] as const) {
      const range = reportRange(key);
      if (range.startDate === createdFrom && range.endDate === createdTo) return key;
    }
    return "";
  })();
  const creatorFilterOptions = useMemo(
    () =>
      [...new Map(invoices.flatMap((invoice) => invoice.createdBy
        ? [[invoice.createdBy, { value: invoice.createdBy, label: invoice.createdByName || invoice.createdBy }] as const]
        : [])).values()].sort((a, b) => a.label.localeCompare(b.label)),
    [invoices],
  );
  const technicianFilterOptions = useMemo(() => {
    const names = new Map<string, string>();
    let hasUnassigned = false;
    for (const invoice of invoices) {
      if (invoice.assignedTechnicianUserId)
        names.set(
          invoice.assignedTechnicianUserId,
          invoice.assignedTechnicianName || invoice.assignedTechnicianUserId,
        );
      else hasUnassigned = true;
    }
    const options = [...names].map(([value, label]) => ({ value, label }));
    options.sort((a, b) => a.label.localeCompare(b.label));
    if (hasUnassigned)
      options.push({ value: UNASSIGNED_TECHNICIAN, label: "Unassigned" });
    return options;
  }, [invoices]);
  const matchingInvoices = useMemo(
    () =>
      invoices.filter((invoice) => {
        if (
          viewDrRaw &&
          String(invoice.drNumber ?? "") !== String(viewDrRaw).trim()
        )
          return false;
        return matchesInvoiceFilters(invoice, {
          customers: filterCustomers,
          categories: filterCategories,
          paymentStatuses: filterPayments,
          scannedStatuses: filterScanned,
          technicians: filterTechnicians,
          creators: filterCreators,
          dateFrom: filterDateFrom,
          dateTo: filterDateTo,
          month: filterMonth,
          createdFrom,
          createdTo,
          search,
        });
      }),
    [
      invoices,
      viewDrRaw,
      filterCustomers,
      filterDateFrom,
      filterDateTo,
      filterMonth,
      createdFrom,
      createdTo,
      search,
      filterCategories,
      filterPayments,
      filterScanned,
      filterTechnicians,
      filterCreators,
    ],
  );
  const displayInvoices = useMemo(
    () =>
      matchingInvoices.filter(
        (invoice) =>
          !filterStatuses.length || filterStatuses.includes(invoice.status),
      ),
    [matchingInvoices, filterStatuses],
  );
  const report = useMemo(
    () => buildServiceInvoiceSummaryReport(displayInvoices, "all"),
    [displayInvoices],
  );
  const appliedFilters = [
    `Creation date (PH): ${createdFrom || "Any"} to ${createdTo || "Any"}`,
    `Invoice date: ${filterDateFrom || "Any"} to ${filterDateTo || "Any"}`,
    `Invoice month: ${filterMonth || "Any"}`,
    `Customers: ${
      filterCustomers.length
        ? customerFilterOptions
            .filter((option) => filterCustomers.includes(option.value))
            .map((option) => option.label)
            .join(", ")
        : "All"
    }`,
    `Statuses: ${filterStatuses.join(", ") || "All"}`,
    `Categories: ${filterCategories.join(", ") || "All"}`,
    `Payment statuses: ${filterPayments.map((value) => PAYMENT_LABELS[value as keyof typeof PAYMENT_LABELS]).join(", ") || "All"}`,
    `Scanned copies: ${filterScanned.join(", ") || "All"}`,
    `Technicians: ${filterTechnicians.map((value) => technicianFilterOptions.find((option) => option.value === value)?.label || value).join(", ") || "All"}`,
    ...(filterCreators.length ? [`Created by: ${filterCreators.map((value) => creatorFilterOptions.find((option) => option.value === value)?.label || value).join(", ")}`] : []),
    `Search: ${search || "None"}`,
    `Delivery receipt: ${viewDrRaw || "All"}`,
  ];
  /* Create modal handlers */
  const openCreateModal = useCallback(() => {
    // Service invoices default to the highest saved number + 1 (still editable).
    setInvoiceNo("");
    setSuggestedInvoiceNo(isSales ? "" : suggestNextInvoiceNo(invoices.map((i) => i.invoiceNo)));
    setSelectedCustomer("");
    setInvoiceDate(new Date().toISOString().split("T")[0]);
    setOrderItemsError("");
    setLoadedOrderItemsId("");
    setAssignedPicUserId("");
    setLineItems([]);
    loadedDr.current = ""; setServiceBranch(null);
    setDiscountSettings(defaultDiscount());
    setWithholdingChoice(null);
    setLinkedDrNumber("");
    setLinkedSalesOrderId("");
    setReferenceMode(null);
    setTechnicianId("");
    setTechnicianName("");
    setPoNo("");
    setTrNo("");
    setSelectedContractId("");
    setServiceLocationId("");
    setBillingMode("REGULAR");
    setCreateCategories([]);
    setShowErrors(null);
    setRefDetailsOpen(false);
    setCreateStep(1);
    createBaselineStage.current = 1;
    setModalOpen(true);
  }, [isSales, invoices]);

  /** Errors in form order. Drafts only need the fields that identify the invoice. */
  // The server prints a "Service location" line on Service Invoices with a linked DR; it takes space too.
  const printOverflow = (items: LineItem[], branch: { companyName: string } | null) =>
    printOverflowMessage(items, !isSales && branch ? { version: 1, serviceCompanyName: branch.companyName } : undefined, printedLineCount);
  const createOverflow = printOverflow(lineItems, serviceBranch ?? (serviceLocationId ? { companyName: serviceLocationOptions.find((o) => o.value === serviceLocationId)?.label ?? "" } : null));

  const validateCreate = (final: boolean) => {
    const e: Record<string, string> = {};
    if (!referenceMode) e.reference = "Choose Sales Order or Legacy SO / TR Number.";
    else if (referenceMode === "SALES_ORDER" && !linkedDrNumber && !linkedSalesOrderId)
      e.salesOrder = "Select a Sales Order or link a Delivery Receipt.";
    if (!selectedCustomer) e.customer = "Select a customer.";
    if (final && !invoiceNo.trim()) e.invoiceNo = "Enter the invoice number from the paper invoice.";
    if (billingMode === "PMS_CONTRACT" && !selectedContractId) e.contract = "Select a PMS contract.";
    if (billingMode === "REGULAR" && (isSales || (!linkedSalesOrderId && !drSalesOrders[linkedDrNumber])) && !createCategories.length)
      e.category = "Select at least one invoice category.";
    if (final && lineItems.length === 0) e.items = "Add at least one item.";
    else if (final && lineItems.some((item) => !item.description.trim())) e.items = "Fill in or remove empty item rows.";
    else if (final && lineItems.some((item) => !(Number(item.quantity) > 0))) e.items = "Every item needs a quantity above 0.";
    else if (final && createOverflow) e.items = createOverflow;
    if (final && !preparedBy.trim()) e.preparedBy = "Prepared by is required.";
    if (isSales && !assignedPicUserId) e.pic = "Choose who delivers this invoice.";
    if (final && !isSales && !technicianId) e.technician = "Select the service technician before finalizing.";
    return e;
  };
  const createErrors = showErrors ? validateCreate(showErrors === "final") : {};
  /** Reports the first error by toast, marks every error inline and scrolls to the first. Returns true when invalid. */
  const rejectInvalid = (final: boolean) => {
    const errors = validateCreate(final);
    const messages = Object.values(errors);
    if (!messages.length) return false;
    setShowErrors(final ? "final" : "draft");
    // Fields on other steps stay mounted but hidden: jump to the first step with an error so it can be seen.
    const ERROR_STEP: Record<string, 1 | 2 | 3> = { reference: 1, salesOrder: 1, customer: 1, invoiceNo: 1, contract: 2, category: 2, items: 2, preparedBy: 3, pic: 3, technician: 3 };
    setCreateStep(Math.min(...Object.keys(errors).map((key) => ERROR_STEP[key] ?? 1)) as 1 | 2 | 3);
    toast.error(messages.length > 1 ? `${messages[0]} ${messages.length - 1} more to fix.` : messages[0]);
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector("[data-create-step]:not(.hidden) [data-form-error]")?.scrollIntoView({ block: "center" })));
    return true;
  };
  const createFormKey = JSON.stringify([withholdingApplied, invoiceNo, selectedCustomer, serviceLocationId, invoiceDate, lineItems, linkedDrNumber, linkedSalesOrderId, referenceMode, technicianId, assignedPicUserId, poNo, trNo, createCategories, discountSettings, billingMode, selectedContractId]);
  useEffect(() => {
    if (!modalOpen) { createBaselineStage.current = 0; return; }
    // openCreateModal sets every field in one batch, so the first commit with the dialog open is the clean form.
    if (createBaselineStage.current === 1) { createBaseline.current = createFormKey; createBaselineStage.current = 3; }
  });
  const requestCloseCreate = () => {
    if (drafting || printing) return;
    const createDirty = createBaselineStage.current === 3
      ? createFormKey !== createBaseline.current
      : !!(selectedCustomer || lineItems.length || linkedDrNumber || linkedSalesOrderId || referenceMode || poNo || trNo || createCategories.length);
    if (createDirty) setDiscardOpen(true);
    else closeCreate();
  };
  const closeCreate = () => {
    sessionStorage.removeItem(prefillKey);
    setPrefillState("idle");
    setModalOpen(false);
  };
  const applyCustomer = (customer: string) => {
    setSelectedCustomer(customer);
    setSelectedContractId("");
    setServiceLocationId("");
    if (billingMode === "PMS_CONTRACT") setLineItems([]);
    setLinkedDrNumber("");
    setLinkedSalesOrderId("");
  };

  /* Deep link from a Sales Order: /dashboard/service-invoices?salesOrderId=… */
  const salesOrderPrefillId = searchParams.get("salesOrderId");
  const consumedSalesOrderPrefill = useRef("");
  useEffect(() => {
    if (viewOnly || !salesOrderPrefillId || consumedSalesOrderPrefill.current === salesOrderPrefillId) return;
    consumedSalesOrderPrefill.current = salesOrderPrefillId;
    const query = new URLSearchParams(searchParams.toString());
    query.delete("salesOrderId");
    router.replace(`${invoicePath}${query.size ? `?${query}` : ""}`, { scroll: false });
    void Promise.resolve().then(() => {
      openCreateModal();
      // Customer, PO and TR follow from the linked order once the options load.
      setReferenceMode("SALES_ORDER");
      setLinkedSalesOrderId(salesOrderPrefillId);
    });
  }, [viewOnly, salesOrderPrefillId, searchParams, router, invoicePath, openCreateModal]);

  /* Deep link to one invoice: ?view=<invoiceNo> opens its details. */
  const viewInvoiceNo = searchParams.get("view");
  const consumedViewInvoice = useRef("");
  useEffect(() => {
    if (!viewInvoiceNo || consumedViewInvoice.current === viewInvoiceNo) return;
    consumedViewInvoice.current = viewInvoiceNo;
    const query = new URLSearchParams(searchParams.toString());
    query.delete("view");
    router.replace(`${invoicePath}${query.size ? `?${query}` : ""}`, { scroll: false });
    serviceInvoiceService.getPreview(viewInvoiceNo).then(setViewSi).catch(() => toast.error(`Failed to load ${invoiceLabel} ${viewInvoiceNo}.`));
  }, [viewInvoiceNo, searchParams, router, invoicePath, serviceInvoiceService, invoiceLabel]);

  const addLineItem = () => {
    setLineItems((prev) => [...prev, { ...EMPTY_LINE_ITEM }]);
  };

  const updateLineItem = (
    index: number,
    field: keyof LineItem,
    value: string | number | boolean,
  ) => {
    setLineItems((prev) =>
      prev.map((item, i) =>
        i === index
          ? {
              ...item,
              [field]: value,
              ...(field === "includedInPackage" && value ? { unitPrice: 0 } : {}),
              ...(field === "description" ? { productId: undefined } : {}),
            }
          : item,
      ),
    );
  };

  const removeLineItem = (index: number) => {
    setLineItems((prev) => prev.filter((_, i) => i !== index));
  };

  const createLoadFailures = [
    (prefillState === "failed" || drLoadError) && "the Delivery Receipt details",
    drOptionsFailed && "Delivery Receipts and contracts",
    companiesFailed && "customers",
    soOptionsFailed && "Sales Orders",
    deliveryUsersError && "users",
    preparedByFailed && "your name from your profile",
  ].filter((what): what is string => !!what);
  const createBlocked = createLoadFailures.length > 0 || prefillState !== "idle" || drLoading;

  const requestFinalize = () => {
    if (loadingOrderItems || loadingEditOrderItems || orderItemsError) { toast.error(orderItemsError || "Wait for Sales Order items to load."); return; }
    if (drLoading || drLoadError) { toast.error(drLoadError || "Wait for the DR items to load."); return; }
    if (withholdingPending) { toast.error("Still checking whether this customer withholds tax. Wait a moment, or set the checkbox yourself."); return; }
    if (rejectInvalid(true)) return;
    setFinalizeOpen(true);
  };

  const handleSaveInvoice = async () => {
    if (loadingOrderItems || loadingEditOrderItems || orderItemsError) { toast.error(orderItemsError || "Wait for Sales Order items to load."); return; }
    if (drLoading || drLoadError) { toast.error(drLoadError || "Wait for the DR items to load."); return; }
    if (rejectInvalid(true)) return;
    setPrinting(true);
    try {
      const payload = {
        invoiceNo: invoiceNo.trim(),
        date: invoiceDate,
        customerId: selectedCustomer,
        preparedBy,
        discountSettings,
        withholdingApplied,
        items: lineItems.map((li) => ({
          productId: li.productId,
          description: li.description,
          includedInPackage: li.includedInPackage,
          quantity: Number(li.quantity) || 0,
          unitPrice: li.includedInPackage ? 0 : Number(li.unitPrice) || 0,
        })),
        billingMode,
        manualCategories: billingMode === "REGULAR" ? createCategories : [],
        contractId: billingMode === "PMS_CONTRACT" ? selectedContractId : "",
        drNumber: linkedDrNumber ? parseInt(linkedDrNumber, 10) : undefined,
        serviceLocationId: !linkedDrNumber && serviceLocationId ? serviceLocationId : undefined,
        referenceMode: referenceMode || "SALES_ORDER",
        salesOrderId: linkedDrNumber
          ? undefined
          : linkedSalesOrderId || undefined,
        poNo,
        trNo,
        ...(isSales ? { assignedPicUserId } : {}),
        assignedTechnicianUserId: technicianId || undefined,
      };
      const res = await serviceInvoiceService.createAndPopulateSheet(payload);
      setHighlightNo(payload.invoiceNo);
      const message = `${invoiceLabel} #${payload.invoiceNo} created for ${customerOptions.find((option) => option.value === selectedCustomer)?.label ?? "the customer"}.`;
      if (isSales) {
        setCreatedTitle("Congratulations");
        setCreatedMessage(message);
      } else {
        toast.success(message);
        setPreviewTab("print");
        setViewSi(res);
      }
      if (res.trackerAssignmentWarning)
        toast.warning(res.trackerAssignmentWarning);
      setModalOpen(false);
      fetchList();
    } catch (err: any) {
      toast.error(
        err?.response?.data?.error ||
          err?.message ||
          "Failed to record invoice.",
      );
    } finally {
      setPrinting(false);
    }
  };

  const handleSaveDraft = async () => {
    if (drLoading || drLoadError) { toast.error(drLoadError || "Wait for the DR items to load."); return; }
    if (loadingOrderItems || loadingEditOrderItems || orderItemsError) { toast.error(orderItemsError || "Wait for Sales Order items to load."); return; }
    if (withholdingPending) { toast.error("Still checking whether this customer withholds tax. Wait a moment, or set the checkbox yourself."); return; }
    if (rejectInvalid(false)) return;

    setDrafting(true);
    try {
      const payload = {
        invoiceNo: invoiceNo.trim(),
        date: invoiceDate,
        customerId: selectedCustomer,
        preparedBy: preparedBy || "",
        discountSettings,
        withholdingApplied,
        items: lineItems.map((li) => ({
          productId: li.productId,
          description: li.description,
          includedInPackage: li.includedInPackage,
          quantity: Number(li.quantity) || 0,
          unitPrice: li.includedInPackage ? 0 : Number(li.unitPrice) || 0,
        })),
        status: "draft",
        billingMode,
        manualCategories: billingMode === "REGULAR" ? createCategories : [],
        contractId: billingMode === "PMS_CONTRACT" ? selectedContractId : "",
        drNumber: linkedDrNumber ? parseInt(linkedDrNumber, 10) : undefined,
        serviceLocationId: !linkedDrNumber && serviceLocationId ? serviceLocationId : undefined,
        referenceMode: referenceMode || "SALES_ORDER",
        salesOrderId: linkedDrNumber
          ? undefined
          : linkedSalesOrderId || undefined,
        poNo,
        trNo,
        ...(isSales ? { assignedPicUserId } : {}),
        assignedTechnicianUserId: technicianId || undefined,
      };
      const saved = await serviceInvoiceService.createAndPopulateSheet(payload);
      const savedNo = saved.invoiceNo || payload.invoiceNo;
      setCreatedTitle("Draft saved");
      setHighlightNo(savedNo);
      setCreatedMessage(savedNo.startsWith("DRAFT-") ? `${invoiceLabel} saved as a draft.` : `${invoiceLabel} #${savedNo} saved as a draft.`);
      setModalOpen(false);
      fetchList();
    } catch (err: any) {
      toast.error(
        err?.response?.data?.error || err?.message || "Failed to save draft.",
      );
    } finally {
      setDrafting(false);
    }
  };

  /* Delete handler */
  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setSubmitting(true);
    try {
      await serviceInvoiceService.delete(deleteTarget.invoiceNo);
      toast.success(`Invoice ${deleteTarget.invoiceNo} deleted.`);
      setDeleteTarget(null);
      fetchList();
    } catch (err: any) {
      toast.error(err?.message || "Failed to delete service invoice.");
    } finally {
      setSubmitting(false);
    }
  };
  /* Populate edit form when target changes */
  useEffect(() => {
    if (editTarget) {
      setOrderItemsError("");
      setEditAssignedPicUserId(editTarget.assignedPicUserId || "");
      setEditDrLoading(false);
      setEditServiceBranch(editTarget.serviceContext?.serviceCompanyId ? { companyId: editTarget.serviceContext.drCompanyId || editTarget.serviceContext.serviceCompanyId, companyName: editTarget.serviceContext.serviceCompanyName || "" } : null);
      setEditBillingCustomer(editTarget.customerId);
      setEditDate(editTarget.date);
      setEditStatus(editTarget.status || "created");
      setVoidReason("");
      setEditManualCategories(editTarget.manualCategories ?? []);
      setEditBillingMode(editTarget.billingMode ?? (editTarget.contractId ? "PMS_CONTRACT" : "REGULAR"));
      setEditContractId(editTarget.contractId || "");
      setEditInvoiceNo("");
      setEditDiscountSettings(editTarget.discountSettings ?? defaultDiscount());
      setEditWithholdingApplied(editTarget.withholdingApplied !== false);
      setEditLineItems(
        editTarget.items.map((item) => ({
          productId: item.productId,
          salesOrderItemId: item.salesOrderItemId,
          description: item.description,
          includedInPackage: item.includedInPackage,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
        })),
      );
      setEditDrNumber(editTarget.drNumber?.toString() || "");
      setEditSalesOrderId(editTarget.salesOrderId || "");
      setEditReferenceMode(editTarget.contractId && !editTarget.salesOrderId ? "TR_NUMBER" : editTarget.referenceMode || "SALES_ORDER");
      setEditTechnicianId(editTarget.assignedTechnicianUserId || "");
      setEditTechnicianName(editTarget.assignedTechnicianName || "");
      setEditPoNo(editTarget.poNo || "");
      setEditTrNo(editTarget.trNo || "");
      setEditShowErrors(false);
      editBaseline.current = "";
      editBaselineStage.current = 1;
    }
  }, [editTarget]);

  /* Snapshot the freshly loaded edit form so closing can tell whether anything changed. */
  const editFormKey = JSON.stringify([editDate, editStatus, editLineItems, editDrNumber, editSalesOrderId, editReferenceMode, editBillingMode, editContractId, editManualCategories, editTechnicianId, editAssignedPicUserId, editPoNo, editTrNo, editInvoiceNo, voidReason, editDiscountSettings, editBillingCustomer]);
  useEffect(() => {
    if (!editTarget) { editBaselineStage.current = 0; return; }
    // Stage 1 is the commit that starts loading; stage 2 is the first commit with the loaded values.
    if (editBaselineStage.current === 1) editBaselineStage.current = 2;
    else if (editBaselineStage.current === 2) { editBaseline.current = editFormKey; editBaselineStage.current = 3; }
  });
  const requestCloseEdit = () => {
    if (editSubmitting) return;
    if (editBaselineStage.current === 3 && editFormKey !== editBaseline.current) setEditDiscardOpen(true);
    else setEditTarget(null);
  };
  const editOverflow = printOverflow(editLineItems.filter((item) => item.description.trim()), editServiceBranch);
  const validateEdit = () => {
    const e: Record<string, string> = {};
    if (editTarget?.status === "draft" && editTarget.invoiceNo.startsWith("DRAFT-") && editStatus === "created" && !editInvoiceNo.trim())
      e.invoiceNo = "Enter the invoice number from the paper invoice before finalizing.";
    if (editReferenceMode === "SALES_ORDER" && !editDrNumber && !editSalesOrderId) e.salesOrder = "Select a Sales Order or link a Delivery Receipt.";
    if (editStatus !== "void") {
      if (editBillingMode === "PMS_CONTRACT" && !editContractId) e.contract = "Select a PMS contract.";
      if (editBillingMode === "REGULAR" && (isSales || (!editSalesOrderId && !drSalesOrders[editDrNumber])) && !editManualCategories.length) e.category = "Select at least one invoice category.";
      if (editStatus === "created") {
        if (editLineItems.length === 0) e.items = "Add at least one item.";
        else if (editLineItems.some((item) => !item.description.trim())) e.items = "Fill in or remove empty item rows.";
        else if (editLineItems.some((item) => !(Number(item.quantity) > 0))) e.items = "Every item needs a quantity above 0.";
        else if (editOverflow) e.items = editOverflow;
      }
    }
    if (isSales && !editAssignedPicUserId) e.pic = "Choose who delivers this invoice.";
    if (!isSales && editStatus === "created" && !editTechnicianId) e.technician = "Select the service technician before finalizing.";
    return e;
  };
  const editErrors = editShowErrors ? validateEdit() : {};
  const rejectInvalidEdit = () => {
    const messages = Object.values(validateEdit());
    if (!messages.length) return false;
    setEditShowErrors(true);
    toast.error(messages.length > 1 ? `${messages[0]} ${messages.length - 1} more to fix.` : messages[0]);
    requestAnimationFrame(() => document.querySelector("[data-form-error]")?.scrollIntoView({ block: "center" }));
    return true;
  };

  const addEditLineItem = () =>
    setEditLineItems((prev) => [...prev, { ...EMPTY_LINE_ITEM }]);
  const removeEditLineItem = (idx: number) =>
    setEditLineItems((prev) => prev.filter((_, i) => i !== idx));
  const updateEditLineItem = (
    idx: number,
    field: keyof LineItem,
    value: string | number | boolean,
  ) =>
    setEditLineItems((prev) =>
      prev.map((item, i) =>
        i === idx
          ? {
              ...item,
              [field]: value,
              ...(field === "includedInPackage" && value ? { unitPrice: 0 } : {}),
              ...(field === "description" ? { productId: undefined } : {}),
            }
          : item,
      ),
    );

  /* Edit save handler */
  const handleEditSave = async () => {
    if (editDrLoading) { toast.error("Wait for DR items to load."); return; }
    if (loadingOrderItems || loadingEditOrderItems || orderItemsError) { toast.error(orderItemsError || "Wait for Sales Order items to load."); return; }
    if (!editTarget) return;
    if (rejectInvalidEdit()) return;
    setEditSubmitting(true);
    try {
      const payload = {
        invoiceNo:
          editTarget.invoiceNo.startsWith("DRAFT-") && editStatus !== "draft"
            ? editInvoiceNo.trim()
            : undefined,
        customerId: editTarget?.serviceContext ? editBillingCustomer : undefined,
        date: editDate,
        status: editStatus,
        discountSettings: editDiscountSettings,
        withholdingApplied: editWithholdingApplied,
        statusReason: editStatus === "void" ? voidReason : undefined,
        billingMode: editBillingMode,
        contractId: editBillingMode === "PMS_CONTRACT" ? editContractId : "",
        manualCategories: editBillingMode === "REGULAR" ? editManualCategories : [],
        items: editLineItems
          .filter((li) => li.description.trim())
          .map((li) => ({
            productId: li.productId,
            salesOrderItemId: li.salesOrderItemId,
            description: li.description,
            includedInPackage: li.includedInPackage,
          quantity: Number(li.quantity) || 0,
            unitPrice: li.includedInPackage ? 0 : Number(li.unitPrice) || 0,
          })),
        drNumber: editDrNumber ? parseInt(editDrNumber, 10) : null,
        referenceMode: editReferenceMode,
        salesOrderId: editDrNumber ? null : editSalesOrderId || null,
        poNo: editPoNo,
        trNo: editTrNo,
        ...(isSales ? { assignedPicUserId: editAssignedPicUserId } : {}),
        assignedTechnicianUserId: editTechnicianId || undefined,
      };
      const res = await serviceInvoiceService.update(
        editTarget.invoiceNo,
        payload,
      );
      const updatedInvoiceNo = res?.invoiceNo ?? editTarget.invoiceNo;
      toast.success(`Invoice ${updatedInvoiceNo} updated.`);
      if (res.trackerAssignmentOutcome === "already_returned") {
        toast.warning(
          "The Document Tracker assignment was already returned and requires manual review.",
        );
      }
      if (res.trackerAssignmentWarning)
        toast.warning(res.trackerAssignmentWarning);

      setEditTarget(null);
      fetchList();
    } catch (err: any) {
      toast.error(
        err?.response?.data?.error ||
          err?.message ||
          "Failed to update invoice.",
      );
    } finally {
      setEditSubmitting(false);
    }
  };

  const openManualCompletion = (invoice: ServiceInvoiceSummary) => {
    setCompletionTarget(invoice);
    setCompletionDate(new Date().toISOString().split("T")[0]);
    setCompletionTechnicianId(invoice.assignedTechnicianUserId || "");
    setCompletionNotes("");
  };

  const submitManualCompletion = async () => {
    if (!completionTarget) return;
    setCompletingService(true);
    try {
      await serviceInvoiceService.completeServiceManually(
        completionTarget.invoiceNo,
        {
          completionDate,
          technicianUserId: completionTechnicianId,
          notes: completionNotes,
        },
      );
      toast.success(
        `Service for invoice ${completionTarget.invoiceNo} marked complete.`,
      );
      setCompletionTarget(null);
      fetchList();
    } catch (error: any) {
      toast.error(
        error?.response?.data?.error ||
          error?.message ||
          "Failed to complete service.",
      );
    } finally {
      setCompletingService(false);
    }
  };

  const submitReversal = async () => {
    if (!reversalTarget) return;
    setCompletingService(true);
    try {
      await serviceInvoiceService.reverseManualServiceCompletion(
        reversalTarget.invoiceNo,
        { reversalDate, notes: reversalNotes },
      );
      toast.success(
        `Manual completion for invoice ${reversalTarget.invoiceNo} was reversed.`,
      );
      setReversalTarget(null);
      fetchList();
    } catch (error: any) {
      toast.error(
        error?.response?.data?.error ||
          error?.message ||
          "Failed to reverse manual completion.",
      );
    } finally {
      setCompletingService(false);
    }
  };

  const clearFilters = () => {
    setFilterCustomers([]);
    setFilterCategories([]);
    setFilterStatuses([]);
    setFilterPayments([]);
    setFilterScanned([]);
    setFilterTechnicians([]);
    setFilterCreators([]);
    setFilterDateFrom("");
    setFilterDateTo("");
    setFilterMonth("");
    setCreatedFrom("");
    setCreatedTo("");
    setSearch("");
  };
  const filterChips: { key: string; label: string; remove: () => void }[] = [
    ...filterCustomers.map((value) => ({
      key: `customer-${value}`,
      label: `Customer: ${customerFilterOptions.find((option) => option.value === value)?.label || value}`,
      remove: () =>
        setFilterCustomers((values) => values.filter((item) => item !== value)),
    })),
    ...filterCategories.map((value) => ({
      key: `category-${value}`,
      label: `Category: ${value}`,
      remove: () =>
        setFilterCategories((values) =>
          values.filter((item) => item !== value),
        ),
    })),
    ...filterStatuses.map((value) => ({
      key: `status-${value}`,
      label: `Invoice: ${value}`,
      remove: () =>
        setFilterStatuses((values) => values.filter((item) => item !== value)),
    })),
    ...filterPayments.map((value) => ({
      key: `payment-${value}`,
      label: `Payment: ${PAYMENT_LABELS[value as keyof typeof PAYMENT_LABELS]}`,
      remove: () =>
        setFilterPayments((values) => values.filter((item) => item !== value)),
    })),
    ...filterCreators.map((value) => ({
      key: `creator-${value}`,
      label: `Created by: ${creatorFilterOptions.find((option) => option.value === value)?.label || value}`,
      remove: () =>
        setFilterCreators((values) => values.filter((item) => item !== value)),
    })),
    ...filterTechnicians.map((value) => ({
      key: `technician-${value}`,
      label: `Service technician: ${technicianFilterOptions.find((option) => option.value === value)?.label || value}`,
      remove: () =>
        setFilterTechnicians((values) =>
          values.filter((item) => item !== value),
        ),
    })),
    ...filterScanned.map((value) => ({
      key: `scan-${value}`,
      label: value === "scanned" ? "Scanned" : "Not scanned",
      remove: () =>
        setFilterScanned((values) => values.filter((item) => item !== value)),
    })),
    ...[
      {
        key: "invoice-from",
        value: filterDateFrom,
        label: "Invoice from",
        reset: () => setFilterDateFrom(""),
      },
      {
        key: "invoice-to",
        value: filterDateTo,
        label: "Invoice to",
        reset: () => setFilterDateTo(""),
      },
      {
        key: "invoice-month",
        value: filterMonth,
        label: "Invoice month",
        reset: () => setFilterMonth(""),
      },
      {
        key: "created-from",
        value: createdFrom,
        label: "Created from",
        reset: () => setCreatedFrom(""),
      },
      {
        key: "created-to",
        value: createdTo,
        label: "Created to",
        reset: () => setCreatedTo(""),
      },
    ]
      .filter((item) => item.value)
      .map((item) => ({
        key: item.key,
        label: `${item.label}: ${item.value}`,
        remove: item.reset,
      })),
  ];
  const hasFilters = filterChips.length > 0 || !!search;
  // Inline filters show their own value, so only the hidden ones get a chip and a count.
  const panelChips = filterChips.filter((chip) => !/^(payment|scan|category)-/.test(chip.key) && !(activeTab === "invoices" && chip.key.startsWith("status-")));
  // Report and tracker sync are page actions, not filters, so they sit with Create New.
  const utilityActions = (
    <>
      {canReport && (
        <ServiceInvoiceReporting invoiceKind={invoiceKind}
          report={report}
          filters={appliedFilters}
          loading={loading || invalidRange}
          showSummary={false}
        />
      )}
      {isAdmin && (isSales
        ? <ServiceInvoiceTrackerSync endpoint="/api/sales-invoices/tracker-sync" emptyText="No Sales Invoices from 2313 onward to copy." startRef={startTrackerSync} onDone={fetchList} />
        : <ServiceInvoiceTrackerSync startRef={startTrackerSync} onDone={fetchList} />)}
    </>
  );
  const toolbarActions = (
    <>
      {([
        ["Payment", "All payments", "Payment status", filterPayments, setFilterPayments, Object.entries(PAYMENT_LABELS).map(([value, label]) => ({ value, label }))],
        ["Scan", "Any scan", "Scanned copy", filterScanned, setFilterScanned, [{ value: "scanned", label: "Scanned" }, { value: "not_scanned", label: "Not scanned" }]],
        ["Category", "All categories", "Invoice category", filterCategories, setFilterCategories, [...categoryChoices, "Uncategorized"].map((value) => ({ value, label: value }))],
      ] satisfies [string, string, string, string[], (values: string[]) => void, { value: string; label: string }[]][]).map(([short, emptyLabel, label, values, onChange, options]) => (
        <div key={label} className="flex w-full items-center gap-2 sm:w-auto">
          <span className="whitespace-nowrap text-sm text-muted-foreground">{short}</span>
          <div className="min-w-0 flex-1 sm:w-[130px] sm:flex-none">
            <FilterMultiSelect label={label} emptyLabel={emptyLabel} className="h-8" values={values} options={options} onChange={onChange} />
          </div>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        aria-expanded={filtersOpen}
        aria-controls="invoice-advanced-filters"
        onClick={() => setFiltersOpen((open) => !open)}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" />
        More filters{panelChips.length > 0 ? ` (${panelChips.length})` : ""}
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${filtersOpen ? "rotate-180" : ""}`}
        />
      </Button>
    </>
  );
  const filterPanel = (
    <>
      <div
        id="invoice-advanced-filters"
        hidden={!filtersOpen}
        className="rounded-md border bg-muted/20 p-4"
      >
        <div className="space-y-3">
          <div className="grid w-full grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2 lg:grid-cols-4 [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:gap-2">
          <div>
            <Label>Customer</Label>
            <FilterMultiSelect
              label="Customer" emptyLabel="All customers"
              values={filterCustomers}
              options={customerFilterOptions}
              onChange={setFilterCustomers}
            />
          </div>
          <div>
            <Label>Created by</Label>
            <FilterMultiSelect
              label="Created by" emptyLabel="Anyone"
              values={filterCreators}
              options={creatorFilterOptions}
              onChange={setFilterCreators}
            />
          </div>
          {!isSales && (
            <div>
                <Label>Service technician</Label>
                <FilterMultiSelect
                  label="Service technician" emptyLabel="All technicians"
                  values={filterTechnicians}
                  options={technicianFilterOptions}
                  onChange={setFilterTechnicians}
                />
              </div>
          )}
          {/* On the Invoices tab the status cards above the list are the status filter. */}
          {activeTab !== "invoices" && <div>
            <Label>Invoice status</Label>
            <FilterMultiSelect
              label="Invoice status" emptyLabel="All statuses"
              values={filterStatuses}
              options={["created", "draft", "cancelled", "void"].map(
                (value) => ({
                  value,
                  label: value.charAt(0).toUpperCase() + value.slice(1),
                }),
              )}
              onChange={setFilterStatuses}
            />
          </div>}
          <div>
            <Label htmlFor="invoice-filter-from">Invoice date from</Label>
            <DatePickerInput
              id="invoice-filter-from"
              value={filterDateFrom}
              max={filterDateTo || undefined}
              onChange={(selectedDate) => {
                setFilterDateFrom(selectedDate);
                setFilterMonth("");
              }}
            />
          </div>
          <div>
            <Label htmlFor="invoice-filter-to">Invoice date to</Label>
            <DatePickerInput
              id="invoice-filter-to"
              value={filterDateTo}
              min={filterDateFrom || undefined}
              onChange={(selectedDate) => {
                setFilterDateTo(selectedDate);
                setFilterMonth("");
              }}
            />
          </div>
          <div>
            <Label htmlFor="invoice-filter-month">Invoice month</Label>
            <MonthPickerInput
              id="invoice-filter-month"
              value={filterMonth}
              onChange={(month) => {
                setFilterMonth(month);
                setFilterDateFrom("");
                setFilterDateTo("");
              }}
            />
          </div>
          <div>
            <Label>Creation period (PH)</Label>
            <SearchableSelect
              value={createdPresetValue}
              placeholder={createdFrom || createdTo ? "Custom range" : "Choose a preset..."}
              searchPlaceholder="Search creation periods..."
              options={[
                { value: "all", label: "All creation dates" },
                { value: "today", label: "Today" },
                { value: "week", label: "This week" },
                { value: "month", label: "This month" },
              ]}
              onValueChange={(value) => {
                if (value === "all") {
                  setCreatedFrom("");
                  setCreatedTo("");
                } else {
                  const range = reportRange(
                    value as "today" | "week" | "month",
                  );
                  setCreatedFrom(range.startDate);
                  setCreatedTo(range.endDate);
                }
              }}
            />
          </div>
          <div>
            <Label htmlFor="invoice-created-from">
              Creation date from (PH)
            </Label>
            <DatePickerInput
              id="invoice-created-from"
              value={createdFrom}
              max={createdTo || undefined}
              onChange={(selectedDate) => setCreatedFrom(selectedDate)}
            />
          </div>
          <div>
            <Label htmlFor="invoice-created-to">Creation date to (PH)</Label>
            <DatePickerInput
              id="invoice-created-to"
              value={createdTo}
              min={createdFrom || undefined}
              onChange={(selectedDate) => setCreatedTo(selectedDate)}
            />
          </div>
          </div>
          <p className="text-sm text-muted-foreground">Choosing an invoice month replaces the invoice date range, and the other way around.</p>
        </div>
      </div>
      {(panelChips.length > 0 || (activeTab !== "invoices" && hasFilters)) && (
        <div
          className="flex flex-wrap items-center gap-2"
          aria-label="Applied filters"
        >
          {panelChips.map((chip) => (
            <Button
              key={chip.key}
              type="button"
              variant="secondary"
              size="sm"
              className="h-auto max-w-full gap-1 py-1 text-xs"
              aria-label={`Remove ${chip.label}`}
              onClick={chip.remove}
            >
              <span className="truncate">{chip.label}</span>
              <X className="h-3 w-3 shrink-0" />
            </Button>
          ))}
          {activeTab !== "invoices" && hasFilters && (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      )}
      {invalidRange && (
        <p role="alert" className="text-sm text-destructive">
          Each start date must be on or before its end date.
        </p>
      )}
    </>
  );

  // Register shortcuts: "/" search, "N" create, Ctrl+Enter creates from the last step of the dialog.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const dialogOpen = document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') !== null;
      const action = shortcutAction({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, repeat: event.repeat, isComposing: event.isComposing, defaultPrevented: event.defaultPrevented, target: event.target as HTMLElement | null }, dialogOpen);
      if (action === "search") {
        const search = document.querySelector<HTMLInputElement>("input[data-register-search]");
        if (search) { event.preventDefault(); search.focus(); }
      } else if (action === "create") {
        if (!viewOnly) { event.preventDefault(); openCreateModal(); }
      } else if (action === "submit" && modalOpen && createStep === 3 && !finalizeOpen && !discardOpen && !createBlocked && !drafting && !printing) {
        event.preventDefault();
        requestFinalize();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      <SuccessDialog open={createdMessage !== ""} onOpenChange={(open) => { if (!open) setCreatedMessage(""); }} title={createdTitle} message={createdMessage} secondaryLabel="Show in list" onSecondary={() => { const no = highlightNo; clearFilters(); changeTab("invoices"); setSearch(no); }} />
      <PageFrame>
        <DocumentRegisterHeader
          title={`${invoiceLabel}s`}
          loading={loading}
          actions={(
            <>
              {utilityActions}
              {viewOnly ? null : <>
              {canUploadScans && (
                <Button variant="outline" onClick={() => setBulkScanOpen(true)}>
                  <FileStack className="mr-2 h-4 w-4" />
                  Bulk upload scans
                </Button>
              )}
              <Button onClick={openCreateModal} title="Create New (N)" aria-keyshortcuts="n">
                <Plus className="mr-2 h-4 w-4" />
                Create New
              </Button>
              </>}
            </>
          )}
          cards={["all", "created", "draft", "cancelled", "void"].map(
            (status) => ({
              label:
                status === "all"
                  ? "Total"
                  : status.charAt(0).toUpperCase() + status.slice(1),
              count: matchingInvoices.filter(
                (invoice) => status === "all" || invoice.status === status,
              ).length,
              amount: status === "created" ? `Total ₱${matchingInvoices.filter((invoice) => invoice.status === "created").reduce((sum, invoice) => sum + invoiceTotals(invoice).grandTotal, 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : undefined,
              selected:
                status === "all"
                  ? filterStatuses.length === 0
                  : filterStatuses.length === 1 && filterStatuses[0] === status,
              onClick: () =>
                setFilterStatuses(status === "all" ? [] : [status]),
            }),
          )}
        />
        <Tabs value={activeTab} onValueChange={changeTab}>
          {canReport && (
            <TabsList aria-label={`${invoiceLabel} views`}>
              <TabsTrigger value="invoices">Invoices</TabsTrigger>
              <TabsTrigger value="summary">Summary</TabsTrigger>
            </TabsList>
          )}
          <TabsContent value="invoices" className="space-y-6">
            {viewDrRaw && (
              <div className="bg-tint-blue dark:bg-tint-blue border border-primary/30 dark:border-primary/40 p-3 rounded-lg flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-primary dark:text-tint-blue-foreground">
                  Showing {invoiceLabel}s linked to DR #
                  <span className="font-semibold">{viewDrRaw}</span>
                  <span className="text-primary dark:text-primary">
                    {" "}
                    ({displayInvoices.length} found)
                  </span>
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-primary/30 text-primary hover:bg-tint-blue hover:text-primary dark:border-primary/40 dark:text-primary dark:hover:bg-tint-blue dark:hover:text-tint-blue-foreground"
                  onClick={() => router.replace(invoicePath)}
                >
                  Show all {invoiceLabel}s
                </Button>
              </div>
            )}

            {listFailed && !loading && (
              <LoadFailure what={`${invoiceLabel.toLowerCase()}s`} onRetry={() => { setLoading(true); void fetchList(); }} />
            )}
            <EntityTable
              title={`${invoiceLabel}s`}
              columns={columns}
              data={displayInvoices}
              emptyState={listFailed ? <></> : undefined}
              hideHeader
              sortableHeaders
              compact
              onClearFilters={hasFilters ? clearFilters : undefined}
              getRowId={(invoice) => invoice.invoiceNo}
              getRowClassName={(invoice) => (invoice.invoiceNo === highlightNo ? "bg-tint-blue/60 transition-colors" : "")}
              enableRowSelection={(invoice) => invoice.status === "created" && invoice.paymentStatus !== "full"}
              selectionActions={(rows, clear) => (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>{rows.length} selected</span>
                  {rows.length > BULK_PAY_LIMIT && <span className="text-destructive">Select {BULK_PAY_LIMIT} or fewer to mark paid.</span>}
                  <Button size="sm" disabled={rows.length > BULK_PAY_LIMIT} onClick={() => setBulkPay({ invoiceNos: rows.map((row) => row.invoiceNo), clear })}>
                    Mark fully paid
                  </Button>
                  <Button size="sm" variant="ghost" onClick={clear}>Clear selection</Button>
                </div>
              )}
              searchValue={search}
              onSearchChange={setSearch}
              toolbarFilters={toolbarActions}
              belowToolbar={filterPanel}
              hideTransferButtons
              loading={loading}
              onCreateNew={viewOnly ? undefined : openCreateModal}
              mobileLayout={{
                primary: ["invoiceNo", "companyName", "status"],
                labels: {
                  select: "Select",
                  paymentStatus: "Payment",
                  invoiceNo: "Invoice",
                  date: "Date",
                  companyName: "Customer",
                  total: "Total",
                  status: "Status",
                  lastUpdated: "Created / updated",
                  actions: "Actions",
                },
              }}
            />
          </TabsContent>
          {canReport && (
            <TabsContent value="summary" className="space-y-4 rounded-xl border border-border/70 bg-card p-4 shadow-card">
              <div className="space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    {toolbarActions}
                  </div>
                  <Input
                    aria-label={`Search ${invoiceLabel}s`}
                    placeholder="Search..."
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="h-8 w-full sm:w-[220px]"
                  />
                </div>
                {filterPanel}
              </div>
              <ServiceInvoiceReporting invoiceKind={invoiceKind}
                report={report}
                filters={appliedFilters}
                loading={loading}
                showSummary
              />
            </TabsContent>
          )}
        </Tabs>
      </PageFrame>

      {/* Create Invoice Dialog */}
      <Dialog
        open={!!categoryTarget}
        onOpenChange={(open) => {
          if (!open && !savingCategory) setCategoryTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Category for invoice #{categoryTarget?.invoiceNo}
            </DialogTitle>
          </DialogHeader>
          <InvoiceCategoryPicker categories={categoryChoices}
            values={manualCategories}
            onChange={setManualCategories}
            disabled={savingCategory}
          />
          <DialogFooter>
            <Button
              variant="outline"
              disabled={savingCategory}
              onClick={() => setCategoryTarget(null)}
            >
              Cancel
            </Button>
            <Button
              disabled={savingCategory}
              onClick={async () => {
                if (!categoryTarget) return;
                setSavingCategory(true);
                try {
                  await serviceInvoiceService.updateCategory(
                    categoryTarget.invoiceNo,
                    manualCategories,
                  );
                  await fetchList();
                  setCategoryTarget(null);
                  toast.success("Invoice category updated.");
                } catch (error) {
                  toast.error(
                    error instanceof Error
                      ? error.message
                      : "Failed to update invoice category.",
                  );
                } finally {
                  setSavingCategory(false);
                }
              }}
            >
              {savingCategory && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Save category
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={modalOpen} onOpenChange={(open) => { if (open) setModalOpen(true); else requestCloseCreate(); }}>
        <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[80vw]">
          <DialogHeader className="px-6 pt-6 pb-4">
            <DialogTitle>Create {invoiceLabel}</DialogTitle>
            <DialogDescription className="sr-only">Fill in the invoice details, then save as a draft or create the invoice.</DialogDescription>
            <p aria-live="polite" className="text-xs text-muted-foreground">Step {createStep} of 3 · {createStep === 1 ? "Invoice and customer" : createStep === 2 ? "Billing and items" : "References and delivery"}</p>
          </DialogHeader>
          <p role="alert" className="sr-only">{Object.keys(createErrors).length ? `${Object.keys(createErrors).length} to fix. ${Object.values(createErrors)[0]}` : ""}</p>

          <div ref={createScrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <div className="flex flex-col gap-6">
            <div data-create-step className={cn(createStep !== 1 && "hidden")}>
            <FormSection title="Customer and dates">
              <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-12">
                <div className="space-y-1.5 md:col-span-3">
                  <Label htmlFor="create-invoice-no">
                    Invoice No.{" "}
                    <span className="text-sm font-normal text-muted-foreground">(required unless draft)</span>
                  </Label>
                  <Input
                    id="create-invoice-no"
                    value={invoiceNo}
                    aria-invalid={!!createErrors.invoiceNo || undefined}
                    aria-describedby={createErrors.invoiceNo ? "err-invoiceNo" : undefined}
                    onChange={(e) => setInvoiceNo(e.target.value)}
                    placeholder="From the paper invoice"
                  />
                  {!invoiceNo.trim() && suggestedInvoiceNo && (
                    <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => setInvoiceNo(suggestedInvoiceNo)}>
                      Use suggested #{suggestedInvoiceNo}
                    </Button>
                  )}
                  <FieldError id="err-invoiceNo" message={createErrors.invoiceNo} />
                </div>
                <div className="space-y-1.5 md:col-span-6">
                  <Label id="lbl-customer-create">
                    Customer Name <span className="text-destructive">*</span>
                  </Label>
                  <SearchableSelect
                    value={selectedCustomer}
                    onValueChange={(customer) => {
                      if (!isSales && linkedDrNumber && customer !== selectedCustomer) {
                        setPendingCustomer(customer);
                        return;
                      }
                      applyCustomer(customer);
                    }}
                    options={createCustomerOptions}
                    triggerProps={{ "aria-labelledby": "lbl-customer-create" }}
                    placeholder="Select Customer"
                  />
                  <FieldError id="err-customer" message={createErrors.customer} />
                </div>
                {serviceLocationOptions.length > 0 && !linkedDrNumber && (
                  <div className="space-y-1.5 md:col-span-12">
                    <Label id="lbl-service-location-create">Service location (optional)</Label>
                    <SearchableSelect
                      value={serviceLocationId}
                      onValueChange={(center) => { setServiceLocationId(center); setSelectedContractId(""); if (billingMode === "PMS_CONTRACT") setLineItems([]); }}
                      options={serviceLocationOptions}
                      triggerProps={{ "aria-labelledby": "lbl-service-location-create" }}
                      placeholder="Select the center where the work was done"
                    />
                    <p className="text-sm text-muted-foreground">The invoice is addressed to the customer. This center prints as Service location under the items.</p>
                  </div>
                )}
                <div className="space-y-1.5 md:col-span-3">
                  <Label htmlFor="create-date">
                    Date <span className="text-destructive">*</span>
                  </Label>
                  <DatePickerInput
                    id="create-date"
                    max={maxInvoiceDate}
                    endMonth={parseDateValue(maxInvoiceDate)}
                    value={invoiceDate}
                    onChange={(selectedDate) => {
                      const contract = contracts.find(c => c.id === selectedContractId);
                      try {
                        // Keep the chosen billing period (this quarter or advance) across date changes.
                        if (billingMode === "PMS_CONTRACT" && contract) setLineItems([pmsInvoiceItem(selectedDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract), isAdvancePmsItem(lineItems[0], invoiceDate, contract))]);
                        setInvoiceDate(selectedDate);
                      } catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
                    }}
                  />
                </div>
              </div>
            </FormSection>
            </div>

            <div data-create-step className={cn(createStep !== 1 && "hidden")}>
            <FormSection title="Source document">
              <InvoiceReferenceTypeSelector
                mode={referenceMode}
                disabled={!!linkedDrNumber || billingMode === "PMS_CONTRACT"}
                onChange={(mode) => {
                  setReferenceMode(mode);
                  setLinkedSalesOrderId("");
                  setPoNo("");
                  setTrNo("");
                }}
              />
              <FieldError id="err-reference" message={createErrors.reference} />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="w-full space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label id="lbl-dr-create">Linked DR (optional)</Label>
                    {linkedDrNumber && (
                      <Button type="button" variant="ghost" size="sm" className="h-8 px-2" onClick={() => setLinkedDrNumber("")}>
                        Remove DR
                      </Button>
                    )}
                  </div>
                  <SearchableSelect
                    value={linkedDrNumber}
                    disabled={!referenceMode}
                    onValueChange={(value) => {
                      const select = () => {
                        setLinkedDrNumber(value);
                        if (value) setLinkedSalesOrderId("");
                      };
                      if (!isSales && value !== linkedDrNumber && lineItems.length) {
                        setReplaceConfirm({ message: "Replace the current items? A DR with a Sales Order uses the order's items.", run: select });
                        return;
                      }
                      select();
                    }}
                    options={billingMode === "PMS_CONTRACT" ? drOptions.filter(option => drCustomers[option.value] === (serviceBranch?.companyId || selectedCustomer) && !drSalesOrders[option.value]) : drOptions}
                    triggerProps={{ "aria-labelledby": "lbl-dr-create" }}
                    placeholder="Select Delivery Receipt"
                  />
                </div>
                <div className="w-full space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label id="lbl-so-create">
                      Sales Order{" "}
                      {referenceMode === "SALES_ORDER" && <span className="text-destructive">*</span>}
                    </Label>
                    {linkedSalesOrderId && !linkedDrNumber && (
                      <Button type="button" variant="ghost" size="sm" className="h-8 px-2" onClick={() => setLinkedSalesOrderId("")}>
                        Remove Sales Order
                      </Button>
                    )}
                  </div>
                  <SearchableSelect
                    value={linkedSalesOrderId}
                    onValueChange={setLinkedSalesOrderId}
                    options={salesOrderOptions}
                    triggerProps={{ "aria-labelledby": "lbl-so-create" }}
                    disabled={!!linkedDrNumber || referenceMode !== "SALES_ORDER" || billingMode === "PMS_CONTRACT"}
                    placeholder={
                      linkedDrNumber
                        ? "Supplied by linked DR"
                        : referenceMode === "SALES_ORDER"
                          ? "Select Sales Order"
                          : "Not needed for legacy SO / TR number"
                    }
                  />
                  <FieldError id="err-salesOrder" message={createErrors.salesOrder} />
                </div>
              </div>
              {(linkedDrNumber || linkedSalesOrderId) && (
                <p role="status" className="text-sm text-muted-foreground">
                  {linkedDrNumber
                    ? `DR #${linkedDrNumber} is linked: it supplies the Sales Order, PO and TR numbers${drSalesOrders[linkedDrNumber] ? ", and the invoice category follows its Sales Order" : ""}.`
                    : "Sales Order linked: its PO and TR numbers apply, and the invoice category follows it."}
                </p>
              )}
              {!isSales && serviceBranch && <p className="text-sm">Service location: {serviceBranch.companyName}</p>}
              {drLoading && <p role="status" className="text-sm">Loading DR items...</p>}
              {drLoadError && <p role="alert" className="text-sm text-destructive">{drLoadError}</p>}
            </FormSection>
            </div>

            <div data-create-step className={cn(createStep !== 2 && "hidden")}>
            <FormSection title="Billing and items">
              <InvoiceBillingFields invoiceKind={invoiceKind}
                mode={billingMode} contractId={selectedContractId} customerId={serviceBranch?.companyId || serviceLocationId || selectedCustomer}
                contracts={contracts} categories={createCategories} onCategoriesChange={setCreateCategories}
                automatic={!!linkedSalesOrderId || !!drSalesOrders[linkedDrNumber]}
                date={invoiceDate} pmsItem={lineItems[0]}
                onAdvanceChange={(advance) => {
                  const contract = contracts.find(c => c.id === selectedContractId);
                  if (!contract) return;
                  try { setLineItems([pmsInvoiceItem(invoiceDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract), advance)]); }
                  catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
                }}
                onModeChange={(mode) => {
                  const apply = () => {
                  try {
                    const contract = contracts.find(c => c.id === selectedContractId && c.companyId === (serviceBranch?.companyId || serviceLocationId || selectedCustomer));
                    const items = mode === "PMS_CONTRACT" && contract ? [pmsInvoiceItem(invoiceDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract))] : [];
                    setBillingMode(mode);
                    setLineItems(items);
                    setLinkedDrNumber(""); setLinkedSalesOrderId("");
                    setReferenceMode("TR_NUMBER"); setPoNo(""); setTrNo("");
                    setDiscountSettings(defaultDiscount());
                  } catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
                  };
                  if (lineItems.length || linkedDrNumber || linkedSalesOrderId || poNo || trNo) {
                    setReplaceConfirm({
                      title: "Change billing type?",
                      message: "Switching the billing type clears the items, linked DR or Sales Order, and PO/TR numbers entered so far.",
                      keepLabel: "Keep billing type",
                      confirmLabel: "Change and clear",
                      run: apply,
                    });
                    return;
                  }
                  apply();
                }}
                onContractChange={(id) => {
                  if (!id) { setSelectedContractId(""); setLineItems([]); return; }
                  const contract = contracts.find(c => c.id === id && c.companyId === (serviceBranch?.companyId || selectedCustomer));
                  if (!contract) return;
                  try {
                    const item = pmsInvoiceItem(invoiceDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract));
                    setSelectedContractId(id);
                    setLineItems([item]);
                    if (JSON.stringify(discountSettings) !== JSON.stringify(defaultDiscount())) toast.info("Discount cleared because the contract changed.");
                    setDiscountSettings(defaultDiscount());
                  } catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
                }}
              />
              <FieldError id="err-contract" message={createErrors.contract} />
              <FieldError id="err-category" message={createErrors.category} />

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-base font-semibold">Items</Label>
                  <Button size="sm" variant="outline" onClick={addLineItem} disabled={billingMode === "PMS_CONTRACT"}>
                    <Plus className="mr-1 h-4 w-4" /> Add Item
                  </Button>
                </div>
                {lineItems.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    {billingMode === "PMS_CONTRACT"
                      ? "Select a PMS contract to add its charge."
                      : "No items yet. Add one, or link a Delivery Receipt or Sales Order above to fill them in."}
                  </p>
                )}
                <InvoiceItemRows
                  items={lineItems}
                  showPackage={!isSales}
                  showErrors={!!showErrors}
                  onUpdate={updateLineItem}
                  onRemove={removeLineItem}
                />
                <FieldError id="err-items" message={createErrors.items || createOverflow} />
                {lineItems.length > 0 && (
                  <InvoiceItemsTally
                    invoiceKind={invoiceKind}
                    orderId={referenceMode === "SALES_ORDER" ? linkedSalesOrderId || undefined : undefined}
                    items={lineItems}
                    discountSettings={discountSettings}
                  />
                )}
                <div hidden={lineItems.length === 0} className="space-y-1.5">
                  <Label>Overall discount</Label>
                  <InvoiceDiscountEditor invoiceKind={invoiceKind}
                    orderId={referenceMode === "SALES_ORDER" ? linkedSalesOrderId : undefined}
                    items={lineItems}
                    value={discountSettings}
                    onChange={setDiscountSettings}
                    onSelectLine={(index, salesOrderItemId) =>
                      setLineItems((rows) => rows.map((row, i) => (i === index ? { ...row, salesOrderItemId } : row)))
                    }
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="withholding-applied" checked={withholdingApplied} aria-describedby={withholdingNote ? "withholding-note" : undefined} onCheckedChange={(checked) => setWithholdingChoice({ customerId: selectedCustomer, applied: checked === true })} />
                  <Label htmlFor="withholding-applied" className="font-normal">Apply withholding tax ({invoiceKind === "sales" ? "1%" : "2%"})</Label>
                </div>
                {withholdingNote && <p id="withholding-note" role="status" className="text-sm text-muted-foreground">{withholdingNote}</p>}

              </div>
            </FormSection>
            </div>

            <div data-create-step className={cn(createStep !== 3 && "hidden")}>
            <FormSection title="References and delivery">
              {(() => {
                const refExpanded = refDetailsOpen || referenceMode === "TR_NUMBER";
                const refLocked = !!linkedDrNumber || referenceMode !== "TR_NUMBER";
                return (
                  <div className="space-y-3">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="-ml-2"
                      aria-expanded={refExpanded}
                      aria-controls="create-reference-details"
                      onClick={() => setRefDetailsOpen((open) => !open)}
                    >
                      <ChevronDown className={`mr-1 h-4 w-4 transition-transform ${refExpanded ? "" : "-rotate-90"}`} />
                      Reference details: PO and TR numbers
                    </Button>
                    <div id="create-reference-details" hidden={!refExpanded} className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="create-po-no">PO Number</Label>
                        <Input
                          id="create-po-no"
                          value={poNo}
                          onChange={(e) => setPoNo(e.target.value)}
                          disabled={refLocked}
                          className={refLocked ? "bg-muted" : undefined}
                          placeholder={linkedDrNumber ? "Supplied by linked DR" : "Customer PO Number"}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="create-tr-no">SO / TR Number</Label>
                        <Input
                          id="create-tr-no"
                          value={trNo}
                          onChange={(e) => setTrNo(e.target.value)}
                          disabled={refLocked}
                          className={refLocked ? "bg-muted" : undefined}
                          placeholder={linkedDrNumber ? "Supplied by linked DR" : "Sales Order or Legacy TR Number"}
                        />
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="create-prepared-by">Prepared By</Label>
                  <Input
                    id="create-prepared-by"
                    value={preparedBy}
                    readOnly
                    className="bg-muted"
                    placeholder="Auto-filled from your profile"
                  />
                  <FieldError id="err-preparedBy" message={createErrors.preparedBy} />
                </div>
                {isSales && (
                  <div className="space-y-1.5">
                    <Label id="lbl-pic-create">Assigned PIC <span className="text-destructive">*</span></Label>
                    <SearchableSelect value={assignedPicUserId} onValueChange={setAssignedPicUserId} options={deliveryUsers} disabled={deliveryUsersLoading || !!deliveryUsersError} triggerProps={{ "aria-labelledby": "lbl-pic-create" }} placeholder="Select invoice delivery PIC" />
                    <p className="text-sm text-muted-foreground">Responsible for delivering this invoice to the client.</p>
                    <FieldError id="err-pic" message={createErrors.pic} />
                    {deliveryUsersError && <p role="alert" className="text-sm text-destructive">{deliveryUsersError}</p>}
                  </div>
                )}
                <div hidden={isSales} className="w-full space-y-1.5">
                  <Label id="lbl-tech-create">
                    Service Technician <span className="text-destructive">*</span>
                  </Label>
                  <SearchableSelect
                    value={technicianId}
                    onValueChange={(id) => {
                      setTechnicianId(id);
                      setTechnicianName(deliveryUsers.find((user) => user.value === id)?.label || "");
                    }}
                    options={deliveryUsers}
                    disabled={deliveryUsersLoading || !!deliveryUsersError}
                    placeholder={deliveryUsersLoading ? "Loading eligible users..." : "Select Service Technician"}
                    triggerProps={{ "aria-labelledby": "lbl-tech-create" }}
                    emptyText="No eligible application users found."
                  />
                  {linkedDrNumber && (
                    <p className="text-sm text-muted-foreground">
                      Delivered by (DR #{linkedDrNumber}): {drDeliveredByName || "—"}
                    </p>
                  )}
                  <FieldError id="err-technician" message={createErrors.technician} />
                  {deliveryUsersError && <p className="text-sm text-destructive">{deliveryUsersError}</p>}
                </div>
              </div>
            </FormSection>
            </div>
          </div>

          </div>
          {createLoadFailures.length > 0 && (
            <div className="border-t px-6 py-3">
              <LoadFailure what={createLoadFailures.join(", ")} onRetry={retryLoads} />
            </div>
          )}
          <DialogFooter className="border-t px-6 py-4">
            <Button variant="outline" onClick={requestCloseCreate} disabled={drafting || printing}>
              Cancel
            </Button>
            <Button variant="outline" onClick={handleSaveDraft} disabled={drafting || printing || createBlocked}>
              {drafting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save as Draft
            </Button>
            {createStep > 1 && (
              <Button key="create-back" variant="outline" onClick={() => setCreateStep((createStep - 1) as 1 | 2 | 3)} disabled={drafting || printing}>
                Back
              </Button>
            )}
            {createStep < 3 ? (
              <Button key="create-next" onClick={() => setCreateStep((createStep + 1) as 1 | 2 | 3)} disabled={drafting || printing}>
                Next: {createStep === 1 ? "Items" : "References and delivery"}
              </Button>
            ) : (
            <Button key="create-submit" onClick={requestFinalize} disabled={drafting || printing || createBlocked}>
              {printing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
              Create Invoice
            </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this {invoiceLabel.toLowerCase()}?</AlertDialogTitle>
            <AlertDialogDescription>What you entered will be lost. Use Save as Draft to keep it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { setDiscardOpen(false); closeCreate(); }}>Discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={editDiscardOpen} onOpenChange={setEditDiscardOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>The edits to {invoiceLabel.toLowerCase()} #{editTarget?.invoiceNo} will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { setEditDiscardOpen(false); setEditTarget(null); }}>Discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={pendingCustomer !== null} onOpenChange={(open) => { if (!open) setPendingCustomer(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change customer and unlink DR #{linkedDrNumber}?</AlertDialogTitle>
            <AlertDialogDescription>
              The linked Delivery Receipt belongs to the current customer. Changing the customer removes the link. Items already on the invoice stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep customer</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (pendingCustomer) applyCustomer(pendingCustomer); setPendingCustomer(null); }}>Change and unlink</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={finalizeOpen} onOpenChange={setFinalizeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Create {invoiceLabel.toLowerCase()} #{invoiceNo.trim()}?</AlertDialogTitle>
            <AlertDialogDescription>
              {customerOptions.find((option) => option.value === selectedCustomer)?.label || "Selected customer"} · ₱{invoiceTotals({ items: lineItems, discountSettings, invoiceKind } as Parameters<typeof invoiceTotals>[0]).grandTotal.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. Check that this matches the number and total on the paper invoice.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setFinalizeOpen(false); void handleSaveInvoice(); }}>Create Invoice</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={editPendingCustomer !== null} onOpenChange={(open) => { if (!open) setEditPendingCustomer(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change customer and unlink DR #{editDrNumber}?</AlertDialogTitle>
            <AlertDialogDescription>
              The linked Delivery Receipt belongs to the current customer. Changing the customer removes the link. Items already on the invoice stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep customer</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (editPendingCustomer) { setEditBillingCustomer(editPendingCustomer); setEditDrNumber(""); setEditServiceBranch(null); } setEditPendingCustomer(null); }}>Change and unlink</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={replaceConfirm !== null} onOpenChange={(open) => { if (!open) setReplaceConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{replaceConfirm?.title ?? "Replace current items?"}</AlertDialogTitle>
            <AlertDialogDescription>{replaceConfirm?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{replaceConfirm?.keepLabel ?? "Keep current items"}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const run = replaceConfirm?.run; setReplaceConfirm(null); void run?.(); }}>{replaceConfirm?.confirmLabel ?? "Replace"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Edit Invoice Dialog */}
      <Dialog
        open={!!editTarget}
        onOpenChange={(v) => !v && requestCloseEdit()}
      >
        <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[80vw]">
          <DialogHeader className="px-6 pt-6 pb-4">
            <DialogTitle>
              Edit {invoiceLabel} #{editTarget?.invoiceNo}
            </DialogTitle>
            <DialogDescription className="sr-only">Change the invoice details, then save.</DialogDescription>
          </DialogHeader>
          <p role="alert" className="sr-only">{Object.keys(editErrors).length ? `${Object.keys(editErrors).length} to fix. ${Object.values(editErrors)[0]}` : ""}</p>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <div className="space-y-6">
            {editTarget?.invoiceNo.startsWith("DRAFT-") && (
              <div className="space-y-2">
                <p>
                  {editTarget.replacesInvoiceNo ? `Replaces cancelled invoice #${editTarget.replacesInvoiceNo}` : "Enter the number from the paper invoice before finalizing."}
                </p>
                {editTarget.status === "draft" && (
                  <>
                    <Label htmlFor="edit-invoice-no">New number from the paper invoice</Label>
                    <Input
                      id="edit-invoice-no"
                      value={editInvoiceNo}
                      onChange={(event) => setEditInvoiceNo(event.target.value)}
                      placeholder="Required when finalizing"
                      aria-invalid={!!editErrors.invoiceNo || undefined}
                    />
                    <FieldError id="err-edit-invoiceNo" message={editErrors.invoiceNo} />
                  </>
                )}
              </div>
            )}
            {editTarget?.replacementInvoiceNo && (
              <p>Replacement invoice #{editTarget.replacementInvoiceNo}</p>
            )}
            <FormSection title="Source document">
              <div className="md:col-span-2">
                <InvoiceReferenceTypeSelector
                  mode={editReferenceMode}
                  disabled={!!editDrNumber || editBillingMode === "PMS_CONTRACT"}
                  onChange={(mode) => {
                    setEditReferenceMode(mode);
                    setEditSalesOrderId("");
                    setEditPoNo("");
                    setEditTrNo("");
                  }}
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label id="lbl-dr-edit">Linked DR (optional)</Label>
                  {editDrNumber && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2"
                      onClick={() => { setEditDrNumber(""); setEditServiceBranch(null); }}
                    >
                      Remove DR
                    </Button>
                  )}
                </div>
                <SearchableSelect
                  value={editDrNumber}
                  disabled={editDrLoading}
                  onValueChange={(value) => {
                    const select = async () => {
                    if (value && value !== editDrNumber && !isSales && editTarget?.serviceContext) {
                      setEditDrLoading(true);
                      try {
                        const dr = (await lists.drs.get()).find(row => row.drNumber === Number(value));
                        if (!dr) throw new Error("Delivery Receipt not found.");
                        const branch = companies.find(company => company.companyId === dr.companyId);
                        const payerId = branch?.billingCompanyId || dr.companyId;
                        if (!companies.some(c => c.companyId === payerId && c.status === "active" && c.companyType !== "Supplier")) throw new Error("The DR billing customer is unavailable.");
                        const order = editBillingMode !== "PMS_CONTRACT" && dr.salesOrderId ? await salesOrderService.get(dr.salesOrderId) : undefined;
                        if (editBillingMode !== "PMS_CONTRACT") setEditLineItems(invoiceItemsForDelivery(dr.items, order?.items));
                        setEditServiceBranch({ companyId: dr.companyId, companyName: (dr.forCompanyId && companies.find((c) => c.companyId === dr.forCompanyId)?.companyName) || dr.companyName });
                        setEditBillingCustomer(payerId);
                      } catch (error) { toast.error(error instanceof Error ? error.message : "Failed to load DR."); return; }
                      finally { setEditDrLoading(false); }
                    }
                    setEditDrNumber(value);
                    if (value) setEditSalesOrderId("");
                    };
                    if (value && value !== editDrNumber && !isSales && editTarget?.serviceContext && editLineItems.length) {
                      setReplaceConfirm({ message: "Replace the current items? A DR with a Sales Order uses the order's items.", run: select });
                      return;
                    }
                    void select();
                  }}
                  options={editBillingMode === "PMS_CONTRACT" ? drOptions.filter(option => drCustomers[option.value] === (editServiceBranch?.companyId || editTarget?.customerId) && !drSalesOrders[option.value]) : drOptions}
                  triggerProps={{ "aria-labelledby": "lbl-dr-edit" }}
                  placeholder="Select Delivery Receipt"
                />
                {drOptionsFailed && <LoadFailure what="Delivery Receipts" onRetry={retryLoads} />}
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label id="lbl-so-edit">
                    Sales Order{" "}
                    {editReferenceMode === "SALES_ORDER" && (
                      <span className="text-destructive">*</span>
                    )}
                  </Label>
                  {editSalesOrderId && !editDrNumber && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2"
                      onClick={() => setEditSalesOrderId("")}
                    >
                      Remove Sales Order
                    </Button>
                  )}
                </div>
                <SearchableSelect
                  value={editSalesOrderId}
                  onValueChange={setEditSalesOrderId}
                  options={salesOrderOptions}
                  triggerProps={{ "aria-labelledby": "lbl-so-edit" }}
                  disabled={
                    !!editDrNumber || editReferenceMode !== "SALES_ORDER"
                  }
                  placeholder={
                    editDrNumber
                      ? "Supplied by linked DR"
                      : editReferenceMode === "SALES_ORDER"
                        ? "Select Sales Order"
                        : "Not needed for legacy SO / TR number"
                  }
                />
                {soOptionsFailed && <LoadFailure what="Sales Orders" onRetry={retryLoads} />}
                <FieldError id="err-edit-salesOrder" message={editErrors.salesOrder} />
              </div>
              </div>
            </FormSection>
            <FormSection title="Customer and dates">
            {/* Row 1: Customer (read-only), Date, Status */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <div className="space-y-1.5">
                <Label id="lbl-edit-customer" htmlFor="edit-customer">Customer</Label>
                {editTarget?.serviceContext ? <SearchableSelect value={editBillingCustomer} options={customerOptions} onValueChange={(customer) => { if (!isSales && editDrNumber && customer !== editBillingCustomer) { setEditPendingCustomer(customer); return; } setEditBillingCustomer(customer); }} triggerProps={{ "aria-labelledby": "lbl-edit-customer" }} /> : <Input id="edit-customer" value={editTarget?.companyName ?? ""} readOnly className="bg-muted" />}
                {editServiceBranch && <p className="text-sm">Service location: {editServiceBranch.companyName}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-date">Date <span className="text-destructive">*</span></Label>
                <DatePickerInput
                  id="edit-date"
                  max={maxInvoiceDate}
                  endMonth={parseDateValue(maxInvoiceDate)}
                  value={editDate}
                  onChange={(selectedDate) => {
                    const contract = contracts.find(c => c.id === editContractId);
                    try {
                      if (editBillingMode === "PMS_CONTRACT" && contract) setEditLineItems([pmsInvoiceItem(selectedDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract), isAdvancePmsItem(editLineItems[0], editDate, contract))]);
                      setEditDate(selectedDate);
                    } catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
                  }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-status">Status</Label>
                <Select value={editStatus} onValueChange={setEditStatus}>
                  <SelectTrigger id="edit-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="created">Created</SelectItem>
                    <SelectItem value="draft">Draft</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            </FormSection>
            <FormSection title="Billing and items">
            <InvoiceBillingFields invoiceKind={invoiceKind}
              mode={editBillingMode} contractId={editContractId} customerId={editServiceBranch?.companyId || editTarget?.customerId || ""}
              contracts={contracts} categories={editManualCategories} onCategoriesChange={setEditManualCategories}
              automatic={!!editSalesOrderId || !!drSalesOrders[editDrNumber]}
              date={editDate} pmsItem={editLineItems[0]}
              onAdvanceChange={(advance) => {
                const contract = contracts.find(c => c.id === editContractId);
                if (!contract) return;
                try { setEditLineItems([pmsInvoiceItem(editDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract), advance)]); }
                catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
              }}
              onModeChange={(mode) => {
                const apply = () => {
                try {
                  const contract = contracts.find(c => c.id === editContractId && c.companyId === (editServiceBranch?.companyId || editTarget?.customerId));
                  // Keep existing non-PMS charges when detaching an accidental contract link.
                  const items = mode === "PMS_CONTRACT"
                    ? (contract ? [pmsInvoiceItem(editDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract))] : [])
                    : editLineItems.filter(item => !/^PMS FOR THE (MONTH|QUARTER)\b/i.test(item.description.trim()));
                  setEditBillingMode(mode);
                  setEditDrNumber(""); setEditSalesOrderId(""); setEditReferenceMode("TR_NUMBER");
                  setEditLineItems(items);
                  setEditDiscountSettings(defaultDiscount());
                } catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
                };
                if (editLineItems.length || editDrNumber || editSalesOrderId) {
                  setReplaceConfirm({
                    title: "Change billing type?",
                    message: "Switching the billing type clears the linked DR or Sales Order and replaces the billing items.",
                    keepLabel: "Keep billing type",
                    confirmLabel: "Change and clear",
                    run: apply,
                  });
                  return;
                }
                apply();
              }}
              onContractChange={(id) => {
                if (!id) { setEditContractId(""); setEditLineItems([]); return; }
                const contract = contracts.find(c => c.id === id && c.companyId === (editServiceBranch?.companyId || editTarget?.customerId));
                if (!contract) return;
                try {
                  const item = pmsInvoiceItem(editDate, contract.monthlyServiceFee!, contract.serviceFeeFrequency, pmsCycleAnchor(contract));
                  setEditContractId(id);
                  setEditLineItems([item]);
                } catch (error) { toast.error(error instanceof Error ? error.message : "Invalid billing date."); }
                if (JSON.stringify(editDiscountSettings) !== JSON.stringify(defaultDiscount())) toast.info("Discount cleared because the contract changed.");
                setEditDiscountSettings(defaultDiscount());
              }}
            />
            <FieldError id="err-edit-contract" message={editErrors.contract} />
            <FieldError id="err-edit-category" message={editErrors.category} />
            {/* Items Section */}
            <div className="space-y-2">
              {correctedCopySource && editStatus === "draft" && invoiceItemsDiffer(editLineItems, correctedCopySource.items) && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/40 bg-tint-amber px-3 py-2 text-sm">
                  <p>
                    {correctedCopySource.label} has changed since invoice #{editTarget?.replacesInvoiceNo} was issued. These items may be out of date.
                    {" "}Current total: ₱{invoiceTotals({ items: correctedCopySource.items, invoiceKind }).grandTotal.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setReplaceConfirm({
                        message: `Replace the current items with the items from ${correctedCopySource.label}?`,
                        run: () => setEditLineItems(correctedCopySource.items.map(item => ({ ...item }))),
                      });
                    }}
                  >
                    Refresh items
                  </Button>
                </div>
              )}
              <div className="flex justify-between items-center">
                <Label className="text-base font-semibold">Items</Label>
                <Button size="sm" variant="outline" onClick={addEditLineItem} disabled={editBillingMode === "PMS_CONTRACT"}>
                  <Plus className="h-4 w-4 mr-1" /> Add Item
                </Button>
              </div>

              <InvoiceItemRows
                items={editLineItems}
                showPackage={!isSales && !!editTarget?.serviceContext}
                onUpdate={updateEditLineItem}
                onRemove={removeEditLineItem}
                showErrors={editShowErrors}
              />
              <FieldError id="err-edit-items" message={editErrors.items || editOverflow} />
              {editLineItems.length > 0 && editTarget && (
                <InvoiceItemsTally
                  invoiceKind={invoiceKind}
                  orderId={editReferenceMode === "SALES_ORDER" ? editSalesOrderId || undefined : undefined}
                  items={editLineItems}
                  discountSettings={editDiscountSettings}
                  invoiceNo={editTarget.invoiceNo}
                />
              )}
              <div hidden={editLineItems.length === 0} className="space-y-2">
                <Label>Overall discount</Label>
                <InvoiceDiscountEditor invoiceKind={invoiceKind}
                  orderId={
                    editReferenceMode === "SALES_ORDER"
                      ? editSalesOrderId
                      : undefined
                  }
                  items={editLineItems}
                  value={editDiscountSettings}
                  onChange={setEditDiscountSettings}
                  onSelectLine={(index, salesOrderItemId) =>
                    setEditLineItems((rows) =>
                      rows.map((row, i) =>
                        i === index ? { ...row, salesOrderItemId } : row,
                      ),
                    )
                  }
                />
              </div>
              <div className="flex items-center gap-2">
                <Checkbox id="edit-withholding-applied" checked={editWithholdingApplied} onCheckedChange={(checked) => setEditWithholdingApplied(checked === true)} />
                <Label htmlFor="edit-withholding-applied" className="font-normal">Apply withholding tax ({invoiceKind === "sales" ? "1%" : "2%"})</Label>
              </div>
            </div>
            </FormSection>
            <FormSection title="References and delivery">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">

              <div className="space-y-1.5">
                <Label htmlFor="edit-po-no">PO Number</Label>
                <Input
                  id="edit-po-no"
                  value={editPoNo}
                  onChange={(e) => setEditPoNo(e.target.value)}
                  disabled={!!editDrNumber || editReferenceMode !== "TR_NUMBER"}
                  className={
                    editDrNumber || editReferenceMode !== "TR_NUMBER"
                      ? "bg-muted"
                      : undefined
                  }
                  placeholder="Customer PO Number"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-tr-no">SO / TR Number</Label>
                <Input
                  id="edit-tr-no"
                  value={editTrNo}
                  onChange={(e) => setEditTrNo(e.target.value)}
                  disabled={!!editDrNumber || editReferenceMode !== "TR_NUMBER"}
                  className={
                    editDrNumber || editReferenceMode !== "TR_NUMBER"
                      ? "bg-muted"
                      : undefined
                  }
                  placeholder="Sales Order or Legacy TR Number"
                />
              </div>
              {isSales && <div className="space-y-1.5">
                <Label id="lbl-pic-edit">Assigned PIC *</Label>
                <SearchableSelect value={editAssignedPicUserId} onValueChange={setEditAssignedPicUserId} options={deliveryUsers} disabled={deliveryUsersLoading || !!deliveryUsersError} triggerProps={{ "aria-labelledby": "lbl-pic-edit" }} placeholder="Select invoice delivery PIC" />
                <FieldError id="err-edit-pic" message={editErrors.pic} />
                <p className="text-sm text-muted-foreground">Responsible for delivering this invoice to the client.</p>
                {deliveryUsersError && <p role="alert" className="text-sm text-destructive">{deliveryUsersError}</p>}
              </div>}
              <div hidden={isSales} className="space-y-1.5">
                <Label id="lbl-tech-edit">
                  Service Technician <span className="text-destructive">*</span>
                </Label>
                <SearchableSelect
                  value={editTechnicianId}
                  onValueChange={(id) => {
                    setEditTechnicianId(id);
                    setEditTechnicianName(
                      deliveryUsers.find((user) => user.value === id)
                        ?.label || "",
                    );
                  }}
                  options={deliveryUsers}
                  disabled={deliveryUsersLoading || !!deliveryUsersError}
                  placeholder={
                    deliveryUsersLoading
                      ? "Loading eligible users..."
                      : "Select Service Technician"
                  }
                  triggerProps={{ "aria-labelledby": "lbl-tech-edit" }}
                  emptyText="No eligible application users found."
                />
                {editTechnicianId && editTechnicianName && !deliveryUsersLoading && !deliveryUsers.some((user) => user.value === editTechnicianId) && (
                  <p className="text-sm text-muted-foreground">
                    Currently: {editTechnicianName}
                  </p>
                )}
                {editDrNumber && (
                  <p className="text-sm text-muted-foreground">
                    Delivered by (DR #{editDrNumber}): {editDrDeliveredByName || "—"}
                  </p>
                )}
                <FieldError id="err-edit-technician" message={editErrors.technician} />
                {editTarget?.serviceReportId && editTechnicianId !== (editTarget.assignedTechnicianUserId || "") && (
                  <p role="status" className="text-sm text-warning">
                    Service Report {editTarget.serviceReportId} is linked. Its &ldquo;Attended by&rdquo; keeps the technician who filled it in.
                  </p>
                )}
                {deliveryUsersError && (
                  <p className="text-sm text-destructive">
                    {deliveryUsersError}
                  </p>
                )}
              </div>
            </div>
            </FormSection>
          </div>

          </div>
          <DialogFooter className="border-t px-6 py-4">
            <Button
              variant="outline"
              onClick={requestCloseEdit}
              disabled={editSubmitting}
            >
              Cancel
            </Button>
            <Button
              onClick={() => handleEditSave()}
              disabled={editSubmitting}
            >
              {editSubmitting && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              {editTarget?.status === "draft" && editStatus === "created" ? "Create Invoice" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!paymentTarget}
        onOpenChange={(open) =>
          !open && !savingPayment && setPaymentTarget(null)
        }
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Payment status — #{paymentTarget?.invoiceNo}
            </DialogTitle>
          </DialogHeader>
          <Label htmlFor="payment-status">Payment status</Label>
          <Select value={paymentValue} onValueChange={setPaymentValue}>
            <SelectTrigger id="payment-status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(PAYMENT_LABELS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">
            Reconcile this label with the legacy payment sheet. No payment
            amounts are recorded here.
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={savingPayment}
              onClick={() => setPaymentTarget(null)}
            >
              Cancel
            </Button>
            <Button
              disabled={savingPayment}
              onClick={async () => {
                if (!paymentTarget || !isAdmin) return;
                setSavingPayment(true);
                try {
                  await serviceInvoiceService.updatePayment(
                    paymentTarget.invoiceNo,
                    paymentValue,
                  );
                  await fetchList();
                  setPaymentTarget(null);
                  toast.success("Payment status updated.");
                } catch {
                  toast.error("Failed to update payment status.");
                } finally {
                  setSavingPayment(false);
                }
              }}
            >
              Save payment status
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!bulkPay} onOpenChange={(open) => !open && !bulkPaying && setBulkPay(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark {bulkPay?.invoiceNos.length} invoices fully paid?</DialogTitle>
            <DialogDescription className="max-h-40 overflow-y-auto">
              {bulkPay?.invoiceNos.map((no) => `#${no}`).join(", ")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={bulkPaying} onClick={() => setBulkPay(null)}>Cancel</Button>
            <Button
              disabled={bulkPaying}
              onClick={async () => {
                if (!bulkPay || !canBulkPay) return;
                setBulkPaying(true);
                // One at a time: parallel writes would exhaust the Sheets quota.
                let saved = 0;
                try {
                  for (const no of bulkPay.invoiceNos) {
                    await serviceInvoiceService.updatePayment(no, "full");
                    saved++;
                  }
                  toast.success("Payment status updated.");
                } catch {
                  toast.error(`Stopped. Not updated: ${bulkPay.invoiceNos.slice(saved).map((no) => `#${no}`).join(", ")}`);
                } finally {
                  await fetchList();
                  bulkPay.clear();
                  setBulkPay(null);
                  setBulkPaying(false);
                }
              }}
            >
              {bulkPaying ? "Saving…" : "Mark fully paid"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!cancelTarget}
        onOpenChange={(open) =>
          !open && !correctingInvoiceNo && setCancelTarget(null)
        }
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Cancel invoice and replace — #{cancelTarget?.invoiceNo}
            </DialogTitle>
            <DialogDescription>
              This cancels the invoice and creates an editable corrected draft. Only unpaid invoices can be cancelled, and the cancellation cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {(() => {
            const center = companies.find(c => c.companyId === cancelTarget?.customerId);
            const registered = center?.billingCompanyId ? companies.find(c => c.companyId === center.billingCompanyId) : null;
            if (!center || !registered) return null;
            return (
              <p className="rounded-md bg-muted p-2 text-sm">
                The corrected draft will be billed to <strong>{registered.companyName}</strong>, with <strong>{center.companyName}</strong> as the service location.
              </p>
            );
          })()}
          <Label htmlFor="cancel-reason">Reason (required)</Label>
          <Textarea
            id="cancel-reason"
            value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)}
          />
          <DialogFooter>
            <Button
              variant="outline"
              disabled={!!correctingInvoiceNo}
              onClick={() => setCancelTarget(null)}
            >
              Back
            </Button>
            <Button
              variant="destructive"
              disabled={!!correctingInvoiceNo || !cancelReason.trim()}
              onClick={async () => {
                if (!cancelTarget) return;
                setCorrectingInvoiceNo(cancelTarget.invoiceNo);
                try {
                  const replacementNo =
                    await serviceInvoiceService.cancelAndCreateCorrectedCopy(
                      cancelTarget.invoiceNo,
                      cancelReason,
                    );
                  const updated = await serviceInvoiceService.getAll();
                  setInvoices(updated);
                  setCancelTarget(null);
                  setEditTarget(
                    updated.find(
                      (invoice) => invoice.invoiceNo === replacementNo,
                    ) || null,
                  );
                  toast.success("Invoice cancelled. Edit the corrected draft.");
                } catch {
                  toast.error(
                    "Could not cancel invoice. Check payment status and try again.",
                  );
                } finally {
                  setCorrectingInvoiceNo(null);
                }
              }}
            >
              Cancel invoice and replace
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* View Invoice Modal */}
      <ServiceInvoicePreviewModal
        initialTab={previewTab}
        si={viewSi}
        open={!!viewSi}
        onOpenChange={(v) => {
          if (!v) {
            setViewSi(null);
            setPreviewTab("details");
          }
        }}
      />

      <Dialog
        open={!!completionTarget}
        onOpenChange={(open) => !open && setCompletionTarget(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Mark Service Complete — Invoice #{completionTarget?.invoiceNo}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="completion-date">
                Completion Date <span className="text-destructive">*</span>
              </Label>
              <DatePickerInput
                id="completion-date"
                value={completionDate}
                onChange={(selectedDate) => setCompletionDate(selectedDate)}
              />
            </div>
            <div className="space-y-2">
              <Label id="lbl-completion-tech">
                Technician / Responsible Person{" "}
                <span className="text-destructive">*</span>
              </Label>
              <SearchableSelect
                triggerProps={{ "aria-labelledby": "lbl-completion-tech" }}
                value={completionTechnicianId}
                onValueChange={setCompletionTechnicianId}
                options={deliveryUsers}
                placeholder="Select technician or responsible person"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="completion-notes">
                Notes <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="completion-notes"
                value={completionNotes}
                onChange={(event) => setCompletionNotes(event.target.value)}
                placeholder="Describe the completed service"
              />
            </div>
            <p className="text-sm text-muted-foreground">
              This completes every active service line on the linked Sales
              Order.
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setCompletionTarget(null)}
              disabled={completingService}
            >
              Cancel
            </Button>
            <Button
              onClick={submitManualCompletion}
              disabled={
                completingService ||
                !completionDate ||
                !completionTechnicianId ||
                !completionNotes.trim()
              }
            >
              {completingService && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Mark Complete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!reversalTarget}
        onOpenChange={(open) => !open && setReversalTarget(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Reverse Manual Completion — Invoice #{reversalTarget?.invoiceNo}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="reversal-date">
                Reversal Date <span className="text-destructive">*</span>
              </Label>
              <DatePickerInput
                id="reversal-date"
                value={reversalDate}
                onChange={(selectedDate) => setReversalDate(selectedDate)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reversal-notes">
                Reversal Notes <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="reversal-notes"
                value={reversalNotes}
                onChange={(event) => setReversalNotes(event.target.value)}
                placeholder="Explain why this completion is being reversed"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setReversalTarget(null)}
              disabled={completingService}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={submitReversal}
              disabled={
                completingService || !reversalDate || !reversalNotes.trim()
              }
            >
              {completingService && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Reverse Completion
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!endTarget} onOpenChange={(open) => !open && setEndTarget(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>End {invoiceLabel.toLowerCase()} — #{endTarget?.invoiceNo}</DialogTitle>
            <DialogDescription>Choose how to end this invoice. Only unpaid invoices can be ended.</DialogDescription>
          </DialogHeader>
          {endTarget && (() => {
            const paid = endTarget.paymentStatus !== "unpaid";
            const options = [
              {
                key: "void",
                title: "Void",
                text: "Keeps the invoice on record, marked void with the reason you enter.",
                disabled: paid,
                run: () => { setVoidTarget(endTarget); setQuickVoidReason(""); setEndTarget(null); },
              },
              ...(endTarget.status === "created" && !endTarget.replacementInvoiceNo ? [{
                key: "replace",
                title: "Cancel and replace",
                text: "Cancels the invoice and creates an editable corrected draft. This cannot be undone.",
                disabled: paid || !!correctingInvoiceNo,
                run: () => { setCancelTarget(endTarget); setCancelReason(""); setEndTarget(null); },
              }] : []),
              {
                key: "delete",
                title: "Delete",
                text: "Removes the invoice. This cannot be undone.",
                disabled: paid,
                destructive: true,
                run: () => { setDeleteTarget(endTarget); setEndTarget(null); },
              },
            ];
            return (
              <div className="space-y-2">
                {options.map((option) => (
                  <div key={option.key}>
                    {"destructive" in option && option.destructive && <hr className="my-3" />}
                    <Button
                      type="button"
                      variant={"destructive" in option && option.destructive ? "destructive" : "outline"}
                      disabled={option.disabled}
                      onClick={option.run}
                      className="h-auto min-h-0 w-full flex-col items-start justify-start gap-1 whitespace-normal px-4 py-3 text-left md:h-auto"
                    >
                      <span className="font-medium">{option.title}</span>
                      <span className={`text-sm font-normal ${"destructive" in option && option.destructive ? "opacity-90" : "text-muted-foreground"}`}>
                        {paid ? "Locked: payment recorded." : option.text}
                      </span>
                    </Button>
                  </div>
                ))}
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
      <Dialog open={!!voidTarget} onOpenChange={(open) => !open && !voiding && setVoidTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Void {invoiceLabel.toLowerCase()} — #{voidTarget?.invoiceNo}</DialogTitle>
            <DialogDescription>{voidTarget ? `${voidTarget.companyName} · ₱${invoiceTotals(voidTarget).grandTotal.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. ` : ""}The invoice stays on record, marked void with the reason you enter.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="quick-void-reason">Reason for voiding <span className="text-destructive">*</span></Label>
            <Textarea
              id="quick-void-reason"
              autoFocus
              value={quickVoidReason}
              onChange={(event) => setQuickVoidReason(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={voiding} onClick={() => setVoidTarget(null)}>Keep invoice</Button>
            <Button
              variant="destructive"
              disabled={voiding || !quickVoidReason.trim()}
              onClick={async () => {
                if (!voidTarget) return;
                setVoiding(true);
                try {
                  await serviceInvoiceService.update(voidTarget.invoiceNo, { status: "void", statusReason: quickVoidReason.trim() });
                  toast.success(`${invoiceLabel} #${voidTarget.invoiceNo} voided.`);
                  setVoidTarget(null);
                  fetchList();
                } catch (error) {
                  const failure = error as { response?: { data?: { error?: string } }; message?: string };
                  toast.error(failure.response?.data?.error || failure.message || "Failed to void invoice.");
                } finally {
                  setVoiding(false);
                }
              }}
            >
              {voiding && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Void invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDeleteDialog
        open={!!deleteTarget}
        description={`Delete ${invoiceLabel} "${deleteTarget?.invoiceNo}"? This cannot be undone.`}
        onConfirm={handleDeleteConfirm}
        onClose={() => setDeleteTarget(null)}
      />

      {/* Hidden input for uploading a scanned Service Invoice */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        className="hidden"
        onChange={handleFileSelect}
      />

      <BulkScanUploadDialog
        open={bulkScanOpen}
        onOpenChange={setBulkScanOpen}
        profile={SERVICE_INVOICE_PROFILE}
        title="Bulk upload scans"
        documentLabel={`${invoiceLabel}s`}
        numberLabel="Invoice No."
        records={bulkScanRecords}
        upload={serviceInvoiceService.uploadScanned}
        onSaved={fetchList}
      />
    </>
  );
}
