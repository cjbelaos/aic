"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  WarehouseSelect,
  approvalPrompt,
  useActiveWarehouses,
  useStockCheck,
  SkippedStockNotice,
} from "@/components/inventory/dr-stock";
import { LineSources } from "@/components/inventory/line-sources";
import { sourcesComplete, storedSources, syncSingleSource, type WarehouseSource } from "@/lib/deliverySources";
import { DR_STOCK_DEDUCTION } from "@/lib/inventory/deductionSwitch";
import deliveryService from "@/lib/services/delivery.service";
import productService from "@/lib/services/product.service";
import userService from "@/lib/services/user.service";
import { manilaToday } from "@/lib/contractStatus";
import { releaseRowCount } from "@/lib/contractReleases/lines";
import { releaseSummary } from "@/lib/contractReleases/summary";
import { formatQty, monthLabel } from "./format";
import type { AgreementLedger, CustomerLedger, ItemLedgerView } from "@/types/contract-release";
import type {
  ContractLine,
  CreateDeliveryPayload,
  DeliveryPersonOption,
  DeliveryReceiptResponse,
} from "@/types/deliveryReceipt";
import type { Product } from "@/types/product";

interface Row {
  key: string;
  /** Empty for an extra item, which is delivered but not counted against the agreement. */
  contractItemId: string;
  productId: string;
  productCode: string;
  productName: string;
  unit: string;
  owed: number;
  quantity: number;
  /** Delivered early on the same DR, to count for the next period. */
  advance: number;
  /** The agreement item, for its owed and next-period figures; unset on extras. */
  item?: ItemLedgerView;
  /** Warehouse parts the user chose; unset = all from the default warehouse. */
  sources?: WarehouseSource[];
}

interface Props {
  customer: CustomerLedger;
  agreement: AgreementLedger;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReleased: (res: DeliveryReceiptResponse) => void;
}

/** The period an advance on this DR date would pay; "" when none follows. */
const nextStart = (item: ItemLedgerView, date: string) =>
  [...item.periods.map((p) => p.periodStart), ...item.upcoming].find((start) => start > date) ?? "";
/** How much can still be advanced for that period. */
const advanceRoom = (item: ItemLedgerView, date: string) => {
  const next = nextStart(item, date);
  return next > manilaToday() ? Math.max(0, item.entitledQty - (next === item.upcoming[0] ? item.advancedQty : 0)) : 0;
};
const total = (row: Row) => row.quantity + row.advance;

/** Releases one agreement's owed items, and any advance, on a single printed DR (no Sales Order). */
export function ReleaseSheet({ customer, agreement, open, onOpenChange, onReleased }: Props) {
  const warehouses = useActiveWarehouses();
  const [products, setProducts] = useState<Product[]>([]);
  const [drivers, setDrivers] = useState<DeliveryPersonOption[]>([]);
  const [preparedBy, setPreparedBy] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [deliveredBy, setDeliveredBy] = useState("");
  const [date, setDate] = useState(manilaToday);
  const [remarks, setRemarks] = useState("");
  // The page mounts this sheet per agreement, so the rows start from what is owed.
  const [rows, setRows] = useState<Row[]>(() =>
    agreement.items
      .filter((item) => item.owedNow > 0 || advanceRoom(item, manilaToday()) > 0)
      .map((item) => ({
        key: item.contractItemId,
        contractItemId: item.contractItemId,
        productId: item.productId,
        productCode: item.productCode,
        productName: item.productName,
        unit: item.unit,
        owed: item.owedNow,
        quantity: item.owedNow,
        advance: 0,
        item,
      })),
  );
  const [saving, setSaving] = useState(false);
  // Set when the DR saved but its contract release rows did not: the sheet stays
  // open on a persistent banner and cannot release again (that would make a second DR).
  const [notCounted, setNotCounted] = useState<{ res: DeliveryReceiptResponse; message: string } | null>(null);
  // Set synchronously so a second click queued before re-render cannot make a second DR.
  const savingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    productService.getAll().then((p) => setProducts(Array.isArray(p) ? p : [])).catch(() => setProducts([]));
    deliveryService.getDrivers().then(setDrivers).catch(() => setDrivers([]));
    try {
      const raw = window.localStorage.getItem("auth:user");
      const username = raw ? JSON.parse(raw).userName || "" : "";
      if (username) userService.getFullnameByUserName(username).then(setPreparedBy).catch(() => {});
    } catch {
      // ignore
    }
  }, [open]);


  const productById = (row: Row) =>
    row.productId || products.find((p) => p.code.toLowerCase() === row.productCode.toLowerCase())?.id || "";
  const productName = (id: string) => products.find((p) => p.id === id)?.name || rows.find((r) => r.productId === id)?.productName || id;
  const warehouseName = (id: string) => warehouses.find((w) => w.warehouseId === id)?.name || id;

  const partsOf = (r: Row) => syncSingleSource(r.sources, total(r), warehouseId);
  // Stock is checked per warehouse part, not per row.
  const stockLines = useMemo(
    () => rows
      .filter((r) => r.productCode && total(r) > 0)
      .flatMap((r) => partsOf(r).map((part) => ({ warehouseId: part.warehouseId, productId: productById(r), productCode: r.productCode, quantity: part.quantity }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, products, warehouseId],
  );
  const stock = useStockCheck({ lines: stockLines, date, enabled: DR_STOCK_DEDUCTION && open });

  const productOptions = useMemo(
    () => products.map((p) => ({ value: p.code, label: p.name ? `${p.name} (${p.code})` : p.code, hidden: p.status === "inactive" })),
    [products],
  );

  const update = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const addExtra = () =>
    setRows((rs) => [
      ...rs,
      { key: `extra-${Date.now()}`, contractItemId: "", productId: "", productCode: "", productName: "", unit: "", owed: 0, quantity: 1, advance: 0 },
    ]);

  const pickExtraProduct = (key: string, code: string) => {
    const p = products.find((x) => x.code === code);
    update(key, { productCode: code, productId: p?.id || "", productName: p?.name || code, unit: p?.unit?.code || "PC" });
  };

  const driver = drivers.find((d) => d.value === deliveredBy);
  const lines = rows.filter((r) => r.productCode && total(r) > 0);
  const summary = releaseSummary(agreement.items, rows.filter((r) => r.productCode));
  const short = lines.find((r) => r.advance > 0 && r.quantity < r.owed);
  const over = lines.find((r) => r.item && r.advance > advanceRoom(r.item, date));
  /** Why Release is unavailable, shown beside the button; "" when it can go. */
  const blocker =
    DR_STOCK_DEDUCTION && !warehouseId ? "Choose the default warehouse."
    : !driver ? "Choose who delivers it (Delivered By)."
    : !date ? "Choose the DR date."
    : !preparedBy.trim() ? "Your name for Prepared By has not loaded. Sign in again if it stays blank."
    : rows.some((r) => r.quantity < 0 || r.advance < 0) ? "Quantities cannot be negative."
    : !lines.length ? "Add at least one item with a quantity."
    : lines.some((r) => !Number.isInteger(r.quantity) || !Number.isInteger(r.advance)) ? "Quantities must be whole numbers."
    : short ? `Release all ${short.owed} owed of ${short.productName} before advancing.`
    : over ? `You can advance at most ${advanceRoom(over.item!, date)} of ${over.productName}.`
    : DR_STOCK_DEDUCTION && !sourcesComplete(lines.map((r) => ({ quantity: total(r), sources: partsOf(r) }))) ? "Warehouse quantities must add up to each line's quantity."
    : "";

  const submit = async () => {
    if (savingRef.current || blocker || !driver) return;
    const approvalText = approvalPrompt(stock.check, stock.level, warehouseName, productName);
    if (approvalText && !window.confirm(approvalText)) return;

    const contractLines: ContractLine[] = [];
    lines.forEach((r, index) => {
      if (r.contractItemId) contractLines.push({ contractItemId: r.contractItemId, quantity: r.quantity, ...(r.advance > 0 ? { advance: r.advance } : {}), deliveryLineIndex: index });
    });
    const onAgreement = lines.some((r) => agreement.items.some((item) => item.productCode.toLowerCase() === r.productCode.toLowerCase()));
    if (!contractLines.length && !onAgreement && !window.confirm(`None of these items are on ${agreement.contractId}, so this DR won't count toward the agreement. Create it anyway?`)) return;
    const payload: CreateDeliveryPayload = {
      companyId: customer.companyId,
      // The agreement's FOR client: strict matching requires it, and it fills "Delivered to".
      forCompanyId: agreement.forCompanyId || undefined,
      date,
      poNo: agreement.agreementType === "PO" ? agreement.poNumber : "",
      preparedBy,
      deliveredBy: driver.label,
      deliveredById: driver.userId,
      deliveredByType: driver.type,
      deliveredByOptionId: driver.deliveryOptionId,
      comments: remarks,
      items: lines.map((r) => ({
        productId: productById(r) || undefined,
        productCode: r.productCode,
        unit: r.unit || "PC",
        description: r.productName,
        quantity: total(r),
        serialNumbers: [],
        sources: partsOf(r),
      })),
      status: "printed",
      warehouseId,
      contractLines,
    };

    savingRef.current = true;
    setSaving(true);
    try {
      const res = await deliveryService.createAndPopulateSheet(payload);
      if (contractLines.length && (res.contractReleaseError || (res.releasesRecorded ?? 0) < releaseRowCount(contractLines))) {
        setNotCounted({
          res,
          message: res.contractReleaseError || `DR #${res.drNumber} was saved, but it was not counted toward the agreement. Do not release it again; send DR #${res.drNumber} to an admin.`,
        });
        return;
      }
      if (res.status === "pending_approval") {
        toast.success("Sent for approval. It will count once a manager approves it.");
      } else {
        toast.success(`DR #${res.drNumber} created.`);
      }
      onOpenChange(false);
      onReleased(res);
    } catch (err) {
      const e = err as { response?: { data?: { error?: string } }; message?: string };
      toast.error(e.response?.data?.error || e.message || "Failed to create the delivery receipt.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(v) => {
        if (saving) return;
        if (!v && notCounted) onReleased(notCounted.res);
        onOpenChange(v);
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Release · {agreement.contractId}</SheetTitle>
          <SheetDescription>
            {customer.companyName}
            {agreement.agreementType === "PO" && agreement.poNumber ? ` · PO ${agreement.poNumber}` : ""}
            {agreement.description ? ` · ${agreement.description}` : ""}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-4 px-4">
          {DR_STOCK_DEDUCTION && <WarehouseSelect value={warehouseId} onChange={setWarehouseId} warehouses={warehouses} />}
          <div className="space-y-2">
            <Label>
              Delivered By <span className="text-destructive">*</span>
            </Label>
            <SearchableSelect
              value={deliveredBy}
              triggerProps={{ "aria-label": `Delivered by: ${driver?.label ?? "none selected"}` }}
              onValueChange={setDeliveredBy}
              options={drivers.map((d) => ({ value: d.value, label: d.label }))}
              placeholder="Select driver"
              searchPlaceholder="Search drivers..."
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="release-date">Date</Label>
              <Input id="release-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="release-prepared-by">Prepared By</Label>
              <Input id="release-prepared-by" value={preparedBy} disabled />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="release-remarks">Remarks</Label>
            <Textarea id="release-remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2} />
          </div>

          <div className="space-y-3">
            <Label>Items</Label>
            {rows.map((r) => (
              <div key={r.key} className="space-y-1 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    {r.contractItemId ? (
                      <>
                        <p className="truncate text-sm font-medium">{r.productName}</p>
                        <p className="text-xs text-muted-foreground">owed {r.owed}{r.unit ? ` ${r.unit}` : ""}</p>
                      </>
                    ) : (
                      <SearchableSelect
                        value={r.productCode}
                        onValueChange={(code) => pickExtraProduct(r.key, code)}
                        options={productOptions}
                        placeholder="Extra item (not counted)"
                        searchPlaceholder="Search products..."
                      />
                    )}
                  </div>
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    className="w-20"
                    value={Number.isFinite(r.quantity) ? r.quantity : ""}
                    onChange={(e) => update(r.key, { quantity: e.target.value === "" ? 0 : Number(e.target.value) })}
                    aria-label={`Quantity for ${r.productName || "extra item"}`}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                    title="Remove"
                    aria-label={`Remove ${r.productName || "extra item"}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                {r.contractItemId && r.quantity > r.owed && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    More than owed ({r.owed}). The extra {r.quantity - r.owed} will not pay future periods; use Advance for that.
                  </p>
                )}
                {r.item && advanceRoom(r.item, date) > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex min-h-9 items-center gap-2 text-sm">
                      <Checkbox
                        checked={r.advance > 0}
                        onCheckedChange={(checked) => update(r.key, { advance: checked === true ? advanceRoom(r.item!, date) : 0 })}
                      />
                      Advance for {monthLabel(nextStart(r.item, date))}
                    </label>
                    {r.advance > 0 && (
                      <Input
                        type="number"
                        min={0}
                        max={advanceRoom(r.item, date)}
                        step={1}
                        className="mr-10 w-20"
                        value={r.advance}
                        onChange={(e) => update(r.key, { advance: e.target.value === "" ? 0 : Number(e.target.value) })}
                        aria-label={`Advance quantity for ${r.productName}`}
                      />
                    )}
                  </div>
                )}
                {DR_STOCK_DEDUCTION && r.productCode && (
                  <LineSources
                    value={partsOf(r)}
                    onChange={(next) => update(r.key, { sources: storedSources(next, warehouseId) })}
                    quantity={total(r)}
                    warehouses={warehouses}
                    check={stock.check}
                    productId={productById(r)}
                    productName={r.productName}
                  />
                )}
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={addExtra}>
              <Plus className="mr-1 h-4 w-4" /> Add extra item
            </Button>
          </div>
        </div>

        {notCounted && (
          <div role="alert" className="mx-4 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <p className="font-medium">Not counted toward {agreement.contractId}</p>
            <p>{notCounted.message}</p>
          </div>
        )}

        <div className="px-4">
          <SkippedStockNotice check={stock.check} warehouseName={warehouseName} productName={productName} />
        </div>

        <SheetFooter className="sticky bottom-0 border-t bg-background">
          {!notCounted && (
            <div aria-live="polite" className="space-y-1 text-sm">
              <p className="font-medium">
                Releases {formatQty(summary.releasing)}
                <span className="font-normal text-muted-foreground">
                  {summary.remaining.length
                    ? ` · ${formatQty(summary.remaining)} still owed on ${agreement.contractId} after this`
                    : ` · nothing left owed on ${agreement.contractId} after this`}
                </span>
              </p>
              {summary.skipped.length > 0 && (
                <p className="text-xs text-amber-700 dark:text-amber-400">Left off this DR: {summary.skipped.join(", ")}</p>
              )}
              {blocker && <p id="release-blocker" className="text-xs text-muted-foreground">{blocker}</p>}
            </div>
          )}
          <Button onClick={submit} disabled={saving || Boolean(notCounted) || Boolean(blocker)} aria-describedby={blocker ? "release-blocker" : undefined}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Release
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
