/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const { load } = require('./test-fti-recalculation.cjs');

// A cut of the live Toll Matrix Table: Governor's Drive is on sheet row 77, and the
// Silang Interchange header has two spaces where column A has one.
const rows = Array.from({ length: 77 }, () => ['']);
rows[0] = ['', 'Silang East', 'Silang  Interchange', "Governor's Drive"];
rows[74] = ['Silang East', '0', '17', '53'];
rows[75] = ['Silang Interchange', '17', '0', '35'];
rows[76] = ["Governor's Drive", '53', '35', '0'];

const sheets = {
  spreadsheets: { values: { get: async ({ range }) => ({ data: { values: range.endsWith('!A:A') ? rows.map(r => [r[0]]) : rows } }) } },
};
const google = { getSheetsClient: async () => sheets, getDatabaseSpreadsheetId: async () => 'test' };

(async () => {
  const toll = load('src/lib/tollMatrix.ts', { '@/lib/googleSheets': google, '@/lib/db/postgres': { isPostgresBackend: () => false } });
  const calax = (await toll.getExpresswayGroups()).find(g => g.name === 'CALAX');
  assert.deepEqual(calax.gates, ['Silang East', 'Silang Interchange', "Governor's Drive"]);
  const matrix = await toll.getTollMatrix();
  for (const gate of calax.gates) assert.ok(matrix.gates.includes(gate), `${gate} is in the matrix`);
  assert.equal(toll.calculateSegmentFee(matrix, 'Silang Interchange', "Governor's Drive"), 35);
  assert.equal(toll.calculateSegmentFee(matrix, "Governor's Drive", 'Silang Interchange'), 35);
  assert.equal(toll.calculateSegmentFee(matrix, 'Silang East', 'Silang Interchange'), 17);
  assert.equal(toll.calculateSegmentFee(matrix, 'silang  interchange', 'Silang East'), 17);

  // The itinerary form and the lookup route read through ftiSheets: same functions.
  const fti = load('src/lib/ftiSheets.ts', new Proxy({ '@/lib/tollMatrix': toll, '@/lib/googleSheets': google }, {
    has: (_, id) => id.startsWith('@/'),
    get: (known, id) => known[id] ?? {},
  }));
  assert.equal(fti.getTollMatrix, toll.getTollMatrix);
  assert.equal(fti.getExpresswayGroups, toll.getExpresswayGroups);
  console.log('FTI toll matrix tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
