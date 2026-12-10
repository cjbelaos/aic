/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test; everything is rolled back. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const actor = 'test:contracts';
const marker = `ZZ-TEST-${randomUUID()}`;
// Google is refused by the harness, so any Sheets call fails the test.
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const contracts = harness.load('src/lib/contractSheets.ts');
const items = harness.load('src/lib/contractItemSheets.ts');
const notes = harness.load('src/lib/contractNoteSheets.ts');
const releases = harness.load('src/lib/contractReleaseSheets.ts');

const rollback = new Error('rollback');
const inRolledBack = (work) => assert.rejects(db.inTransaction(actor, async () => { await work(); throw rollback; }), (error) => {
  if (error !== rollback) throw error;
  return true;
});

const find = async (id) => (await contracts.getContracts()).find((contract) => contract.id === id);
async function newContract(extra = {}) {
  const [company] = await db.dbQuery('select company_id from aic.companies limit 1');
  return contracts.addContract({
    companyId: company.company_id, description: marker, agreementType: 'Contract', poNumber: 'PO-1', startDate: '2026-01-01', endDate: '2026-12-31',
    status: 'Active', monthlyServiceFee: 1500, serviceFeeFrequency: 'Monthly', paperworkStatus: 'Complete', notarizedHardcopyStatus: 'Yes', pmsCycleStart: '2026-02', ...extra,
  });
}
async function newItem(contractId) {
  const [product] = await db.dbQuery("select product_id from aic.products where lower(status) = 'active' limit 1");
  return items.addContractItem({ contractId, productId: product.product_id, productCode: '', entitledQty: 2, frequency: 'Monthly', status: 'Active' });
}
const release = (contractItemId, contractId, status) => releases.appendContractReleases([{
  id: `REL-TEST-${randomUUID()}`, contractItemId, contractId, periodYear: 2026, periodMonth: 1, periodQuarter: 1, frequency: 'Monthly',
  releaseDate: '2026-01-15', quantity: 1, releasedBy: 'Ana', status,
}]);
const FIELDS = ['companyId', 'description', 'agreementType', 'poNumber', 'startDate', 'endDate', 'status', 'monthlyServiceFee', 'paperworkStatus', 'notarizedHardcopyStatus', 'pmsCycleStart'];
const pick = (contract) => Object.fromEntries(FIELDS.map((key) => [key, contract[key]]));

run('contract-writes-postgres', [
  ['create stores every field and the first note', () => inRolledBack(async () => {
    const created = await newContract({ notes: 'Opening note' });
    assert.match(created.id, /^CTR-\d{4,}$/);
    const stored = await find(created.id);
    assert.deepEqual(pick(stored), pick(created));
    assert.deepEqual(stored.noteHistory.map((n) => [n.text, n.updatedAt]), [['Opening note', undefined]]);
    const second = await newContract();
    assert.notEqual(second.id, created.id);
  })],
  ['update changes only what was sent; the document links save', () => inRolledBack(async () => {
    const created = await newContract();
    await contracts.updateContractInSheets({ id: created.id, status: 'Expired', paperworkStatus: 'Pending', pmsCycleStart: '' });
    await contracts.updateContractDocumentLink(created.id, 'soft', 'https://drive.test/soft');
    await contracts.updateContractDocumentLink(created.id, 'signed', 'https://drive.test/signed');
    const stored = await find(created.id);
    assert.deepEqual(pick(stored), { ...pick(created), status: 'Expired', paperworkStatus: 'Pending', pmsCycleStart: undefined });
    assert.deepEqual([stored.softCopyDriveLink, stored.scannedSignedCopyDriveLink], ['https://drive.test/soft', 'https://drive.test/signed']);
    await assert.rejects(contracts.updateContractInSheets({ id: 'CTR-NONE', status: 'Active' }), /not found/);
  })],
  ['items add, update and delete; one with a live release is kept', () => inRolledBack(async () => {
    const contract = await newContract();
    const item = await newItem(contract.id);
    assert.match(item.id, /^CTI-\d{4,}$/);
    await items.updateContractItemInSheets({ id: item.id, entitledQty: 5, frequency: 'Quarterly', status: 'Inactive' });
    const [stored] = await items.getContractItems(contract.id);
    assert.deepEqual([stored.entitledQty, stored.frequency, stored.status, stored.productId], [5, 'Quarterly', 'Inactive', item.productId]);
    await assert.rejects(items.deleteContractItemFromSheets(item.id, 'CTR-OTHER'), /belongs to contract/);
    await release(item.id, contract.id, 'Completed');
    await assert.rejects(items.deleteContractItemFromSheets(item.id, contract.id), /can't be deleted/);
    const spare = await newItem(contract.id);
    await release(spare.id, contract.id, 'Deleted');
    await items.deleteContractItemFromSheets(spare.id, contract.id);
    assert.deepEqual((await items.getContractItems(contract.id)).map((i) => i.id), [item.id]);
  })],
  ['notes add, edit and delete, only on their own contract', () => inRolledBack(async () => {
    const contract = await newContract();
    const note = await notes.addContractNote(contract.id, ' First ');
    assert.equal(note.text, 'First');
    assert.ok(note.createdAt);
    await assert.rejects(notes.addContractNote('CTR-NONE', 'x'), /not found/);
    await assert.rejects(notes.updateContractNote('CTR-NONE', note.id, 'x'), /not found/);
    assert.equal((await notes.updateContractNote(contract.id, note.id, 'Second')).text, 'Second');
    assert.deepEqual((await find(contract.id)).noteHistory.map((n) => n.text), ['Second']);
    await notes.deleteContractNote(contract.id, note.id);
    assert.deepEqual((await find(contract.id)).noteHistory, []);
  })],
  ['delete is refused while a release is live, then removes items and notes', () => inRolledBack(async () => {
    const contract = await newContract({ notes: 'n' });
    const item = await newItem(contract.id);
    await release(item.id, contract.id, 'Completed');
    await assert.rejects(contracts.deleteContractFromSheets(contract.id), /can't be deleted because 1 release/);
    await db.txQuery("update aic.contract_releases set status = 'Deleted' where contract_id = $1", [contract.id]);
    await contracts.deleteContractFromSheets(contract.id);
    assert.equal(await find(contract.id), undefined);
    for (const table of ['contract_items', 'contract_notes', 'contract_releases']) {
      const [{ n }] = await db.txQuery(`select count(*)::int as n from aic.${table} where contract_id = $1`, [contract.id]);
      assert.equal(n, 0, table);
    }
  })],
  ['nothing persisted', async () => {
    const [{ n }] = await db.dbQuery('select count(*)::int as n from aic.contracts where description = $1', [marker]);
    assert.equal(n, 0);
  }],
]).finally(closePool);
