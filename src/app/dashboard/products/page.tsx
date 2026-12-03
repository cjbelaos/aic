"use client";

import { useEffect, useState, useMemo, useSyncExternalStore } from "react";
import { ColumnDef } from "@tanstack/react-table";
import { ArrowUpDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import ExcelJS from "exceljs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Field } from "@/components/ui/field";
import { Badge } from "@/components/ui/badge";
import { EntityTable } from "@/components/ui/entity-table";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { ProductDetailDrawer } from "@/components/product-detail-drawer";
import { ProductReplacementDialog } from "@/components/product-replacement-dialog";
import { ProductRenameDialog } from "@/components/product-rename-dialog";
import { isStoredUserAdmin } from "@/lib/services/product-replacement.service";

// Services
import productService from "@/lib/services/product.service";
import productCategoryService from "@/lib/services/product-category.service";
import productUnitService from "@/lib/services/product-unit.service";
import companyService from "@/lib/services/company.service";

// Types
import {
  Product,
  CreateProductPayload,
  UpdateProductPayload,
} from "@/types/product";
import { ProductCategory } from "@/types/product-category";
import { Company } from "@/types/company";
import { ProductUnit } from "@/types/product-unit";

/* ── Form state (Fixed keys to match interface names) ── */
interface ProductFormState {
  code: string;
  name: string;
  categoryId: string;
  description: string;
  productUnitId: string;
  costPerUnit: number;
  pricePerUnit: number | undefined;
  supplierId: string;
}

const EMPTY_FORM: ProductFormState = {
  code: "",
  name: "",
  categoryId: "",
  description: "",
  productUnitId: "",
  costPerUnit: 0,
  pricePerUnit: undefined,
  supplierId: "",
};

/* ── Excel export ─────────────────────────────────────────── */
async function exportToExcel(rows: Product[]) {
  const worksheetData =
    !rows || rows.length === 0
      ? [
          {
            ProductName: "",
            "Product Category": "",
            ProductDescription: "",
            Unit: "",
            "Cost/Unit": "",
            "Price/Unit": "",
            "Supplier Name": "",
          },
        ]
      : rows.map((r) => {
          return {
            ProductName: r.name || "",
            "Product Category": r.category?.name || r.category?.code || "",
            ProductDescription: r.description || "",
            Unit: r.unit?.name || r.unit?.code || "",
            "Cost/Unit": r.costPerUnit ?? 0,
            "Price/Unit": r.pricePerUnit ?? "",
            "Supplier Name":
              r.supplier?.companyName || r.supplier?.companyId || "",
          };
        });

  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("Products");

  worksheet.addRow(Object.keys(worksheetData[0]));
  worksheetData.forEach((row) => {
    worksheet.addRow(Object.values(row));
  });

  const buffer = await workbook.xlsx.writeBuffer();

  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "products.xlsx";
  anchor.click();

  window.URL.revokeObjectURL(url);
}

/* ── columns ────────────────────────────────────────────── */
type ProductTableRow = Product & {
  categoryName: string;
  unitName: string;
};

const columns: ColumnDef<ProductTableRow>[] = [
  {
    id: "productCode",
    accessorKey: "code",
    header: ({ column }) => (
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3 h-8 font-semibold"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
      >
        Product Code <ArrowUpDown className="ml-1 h-3.5 w-3.5" />
      </Button>
    ),
  },
  {
    id: "productName",
    accessorKey: "name",
    header: ({ column }) => (
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3 h-8 font-semibold"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
      >
        Product Name <ArrowUpDown className="ml-1 h-3.5 w-3.5" />
      </Button>
    ),
  },
  {
    id: "categoryName",
    accessorKey: "categoryName",
    header: ({ column }) => (
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3 h-8 font-semibold"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
      >
        Product Category <ArrowUpDown className="ml-1 h-3.5 w-3.5" />
      </Button>
    ),
  },
  {
    id: "unitName",
    accessorKey: "unitName",
    header: ({ column }) => (
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3 h-8 font-semibold"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
      >
        Unit <ArrowUpDown className="ml-1 h-3.5 w-3.5" />
      </Button>
    ),
  },
  {
    accessorKey: "supplierCount",
    header: "Supplier Count",
    cell: ({ row }) => row.original.supplierCount ?? 0,
  },
  {
    accessorKey: "pricePerUnit",
    header: ({ column }) => (
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3 h-8 font-semibold"
        onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
      >
        Default Selling Price <ArrowUpDown className="ml-1 h-3.5 w-3.5" />
      </Button>
    ),
    cell: ({ row }) => {
      const value = row.original.pricePerUnit;
      return (
        <span className="text-blue-600">
          {value.toLocaleString("en-PH", {
            style: "currency",
            currency: "PHP",
            minimumFractionDigits: 2,
          })}
        </span>
      );
    },
  },
];

/* ── Helper: Fixed lookup state assignment mapping variables ── */
function buildCreatePayload(
  form: ProductFormState,
  lookup: {
    categories: ProductCategory[];
    units: ProductUnit[];
    companies: Company[];
  },
): CreateProductPayload {
  const cat = lookup.categories.find((c) => String(c.id) === form.categoryId);
  const u = lookup.units.find((unit) => String(unit.id) === form.productUnitId);
  const supp = lookup.companies.find((s) => String(s.id) === form.supplierId);

  return {
    code: form.code, // Fixed string target
    name: form.name, // Fixed string target
    category: cat || { id: form.categoryId, code: "", name: form.categoryId },
    description: form.description,
    unit: u || { id: form.productUnitId, code: "", name: form.productUnitId },
    costPerUnit: form.costPerUnit,
    pricePerUnit: form.pricePerUnit ?? 0,
    supplier: supp || {
      id: form.supplierId,
      row: 0,
      companyId: "",
      companyType: "Supplier",
      companyName: "",
      tin: "",
      address: "",
      latitude: undefined,
      longitude: undefined,
      status: "active" as const,
    },
  };
}

function supplierLabel(s: Company): string {
  return s.companyName?.trim() || `Supplier #${s.id}`;
}

const subscribeNoop = () => () => undefined;

export default function ProductsPage() {
  const [data, setData] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Product | null>(null);
  const [form, setForm] = useState<ProductFormState>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [detailTarget, setDetailTarget] = useState<Product | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const isAdmin = useSyncExternalStore(subscribeNoop, isStoredUserAdmin, () => false);
  const [suppliers, setSuppliers] = useState<Company[]>([]);
  const [productUnits, setProductUnits] = useState<ProductUnit[]>([]);
  const [productCategories, setProductCategories] = useState<ProductCategory[]>(
    [],
  );

  const supplierOptions = useMemo(
    () =>
      suppliers.map((s) => ({
        value: String(s.id),
        label: supplierLabel(s),
      })),
    [suppliers],
  );

  const categoryOptions = useMemo(
    () =>
      productCategories.map((cat) => ({
        value: String(cat.id),
        label: cat.name,
      })),
    [productCategories],
  );

  const unitOptions = useMemo(
    () =>
      productUnits.map((unit) => ({
        value: String(unit.id),
        label: unit.name,
      })),
    [productUnits],
  );

  const tableData = useMemo(() => {
    const categoryNames = new Map(productCategories.map(({ id, name }) => [id, name.trim()]));
    const unitNames = new Map(productUnits.map(({ id, name }) => [id, name.trim()]));

    return data.map((product) => ({
      ...product,
      categoryName: categoryNames.get(product.category.id) || "—",
      unitName: unitNames.get(product.unit.id) || "—",
    }));
  }, [data, productCategories, productUnits]);

  const loadProducts = async () => {
    try {
      const products = await productService.getAll();
      setData(productService.selectable(products));
    } catch (err) {
      console.error("Error loading products:", err);
      toast.error("Failed to load products.");
    }
  };

  useEffect(() => {
    loadProducts().finally(() => setLoading(false));

    productUnitService
      .getAll()
      .then((r: any) => {
        if (r?.isSuccess) setProductUnits(r.result);
        else if (Array.isArray(r)) setProductUnits(r);
      })
      .catch(console.error);

    companyService
      .getAll()
      .then((r: any) => {
        if (r?.isSuccess) setSuppliers(r.result);
        else if (Array.isArray(r)) setSuppliers(r);
      })
      .catch(console.error);

    productCategoryService
      .getAll()
      .then((r: any) => {
        if (r?.isSuccess) setProductCategories(r.result);
        else if (Array.isArray(r)) setProductCategories(r);
      })
      .catch(console.error);
  }, []);

  const openCreate = () => {
    setEditTarget(null);
    setForm(EMPTY_FORM);
    setError("");
    setModalOpen(true);
  };

  const openEdit = (row: Product) => {
    setEditTarget(row);
    setError("");
    setModalOpen(true);
  };

  // Populate the edit form once the lookup data is loaded and editTarget is set.
  // This avoids race conditions where the lookup arrays (categories, units, suppliers)
  // haven't finished loading when the user clicks edit.
  useEffect(() => {
    if (!editTarget) return;

    if (
      productCategories.length === 0 ||
      productUnits.length === 0 ||
      suppliers.length === 0
    ) {
      return;
    }

    const row = editTarget;

    const matchedCategory = productCategories.find(
      (c) =>
        c.name.toLowerCase() === (row.category?.name || "").toLowerCase() ||
        String(c.id) === String(row.category?.id),
    );

    // FIXED: Added String() coercion to prevent type matching drops
    const matchedUnit = productUnits.find(
      (u) =>
        u.name.toLowerCase() === (row.unit?.name || "").toLowerCase() ||
        String(u.id) === String(row.unit?.id),
    );

    const matchedSupplier = suppliers.find(
      (s) =>
        s.companyName.toLowerCase() ===
          (row.supplier?.companyName || "").toLowerCase() ||
        String(s.id) === String(row.supplier?.id),
    );

    setForm({
      code: row.code,
      categoryId: matchedCategory
        ? String(matchedCategory.id)
        : row.category?.id || "",
      name: row.name,
      description: row.description || "",
      // FIXED: Ensured fallback is also cleanly treated as string to match item select criteria
      productUnitId: matchedUnit ? String(matchedUnit.id) : row.unit?.id || "",
      costPerUnit: row.costPerUnit,
      pricePerUnit: row.pricePerUnit,
      supplierId: matchedSupplier
        ? String(matchedSupplier.id)
        : row.supplier?.id || "",
    });
  }, [editTarget, productCategories, productUnits, suppliers]);

  const lookupMaps = useMemo(
    () => ({
      categories: productCategories,
      units: productUnits,
      companies: suppliers,
    }),
    [productCategories, productUnits, suppliers],
  );

  const handleSave = async () => {
    if (!form.name.trim() || !form.categoryId || !form.productUnitId) {
      setError("Product name, category, and unit are required.");
      return;
    }

    setSaving(true);
    setError("");

    try {
      if (editTarget) {
        const updatePayload: UpdateProductPayload = {
          id: editTarget.id,
          ...buildCreatePayload(form, lookupMaps),
        };
        await productService.update(updatePayload);
        await loadProducts();
        toast.success("Product updated successfully.");
      } else {
        await productService.create(buildCreatePayload(form, lookupMaps));
        await loadProducts();
        toast.success("Product created successfully.");
      }
      setModalOpen(false);
    } catch (err: any) {
      console.error("Save error:", err);
      const errMsg =
        err.response?.data?.error ||
        err.message ||
        "Server error. Please try again.";
      setError(errMsg);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await productService.delete(deleteTarget.id);
      await loadProducts();
      toast.success(`"${deleteTarget.description}" deleted successfully.`);
    } catch (err: any) {
      console.error("Delete error:", err);
      const errMsg = err.response?.data?.error || "Failed to delete product.";
      toast.error(errMsg);
    } finally {
      setDeleteTarget(null);
    }
  };

  const handleImport = async (file: File) => {
    let toastId: string | number | undefined;

    try {
      const dataBuffer = await file.arrayBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(dataBuffer);

      const worksheet = workbook.worksheets[0];
      if (!worksheet) {
        toast.error("The selected workbook contains no worksheets.");
        return;
      }

      const productsImport: CreateProductPayload[] = [];
      const headers: string[] = [];

      worksheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) {
          row.eachCell((cell) => {
            headers.push(String(cell.value || "").trim());
          });
          return;
        }

        const rowData: Record<string, any> = {};
        row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
          const headerName = headers[colNumber - 1];
          if (headerName) {
            const cellValue =
              cell.value &&
              typeof cell.value === "object" &&
              "result" in cell.value
                ? cell.value.result
                : cell.value;
            rowData[headerName] = cellValue;
          }
        });

        // 1. Match Product Category by Name or Code
        const categoryInput = String(
          rowData["Product Category"] ||
            rowData["ProductCategory"] ||
            rowData["ProductCategoryCode"] ||
            rowData["Category"] ||
            "",
        ).trim();

        const matchedCategory = productCategories.find(
          (c) =>
            c.name.toLowerCase() === categoryInput.toLowerCase() ||
            c.code.toLowerCase() === categoryInput.toLowerCase() ||
            String(c.id) === categoryInput,
        );

        // 2. Match Unit by Name or Code
        const unitInput = String(
          rowData["Unit"] ||
            rowData["UnitCode"] ||
            rowData["Product Unit"] ||
            "",
        ).trim();

        const matchedUnit = productUnits.find(
          (u) =>
            u.name.toLowerCase() === unitInput.toLowerCase() ||
            u.code.toLowerCase() === unitInput.toLowerCase() ||
            String(u.id) === unitInput,
        );

        // 3. Match Supplier by Name, Company ID, or Sheet Row ID
        const supplierInput = String(
          rowData["Supplier Name"] ||
            rowData["SupplierName"] ||
            rowData["SupplierId"] ||
            rowData["Supplier"] ||
            "",
        ).trim();

        const matchedSupplier = suppliers.find(
          (s) =>
            s.companyName.toLowerCase() === supplierInput.toLowerCase() ||
            s.companyId.toLowerCase() === supplierInput.toLowerCase() ||
            String(s.id) === supplierInput,
        );

        const importName = String(
          rowData["ProductName"] ||
            rowData["Product Name"] ||
            rowData["Name"] ||
            "",
        ).trim();

        if (!importName) return;

        const importCategory: ProductCategory = matchedCategory || {
          id: categoryInput,
          code: categoryInput,
          name: categoryInput,
        };
        const importUnit: ProductUnit = matchedUnit || {
          id: unitInput,
          code: unitInput,
          name: unitInput,
        };
        const importSupplier: Company = matchedSupplier || {
          id: supplierInput,
          row: 0,
          companyId: supplierInput,
          companyType: "Supplier",
          companyName: supplierInput,
          tin: "",
          address: "",
          latitude: undefined,
          longitude: undefined,
          status: "active" as const,
        };

        productsImport.push({
          code: "", // Omitted from import layout; set to empty for backend auto-generation
          name: importName,
          category: importCategory,
          description: String(
            rowData["ProductDescription"] ||
              rowData["Product Description"] ||
              rowData["Description"] ||
              "",
          ).trim(),
          unit: importUnit,
          costPerUnit:
            parseFloat(rowData["Cost/Unit"] || rowData["Cost Per Unit"]) || 0,
          pricePerUnit:
            parseFloat(rowData["Price/Unit"] || rowData["Price Per Unit"]) || 0,
          supplier: importSupplier,
        });
      });

      if (productsImport.length === 0) {
        toast.error(
          "No valid product items found inside the selected workbook.",
        );
        return;
      }

      toastId = toast.loading(
        "Clearing existing records and preparing import...",
      );

      try {
        await productService.clearAll();
      } catch (clearErr) {
        console.error("Failed to clear previous records:", clearErr);
        toast.error("Failed to reset existing product list. Import aborted.", {
          id: toastId,
        });
        return;
      }

      toast.loading(`Importing ${productsImport.length} fresh records...`, {
        id: toastId,
      });

      let successCount = 0;
      let failCount = 0;

      for (const product of productsImport) {
        try {
          await productService.create(product);
          successCount++;
        } catch {
          failCount++;
        }
      }

      await loadProducts();

      if (failCount === 0) {
        toast.success(`Successfully imported ${successCount} products.`, {
          id: toastId,
        });
      } else {
        toast.warning(
          `Imported ${successCount} products. ${failCount} failed.`,
          { id: toastId },
        );
      }
    } catch (err) {
      console.error("Import error:", err);
      toast.error("Failed to complete workbook import.", { id: toastId });
    }
  };

  return (
    <>
      <EntityTable
        title="Products"
        columns={columns}
        data={tableData}
        loading={loading}
        onCreateNew={openCreate}
        toolbarFilters={isAdmin ? <Button variant="outline" onClick={() => setRenameOpen(true)}>Bulk rename</Button> : undefined}
        onEdit={openEdit}
        onDelete={(row) => setDeleteTarget(row)}
        onExport={() => exportToExcel(data)}
        onImport={handleImport}
        onRowClick={setDetailTarget}
        mobileLayout={{ primary: ["productName", "productCode", "categoryName"], labels: { productCode: "Product code", productName: "Product name", categoryName: "Category", unitName: "Unit", supplierCount: "Suppliers", pricePerUnit: "Selling price", actions: "Actions" } }}
      />

      <Dialog
        open={modalOpen}
        onOpenChange={(v) => {
          if (!saving) setModalOpen(v);
        }}
      >
        <DialogContent
          className="sm:max-w-[80vw] max-h-[90vh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              {editTarget ? "Edit Product" : "Create Product"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {error && <p className="text-sm text-destructive">{error}</p>}

            {/* Product Code */}
            <div className="space-y-1.5">
              <Label htmlFor="p-code">Product Code *</Label>
              <Input
                id="p-code"
                value={editTarget ? form.code : "Auto-Generated"}
                disabled={true}
              />
            </div>

            {/* Product Name */}
            <div className="space-y-1.5">
              <Label htmlFor="p-name">Product Name *</Label>
              <Input
                id="p-name"
                value={form.name}
                disabled={saving}
                autoCapitalize="characters"
                onChange={(e) => {
                  // Typed and pasted letters become capitals at once; keep the cursor where it was.
                  const input = e.target;
                  const { selectionStart, selectionEnd } = input;
                  input.value = input.value.toUpperCase();
                  input.setSelectionRange(selectionStart, selectionEnd);
                  setForm((f) => ({ ...f, name: input.value }));
                }}
              />
            </div>

            {/* Product Category */}
            <div className="space-y-1.5">
              <Label htmlFor="p-category">Product Category *</Label>
              <SearchableSelect
                value={form.categoryId}
                onValueChange={(v) => setForm((f) => ({ ...f, categoryId: v }))}
                options={categoryOptions}
                placeholder="Select category"
                searchPlaceholder="Search categories..."
                disabled={saving}
              />
            </div>

            {false && (
              <>
                {/* Legacy supplier-specific fields are managed in SupplierProducts. */}
                <div className="space-y-1.5">
                  <Label htmlFor="p-desc">Description</Label>
                  <Input
                    id="p-desc"
                    value={form.description}
                    disabled={saving}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, description: e.target.value }))
                    }
                  />
                </div>
              </>
            )}

            {/* Unit */}
            <div className="space-y-1.5">
              <Label>Unit *</Label>
              <SearchableSelect
                value={form.productUnitId}
                onValueChange={(v) =>
                  setForm((f) => ({ ...f, productUnitId: v }))
                }
                options={unitOptions}
                placeholder="Select unit"
                searchPlaceholder="Search units..."
                disabled={saving}
              />
            </div>

            {/* Default selling price */}
            <div className="grid grid-cols-2 gap-3">
              {false && (
                <div className="space-y-1.5">
                  <Label htmlFor="p-cost">Cost / Unit *</Label>
                  <Input
                    id="p-cost"
                    type="number"
                    min={0}
                    step="0.01"
                    value={form.costPerUnit}
                    disabled={saving}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        costPerUnit: parseFloat(e.target.value) || 0,
                      }))
                    }
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="p-price">Default Selling Price</Label>
                <Input
                  id="p-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.pricePerUnit ?? ""}
                  disabled={saving}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      pricePerUnit: e.target.value
                        ? parseFloat(e.target.value)
                        : undefined,
                    }))
                  }
                />
              </div>
            </div>

            {false && (
              <>
                {/* Suppliers are edited as separate SupplierProducts records. */}
                <div className="space-y-1.5">
                  <Label htmlFor="p-supplier">Supplier *</Label>
                  <SearchableSelect
                    value={form.supplierId}
                    onValueChange={(v) =>
                      setForm((f) => ({ ...f, supplierId: v }))
                    }
                    options={supplierOptions}
                    placeholder="Select supplier"
                    searchPlaceholder="Search suppliers..."
                    disabled={saving}
                  />
                </div>
              </>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </Button>
            <Button disabled={saving} onClick={handleSave}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProductRenameDialog open={isAdmin && renameOpen} onClose={() => setRenameOpen(false)} onDone={() => { void loadProducts(); }} />
      <ProductReplacementDialog
        open={isAdmin && !!deleteTarget}
        source={deleteTarget ? { productId: deleteTarget.productId ?? deleteTarget.id, code: deleteTarget.code, name: deleteTarget.name } : null}
        onClose={() => setDeleteTarget(null)}
        onDone={() => { void loadProducts(); }}
        onDeactivateOnly={handleDelete}
      />
      <ConfirmDeleteDialog
        open={!isAdmin && !!deleteTarget}
        title="Delete Product"
        description={`Are you sure you want to delete "${deleteTarget?.description}"? This action cannot be undone.`}
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
      <ProductDetailDrawer
        product={detailTarget}
        open={!!detailTarget}
        onOpenChange={(open) => {
          if (!open) setDetailTarget(null);
        }}
      />
    </>
  );
}
