import assert from 'node:assert/strict';
import { buildAccountingTab } from './setup-receipt-accounting-tab.mjs';

const tab = buildAccountingTab();
assert.equal(tab.title, 'ReceiptItems_Accounting');
assert.equal(tab.headers.join(', '), 'FTI ControlNo, Date - SI, SI Number, Date - BI, BI No, Date - OR, OR No., Date - Others, Ref No., TIN, Supplier Name, ADDRESS, Check No., CV No., Particulars, Gross Amount, VAT, EWT, REMARKS, Date - DR, DR No., Date - CR, CR No.');
const letter = (n) => (n > 26 ? 'A' : '') + String.fromCharCode(65 + ((n - 1) % 26));
const output = tab.formula.slice(tab.formula.indexOf('HSTACK('));
const order = [...output.matchAll(/CHOOSECOLS\(rows,([\d,]+)\)|\b(gross|blank)\b/g)]
  .flatMap((m) => (m[1] ? m[1].split(',').map(Number).map(letter) : [m[2] === 'gross' ? 'Z' : 'blank']));
assert.deepEqual(order, 'AG I H O N Q P R S T U V W X Y Z AA AB blank K J M L'.split(' '));
assert.match(tab.formula, /status="APPROVED"/);
assert.match(tab.formula, /ReceiptItems!A2:AH/);
assert.match(tab.formula, /XLOOKUP\(CHOOSECOLS\(data,2\),Liquidations!A2:A,Liquidations!E2:E/);
// An old receipt with a blank GrossAmount shows Amount + VAT + EWT.
assert.match(tab.formula, /gross,IF\(CHOOSECOLS\(rows,26\)="",CHOOSECOLS\(rows,6\)\+CHOOSECOLS\(rows,27\)\+CHOOSECOLS\(rows,28\),CHOOSECOLS\(rows,26\)\)/);
console.log('Receipt accounting tab checks passed.');
