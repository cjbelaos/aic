import assert from 'node:assert/strict';
import { normalizePrivateKey, planFtiColumns } from './migrate-receipt-fti-columns.mjs';

const pad = (cells) => Object.assign(Array(34).fill(''), cells);
const header = (ag = '', ah = '') => pad({ 0: 'ReceiptItemId', 1: 'LiquidationId', 32: ag, 33: ah });
const liquidations = [['LiquidationId', 'ControlNo'], ['fti', 'CTRL-1'], ['other', '']];
const rows = [['a', 'fti'], ['b', 'other'], [], pad({ 0: 'c', 1: 'fti', 32: 'CTRL-OLD' })];

const plan = planFtiColumns([header(), ...rows], liquidations);
assert.deepEqual(plan.headers, [
  { range: 'ReceiptItems!AG1', value: 'FTIControlNo' },
  { range: 'ReceiptItems!AH1', value: 'NoReceiptNumber' },
]);
assert.deepEqual(plan.changes, [
  { range: 'ReceiptItems!AG2', receiptItemId: 'a', value: 'CTRL-1' },
  { range: 'ReceiptItems!AG5', receiptItemId: 'c', value: 'CTRL-1' },
]);
const done = planFtiColumns([
  header('FTIControlNo', 'NoReceiptNumber'),
  pad({ 0: 'a', 1: 'fti', 32: 'CTRL-1' }), pad({ 0: 'b', 1: 'other' }),
], liquidations);
assert.deepEqual(done, { headers: [], changes: [] });
assert.deepEqual(planFtiColumns([header(), pad({ 0: 'b', 1: 'other', 32: 'CTRL-1' })], liquidations).changes,
  [{ range: 'ReceiptItems!AG2', receiptItemId: 'b', value: '' }]);
assert.throws(() => planFtiColumns([header('Notes')], liquidations), /AG1/);
assert.throws(() => planFtiColumns([header('', 'Other')], liquidations), /AH1/);
assert.equal(normalizePrivateKey(String.raw`line1\nline2`), 'line1\nline2', 'escaped env keys become real newlines');
console.log('Receipt FTI column migration checks passed.');
