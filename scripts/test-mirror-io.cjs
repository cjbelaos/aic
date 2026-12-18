/* eslint-disable @typescript-eslint/no-require-imports -- Isolated harness; the Sheets client is faked. */
// The real SheetIO against a fake Sheets client (plan 2026-12-18-sheets-mirror Task 5): checks the requests it sends.
//   node scripts/test-mirror-io.cjs
const assert = require('node:assert/strict');
const { createHarness, run } = require('./lib/ts-harness.cjs');

function fakeClient({ tabs = [{ sheetId: 7, title: 'Miscellaneous', rowCount: 5 }], below = [] } = {}) {
  const calls = [];
  const rec = (name, data = {}) => async (params) => { calls.push({ name, params }); return { data }; };
  const client = { spreadsheets: {
    get: rec('get', { sheets: tabs.map((t) => ({ properties: { sheetId: t.sheetId, title: t.title, gridProperties: { rowCount: t.rowCount } } })) }),
    batchUpdate: rec('batchUpdate', { replies: [{ addSheet: { properties: { sheetId: 99, title: 'New', gridProperties: { rowCount: 2 } } } }] }),
    values: { get: async (p) => { calls.push({ name: 'values.get', params: p }); return { data: { values: p.range.includes('!A') && p.range.endsWith(':A') ? below : [['a', 1]] } }; }, update: rec('values.update'), batchUpdate: rec('values.batchUpdate') },
  } };
  return { client, calls };
}
let windows = 0;
const load = () => createHarness({ '@/lib/googleSheets': { getSheetsClient: async () => { throw new Error('use the injected client'); }, withMirrorWrites: (fn) => { windows++; return fn(); } } }).load('src/lib/mirror/io.ts');
const { sheetsIO } = load();

run('mirror-io', [
  ['updates, appends and deletes become RAW range writes then one bottom-up delete request', async () => {
    const { client, calls } = fakeClient();
    await sheetsIO(async () => client).applyBatch('S', 'Miscellaneous', {
      updates: [{ row: 3, values: ['k', 'v'] }], appends: [['n1', 'x'], ['n2', '=1+1']], lastRow: 5, deletes: [4, 2], protectedColumns: [],
    });
    const names = calls.map((c) => c.name);
    assert.deepEqual(names, ['get', 'values.get', 'batchUpdate', 'values.batchUpdate', 'batchUpdate']); // look below the last row, grow the grid, write, delete
    assert.deepEqual(calls[2].params.requestBody.requests[0].appendDimension, { sheetId: 7, dimension: 'ROWS', length: 2 });
    const write = calls[3].params.requestBody;
    assert.equal(write.valueInputOption, 'RAW');
    assert.deepEqual(write.data, [
      { range: "'Miscellaneous'!A3:B3", values: [['k', 'v']] },
      { range: "'Miscellaneous'!A6:B6", values: [['n1', 'x']] },
      { range: "'Miscellaneous'!A7:B7", values: [['n2', '=1+1']] },
    ]);
    const deletes = calls[4].params.requestBody.requests.map((r) => r.deleteDimension.range);
    assert.deepEqual(deletes, [{ sheetId: 7, dimension: 'ROWS', startIndex: 3, endIndex: 4 }, { sheetId: 7, dimension: 'ROWS', startIndex: 1, endIndex: 2 }]);
    assert.equal(windows > 0, true);
  }],
  // Rehearsal finding: the live workbook holds numbers, booleans and dates as real values; text-only writes would turn them into text.
  ['numbers and booleans are written as such, a date as a date, text exactly as given', async () => {
    const { client, calls } = fakeClient({ tabs: [{ sheetId: 7, title: 'Contracts', rowCount: 9 }, { sheetId: 8, title: 'SupplierProducts', rowCount: 9 }] });
    const io = sheetsIO(async () => client);
    const contract = ['C1', '1', '=x', 'T', 'PO', '2026-12-01', '', 'Active', '1500.5', 'abc', '', '', '', '', '', '', ''];
    await io.applyBatch('S', 'Contracts', { updates: [{ row: 2, values: contract }], appends: [], lastRow: 3, deletes: [], protectedColumns: [] });
    const writes = calls.filter((c) => c.name === 'values.batchUpdate').map((c) => c.params.requestBody);
    assert.deepEqual(writes.map((w) => w.valueInputOption), ['RAW', 'USER_ENTERED']);
    const raw = writes[0].data;
    assert.deepEqual(raw.map((d) => d.range), ["'Contracts'!A2:E2", "'Contracts'!H2:Q2"]);
    assert.deepEqual(raw[0].values[0], ['C1', '1', '=x', 'T', 'PO']); // text stays text, even "1" and "=x"
    assert.deepEqual(raw[1].values[0].slice(0, 3), ['Active', 1500.5, 'abc']); // MonthlyServiceFee is a number
    assert.deepEqual(writes[1].data, [{ range: "'Contracts'!F2:G2", values: [['2026-12-01', '']] }]); // StartDate and EndDate: a date goes in as entered, so Sheets reads it as a date

    calls.length = 0;
    const supplier = ['s1', 'p', 's', 'c', 'n', 'd', '12.5', 'TRUE', 'Active', '2026-01-01T00:00:00.000Z', '', '', ''];
    await io.applyBatch('S', 'SupplierProducts', { updates: [{ row: 2, values: supplier }], appends: [], lastRow: 3, deletes: [], protectedColumns: [] });
    const only = calls.filter((c) => c.name === 'values.batchUpdate');
    assert.equal(only.length, 1);
    assert.deepEqual(only[0].params.requestBody.data[0].values[0].slice(6, 10), [12.5, true, 'Active', '2026-01-01T00:00:00.000Z']);
  }],
  ['a number that is not safe to store as a number stays text', async () => {
    const { client, calls } = fakeClient({ tabs: [{ sheetId: 7, title: 'Contracts', rowCount: 9 }] });
    const row = Array(17).fill('');
    row[8] = '12345678901234567890'; // more digits than a double keeps
    await sheetsIO(async () => client).applyBatch('S', 'Contracts', { updates: [{ row: 2, values: row }], appends: [], lastRow: 3, deletes: [], protectedColumns: [] });
    assert.equal(calls.find((c) => c.name === 'values.batchUpdate').params.requestBody.data.at(-1).values[0][1], '12345678901234567890' /* first write call is RAW */);
  }],
  ['a protected column is skipped: its cells are never in a written range', async () => {
    const { client, calls } = fakeClient();
    await sheetsIO(async () => client).applyBatch('S', 'Miscellaneous', {
      updates: [{ row: 2, values: ['a', 'b', 'd'] }], appends: [], lastRow: 3, deletes: [], protectedColumns: [2],
    });
    assert.deepEqual(calls.find((c) => c.name === 'values.batchUpdate').params.requestBody.data.map((d) => d.range), ["'Miscellaneous'!A2:B2", "'Miscellaneous'!D2:D2"]);
  }],
  ['a missing tab is created with its headers before the first write', async () => {
    const { client, calls } = fakeClient({ tabs: [] });
    await sheetsIO(async () => client).applyBatch('S', 'ProductRenames', { updates: [], appends: [['r1']], lastRow: 1, deletes: [], protectedColumns: [] });
    assert.equal(calls[1].params.requestBody.requests[0].addSheet.properties.title, 'ProductRenames');
    const header = calls.find((c) => c.name === 'values.update');
    assert.equal(header.params.valueInputOption, 'RAW');
    assert.equal(header.params.requestBody.values[0][0], 'RenameId');
  }],
  // Final review I1: appends must never land on rows the row map does not know.
  ['an append is refused when the rows below the last row are not empty', async () => {
    const { client, calls } = fakeClient({ below: [['stray'], ['x']] });
    await assert.rejects(sheetsIO(async () => client).applyBatch('S', 'Miscellaneous', { updates: [], appends: [['n1', 'x']], lastRow: 5, deletes: [], protectedColumns: [] }), /below row 5|not in the row map/i);
    assert.equal(calls.some((c) => c.name === 'values.batchUpdate'), false);
  }],
  ['an empty plan sends no write', async () => {
    const { client, calls } = fakeClient();
    await sheetsIO(async () => client).applyBatch('S', 'Miscellaneous', { updates: [], appends: [], lastRow: 3, deletes: [], protectedColumns: [] });
    assert.deepEqual(calls.map((c) => c.name), ['get']);
  }],
  ['readTab returns the rows as text and an unknown tab as no rows', async () => {
    const { client } = fakeClient();
    assert.deepEqual(await sheetsIO(async () => client).readTab('S', 'Miscellaneous'), [['a', '1']]);
    client.spreadsheets.values.get = async () => { throw new Error('Unable to parse range: Nope'); };
    assert.deepEqual(await sheetsIO(async () => client).readTab('S', 'Nope'), []);
  }],
]);
