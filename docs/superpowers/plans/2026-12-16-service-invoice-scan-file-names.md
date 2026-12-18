# Service Invoice Scan File Names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Name Service Invoice scans `SR-{No.}-{Customer} (PMS {period}) (MM-DD-YYYY).{ext}`, without the PMS part for other invoices, for new uploads and existing files.

**Architecture:** The naming rules stay in the import-free `src/lib/scannedCopyFileName.ts`. Whether an invoice is PMS comes from the register's own category logic, shared by the list route, the upload route and the rename script.

**Tech Stack:** Next.js 16 route handlers, TypeScript, Google Sheets and Drive (`googleapis`), plain Node `.cjs` tests.

**Spec:** `docs/superpowers/specs/2026-12-16-service-invoice-scan-file-names-design.md`

## Global Constraints

- Read the route handler guide in `node_modules/next/dist/docs/` before editing a route (`AGENTS.md`).
- Work on branch `feat/service-invoice-scan-names`.
- `src/lib/scannedCopyFileName.ts` has no imports.
- Delivery Receipt and Sales Invoice names stay byte-identical.
- Months in names are three uppercase letters (`SEP`, never `SEPT`).
- PMS means `PMS` is one of the ` / ` separated labels of the register's category, never a substring.
- Nothing in Drive is renamed until Chris has reviewed the dry-run CSV.

## Review Focus

1. "may" as an ordinary word in a line (`parts may be replaced`) must not become `PMS MAY`. (Task 1)
2. The PMS lookup fails during an upload: the scan still saves, untagged, with a warning. (Task 3)
3. A quarter typed without years across a year end (`NOVEMBER TO JANUARY`) gets the right two years. (Task 1)
4. A category such as `PMS Supplies` is not treated as PMS. (Task 2)
5. A photo of a PMS invoice gets the same name shape as a PDF. (Task 1)

---

### Task 1: Naming rules

**Files:**
- Modify: `src/lib/scannedCopyFileName.ts`
- Test: `scripts/test-scanned-copy-file-name.cjs`

**Interfaces:**
- Produces: `pmsPeriod(descriptions: readonly string[], date: { mm: string; yyyy: string }): { label: string; source: "line" | "invoice-date" }`
- Produces: `scannedCopyFileName` takes an optional `pmsLines?: readonly string[]`. Present (even empty) means the invoice is PMS; it applies to prefix `SR` only. The result then also has `periodSource: "line" | "invoice-date"`. Without `pmsLines` the result is still exactly `{ name, usedToday }`.

- [ ] **Step 1: Write the failing tests.** Change the old SR expectation to `'SR-1816-A B TRADING (11-05-2026).jpg'`, then add before the Drive link tests:

```js
const bbraun = 'B.BRAUN AVITUM PHILIPPINES INC.';
const sr = (pmsLines, extra = {}) => n.scannedCopyFileName({ prefix: 'SR', date: '2026-10-10', number: '1733', customer: bbraun, extension: '.pdf', pmsLines, ...extra });
assert.equal(sr(['PMS FOR THE MONTH OF OCTOBER 2026']).name, `SR-1733-${bbraun} (PMS OCT 2026) (10-10-2026).pdf`);
assert.equal(sr(['PMS FOR THE MONTH OF OCTOBER 2026'], { extension: '.jpg' }).name, `SR-1733-${bbraun} (PMS OCT 2026) (10-10-2026).jpg`);
assert.equal(sr(undefined).name, `SR-1733-${bbraun} (10-10-2026).pdf`);
assert.equal(sr([]).periodSource, 'invoice-date');

const period = (lines, date = { mm: '10', yyyy: '2026' }) => n.pmsPeriod(lines, date).label;
assert.equal(period(['PMS FOR THE MONTH OF SEPTEMBER 2026']), 'SEP 2026');
assert.equal(period(['PMS FOR THE QUARTER OF OCTOBER 2026 TO DECEMBER 2026']), 'OCT-DEC 2026');
assert.equal(period(['PMS FOR THE QUARTER OF NOVEMBER 2026 TO JANUARY 2027']), 'NOV 2026-JAN 2027');
assert.equal(period(['PMS APR 2026']), 'APR 2026');
assert.equal(period(['PREVENTIVE MAINTENANCE FOR SEPT 2026']), 'SEP 2026');
assert.equal(period(['Filter replacement', 'pms for August 2026', 'PMS FOR JULY 2026']), 'AUG 2026');
assert.equal(period(['MONTHLY PMS FOR THE MONTH OF AUGUST']), 'AUG 2026');
assert.equal(period(['PMS FOR DECEMBER'], { mm: '01', yyyy: '2027' }), 'DEC 2026');
assert.equal(period(['PMS NOVEMBER TO JANUARY'], { mm: '12', yyyy: '2026' }), 'NOV 2026-JAN 2027');
assert.equal(period(['PMS OCTOBER TO DECEMBER 2026']), 'OCT-DEC 2026');
assert.equal(period(['PMS DECEMBER TO FEBRUARY'], { mm: '07', yyyy: '2026' }), 'DEC 2026-FEB 2027');
assert.equal(period(['PMS FOR THE MONTH OF MAY'], { mm: '05', yyyy: '2026' }), 'MAY 2026');
assert.deepEqual(n.pmsPeriod(['Parts may be replaced'], { mm: '10', yyyy: '2026' }), { label: 'OCT 2026', source: 'invoice-date' });
assert.equal(period(['DECLOGGING OF MARKED LINES']), 'OCT 2026');
```

- [ ] **Step 2:** Run `npm run test:scanned-copy-file-name`. Expected: FAIL on the old SR name.

- [ ] **Step 3: Implement.** SR names use `[prefix, number, customer]` joined with `-`, then ` (PMS …)` when `pmsLines` is given, then ` (MM-DD-YYYY)`, for every extension. The period comes from the same date the name uses, including the `today` fallback. Parsing, per line in order, first hit wins:
  - Month tokens are whole words: full names, three letters, or `SEPT`.
  - A range is two months joined by `TO`, `-` or `–`, each with an optional year; it is tried before a single month.
  - A single month with no year takes the year closest to the invoice month (tie: the earlier).
  - A range with one year: the other end takes the year that keeps start before end. With no year: the start takes the closest year, and the end is the first such month on or after the start.
  - A single `MAY` with no year counts only right after `OF`, `FOR` or `PMS`.
  - A range within one year prints `OCT-DEC 2026`; a range that is one month prints as one month.

- [ ] **Step 4:** Run `npm run test:scanned-copy-file-name`. Expected: `scanned copy file name tests passed`.
- [ ] **Step 5:** Commit both files: `feat(scans): name Service Invoice scans by number, PMS period and date`.

---

### Task 2: One source for "is this PMS"

**Files:**
- Modify: `src/lib/salesOrders/domain.ts`, `src/lib/serviceInvoiceFilters.ts`, `src/app/api/service-invoices/route.ts`
- Create: `src/lib/invoiceCategoryLookup.ts`, `scripts/test-service-invoice-pms-name.cjs`

**Interfaces:**
- Produces: `orderCategoryMap(items: readonly Pick<SalesOrderItem, "salesOrderId" | "orderCategory" | "lineStatus">[]): Map<string, string>` in `domain.ts`
- Produces: `isPmsCategory(category: string): boolean` in `serviceInvoiceFilters.ts`
- Produces: `readInvoiceCategoryLookup(includeDeliveryLinks: boolean): Promise<{ categories: Map<string, string>; deliveryLinks: Map<number, string> }>` in `invoiceCategoryLookup.ts`

Neither `domain.ts` nor `serviceInvoiceFilters.ts` may gain a `@/` import: Task 4 loads both outside the app.

- [ ] **Step 1: Write the failing test.** The new file uses a recursive loader for relative imports, with the two filter imports it does not need stubbed:

```js
/* eslint-disable @typescript-eslint/no-require-imports -- Plain Node test of PMS detection. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
function load(file) {
  const fixture = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', output)((id) => ['./serviceInvoiceTracking', './serviceInvoiceSummary'].includes(id) ? {} : id.startsWith('.') ? load(path.resolve(path.dirname(file), id.endsWith('.ts') ? id : `${id}.ts`)) : require(id), fixture, fixture.exports);
  return fixture.exports;
}
const domain = load('src/lib/salesOrders/domain.ts');
const filters = load('src/lib/serviceInvoiceFilters.ts');

const item = (salesOrderId, orderCategory, lineStatus = 'ACTIVE') => ({ salesOrderId, orderCategory, lineStatus });
const map = domain.orderCategoryMap([item('a', 'PMS'), item('a', 'Parts'), item('b', 'PMS'), item('b', 'Service'), item('c', 'PMS', 'CANCELLED')]);
assert.deepEqual([...map], [['a', 'Parts / PMS'], ['b', 'Service'], ['c', 'Uncategorized']]);
assert.equal(filters.isPmsCategory('PMS'), true);
assert.equal(filters.isPmsCategory('Parts / PMS'), true);
assert.equal(filters.isPmsCategory('PMS Supplies'), false);
assert.equal(filters.isPmsCategory('Uncategorized'), false);

console.log('service invoice PMS name tests passed');
```

- [ ] **Step 2:** Run `node scripts/test-service-invoice-pms-name.cjs`. Expected: FAIL, `orderCategoryMap is not a function`.
- [ ] **Step 3: Implement** the three functions. `readInvoiceCategoryLookup` moves the loading now in the list route's `GET` (`readSalesOrderListSnapshot`, `getDeliverySalesOrderLinks`); the route calls it with `invoices.some((invoice) => invoice.drNumber != null)`.
- [ ] **Step 4:** Run `node scripts/test-service-invoice-pms-name.cjs`, `node scripts/test-service-invoice-category.cjs`, `node scripts/test-service-invoice-tracker.cjs`, `node scripts/test-service-invoice-reporting.cjs`, `node scripts/test-accounting-access.cjs`, `npm run test:sales-orders` and `npx tsc --noEmit` (clean before this work). Expected: all pass. If a test fails only because the route's new import is unmocked, mock `@/lib/invoiceCategoryLookup` there.
- [ ] **Step 5:** Commit: `refactor(service-invoices): share the category lookup and PMS check`.

---

### Task 3: Upload route

**Files:**
- Modify: `src/app/api/service-invoices/upload-scanned/route.ts`
- Test: `scripts/test-service-invoice-tracking.cjs`

**Interfaces:**
- Consumes: `scannedCopyFileName({ …, pmsLines })`, `categoryForInvoice`, `isPmsCategory`, `readInvoiceCategoryLookup`.

- [ ] **Step 1: Repair the test, which fails before this work.** Add to the `storage` mocks `'@/lib/userSheets':{getUsers:async()=>[]}`, and to the `upload` mocks `'@/lib/scanUploadAccess':{canUploadScans:async()=>true,SCAN_UPLOAD_FORBIDDEN_MESSAGE:'no'}`. Run `node scripts/test-service-invoice-tracking.cjs`. Expected: PASS (the error logs above it are expected).

- [ ] **Step 2: Write the failing tests.**
  - Declare `let invoiceRowFixture, itemFixture, lookup = async()=>({categories:new Map(),deliveryLinks:new Map()});`.
  - In the sheets `get` mock, first return `[invoiceRowFixture]` for a range starting `ServiceInvoices!A` and ending `T2`, and `itemFixture` for a range starting `ServiceInvoiceItems`, each only when the fixture is set.
  - Add to the `upload` mocks `'@/lib/serviceInvoiceFilters':filters` and `'@/lib/invoiceCategoryLookup':{readInvoiceCategoryLookup:(links)=>lookup(links)}`.
  - Replace the old name assertion and its comment with `assert.match(uploadedName,/^SR-1002 \(\d{2}-\d{2}-\d{4}\)\.pdf$/);`, then add after the `service.uploadScanned` assertions:

```js
  // Contract and manual PMS need no Sales Order or DR reads.
  lookup=async()=>{throw new Error('lookup not needed');};
  const uploadAs=async({contractId='',drNumber='',metadata={},lines=[]})=>{
    invoiceRowFixture=Array(21).fill('');
    Object.assign(invoiceRowFixture,{0:'1002',1:'2026-10-10',2:'c1',10:contractId,11:drNumber,19:JSON.stringify(metadata)});
    itemFixture=lines.map(line=>['1002',line]);
    itemFixture.push(['9999','PMS FOR THE MONTH OF JANUARY 2020']);
    const body=new FormData();body.append('invoiceNo','1002');body.append('file',new File(['PDF'],'scan.pdf',{type:'application/pdf'}));
    return (await upload.POST(new Request('http://test',{method:'POST',body}))).json();
  };
  await uploadAs({contractId:'CON-1',lines:['PMS FOR THE MONTH OF SEPTEMBER 2026']});
  assert.equal(uploadedName,'SR-1002-c1 (PMS SEP 2026) (10-10-2026).pdf');
  await uploadAs({metadata:{manualCategories:['PMS']}});
  assert.equal(uploadedName,'SR-1002-c1 (PMS OCT 2026) (10-10-2026).pdf');
  lookup=async(links)=>{assert.equal(links,true);return {categories:new Map([['so1','Parts / PMS']]),deliveryLinks:new Map([[5,'so1']])};};
  await uploadAs({drNumber:'5'});
  assert.equal(uploadedName,'SR-1002-c1 (PMS OCT 2026) (10-10-2026).pdf');
  lookup=async()=>{throw new Error('Sheets quota');};
  const degraded=await uploadAs({drNumber:'5'});
  assert.equal(uploadedName,'SR-1002-c1 (10-10-2026).pdf');
  assert.equal(degraded.success,true);assert.match(degraded.statusWarning,/PMS tag/);
```

- [ ] **Step 3:** Run the test. Expected: FAIL on the contract PMS name.
- [ ] **Step 4: Implement.** Build the invoice for `categoryForInvoice` from the row as the list does: `contractId` K (index 10), `drNumber` L (11, parsed, else undefined), `salesOrderId` S (18), `manualCategories` from T (19). If PMS, read `ServiceInvoiceItems!A2:B` and pass this invoice's descriptions as `pmsLines`. Uploads must not spend Sheets quota they do not need: call `readInvoiceCategoryLookup` only when the row has a DR (L) or Sales Order (S), and pass it `drNumber != null`; otherwise use empty maps. Read the items only when the invoice is PMS. A failure in the lookup or item read must not stop the upload: log it, omit `pmsLines` and push the warning `Could not check whether this is a PMS invoice, so the file name has no PMS tag.`
- [ ] **Step 5:** Run the test and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(scans): tag PMS Service Invoice scans on upload`.

---

### Task 4: Rename existing scans

**Files:**
- Create: `scripts/lib/service-invoice-pms.mjs`
- Modify: `scripts/rename-scanned-copies.mjs`
- Test: `scripts/test-service-invoice-pms-name.cjs`

**Interfaces:**
- Consumes: `orderCategoryMap`, `isPmsCategory`, `categoryForInvoice`, `scannedCopyFileName`.
- Produces: `pmsLinesByInvoice({ invoiceRows, itemRows, deliveryRows, orderItemRows }, { categoryForInvoice, isPmsCategory, orderCategoryMap }): Map<string, string[]>`, holding PMS invoices only, keyed by trimmed invoice number.

Row columns (zero-based): invoices 0 number, 10 contract, 11 DR, 18 Sales Order, 19 metadata JSON; items 0 number, 1 description; delivery receipts 0 number, 18 Sales Order; Sales Order items 1 order, 3 category, 25 line status (blank means `ACTIVE`). Bad metadata JSON counts as `{}`.

- [ ] **Step 1: Write the failing test.** Wrap this in an async IIFE and move the success log to its end:

```js
const { pmsLinesByInvoice } = await import('./lib/service-invoice-pms.mjs');
const invoice = (number, cells = {}) => Object.assign(Array(21).fill(''), { 0: number }, cells);
const soItem = Object.assign(Array(26).fill(''), { 1: 'so1', 3: 'PMS' });
const result = pmsLinesByInvoice({
  invoiceRows: [invoice('1', { 10: 'CON-1' }), invoice('2', { 11: '5' }), invoice('3', { 19: '{"manualCategories":["PMS"]}' }), invoice('4', { 19: 'COMPLETED' })],
  itemRows: [['1', 'PMS FOR THE MONTH OF SEPTEMBER 2026'], ['4', 'PMS APR 2026']],
  deliveryRows: [Object.assign(Array(19).fill(''), { 0: '5', 18: 'so1' })],
  orderItemRows: [soItem],
}, { ...filters, ...domain });
assert.deepEqual([...result], [['1', ['PMS FOR THE MONTH OF SEPTEMBER 2026']], ['2', []], ['3', []]]);
```

- [ ] **Step 2:** Run `node scripts/test-service-invoice-pms-name.cjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement the module**, then in the script:
  - Make `loadTs` follow relative imports and stub the same two modules, as the test loader does, and load `serviceInvoiceFilters.ts` and `salesOrders/domain.ts` with it.
  - Add `--service-invoices`: process `SR` records only and skip the Sales Invoice folder check.
  - Read `ServiceInvoiceItems!A2:B` and `SalesOrderItems!A2:Z`, reuse the `DeliveryReceipts!A2:AB` rows, and pass `pmsLines: pmsLines.get(number)` to `scannedCopyFileName` for `SR`.
  - Add CSV columns `pms` (`yes`/`no` on SR rows, else blank) and `periodSource` (`line`, `invoice-date` or blank).
  - Update the header comment with `npm run scans:rename -- --service-invoices`.
- [ ] **Step 4:** Run `node scripts/test-service-invoice-pms-name.cjs`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(scans): rename existing Service Invoice scans with PMS periods`.

---

### Task 5: Verify and hand over the preview

- [ ] **Step 1:** Grep `scripts/` for every changed module path and run every test that loads one, including `npm run test:scanned-invoice-batch`, `npm run test:service-invoice-billing`, `node scripts/test-accounting-access.cjs`, `npm run test:sales-orders`, `npm run test:scanned-copy-file-name`, `npm run test:sales-invoices`, `node scripts/test-dr-scan-upload.cjs`, `node scripts/test-service-invoice-pms-name.cjs`, `node scripts/test-service-invoice-tracking.cjs`, `npm run test:service-invoice-tracker`, `npx tsc --noEmit`, and `npx eslint` on the changed files. Expected: pass; report any failure that also occurs on `main` as pre-existing.
- [ ] **Step 2:** Run the dry run, which changes nothing: `npm run scans:rename -- --service-invoices`. Expected: a JSON summary with `"mode": "dry-run"` and a CSV in `tmp/`.
- [ ] **Step 3:** Give Chris the CSV, pointing out the `periodSource = invoice-date` rows and any `skip` rows. Stop. `npm run scans:rename:apply -- --service-invoices` runs only after Chris approves it.
