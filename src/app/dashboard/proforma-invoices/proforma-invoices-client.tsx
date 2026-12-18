"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { Ban, ChevronDown, Download, ExternalLink, Eye, Loader2, MoreHorizontal, Paperclip, Pencil, Plus, Printer, RefreshCw, Save, SlidersHorizontal, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePickerInput, MonthPickerInput, parseDateValue } from "@/components/ui/date-picker";
import { manilaToday } from "@/lib/contractStatus";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EntityTable } from "@/components/ui/entity-table";
import { FilterMultiSelect } from "@/components/ui/filter-multi-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { DocumentRegisterHeader } from "@/components/document-register-header";
import { ExplainedBadge, FieldError, FormSection, LoadFailure } from "@/components/register-parts";
import { ScanStatus } from "@/components/scan-status";
import { BusinessDocumentPrintFrame, type BusinessDocumentPrintHandle } from "@/components/business-document-print-frame";
import { ProformaInvoicePrintDocument } from "@/components/proforma-invoice-print-document";
import { InvoiceReferenceTypeSelector } from "@/components/delivery-release-reference-field";
import { resolveUserSignatureUrls, type UserSignatureUrls } from "@/lib/userSignatures";
import type { InvoiceReferenceMode } from "@/lib/deliveryReference";
import { isLegacyProforma, priceProformaItems, sequenceOf } from "@/lib/proforma/domain";
import type { ProformaInput, ProformaInvoice, ProformaStatus } from "@/types/proformaInvoice";
import type { SalesOrder, SalesOrderItem } from "@/types/salesOrder";

const money = (value: number) => value.toLocaleString("en-PH", { style: "currency", currency: "PHP" });
const day = (value?: string) => {
  const date = new Date(value && value.length === 10 ? `${value}T00:00:00` : value ?? "");
  return Number.isNaN(date.getTime()) ? value ?? "" : date.toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "numeric" });
};
const errorText = (error: unknown) => error instanceof Error ? error.message : "Unable to process the Proforma Invoice.";
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/proforma-invoices${url}`, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
type OrderOption = { id: string; number: string; trNo: string; customer: string; total: number };
type OrderDetail = { order: SalesOrder; sourceItems: SalesOrderItem[]; items: ProformaInvoice["items"]; issuedAmount: number; availableAmount: number };
type CompanyOption = { id: string; name: string };
const emptyLegacy = { trNo: "", customerId: "", poNo: "" };
const STATUS: Record<ProformaStatus, { label: string; variant: "secondary" | "outline" | "destructive" }> = {
  DRAFT: { label: "Draft", variant: "outline" },
  ISSUED: { label: "Issued", variant: "secondary" },
  CANCELLED: { label: "Cancelled", variant: "destructive" },
};
/** Drafts first, then the highest number. */
const sortNumber = (invoice: ProformaInvoice) => sequenceOf(invoice.invoiceNo) || Number.MAX_SAFE_INTEGER;
const NEWEST_FIRST = [{ id: "invoiceNo", desc: true }];
const needsReview = (invoice: ProformaInvoice) => invoice.importIssue.includes("REVIEW");
const canEdit = (invoice: ProformaInvoice, isAdmin: boolean) => isLegacyProforma(invoice)
  ? isAdmin && invoice.status !== "CANCELLED"
  : invoice.status === "DRAFT" || (invoice.status === "ISSUED" && !!invoice.salesOrderId);

export default function ProformaInvoicesPage({ isAdmin }: { isAdmin: boolean }) {
  type ImportPreview = Awaited<ReturnType<typeof import("@/lib/proforma/import").importTracker>>;
  const [batch, setBatch] = useState<ImportPreview | null>(null);
  const [invoices, setInvoices] = useState<ProformaInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState<ProformaStatus | "ALL">("ALL");
  const [search, setSearch] = useState("");
  const [filterCustomers, setFilterCustomers] = useState<string[]>([]);
  const [filterCreators, setFilterCreators] = useState<string[]>([]);
  const [filterReview, setFilterReview] = useState<string[]>([]);
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [filterMonth, setFilterMonth] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [form, setForm] = useState<ProformaInput | null>(null);
  const formBaseline = useRef("");
  const [showErrors, setShowErrors] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<ProformaInvoice | null>(null);
  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [mode, setMode] = useState<InvoiceReferenceMode>("SALES_ORDER");
  const legacyMode = mode === "TR_NUMBER";
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [orderLoading, setOrderLoading] = useState(false);
  const orderRequest = useRef(0);
  const [preview, setPreview] = useState<ProformaInvoice | null>(null);
  const [cancelTarget, setCancelTarget] = useState<ProformaInvoice | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProformaInvoice | null>(null);
  const [signatureUrls, setSignatureUrls] = useState<UserSignatureUrls>({});
  const printFrame = useRef<BusinessDocumentPrintHandle>(null);
  const scanInput = useRef<HTMLInputElement>(null);
  const scanTarget = useRef<ProformaInvoice | null>(null);
  const load = useCallback(async () => {
    setLoading(true); setLoadFailed(false);
    try { setInvoices(await request<ProformaInvoice[]>("")); } catch (error) { setLoadFailed(true); toast.error(errorText(error)); } finally { setLoading(false); }
  }, []);
  async function importInvoices(token?: string) {
    setBusy(true);
    try {
      const result = await request<ImportPreview>("/import", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      if (!token) setBatch(result);
      else {
        setBatch(null);
        toast.success(`Imported ${result.ready.length} invoices.`);
        await load();
      }
    } catch (error) {
      setBatch(null);
      toast.error(errorText(error));
      if (token) await load();
    } finally { setBusy(false); }
  }
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) setSignatureUrls({}); });
    if (preview) void resolveUserSignatureUrls([preview.preparedBy]).then(value => { if (active) setSignatureUrls(value); }).catch(() => {});
    return () => { active = false; };
  }, [preview]);

  const openForm = useCallback(async (invoice?: ProformaInvoice, orderId?: string) => {
    setBusy(true);
    try {
      const options = await request<{ orders: OrderOption[]; companies?: CompanyOption[] }>("/options");
      setOrders(options.orders); setCompanies(options.companies ?? []); setDetail(null); setShowErrors(false);
      setEditingInvoice(invoice ?? null);
      setMode(invoice && isLegacyProforma(invoice) ? "TR_NUMBER" : "SALES_ORDER");
      const start = (next: ProformaInput) => { formBaseline.current = JSON.stringify(next); setForm(next); };
      if (invoice && isLegacyProforma(invoice)) {
        start({ id: invoice.id, expectedVersion: invoice.version, salesOrderId: "", date: invoice.date, drNo: invoice.drNo, notes: invoice.notes, remarks: invoice.remarks, items: invoice.items, legacy: { trNo: invoice.trNo, customerId: invoice.customerId, poNo: invoice.poNo } });
      } else if (invoice) {
        const selected = await request<OrderDetail>(`/options?salesOrderId=${encodeURIComponent(invoice.salesOrderId)}`);
        setDetail({ ...selected, availableAmount: selected.availableAmount + (invoice.status === "ISSUED" ? invoice.totalAmount : 0) });
        start({ id: invoice.id, expectedVersion: invoice.version, salesOrderId: invoice.salesOrderId, date: invoice.date, drNo: invoice.drNo, notes: invoice.notes, remarks: invoice.remarks, items: invoice.items });
      } else {
        const selected = orderId ? await request<OrderDetail>(`/options?salesOrderId=${encodeURIComponent(orderId)}`) : null;
        setDetail(selected);
        start({ id: crypto.randomUUID(), expectedVersion: 0, salesOrderId: selected?.order.salesOrderId || "", date: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()), drNo: "", notes: "", remarks: selected?.order.remarks || "", items: selected?.items || [] });
      }
    } catch (error) { toast.error(errorText(error)); } finally { setBusy(false); }
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("salesOrderId"), invoiceId = params.get("invoiceId");
    if (orderId) void Promise.resolve().then(() => openForm(undefined, orderId));
    else if (invoiceId) void request<ProformaInvoice>(`/${encodeURIComponent(invoiceId)}`).then(setPreview).catch(error => toast.error(errorText(error)));
  }, [openForm]);
  async function selectOrder(id: string) {
    const token = ++orderRequest.current;
    setOrderLoading(true); setDetail(null);
    setForm(previous => previous ? { ...previous, salesOrderId: id, items: [], remarks: "" } : null);
    try {
      const selected = await request<OrderDetail>(`/options?salesOrderId=${encodeURIComponent(id)}`);
      if (token !== orderRequest.current) return;
      setDetail(selected);
      setForm(previous => previous ? { ...previous, salesOrderId: id, items: selected.items, remarks: selected.order.remarks } : null);
    } catch (error) { if (token === orderRequest.current) toast.error(errorText(error)); } finally { if (token === orderRequest.current) setOrderLoading(false); }
  }
  function switchMode(next: InvoiceReferenceMode) {
    if (next === mode) return;
    orderRequest.current++;
    setMode(next); setDetail(null); setOrderLoading(false);
    setForm(previous => previous ? { ...previous, salesOrderId: "", items: [], remarks: "", legacy: next === "TR_NUMBER" ? emptyLegacy : undefined } : null);
  }
  const closeForm = () => { orderRequest.current++; setOrderLoading(false); setForm(null); };
  function requestCloseForm() {
    if (busy || !form) return;
    if (JSON.stringify(form) !== formBaseline.current) setDiscardOpen(true);
    else closeForm();
  }
  const setLegacy = (patch: Partial<typeof emptyLegacy>) => setForm(previous => previous ? { ...previous, legacy: { ...emptyLegacy, ...previous.legacy, ...patch } } : null);
  const setLine = (index: number, patch: Partial<ProformaInput["items"][number]>) => setForm(previous => previous ? { ...previous, items: previous.items.map((line, i) => i === index ? { ...line, ...patch } : line) } : null);

  const pricing = useMemo(() => {
    const sourceItems = legacyMode ? [] : detail?.sourceItems;
    if (!form || !sourceItems || (legacyMode && !form.items.length)) return { items: [], error: "" };
    try { return { items: priceProformaItems(form.items, sourceItems), error: "" }; }
    catch (error) {
      return { error: errorText(error), items: form.items.map(item => {
        try { return priceProformaItems([item], sourceItems)[0]; }
        catch { return { ...item, discountAmount: 0, amount: 0 }; }
      }) };
    }
  }, [form, detail, legacyMode]);
  const priced = pricing.items;
  const total = priced.reduce((sum, item) => sum + item.amount, 0);
  const ready = legacyMode || !!detail;
  const overLimit = !legacyMode && !!detail && total > detail.availableAmount + 0.005;
  const editingIssued = editingInvoice?.status === "ISSUED";
  // One year ahead allows advance billing and still catches a mistyped year.
  const today = manilaToday();
  const maxInvoiceDate = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`.replace(/-02-29$/, "-02-28");

  /** A draft needs a source and valid lines; issuing also needs a total within the order. */
  function formErrors(issue: boolean) {
    const errors: { reference?: string; date?: string; items?: string } = {};
    if (!form) return errors;
    if (legacyMode) {
      if (!form.legacy?.trNo.trim() || !form.legacy.customerId) errors.reference = "Enter the legacy SO / TR number and select the customer.";
    } else if (!detail) errors.reference = "Select a Sales Order.";
    if (!form.date) errors.date = "Enter the invoice date.";
    if (pricing.error) errors.items = pricing.error;
    else if (issue && ready && (!priced.length || total <= 0)) errors.items = "Add at least one item with an amount above zero.";
    else if (issue && overLimit) errors.items = "This amount exceeds the remaining Sales Order total. Reduce it before issuing.";
    return errors;
  }
  const [attemptedIssue, setAttemptedIssue] = useState(false);
  const errors = showErrors ? formErrors(attemptedIssue) : {};

  function validate(issue: boolean) {
    setAttemptedIssue(issue); setShowErrors(true);
    const found = Object.values(formErrors(issue));
    if (found.length) toast.error(found[0]);
    return !found.length;
  }
  async function save(issue: boolean) {
    if (!form || orderLoading) return;
    setBusy(true);
    try {
      const saved = await request<ProformaInvoice>("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, issue, requestId: crypto.randomUUID() }) });
      setForm({ ...form, expectedVersion: saved.version });
      if (saved.status === "ISSUED") {
        toast.success(editingIssued ? "Proforma updated in both sheets." : `Issued ${saved.invoiceNo}`);
        setPreview(saved);
      } else toast.success("Draft saved.");
      setForm(null); await load();
    } catch (error) { toast.error(errorText(error)); await load(); } finally { setBusy(false); }
  }
  async function cancelInvoice(invoice: ProformaInvoice) {
    setBusy(true);
    try {
      const updated = await request<ProformaInvoice>(`/${invoice.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", expectedVersion: invoice.version, requestId: crypto.randomUUID() }) });
      toast.success("Proforma cancelled.");
      setPreview(previous => previous?.id === updated.id ? updated : previous); setCancelTarget(null); await load();
    } catch (error) { toast.error(errorText(error)); } finally { setBusy(false); }
  }
  async function deleteDraft(invoice: ProformaInvoice) {
    setBusy(true);
    try {
      await request(`/${invoice.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedVersion: invoice.version, requestId: crypto.randomUUID() }) });
      toast.success("Draft deleted.");
      setPreview(previous => previous?.id === invoice.id ? null : previous); setDeleteTarget(null); await load();
    } catch (error) { toast.error(errorText(error)); setDeleteTarget(null); await load(); } finally { setBusy(false); }
  }
  async function upload(invoice: ProformaInvoice, file: File, kind: "pdf" | "scan") {
    const body = new FormData(); body.set("file", file); body.set("kind", kind); body.set("version", String(invoice.version));
    const updated = await request<ProformaInvoice>(`/${invoice.id}/files`, { method: "POST", body });
    setPreview(previous => previous?.id === updated.id ? updated : previous); await load(); toast.success(kind === "pdf" ? "PDF saved to Google Drive." : "Scanned copy uploaded.");
  }
  const pickScan = useCallback((invoice: ProformaInvoice) => { scanTarget.current = invoice; scanInput.current?.click(); }, []);
  async function pdf(saveToDrive: boolean) {
    if (!preview) return;
    setBusy(true);
    try {
      const { generateBusinessDocumentPdf } = await import("@/lib/businessDocumentPdf");
      const base64 = await generateBusinessDocumentPdf(<ProformaInvoicePrintDocument invoice={preview} signatureUrls={signatureUrls} />);
      const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
      const file = new File([bytes], `${preview.invoiceNo || "Draft-Proforma"}.pdf`, { type: "application/pdf" });
      if (saveToDrive) await upload(preview, file, "pdf");
      else { const url = URL.createObjectURL(file); const anchor = document.createElement("a"); anchor.href = url; anchor.download = file.name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 10000); }
    } catch (error) { toast.error(errorText(error)); } finally { setBusy(false); }
  }

  const columns = useMemo<ColumnDef<ProformaInvoice>[]>(() => [
    { accessorKey: "invoiceNo", sortingFn: (a, b) => sortNumber(a.original) - sortNumber(b.original), header: "Proforma No.", meta: { className: "w-[12%]" }, cell: ({ row }) => <span className="font-semibold tabular-nums">{row.original.invoiceNo || "Draft"}</span> },
    { accessorKey: "date", header: "Date", meta: { className: "w-[8%]" }, cell: ({ row }) => day(row.original.date) },
    { accessorKey: "companyName", header: "Customer", meta: { className: "w-[17%]" }, cell: ({ row }) => <span className="line-clamp-2" title={row.original.companyName}>{row.original.companyName}</span> },
    { accessorKey: "salesOrderNo", header: "Sales Order / TR", meta: { className: "w-[11%]" }, cell: ({ row }) => <div className="flex flex-col">{row.original.salesOrderId ? <Link className="text-primary underline" href={`/dashboard/sales-orders/${row.original.salesOrderId}`}>{row.original.salesOrderNo}</Link> : <span>{isLegacyProforma(row.original) ? "Legacy TR" : "No Sales Order"}</span>}<span className="text-xs text-muted-foreground">{row.original.trNo ? `TR ${row.original.trNo}` : "No TR"}</span></div> },
    { accessorKey: "totalAmount", header: "Total", meta: { className: "w-[11%] text-right" }, cell: ({ row }) => <span className="tabular-nums">{money(row.original.totalAmount)}</span> },
    { accessorKey: "status", header: "Status", meta: { className: "w-[12%]" }, cell: ({ row }) => {
      const invoice = row.original;
      return <div className="flex flex-col items-start gap-1 md:flex-row md:flex-wrap md:items-center md:gap-x-1.5">
        <Badge variant={STATUS[invoice.status].variant}>{STATUS[invoice.status].label}</Badge>
        {invoice.status === "ISSUED" && <ScanStatus link={invoice.scanLink || undefined} label={`Open scanned copy of ${invoice.invoiceNo} (opens in new tab)`} />}
        {needsReview(invoice) && <ExplainedBadge label="Needs review" className="border-warning/40 text-warning"><p>Imported from the old tracker: {invoice.importIssue}</p>{isAdmin && <Button size="sm" variant="outline" onClick={() => setPreview(invoice)}>Resolve</Button>}</ExplainedBadge>}
      </div>;
    } },
    { accessorKey: "notes", header: "Notes", meta: { className: "w-[9%]" }, cell: ({ row }) => <span className="line-clamp-2" title={row.original.notes}>{row.original.notes}</span> },
    { id: "lastUpdated", accessorFn: invoice => invoice.updatedAt || invoice.createdAt, header: "Created / updated", meta: { className: "w-[12%]" }, cell: ({ row }) => {
      const { createdAt, createdByName, updatedAt, updatedByName } = row.original;
      const stamp = new Date(updatedAt || createdAt || "");
      return <div className="flex flex-col text-xs" title={Number.isNaN(stamp.getTime()) ? undefined : `Last updated ${stamp.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })}${updatedByName ? ` by ${updatedByName}` : ""}`}>
        <span className="text-foreground">{[createdByName || "—", day(createdAt)].filter(Boolean).join(" · ")}</span>
        {updatedAt && <span className="text-muted-foreground">{["Updated", day(updatedAt), updatedByName && `by ${updatedByName}`].filter(Boolean).join(" ")}</span>}
      </div>;
    } },
    { id: "actions", header: "Actions", meta: { className: "w-[8%]" }, cell: ({ row }) => {
      const invoice = row.original;
      const name = invoice.invoiceNo || "draft";
      const editable = canEdit(invoice, isAdmin);
      const resume = invoice.status === "DRAFT" && editable;
      const cancellable = invoice.status === "ISSUED" && (isAdmin || !isLegacyProforma(invoice));
      const hasMenu = editable || cancellable || invoice.status === "ISSUED" || !!invoice.pdfLink || !!invoice.scanLink;
      return <div className="flex items-center gap-1">
        {resume
          ? <Button variant="outline" size="sm" disabled={busy} aria-label={`Resume draft for ${invoice.companyName}`} onClick={() => void openForm(invoice)}>Resume</Button>
          : <Button variant="outline" size="sm" aria-label={`Open proforma ${name}`} onClick={() => setPreview(invoice)}>Open</Button>}
        {hasMenu && <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="h-10 w-10 text-muted-foreground hover:text-foreground md:h-8 md:w-8" title="More actions" aria-label={`More actions for proforma ${name}`}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {editable && !resume && <DropdownMenuItem disabled={busy} onClick={() => void openForm(invoice)}><Pencil className="mr-2 h-4 w-4" />Edit proforma</DropdownMenuItem>}
            {resume && <DropdownMenuItem onClick={() => setPreview(invoice)}><Eye className="mr-2 h-4 w-4" />Preview draft</DropdownMenuItem>}
            {invoice.pdfLink && <DropdownMenuItem onClick={() => window.open(invoice.pdfLink, "_blank", "noopener")}><ExternalLink className="mr-2 h-4 w-4" />View saved PDF (opens in new tab)</DropdownMenuItem>}
            {invoice.status === "ISSUED" && <DropdownMenuItem disabled={busy} onClick={() => pickScan(invoice)}><Upload className="mr-2 h-4 w-4" />Upload scanned proforma</DropdownMenuItem>}
            {cancellable && <DropdownMenuItem variant="destructive" disabled={busy} onClick={() => setCancelTarget(invoice)}><Ban className="mr-2 h-4 w-4" />Cancel proforma</DropdownMenuItem>}
            {resume && <DropdownMenuItem variant="destructive" disabled={busy} onClick={() => setDeleteTarget(invoice)}><Trash2 className="mr-2 h-4 w-4" />Delete draft</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>;
    } },
  ], [busy, openForm, pickScan, isAdmin]);

  /* Filters */
  const options = (values: (string | undefined)[]) => [...new Set(values.filter((value): value is string => !!value))].sort().map(value => ({ value, label: value }));
  const term = search.trim().toLowerCase();
  const matching = invoices.filter(invoice =>
    (!term || [invoice.invoiceNo, invoice.companyName, invoice.salesOrderNo, invoice.trNo, invoice.poNo, invoice.drNo, invoice.notes, invoice.createdByName].join(" ").toLowerCase().includes(term)) &&
    (!filterCustomers.length || filterCustomers.includes(invoice.companyName)) &&
    (!filterCreators.length || filterCreators.includes(invoice.createdByName ?? "")) &&
    (!filterReview.length || filterReview.includes(needsReview(invoice) ? "review" : "ok")) &&
    (!filterFrom || invoice.date >= filterFrom) &&
    (!filterTo || invoice.date <= filterTo) &&
    (!filterMonth || invoice.date.startsWith(filterMonth)));
  const visible = matching.filter(invoice => status === "ALL" || invoice.status === status);
  const panelChips = [
    { key: "from", label: "Invoice date from", value: filterFrom, reset: () => setFilterFrom("") },
    { key: "to", label: "Invoice date to", value: filterTo, reset: () => setFilterTo("") },
    { key: "month", label: "Invoice month", value: filterMonth, reset: () => setFilterMonth("") },
  ].filter(chip => chip.value);
  const hasFilters = !!(search || filterCustomers.length || filterCreators.length || filterReview.length || panelChips.length || status !== "ALL");
  const clearFilters = () => { setSearch(""); setStatus("ALL"); setFilterCustomers([]); setFilterCreators([]); setFilterReview([]); setFilterFrom(""); setFilterTo(""); setFilterMonth(""); };
  const toolbarFilters = <>
    {([
      ["Customer", "All customers", "Customer", filterCustomers, setFilterCustomers, options(invoices.map(invoice => invoice.companyName))],
      ["Created by", "Anyone", "Created by", filterCreators, setFilterCreators, options(invoices.map(invoice => invoice.createdByName))],
      ["Review", "Any", "Import review", filterReview, setFilterReview, [{ value: "review", label: "Needs review" }, { value: "ok", label: "No review needed" }]],
    ] satisfies [string, string, string, string[], (values: string[]) => void, { value: string; label: string }[]][]).map(([short, emptyLabel, label, values, onChange, choices]) => (
      <div key={label} className="flex w-full items-center gap-2 sm:w-auto">
        <span className="whitespace-nowrap text-sm text-muted-foreground">{short}</span>
        <div className="min-w-0 flex-1 sm:w-[130px] sm:flex-none"><FilterMultiSelect label={label} emptyLabel={emptyLabel} className="h-8" values={values} options={choices} onChange={onChange} /></div>
      </div>
    ))}
    <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" aria-expanded={filtersOpen} aria-controls="proforma-advanced-filters" onClick={() => setFiltersOpen(open => !open)}>
      <SlidersHorizontal className="h-3.5 w-3.5" />More filters{panelChips.length > 0 ? ` (${panelChips.length})` : ""}
      <ChevronDown className={`h-3.5 w-3.5 transition-transform ${filtersOpen ? "rotate-180" : ""}`} />
    </Button>
  </>;
  const filterPanel = <>
    <div id="proforma-advanced-filters" hidden={!filtersOpen} className="rounded-md border bg-muted/20 p-4">
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2 lg:grid-cols-4 [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:gap-2">
          <div><Label htmlFor="proforma-filter-from">Invoice date from</Label><DatePickerInput id="proforma-filter-from" value={filterFrom} max={filterTo || undefined} onChange={value => { setFilterFrom(value); setFilterMonth(""); }} /></div>
          <div><Label htmlFor="proforma-filter-to">Invoice date to</Label><DatePickerInput id="proforma-filter-to" value={filterTo} min={filterFrom || undefined} onChange={value => { setFilterTo(value); setFilterMonth(""); }} /></div>
          <div><Label htmlFor="proforma-filter-month">Invoice month</Label><MonthPickerInput id="proforma-filter-month" value={filterMonth} onChange={value => { setFilterMonth(value); setFilterFrom(""); setFilterTo(""); }} /></div>
        </div>
        <p className="text-sm text-muted-foreground">Choosing an invoice month replaces the invoice date range, and the other way around.</p>
      </div>
    </div>
    {panelChips.length > 0 && <div className="flex flex-wrap items-center gap-2" aria-label="Applied filters">
      {panelChips.map(chip => <Button key={chip.key} type="button" variant="secondary" size="sm" className="h-auto max-w-full gap-1 py-1 text-xs" aria-label={`Remove ${chip.label}: ${chip.value}`} onClick={chip.reset}><span className="truncate">{chip.label}: {chip.value}</span><X className="h-3 w-3 shrink-0" /></Button>)}
    </div>}
  </>;

  const previewTotalDiscount = preview?.items.reduce((sum, item) => sum + item.discountAmount, 0) ?? 0;

  return <div className="min-w-0 space-y-6">
    <DocumentRegisterHeader
      title="Proforma Invoices"
      loading={loading}
      actions={<>
        {isAdmin && <Button variant="outline" disabled={loading || busy} onClick={() => void importInvoices()}>Import Missing Invoices</Button>}
        <Button variant="outline" onClick={() => void load()} disabled={loading || busy}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button><Button onClick={() => void openForm()} disabled={busy}><Plus className="mr-2 h-4 w-4" />Create New</Button>
      </>}
      cards={(["ALL", "ISSUED", "DRAFT", "CANCELLED"] as const).map(value => {
        const rows = matching.filter(invoice => value === "ALL" || invoice.status === value);
        return { label: value === "ALL" ? "Total" : STATUS[value].label, count: rows.length, amount: `₱${rows.reduce((sum, invoice) => sum + invoice.totalAmount, 0).toLocaleString("en-PH", { maximumFractionDigits: 0 })}`, selected: status === value, onClick: () => setStatus(value) };
      })}
    />
    {loadFailed && !loading && <LoadFailure what="proforma invoices" onRetry={() => void load()} />}
    <EntityTable
      title="Proforma Invoices"
      columns={columns}
      data={visible}
      loading={loading}
      emptyState={loadFailed ? <></> : undefined}
      initialSorting={NEWEST_FIRST}
      hideHeader
      sortableHeaders
      compact
      hideTransferButtons
      getRowId={invoice => invoice.id}
      searchValue={search}
      onSearchChange={setSearch}
      searchHint="Search proforma no., customer, SO, TR, PO, DR, notes or creator"
      onClearFilters={hasFilters ? clearFilters : undefined}
      toolbarFilters={toolbarFilters}
      belowToolbar={filterPanel}
      mobileLayout={{
        primary: ["invoiceNo", "companyName", "status"],
        renderTitle: invoice => invoice.invoiceNo || "Draft",
        labels: { invoiceNo: "Proforma", date: "Date", companyName: "Customer", salesOrderNo: "Sales Order / TR", totalAmount: "Total", status: "Status", notes: "Notes", lastUpdated: "Created / updated", actions: "Actions" },
      }}
    />

    <input ref={scanInput} type="file" className="hidden" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={async event => {
      const file = event.target.files?.[0]; event.target.value = "";
      const invoice = scanTarget.current;
      if (!file || !invoice) return;
      setBusy(true);
      try { await upload(invoice, file, "scan"); } catch (error) { toast.error(errorText(error)); } finally { setBusy(false); }
    }} />

    <Dialog open={!!batch} onOpenChange={open => { if (!open && !busy) setBatch(null); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import Missing Invoices</DialogTitle>
          <DialogDescription>Ready invoices will be issued in the app. The Invoice and Payment Tracker will stay unchanged.</DialogDescription>
        </DialogHeader>
        {batch && <>
          <h3 className="font-semibold">Ready to issue ({batch.ready.length})</h3>
          {!batch.ready.length && <p>No complete invoices are missing.</p>}
          {batch.ready.map(row => <details key={row.number} className="border-b pb-2 text-sm">
            <summary className="cursor-pointer">{row.action} · {row.number} · {row.customer} · ₱{row.amount.toLocaleString("en-PH")}
              <div className="text-muted-foreground">{row.date} · {row.order}</div>
            </summary>
            {row.items.map((line, index) => <p key={index} className="mt-1 pl-4">{line}</p>)}
          </details>)}
          {!!batch.pending.length && <h3 className="font-semibold">Pending ({batch.pending.length})</h3>}
          {batch.pending.map((reason, index) => <p className="text-sm" key={index}>{reason}</p>)}
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setBatch(null)}>Close</Button>
            {!!batch.ready.length && <Button disabled={busy} onClick={() => void importInvoices(batch.token)}>
              {busy ? "Importing…" : `Import and issue (${batch.ready.length})`}
            </Button>}
          </div>
        </>}
      </DialogContent>
    </Dialog>

    {/* Create / edit */}
    <Dialog open={!!form} onOpenChange={open => { if (!open) requestCloseForm(); }}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[80vw]">
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle>{editingIssued ? `Edit Proforma Invoice ${editingInvoice?.invoiceNo}` : form?.expectedVersion ? "Edit draft Proforma Invoice" : "Create Proforma Invoice"}</DialogTitle>
          <DialogDescription className="sr-only">Choose a source, adjust the items, then save as a draft or issue. A number is assigned when issued.</DialogDescription>
        </DialogHeader>
        {form && <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6"><div className="space-y-6">
          <FormSection title="Source document">
            {isAdmin && <InvoiceReferenceTypeSelector mode={mode} onChange={switchMode} disabled={busy || editingIssued} />}
            {legacyMode ? <div className="grid gap-4 md:grid-cols-3">
              <div className="space-y-1.5"><Label htmlFor="proforma-legacy-tr">Legacy SO / TR No. <span className="text-destructive">*</span></Label><Input id="proforma-legacy-tr" placeholder="e.g. 1318" maxLength={50} value={form.legacy?.trNo ?? ""} onChange={event => setLegacy({ trNo: event.target.value })} /></div>
              <div className="space-y-1.5"><Label id="proforma-legacy-customer">Customer <span className="text-destructive">*</span></Label><SearchableSelect value={form.legacy?.customerId ?? ""} onValueChange={customerId => setLegacy({ customerId })} options={companies.map(company => ({ value: company.id, label: company.name }))} triggerProps={{ "aria-labelledby": "proforma-legacy-customer" }} placeholder="Select customer" searchPlaceholder="Search customer…" emptyText="No active customers" disabled={busy} /></div>
              <div className="space-y-1.5"><Label htmlFor="proforma-legacy-po">PO No.</Label><Input id="proforma-legacy-po" maxLength={100} value={form.legacy?.poNo ?? ""} onChange={event => setLegacy({ poNo: event.target.value })} /></div>
              <p className="text-sm text-muted-foreground md:col-span-3">For orders recorded before Sales Orders. Type the line items below. No order-total limit applies.</p>
            </div> : <div className="space-y-1.5"><Label id="proforma-order">Sales Order <span className="text-destructive">*</span></Label><SearchableSelect value={form.salesOrderId} onValueChange={id => void selectOrder(id)} options={orders.map(order => ({ value: order.id, label: `${order.number} · TR ${order.trNo || "—"} · ${order.customer}` }))} triggerProps={{ "aria-labelledby": "proforma-order" }} placeholder="Select Sales Order" searchPlaceholder="Search SO, TR or customer…" emptyText="No active Sales Orders" disabled={busy || editingIssued} /></div>}
            <FieldError message={errors.reference} />
            {orderLoading && <p role="status" className="text-sm text-muted-foreground">Loading Sales Order items…</p>}
            {detail && <div className="rounded-md border bg-muted/30 p-3 text-sm"><p className="font-semibold">{detail.order.customerNameSnapshot}</p><p className="tabular-nums text-muted-foreground">PO {detail.order.customerPONo || "—"} · Order total {money(detail.order.grandTotal)} · Available {money(detail.availableAmount)}</p></div>}
          </FormSection>

          <FormSection title="Invoice details">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="proforma-date">Invoice date <span className="text-destructive">*</span></Label><DatePickerInput id="proforma-date" value={form.date} max={maxInvoiceDate} endMonth={parseDateValue(maxInvoiceDate)} onChange={date => setForm({ ...form, date })} /><FieldError message={errors.date} /></div>
              <div className="space-y-1.5"><Label htmlFor="proforma-dr">DR No.</Label><Input id="proforma-dr" value={form.drNo} onChange={event => setForm({ ...form, drNo: event.target.value })} /></div>
            </div>
          </FormSection>

          <FormSection title="Items">
            {form.items.length > 0 && <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="text-left text-muted-foreground"><th className="min-w-56 px-1 font-medium">Product name</th><th className="w-24 min-w-20 px-1 font-medium">Unit</th><th className="w-28 min-w-24 px-1 font-medium">Quantity</th><th className="w-36 min-w-28 px-1 font-medium">Unit price</th><th className="w-36 min-w-28 px-1 text-right font-medium">Amount</th><th className="w-10"><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>{form.items.map((item, index) => <tr key={index} className="align-top">
                <td className="p-1"><Textarea aria-label={`Product name ${index + 1}`} value={item.productName} onChange={event => setLine(index, { productName: event.target.value })} /></td>
                <td className="p-1"><Input aria-label={`Unit ${index + 1}`} value={item.unit} onChange={event => setLine(index, { unit: event.target.value })} /></td>
                <td className="p-1"><Input aria-label={`Quantity ${index + 1}`} type="number" min="0.000001" step="any" value={item.quantity} onChange={event => setLine(index, { quantity: Number(event.target.value) })} /></td>
                <td className="p-1"><Input aria-label={`Unit price ${index + 1}`} type="number" min="0" step="0.01" value={item.unitPrice} onChange={event => setLine(index, { unitPrice: Number(event.target.value) })} /></td>
                <td className="p-1 pt-3 text-right tabular-nums">{money(priced[index]?.amount ?? 0)}{(priced[index]?.discountAmount ?? 0) > 0 && <div className="text-xs text-muted-foreground">Discount {money(priced[index].discountAmount)}</div>}</td>
                <td className="p-1"><Button type="button" variant="ghost" size="icon" className="text-muted-foreground hover:text-destructive" aria-label={`Remove item ${index + 1}`} onClick={() => setForm({ ...form, items: form.items.filter((_, i) => i !== index) })}><Trash2 className="h-4 w-4" /></Button></td>
              </tr>)}</tbody>
            </table></div>}
            <Button type="button" variant="outline" size="sm" disabled={!ready || busy} onClick={() => setForm({ ...form, items: [...form.items, { salesOrderItemId: "", productName: "", unit: "", quantity: 1, unitPrice: 0 }] })}><Plus className="mr-2 h-4 w-4" />Add manual item</Button>
            <FieldError message={errors.items || pricing.error} />
            <div className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm tabular-nums" aria-live="polite">
              <div className="flex flex-wrap justify-between gap-x-6 gap-y-1">
                <span className="text-muted-foreground">Items: <span className="text-foreground">{form.items.length} {form.items.length === 1 ? "line" : "lines"}</span></span>
                <span className="font-semibold">Total amount due: {money(total)}</span>
              </div>
              {detail && <div className="space-y-1 border-t pt-2">
                <p className="text-muted-foreground">Remaining on {detail.order.salesOrderNo} after this proforma: <span className="text-foreground">{money(detail.availableAmount - total)}</span></p>
                {overLimit && <p role="alert" className="text-destructive">This proforma is {money(total - detail.availableAmount)} over the remaining balance and can&apos;t be issued.</p>}
              </div>}
            </div>
          </FormSection>

          <FormSection title="Remarks and notes">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="proforma-remarks">Remarks (printed)</Label><Textarea id="proforma-remarks" value={form.remarks} onChange={event => setForm({ ...form, remarks: event.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="proforma-notes">Notes (internal only)</Label><Textarea id="proforma-notes" placeholder="e.g. 50% DP" value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })} /></div>
            </div>
          </FormSection>
        </div></div>}
        <DialogFooter className="border-t px-6 py-4">
          <Button variant="outline" disabled={busy} onClick={requestCloseForm}>Cancel</Button>
          {!editingIssued && <Button variant="outline" disabled={busy || orderLoading} onClick={() => { if (validate(false)) void save(false); }}>Save as Draft</Button>}
          <Button disabled={busy || orderLoading} onClick={() => { if (!validate(true)) return; if (editingIssued) void save(true); else setIssueOpen(true); }}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {editingIssued ? "Save changes" : "Issue Proforma"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{editingInvoice ? "Discard your changes?" : "Discard this proforma?"}</AlertDialogTitle>
          <AlertDialogDescription>What you entered will be lost.{!editingIssued && " Use Save as Draft to keep it."}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { setDiscardOpen(false); closeForm(); }}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={issueOpen} onOpenChange={setIssueOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Issue this proforma?</AlertDialogTitle>
          <AlertDialogDescription>
            {(legacyMode ? companies.find(company => company.id === form?.legacy?.customerId)?.name : detail?.order.customerNameSnapshot) || "Selected customer"} · {money(total)}. A number is assigned now and the proforma is copied to the source tracker. Check the items and total first.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction onClick={() => { setIssueOpen(false); void save(true); }}>Issue</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    {/* Preview */}
    <Dialog open={!!preview} onOpenChange={open => { if (!open && !busy) setPreview(null); }}>
      {preview && <DialogContent className="flex h-[92dvh] max-h-[92dvh] w-[100vw] max-w-none flex-col gap-0 rounded-b-none p-0 sm:w-[95vw] sm:max-w-4xl sm:rounded-lg">
        <DialogHeader className="space-y-2 border-b px-4 py-4 pr-12 text-left sm:px-6">
          <DialogTitle className="text-lg sm:text-xl">{preview.invoiceNo ? `Proforma Invoice ${preview.invoiceNo}` : "Draft Proforma Invoice"}</DialogTitle>
          <DialogDescription className="sr-only">Details and print preview for {preview.invoiceNo || "this draft"}</DialogDescription>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={STATUS[preview.status].variant}>{STATUS[preview.status].label}</Badge>
            {needsReview(preview) && <Badge variant="outline" className="border-warning/40 text-warning">Needs review</Badge>}
          </div>
        </DialogHeader>
        <Tabs defaultValue="details" className="flex min-h-0 flex-1 flex-col gap-4 px-4 py-4 sm:px-6">
          <TabsList className="grid w-full grid-cols-2 sm:inline-grid sm:w-fit">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="print">Print preview</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="mt-0 min-h-0 flex-1 space-y-5 overflow-y-auto">
            <div className="rounded-lg border bg-muted/40 p-4">
              <p className="text-xs text-muted-foreground">Customer</p>
              <p className="mt-1 break-words text-base font-semibold leading-snug">{preview.companyName}</p>
            </div>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
              {[["Invoice date", day(preview.date)], ["Sales Order", preview.salesOrderNo], ["SO / TR number", preview.trNo], ["PO number", preview.poNo], ["DR number", preview.drNo], ["Prepared by", preview.preparedBy]].map(([label, value]) => <div key={label} className="space-y-0.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words text-sm font-medium">{value || <span className="text-muted-foreground">None</span>}</dd></div>)}
            </dl>
            {needsReview(preview) && <div className="space-y-3 rounded-md border border-warning/40 bg-tint-amber px-3 py-2 text-sm">
              <p>Imported record needs review: {preview.importIssue}</p>
              {isAdmin && <ProformaReviewResolver key={`${preview.id}-${preview.version}`} invoice={preview} onSaved={value => { setPreview(value); void load(); }} />}
            </div>}
            <section aria-label="Invoice items" className="space-y-2">
              <h3 className="text-sm font-semibold">Items</h3>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th className="px-4 py-2.5 text-left font-medium">Product name</th><th className="w-24 px-4 py-2.5 text-center font-medium">Qty</th><th className="w-36 px-4 py-2.5 text-right font-medium">Unit price</th><th className="w-36 px-4 py-2.5 text-right font-medium">Amount</th></tr></thead>
                  <tbody className="divide-y">{preview.items.map((item, index) => <tr key={index}><td className="break-words px-4 py-3">{item.productName}</td><td className="px-4 py-3 text-center tabular-nums">{item.quantity} {item.unit}</td><td className="px-4 py-3 text-right tabular-nums">{money(item.unitPrice)}</td><td className="px-4 py-3 text-right font-medium tabular-nums">{money(item.amount)}</td></tr>)}</tbody>
                </table>
              </div>
              {previewTotalDiscount > 0 && <div className="flex justify-between text-sm tabular-nums sm:ml-auto sm:w-72"><span>Less discount</span><span>{money(previewTotalDiscount)}</span></div>}
              <div className="flex items-center justify-between rounded-lg bg-primary/10 px-4 py-3 sm:ml-auto sm:w-72">
                <span className="text-sm font-medium text-muted-foreground">Total</span>
                <span className="text-lg font-bold tabular-nums">{money(preview.totalAmount)}</span>
              </div>
            </section>
            {(isAdmin || !isLegacyProforma(preview)) && <ProformaNotesEditor key={`${preview.id}-${preview.version}`} invoice={preview} onSaved={value => { setPreview(value); void load(); }} />}
          </TabsContent>
          {/* forceMount keeps the print frame loaded so Print works from either tab. */}
          <TabsContent value="print" forceMount className="mt-0 min-h-0 flex-1 overflow-hidden rounded-md border data-[state=inactive]:pointer-events-none data-[state=inactive]:fixed data-[state=inactive]:top-0 data-[state=inactive]:-left-[9999px] data-[state=inactive]:h-[1123px] data-[state=inactive]:w-[794px]">
            <BusinessDocumentPrintFrame ref={printFrame} title={preview.invoiceNo || "Draft Proforma"}><ProformaInvoicePrintDocument invoice={preview} signatureUrls={signatureUrls} /></BusinessDocumentPrintFrame>
          </TabsContent>
        </Tabs>
        <div className="flex flex-col-reverse gap-2 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:px-6">
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" disabled={busy} className="w-full sm:w-auto">{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <MoreHorizontal className="mr-2 h-4 w-4" />}More</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void pdf(false)}><Download className="mr-2 h-4 w-4" />Download PDF</DropdownMenuItem>
              {preview.status === "ISSUED" && <>
                <DropdownMenuItem onClick={() => void pdf(true)}><Save className="mr-2 h-4 w-4" />Save PDF to Drive</DropdownMenuItem>
                <DropdownMenuItem onClick={() => pickScan(preview)}><Upload className="mr-2 h-4 w-4" />Upload scanned proforma</DropdownMenuItem>
              </>}
            </DropdownMenuContent>
          </DropdownMenu>
          {preview.pdfLink && <Button variant="outline" asChild className="w-full sm:w-auto"><a href={preview.pdfLink} target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-2 h-4 w-4" />Saved PDF</a></Button>}
          {preview.scanLink && <Button variant="outline" asChild className="w-full sm:w-auto"><a href={preview.scanLink} target="_blank" rel="noopener noreferrer"><Paperclip className="mr-2 h-4 w-4" />View scanned copy</a></Button>}
          <Button disabled={busy} className="w-full sm:w-auto" onClick={() => void printFrame.current?.print().catch(error => toast.error(errorText(error)))}><Printer className="mr-2 h-4 w-4" />Print invoice</Button>
        </div>
      </DialogContent>}
    </Dialog>

    <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open && !busy) setDeleteTarget(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this draft?</AlertDialogTitle>
          <AlertDialogDescription>The draft for {deleteTarget?.companyName} ({money(deleteTarget?.totalAmount ?? 0)}) will be permanently deleted. This cannot be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep draft</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={event => { event.preventDefault(); if (deleteTarget) void deleteDraft(deleteTarget); }}>Delete draft</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog open={!!cancelTarget} onOpenChange={open => { if (!open && !busy) setCancelTarget(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel {cancelTarget?.invoiceNo}?</AlertDialogTitle>
          <AlertDialogDescription>The proforma will stop counting toward the Sales Order total. Its number and history will be retained.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep proforma</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={event => { event.preventDefault(); if (cancelTarget) void cancelInvoice(cancelTarget); }}>Cancel proforma</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

function ProformaReviewResolver({ invoice, onSaved }: { invoice: ProformaInvoice; onSaved: (invoice: ProformaInvoice) => void }) {
  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [orderId, setOrderId] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (invoice.salesOrderId) return;
    void request<{ orders: OrderOption[] }>("/options").then(value => setOrders(value.orders.filter(order => order.customer.trim().toLowerCase() === invoice.companyName.trim().toLowerCase()))).catch(error => toast.error(errorText(error)));
  }, [invoice]);
  async function resolve() {
    setSaving(true);
    try {
      onSaved(await request<ProformaInvoice>(`/${invoice.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "review", expectedVersion: invoice.version, salesOrderId: orderId || undefined }) }));
      toast.success(orderId ? "Sales Order linked." : "Marked as reviewed.");
    } catch (error) { toast.error(errorText(error)); } finally { setSaving(false); }
  }
  return <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
    {!invoice.salesOrderId && (orders.length
      ? <div className="min-w-0 flex-1 space-y-1.5"><Label id="resolve-proforma-order">Sales Order (optional)</Label>
          <SearchableSelect value={orderId} onValueChange={setOrderId} options={orders.map(order => ({ value: order.id, label: `${order.number} · TR ${order.trNo || "—"} · ${money(order.total)}` }))} triggerProps={{ "aria-labelledby": "resolve-proforma-order" }} placeholder="No Sales Order" searchPlaceholder="Search Sales Order" /></div>
      : <p className="flex-1 text-muted-foreground">No Sales Order found for this customer.</p>)}
    <Button variant="outline" className="bg-background" disabled={saving} onClick={() => void resolve()}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{orderId ? "Link Sales Order" : "Mark reviewed"}</Button>
  </div>;
}

function ProformaNotesEditor({ invoice, onSaved }: { invoice: ProformaInvoice; onSaved: (invoice: ProformaInvoice) => void }) {
  const [notes, setNotes] = useState(invoice.notes);
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      onSaved(await request<ProformaInvoice>(`/${invoice.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "notes", expectedVersion: invoice.version, requestId: crypto.randomUUID(), notes }) }));
      toast.success("Internal notes saved.");
    } catch (error) { toast.error(errorText(error)); } finally { setSaving(false); }
  }
  return <div className="flex items-end gap-2"><div className="flex-1 space-y-1.5"><Label htmlFor="preview-proforma-notes">Notes (internal only)</Label><Input id="preview-proforma-notes" value={notes} maxLength={5000} onChange={event => setNotes(event.target.value)} /></div><Button variant="outline" disabled={saving || notes === invoice.notes} onClick={() => void save()}>Save Notes</Button></div>;
}
