"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import {
  ColumnDef,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  SortingState,
  PaginationState,
  useReactTable,
} from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Pencil,
  Eye,
  Trash2,
  Plus,
  Download,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export { ArrowUpDown };

/** Optional per-column classes for the desktop table (width, visibility). */
type ColumnMeta = { className?: string } | undefined;

interface EntityTableProps<TData> {
  title: string;
  hideMobileTitle?: boolean;
  hideSearch?: boolean;
  hideHeader?: boolean;
  /** Controlled search is filtered by the parent so reports share the same rows. */
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  /** Names what search covers; the placeholder stays short so every search box matches. */
  searchHint?: string;
  /** Pass only while a filter or search is active. */
  onClearFilters?: () => void;
  /** Fixed column widths and tight desktop rows; give each column a width in meta.className. */
  compact?: boolean;
  sortableHeaders?: boolean;
  /** Order shown before the user picks a column. */
  initialSorting?: SortingState;
  belowToolbar?: React.ReactNode;
  hideTransferButtons?: boolean;
  hideImportButton?: boolean;
  columns: ColumnDef<TData>[];
  data: TData[];
  loading?: boolean;
  emptyState?: React.ReactNode;
  onCreateNew?: () => void;
  /** Optional custom element rendered in place of the "Create New" button. */
  headerActions?: React.ReactNode;
  /** Optional controls rendered beside the table toolbar. */
  toolbarFilters?: React.ReactNode;
  onEdit?: (row: TData) => void;
  onView?: (row: TData) => void;
  onDelete?: (row: TData) => void;
  onExport?: (data: TData[]) => void;
  onImport?: (file: File) => void;
  onRowClick?: (row: TData) => void;
  getRowClassName?: (row: TData) => string;
  /** Show the title as a visible heading. Off by default: the top bar already names the page. */
  showTitle?: boolean;
  getRowId?: (row: TData) => string;
  /** Which rows a "select" column may check. Selection is keyed by getRowId. */
  enableRowSelection?: (row: TData) => boolean;
  /** Controls shown above the table while rows are selected. */
  selectionActions?: (rows: TData[], clear: () => void) => React.ReactNode;
  mobileLayout?: {
    primary: string[];
    labels: Record<string, string>;
    detailsLabel?: string;
    /** Replaces the default first-field heading in mobile records only. */
    renderTitle?: (row: TData) => React.ReactNode;
  };
}

export function EntityTable<TData>({
  title,
  hideMobileTitle = false,
  hideSearch = false,
  hideHeader = false,
  searchValue,
  onSearchChange,
  searchHint,
  onClearFilters,
  compact = false,
  sortableHeaders = false,
  initialSorting = [],
  belowToolbar,
  hideTransferButtons = false,
  hideImportButton = false,
  columns,
  data,
  loading = false,
  emptyState = <span role="status">No results found.</span>,
  onCreateNew,
  headerActions,
  toolbarFilters,
  onEdit,
  onView,
  onDelete,
  onExport,
  onImport,
  onRowClick,
  getRowClassName,
  showTitle = false,
  getRowId,
  enableRowSelection,
  selectionActions,
  mobileLayout,
}: EntityTableProps<TData>) {
  const [requestedSorting, setSorting] = React.useState<SortingState>(initialSorting);
  const sorting = React.useMemo(() => sortableHeaders
    ? requestedSorting.filter(({ id }) => columns.some((column) =>
      (column.id ?? ("accessorKey" in column ? column.accessorKey : undefined)) === id,
    ))
    : requestedSorting, [columns, requestedSorting, sortableHeaders]);
  const [globalFilter, setGlobalFilter] = React.useState("");
  const [pagination, setPagination] = React.useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });
  const importRef = React.useRef<HTMLInputElement>(null);
  const pendingPointerNavigation = React.useRef(false);

  const actionColumn: ColumnDef<TData> = {
    id: "actions",
    header: "Actions",
    cell: ({ row }) => (
      <div className="flex items-center gap-1">
        {onView && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="View record"
            title="View"
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
              onView(row.original);
            }}
          >
            <Eye className="h-4 w-4" />
          </Button>
        )}
        {onEdit && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Edit record" className="h-8 w-8 text-muted-foreground hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
              onEdit(row.original);
            }}
          >
            <Pencil className="h-4 w-4" />
          </Button>
        )}
        {onDelete && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Delete record" className="h-8 w-8 text-muted-foreground hover:text-destructive"
            onClick={(event) => {
              event.stopPropagation();
              onDelete(row.original);
            }}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
    ),
  };

  const allColumns = onView || onEdit || onDelete ? [...columns, actionColumn] : columns;

  const table = useReactTable({
    data,
    columns: allColumns,
    state: { sorting, globalFilter, pagination },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId,
    enableRowSelection: enableRowSelection ? (row) => enableRowSelection(row.original) : true,
    manualPagination: false,
    manualFiltering: onSearchChange !== undefined,
    autoResetPageIndex: true,
  });

  const { pageIndex, pageSize } = pagination;
  const pageCount = table.getPageCount();
  const filteredRowCount = table.getFilteredRowModel().rows.length;
  const from = filteredRowCount === 0 ? 0 : pageIndex * pageSize + 1;
  const to = Math.min((pageIndex + 1) * pageSize, filteredRowCount);

  const handlePageNavigation = React.useCallback((action: () => void) => {
    action();
  }, []);

  const handlePagePointerDown = React.useCallback(
    (
      event: React.PointerEvent<HTMLButtonElement>,
      action: () => void,
    ) => {
      if (event.button !== 0) return;

      pendingPointerNavigation.current = true;
      handlePageNavigation(action);
      window.setTimeout(() => {
        pendingPointerNavigation.current = false;
      }, 1_000);
    },
    [handlePageNavigation],
  );

  const handlePageClick = React.useCallback(
    (action: () => void) => {
      if (pendingPointerNavigation.current) {
        pendingPointerNavigation.current = false;
        return;
      }
      handlePageNavigation(action);
    },
    [handlePageNavigation],
  );

  // Render only a window of page numbers around the current page instead of
  // every page, keeping the footer fast and responsive for large datasets.
  const getPageNumbers = (): (number | "ellipsis")[] => {
    const pages: (number | "ellipsis")[] = [];
    const maxVisible = 5;
    const start = Math.max(0, pageIndex - Math.floor(maxVisible / 2));
    const end = Math.min(pageCount, start + maxVisible);
    if (start > 0) {
      pages.push(0);
      if (start > 1) pages.push("ellipsis");
    }
    for (let i = start; i < end; i++) pages.push(i);
    if (end < pageCount) {
      if (end < pageCount - 1) pages.push("ellipsis");
      pages.push(pageCount - 1);
    }
    return pages;
  };

  const handleExport = () => {
    if (onExport) {
      onExport(table.getFilteredRowModel().rows.map((r) => r.original));
    }
  };

  const handleImportClick = () => importRef.current?.click();

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && onImport) {
      onImport(file);
      e.target.value = "";
    }
  };

  const searchInput = !hideSearch && <Input
    aria-label={searchHint ?? `Search ${title}`}
    title={searchHint}
    data-register-search
    aria-keyshortcuts="/"
    placeholder="Search..."
    value={searchValue ?? globalFilter}
    onChange={(e) => {
      if (onSearchChange) onSearchChange(e.target.value);
      else setGlobalFilter(e.target.value);
      if (pagination.pageIndex !== 0) {
        setPagination((p) => ({ ...p, pageIndex: 0 }));
      }
    }}
    className="h-8 w-full sm:w-[220px]"
  />;

  return (
    <div className={cn("space-y-4 min-w-0", compact && "compact-register")} data-mobile-list={!!mobileLayout}>
      {/* Header row */}
      {!hideHeader && !showTitle && !headerActions && !onCreateNew && <h1 className="sr-only">{title}</h1>}
      {!hideHeader && (showTitle || headerActions || onCreateNew) && <div className={cn("flex flex-col gap-2 sm:flex-row sm:items-center", showTitle ? "sm:justify-between" : "sm:justify-end")}>
        <h1 className={hideMobileTitle || !showTitle ? "sr-only" : "text-lg font-semibold"}>{title}</h1>
        {headerActions ? (
          headerActions
        ) : onCreateNew ? (
          <Button
            onClick={onCreateNew}
            className="w-full sm:w-auto"
          >
            <Plus className="mr-2 h-4 w-4" />
            Create New
          </Button>
        ) : null}
      </div>}

      {/* Card */}
      <div className="rounded-xl border border-border/70 bg-card p-4 space-y-4 overflow-hidden flex flex-col shadow-card">
        {/* Toolbar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground whitespace-nowrap">
              Show
            </span>
            <Select
              value={String(pageSize)}
              onValueChange={(v) => {
                setPagination((current) => ({
                  ...current,
                  pageIndex: 0,
                  pageSize: Number(v),
                }));
              }}
            >
              <SelectTrigger className="h-8 w-[70px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[10, 25, 50, 100].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-sm text-muted-foreground">entries</span>

            {toolbarFilters}

            {!hideTransferButtons && onExport && (
              <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={handleExport}>
                <Download className="h-3.5 w-3.5" />
                Export
              </Button>
            )}

            {!hideTransferButtons && !hideImportButton && onImport && <>
              <input
                ref={importRef}
                type="file"
                accept=".csv,.xlsx,.xls"
                className="hidden"
                onChange={handleFileChange}
              />
              <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={handleImportClick}>
                <Upload className="h-3.5 w-3.5" />
                Import
              </Button>
            </>}

            {onClearFilters && <Button type="button" variant="ghost" size="sm" onClick={onClearFilters}>Clear filters</Button>}
          </div>

          {searchInput}
        </div>

        {belowToolbar}

        {selectionActions && table.getSelectedRowModel().rows.length > 0 && selectionActions(
          table.getSelectedRowModel().rows.map((row) => row.original),
          () => table.resetRowSelection(),
        )}

        {mobileLayout && <div className="space-y-3 md:hidden">
          <label className="flex flex-wrap items-center gap-2 text-sm">Sort by
            <Select value={sorting[0]?.id ?? ""} onValueChange={selected => setSorting(selected ? [{ id: selected, desc: false }] : [])}><SelectTrigger aria-label="Sort records" className="min-h-11 max-w-full rounded-md border bg-background px-2 text-base"><SelectValue /></SelectTrigger><SelectContent>
              <SelectItem value="">Default order</SelectItem>
              {table.getAllLeafColumns().filter(column => column.getCanSort()).map(column => <SelectItem key={column.id} value={column.id}>{mobileLayout.labels[column.id] ?? column.id}</SelectItem>)}
            </SelectContent></Select>
            {sorting.length > 0 && <Button variant="outline" onClick={() => setSorting([{ ...sorting[0], desc: !sorting[0].desc }])}>{sorting[0].desc ? "Descending" : "Ascending"}</Button>}
          </label>
          {loading ? <div className="space-y-2 p-2"><span role="status" className="sr-only">Loading records…</span>{Array.from({ length: pagination.pageSize }, (_, i) => <div key={i} aria-hidden="true" className="space-y-2 rounded-xl border p-3"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-1/2" /></div>)}</div> : !table.getRowModel().rows.length ? <div className="py-8 text-center text-muted-foreground">{emptyState}</div> : table.getRowModel().rows.map(row => {
            const cells = row.getVisibleCells();
            const field = (cell: typeof cells[number]) => <div key={cell.id} className="min-w-0 space-y-1"><dt className="text-xs text-muted-foreground">{mobileLayout.labels[cell.column.id] ?? cell.column.id}</dt><dd className="break-words text-sm [overflow-wrap:anywhere]">{flexRender(cell.column.columnDef.cell, cell.getContext())}</dd></div>;
            const statusCell = cells.find(cell => cell.column.id === "status");
            const extra = cells.filter(cell => !mobileLayout.primary.includes(cell.column.id) && cell.column.id !== "actions");
            return <article key={row.id} className={cn("rounded-lg border bg-background p-4 space-y-3", getRowClassName?.(row.original))}>
              {statusCell && <div className="flex items-start justify-between gap-3"><span className="min-w-0 text-base font-semibold">{mobileLayout.renderTitle ? mobileLayout.renderTitle(row.original) : mobileLayout.labels[mobileLayout.primary[0]] ? String(row.getValue(mobileLayout.primary[0]) ?? "") : "Record"}</span><span className="shrink-0">{flexRender(statusCell.column.columnDef.cell, statusCell.getContext())}</span></div>}
              <dl className="grid grid-cols-1 gap-3">{mobileLayout.primary.filter(id => id !== "status" && !(statusCell && id === mobileLayout.primary[0])).map(id => cells.find(cell => cell.column.id === id)).filter(cell => !!cell).map(field)}</dl>
              {extra.length > 0 && <details><summary className="cursor-pointer py-3 text-sm font-medium">{mobileLayout.detailsLabel ?? "More details"}</summary><dl className="grid gap-3">{extra.map(field)}</dl></details>}
              <div className="flex flex-wrap gap-2 border-t pt-3">{onRowClick && <Button variant="outline" onClick={() => onRowClick(row.original)}>View details</Button>}{cells.filter(cell => cell.column.id === "actions").map(cell => <div key={cell.id} className="mobile-record-actions">{flexRender(cell.column.columnDef.cell, cell.getContext())}</div>)}</div>
            </article>;
          })}
        </div>}
        {/* Table wrapper with horizontal scroll */}
        <div className={`${mobileLayout ? "hidden md:block " : ""}overflow-x-auto -mx-4 -mb-4 px-4 pb-4`}>
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((hg) => (
                <TableRow key={hg.id} className="border-b border-border">
                  {hg.headers.map((header) => {
                    const label = header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext());
                    const canSort = sortableHeaders && !header.isPlaceholder && header.column.getCanSort();
                    const direction = canSort ? header.column.getIsSorted() : false;
                    return (
                      <TableHead key={header.id} className={cn("font-medium text-muted-foreground", (header.column.columnDef.meta as ColumnMeta)?.className)} aria-sort={direction ? (direction === "asc" ? "ascending" : "descending") : undefined}>
                        {canSort ? (
                          <Button type="button" variant="ghost" size="sm" className="h-auto gap-1.5 whitespace-normal px-0 py-2 text-left font-medium" onClick={() => header.column.toggleSorting()}>
                            {label}
                            {direction === "asc" ? <ArrowUp aria-hidden="true" /> : direction === "desc" ? <ArrowDown aria-hidden="true" /> : <ArrowUpDown aria-hidden="true" />}
                          </Button>
                        ) : label}
                      </TableHead>
                    );
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {loading ? (
                <>
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={allColumns.length} className="p-0">
                      <span role="status" className="sr-only">Loading records…</span>
                    </TableCell>
                  </TableRow>
                  {Array.from({ length: pagination.pageSize }, (_, i) => (
                    <TableRow key={i} aria-hidden="true" className="h-9 hover:bg-transparent">
                      {allColumns.map((_, c) => (
                        <TableCell key={c}><Skeleton className="h-3" style={{ width: `${55 + ((i * 7 + c * 13) % 40)}%` }} /></TableCell>
                      ))}
                    </TableRow>
                  ))}
                </>
              ) : table.getRowModel().rows.length ? (
                table.getRowModel().rows.map((row) => (
                  <TableRow
                    key={row.id}
                    onClick={() => onRowClick?.(row.original)}
                    className={`${onRowClick ? "cursor-pointer" : ""} ${getRowClassName?.(row.original) ?? ""}`}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id} className={(cell.column.columnDef.meta as ColumnMeta)?.className}>
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={allColumns.length}
                    className="h-24 text-center text-muted-foreground"
                  >
                    {emptyState}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        {/* Pagination footer */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pt-2">
          <p className="text-sm text-muted-foreground">
            Showing {from} to {to} of {filteredRowCount} entries
          </p>
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8 flex-shrink-0"
              onClick={() =>
                handlePageClick(() => table.previousPage())
              }
              onPointerDown={(event) =>
                handlePagePointerDown(event, () => table.previousPage())
              }
              disabled={!table.getCanPreviousPage()}
              aria-label="Previous page"
            >
              ←
            </Button>
            {mobileLayout && <span className="px-2 text-sm md:hidden">Page {pageCount ? pageIndex + 1 : 0} of {pageCount}</span>}
            {getPageNumbers().map((p, idx) =>
              p === "ellipsis" ? (
                <span
                  key={`ellipsis-${idx}`}
                  className={`${mobileLayout ? "hidden md:inline " : ""}px-1 text-sm text-muted-foreground select-none`}
                >
                  …
                </span>
              ) : (
                <Button
                  key={p}
                  type="button"
                  variant={pageIndex === p ? "default" : "outline"}
                  size="icon"
                  className={`${mobileLayout ? "hidden md:inline-flex " : ""}h-8 w-8 flex-shrink-0 ${pageIndex === p ? "bg-primary text-primary-foreground hover:bg-primary/90" : ""}`}
                  onClick={() =>
                    handlePageClick(() => table.setPageIndex(p))
                  }
                  onPointerDown={(event) =>
                    handlePagePointerDown(event, () => table.setPageIndex(p))
                  }
                  aria-label={`Go to page ${p + 1}`}
                  aria-current={pageIndex === p ? "page" : undefined}
                >
                  {p + 1}
                </Button>
              ),
            )}
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8 flex-shrink-0"
              onClick={() =>
                handlePageClick(() => table.nextPage())
              }
              onPointerDown={(event) =>
                handlePagePointerDown(event, () => table.nextPage())
              }
              disabled={!table.getCanNextPage()}
              aria-label="Next page"
            >
              →
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
