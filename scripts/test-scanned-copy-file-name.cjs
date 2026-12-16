/* eslint-disable @typescript-eslint/no-require-imports -- Plain Node test of scanned copy file names. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function load(file) {
  const fixture = { exports: {} };
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', output)(require, fixture, fixture.exports);
  return fixture.exports;
}

const n = load('src/lib/scannedCopyFileName.ts');

// Dates: stored ISO or M/D/YYYY become MM-DD-YYYY.
assert.deepEqual(n.scanDateParts('2026-11-27'), { mm: '11', dd: '27', yyyy: '2026' });
assert.deepEqual(n.scanDateParts('2026-11-27T00:00:00.000Z'), { mm: '11', dd: '27', yyyy: '2026' });
assert.deepEqual(n.scanDateParts('11/5/2026'), { mm: '11', dd: '05', yyyy: '2026' });
assert.equal(n.scanDateParts(''), null);
assert.equal(n.scanDateParts('soon'), null);
assert.equal(n.scanDateParts('2026-13-01'), null);

// Customer names stay as written; only file-breaking characters go.
assert.equal(n.sanitizeFileNamePart('ZODIAC HEALTH VENTURES INC. (HCCH)'), 'ZODIAC HEALTH VENTURES INC. (HCCH)');
assert.equal(n.sanitizeFileNamePart('GOLDEN EAST RESOURCE TRADING, OPC'), 'GOLDEN EAST RESOURCE TRADING, OPC');
assert.equal(n.sanitizeFileNamePart('A/B: C*?'), 'A B C');
assert.equal(n.sanitizeFileNamePart('  two\tspaces  '), 'two spaces');

// Extensions come from the file name, then the mime type.
assert.equal(n.scanExtension('DR 4110.pdf'), '.pdf');
assert.equal(n.scanExtension('photo.JPEG'), '.jpg');
assert.equal(n.scanExtension('', 'image/png'), '.png');
assert.equal(n.scanExtension('noext', 'image/webp'), '.webp');
assert.equal(n.scanExtension('noext'), '.pdf');

// Full names.
assert.deepEqual(
  n.scannedCopyFileName({ prefix: 'DR', date: '2026-11-27', number: '4110', customer: 'ALABANG MEDICAL CENTER', extension: '.pdf' }),
  { name: 'DR-11-27-2026-4110-ALABANG MEDICAL CENTER.pdf', usedToday: false },
);
assert.equal(
  n.scannedCopyFileName({ prefix: 'SR', date: '11/5/2026', number: '1816', customer: 'A/B TRADING', extension: '.jpg' }).name,
  'SR-1816-A B TRADING (11-05-2026).jpg',
);
assert.deepEqual(
  n.scannedCopyFileName({ prefix: 'SI', date: '', number: '77', customer: 'COMP-131', extension: '.pdf', today: '2026-11-28' }),
  { name: 'SI-77-COMP-131 (11-28-2026).pdf', usedToday: true },
);
assert.equal(
  n.scannedCopyFileName({ prefix: 'SI', date: '12/14/2026', number: '2306', customer: 'HOLY ROSARY OF CABUYAO HOSPITAL INC.', extension: '.pdf' }).name,
  'SI-2306-HOLY ROSARY OF CABUYAO HOSPITAL INC. (12-14-2026).pdf',
);
assert.equal(
  n.scannedCopyFileName({ prefix: 'SI', date: '12/14/2026', number: '2306', customer: 'Fixture Customer', extension: '.jpg' }).name,
  'SI-12-14-2026-2306-Fixture Customer.jpg',
);

// Service Invoices: number, customer, PMS period, then the date.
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

// A typed year survives abbreviation dots and day numbers.
const later = { mm: '07', yyyy: '2027' };
assert.equal(period(['PMS FOR SEPT. 2026'], later), 'SEP 2026');
assert.equal(period(['PMS DEC.2026'], later), 'DEC 2026');
assert.equal(period(['PMS NOVEMBER 5, 2026'], later), 'NOV 2026');
assert.equal(period(['PMS MAY 1-31, 2026'], later), 'MAY 2026');
assert.equal(period(['PMS MARCH 15 - APRIL 14, 2026'], later), 'MAR-APR 2026');
// Ranges and lists keep every month, first to last.
assert.equal(period(['PMS NOV.-DEC. 2026']), 'NOV-DEC 2026');
assert.equal(period(['PMS NOV. TO DEC. 2026']), 'NOV-DEC 2026');
assert.equal(period(['PMS FOR AUGUST & SEPTEMBER 2026']), 'AUG-SEP 2026');
assert.equal(period(['PMS FOR AUGUST AND SEPTEMBER 2026']), 'AUG-SEP 2026');
assert.equal(period(['PMS AUG/SEP 2026']), 'AUG-SEP 2026');
assert.equal(period(['PMS MAY & JUNE 2026']), 'MAY-JUN 2026');
assert.equal(period(['PMS OCTOBER, NOVEMBER, DECEMBER 2026']), 'OCT-DEC 2026');
assert.equal(period(['PMS OCTOBER, NOVEMBER, AND DECEMBER 2026']), 'OCT-DEC 2026');
assert.equal(period(['PMS NOVEMBER 2026, DECEMBER 2026, JANUARY 2027']), 'NOV 2026-JAN 2027');
// A comma before an unrelated month does not stretch the period.
assert.equal(period(['PMS AUGUST 2026, MARCH FILTER INCLUDED']), 'AUG 2026');

// The verb "may" after a month does not stretch the period.
assert.equal(period(['PMS FOR OCTOBER 2026 AND MAY REQUIRE PARTS']), 'OCT 2026');
assert.equal(period(['PMS FOR JUNE 2026 - MAY BE EXTENDED']), 'JUN 2026');
assert.equal(period(['PMS APRIL-MAY'], { mm: '05', yyyy: '2026' }), 'APR-MAY 2026');

// Drive links.
assert.equal(n.driveFileIdFromLink('https://drive.google.com/file/d/abc_DEF-123/view'), 'abc_DEF-123');
assert.equal(n.driveFileIdFromLink('https://drive.google.com/open?id=xyz789'), 'xyz789');
assert.equal(n.driveFileIdFromLink('https://example.com/file.pdf'), null);
assert.equal(n.driveFileIdFromLink(''), null);

// Manila is UTC+8.
assert.equal(n.manilaIsoDate(new Date('2026-11-27T17:00:00Z')), '2026-11-28');
assert.equal(n.manilaIsoDate(new Date('2026-11-27T15:59:00Z')), '2026-11-27');

console.log('scanned copy file name tests passed');
