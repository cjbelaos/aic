/* eslint-disable @typescript-eslint/no-require-imports -- Isolated harness; Google is faked. */
const assert = require('node:assert/strict');
const { createHarness, googleMocks } = require('./lib/ts-harness.cjs');

const VALUE_WRITES = ['append', 'update', 'batchUpdate', 'clear', 'batchClear', 'batchUpdateByDataFilter', 'batchClearByDataFilter'];

function fakeGoogle(calls) {
  const record = (name) => async () => { calls.push(name); return { data: {} }; };
  const methods = (prefix, names) => Object.fromEntries(names.map((name) => [name, record(prefix + name)]));
  return {
    google: {
      auth: { JWT: class {}, OAuth2: class { setCredentials() {} } },
      sheets: () => ({ spreadsheets: {
        ...methods('', ['get', 'create', 'batchUpdate']),
        values: methods('values.', ['get', 'batchGet', ...VALUE_WRITES]),
        sheets: methods('sheets.', ['copyTo']),
      } }),
      drive: () => ({ files: {} }),
    },
  };
}

async function main() {
  process.env.GOOGLE_PRIVATE_KEY = 'test';
  delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
  const calls = [];
  const lib = createHarness({ '@/lib/googleSheets': undefined, ...googleMocks(fakeGoogle(calls).google) });
  const googleSheets = lib.load('src/lib/googleSheets.ts');
  const clients = async () => [await googleSheets.getSheetsClient(), (await googleSheets.getSheetsAndDriveClient()).sheets];
  const writes = (sheets) => [
    () => sheets.spreadsheets.batchUpdate({}),
    () => sheets.spreadsheets.create({}),
    () => sheets.spreadsheets.sheets.copyTo({}),
    ...VALUE_WRITES.map((name) => () => sheets.spreadsheets.values[name]({ spreadsheetId: 's', range: 'T!A:B' })),
  ];

  // Supabase: every write is refused, whatever APP_ENV says; reads still work.
  process.env.DATA_BACKEND = 'postgres';
  for (const appEnv of [undefined, 'production']) {
    if (appEnv) process.env.APP_ENV = appEnv; else delete process.env.APP_ENV;
    for (const sheets of await clients()) {
      for (const write of writes(sheets)) await assert.rejects(async () => write(), /Saving to Google Sheets is turned off/);
      await sheets.spreadsheets.get({});
      await sheets.spreadsheets.values.get({});
      await sheets.spreadsheets.values.batchGet({});
    }
  }
  assert.deepEqual([...new Set(calls)].sort(), ['get', 'values.batchGet', 'values.get']);

  // The Sheets mirror may write only inside its window and only to the files listed in MIRROR_SPREADSHEET_IDS.
  process.env.DATA_BACKEND = 'postgres';
  process.env.MIRROR_SPREADSHEET_IDS = 'mirror-copy-1, mirror-copy-2';
  for (const sheets of await clients()) {
    const write = (id) => sheets.spreadsheets.values.update({ spreadsheetId: id, range: 'T!A:B' });
    await assert.rejects(write('mirror-copy-1'), /turned off/); // outside the window
    await googleSheets.withMirrorWrites(async () => {
      await assert.rejects(write('live-file'), /turned off/); // not a listed file
      await assert.rejects(sheets.spreadsheets.values.update({}), /turned off/); // no file named
      await write('mirror-copy-2');
      await sheets.spreadsheets.batchUpdate({ spreadsheetId: 'mirror-copy-1' });
    });
    await assert.rejects(write('mirror-copy-1'), /turned off/); // the window closed
  }
  assert.deepEqual(calls.slice(-4), ['values.update', 'batchUpdate', 'values.update', 'batchUpdate']);
  delete process.env.MIRROR_SPREADSHEET_IDS;

  // Production on Google Sheets still writes.
  calls.length = 0;
  delete process.env.DATA_BACKEND;
  for (const sheets of await clients()) {
    await sheets.spreadsheets.batchUpdate({});
    await sheets.spreadsheets.values.update({});
  }
  assert.deepEqual(calls, ['batchUpdate', 'values.update', 'batchUpdate', 'values.update']);
  console.log('Staging Sheets write block tests passed.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
