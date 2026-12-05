import assert from 'node:assert/strict';
import { assertColumnsMigrated, buildAccountingTab } from './setup-receipt-accounting-tab.mjs';

const tab = buildAccountingTab();
assert.equal(tab.title, 'ReceiptItems_Accounting');
assert.equal(tab.headers.join(', '), 'FTI ControlNo, Date - SI, SI Number, Date - BI, BI No, Date - OR, OR No., Date - Others, Ref No., TIN, Supplier Name, ADDRESS, Check No., CV No., Particulars, Gross Amount, VAT, EWT, REMARKS, Date - DR, DR No., Date - CR, CR No.');
const letter = (n) => (n > 26 ? 'A' : '') + String.fromCharCode(65 + ((n - 1) % 26));
const output = tab.formula.slice(tab.formula.indexOf('HSTACK('));
const order = [...output.matchAll(/CHOOSECOLS\(kept,([\d,]+)\)|\b(gross|blank)\b/g)]
  .flatMap((m) => (m[1] ? m[1].split(',').map(Number).map(letter) : [m[2] === 'gross' ? 'Z' : 'blank']));
assert.deepEqual(order, 'AG I H O N Q P R S T U V W X Y Z AA AB blank K J M L'.split(' '));
assert.match(tab.formula, /status="APPROVED"/);
assert.match(tab.formula, /ReceiptItems!A2:AH/);
assert.match(tab.formula, /XLOOKUP\(CHOOSECOLS\(data,2\),Liquidations!A2:A,Liquidations!E2:E/);
// An old receipt with a blank GrossAmount shows Amount + VAT + EWT.
assert.match(tab.formula, /gross,IF\(CHOOSECOLS\(kept,26\)="",CHOOSECOLS\(kept,6\)\+CHOOSECOLS\(kept,27\)\+CHOOSECOLS\(kept,28\),CHOOSECOLS\(kept,26\)\)/);
assert.doesNotMatch(tab.formula, /rows,/i, 'a LET name must not shadow the ROWS function');
const migrated = Object.assign(Array(34).fill(''), { 32: 'FTIControlNo', 33: 'NoReceiptNumber' });
assert.doesNotThrow(() => assertColumnsMigrated(migrated));
for (const header of [[], Array(32).fill('x')]) assert.throws(() => assertColumnsMigrated(header), /migrate-receipt-fti-columns/);
console.log('Receipt accounting tab checks passed.');
