"use client";

import { DatePickerInput } from "@/components/ui/date-picker";
import { Fragment, useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ColumnDef } from "@tanstack/react-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { forCompanyOptions } from "@/lib/deliveryPrintForm";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ScanStatus } from "@/components/scan-status";
import { EntityTable } from "@/components/ui/entity-table";
import { DocumentRegisterHeader } from "@/components/document-register-header";
import {
  Plus,
  Trash2,
  MoreHorizontal,
  Loader2,
  Pencil,
  Search,
  FileStack,
} from "lucide-react";
import { toast } from "sonner";

import companyService from "@/lib/services/company.service";
import productService from "@/lib/services/product.service";
import productUnitService from "@/lib/services/product-unit.service";
import productCategoryService from "@/lib/services/product-category.service";
import contractService from "@/lib/services/contract.service";
import deliveryService from "@/lib/services/delivery.service";
import serviceInvoiceService from "@/lib/services/service-invoice.service";
import salesOrderService, { type SalesOrderDetail } from "@/lib/services/sales-order.service";
import { deliveryPrefillNotes, isDeliverableProductLine, remainingQty } from "@/lib/deliverySalesOrderLines";
import contractItemService from "@/lib/services/contract-item.service";
import { DeliveryReceiptPreviewModal } from "@/components/delivery-receipt-preview-modal";
import { DeliveryReleaseReferenceField } from "@/components/delivery-release-reference-field";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DeliveryReceiptResponse,
  DeliveryReceiptSummary,
  DeliveryPersonOption,
  type ContractLine,
} from "@/types/deliveryReceipt";
import { ProductCategory } from "@/types/product-category";
import { effectiveContractStatus, manilaToday } from "@/lib/contractStatus";
import { ProductUnit } from "@/types/product-unit";
import {
  deliveryReferenceDisplay,
  deliveryReferenceKindLabel,
  isNoChargeDelivery,
  legacyTrNumberForRecord,
  referenceModeForRecord,
  resolveDeliveryReference,
  type DeliveryReferenceMode,
} from "@/lib/deliveryReference";
import { deliverySearchFields, formatSerialCell, matchesDeliverySearch, parseSerialInput } from "@/lib/deliverySerials";
import { DeliverySerialInput } from "@/components/delivery-serial-input";
import { SkippedStockNotice, WarehouseSelect, approvalPrompt, useActiveWarehouses, useStockCheck } from "@/components/inventory/dr-stock";
import { LineSources } from "@/components/inventory/line-sources";
import { DR_STOCK_DEDUCTION } from "@/lib/inventory/deductionSwitch";
import { isCountedDrStatus } from "@/lib/inventory/domain";
import { sourcesComplete, storedSources, syncSingleSource, type WarehouseSource } from "@/lib/deliverySources";
import { DeliveryItemSerialTags, DeliveryItemSummary } from "@/components/delivery-item-summary";
import { EditDrSerialsDialog } from "@/components/edit-dr-serials-dialog";
import { BulkScanUploadDialog } from "@/components/bulk-scan-upload-dialog";
import { DELIVERY_RECEIPT_PROFILE, type BatchInvoiceInfo } from "@/lib/scannedInvoiceBatch";
import { statusTone } from "@/lib/statusTone";

interface LineItem {
  deliveryReceiptItemId?: string;
  salesOrderItemId?: string;
  productId: string;
  productCode: string;
  unit: string;
  description: string;
  quantity: number;
  /** Raw serial entry; sent as serialNumbers. */
  serialText?: string;
  /**
   * Warehouse parts the user chose (a split, or a non-default warehouse).
   * Unset = the whole quantity from the default warehouse; see linePartsOf.
   */
  sources?: WarehouseSource[];
}

/** The warehouse parts a form line takes stock from: an unsplit line follows its qty and the default warehouse. */
function linePartsOf(line: Pick<LineItem, "quantity" | "sources">, defaultWarehouseId: string): WarehouseSource[] {
  return syncSingleSource(line.sources, line.quantity, defaultWarehouseId);
}

/** Whether editing this DR still involves warehouses: while deduction is off, only one that already deducted. */
function drUsesStock(dr: { status?: string; warehouseId?: string } | null | undefined): boolean {
  return DR_STOCK_DEDUCTION || Boolean(dr?.warehouseId && isCountedDrStatus(dr.status || "created"));
}

/** Converts form lines to API items: the raw serial text becomes serialNumbers; every line carries its warehouse parts. */
function toDeliveryItems(lines: LineItem[], defaultWarehouseId: string) {
  return lines.map(({ serialText, ...line }) => ({ ...line, sources: linePartsOf(line, defaultWarehouseId), serialNumbers: parseSerialInput(serialText ?? "") }));
}

const EMPTY_LINE_ITEM: LineItem = {
  productId: "",
  productCode: "",
  unit: "PC",
  description: "",
  quantity: 1,
};

const receiptStatuses = {
  draft: { label: "Draft", variant: statusTone("draft") },
  pending_approval: { label: "Pending approval", variant: statusTone("pending approval") },
  rejected: { label: "Rejected", variant: statusTone("rejected") },
  created: { label: "Created", variant: statusTone("created") },
  printed: { label: "Printed", variant: statusTone("printed") },
  completed: { label: "Completed", variant: statusTone("completed") },
  deleted: { label: "Deleted", variant: statusTone("deleted") },
  cancelled: { label: "Cancelled", variant: statusTone("cancelled") },
} as const;

type InvoiceReceipt = Pick<DeliveryReceiptSummary, "drNumber" | "companyName" | "status" | "noChargeReason">;

function canCreateInvoice(receipt: InvoiceReceipt) {
  return receipt.drNumber > 0 && ["created", "printed", "completed"].includes(receipt.status) && !isNoChargeDelivery(receipt);
}

function getDeliveryAssigneeKey(receipt: DeliveryReceiptSummary) {
  if (receipt.deliveredById) return `user:${receipt.deliveredById}`;
  if (receipt.deliveredByOptionId) {
    return `external:${receipt.deliveredByOptionId}`;
  }
  const name = receipt.deliveredBy.trim().toLocaleLowerCase();
  return name ? `name:${name}` : "unassigned";
}

function getReceiptActivityTime(receipt: DeliveryReceiptSummary) {
  const timestamp = receipt.updatedAt || receipt.createdAt;
  const time = timestamp ? new Date(timestamp).getTime() : 0;
  return Number.isNaN(time) ? 0 : time;
}

export default function DeliveryReleasePage() {
  /* List state */
  const [receipts, setReceipts] = useState<DeliveryReceiptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const listRequest = useRef(0);
  const [assignedToFilter, setAssignedToFilter] = useState("all");
  const [registerSearch, setRegisterSearch] = useState("");
  const [registerStatus, setRegisterStatus] = useState("all");
  const [linkedDocumentFilter, setLinkedDocumentFilter] = useState("all");

  /* Reference data (shared) */
  const [companies, setCompanies] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [productUnits, setProductUnits] = useState<ProductUnit[]>([]);
  const [productCategories, setProductCategories] = useState<ProductCategory[]>(
    [],
  );
  const [drivers, setDrivers] = useState<DeliveryPersonOption[]>([]);
  const [salesOrders, setSalesOrders] = useState<Awaited<ReturnType<typeof salesOrderService.list>>["rows"]>([]);

  /* SI lookup: drNumber → list of linked ServiceInvoice summaries */
  const [siLookup, setSiLookup] = useState<Map<number, Awaited<ReturnType<typeof serviceInvoiceService.getAll>>> | null>(null);
  const [invoiceLookupError, setInvoiceLookupError] = useState(false);

  /* Create modal state */
  const [modalOpen, setModalOpen] = useState(false);
  /* Inventory: the warehouse a DR ships from, and live stock hints */
  const warehouses = useActiveWarehouses();
  const [warehouseId, setWarehouseId] = useState("");
  const [editWarehouseId, setEditWarehouseId] = useState("");
  const [contracts, setContracts] = useState<any[]>([]);
  const [selectedCompany, setSelectedCompany] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(manilaToday);
  const [poNo, setPoNo] = useState("");
  /* Reference: a selected Sales Order, or a manual legacy TR Number */
  const [referenceMode, setReferenceMode] = useState<DeliveryReferenceMode | null>(null);
  const [contractReleaseCompanyId, setContractReleaseCompanyId] = useState("");
  const isContractRelease = Boolean(contractReleaseCompanyId && contractReleaseCompanyId === selectedCompany);
  const [trNo, setTrNo] = useState("");
  const [salesOrderId, setSalesOrderId] = useState("");
  const [noChargeReason, setNoChargeReason] = useState("");
  const [noChargeNote, setNoChargeNote] = useState("");
  const [drNo, setDrNo] = useState("");
  const [preparedBy, setPreparedBy] = useState("");
  const [preparedByState, setPreparedByState] = useState<"loading" | "ready" | "error">("loading");
  const [deliveredBy, setDeliveredBy] = useState("");
  const [comments, setComments] = useState("");
  const [forCompanyId, setForCompanyId] = useState("");
  const [lineItems, setLineItems] = useState<LineItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState("");
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [stockApproval, setStockApproval] = useState<{ text: string; resolve: (ok: boolean) => void } | null>(null);
  const confirmApproval = (text: string) => new Promise<boolean>(resolve => setStockApproval({ text, resolve }));
  const answerApproval = (ok: boolean) => { stockApproval?.resolve(ok); setStockApproval(null); };
  const [closeEditor, setCloseEditor] = useState<"create" | "edit" | null>(null);
  const createChanged = useRef(false);
  const editChanged = useRef(false);
  const orderRequest = useRef(0);
  const [orderLoading, setOrderLoading] = useState(false);
  /* The Sales Order that last filled a form, for the notes under the picker. */
  const [filledOrder, setFilledOrder] = useState<SalesOrderDetail | null>(null);
  const [orderReplacement, setOrderReplacement] = useState<{ number: string; apply: () => void } | null>(null);

  /* Manual-entry toggle: Set<row index> for rows in free-text mode */
  const [manualRows, setManualRows] = useState<Set<number>>(new Set());

  /* Print / View preview modals */
  const [drResult, setDrResult] = useState<DeliveryReceiptResponse | null>(
    null,
  );
  const [viewDr, setViewDr] = useState<DeliveryReceiptResponse | null>(null);

  const [previewingDr, setPreviewingDr] = useState<number | null>(null);

  /* Quick Add Product state */
  const [quickAddProductOpen, setQuickAddProductOpen] = useState(false);
  const [quickAddCategoryId, setQuickAddCategoryId] = useState("");
  const [quickAddName, setQuickAddName] = useState("");
  const [quickAddUnit, setQuickAddUnit] = useState("PC");
  const [quickAddSaving, setQuickAddSaving] = useState(false);
  const [quickAddContext, setQuickAddContext] = useState<{
    mode: "create" | "edit";
    index: number;
  } | null>(null);

  /* Edit / Delete state */
  const [editTarget, setEditTarget] = useState<DeliveryReceiptSummary | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] =
    useState<DeliveryReceiptSummary | null>(null);

  /* Edit modal form state */
  const [editDate, setEditDate] = useState("");
  const [editPoNo, setEditPoNo] = useState("");
  const [editReferenceMode, setEditReferenceMode] = useState<DeliveryReferenceMode>("SALES_ORDER");
  const [editTrNo, setEditTrNo] = useState("");
  const [editSalesOrderId, setEditSalesOrderId] = useState("");
  const [editNoChargeReason, setEditNoChargeReason] = useState("");
  const [editNoChargeNote, setEditNoChargeNote] = useState("");
  const [editComments, setEditComments] = useState("");
  const [editForCompanyId, setEditForCompanyId] = useState("");
  const [editCompanyId, setEditCompanyId] = useState("");
  const [editDeliveredBy, setEditDeliveredBy] = useState("");
  const [editStatus, setEditStatus] = useState("");
  const [editLineItems, setEditLineItems] = useState<LineItem[]>([]);
  const [editSubmitting, setEditSubmitting] = useState(false);

  /* Manual-entry toggle for edit modal */
  const [editManualRows, setEditManualRows] = useState<Set<number>>(new Set());

  /* View DR items dialog */
  const [serialsTarget, setSerialsTarget] = useState<DeliveryReceiptSummary | null>(null);
  const [viewItemsTarget, setViewItemsTarget] =
    useState<DeliveryReceiptSummary | null>(null);

  const router = useRouter();

  /* Fetch list + reference data */
  const fetchList = useCallback(async () => {
    const request = ++listRequest.current;
    setLoading(true);
    try {
      const data = await deliveryService.getAll({ throwOnError: true });
      if (request !== listRequest.current) return;
      setReceipts(data);
      setListError(false);
    } catch {
      if (request === listRequest.current) setListError(true);
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  /* Signed, scanned DRs: one at a time from a row, or in bulk. */
  const [canUploadScans, setCanUploadScans] = useState(false);
  const [bulkScanOpen, setBulkScanOpen] = useState(false);
  const [scanUploadTarget, setScanUploadTarget] = useState<DeliveryReceiptSummary | null>(null);
  const [scanFile, setScanFile] = useState<File | null>(null);
  const [scanError, setScanError] = useState("");
  /** Set only once a file is chosen; closing the picker leaves the buttons usable. */
  const [scanUploading, setScanUploading] = useState<number | null>(null);
  const bulkScanRecords = useMemo(() => {
    const map = new Map<string, BatchInvoiceInfo>();
    for (const receipt of receipts) {
      if (receipt.drNumber <= 0) continue;
      map.set(String(receipt.drNumber), {
        invoiceNo: String(receipt.drNumber),
        companyName: receipt.companyName,
        detail: `${receipt.date} · ${receipt.status}`,
        status: receipt.status,
        hasScan: Boolean(receipt.scannedFileLink),
        scanLink: receipt.scannedFileLink || "",
      });
    }
    return map;
  }, [receipts]);

  const handleScanUpload = async () => {
    if (!scanFile || !scanUploadTarget || scanUploading !== null) return;
    const { drNumber, scannedFileLink } = scanUploadTarget;
    setScanUploading(drNumber);
    setScanError("");
    try {
      const result = await deliveryService.uploadScanned(String(drNumber), scanFile, scannedFileLink || "");
      setScanUploadTarget(null);
      setScanFile(null);
      toast.success(`Scanned DR ${drNumber} uploaded.`);
      if (result.statusWarning) toast.warning(result.statusWarning);
      if (result.trackerWarning) toast.warning(result.trackerWarning);
      fetchList();
    } catch (error) {
      const err = error as { response?: { status?: number; data?: { error?: string } }; message?: string };
      if (err?.response?.status === 409) {
        // The scan changed since this dialog opened: load the current copy so the next attempt is checked against it.
        try {
          const fresh = await deliveryService.getAll({ throwOnError: true });
          setReceipts(fresh);
          const current = fresh.find(receipt => receipt.drNumber === drNumber);
          if (current) setScanUploadTarget(current);
          setScanError(current?.scannedFileLink
            ? "The signed scan changed while this was open. The current scan is linked above. Review it, then choose Replace again."
            : "The signed scan changed while this was open. Close this dialog and review the receipt before uploading.");
        } catch {
          setScanError("The signed scan changed, and the register could not reload. Close this dialog, reload the page, and review the current scan.");
        }
      } else {
        setScanError(err?.response?.data?.error || err?.message || "Failed to upload the signed scan.");
      }
    } finally {
      setScanUploading(null);
    }
  };

  /* Pre-fill from Contract Releases page */
  const searchParams = useSearchParams();
  useEffect(() => {
    if (searchParams.get("fromRelease") !== "true") return;

    try {
      const raw = sessionStorage.getItem("deliveryReleasePrefill");
      if (!raw) return;
      const prefill = JSON.parse(raw);
      sessionStorage.removeItem("deliveryReleasePrefill");

      if (prefill.companyId) {
        setSelectedCompany(prefill.companyId);
        setContractReleaseCompanyId(prefill.companyId);
        setReferenceMode(null);
        setSalesOrderId("");
        setTrNo("");
        setNoChargeReason("");
        setNoChargeNote("");
        setPoNo("");
      }
      if (prefill.items && prefill.items.length > 0) {
        setLineItems(
          prefill.items.map((item: any) => ({
            productId: item.productId || "",
            productCode: item.productCode || "",
            unit: item.unit || "PC",
            description: item.description || "",
            quantity: item.quantity || 1,
            serialText: Array.isArray(item.serialNumbers) ? formatSerialCell(item.serialNumbers) : "",
          })),
        );
      }
      setModalOpen(true);
    } catch {
      // ignore
    }
  }, [searchParams]);

  useEffect(() => {
    Promise.all([
      companyService.getAll(),
      productService.getAll(),
      productUnitService.getAll(),
      deliveryService.getDrivers(),
      productCategoryService.getAll(),
    ]).then(([cData, pData, uData, dData, catData]) => {
      setCompanies(Array.isArray(cData) ? cData : []);
      setProducts(Array.isArray(pData) ? pData : []);
      setProductUnits(Array.isArray(uData) ? uData : []);
      setDrivers(Array.isArray(dData) ? dData : []);
      setProductCategories(Array.isArray(catData) ? catData : []);
    });

    salesOrderService
      .list({ status: "CONFIRMED", pageSize: 1000 })
      .then((result) => {
        const rows = Array.isArray(result.rows) ? result.rows : [];
        const ids = new Set(rows.map(row => row.order.salesOrderId));
        setSalesOrders(current => [...rows, ...current.filter(row => !ids.has(row.order.salesOrderId))]);
      })
      .catch(() => setSalesOrders([]));
  }, []);

  const loadLinkedInvoices = useCallback(() => {
    void serviceInvoiceService
      .getAll()
      .then((sis) => {
        const map = new Map<number, typeof sis>();
        for (const si of sis) {
          if (!si.drNumber) continue;
          const list = map.get(si.drNumber) || [];
          list.push(si);
          map.set(si.drNumber, list);
        }
        setSiLookup(map);
        setInvoiceLookupError(false);
      })
      .catch(() => setInvoiceLookupError(true));
  }, []);

  const loadPreparedBy = useCallback(() => {
    void fetch("/api/auth/me", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) {
          setCanUploadScans(false);
          throw new Error("Could not load the signed-in user");
        }
        const body = await response.json() as { result?: { fullName?: string; canUploadScans?: boolean } };
        setCanUploadScans(body.result?.canUploadScans === true);
        const fullName = body.result?.fullName?.trim();
        if (!fullName) throw new Error("Missing preparer name");
        setPreparedBy(fullName);
        setPreparedByState("ready");
      })
      .catch(() => setPreparedByState("error"));
  }, []);

  useEffect(() => {
    loadLinkedInvoices();
    loadPreparedBy();
  }, [loadLinkedInvoices, loadPreparedBy]);

  useEffect(() => {
    if (!selectedCompany) {
      setContracts([]);
      return;
    }
    (async () => {
      try {
        const companyContracts =
          await contractService.getByCompanyId(selectedCompany);
        if (!companyContracts.length) {
          setContracts([]);
          return;
        }

        const allItems = await contractItemService.getAll();
        // Only effective-Active agreements take releases (an expired agreement's
        // items would otherwise win the match for a renewed customer).
        const contractIds = new Set(
          companyContracts.filter((c) => effectiveContractStatus(c) === "Active").map((c) => c.id),
        );
        const companyItems = allItems.filter((item) =>
          contractIds.has(item.contractId),
        );
        const forOf = new Map(companyContracts.map((c) => [c.id, c.forCompanyId || ""]));

        const mapped = companyItems.map((item) => ({
          productName: productNameByCode[item.productCode] || item.productCode,
          entitledQty: item.entitledQty,
          unit: "",
          frequency: item.frequency,
          productCode: item.productCode,
          productId: item.productId || "",
          contractId: item.contractId,
          forCompanyId: forOf.get(item.contractId) || "",
          contractItemId: item.id,
          status: item.status,
        }));

        setContracts(mapped);
      } catch {
        setContracts([]);
      }
    })();
  }, [selectedCompany]);

  /* Derived options */
  const companyOptions = useMemo(
    () => companies.map((c) => ({ value: c.companyId, label: c.companyName })),
    [companies],
  );
  // FOR client: companies billed to the DR's company. A choice that no longer
  // belongs to the selected company (the company changed) counts as none.
  const forOptions = useMemo(() => forCompanyOptions(companies, selectedCompany), [companies, selectedCompany]);
  const effectiveForCompanyId = forOptions.some((o) => o.value === forCompanyId) ? forCompanyId : "";
  // Strict: a DR only counts against agreements for the same FOR client (blank only with blank).
  const forContracts = useMemo(
    () => contracts.filter((c) => (c.forCompanyId || "") === effectiveForCompanyId),
    [contracts, effectiveForCompanyId],
  );
  const editForOptions = useMemo(() => {
    const options = forCompanyOptions(companies, editCompanyId);
    const stored = editTarget?.forCompanyId;
    // Keep a stored client that is now inactive, so editing doesn't silently drop it.
    if (stored && !options.some((o) => o.value === stored)) {
      options.push({ value: stored, label: companies.find((c) => c.companyId === stored)?.companyName || stored });
    }
    return options;
  }, [companies, editTarget, editCompanyId]);

  const warehouseName = (id: string) => warehouses.find((w) => w.warehouseId === id)?.name || id || "this warehouse";
  const productIdOf = (line: { productId?: string; productCode?: string }) =>
    line.productId || products.find((p) => p.code === line.productCode)?.id || "";
  const productNameOf = (id: string) => products.find((p) => p.id === id)?.name || id;
  // Stock is checked per warehouse part, not per line.
  const stockPartsOf = (lines: LineItem[], defaultWarehouseId: string) =>
    lines.flatMap((line) => linePartsOf(line, defaultWarehouseId).map((part) => ({ warehouseId: part.warehouseId, productId: productIdOf(line), productCode: line.productCode, quantity: part.quantity })));
  const createStock = useStockCheck({ lines: stockPartsOf(lineItems, warehouseId), date: deliveryDate, enabled: DR_STOCK_DEDUCTION && modalOpen });
  const editStock = useStockCheck({
    lines: stockPartsOf(editLineItems, editWarehouseId),
    excludeDrNumber: editTarget?.drNumber,
    date: editDate,
    enabled: DR_STOCK_DEDUCTION && Boolean(editTarget),
  });

  const productOptions = useMemo(
    () => products.map((p) => ({ value: p.code, label: `${p.name} — ${p.category?.name || "Uncategorized"}`, categoryId: String(p.category?.id || ""), hidden: p.status === "inactive" })),
    [products],
  );

  /** True when the line's product category is marked "Requires serial". Manual lines never require one. */
  const lineRequiresSerial = useCallback(
    (item: { productId?: string; productCode?: string }) => {
      if (!item.productId && !item.productCode) return false;
      const product = products.find((p) => (item.productId && p.id === item.productId) || (item.productCode && p.code === item.productCode));
      if (!product) return false;
      const categoryId = String(product.category?.id ?? "");
      return productCategories.some((c) => String(c.id) === categoryId && c.requiresSerial === true);
    },
    [products, productCategories],
  );

  const unitOptions = useMemo(() => {
    const map = new Map<string, string>();
    productUnits.forEach((u) => {
      if (u.code) map.set(u.code, u.name || u.code);
    });
    products.forEach((p) => {
      const code = p.unit?.code || p.unit?.name;
      if (code) map.set(code, p.unit?.name || code);
    });
    return Array.from(map.entries()).map(([value, label]) => ({
      value,
      label,
    }));
  }, [productUnits, products]);

  const unitOptionsFor = useCallback(
    (unitValue: string) => {
      if (!unitValue) return unitOptions;
      if (unitOptions.some((o) => o.value === unitValue)) return unitOptions;
      return [{ value: unitValue, label: unitValue }, ...unitOptions];
    },
    [unitOptions],
  );

  const categoryOptions = useMemo(
    () =>
      productCategories.map((c) => ({ value: String(c.id), label: c.name })),
    [productCategories],
  );

  const productNameByCode = useMemo(() => {
    const map: Record<string, string> = {};
    products.forEach((p) => {
      map[p.code] = p.name;
    });
    return map;
  }, [products]);

  const driverOptions = useMemo(
    () => drivers.map((driver) => ({ value: driver.value, label: `${driver.label} (${driver.type === "internal" ? "Employee" : "External"})` })),
    [drivers],
  );

  // Finished orders stay selectable (extra items can still be added), at the bottom.
  const salesOrderOptions = useMemo(
    () => [...salesOrders]
      .sort((a, b) => Number(b.hasDeliverable) - Number(a.hasDeliverable))
      .map((row) => ({
        value: row.order.salesOrderId,
        label: `${row.order.salesOrderNo} — ${row.order.customerNameSnapshot || row.order.customerId}${row.hasDeliverable ? "" : " (nothing left to deliver)"}`,
      })),
    [salesOrders],
  );

  /** Notes for the order that filled the open form; none once another order or reference is chosen. */
  const prefillNotesFor = (orderId: string, currentDrNumber?: number) =>
    filledOrder && filledOrder.order.salesOrderId === orderId
      ? deliveryPrefillNotes(orderId, filledOrder.items, receipts, currentDrNumber)
      : null;

  const salesOrderNumberById = useMemo(
    () => new Map(salesOrders.map((row) => [row.order.salesOrderId, row.order.salesOrderNo])),
    [salesOrders],
  );

  /**
   * Reference mode switch. The modes are mutually exclusive, so choosing one
   * clears the values of the others (Sales Order link, manual TR Number, or the
   * no-charge reason and note).
   */
  const changeReferenceMode = useCallback((mode: DeliveryReferenceMode, editing = false) => {
    if (editing ? mode !== editReferenceMode : mode !== referenceMode) {
      if (editing) editChanged.current = true;
      else createChanged.current = true;
    }
    if (editing) {
      if (mode === editReferenceMode) return;
      setEditReferenceMode(mode);
      setEditPoNo("");
      if (mode !== "TR_NUMBER") setEditTrNo("");
      if (mode !== "SALES_ORDER") setEditSalesOrderId("");
      if (mode !== "NO_CHARGE") { setEditNoChargeReason(""); setEditNoChargeNote(""); }
      return;
    }
    if (mode === referenceMode) return;
    setReferenceMode(mode);
    setPoNo("");
    if (mode !== "TR_NUMBER") setTrNo("");
    if (mode !== "SALES_ORDER") setSalesOrderId("");
    if (mode !== "NO_CHARGE") { setNoChargeReason(""); setNoChargeNote(""); }
  }, [editReferenceMode, referenceMode]);

  /**
   * Reference fields for a payload. A mode is only sent when the user actually
   * supplied a value, so an untouched optional reference stays optional while a
   * chosen mode is still validated on the server.
   */
  const referencePayload = (
    mode: DeliveryReferenceMode | null,
    orderId: string,
    manualTr: string,
    reason = "",
    note = "",
  ): { referenceMode?: DeliveryReferenceMode; salesOrderId?: string; trNo?: string; noChargeReason?: string; noChargeNote?: string } => {
    if (!mode) return {};
    // Always sent, so the server validates the reason and note.
    if (mode === "NO_CHARGE") return { referenceMode: "NO_CHARGE", noChargeReason: reason, noChargeNote: note.trim() };
    if (mode === "SALES_ORDER") {
      return orderId ? { referenceMode: "SALES_ORDER", salesOrderId: orderId } : {};
    }
    const trNumber = resolveDeliveryReference({ referenceMode: "TR_NUMBER", trNo: manualTr }).trNo;
    return trNumber ? { referenceMode: "TR_NUMBER", trNo: trNumber } : {};
  };

  const applySalesOrder = useCallback((detail: SalesOrderDetail, items: LineItem[], editing: boolean) => {
    const order = detail.order;
    setFilledOrder(detail);
    if (editing) {
      editChanged.current = true;
      setEditSalesOrderId(order.salesOrderId);
      setEditCompanyId(order.customerId);
      setEditReferenceMode("SALES_ORDER");
      setEditTrNo("");
      setEditPoNo(order.customerPONo || "");
      setEditLineItems(items);
      setEditManualRows(new Set());
    } else {
      createChanged.current = true;
      setSalesOrderId(order.salesOrderId);
      setReferenceMode("SALES_ORDER");
      setTrNo("");
      setSelectedCompany(order.customerId);
      setPoNo(order.customerPONo || "");
      setLineItems(items);
      setManualRows(new Set());
    }
  }, []);

  const selectSalesOrder = useCallback(async (
    id: string,
    editing = false,
    preloaded?: SalesOrderDetail,
    existingLines: LineItem[] = [],
  ) => {
    const request = ++orderRequest.current;
    setOrderLoading(true);
    setFormError("");
    setInvalidField(null);
    try {
      const detail = preloaded ?? await salesOrderService.get(id);
      if (request !== orderRequest.current) return;
      const availableProducts = detail.items.filter((item) => isDeliverableProductLine(item));
      const availableIds = new Set(availableProducts.map(item => item.salesOrderItemId));
      const removesLine = existingLines.some(line =>
        (line.productCode || line.description.trim()) && !availableIds.has(line.salesOrderItemId ?? ""),
      );
      const populatedItems = availableProducts.map((item) => {
        const existing = existingLines.find(line => line.salesOrderItemId === item.salesOrderItemId);
        return existing ?? {
          salesOrderItemId: item.salesOrderItemId,
          productId: item.productId,
          productCode: item.productCodeSnapshot,
          unit: item.unitSnapshot || "PC",
          description: item.description,
          quantity: remainingQty(item),
        };
      });
      if (removesLine) {
        setOrderReplacement({ number: detail.order.salesOrderNo, apply: () => applySalesOrder(detail, populatedItems, editing) });
      } else {
        applySalesOrder(detail, populatedItems, editing);
      }
    } catch {
      if (request === orderRequest.current) setFormError("Couldn’t load the sales order items. Select the order again to retry.");
    } finally {
      if (request === orderRequest.current) setOrderLoading(false);
    }
  }, [applySalesOrder]);

  const assignedToOptions = useMemo(() => {
    const assignees = new Map<string, string>();

    receipts.forEach((receipt) => {
      const key = getDeliveryAssigneeKey(receipt);
      if (assignees.has(key)) return;

      const name = receipt.deliveredBy.trim();
      assignees.set(
        key,
        name
          ? `${name}${receipt.deliveredByType === "external" ? " (External)" : ""}`
          : "Unassigned",
      );
    });

    return Array.from(assignees, ([value, label]) => ({ value, label })).sort(
      (a, b) => a.label.localeCompare(b.label),
    );
  }, [receipts]);

  const filteredReceipts = useMemo(
    () => {
      const filtered = receipts.filter((receipt) => {
        if (!matchesDeliverySearch(registerSearch, deliverySearchFields(receipt, deliveryReferenceDisplay(receipt), (code) => productNameByCode[code]))) return false;
        const matchesAssignee =
          assignedToFilter === "all" ||
          getDeliveryAssigneeKey(receipt) === assignedToFilter;
        if (!matchesAssignee) return false;

        if (linkedDocumentFilter !== "all" && !siLookup) return false;
        const hasLinkedSr = (siLookup?.get(receipt.drNumber) || []).length > 0;
        if (linkedDocumentFilter === "with-linked-sr") return hasLinkedSr;
        if (linkedDocumentFilter === "without-linked-sr") return !hasLinkedSr;
        return true;
      });

      return filtered.sort((a, b) => {
        const activityDifference =
          getReceiptActivityTime(b) - getReceiptActivityTime(a);
        return activityDifference || b.drNumber - a.drNumber;
      });
    },
    [assignedToFilter, linkedDocumentFilter, receipts, siLookup, registerSearch, productNameByCode],
  );

  const openEdit = useCallback((receipt: DeliveryReceiptSummary) => {
    editChanged.current = false;
    setFormError("");
    setInvalidField(null);
    setEditTarget(receipt);
  }, []);

  const openPreview = useCallback(async (receipt: DeliveryReceiptSummary) => {
    setPreviewingDr(receipt.drNumber);
    try {
      setViewDr(await deliveryService.getPreview(receipt.drNumber));
    } catch {
      toast.error("Couldn’t open the receipt. Try opening it again.");
    } finally {
      setPreviewingDr(null);
    }
  }, []);

  const invoiceAction = useCallback((receipt: InvoiceReceipt, inline = false) => {
    if (receipt.drNumber <= 0 || receipt.status === "draft") return null;
    if (!siLookup) {
      if (!canCreateInvoice(receipt)) return null;
      return invoiceLookupError
        ? inline ? <span className="text-xs text-muted-foreground">Lookup unavailable</span> : <Button variant="ghost" size="sm" onClick={loadLinkedInvoices}>Retry invoice lookup</Button>
        : <span role="status" className="text-xs text-muted-foreground">Checking invoices…</span>;
    }
    const linked = siLookup.get(receipt.drNumber) ?? [];
    const active = linked.filter(invoice => invoice.status !== "cancelled" && invoice.status !== "deleted");
    const linkedHref = `/dashboard/service-invoices?viewDR=${receipt.drNumber}`;
    const linkedLabel = inline ? `${linked.length} linked` : "View linked invoices";
    return (
      <div className={`flex flex-wrap items-center ${inline ? "gap-1" : "gap-2"}`}>
        {inline && active[0] && (linked.length === 1
          ? <Badge asChild variant="secondary"><a href={linkedHref} aria-label={`View linked invoice ${active[0].invoiceNo}`}>{active[0].invoiceNo}</a></Badge>
          : <Badge variant="secondary">{active[0].invoiceNo}</Badge>)}
        {linked.length > 0 && !(inline && linked.length === 1 && active.length === 1) && <Button asChild variant="outline" size="sm"><a href={linkedHref}>{linkedLabel}</a></Button>}
        {(!inline || active.length === 0) && canCreateInvoice(receipt) && (
          <Button variant="outline" size="sm" aria-label={inline ? `Create Service Invoice for DR ${receipt.drNumber}` : undefined} title={inline ? "Create Service Invoice" : undefined} onClick={() => {
            sessionStorage.setItem("siPrefill", JSON.stringify({ drNumber: receipt.drNumber, companyName: receipt.companyName }));
            router.push("/dashboard/service-invoices");
          }}>{inline ? "+ Invoice" : active.length > 0 ? "Create another invoice" : "Create Service Invoice"}</Button>
        )}
      </div>
    );
  }, [invoiceLookupError, loadLinkedInvoices, router, siLookup]);

  /* Table columns */
  const columns: ColumnDef<DeliveryReceiptSummary>[] = useMemo(
    () => [
      {
        accessorKey: "drNumber",
        meta: { className: "w-[7%]" },
        header: "DR No.",
        cell: ({ getValue }) => {
          const val = Number(getValue());
          if (val <= 0)
            return <span className="text-muted-foreground italic">Draft</span>;
          return (
            <span className="font-semibold tabular-nums">
              {String(getValue())}
            </span>
          );
        },
      },
      {
        accessorKey: "date",
        header: "Date",
        meta: { className: "w-[12%]" },
        cell: ({ row }) => {
          const raw = String(row.original.date ?? "");
          const d = new Date(raw + (raw.length === 10 ? "T00:00:00" : ""));
          const deliveredBy = String(row.original.deliveredBy ?? "").trim();
          const updated = getReceiptActivityTime(row.original);
          return (
            <div className="flex flex-col" title={updated ? `Last updated ${new Date(updated).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })}` : undefined}>
              <span>{Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "numeric" })}</span>
              {deliveredBy && <span className="text-xs text-muted-foreground">by {deliveredBy}</span>}
            </div>
          );
        },
      },
      {
        accessorKey: "companyName",
        header: "Customer",
        meta: { className: "w-[21%]" },
        cell: ({ row }) => <div className="line-clamp-2" title={row.original.companyName}>{row.original.companyName}</div>,
      },
      {
        id: "reference",
        accessorFn: (row) => deliveryReferenceDisplay(row),
        header: "Reference and invoices",
        enableSorting: false,
        meta: { className: "w-[17%]" },
        cell: ({ row }) => {
          const reference = deliveryReferenceDisplay(row.original);
          return (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {reference ? (
                <div className="max-w-full truncate" title={`${reference} · ${deliveryReferenceKindLabel(row.original)}`}>
                  <span className="font-medium tabular-nums">{reference}</span>{" "}
                  <span className="text-xs text-muted-foreground">{deliveryReferenceKindLabel(row.original)}</span>
                </div>
              ) : (
                <span className="text-muted-foreground italic">{siLookup?.get(row.original.drNumber)?.length ? "No SO/TR" : "Unlinked"}</span>
              )}
              {invoiceAction(row.original, true)}
            </div>
          );
        },
      },
      {
        id: "itemCount",
        header: "Items",
        meta: { className: "w-[23%]" },
        cell: ({ row }) => (
          <DeliveryItemSummary
            onMore={() => setViewItemsTarget(row.original)}
            items={row.original.items ?? []}
            date={row.original.date}
            status={row.original.status}
            requiresSerial={lineRequiresSerial}
            nameFor={(item) => item.description?.trim() || productNameByCode[item.productCode] || item.productCode}
            limit={1}
          />
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        meta: { className: "w-[10%]" },
        cell: ({ row }) => {
          const status = String(row.original.status || "created");
          const config = receiptStatuses[status as keyof typeof receiptStatuses];
          return (
            <div className="flex items-center gap-1">
              <Badge variant={config?.variant ?? "outline"}>{config?.label ?? status}</Badge>
              <ScanStatus compact link={row.original.scannedFileLink} label={`Open signed scan for DR ${row.original.drNumber}`} />
            </div>
          );
        },
      },
      {
        id: "lastUpdated",
        accessorFn: getReceiptActivityTime,
        // Desktop shows this as a hover detail on Date; phones keep the field.
        meta: { className: "hidden" },
        header: "Last Updated",
        cell: ({ row }) => {
          const updatedAt = row.original.updatedAt;
          const createdAt = row.original.createdAt;
          const timestamp = updatedAt || createdAt;

          if (!timestamp) {
            return <span className="text-muted-foreground italic">—</span>;
          }

          try {
            const date = new Date(timestamp);
            const dateStr = date.toLocaleDateString("en-PH", {
              year: "numeric",
              month: "short",
              day: "numeric",
            });
            const timeStr = date.toLocaleTimeString("en-PH", {
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            });
            return (
              <div className="flex flex-col text-xs">
                <span className="text-foreground">{dateStr}</span>
                <span className="text-xs text-muted-foreground">
                  {timeStr}
                </span>
              </div>
            );
          } catch {
            return <span className="text-muted-foreground italic">—</span>;
          }
        },
      },
      {
        id: "actions",
        header: "Actions",
        meta: { className: "w-[10%]" },
        cell: ({ row }) => {
          const receipt = row.original;
          const locked = ["completed", "deleted", "cancelled"].includes(receipt.status);
          const held = ["pending_approval", "rejected"].includes(receipt.status);
          const draft = receipt.status === "draft";
          const uploadAllowed = canUploadScans && receipt.drNumber > 0 && !draft;
          return (
            <div className="flex items-center gap-1">
              {draft ? (
                <Button variant="outline" size="sm" aria-label="Resume draft" onClick={() => openEdit(receipt)}>Resume</Button>
              ) : held ? (
                <Button variant="outline" size="sm" onClick={() => openEdit(receipt)}>Review</Button>
              ) : (
                <Button variant="outline" size="sm" disabled={previewingDr !== null} aria-label={`Open receipt DR ${receipt.drNumber}`} onClick={() => void openPreview(receipt)}>
                  {previewingDr === receipt.drNumber && <Loader2 className="h-4 w-4 animate-spin" />}
                  Open
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={`More actions for ${receipt.drNumber > 0 ? `DR ${receipt.drNumber}` : `${receipt.companyName} draft`}`}>
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={!receipt.items?.length} onSelect={() => setViewItemsTarget(receipt)}>View items</DropdownMenuItem>
                  {draft && <DropdownMenuItem disabled={previewingDr !== null} onSelect={() => void openPreview(receipt)}>Preview draft</DropdownMenuItem>}
                  {receipt.driveFileLink && <DropdownMenuItem asChild><a href={receipt.driveFileLink} target="_blank" rel="noopener noreferrer">Open Drive PDF</a></DropdownMenuItem>}
                  {uploadAllowed && <DropdownMenuItem disabled={scanUploading !== null} onSelect={() => {
                    setScanError("");
                    setScanFile(null);
                    setScanUploadTarget(receipt);
                  }}>{receipt.scannedFileLink ? "Replace signed scan" : "Upload signed scan"}</DropdownMenuItem>}
                  {receipt.status === "completed" && <DropdownMenuItem disabled={!receipt.items?.length} onSelect={() => setSerialsTarget(receipt)}>Edit serials</DropdownMenuItem>}
                  {!locked && !draft && !held && <DropdownMenuItem onSelect={() => openEdit(receipt)}>Edit receipt</DropdownMenuItem>}
                  {!locked && <DropdownMenuItem variant="destructive" onSelect={() => setDeleteTarget(receipt)}>Delete receipt</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    ],
    [previewingDr, invoiceAction, siLookup, lineRequiresSerial, productNameByCode, scanUploading, canUploadScans, openEdit, openPreview],
  );

  const openCreateModal = useCallback(() => {
    createChanged.current = false;
    setFilledOrder(null);
    setFormError("");
    setInvalidField(null);
    setContractReleaseCompanyId("");
    setSelectedCompany("");
    setDeliveryDate(manilaToday());
    setDrNo("");
    setPoNo("");
    setTrNo("");
    setSalesOrderId("");
    setNoChargeReason("");
    setNoChargeNote("");
    setReferenceMode(null);
    setDeliveredBy("");
    setComments("");
    setForCompanyId("");
    setLineItems([]);
    setManualRows(new Set());
    setContracts([]);
    setWarehouseId("");
    setModalOpen(true);
  }, []);

  function finishClosingEditor(editor: "create" | "edit") {
    ++orderRequest.current;
    setOrderLoading(false);
    setOrderReplacement(null);
    setFormError("");
    setCloseEditor(null);
    if (editor === "create") setModalOpen(false);
    else setEditTarget(null);
  }

  function requestEditorClose(editor: "create" | "edit") {
    if (creating || drafting || editSubmitting) return;
    if (editor === "create" ? createChanged.current : editChanged.current) setCloseEditor(editor);
    else finishClosingEditor(editor);
  }

  function flagField(id: string, message: string) {
    setFormError(message);
    setInvalidField(id);
    const target = document.getElementById(id);
    const control = target?.matches("button, input") ? target : target?.querySelector<HTMLElement>("button, input");
    control?.focus();
  }

  function fieldError(id: string) {
    return invalidField === id && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{formError}</p>;
  }

  function fieldErrorProps(id: string) {
    return { "aria-invalid": invalidField === id || undefined, "aria-describedby": invalidField === id ? `${id}-error` : undefined };
  }

  /* Deep link from a Sales Order: /dashboard/delivery-releases?salesOrderId=… */
  const salesOrderPrefillId = searchParams.get("salesOrderId");
  const consumedSalesOrderPrefill = useRef("");
  useEffect(() => {
    if (!salesOrderPrefillId || consumedSalesOrderPrefill.current === salesOrderPrefillId) return;
    consumedSalesOrderPrefill.current = salesOrderPrefillId;
    router.replace("/dashboard/delivery-releases", { scroll: false });
    salesOrderService
      .get(salesOrderPrefillId)
      .then((detail) => {
        if (detail.order.orderStatus !== "CONFIRMED") {
          toast.error("Only a confirmed Sales Order can be delivered.");
          return;
        }
        // The dropdown lists a limited page of confirmed orders; make sure this one is selectable.
        setSalesOrders((rows) => rows.some((row) => row.order.salesOrderId === detail.order.salesOrderId)
          ? rows
          : [...rows, { order: detail.order, itemsCount: detail.items.length, activeLines: detail.items.filter((item) => item.lineStatus === "ACTIVE").length, category: detail.category, hasDeliverable: detail.items.some(isDeliverableProductLine), fulfillmentPercent: 0, overdue: false, ageDays: 0 }]);
        openCreateModal();
        void selectSalesOrder(detail.order.salesOrderId, false, detail);
      })
      .catch(() => toast.error("Failed to load the Sales Order for the new DR."));
  }, [salesOrderPrefillId, router, openCreateModal, selectSalesOrder]);

  /* Deep link to one DR: ?view=<drNumber> opens its preview. */
  const viewDrNumber = searchParams.get("view");
  const consumedViewDr = useRef("");
  useEffect(() => {
    if (!viewDrNumber || consumedViewDr.current === viewDrNumber) return;
    consumedViewDr.current = viewDrNumber;
    router.replace("/dashboard/delivery-releases", { scroll: false });
    deliveryService.getPreview(Number(viewDrNumber)).then(setViewDr).catch(() => toast.error(`Failed to load DR #${viewDrNumber}.`));
  }, [viewDrNumber, router]);

  const addLineItem = () => {
    createChanged.current = true;
    setLineItems([...lineItems, { ...EMPTY_LINE_ITEM }]);
  };

  const updateLineItem = (index: number, field: keyof LineItem, value: any) => {
    createChanged.current = true;
    const updated = [...lineItems];
    if (field === "productCode") {
      const prod = products.find((p) => p.code === value);
      updated[index] = {
        ...updated[index],
        // A different product is no longer the Sales Order line it came from.
        salesOrderItemId: prod?.id && prod.id === updated[index].productId ? updated[index].salesOrderItemId : undefined,
        productId: prod?.id || "",
        productCode: value,
        unit: prod?.unit?.code || "PC",
        description: prod?.name || "",
      };
    } else {
      updated[index] = { ...updated[index], [field]: value };
    }
    setLineItems(updated);
  };

  const removeLineItem = (index: number) => {
    createChanged.current = true;
    setLineItems(lineItems.filter((_, i) => i !== index));
    setManualRows((prev) => {
      const next = new Set(prev);
      next.delete(index);
      const updated = new Set<number>();
      for (const v of next) updated.add(v > index ? v - 1 : v);
      return updated;
    });
  };

  /** Toasts the reason/note error for an incomplete No charge reference. */
  const noChargeIncomplete = (mode: DeliveryReferenceMode | null, reason: string, note: string): boolean => {
    if (mode !== "NO_CHARGE") return false;
    const error = resolveDeliveryReference({ referenceMode: mode, noChargeReason: reason, noChargeNote: note }).error;
    if (error) {
      flagField("create-reference", error);
    }
    return Boolean(error);
  };

  const handleSaveAndReview = async () => {
    setFormError("");
    setInvalidField(null);
    if (!selectedCompany) {
      flagField("create-customer", "Select a customer.");
      return;
    }
    if (!isContractRelease && !referenceMode) {
      flagField("create-reference", "Choose a reference type.");
      return;
    }
    if (!isContractRelease && noChargeIncomplete(referenceMode, noChargeReason, noChargeNote)) return;
    if (!preparedBy.trim()) {
      setFormError("The preparer’s name is required. Retry the lookup beside Prepared By.");
      return;
    }
    const selectedDriver = drivers.find((driver) => driver.value === deliveredBy);
    if (!selectedDriver) {
      flagField("create-delivered-by", "Choose who will deliver this receipt.");
      return;
    }
    if (!lineItems.some((li) => li.productCode || li.description.trim())) {
      flagField("create-add-item", "Add at least one item with a product or description.");
      return;
    }
    if (!deliveryDate) {
      flagField("create-delivery-date", "Select a delivery date.");
      return;
    }
    if (DR_STOCK_DEDUCTION && !warehouseId) {
      toast.error("Default warehouse is required.");
      return;
    }
    if (DR_STOCK_DEDUCTION && !sourcesComplete(lineItems.map((line) => ({ quantity: line.quantity, sources: linePartsOf(line, warehouseId) })))) {
      toast.error("Warehouse quantities must add up to each line's quantity.");
      return;
    }
    const approvalText = approvalPrompt(createStock.check, createStock.level, warehouseName, productNameOf);
    if (approvalText && !(await confirmApproval(approvalText))) return;

    setCreating(true);
    try {
      const reference = isContractRelease ? {} : referencePayload(referenceMode, salesOrderId, trNo, noChargeReason, noChargeNote);
      // Contract entitlements this DR releases: first Active item of the same
      // product. Never on a Sales Order or no-charge DR, and one agreement per DR.
      let contractLines: ContractLine[] = [];
      if (!reference.salesOrderId && reference.referenceMode !== "NO_CHARGE") {
        lineItems.forEach((row, index) => {
          if (!row.productCode || !(row.quantity > 0)) return;
          const match = forContracts.find(
            (c: any) =>
              c.status === "Active" &&
              (c.productId && row.productId
                ? c.productId === row.productId
                : String(c.productCode).toLowerCase() === row.productCode.toLowerCase()),
          );
          if (match) contractLines.push({ contractItemId: match.contractItemId, quantity: row.quantity, deliveryLineIndex: index });
        });
        const agreementOf = (line: ContractLine) => forContracts.find((c: any) => c.contractItemId === line.contractItemId)?.contractId;
        const firstAgreement = contractLines.length ? agreementOf(contractLines[0]) : "";
        if (contractLines.some((line) => agreementOf(line) !== firstAgreement)) {
          contractLines = contractLines.filter((line) => agreementOf(line) === firstAgreement);
          toast.warning(`Only ${firstAgreement} was counted; release other agreements on separate DRs.`);
        }
      }
      const payload = {
        companyId: selectedCompany,
        date: deliveryDate,
        drNumber: drNo ? parseInt(drNo, 10) : undefined,
        poNo,
        ...reference,
        preparedBy,
        deliveredBy: selectedDriver.label,
        deliveredById: selectedDriver.userId,
        deliveredByType: selectedDriver.type,
        deliveredByOptionId: selectedDriver.deliveryOptionId,
        comments,
        forCompanyId: effectiveForCompanyId || undefined,
        items: toDeliveryItems(lineItems, warehouseId),
        status: "created",
        warehouseId,
        contractLines,
      };

      const res = await deliveryService.createAndPopulateSheet(payload);
      // Stays until dismissed: a missed contract release must not vanish with the toast.
      if (res.contractReleaseError) toast.error(res.contractReleaseError, { duration: Infinity, closeButton: true });
      if (res.status === "pending_approval") {
        // Held for a manager: no print, no contract release until approved.
        toast.success("Sent for approval. It can be printed, and any contract release counts, once a manager approves it.");
        setModalOpen(false);
        fetchList();
        return;
      }
      toast.success("Delivery receipt recorded!");

      setDrResult(res);
      setModalOpen(false);
      fetchList();
    } catch (err: any) {
      setFormError(err.message || "Couldn’t save the delivery receipt. Try again.");
    } finally {
      setCreating(false);
    }
  };

  const handleSaveDraft = async () => {
    setFormError("");
    setInvalidField(null);
    if (!selectedCompany) {
      flagField("create-customer", "Select a customer to save the draft.");
      return;
    }
    if (!isContractRelease && !referenceMode) {
      flagField("create-reference", "Choose a reference type to save the draft.");
      return;
    }
    if (!isContractRelease && noChargeIncomplete(referenceMode, noChargeReason, noChargeNote)) return;
    setDrafting(true);
    try {
      const selectedDriver = drivers.find((driver) => driver.value === deliveredBy);
      const payload = {
        companyId: selectedCompany,
        date: deliveryDate,
        drNumber: drNo ? parseInt(drNo, 10) : undefined,
        poNo,
        ...(isContractRelease ? {} : referencePayload(referenceMode, salesOrderId, trNo, noChargeReason, noChargeNote)),
        preparedBy: preparedBy || "",
        deliveredBy: selectedDriver?.label || "",
        deliveredById: selectedDriver?.userId,
        deliveredByType: selectedDriver?.type,
        deliveredByOptionId: selectedDriver?.deliveryOptionId,
        comments,
        forCompanyId: effectiveForCompanyId || undefined,
        items: toDeliveryItems(lineItems, warehouseId),
        status: "draft",
        warehouseId: warehouseId || undefined,
      };
      await deliveryService.createAndPopulateSheet(payload);
      toast.success("Delivery receipt saved as draft.");
      setCloseEditor(null);
      setModalOpen(false);
      fetchList();
    } catch (err: any) {
      setCloseEditor(null);
      setFormError(err.message || "Couldn’t save the draft. Try again.");
    } finally {
      setDrafting(false);
    }
  };

  const handleOpenQuickAddProduct = (
    searchText: string,
    mode: "create" | "edit",
    index: number,
  ) => {
    setQuickAddCategoryId("");
    setQuickAddName(searchText || "");
    setQuickAddUnit("PC");
    setQuickAddContext({ mode, index });
    setQuickAddProductOpen(true);
  };

  const handleQuickAddSave = async () => {
    if (!quickAddName.trim()) {
      toast.error("Product Name is required.");
      return;
    }
    if (!quickAddCategoryId) {
      toast.error("Please select a product category.");
      return;
    }
    setQuickAddSaving(true);
    try {
      const category = productCategories.find(
        (c) => String(c.id) === quickAddCategoryId,
      ) || {
        id: quickAddCategoryId,
        code: "",
        name: quickAddCategoryId,
      };

      const created = await productService.create({
        code: "",
        name: quickAddName.trim(),
        category,
        description: "",
        unit: { id: quickAddUnit, code: quickAddUnit, name: quickAddUnit },
        costPerUnit: 0,
        pricePerUnit: 0,
        supplier: {
          id: "",
          row: 0,
          companyId: "",
          companyType: "Supplier",
          companyName: "",
          tin: "",
          address: "",
          latitude: undefined,
          longitude: undefined,
          status: "active",
        },
      });

      const pData = await productService.getAll();
      setProducts(Array.isArray(pData) ? pData : []);

      if (quickAddContext) {
        const code = created?.code || "";
        const unit = created?.unit?.code || quickAddUnit;
        const description =
          created?.name || created?.description || quickAddName.trim();

        if (quickAddContext.mode === "create") {
          setLineItems((prev) =>
            prev.map((item, i) =>
              i === quickAddContext.index
                ? { ...item, productCode: code, unit, description }
                : item,
            ),
          );
        } else {
          setEditLineItems((prev) =>
            prev.map((item, i) =>
              i === quickAddContext.index
                ? { ...item, productCode: code, unit, description }
                : item,
            ),
          );
        }
      }

      toast.success(`Product "${quickAddName.trim()}" added.`);
      setQuickAddProductOpen(false);
      setQuickAddContext(null);
    } catch (err: any) {
      toast.error(err?.response?.data?.error || "Failed to add product.");
    } finally {
      setQuickAddSaving(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || submitting) return;
    setSubmitting(true);
    try {
      await deliveryService.delete(deleteTarget.drNumber);
      toast.success(
        deleteTarget.drNumber > 0
          ? `DR #${deleteTarget.drNumber} deleted.`
          : `Draft DR deleted.`,
      );
      setDeleteTarget(null);
      fetchList();
    } catch (err: any) {
      toast.error(err.message || "Failed to delete delivery receipt.");
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (editTarget) {
      setFilledOrder(null);
      setEditDate(editTarget.date);
      setEditPoNo(editTarget.poNo);
      setEditReferenceMode(referenceModeForRecord(editTarget));
      setEditTrNo(legacyTrNumberForRecord(editTarget));
      setEditSalesOrderId(editTarget.salesOrderId || "");
      setEditNoChargeReason(editTarget.noChargeReason || "");
      setEditNoChargeNote(editTarget.noChargeNote || "");
      setEditComments(editTarget.comments);
      setEditForCompanyId(editTarget.forCompanyId || "");
      setEditCompanyId(editTarget.companyId || "");
      setEditDeliveredBy(
        editTarget.deliveredById
          ? `user:${editTarget.deliveredById}`
          : editTarget.deliveredByOptionId
            ? `external:${editTarget.deliveredByOptionId}`
            : drivers.find((driver) => driver.label === editTarget.deliveredBy)?.value || "",
      );
      setEditStatus(editTarget.status || "created");
      setEditWarehouseId(drUsesStock(editTarget) ? editTarget.warehouseId || "" : "");
      setEditLineItems(
        editTarget.items.map((item) => ({
          productId: item.productId || "",
          deliveryReceiptItemId: item.deliveryReceiptItemId,
          salesOrderItemId: item.salesOrderItemId,
          productCode: item.productCode,
          unit: item.unit,
          description: item.description,
          quantity: item.quantity,
          serialText: formatSerialCell(item.serialNumbers ?? []),
          sources: item.sources?.length ? storedSources(item.sources, editTarget.warehouseId || "") : undefined,
        })),
      );
      const manual = new Set<number>();
      editTarget.items.forEach((item, i) => {
        if (!item.productCode && item.description?.trim()) manual.add(i);
      });
      setEditManualRows(manual);
    }
  }, [editTarget]);

  const addEditLineItem = () => {
    editChanged.current = true;
    setEditLineItems((prev) => [...prev, { ...EMPTY_LINE_ITEM }]);
  };
  const removeEditLineItem = (idx: number) => {
    editChanged.current = true;
    setEditLineItems((prev) => prev.filter((_, i) => i !== idx));
    setEditManualRows((prev) => {
      const updated = new Set<number>();
      for (const v of prev) updated.add(v > idx ? v - 1 : v);
      return updated;
    });
  };
  const updateEditLineItem = (
    idx: number,
    field: keyof LineItem,
    value: LineItem[keyof LineItem],
  ) => {
    editChanged.current = true;
    setEditLineItems((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        if (field !== "productCode") return { ...item, [field]: value };
        const product = products.find((p) => p.code === value);
        // A different product is no longer the Sales Order line it came from.
        const salesOrderItemId = product?.id && product.id === item.productId ? item.salesOrderItemId : undefined;
        return { ...item, salesOrderItemId, productCode: String(value), productId: product?.id || "", unit: product?.unit?.code || "PC", description: product?.name || "" };
      }),
    );
  };

  const handleEditSave = async () => {
    if (!editTarget) return;
    setFormError("");
    setInvalidField(null);
    if (!editDate && editStatus !== "draft") {
      setCloseEditor(null);
      flagField("edit-delivery-date", "Select a delivery date.");
      return;
    }
    const selectedDriver = drivers.find((driver) => driver.value === editDeliveredBy);
    if (!selectedDriver && !["draft", "cancelled"].includes(editStatus)) {
      setCloseEditor(null);
      flagField("edit-delivered-by", "Choose who will deliver this receipt.");
      return;
    }
    setEditSubmitting(true);
    try {
      // The engaged reference mode must be complete: switching to the legacy TR
      // mode must not silently drop the stored link, and the Sales Order mode
      // needs a selected order.
      if (editReferenceMode === "TR_NUMBER" && !editTrNo.trim() && editTarget.salesOrderId) {
        throw new Error("Enter a TR Number to replace the linked Sales Order, or switch the reference back to Sales Order.");
      }
      if (editReferenceMode === "SALES_ORDER" && !editSalesOrderId && editTarget.trNo && !editTarget.salesOrderId) {
        throw new Error("Select a Sales Order, or switch the reference back to Legacy TR Number.");
      }
      if (editReferenceMode === "NO_CHARGE") {
        const error = resolveDeliveryReference({ referenceMode: "NO_CHARGE", noChargeReason: editNoChargeReason, noChargeNote: editNoChargeNote }).error;
        if (error) throw new Error(error);
      }
      if (!["draft", "cancelled"].includes(editStatus)) {
        const lines = editLineItems.filter((li) => li.productCode || li.description.trim());
        if (editWarehouseId && !sourcesComplete(lines.map((li) => ({ quantity: li.quantity, sources: linePartsOf(li, editWarehouseId) })))) {
          throw new Error("Warehouse quantities must add up to each line's quantity.");
        }
        const approvalText = approvalPrompt(editStock.check, editStock.level, warehouseName, productNameOf);
        if (approvalText && !(await confirmApproval(approvalText))) return;
      }
      const payload = {
        date: editDate,
        poNo: editPoNo,
        ...(editCompanyId && editCompanyId !== editTarget.companyId ? { companyId: editCompanyId } : {}),
        warehouseId: editWarehouseId || undefined,
        ...referencePayload(editReferenceMode, editSalesOrderId, editTrNo, editNoChargeReason, editNoChargeNote),
        comments: editComments,
        forCompanyId: editForCompanyId,
        deliveredBy: selectedDriver?.label ?? editTarget.deliveredBy,
        deliveredById: selectedDriver?.userId ?? (selectedDriver ? "" : editTarget.deliveredById),
        deliveredByType: selectedDriver?.type ?? editTarget.deliveredByType,
        deliveredByOptionId: selectedDriver?.deliveryOptionId ?? (selectedDriver ? "" : editTarget.deliveredByOptionId),
        status: editStatus,
        items: editLineItems
          .filter((li) => li.productCode || li.description.trim())
          .map((li) => ({
            productId: li.productId,
            deliveryReceiptItemId: li.deliveryReceiptItemId,
            salesOrderItemId: li.salesOrderItemId,
            productCode: li.productCode,
            unit: li.unit,
            description: li.description,
            quantity: li.quantity,
            serialNumbers: parseSerialInput(li.serialText ?? ""),
            sources: linePartsOf(li, editWarehouseId),
          })),
      };
      const res = await deliveryService.update(editTarget.drNumber, payload);
      const updatedDrNumber = res?.drNumber ?? editTarget.drNumber;
      toast.success(
        updatedDrNumber > 0
          ? `DR #${updatedDrNumber} updated.`
          : `Draft DR updated.`,
      );
      if (res?.contractReleaseError) toast.error(res.contractReleaseError, { duration: Infinity, closeButton: true });

      if (res?.status === "pending_approval") {
        toast.message("Sent for approval. It can be printed once a manager approves it.");
      } else if (updatedDrNumber > 0 && ["created", "printed", "completed"].includes(res.status)) {
        try {
          await deliveryService.savePdfToDrive(updatedDrNumber, res?.companyName || editTarget.companyName, editDate);
        } catch {
          toast.warning("Receipt saved. The Drive PDF could not be updated.", {
            duration: Infinity,
            closeButton: true,
            action: { label: "Open receipt", onClick: () => void openPreview(res) },
          });
        }
      }

      setCloseEditor(null);
      setEditTarget(null);
      fetchList();
    } catch (err: any) {
      setCloseEditor(null);
      setFormError(err.message || "Couldn’t update the delivery receipt. Try again.");
    } finally {
      setEditSubmitting(false);
    }
  };

  const hasFilters = Boolean(registerSearch.trim()) || registerStatus !== "all" || assignedToFilter !== "all" || linkedDocumentFilter !== "all";

  return (
    <>
      <Dialog open={scanUploadTarget !== null} onOpenChange={(open) => {
        if (!open && scanUploading === null) setScanUploadTarget(null);
      }}>
        <DialogContent showCloseButton={scanUploading === null}>
          <DialogHeader>
            <DialogTitle>{scanUploadTarget?.scannedFileLink ? "Replace signed scan" : "Upload signed scan"}</DialogTitle>
            <DialogDescription>DR #{scanUploadTarget?.drNumber} · {scanUploadTarget?.companyName}</DialogDescription>
          </DialogHeader>
          {scanUploadTarget?.scannedFileLink && (
            <a className="text-sm underline underline-offset-4" href={scanUploadTarget.scannedFileLink} target="_blank" rel="noopener noreferrer">Open current signed scan</a>
          )}
          <p className="text-sm">Uploading a signed scan marks an issued receipt as completed and returns it in the Document Tracker. {scanUploadTarget?.scannedFileLink && "The selected file will replace the current scan."}</p>
          <div className="space-y-2">
            <Label htmlFor="signed-scan-file">Signed scan</Label>
            <Input id="signed-scan-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={scanUploading !== null} onChange={event => {
              setScanFile(event.target.files?.[0] ?? null);
              setScanError("");
            }} />
          </div>
          {scanError && <p role="alert" className="text-sm text-destructive">{scanError}</p>}
          <DialogFooter className="flex-col sm:flex-row">
            <Button variant="outline" disabled={scanUploading !== null} onClick={() => setScanUploadTarget(null)}>Cancel</Button>
            <Button disabled={!scanFile || scanUploading !== null} onClick={() => void handleScanUpload()}>
              {scanUploading !== null ? "Uploading..." : scanUploadTarget?.scannedFileLink ? "Replace signed scan" : "Upload signed scan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <BulkScanUploadDialog
        confirmDiscard
        open={bulkScanOpen}
        onOpenChange={setBulkScanOpen}
        profile={DELIVERY_RECEIPT_PROFILE}
        title="Bulk upload scanned DRs"
        documentLabel="Delivery Receipts"
        numberLabel="DR No."
        records={bulkScanRecords}
        upload={deliveryService.uploadScanned}
        onSaved={fetchList}
      />
      <div className="dr-register space-y-3 min-w-0">
        <DocumentRegisterHeader
          title="Delivery Receipts"
          loading={loading && receipts.length === 0}
          actions={<div className="flex flex-wrap gap-2">
            {canUploadScans && <Button variant="outline" onClick={() => setBulkScanOpen(true)}><FileStack className="mr-2 h-4 w-4" />Bulk upload scans</Button>}
            <Button onClick={openCreateModal}><Plus className="mr-2 h-4 w-4" />Create New</Button>
          </div>}
          cards={[
            { label: "Total", count: filteredReceipts.length, selected: registerStatus === "all", onClick: () => setRegisterStatus("all") },
            ...(["created", "printed", "completed", "draft", "pending_approval", "rejected", "cancelled", "deleted"] as const)
              .map(status => ({ status, count: filteredReceipts.filter(receipt => (receipt.status || "created") === status).length }))
              // The everyday statuses always show; the rest only when there is something in them.
              .filter(({ status, count }) => count > 0 || registerStatus === status || ["created", "completed", "draft", "cancelled"].includes(status))
              .map(({ status, count }) => ({ label: receiptStatuses[status].label, count, selected: registerStatus === status, onClick: () => setRegisterStatus(status) })),
          ]}
        />
        {listError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
          <span>{receipts.length ? "Couldn’t refresh delivery receipts. Showing the last loaded results." : "Couldn’t load delivery receipts."}</span>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void fetchList()}>Retry</Button>
        </div>}
        {invoiceLookupError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
          <span>Couldn’t load linked service invoices.</span>
          <Button variant="outline" size="sm" onClick={loadLinkedInvoices}>Retry invoice lookup</Button>
        </div>}
        <EntityTable
          mobileLayout={{ primary: ["drNumber", "companyName", "reference", "status", "date", "itemCount"], labels: { drNumber: "DR number", companyName: "Customer", reference: "Reference and invoices", status: "Status", date: "Delivery date", itemCount: "Items", lastUpdated: "Last updated", actions: "Actions" }, renderTitle: receipt => receipt.drNumber > 0 ? `DR #${receipt.drNumber}` : "Draft receipt" }}
          title="Delivery receipts"
          hideHeader
          hideTransferButtons
          compact
          sortableHeaders
          searchHint="Search DR no., reference, product, or serial"
          onClearFilters={hasFilters ? () => {
            setRegisterStatus("all");
            setAssignedToFilter("all");
            setLinkedDocumentFilter("all");
            setRegisterSearch("");
          } : undefined}
          columns={columns}
          data={filteredReceipts.filter(receipt => registerStatus === "all" || (receipt.status || "created") === registerStatus)}
          searchValue={registerSearch}
          onSearchChange={setRegisterSearch}
          loading={(loading && receipts.length === 0) || (linkedDocumentFilter !== "all" && !siLookup && !invoiceLookupError)}
          emptyState={<span role="status">{listError && !receipts.length ? "Retry to load the register." : invoiceLookupError && linkedDocumentFilter !== "all" ? "Retry the invoice lookup to use this filter." : hasFilters ? "No delivery receipts match your filters." : "No delivery receipts yet."}</span>}
          toolbarFilters={
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground whitespace-nowrap">
                  Delivered by
                </span>
                <Select value={assignedToFilter} onValueChange={setAssignedToFilter}>
                  <SelectTrigger
                    className="h-8 w-full sm:w-[150px]"
                    aria-label="Delivered by"
                  >
                    <SelectValue placeholder="Everyone" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Everyone</SelectItem>
                    {assignedToOptions.map((assignee) => (
                      <SelectItem key={assignee.value} value={assignee.value}>
                        {assignee.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground whitespace-nowrap">
                  Service invoice
                </span>
                <Select
                  value={linkedDocumentFilter}
                  onValueChange={setLinkedDocumentFilter}
                  disabled={!siLookup}
                >
                  <SelectTrigger
                    className="h-8 w-full sm:w-[150px]"
                    aria-label="Filter delivery receipts by linked document type"
                  >
                    <SelectValue placeholder="Any invoice link" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Any invoice link</SelectItem>
                    <SelectItem value="with-linked-sr">With linked invoice</SelectItem>
                    <SelectItem value="without-linked-sr">
                      Without linked invoice
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </>
          }
        />
      </div>

      {/* Create DR Dialog */}
      <Dialog open={modalOpen} onOpenChange={(open) => { if (!open) requestEditorClose("create"); }}>
        <DialogContent
          className="dr-form sm:max-w-[80vw] max-h-[90dvh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Create delivery receipt</DialogTitle>
            <DialogDescription>Choose the customer and reference, then add the items and delivery details.</DialogDescription>
          </DialogHeader>

          <fieldset className="min-w-0 space-y-6" disabled={orderLoading || creating || drafting} onChangeCapture={() => { createChanged.current = true; }}>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
              <div className="space-y-1.5 md:col-span-6">
                <Label htmlFor="create-customer">
                  Customer name <span className="text-destructive">*</span>
                </Label>
                <SearchableSelect
                  value={selectedCompany}
                  triggerProps={{ id: "create-customer", "aria-label": "Customer name", ...fieldErrorProps("create-customer") }}
                  onValueChange={(v) => { createChanged.current = true; setSelectedCompany(v); setForCompanyId(""); }}
                  options={companyOptions}
                  placeholder="Select Customer"
                />
                {fieldError("create-customer")}
              </div>
              <div className="space-y-2 md:col-span-3">
                <Label htmlFor="create-dr-number">DR No. (optional)</Label>
                <Input
                  id="create-dr-number"
                  type="number"
                  min="1"
                  value={drNo}
                  onChange={(e) => setDrNo(e.target.value)}
                  onBlur={(e) => {
                    const val = e.target.value.trim();
                    if (!val) return;
                    const num = parseInt(val, 10);
                    if (isNaN(num) || num <= 0) return;
                    const existing = receipts.filter((r) => r.drNumber > 0);
                    if (existing.some((r) => r.drNumber === num)) {
                      toast.error(`DR #${num} already exists.`);
                      setDrNo("");
                    }
                  }}
                  placeholder="Auto-generated"
                />
              </div>
              <div className="space-y-2 md:col-span-3">
                <Label htmlFor="create-delivery-date">
                  Date <span className="text-destructive">*</span>
                </Label>
                <DatePickerInput id="create-delivery-date" {...fieldErrorProps("create-delivery-date")} required value={deliveryDate} onChange={(date) => { createChanged.current = true; setDeliveryDate(date); }} />
                {fieldError("create-delivery-date")}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {DR_STOCK_DEDUCTION && <WarehouseSelect value={warehouseId} onChange={(id) => { createChanged.current = true; setWarehouseId(id); }} warehouses={warehouses} />}
            </div>

            <div id="create-reference" className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {isContractRelease ? <p className="text-sm text-muted-foreground">This delivery receipt is created from a contract. No Sales Order or TR Number is needed.</p> : <DeliveryReleaseReferenceField
                mode={referenceMode}
                onModeChange={(mode) => changeReferenceMode(mode)}
                salesOrderId={salesOrderId}
                onSalesOrderIdChange={(value) => void selectSalesOrder(value, false, undefined, lineItems)}
                salesOrderOptions={salesOrderOptions}
                trNo={trNo}
                onTrNoChange={setTrNo}
                selectedSalesOrderNo={salesOrderNumberById.get(salesOrderId)}
                salesOrderNotes={prefillNotesFor(salesOrderId)}
                noChargeReason={noChargeReason}
                onNoChargeReasonChange={(reason) => { createChanged.current = true; setNoChargeReason(reason); }}
                noChargeNote={noChargeNote}
                onNoChargeNoteChange={setNoChargeNote}
                disabled={creating || drafting || orderLoading}
              />}
              <div className="space-y-2">
                <Label htmlFor="create-po">PO number</Label>
                <Input
                  id="create-po"
                  value={poNo}
                  disabled={!isContractRelease && referenceMode !== "TR_NUMBER" && referenceMode !== "NO_CHARGE"}
                  onChange={(e) => setPoNo(e.target.value)}
                  placeholder="e.g. PO-10293"
                />
              </div>
            </div>

            {/* Products Section - Create DR */}
            {fieldError("create-reference")}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2 justify-between items-center">
                <Label className="text-base font-semibold">
                  Products / Consumables
                </Label>
                <Button id="create-add-item" {...fieldErrorProps("create-add-item")} size="sm" variant="outline" onClick={addLineItem}>
                  <Plus className="h-4 w-4 mr-1" /> Add Item
                </Button>
              </div>

              {fieldError("create-add-item")}
              {lineItems.length > 0 && (
                <div className="hidden md:flex gap-2 items-center text-xs font-semibold text-muted-foreground px-1">
                  <div className="dr-description flex-1 min-w-0 md:min-w-[200px]">Item / Description</div>
                  <div className="w-10 shrink-0" />
                  <div className="w-28 shrink-0">Unit</div>
                  <div className="w-24 shrink-0">Qty</div>
                  <div className="w-10 shrink-0" />
                </div>
              )}

              {lineItems.map((item, idx) => (
                <Fragment key={idx}>
                <div className="dr-item-row flex gap-2 items-center">
                  <span className="dr-item-label md:hidden">Item {idx + 1}</span>
                  {manualRows.has(idx) ? (
                    <>
                      <Input
                        className="dr-description flex-1 min-w-0 md:min-w-[200px]"
                        value={item.description}
                        onChange={(e) =>
                          updateLineItem(idx, "description", e.target.value)
                        }
                        aria-label={`Description for item ${idx + 1}`}
                        placeholder="Type item name / description"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="w-10 shrink-0"
                        title="Switch to product selector"
                        onClick={() => {
                          setManualRows((prev) => {
                            const next = new Set(prev);
                            next.delete(idx);
                            return next;
                          });
                        }}
                      >
                        <Search className="h-4 w-4" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="dr-description flex-1 min-w-0 md:min-w-[200px]">
                        <SearchableSelect
                          value={item.productCode}
                          onValueChange={(v) =>
                            updateLineItem(idx, "productCode", v)
                          }
                          options={productOptions}
                          placeholder="Select Product"
                          onAddOption={(searchText) =>
                            handleOpenQuickAddProduct(searchText, "create", idx)
                          }
                          addOptionLabel="+ Add Product"
                        />
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="w-10 shrink-0"
                        title="Type manually"
                        onClick={() => {
                          setManualRows((prev) => new Set(prev).add(idx));
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                  <div className="w-28 shrink-0">
                    <span className="block text-xs text-muted-foreground md:hidden">Unit</span>
                    <SearchableSelect
                      value={item.unit}
                      onValueChange={(v) => updateLineItem(idx, "unit", v)}
                      options={unitOptionsFor(item.unit)}
                      placeholder="Unit"
                      searchPlaceholder="Search units..."
                    />
                  </div>
                  <label className="w-24 shrink-0"><span className="block text-xs text-muted-foreground md:hidden">Quantity</span><Input
                    aria-label={`Quantity for item ${idx + 1}`}
                    className="w-24 shrink-0"
                    type="number"
                    min="1"
                    value={item.quantity}
                    onChange={(e) =>
                      updateLineItem(
                        idx,
                        "quantity",
                        parseInt(e.target.value) || 1,
                      )
                    }
                  /></label>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Remove item ${idx + 1}`}
                    className="w-10 text-destructive shrink-0"
                    onClick={() => removeLineItem(idx)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <DeliverySerialInput
                  index={idx}
                  value={item.serialText ?? ""}
                  quantity={item.quantity}
                  requiresSerial={lineRequiresSerial(item)}
                  onChange={(v) => updateLineItem(idx, "serialText", v)}
                />
                {DR_STOCK_DEDUCTION && <LineSources
                  value={linePartsOf(item, warehouseId)}
                  onChange={(next) => updateLineItem(idx, "sources", storedSources(next, warehouseId))}
                  quantity={item.quantity}
                  warehouses={warehouses}
                  check={createStock.check}
                  productId={productIdOf(item)}
                  productName={productNameOf(productIdOf(item))}
                />}
                </Fragment>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="create-prepared-by">
                  Prepared by <span className="text-destructive">*</span>
                </Label>
                <Input id="create-prepared-by" value={preparedBy} readOnly aria-describedby={preparedByState === "ready" ? undefined : "preparer-lookup"} />
                {preparedByState === "loading" && <p id="preparer-lookup" role="status" className="text-sm text-muted-foreground">Looking up your name...</p>}
                {preparedByState === "error" && <div id="preparer-lookup" className="flex flex-wrap items-center gap-2 text-sm">
                  <span role="alert">Could not load your name.</span>
                  <Button variant="outline" size="sm" onClick={() => {
                    setPreparedByState("loading");
                    loadPreparedBy();
                  }}>Retry lookup</Button>
                </div>}
              </div>
              <div className="space-y-1.5 w-full">
                <Label htmlFor="create-delivered-by">
                  Delivered by <span className="text-destructive">*</span>
                </Label>
                <SearchableSelect
                  value={deliveredBy}
                  triggerProps={{ id: "create-delivered-by", "aria-label": "Delivered by", ...fieldErrorProps("create-delivered-by") }}
                  onValueChange={(value) => { createChanged.current = true; setDeliveredBy(value); }}
                  options={driverOptions}
                  placeholder="Select Personnel"
                />
                {fieldError("create-delivered-by")}
              </div>
            </div>

            {forOptions.length > 0 && (
              <div className="space-y-2">
                <Label htmlFor="create-for-client">FOR (client)</Label>
                <SearchableSelect
                  triggerProps={{ id: "create-for-client" }}
                  value={effectiveForCompanyId || "__none__"}
                  onValueChange={(v) => { createChanged.current = true; setForCompanyId(v === "__none__" ? "" : v); }}
                  options={[{ value: "__none__", label: "None" }, ...forOptions]}
                  placeholder="Select client"
                />
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="create-comments">Comments / special instructions</Label>
              <Textarea id="create-comments"
                rows={3}
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                placeholder="e.g. MONTHLY PMS FOR THE MONTH OF AUGUST"
              />
            </div>

            {selectedCompany && forContracts.length > 0 && (
              <Card>
                <CardContent className="pt-4 space-y-2">
                  {forContracts.map((c, i) => (
                    <div
                      key={i}
                      className="p-3 border rounded-lg space-y-1 bg-muted/40 text-sm"
                    >
                      <div className="font-semibold text-primary">
                        {c.productName}
                      </div>
                      <div className="flex justify-between text-xs text-muted-foreground">
                        <span>
                          Entitled: {c.entitledQty} {c.unit} / {c.frequency}
                        </span>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
          </fieldset>

          <SkippedStockNotice check={createStock.check} warehouseName={warehouseName} productName={productNameOf} />

          {formError && !invalidField && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{formError}</p>}
          {orderLoading && <p role="status" className="text-sm text-muted-foreground">Loading sales order items...</p>}
          <p className="text-sm text-muted-foreground">{isContractRelease ? "A draft needs a customer." : "A draft needs a customer and reference."} Save and review issues the receipt or sends it for approval. You can print from the preview.</p>
          <DialogFooter className="flex-col sm:flex-row">
            <Button
              variant="outline"
              onClick={() => requestEditorClose("create")}
              disabled={drafting || creating || orderLoading}
            >
              Cancel
            </Button>
            <Button
              variant="outline"
              onClick={handleSaveDraft}
              disabled={drafting || creating || orderLoading}
            >
              {drafting ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              Save Draft
            </Button>
            <Button
              onClick={handleSaveAndReview}
              disabled={drafting || creating || orderLoading || preparedByState !== "ready"}
            >
              {creating ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              Save and review
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeliveryReceiptPreviewModal
        key={drResult?.drNumber ?? "new-dr"}
        dr={drResult}
        invoiceAction={drResult ? invoiceAction(drResult) : null}
        open={!!drResult}
        onOpenChange={(v) => {
          if (!v) setDrResult(null);
        }}
        onSaved={() => { void fetchList(); }}
      />

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        title="Delete delivery receipt"
        description={`Are you sure you want to delete DR ${deleteTarget && deleteTarget.drNumber > 0 ? `#${deleteTarget.drNumber}` : "Draft"}? This action cannot be undone.`}
        onConfirm={handleDeleteConfirm}
        onClose={() => setDeleteTarget(null)}
      />

      {/* Edit DR Dialog */}
      <Dialog
        open={!!editTarget}
        onOpenChange={(v) => {
          if (!v) requestEditorClose("edit");
        }}
      >
        <DialogContent
          className="dr-form sm:max-w-[80vw] max-h-[90dvh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              {editTarget && editTarget.drNumber > 0
                ? `Edit DR #${editTarget.drNumber}`
                : `Edit Draft DR`}
            </DialogTitle>
          </DialogHeader>
          <fieldset className="min-w-0 space-y-6" disabled={orderLoading || editSubmitting} onChangeCapture={() => { editChanged.current = true; }}>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-customer">Customer</Label>
                <SearchableSelect
                  value={editCompanyId}
                  triggerProps={{ id: "edit-customer", "aria-label": "Customer name" }}
                  onValueChange={(v) => {
                    if (v === editCompanyId) return;
                    editChanged.current = true;
                    setEditCompanyId(v);
                    // The FOR client belongs to the old customer; a linked Sales Order must still match.
                    setEditForCompanyId("");
                    if (editReferenceMode === "SALES_ORDER" && editSalesOrderId && editSalesOrderId !== editTarget?.salesOrderId) {
                      setEditSalesOrderId("");
                    }
                  }}
                  options={companyOptions}
                  placeholder="Select Customer"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-delivery-date">
                  Date <span className="text-destructive">*</span>
                </Label>
                <DatePickerInput id="edit-delivery-date" {...fieldErrorProps("edit-delivery-date")} required value={editDate} onChange={(date) => { editChanged.current = true; setEditDate(date); }} />
                {fieldError("edit-delivery-date")}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {drUsesStock(editTarget) && <WarehouseSelect
                value={editWarehouseId}
                onChange={(id) => { editChanged.current = true; setEditWarehouseId(id); }}
                warehouses={warehouses}
                required={Boolean(editTarget && (editTarget.warehouseId || editTarget.drNumber <= 0))}
              />}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <DeliveryReleaseReferenceField
                mode={editReferenceMode}
                onModeChange={(mode) => changeReferenceMode(mode, true)}
                salesOrderId={editSalesOrderId}
                onSalesOrderIdChange={(value) => void selectSalesOrder(value, true, undefined, editLineItems)}
                salesOrderOptions={salesOrderOptions}
                trNo={editTrNo}
                onTrNoChange={setEditTrNo}
                selectedSalesOrderNo={salesOrderNumberById.get(editSalesOrderId)}
                salesOrderNotes={prefillNotesFor(editSalesOrderId, editTarget?.drNumber)}
                noChargeReason={editNoChargeReason}
                onNoChargeReasonChange={(reason) => { editChanged.current = true; setEditNoChargeReason(reason); }}
                noChargeNote={editNoChargeNote}
                onNoChargeNoteChange={setEditNoChargeNote}
                disabled={editSubmitting || orderLoading}
              />
              <div className="space-y-2">
                <Label htmlFor="edit-po">PO number</Label>
                <Input
                  id="edit-po"
                  value={editPoNo}
                  disabled={editReferenceMode !== "TR_NUMBER" && editReferenceMode !== "NO_CHARGE"}
                  onChange={(e) => setEditPoNo(e.target.value)}
                />
              </div>
            </div>

            {/* Products Section - Edit DR */}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2 justify-between items-center">
                <Label className="text-base font-semibold">
                  Products / Consumables
                </Label>
                <Button size="sm" variant="outline" onClick={addEditLineItem}>
                  <Plus className="h-4 w-4 mr-1" /> Add Item
                </Button>
              </div>

              {editLineItems.length > 0 && (
                <div className="hidden md:flex gap-2 items-center text-xs font-semibold text-muted-foreground px-1">
                  <div className="dr-description flex-1 min-w-0 md:min-w-[200px]">Item / Description</div>
                  <div className="w-10 shrink-0" />
                  <div className="w-28 shrink-0">Unit</div>
                  <div className="w-24 shrink-0">Qty</div>
                  <div className="w-10 shrink-0" />
                </div>
              )}

              {editLineItems.map((item, idx) => (
                <Fragment key={idx}>
                <div className="dr-item-row flex gap-2 items-center">
                  <span className="dr-item-label md:hidden">Item {idx + 1}</span>
                  {editManualRows.has(idx) ? (
                    <>
                      <Input
                        className="dr-description flex-1 min-w-0 md:min-w-[200px]"
                        value={item.description}
                        onChange={(e) =>
                          updateEditLineItem(idx, "description", e.target.value)
                        }
                        aria-label={`Description for item ${idx + 1}`}
                        placeholder="Type item name / description"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="w-10 shrink-0"
                        title="Switch to product selector"
                        onClick={() =>
                          setEditManualRows((prev) => {
                            const next = new Set(prev);
                            next.delete(idx);
                            return next;
                          })
                        }
                      >
                        <Search className="h-4 w-4" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="dr-description flex-1 min-w-0 md:min-w-[200px]">
                        <SearchableSelect
                          value={item.productCode}
                          onValueChange={(v) =>
                            updateEditLineItem(idx, "productCode", v)
                          }
                          options={productOptions}
                          placeholder="Select Product"
                          onAddOption={(searchText) =>
                            handleOpenQuickAddProduct(searchText, "edit", idx)
                          }
                          addOptionLabel="+ Add Product"
                        />
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="w-10 shrink-0"
                        title="Type manually"
                        onClick={() =>
                          setEditManualRows((prev) => new Set(prev).add(idx))
                        }
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                  <div className="w-28 shrink-0">
                    <span className="block text-xs text-muted-foreground md:hidden">Unit</span>
                    <SearchableSelect
                      value={item.unit}
                      onValueChange={(v) => updateEditLineItem(idx, "unit", v)}
                      options={unitOptionsFor(item.unit)}
                      placeholder="Unit"
                      searchPlaceholder="Search units..."
                    />
                  </div>
                  <label className="w-24 shrink-0"><span className="block text-xs text-muted-foreground md:hidden">Quantity</span><Input
                    aria-label={`Quantity for item ${idx + 1}`}
                    className="w-24 shrink-0"
                    type="number"
                    min={1}
                    value={item.quantity}
                    onChange={(e) =>
                      updateEditLineItem(
                        idx,
                        "quantity",
                        parseInt(e.target.value) || 0,
                      )
                    }
                  /></label>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove item ${idx + 1}`}
                    className="w-10 text-destructive shrink-0"
                    onClick={() => removeEditLineItem(idx)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <DeliverySerialInput
                  index={idx}
                  value={item.serialText ?? ""}
                  quantity={item.quantity}
                  requiresSerial={lineRequiresSerial(item)}
                  onChange={(v) => updateEditLineItem(idx, "serialText", v)}
                />
                {editWarehouseId && <LineSources
                  value={linePartsOf(item, editWarehouseId)}
                  onChange={(next) => updateEditLineItem(idx, "sources", storedSources(next, editWarehouseId))}
                  quantity={item.quantity}
                  warehouses={warehouses}
                  check={editStock.check}
                  productId={productIdOf(item)}
                  productName={productNameOf(productIdOf(item))}
                />}
                </Fragment>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-prepared-by">Prepared by</Label>
                <Input
                  id="edit-prepared-by"
                  value={editTarget?.preparedBy ?? ""}
                  readOnly
                  className="bg-muted"
                />
              </div>
              <div className="space-y-1.5 w-full">
                <Label htmlFor="edit-delivered-by">
                  Delivered by <span className="text-destructive">*</span>
                </Label>
                <SearchableSelect
                  value={editDeliveredBy}
                  triggerProps={{ id: "edit-delivered-by", "aria-label": "Delivered by", ...fieldErrorProps("edit-delivered-by") }}
                  onValueChange={(value) => { editChanged.current = true; setEditDeliveredBy(value); }}
                  options={driverOptions}
                  placeholder="Select Personnel"
                />
                {fieldError("edit-delivered-by")}
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="edit-receipt-status">Status</Label>
              <Select value={editStatus} onValueChange={(status) => { editChanged.current = true; setEditStatus(status); }}>
                <SelectTrigger id="edit-receipt-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">Draft</SelectItem>
                  {editStatus === "pending_approval" && <SelectItem value="pending_approval">Pending approval</SelectItem>}
                  {editStatus === "rejected" && <SelectItem value="rejected">Rejected</SelectItem>}
                  <SelectItem value="created">Created</SelectItem>
                  <SelectItem value="printed">Printed</SelectItem>
                  <SelectItem value="completed">Completed</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {editForOptions.length > 0 && (
              <div className="space-y-2">
                <Label htmlFor="edit-for-client">FOR (client)</Label>
                <SearchableSelect
                  triggerProps={{ id: "edit-for-client" }}
                  value={editForCompanyId || "__none__"}
                  onValueChange={(v) => { editChanged.current = true; setEditForCompanyId(v === "__none__" ? "" : v); }}
                  options={[{ value: "__none__", label: "None" }, ...editForOptions]}
                  placeholder="Select client"
                />
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="edit-comments">Comments / special instructions</Label>
              <Textarea id="edit-comments"
                rows={3}
                value={editComments}
                onChange={(e) => setEditComments(e.target.value)}
              />
            </div>
          </fieldset>

          <SkippedStockNotice check={editStock.check} warehouseName={warehouseName} productName={productNameOf} />

          {formError && !invalidField && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{formError}</p>}
          {orderLoading && <p role="status" className="text-sm text-muted-foreground">Loading sales order items...</p>}
          <DialogFooter className="flex-col sm:flex-row">
            <Button
              variant="outline"
              onClick={() => requestEditorClose("edit")}
              disabled={editSubmitting}
            >
              Cancel
            </Button>
            <Button onClick={handleEditSave} disabled={editSubmitting || orderLoading}>
              {editSubmitting && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={closeEditor !== null} onOpenChange={(open) => { if (!open && !drafting && !editSubmitting) setCloseEditor(null); }}>
        <DialogContent showCloseButton={!drafting && !editSubmitting}>
          <DialogHeader>
            <DialogTitle>Leave this receipt?</DialogTitle>
            <DialogDescription>You have unsaved changes.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row">
            <Button disabled={drafting || editSubmitting} variant="outline" onClick={() => setCloseEditor(null)}>Keep editing</Button>
            <Button disabled={drafting || editSubmitting} variant="outline" onClick={() => { if (closeEditor) finishClosingEditor(closeEditor); }}>Discard changes</Button>
            {closeEditor === "create" && !orderLoading && selectedCompany && (referenceMode || isContractRelease) && <Button disabled={drafting} onClick={() => {
              setCloseEditor(null);
              void handleSaveDraft();
            }}>Save draft</Button>}
            {closeEditor === "edit" && editStatus === "draft" && !orderLoading && <Button disabled={editSubmitting} onClick={() => void handleEditSave()}>Save draft</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={stockApproval !== null} onOpenChange={(open) => { if (!open) answerApproval(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send for stock approval?</DialogTitle>
            <DialogDescription className="whitespace-pre-line">{stockApproval?.text.replace(/^Needs approval: uses safety stock\.\n\n/, "").replace(/ Continue\?$/, "")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row">
            <Button variant="outline" onClick={() => answerApproval(false)}>Keep editing</Button>
            <Button onClick={() => answerApproval(true)}>Send for approval</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={orderReplacement !== null} onOpenChange={(open) => { if (!open) setOrderReplacement(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Use sales order {orderReplacement?.number}?</DialogTitle>
            <DialogDescription>Matching items keep their edits. Items outside the order’s remaining lines will be removed from this receipt.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row">
            <Button variant="outline" onClick={() => setOrderReplacement(null)}>Keep current items</Button>
            <Button onClick={() => { orderReplacement?.apply(); setOrderReplacement(null); }}>Use sales order</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EditDrSerialsDialog
        receipt={serialsTarget}
        onClose={() => setSerialsTarget(null)}
        onSaved={() => { void fetchList(); }}
      />

      <DeliveryReceiptPreviewModal
        key={viewDr?.drNumber ?? "view-dr"}
        dr={viewDr}
        invoiceAction={viewDr ? invoiceAction(viewDr) : null}
        open={!!viewDr}
        onOpenChange={(v) => {
          if (!v) setViewDr(null);
        }}
        onSaved={() => { void fetchList(); }}
      />

      <Dialog
        open={!!viewItemsTarget}
        onOpenChange={(v) => {
          if (!v) setViewItemsTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-[50vw] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              DR Items —{" "}
              {viewItemsTarget && viewItemsTarget.drNumber > 0
                ? `#${viewItemsTarget.drNumber}`
                : "Draft DR"}
            </DialogTitle>
          </DialogHeader>
          {viewItemsTarget && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                <div>
                  <Label className="text-xs text-muted-foreground">
                    Customer
                  </Label>
                  <div className="font-medium">
                    {viewItemsTarget.companyName || "—"}
                  </div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Date</Label>
                  <div className="font-medium">
                    {viewItemsTarget.date || "—"}
                  </div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">
                    Status
                  </Label>
                  <div className="font-medium capitalize">
                    {viewItemsTarget.status || "—"}
                  </div>
                </div>
              </div>

              <div className="border rounded-md overflow-hidden">
                <table className="w-full table-fixed text-sm [overflow-wrap:anywhere]">
                  <thead className="bg-muted/50 text-muted-foreground">
                    <tr className="text-left">
                      <th className="px-3 py-2 font-medium w-16 text-right">
                        Qty
                      </th>
                      <th className="px-3 py-2 font-medium w-20 text-center">
                        Unit
                      </th>
                      <th className="px-3 py-2 font-medium">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewItemsTarget.items &&
                    viewItemsTarget.items.length === 0 ? (
                      <tr>
                        <td
                          colSpan={3}
                          className="px-3 py-4 text-center text-muted-foreground"
                        >
                          No items on this receipt.
                        </td>
                      </tr>
                    ) : (
                      (viewItemsTarget.items || []).map((item, i) => {
                        const descriptionText =
                          item.description?.trim() ||
                          productNameByCode[item.productCode] ||
                          item.productCode ||
                          "—";

                        return (
                          <tr key={i} className="border-t">
                            <td className="px-3 py-2 text-right tabular-nums">
                              {item.quantity}
                            </td>
                            <td className="px-3 py-2 text-center">
                              {item.unit || "—"}
                            </td>
                            <td className="px-3 py-2">
                              {descriptionText}
                              <DeliveryItemSerialTags
                                item={item}
                                date={viewItemsTarget.date}
                                status={viewItemsTarget.status}
                                requiresSerial={lineRequiresSerial}
                              />
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setViewItemsTarget(null)}
                >
                  Close
                </Button>
                {invoiceAction(viewItemsTarget)}
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={quickAddProductOpen} onOpenChange={setQuickAddProductOpen}>
        <DialogContent
          className="dr-form sm:max-w-[80vw] max-h-[90dvh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Add Product</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Product Code</Label>
              <Input
                value="Auto-Generated"
                disabled
                placeholder="Auto-Generated"
              />
            </div>
            <div className="space-y-1.5 w-full">
              <Label>
                Product Category <span className="text-destructive">*</span>
              </Label>
              <SearchableSelect
                value={quickAddCategoryId}
                onValueChange={setQuickAddCategoryId}
                options={categoryOptions}
                placeholder="Select category"
                searchPlaceholder="Search categories..."
              />
            </div>
            <div className="space-y-2">
              <Label>
                Product Name <span className="text-destructive">*</span>
              </Label>
              <Input
                value={quickAddName}
                onChange={(e) => setQuickAddName(e.target.value)}
                placeholder="e.g. Printer Ink"
              />
            </div>
            <div className="space-y-2">
              <Label>Unit</Label>
              <Input
                value={quickAddUnit}
                onChange={(e) => setQuickAddUnit(e.target.value)}
                placeholder="e.g. PC"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setQuickAddProductOpen(false)}
              disabled={quickAddSaving}
            >
              Cancel
            </Button>
            <Button onClick={handleQuickAddSave} disabled={quickAddSaving}>
              {quickAddSaving && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Save Product
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
