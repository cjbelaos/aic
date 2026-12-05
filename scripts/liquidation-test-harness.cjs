/* eslint-disable @typescript-eslint/no-require-imports -- Isolated server test harness. */
const fs = require('node:fs');
const ts = require('typescript');

function load(file, mocks = {}, extra = '') {
  const fixtureModule = { exports: {} };
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8') + extra, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(
    (id) => id in mocks ? mocks[id] : require(id), fixtureModule, fixtureModule.exports,
  );
  return fixtureModule.exports;
}

/** In-memory Sheets double. `liquidations` and `receipts` are data rows without headers. */
function fakeSheets({ liquidations = [], receipts = [], onGet } = {}) {
  const calls = { reads: [], append: [], update: [], batchUpdate: [], structural: [] };
  const read = (range) => {
    onGet?.(range, receipts);
    const rows = range.startsWith('Liquidations') ? [['header'], ...liquidations]
      : /^ReceiptItems!A2:A$/.test(range) ? receipts.map(row => [row[0] || '']) : receipts;
    return { values: rows.map(row => [...row]) };
  };
  const client = {
    spreadsheets: {
      get: async () => ({ data: { sheets: [{ properties: { title: 'ReceiptItems', sheetId: 1 } }] } }),
      batchUpdate: async (request) => { calls.structural.push(request); return {}; },
      values: {
        get: async ({ range }) => { calls.reads.push(range); return { data: read(range) }; },
        batchGet: async ({ ranges }) => { calls.reads.push(ranges.join('+')); return { data: { valueRanges: ranges.map(read) } }; },
        append: async (request) => { calls.append.push(request); return {}; },
        update: async (request) => { calls.update.push(request); return {}; },
        batchUpdate: async (request) => { calls.batchUpdate.push(request); return {}; },
      },
    },
  };
  return { calls, mock: { getSheetsClient: async () => client, getDatabaseSpreadsheetId: async () => 'db' } };
}

function loadLiquidationSheets(fake, extra = '', mocks = {}) {
  const validation = load('src/lib/liquidation-validation.ts');
  return load('src/lib/liquidationSheets.ts', {
    '@/lib/liquidation-validation': validation,
    '@/lib/googleSheets': fake.mock,
    '@/lib/ftiSheets': { getAllFTIRequests: async () => [] },
    '@/lib/liquidation-reference-edit': fs.existsSync('src/lib/liquidation-reference-edit.ts')
      ? load('src/lib/liquidation-reference-edit.ts', { '@/lib/liquidation-validation': validation }) : {},
    ...mocks,
  }, extra);
}

module.exports = { load, fakeSheets, loadLiquidationSheets };
