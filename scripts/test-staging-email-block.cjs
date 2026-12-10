/* eslint-disable @typescript-eslint/no-require-imports -- Isolated harness; no mail is ever sent. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function load(file, mocks) {
  const fixture = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', output)((id) => (Object.hasOwn(mocks, id) ? mocks[id] : id.startsWith('@/') ? {} : require(id)), fixture, fixture.exports);
  return fixture.exports;
}

async function main() {
  let sent = 0;
  const nodemailer = { createTransport: () => ({ sendMail: async () => { sent++; return {}; } }) };
  nodemailer.default = nodemailer;
  Object.assign(process.env, { SMTP_HOST: 'smtp.test', SMTP_USER: 'a@test', SMTP_PASS: 'x' });

  const staging = load('src/lib/staging.ts', {});
  const mocks = {
    nodemailer,
    '@/lib/staging': staging,
    '@/lib/auth/session': { requireAuthenticatedSession: async () => ({ userId: 'u1', username: 'ana' }) },
    'next/server': { NextResponse: Response },
  };
  const { sendEmail } = load('src/lib/emailService.ts', mocks);
  const quotation = load('src/app/api/quotations/send-email/route.ts', mocks);
  const mail = { to: 'customer@test', subject: 's', html: 'h' };

  // Staging: PostgreSQL without APP_ENV=production sends nothing.
  process.env.DATA_BACKEND = 'postgres';
  delete process.env.APP_ENV;
  assert.equal(staging.isStagingSite(), true);
  assert.deepEqual(await sendEmail(mail), { success: false });
  const response = await quotation.POST(new Request('http://test/api', { method: 'POST', body: new FormData() }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /turned off on the test site/);
  assert.equal(sent, 0);

  // Production on Google Sheets, and production after cutover, still send.
  for (const env of [{ DATA_BACKEND: 'sheets' }, { DATA_BACKEND: 'postgres', APP_ENV: 'production' }]) {
    delete process.env.APP_ENV;
    Object.assign(process.env, env);
    assert.equal(staging.isStagingSite(), false);
    assert.deepEqual(await sendEmail(mail), { success: true });
  }
  assert.equal(sent, 2);
  console.log('Staging email block tests passed.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
