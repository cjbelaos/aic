/* eslint-disable @typescript-eslint/no-require-imports -- Parity harness: Sheets path vs PostgreSQL path. */
// Runs each migrated read twice: on the Sheets path fed by the captured snapshot (as the Sheets API
// returned it) and on the PostgreSQL path against the database imported from that same snapshot.
// The results must match record for record. Run right after an import: use of staging (sign-ins, saves) changes the data.
//   node --env-file=.env.local scripts/test-lookup-parity.cjs [snapshotDir]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const url = process.env.TEST_DATABASE_URL || process.env.STAGING_APP_DATABASE_URL;
const snapDir = process.argv[2] || 'tmp/migration/snapshot-staging-1';
if (!url || !fs.existsSync(`${snapDir}/database.json`)) { console.log('SKIP lookup parity: needs STAGING_APP_DATABASE_URL and a snapshot'); process.exit(0); }
process.env.DATABASE_URL = url;
const snapshot = JSON.parse(fs.readFileSync(`${snapDir}/database.json`, 'utf8')).tabs;

// A1 range "Tab!A2:K" -> snapshot formatted rows, like values.get returns them (trailing blanks trimmed).
const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
function valuesFor(range) {
  if (snapshot[range]) return snapshot[range].formatted.map(row => row.map(value => String(value ?? '')));
  const wholeColumn = /^'?(.+?)'?!([A-Z]+):([A-Z]+)$/.exec(range);
  if (wholeColumn) {
    const from = colIndex(wholeColumn[2]); const to = colIndex(wholeColumn[3]);
    return (snapshot[wholeColumn[1]]?.formatted ?? []).map(row => row.slice(from, to + 1).map(value => String(value ?? '')));
  }
  const m = /^'?(.+?)'?!([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/.exec(range);
  if (!m) throw new Error(`unsupported range ${range}`);
  const rows = snapshot[m[1]]?.formatted ?? [];
  const from = colIndex(m[2]); const to = m[4] ? colIndex(m[4]) : from;
  const out = rows.slice(Number(m[3]) - 1).map((r) => r.slice(from, to + 1).map((v) => String(v ?? '')));
  return out.map((r) => { while (r.length && r.at(-1) === '') r.pop(); return r; });
}
const fakeSheets = { spreadsheets: {
  get: async () => ({ data: { sheets: Object.entries(snapshot).map(([title, t]) => ({ properties: { title, gridProperties: { columnCount: Math.max(26, (t.formatted[0] || []).length), rowCount: t.formatted.length } } })) } }),
  values: {
    get: async ({ range }) => ({ data: { values: valuesFor(range) } }),
    batchGet: async ({ ranges }) => ({ data: { valueRanges: ranges.map((range) => ({ range, values: valuesFor(range) })) } }),
  },
} };
const mocks = {
  '@/lib/googleSheets': { getSheetsClient: async () => fakeSheets, getDatabaseSpreadsheetId: async () => 'snapshot' },
  'next/headers': { cookies: async () => ({ get: () => undefined }) },
};
const cache = new Map();
function load(file) {
  const full = path.resolve(file);
  if (cache.has(full)) return cache.get(full).exports;
  const mod = { exports: {} }; cache.set(full, mod);
  const output = ts.transpileModule(fs.readFileSync(full, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const resolveTs = (base) => [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  const req = (id) => Object.hasOwn(mocks, id) ? mocks[id]
    : id.startsWith('@/') ? load(resolveTs(path.join('src', id.slice(2))))
    : id.startsWith('.') ? load(resolveTs(path.join(path.dirname(full), id))) : require(id);
  new Function('require', 'module', 'exports', output)(req, mod, mod.exports);
  return mod.exports;
}

// Sheets kept seconds-only ISO stamps on some rows; PostgreSQL always prints milliseconds.
// Coordinates: the Sheets API returned display-rounded values; PostgreSQL keeps the full stored value.
// JSON stored as text: PostgreSQL jsonb reorders keys and adds spaces; compare the parsed content.
const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
const jsonText = (s) => { if (!/^[[{]/.test(s)) return undefined; try { return JSON.stringify(canonical(JSON.parse(s))); } catch { return undefined; } };
const normalize = (value) => JSON.parse(JSON.stringify(value, (k, v) => {
  if (typeof v === 'string' && jsonText(v) !== undefined) return jsonText(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)) return v.replace('Z', '.000Z');
  return v;
}));

function matchCoordinatePrecision(tab, expected, actual, key) {
  const [headers, ...formatted] = snapshot[tab].formatted;
  const byId = new Map(formatted.map(row => [String(row[0]), row]));
  for (const [index, sheet] of expected.entries()) {
    const pg = actual[index];
    if (!pg || pg[key] !== sheet[key]) continue;
    for (const field of ['latitude', 'longitude']) {
      if (typeof sheet[field] !== 'number' || typeof pg[field] !== 'number') continue;
      const cell = String(byId.get(sheet[key])?.[headers.indexOf(field === 'latitude' ? 'Latitude' : 'Longitude')] ?? '').trim();
      const decimal = /^[+-]?\d+(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(cell);
      assert.ok(decimal && Number(cell) === sheet[field], `Unexpected ${field} format for ${sheet[key]}`);
      const places = Math.max(0, (decimal[1]?.length ?? 0) - Number(decimal[2] ?? 0));
      pg[field] = Number(pg[field].toFixed(places));
      if (pg[field] !== sheet[field]) console.log(`${sheet[key]}: ${places} decimals`);
    }
  }
}

// Timestamp cells can display a different wall clock from their raw serial.
// The importer uses the raw serial, so accept the display only when that serial
// resolves to exactly the PostgreSQL instant for the same field and row.
function matchTimestampSerials(tab, expected, actual, key, fields) {
  const [headers, ...formatted] = snapshot[tab].formatted;
  const rawRows = snapshot[tab].raw;
  const rowById = new Map(formatted.map((row, index) => [String(row[0]), index + 1]));
  for (let index = 0; index < expected.length; index++) {
    const sheet = expected[index]; const pg = actual[index];
    if (!pg || sheet[key] !== pg[key]) continue;
    const rowIndex = rowById.get(String(sheet[key]));
    if (rowIndex === undefined) continue;
    for (const [field, header] of Object.entries(fields)) {
      if (sheet[field] === pg[field]) continue;
      const serial = rawRows[rowIndex]?.[headers.indexOf(header)];
      if (typeof serial !== 'number') continue;
      const instant = Date.UTC(1899, 11, 30) + Math.round(serial * 86400000);
      if (Date.parse(pg[field]) === instant) pg[field] = sheet[field];
    }
  }
}

async function compare(label, run, { key, ignore = [], coordinateTab, timestampTab, timestampFields } = {}) {
  delete process.env.DATA_BACKEND;
  const sheet = normalize(await run());
  process.env.DATA_BACKEND = 'postgres';
  const db = normalize(await run());
  delete process.env.DATA_BACKEND;
  const strip = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !ignore.includes(k))));
  const a = canonical(strip(sheet)); const b = canonical(strip(db)); // object key order is not significant
  if (key) { a.sort((x, y) => String(x[key]).localeCompare(String(y[key]))); b.sort((x, y) => String(x[key]).localeCompare(String(y[key]))); }
  if (coordinateTab) matchCoordinatePrecision(coordinateTab, a, b, key);
  if (timestampTab) matchTimestampSerials(timestampTab, a, b, key, timestampFields);
  const firstDiff = a.findIndex((r, i) => JSON.stringify(r) !== JSON.stringify(b[i]));
  if (a.length !== b.length || firstDiff >= 0) {
    const i = firstDiff >= 0 ? firstDiff : Math.min(a.length, b.length);
    const fields = a[i] && b[i] ? Object.keys({ ...a[i], ...b[i] }).filter((k) => JSON.stringify(a[i][k]) !== JSON.stringify(b[i][k])) : [];
    assert.fail(`${label}: sheet ${a.length} vs db ${b.length} records; first difference at ${i} (${key ? `${key}=${(a[i] ?? b[i])[key]}` : ''}) in fields ${fields.join(', ')}`);
  }
  console.log(`ok   ${label}: ${a.length} records identical`);
}

async function main() {
  try {
    await compare('departments', () => load('src/lib/departmentSheets.ts').getDepartments(), { key: 'departmentId' });
    await compare('positions', () => load('src/lib/positionSheets.ts').getPositions(), { key: 'positionId' });
    await compare('payment terms', () => load('src/lib/paymentTermSheets.ts').getPaymentTerms(), { key: 'paymentTermId' });
    await compare('miscellaneous', () => load('src/lib/miscellaneousSheets.ts').getAllMiscellaneous(), { key: 'code' });
    await compare('vehicles', () => load('src/lib/vehicleSheets.ts').getVehicles(), { key: 'vehicleId' });
    await compare('customer prices', () => load('src/lib/customerPriceSheets.ts').getCustomerPricesOnly(), { key: 'customerProductPriceId' });
    // Validate the only permitted correction before comparing every field at every position.
    delete process.env.DATA_BACKEND;
    const contacts = load('src/lib/companyContactSheets.ts');
    const expectedContacts = await contacts.getCompanyContacts();
    const rekey = { row: 26, sheets: 'cont_25', pg: 'cont_25~r26' };
    const corrected = expectedContacts[rekey.row - 2];
    // A workbook the Sheets mirror has already reconciled no longer holds the duplicate: it carries the corrected id (rehearsal 19 Dec 2026).
    const mirrored = corrected?.contactId !== rekey.sheets && expectedContacts.some((c) => c.contactId === rekey.pg);
    if (!mirrored) {
      assert.equal(corrected?.contactId, rekey.sheets);
      corrected.contactId = rekey.pg;
    }
    process.env.DATA_BACKEND = 'postgres';
    const actualContacts = await contacts.getCompanyContacts();
    assert.equal(actualContacts.length, expectedContacts.length);
    // the mirror appended the corrected record at the end of the tab, so the order differs by that one record
    if (mirrored) { const byId = (a, b) => String(a.contactId).localeCompare(String(b.contactId)); expectedContacts.sort(byId); actualContacts.sort(byId); }
    expectedContacts.forEach((expected, index) => {
      const actual = actualContacts[index];
      for (const field of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
        if (mirrored && field === 'id') continue; // derived from the row position, which moved for the one corrected record
        assert.ok(Object.hasOwn(expected, field) && Object.hasOwn(actual, field) && expected[field] === actual[field],
          `company contacts: snapshot row ${index + 2} (${expected.contactId}) differs in ${field}`);
      }
    });
    delete process.env.DATA_BACKEND;
    console.log(`ok   company contacts: ${actualContacts.length} matching records including one approved rekey`);
    await compare('location addresses', () => load('src/lib/locationAddressSheets.ts').getLocationAddresses(), { key: 'locationId', coordinateTab: 'LocationAddresses' });
    await compare('user approvers', () => load('src/lib/userApproverSheets.ts').getUserApprovers(), { key: 'configId' });
    await compare('FTI requests', () => load('src/lib/ftiSheets.ts').getAllFTIRequests(), { key: 'controlNo' });
    const sampleFtiDetail = snapshot.FTIDetails.formatted.slice(1).find(row => row[0] && row[1]);
    await compare('FTI details', () => load('src/lib/ftiSheets.ts').getFTIDetails(sampleFtiDetail[1]), { key: 'detailId' });
    const sampleFtiLeg = snapshot.FTILegs.formatted.slice(1).find(row => row[0] && row[1]);
    const sampleFtiExpense = snapshot.FTIExpenses.formatted.slice(1).find(row => row[0] && row[1]);
    await compare('FTI legs', () => load('src/lib/ftiSheets.ts').getFTILegs(sampleFtiLeg[1]), { key: 'legId' });
    await compare('FTI expenses', () => load('src/lib/ftiSheets.ts').getFTIExpenses(sampleFtiExpense[1]), { key: 'expenseId' });
    const sampleFtiSegment = snapshot.FTISegments.formatted.slice(1).find(row => row[0] && row[3]);
    await compare('FTI full request', async () => [await load('src/lib/ftiSheets.ts').getFTIRequestFull(sampleFtiSegment[3])], { key: 'controlNo' });
    const sampleFtiFuel = snapshot.UserFuelPerKm.formatted.slice(1).find(row => row[0]);
    await compare('FTI user fuel', async () => [{ userId: sampleFtiFuel[0], kmPerLiter: await load('src/lib/ftiSheets.ts').getKmPerLiter(sampleFtiFuel[0]) }], { key: 'userId' });
    await compare('FTI fuel price', async () => [{ price: await load('src/lib/ftiFuelPrice.ts').getGlobalFuelPrice() }]);
    await compare('toll groups', () => load('src/lib/tollMatrix.ts').getExpresswayGroups(), { key: 'name' });
    await compare('toll matrix', async () => [await load('src/lib/tollMatrix.ts').getTollMatrix()]);
    await compare('FTI toll groups', () => load('src/lib/ftiSheets.ts').getExpresswayGroups(), { key: 'name' });
    await compare('FTI toll matrix', async () => [await load('src/lib/ftiSheets.ts').getTollMatrix()]);
    await compare('liquidations', () => load('src/lib/liquidationSheets.ts').getAllLiquidations(), { key: 'liquidationId', timestampTab: 'Liquidations', timestampFields: { approvedDate: 'ApprovedDate', createdAt: 'CreatedAt', updatedAt: 'UpdatedAt', returnUpdatedAt: 'ReturnUpdatedAt' } });
    await compare('receipt items', () => load('src/lib/liquidationSheets.ts').getAllReceiptItems(), { key: 'receiptItemId', timestampTab: 'ReceiptItems', timestampFields: { createdAt: 'CreatedAt', updatedAt: 'UpdatedAt' } });
    const sampleFieldWorkLog = snapshot.FieldWorkLogs.formatted.slice(1).find(row => row[0] && row[1]);
    await compare('field work logs', () => load('src/lib/fieldWorkLogs.ts').getFieldWorkLogsByUser(sampleFieldWorkLog[1], 1000), { key: 'workLogId' });
    const sampleReturnLiquidation = snapshot.Liquidations.formatted.slice(1).find(row => row[0] && row[1]);
    await compare('return liquidation', async () => [await load('src/lib/liquidationReturnSheets.ts').getReturnLiquidation(sampleReturnLiquidation[0])], { key: 'liquidationId', timestampTab: 'Liquidations', timestampFields: { approvedDate: 'ApprovedDate', createdAt: 'CreatedAt', updatedAt: 'UpdatedAt', returnUpdatedAt: 'ReturnUpdatedAt' } });
    await compare('purchase requests', async () => (await load('src/lib/purchaseRequests/sheets.ts').readPurchaseRequestSnapshot()).prs, { key: 'prId' });
    await compare('purchase request items', async () => (await load('src/lib/purchaseRequests/sheets.ts').readPurchaseRequestSnapshot()).items, { key: 'prItemId' });
    await compare('purchase request links', async () => (await load('src/lib/purchaseRequests/sheets.ts').readPurchaseRequestSnapshot()).links, { key: 'linkId' });
    await compare('purchase request PO status map', async () => [...(await load('src/lib/purchaseRequests/sheets.ts').readPoStatusMap())].map(([poNumber, status]) => ({ poNumber, status })), { key: 'poNumber' });
    await compare('purchase orders', () => load('src/lib/purchaseOrderSheets.ts').getPurchaseOrders(), { key: 'poNumber' });
    await compare('purchase order status history', () => load('src/lib/purchaseOrderSheets.ts').getPOStatusHistory(), { key: 'poNumber' });
    await compare('service reports', () => load('src/lib/serviceReports/repository.ts').readServiceReports(), { key: 'serviceReportId' });
    await compare('service report sequences', () => load('src/lib/serviceReports/repository.ts').readServiceReportSequences(), { key: 'sequenceKey' });
    await compare('service report commands', () => load('src/lib/serviceReports/repository.ts').readServiceReportCommands(), { key: 'commandId' });
    await compare('scheduled collections', () => load('src/lib/collectionSheets.ts').getScheduledCollections(), { key: 'id' });
    await compare('collection history', () => load('src/lib/collectionSheets.ts').getCollectionHistory(), { key: 'collectionId' });
    await compare('stock movements', () => load('src/lib/inventory/sheets.ts').listMovements(), { key: 'movementId' });
    await compare('safety stock', () => load('src/lib/inventory/sheets.ts').listSafetyStock(), { key: 'warehouseId' });
    await compare('stock transfers', () => load('src/lib/inventory/sheets.ts').listTransfers(), { key: 'transferId' });
    await compare('companies', () => load('src/lib/companySheets.ts').getCompanies(), { key: 'companyId', ignore: ['id', 'row'], coordinateTab: 'Companies' });
    await compare('customers', () => load('src/lib/companySheets.ts').getCustomers(), { key: 'companyId', ignore: ['id', 'row'], coordinateTab: 'Companies' });
    await compare('products', () => load('src/lib/productSheets.ts').getProducts(), { key: 'productId' });
    await compare('supplier products', () => load('src/lib/supplierProductSheets.ts').getSupplierProducts(), { key: 'supplierProductId' });
    await compare('active supplier products', () => load('src/lib/supplierProductSheets.ts').getSupplierProducts({ status: 'active' }), { key: 'supplierProductId' });
    await compare('product categories', () => load('src/lib/productReferenceSheets.ts').getProductCategories(), { key: 'productCategoryId' });
    await compare('product units', () => load('src/lib/productReferenceSheets.ts').getProductUnits(), { key: 'unitId' });
    await compare('users', () => load('src/lib/userSheets.ts').getUsers(), { key: 'userId', ignore: ['lastLogin'] }); // sign-ins on staging update lastLogin
    await compare('delivered-by options', () => load('src/lib/deliverySheets.ts').getDriversFromSheets(), {});
    await compare('delivery receipts (with items)', () => load('src/lib/deliverySheets.ts').getDeliveryReceipts(), { key: 'drNumber' });
    const so = () => load('src/lib/salesOrders/repository.ts');
    await compare('sales order list snapshot (orders)', async () => (await so().readSalesOrderListSnapshot()).orders, { key: 'salesOrderId' });
    await compare('sales order list snapshot (items)', async () => (await so().readSalesOrderListSnapshot()).items, { key: 'salesOrderItemId' });
    await compare('sales orders', () => so().readSalesOrders(), { key: 'salesOrderId' });
    const [{ salesOrderId: sampleOrder }] = await so().readSalesOrders();
    await compare('sales order detail (history)', async () => (await so().readSalesOrderDetailSnapshot(sampleOrder)).history, { key: 'eventId' });
    await compare('sales order detail (documents)', async () => (await so().readSalesOrderDetailSnapshot(sampleOrder)).documents, { key: 'documentId' });
    await compare('service invoices (with items)', () => load('src/lib/serviceInvoiceSheets.ts').getServiceInvoices(), { key: 'invoiceNo' });
    await compare('sales invoices (with items)', () => load('src/lib/salesInvoiceSheets.ts').getServiceInvoices(), { key: 'invoiceNo' });
    await compare('DR to sales order links', async () => [...(await load('src/lib/deliverySheets.ts').getDeliverySalesOrderLinks())].map(([dr, so]) => ({ dr, so })), { key: 'dr' });
    await compare('quotations (with details and notations)', () => load('src/lib/quotationSheets.ts').getQuotations(), { key: 'quotationNo' });
    console.log('Lookup parity tests passed.');
  } finally {
    if (globalThis.__aicPgPool) await globalThis.__aicPgPool.end();
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
