// Printable A4 stock release slip. Internal document: quantities only.
// Pure: keep free of "@/" imports and UI libraries so the focused tests can compile it.

import type { ReleaseNames, ReleaseView } from "./releaseReport.ts";

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export function releaseSlipHtml(
  release: ReleaseView,
  names: ReleaseNames & { warehouseAddress(id: string): string[]; user(id: string): string },
): string {
  const field = (label: string, value: string) => (value ? `<div><div class="k">${label}</div><div class="v">${escapeHtml(value)}</div></div>` : "");
  const rows = release.items
    .map((item, n) => {
      const info = names.product(item.productId);
      return `<tr><td>${n + 1}</td><td class="r">${item.qty}</td><td>${escapeHtml(info.unit)}</td><td>${escapeHtml(info.name)}</td></tr>`;
    })
    .join("");
  const address = names.warehouseAddress(release.warehouseId).filter(Boolean).map((line) => `<div>${escapeHtml(line)}</div>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(release.releaseNo)}</title><style>
    @page{size:A4;margin:14mm}body{font-family:Arial,sans-serif;font-size:12px;color:#111;margin:0}h1{font-size:18px;margin:0 0 4px}
    .meta{display:flex;justify-content:space-between;margin-bottom:14px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin-bottom:14px}
    .k{font-size:10px;text-transform:uppercase;color:#555}.v{font-weight:bold}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:5px 6px;text-align:left;vertical-align:top}
    tr{page-break-inside:avoid}.r{text-align:right}.sign{display:grid;grid-template-columns:1fr 1fr;gap:32px;margin-top:48px;page-break-inside:avoid}.line{border-top:1px solid #111;padding-top:4px}
  </style></head><body>
    <div class="meta"><div><h1>INTERNAL STOCK RELEASE</h1><div>${escapeHtml(release.releaseNo)}</div></div><div><div class="k">Date</div><div class="v">${escapeHtml(release.date)}</div></div></div>
    <div class="grid">
      <div><div class="k">From</div><div class="v">${escapeHtml(names.warehouse(release.warehouseId))}</div>${address}</div>
      ${field("Technician", release.technicianName)}
      ${field("Purpose", release.purpose)}
      ${field("Customer", names.company(release.companyId))}
      ${field("Reference", release.drNumber === null ? "" : `DR #${release.drNumber}`)}
    </div>
    <table><thead><tr><th style="width:28px">#</th><th class="r" style="width:56px">Qty</th><th style="width:52px">Unit</th><th>Item</th></tr></thead><tbody>${rows}</tbody></table>
    ${release.note ? `<p><span class="k">Note</span><br>${escapeHtml(release.note)}</p>` : ""}
    <div class="sign"><div class="line">Released by: ${escapeHtml(names.user(release.createdBy))}</div><div class="line">Received by: ${escapeHtml(release.technicianName)}</div></div>
    <script>window.onload=function(){window.print()}</script>
  </body></html>`;
}
