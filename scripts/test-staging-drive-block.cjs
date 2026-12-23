/* eslint-disable @typescript-eslint/no-require-imports -- Isolated harness; Google is faked. */
const assert = require('node:assert/strict');
const { createHarness, googleMocks } = require('./lib/ts-harness.cjs');

function fakeGoogle(calls) {
  const record = (name) => async (params) => { calls.push([name, params]); return { data: { id: 'new-file' } }; };
  return {
    google: {
      auth: { JWT: class {}, OAuth2: class { setCredentials() {} } },
      sheets: () => ({ spreadsheets: { values: { append: record('append') } } }),
      drive: () => ({ files: Object.fromEntries(['create', 'copy', 'update', 'delete', 'list', 'get'].map((name) => [name, record(name)])) }),
    },
  };
}

async function main() {
  for (const name of ['GOOGLE_PRIVATE_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN']) process.env[name] = 'test';
  delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
  const calls = [];
  const lib = createHarness({ '@/lib/googleSheets': undefined, ...googleMocks(fakeGoogle(calls).google) });
  const googleSheets = lib.load('src/lib/googleSheets.ts');
  const clients = async () => [await googleSheets.getDriveUploadClient(), (await googleSheets.getSheetsAndDriveClient()).drive];
  const upload = () => ({ requestBody: { name: 'a.pdf', parents: ['live-folder'] }, media: { body: 'x' } });

  process.env.DATA_BACKEND = 'postgres';

  // No test folder: nothing is uploaded or copied.
  delete process.env.STAGING_DRIVE_FOLDER_ID;
  for (const drive of await clients()) {
    await assert.rejects(async () => drive.files.create(upload()), /Uploading to Google Drive is turned off/);
    await assert.rejects(async () => drive.files.copy({ fileId: 'live-file' }), /Uploading to Google Drive is turned off/);
  }
  assert.equal(calls.length, 0);

  // With a test folder: every new file and copy goes there; the caller's request is not changed.
  process.env.STAGING_DRIVE_FOLDER_ID = 'test-folder';
  for (const drive of await clients()) {
    calls.length = 0;
    const request = upload();
    await drive.files.create(request, { retry: false });
    await drive.files.copy({ fileId: 'live-file', requestBody: { name: 'copy.pdf' } });
    assert.deepEqual(calls.map(([name, params]) => [name, params.requestBody.parents]), [['create', ['test-folder']], ['copy', ['test-folder']]]);
    assert.deepEqual(request.requestBody.parents, ['live-folder']);

    // Year and month folders are not created; the test folder is used instead.
    calls.length = 0;
    const folder = await drive.files.create({ requestBody: { name: '2026', mimeType: 'application/vnd.google-apps.folder', parents: ['live-folder'] } });
    assert.equal(folder.data.id, 'test-folder');
    assert.equal(calls.length, 0);

    // Existing files stay untouchable; reading still works.
    await assert.rejects(async () => drive.files.update({}), /turned off on staging/);
    await assert.rejects(async () => drive.files.delete({}), /turned off on staging/);
    await drive.files.list({});
    await drive.files.get({});
    assert.deepEqual(calls.map(([name]) => name), ['list', 'get']);
  }

  // Production on Supabase (APP_ENV=production) works on live Drive files like the Sheets build: the guard is lifted.
  const drivePdf = lib.load('src/lib/drivePdf.ts');
  delete process.env.APP_ENV;
  assert.equal(drivePdf.driveIsRestricted(), true, 'the test site keeps Drive restricted');
  process.env.DATA_BACKEND = 'postgres';
  process.env.APP_ENV = 'production';
  assert.equal(drivePdf.driveIsRestricted(), false, 'production lifts the restriction');
  for (const drive of await clients()) {
    calls.length = 0;
    await drive.files.create(upload());
    await drive.files.update({});
    await drive.files.delete({});
    assert.deepEqual(calls.map(([name]) => name), ['create', 'update', 'delete']);
    assert.deepEqual(calls[0][1].requestBody.parents, ['live-folder'], 'uploads keep their own folder');
  }
  delete process.env.APP_ENV;

  // Production on Google Sheets is unaffected.
  delete process.env.DATA_BACKEND;
  for (const drive of await clients()) {
    calls.length = 0;
    await drive.files.create(upload());
    await drive.files.update({});
    assert.deepEqual(calls.map(([name]) => name), ['create', 'update']);
    assert.deepEqual(calls[0][1].requestBody.parents, ['live-folder']);
  }
  console.log('Staging Drive block tests passed.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
