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
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { EntityTable, ArrowUpDown } from "@/components/ui/entity-table";
import { DocumentRegisterHeader } from "@/components/document-register-header";
import {
  Plus,
  Trash2,
  Printer,
  Loader2,
  Eye,
  Pencil,
  ScanBarcode,
  ExternalLink,
  Search,
  FileText,
  FileStack,
  Upload,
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
import userService from "@/lib/services/user.service";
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
import { effectiveContractStatus } from "@/lib/contractStatus";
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
import { useCanUploadScans } from "@/hooks/use-can-upload-scans";
import { BulkScanUploadDialog } from "@/components/bulk-scan-upload-dialog";
import { DELIVERY_RECEIPT_PROFILE, type BatchInvoiceInfo } from "@/lib/scannedInvoiceBatch";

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

/** Register card bucket: drafts, DRs held for approval (pending or rejected), everything else. */
function registerBucket(status: string): "draft" | "pending" | "created" {
  if (status === "draft") return "draft";
  if (status === "pending_approval" || status === "rejected") return "pending";
  return "created";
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
  const [siLookup, setSiLookup] = useState<Map<number, any[]>>(new Map());

  /* Create modal state */
  const [modalOpen, setModalOpen] = useState(false);
  /* Inventory: the warehouse a DR ships from, and live stock hints */
  const warehouses = useActiveWarehouses();
  const [warehouseId, setWarehouseId] = useState("");
  const [editWarehouseId, setEditWarehouseId] = useState("");
  const [contracts, setContracts] = useState<any[]>([]);
  const [selectedCompany, setSelectedCompany] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(
    new Date().toISOString().split("T")[0],
  );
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
  const [deliveredBy, setDeliveredBy] = useState("");
  const [comments, setComments] = useState("");
  const [forCompanyId, setForCompanyId] = useState("");
  const [lineItems, setLineItems] = useState<LineItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [printing, setPrinting] = useState(false);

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
    setLoading(true);
    try {
      const data = await deliveryService.getAll();
      setReceipts(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  /* Signed, scanned DRs: one at a time from a row, or in bulk. */
  const canUploadScans = useCanUploadScans();
  const [bulkScanOpen, setBulkScanOpen] = useState(false);
  const [scanUploadTarget, setScanUploadTarget] = useState<number | null>(null);
  /** Set only once a file is chosen; closing the picker leaves the buttons usable. */
  const [scanUploading, setScanUploading] = useState<number | null>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);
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
      });
    }
    return map;
  }, [receipts]);

  const handleScanFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    const drNumber = scanUploadTarget;
    if (!file || drNumber === null) return;
    setScanUploading(drNumber);
    try {
      const result = await deliveryService.uploadScanned(String(drNumber), file);
      toast.success(`Scanned DR ${drNumber} uploaded.`);
      if (result.statusWarning) toast.warning(result.statusWarning);
      if (result.trackerWarning) toast.warning(result.trackerWarning);
      fetchList();
    } catch (error) {
      const err = error as { response?: { data?: { error?: string } }; message?: string };
      toast.error(err?.response?.data?.error || err?.message || "Failed to upload scanned DR.");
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

    serviceInvoiceService
      .getAll()
      .then((sis) => {
        const map = new Map<number, any[]>();
        for (const si of sis) {
          if (!si.drNumber) continue;
          const list = map.get(si.drNumber) || [];
          list.push(si);
          map.set(si.drNumber, list);
        }
        setSiLookup(map);
      })
      .catch(() => {
        /* non-critical */
      });

    salesOrderService
      .list({ status: "CONFIRMED", pageSize: 100 })
      .then((result) => setSalesOrders((current) => {
        // Keep an order added by a Sales Order deep link that falls outside this page.
        const ids = new Set(result.rows.map((row) => row.order.salesOrderId));
        return [...result.rows, ...current.filter((row) => !ids.has(row.order.salesOrderId))];
      }))
      .catch(() => {
        // Delivery Releases remain usable for historical/manual releases when
        // Sales Orders are unavailable to this user.
        setSalesOrders([]);
      });

    (async () => {
      try {
        const raw = window.localStorage.getItem("auth:user");
        if (raw) {
          const parsed = JSON.parse(raw);
          const username = parsed.userName || "";
          if (username) {
            const fullName = await userService.getFullnameByUserName(username);
            setPreparedBy(fullName);
          }
        }
      } catch {
        // ignore
      }
    })();
  }, []);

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
          releasedThisPeriod: 0,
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
    const options = forCompanyOptions(companies, editTarget?.companyId ?? "");
    const stored = editTarget?.forCompanyId;
    // Keep a stored client that is now inactive, so editing doesn't silently drop it.
    if (stored && !options.some((o) => o.value === stored)) {
      options.push({ value: stored, label: companies.find((c) => c.companyId === stored)?.companyName || stored });
    }
    return options;
  }, [companies, editTarget]);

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

  const salesOrderOptions = useMemo(
    () => salesOrders.map((row) => ({
      value: row.order.salesOrderId,
      label: `${row.order.salesOrderNo} — ${row.order.customerNameSnapshot || row.order.customerId}`,
    })),
    [salesOrders],
  );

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

  const selectSalesOrder = useCallback(async (id: string, editing = false, preloaded?: SalesOrderDetail) => {
    const selected = preloaded ?? salesOrders.find((row) => row.order.salesOrderId === id);
    if (!selected) return;
    if (editing) {
      setEditSalesOrderId(id);
      setEditReferenceMode("SALES_ORDER");
      // Selecting a Sales Order clears the manual TR Number (mutually exclusive).
      setEditTrNo("");
      setEditPoNo(selected.order.customerPONo || "");
    } else {
      setSalesOrderId(id);
      setReferenceMode("SALES_ORDER");
      setTrNo("");
      setSelectedCompany(selected.order.customerId);
      setPoNo(selected.order.customerPONo || "");
    }
    try {
      const detail = preloaded ?? await salesOrderService.get(id);
      const availableProducts = detail.items.filter((item) => item.lineType === "PRODUCT" && item.lineStatus === "ACTIVE" && item.quantity !== null && item.quantity > item.fulfilledQty + item.cancelledQty);
      const populatedItems = availableProducts.map((item) => ({
        salesOrderItemId: item.salesOrderItemId,
        productId: item.productId,
        productCode: item.productCodeSnapshot,
        unit: item.unitSnapshot || "PC",
        description: item.description,
        quantity: Math.max(0, (item.quantity ?? 0) - item.fulfilledQty - item.cancelledQty),
      }));
      if (editing) {
        setEditLineItems(populatedItems);
        setEditManualRows(new Set());
      } else {
        setLineItems(populatedItems);
        setManualRows(new Set());
      }
    } catch {
      toast.warning("Sales Order selected, but its remaining product lines could not be loaded.");
    }
  }, [salesOrders]);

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

        const hasLinkedSr = (siLookup.get(receipt.drNumber) || []).length > 0;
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

  /* Table columns */
  const columns: ColumnDef<DeliveryReceiptSummary>[] = useMemo(
    () => [
      {
        accessorKey: "drNumber",
        header: ({ column }) => (
          <Button
            variant="ghost"
            onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
          >
            DR No.
            <ArrowUpDown className="ml-2 h-4 w-4" />
          </Button>
        ),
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
        cell: ({ getValue }) => {
          const raw = String(getValue() ?? "");
          try {
            const d = new Date(raw + (raw.length === 10 ? "T00:00:00" : ""));
            return d.toLocaleDateString("en-PH", {
              year: "numeric",
              month: "short",
              day: "numeric",
            });
          } catch {
            return raw;
          }
        },
      },
      {
        accessorKey: "companyName",
        header: "Customer",
      },
      {
        id: "reference",
        accessorFn: (row) => deliveryReferenceDisplay(row),
        header: "Sales Order / TR Number",
        cell: ({ row }) => {
          const reference = deliveryReferenceDisplay(row.original);
          if (!reference) {
            return <span className="text-muted-foreground italic">Unlinked</span>;
          }
          return (
            <div className="flex flex-col text-xs">
              <span className="font-medium tabular-nums break-words">{reference}</span>
              <span className="text-[11px] text-muted-foreground">
                {deliveryReferenceKindLabel(row.original)}
              </span>
            </div>
          );
        },
      },
      {
        id: "itemCount",
        header: "Items",
        cell: ({ row }) => (
          <DeliveryItemSummary
            items={row.original.items ?? []}
            date={row.original.date}
            status={row.original.status}
            requiresSerial={lineRequiresSerial}
            nameFor={(item) => item.description?.trim() || productNameByCode[item.productCode] || item.productCode}
            limit={3}
          />
        ),
      },
      {
        id: "linkedSRs",
        header: "Linked SRs",
        cell: ({ row }) => {
          const linked = siLookup.get(row.original.drNumber) || [];
          const activeSRs = linked.filter(
            (si: any) => si.status !== "cancelled" && si.status !== "deleted",
          );
          const cancelledSRs = linked.filter(
            (si: any) => si.status === "cancelled" || si.status === "deleted",
          );
          const locked = ["completed", "deleted", "cancelled"].includes(
            row.original.status,
          );

          if (linked.length === 0) {
            if (locked || isNoChargeDelivery(row.original)) {
              return <span className="text-xs text-muted-foreground">—</span>;
            }
            return (
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  handleCreateSR(
                    row.original.drNumber,
                    row.original.companyName,
                  )
                }
                disabled={row.original.drNumber <= 0}
              >
                <Plus className="h-3 w-3 mr-1" />
                Add SR
              </Button>
            );
          }

          return (
            <div className="flex items-center gap-1.5">
              <div className="flex flex-wrap items-center gap-1">
                {activeSRs.map((si: any) => (
                  <span
                    key={si.invoiceNo}
                    className="text-xs bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 px-1.5 py-0.5 rounded font-mono font-medium border border-blue-200 dark:border-blue-800"
                    title={`Active SR #${si.invoiceNo}`}
                  >
                    {si.invoiceNo}
                  </span>
                ))}
                {cancelledSRs.map((si: any) => (
                  <span
                    key={si.invoiceNo}
                    className="text-xs bg-muted/50 text-muted-foreground line-through px-1.5 py-0.5 rounded font-mono border border-border"
                    title={`Cancelled SR #${si.invoiceNo}`}
                  >
                    {si.invoiceNo}
                  </span>
                ))}
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-blue-600 hover:text-blue-800 shrink-0"
                onClick={() => {
                  const drNumber = row.original.drNumber;
                  if (drNumber > 0) {
                    router.push(
                      `/dashboard/service-invoices?viewDR=${drNumber}`,
                    );
                  }
                }}
                title="View Linked SRs"
              >
                <Eye className="h-3.5 w-3.5" />
              </Button>
            </div>
          );
        },
      },
      {
        accessorKey: "deliveredBy",
        header: "Delivered By",
        cell: ({ getValue }) => {
          const v = String(getValue() ?? "").trim();
          return v ? (
            <span>{v}</span>
          ) : (
            <span className="text-muted-foreground italic">—</span>
          );
        },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ getValue }) => {
          const s = String(getValue() ?? "created");
          const map: Record<
            string,
            {
              label: string;
              variant: "default" | "secondary" | "outline" | "destructive";
            }
          > = {
            draft: { label: "Draft", variant: "outline" },
            pending_approval: { label: "Pending approval", variant: "outline" },
            rejected: { label: "Rejected", variant: "destructive" },
            created: { label: "Created", variant: "secondary" },
            printed: { label: "Printed", variant: "default" },
            completed: { label: "Completed", variant: "default" },
            deleted: { label: "Deleted", variant: "destructive" },
            cancelled: { label: "Cancelled", variant: "destructive" },
          };
          const cfg = map[s] || map.created;
          return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
        },
      },
      {
        id: "scannedCopy",
        header: "Scanned copy",
        cell: ({ row }) =>
          row.original.scannedFileLink ? (
            <Badge asChild variant="default">
              <a href={row.original.scannedFileLink} target="_blank" rel="noopener noreferrer" title="Open scanned copy">
                Scanned
                <ExternalLink className="ml-1 h-3 w-3" />
              </a>
            </Badge>
          ) : (
            <Badge variant="outline">Not scanned</Badge>
          ),
      },
      {
        id: "lastUpdated",
        header: ({ column }) => (
          <Button
            variant="ghost"
            onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
          >
            Last Updated
            <ArrowUpDown className="ml-2 h-4 w-4" />
          </Button>
        ),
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
                <span className="text-[11px] text-muted-foreground">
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
        cell: ({ row }) => {
          const locked = ["completed", "deleted", "cancelled"].includes(
            row.original.status,
          );
          // DRs held for approval cannot be previewed or printed.
          const held = ["pending_approval", "rejected"].includes(row.original.status);
          return (
            <div className="flex items-center gap-1">
              {!held && <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={async () => {
                  setPreviewingDr(row.original.drNumber);
                  try {
                    const preview = await deliveryService.getPreview(
                      row.original.drNumber,
                    );
                    setViewDr(preview);
                  } catch {
                    toast.error("Failed to load DR preview.");
                  } finally {
                    setPreviewingDr(null);
                  }
                }}
                disabled={previewingDr !== null}
                title="Preview"
              >
                {previewingDr === row.original.drNumber ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </Button>}
              {row.original.driveFileLink && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-blue-600 hover:text-blue-800"
                  onClick={() =>
                    window.open(row.original.driveFileLink, "_blank")
                  }
                  title="View PDF"
                >
                  <ExternalLink className="h-4 w-4" />
                </Button>
              )}
              {canUploadScans && row.original.drNumber > 0 && row.original.status !== "draft" && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setScanUploadTarget(row.original.drNumber);
                    scanInputRef.current?.click();
                  }}
                  disabled={scanUploading !== null}
                  title="Upload signed scanned DR"
                  aria-label={`Upload signed scanned DR ${row.original.drNumber}`}
                >
                  {scanUploading === row.original.drNumber ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={() => setViewItemsTarget(row.original)}
                disabled={!row.original.items?.length}
                title="View Items"
              >
                <FileText className="h-4 w-4" />
              </Button>
              {row.original.status === "completed" && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  onClick={() => setSerialsTarget(row.original)}
                  disabled={!row.original.items?.length}
                  title="Edit serials"
                  aria-label="Edit serials"
                >
                  <ScanBarcode className="h-4 w-4" />
                </Button>
              )}
              {!locked && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                    onClick={() => setEditTarget(row.original)}
                    title="Edit"
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    onClick={() => setDeleteTarget(row.original)}
                    title="Delete"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
          );
        },
      },
    ],
    [previewingDr, siLookup, lineRequiresSerial, productNameByCode, scanUploading, canUploadScans],
  );

  const handleCreateSR = (drNumber: number, companyName: string) => {
    if (drNumber <= 0) {
      toast.error("Cannot create SR for draft DR.");
      return;
    }
    sessionStorage.setItem(
      "siPrefill",
      JSON.stringify({
        drNumber,
        companyName,
        returnTo: "/dashboard/delivery-releases",
      }),
    );
    router.push("/dashboard/service-invoices");
  };

  /* Create modal handlers */
  const openCreateModal = useCallback(() => {
    setContractReleaseCompanyId("");
    setSelectedCompany("");
    setDeliveryDate(new Date().toISOString().split("T")[0]);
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
          : [...rows, { order: detail.order, itemsCount: detail.items.length, activeLines: detail.items.filter((item) => item.lineStatus === "ACTIVE").length, category: detail.category, fulfillmentPercent: 0, overdue: false, ageDays: 0 }]);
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
    setLineItems([...lineItems, { ...EMPTY_LINE_ITEM }]);
  };

  const updateLineItem = (index: number, field: keyof LineItem, value: any) => {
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
    if (error) toast.error(error);
    return Boolean(error);
  };

  const handleSaveAndPrint = async () => {
    if (!isContractRelease && !referenceMode) {
      toast.error("Choose a reference type first.");
      return;
    }
    if (!isContractRelease && noChargeIncomplete(referenceMode, noChargeReason, noChargeNote)) return;
    if (!preparedBy.trim()) {
      toast.error("Prepared by is required.");
      return;
    }
    const selectedDriver = drivers.find((driver) => driver.value === deliveredBy);
    if (!selectedDriver) {
      toast.error("Delivered by is required.");
      return;
    }
    if (
      !selectedCompany ||
      lineItems.length === 0 ||
      !lineItems.some((li) => li.productCode || li.description.trim())
    ) {
      toast.error("Please select a customer and add at least one valid item.");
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
    if (approvalText && !window.confirm(approvalText)) return;

    setPrinting(true);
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
        status: "printed",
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
      toast.error(err.message || "Failed to process delivery receipt.", { className: "whitespace-pre-line", duration: 12000 });
    } finally {
      setPrinting(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!isContractRelease && !referenceMode) {
      toast.error("Choose a reference type first.");
      return;
    }
    if (!isContractRelease && noChargeIncomplete(referenceMode, noChargeReason, noChargeNote)) return;
    if (!selectedCompany) {
      toast.error("Please select a customer.");
      return;
    }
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
      setModalOpen(false);
      fetchList();
    } catch (err: any) {
      toast.error(err.message || "Failed to save draft.");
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
    if (!deleteTarget) return;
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
      setEditDate(editTarget.date);
      setEditPoNo(editTarget.poNo);
      setEditReferenceMode(referenceModeForRecord(editTarget));
      setEditTrNo(legacyTrNumberForRecord(editTarget));
      setEditSalesOrderId(editTarget.salesOrderId || "");
      setEditNoChargeReason(editTarget.noChargeReason || "");
      setEditNoChargeNote(editTarget.noChargeNote || "");
      setEditComments(editTarget.comments);
      setEditForCompanyId(editTarget.forCompanyId || "");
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

  const addEditLineItem = () =>
    setEditLineItems((prev) => [...prev, { ...EMPTY_LINE_ITEM }]);
  const removeEditLineItem = (idx: number) => {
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
  ) =>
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

  const handleEditSave = async () => {
    if (!editTarget) return;
    setEditSubmitting(true);
    try {
      const selectedDriver = drivers.find((driver) => driver.value === editDeliveredBy);
      if (!selectedDriver) throw new Error("Please select a valid Delivered By option.");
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
        if (approvalText && !window.confirm(approvalText)) return;
      }
      const payload = {
        date: editDate,
        poNo: editPoNo,
        warehouseId: editWarehouseId || undefined,
        ...referencePayload(editReferenceMode, editSalesOrderId, editTrNo, editNoChargeReason, editNoChargeNote),
        comments: editComments,
        forCompanyId: editForCompanyId,
        deliveredBy: selectedDriver.label,
        deliveredById: selectedDriver.userId || "",
        deliveredByType: selectedDriver.type,
        deliveredByOptionId: selectedDriver.deliveryOptionId || "",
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
      if (res?.contractReleaseError) toast.error(res.contractReleaseError, { duration: 12000 });

      if (res?.status === "pending_approval") {
        toast.message("Sent for approval. It can be printed once a manager approves it.");
      } else if (editStatus !== "draft") {
        deliveryService
          .savePdfToDrive(updatedDrNumber, editTarget.companyName, editDate)
          .catch(() => {});
      }

      setEditTarget(null);
      fetchList();
    } catch (err: any) {
      toast.error(err.message || "Failed to update delivery receipt.", { className: "whitespace-pre-line", duration: 12000 });
    } finally {
      setEditSubmitting(false);
    }
  };

  return (
    <>
      <input ref={scanInputRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={handleScanFileSelect} />
      <BulkScanUploadDialog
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
      <div className="space-y-6 min-w-0">
        <DocumentRegisterHeader eyebrow="Delivery management" title="Delivery receipts" description="Review deliveries and manage documents." loading={loading} actions={<div className="flex flex-wrap gap-2">{canUploadScans && <Button variant="outline" onClick={() => setBulkScanOpen(true)}><FileStack className="mr-2 h-4 w-4" />Bulk upload scans</Button>}<Button onClick={openCreateModal}><Plus className="mr-2 h-4 w-4" />New delivery receipt</Button></div>} cards={["all", "created", "draft", "pending"].map(status => ({ label: status === "all" ? "Total" : status === "draft" ? "Draft" : status === "pending" ? "Pending approval" : "Created", count: filteredReceipts.filter(receipt => status === "all" || registerBucket(receipt.status) === status).length, selected: registerStatus === status, onClick: () => setRegisterStatus(status) }))} />
        <EntityTable
          mobileLayout={{ primary: ["drNumber", "companyName", "reference", "status", "date", "itemCount"], labels: { scannedCopy: "Scanned copy", drNumber: "DR number", companyName: "Customer", reference: "Sales Order / TR No.", status: "Status", date: "Delivery date", itemCount: "Items", linkedSRs: "Linked SRs", deliveredBy: "Delivered by", lastUpdated: "Last updated", actions: "Actions" } }}
          title="Delivery Receipts"
          columns={columns}
          data={filteredReceipts.filter(receipt => registerStatus === "all" || registerBucket(receipt.status) === registerStatus)}
          searchValue={registerSearch}
          onSearchChange={setRegisterSearch}
          loading={loading}
          onCreateNew={undefined}
          toolbarFilters={
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground whitespace-nowrap">
                  Assigned to
                </span>
                <Select value={assignedToFilter} onValueChange={setAssignedToFilter}>
                  <SelectTrigger
                    className="h-8 w-full sm:w-[200px]"
                    aria-label="Filter delivery receipts by assignee"
                  >
                    <SelectValue placeholder="All assignees" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All assignees</SelectItem>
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
                  Linked document
                </span>
                <Select
                  value={linkedDocumentFilter}
                  onValueChange={setLinkedDocumentFilter}
                >
                  <SelectTrigger
                    className="h-8 w-full sm:w-[200px]"
                    aria-label="Filter delivery receipts by linked document type"
                  >
                    <SelectValue placeholder="All delivery receipts" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All delivery receipts</SelectItem>
                    <SelectItem value="with-linked-sr">With linked SR</SelectItem>
                    <SelectItem value="without-linked-sr">
                      Without linked SR
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </>
          }
        />
      </div>

      {/* Create DR Dialog */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent
          className="dr-form sm:max-w-[80vw] max-h-[90dvh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Create Delivery Receipt</DialogTitle>
          </DialogHeader>

          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
              <div className="space-y-1.5 md:col-span-6">
                <Label>
                  Customer Name <span className="text-destructive">*</span>
                </Label>
                <SearchableSelect
                  value={selectedCompany}
                  onValueChange={(v) => { setSelectedCompany(v); setForCompanyId(""); }}
                  options={companyOptions}
                  placeholder="Select Customer"
                />
              </div>
              <div className="space-y-2 md:col-span-3">
                <Label>DR No. (optional)</Label>
                <Input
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
                <Label>
                  Date <span className="text-destructive">*</span>
                </Label>
                <DatePickerInput value={deliveryDate} onChange={(selectedDate) => setDeliveryDate(selectedDate)} />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {DR_STOCK_DEDUCTION && <WarehouseSelect value={warehouseId} onChange={setWarehouseId} warehouses={warehouses} />}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {isContractRelease ? <p className="text-sm text-muted-foreground">This delivery receipt is created from a contract. No Sales Order or TR Number is needed.</p> : <DeliveryReleaseReferenceField
                mode={referenceMode}
                onModeChange={(mode) => changeReferenceMode(mode)}
                salesOrderId={salesOrderId}
                onSalesOrderIdChange={(value) => void selectSalesOrder(value)}
                salesOrderOptions={salesOrderOptions}
                trNo={trNo}
                onTrNoChange={setTrNo}
                selectedSalesOrderNo={salesOrderNumberById.get(salesOrderId)}
                noChargeReason={noChargeReason}
                onNoChargeReasonChange={setNoChargeReason}
                noChargeNote={noChargeNote}
                onNoChargeNoteChange={setNoChargeNote}
                disabled={printing || drafting}
              />}
              <div className="space-y-2">
                <Label>PO NO.</Label>
                <Input
                  value={poNo}
                  disabled={!isContractRelease && referenceMode !== "TR_NUMBER" && referenceMode !== "NO_CHARGE"}
                  onChange={(e) => setPoNo(e.target.value)}
                  placeholder="e.g. PO-10293"
                />
              </div>
            </div>

            {/* Products Section - Create DR */}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2 justify-between items-center">
                <Label className="text-base font-semibold">
                  Products / Consumables
                </Label>
                <Button size="sm" variant="outline" onClick={addLineItem}>
                  <Plus className="h-4 w-4 mr-1" /> Add Item
                </Button>
              </div>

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
                <Label>
                  Prepared By <span className="text-destructive">*</span>
                </Label>
                <Input value={preparedBy} readOnly placeholder="Full name" />
              </div>
              <div className="space-y-1.5 w-full">
                <Label>
                  Delivered By <span className="text-destructive">*</span>
                </Label>
                <SearchableSelect
                  value={deliveredBy}
                  onValueChange={setDeliveredBy}
                  options={driverOptions}
                  placeholder="Select Personnel"
                />
              </div>
            </div>

            {forOptions.length > 0 && (
              <div className="space-y-2">
                <Label>FOR (client)</Label>
                <SearchableSelect
                  value={effectiveForCompanyId || "__none__"}
                  onValueChange={(v) => setForCompanyId(v === "__none__" ? "" : v)}
                  options={[{ value: "__none__", label: "None" }, ...forOptions]}
                  placeholder="Select client"
                />
              </div>
            )}

            <div className="space-y-2">
              <Label>Comments / Special Instructions</Label>
              <Textarea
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
                        <span>Released: {c.releasedThisPeriod}</span>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
          </div>

          <SkippedStockNotice check={createStock.check} warehouseName={warehouseName} productName={productNameOf} />

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setModalOpen(false)}
              disabled={drafting || printing}
            >
              Cancel
            </Button>
            <Button
              variant="outline"
              onClick={handleSaveDraft}
              disabled={drafting || printing}
            >
              {drafting ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              Save Draft
            </Button>
            <Button
              onClick={handleSaveAndPrint}
              disabled={drafting || printing}
            >
              {printing ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Printer className="mr-2 h-4 w-4" />
              )}
              Save &amp; Print Delivery Receipt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeliveryReceiptPreviewModal
        key={drResult?.drNumber ?? "new-dr"}
        dr={drResult}
        open={!!drResult}
        onOpenChange={(v) => {
          if (!v) setDrResult(null);
        }}
        onSaved={() => { void fetchList(); }}
      />

      <ConfirmDeleteDialog
        open={!!deleteTarget}
        title="Delete Delivery Receipt"
        description={`Are you sure you want to delete DR ${deleteTarget && deleteTarget.drNumber > 0 ? `#${deleteTarget.drNumber}` : "Draft"}? This action cannot be undone.`}
        onConfirm={handleDeleteConfirm}
        onClose={() => setDeleteTarget(null)}
      />

      {/* Edit DR Dialog */}
      <Dialog
        open={!!editTarget}
        onOpenChange={(v) => {
          if (!v) setEditTarget(null);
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
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Customer</Label>
                <Input
                  value={editTarget?.companyName ?? ""}
                  readOnly
                  className="bg-muted"
                />
              </div>
              <div className="space-y-2">
                <Label>
                  Date <span className="text-destructive">*</span>
                </Label>
                <DatePickerInput value={editDate} onChange={(selectedDate) => setEditDate(selectedDate)} />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {drUsesStock(editTarget) && <WarehouseSelect
                value={editWarehouseId}
                onChange={setEditWarehouseId}
                warehouses={warehouses}
                required={Boolean(editTarget && (editTarget.warehouseId || editTarget.drNumber <= 0))}
              />}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <DeliveryReleaseReferenceField
                mode={editReferenceMode}
                onModeChange={(mode) => changeReferenceMode(mode, true)}
                salesOrderId={editSalesOrderId}
                onSalesOrderIdChange={(value) => void selectSalesOrder(value, true)}
                salesOrderOptions={salesOrderOptions}
                trNo={editTrNo}
                onTrNoChange={setEditTrNo}
                selectedSalesOrderNo={salesOrderNumberById.get(editSalesOrderId)}
                noChargeReason={editNoChargeReason}
                onNoChargeReasonChange={setEditNoChargeReason}
                noChargeNote={editNoChargeNote}
                onNoChargeNoteChange={setEditNoChargeNote}
                disabled={editSubmitting}
              />
              <div className="space-y-2">
                <Label>PO NO.</Label>
                <Input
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
                <Label>Prepared By</Label>
                <Input
                  value={editTarget?.preparedBy ?? ""}
                  readOnly
                  className="bg-muted"
                />
              </div>
              <div className="space-y-1.5 w-full">
                <Label>
                  Delivered By <span className="text-destructive">*</span>
                </Label>
                <SearchableSelect
                  value={editDeliveredBy}
                  onValueChange={setEditDeliveredBy}
                  options={driverOptions}
                  placeholder="Select Personnel"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>Status</Label>
              <Select value={editStatus} onValueChange={setEditStatus}>
                <SelectTrigger>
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
                <Label>FOR (client)</Label>
                <SearchableSelect
                  value={editForCompanyId || "__none__"}
                  onValueChange={(v) => setEditForCompanyId(v === "__none__" ? "" : v)}
                  options={[{ value: "__none__", label: "None" }, ...editForOptions]}
                  placeholder="Select client"
                />
              </div>
            )}

            <div className="space-y-2">
              <Label>Comments / Special Instructions</Label>
              <Textarea
                rows={3}
                value={editComments}
                onChange={(e) => setEditComments(e.target.value)}
              />
            </div>
          </div>

          <SkippedStockNotice check={editStock.check} warehouseName={warehouseName} productName={productNameOf} />

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setEditTarget(null)}
              disabled={editSubmitting}
            >
              Cancel
            </Button>
            <Button onClick={handleEditSave} disabled={editSubmitting}>
              {editSubmitting && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              )}
              Save Changes
            </Button>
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
                {!isNoChargeDelivery(viewItemsTarget) && <Button
                  size="sm"
                  onClick={() =>
                    handleCreateSR(
                      viewItemsTarget.drNumber,
                      viewItemsTarget.companyName,
                    )
                  }
                  disabled={viewItemsTarget.drNumber <= 0}
                  title="Create a Service Invoice for this DR"
                >
                  <FileText className="mr-1.5 h-4 w-4" />
                  Create SR
                </Button>}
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
