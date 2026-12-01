/* eslint-disable @typescript-eslint/no-require-imports -- Staging integration test. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createHarness, usePostgresStaging, closePool, run } = require('./lib/ts-harness.cjs');

if (!usePostgresStaging()) throw new Error('Staging database configuration required.');
const harness = createHarness({ 'next/headers': { cookies: async () => ({ get: () => undefined }) } });
const db = harness.load('src/lib/db/postgres.ts');
const departments = harness.load('src/lib/departmentSheets.ts');
const positions = harness.load('src/lib/positionSheets.ts');
const miscellaneous = harness.load('src/lib/miscellaneousSheets.ts');
const paymentTerms = harness.load('src/lib/paymentTermSheets.ts');
const userApprovers = harness.load('src/lib/userApproverSheets.ts');
const vehicles = harness.load('src/lib/vehicleSheets.ts');
const customerPrices = harness.load('src/lib/customerPriceSheets.ts');
const warehouses = harness.load('src/lib/warehouseSheets.ts');
const references = harness.load('src/lib/productReferenceSheets.ts');
const products = harness.load('src/lib/productSheets.ts');
const supplierProducts = harness.load('src/lib/supplierProductSheets.ts');
const companies = harness.load('src/lib/companySheets.ts');
const locations = harness.load('src/lib/locationAddressSheets.ts');
const contacts = harness.load('src/lib/companyContactSheets.ts');
const actor = 'test:master-data';
const marker = randomUUID();
const rollback = new Error('rollback');
async function inRolledBack(work) {
  await assert.rejects(db.inTransaction(actor, async () => {
    await work();
    throw rollback;
  }), error => error === rollback || (() => { throw error; })());
}

run('master-data-postgres', [
  ['location create, merge, update and delete by business key', () => inRolledBack(async () => {
    const [{ max }] = await db.txQuery("select coalesce(max((regexp_match(location_id, '^LOC-(\\d+)'))[1]::int), 0) as max from aic.location_addresses");
    const rekeyNumber = Number(max) + 100;
    await db.txQuery('insert into aic.location_addresses (location_id, location_name) values ($1, $2)', [`LOC-${rekeyNumber}~r${rekeyNumber + 1}`, marker + '-rekey']);
    const payload = { locationName: marker, address: 'TEST ADDRESS', latitude: 14.1234567, longitude: 121.1234567 };
    const created = await locations.addLocationAddress(payload);
    assert.equal(created.locationId, `LOC-${rekeyNumber + 2}`);
    const merged = await locations.addLocationAddress({ ...payload, address: 'MERGED ADDRESS' });
    assert.equal(merged.locationId, created.locationId);
    const updated = await locations.updateLocationAddressInSheets({ id: created.id, locationName: marker, address: 'UPDATED ADDRESS' });
    assert.equal(updated.address, 'UPDATED ADDRESS');
    const [audit] = await db.txQuery('select created_by, updated_by from aic.location_addresses where location_id = $1', [created.locationId]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
    await locations.deleteLocationAddressFromSheets(created.id);
    assert.equal((await locations.getLocationAddresses()).some(row => row.locationId === created.locationId), false);
  })],
  ['company location provision, rename and detach', () => inRolledBack(async () => {
    const company = await companies.addCompany({ companyId: '', companyType: 'Supplier', companyName: marker + '-linked', tin: '', address: '', status: 'active' });
    const created = await locations.provisionLocationFromCompany({ companyId: company.companyId, companyName: company.companyName });
    assert.equal(created.companyId, company.companyId);
    const replay = await locations.provisionLocationFromCompany({ companyId: company.companyId, companyName: company.companyName });
    assert.equal(replay.locationId, created.locationId);
    await locations.syncLocationNameFromCompany({ companyId: company.companyId, companyName: marker + '-renamed' });
    assert.equal((await locations.getLocationAddresses()).find(row => row.locationId === created.locationId).locationName, marker + '-renamed');
    assert.equal(await locations.detachCompanyFromLocations(company.companyId), 1);
    const [saved] = await db.txQuery('select company_id, updated_by from aic.location_addresses where location_id = $1', [created.locationId]);
    assert.equal(saved.company_id, null);
    assert.equal(saved.updated_by, actor);
  })],
  ['company create, merge, update and delete by business key', () => inRolledBack(async () => {
    const [{ max }] = await db.txQuery("select coalesce(max((regexp_match(company_id, '^COMP-(\\d+)'))[1]::int), 0) as max from aic.companies");
    const rekeyNumber = Number(max) + 100;
    await db.txQuery('insert into aic.companies (company_id, company_type, company_name, status) values ($1, $2, $3, $4)', [`COMP-${rekeyNumber}~r${rekeyNumber + 1}`, 'Supplier', marker + '-rekey', 'Active']);
    const payload = { companyId: '', companyType: 'Supplier', companyName: marker, tin: '', address: '', latitude: undefined, longitude: undefined, status: 'active' };
    const created = await companies.addCompany(payload);
    assert.equal(created.companyId, `COMP-${rekeyNumber + 2}`);
    const merged = await companies.addCompany({ ...payload, companyType: 'Customer' });
    assert.equal(merged.companyId, created.companyId);
    assert.equal(merged.companyType, 'Both');
    const updated = await companies.updateCompanyInSheets({ id: created.id, address: 'TEST ADDRESS' });
    assert.equal(updated.address, 'TEST ADDRESS');
    const [audit] = await db.txQuery('select created_by, updated_by from aic.companies where company_id = $1', [created.companyId]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
    await companies.deleteCompanyFromSheets(created.id);
    assert.equal((await companies.getCompanies()).some(row => row.companyId === created.companyId), false);
  })],
  ['clear-all companies respects referenced records', () => inRolledBack(async () => {
    await assert.rejects(companies.clearAllCompanies(), /in use/);
    const [{ count }] = await db.txQuery('select count(*)::int count from aic.companies');
    assert.ok(count > 0);
  })],
  ['supplier product create and update by key', () => inRolledBack(async () => {
    const [{ max }] = await db.txQuery("select coalesce(max((regexp_match(supplier_product_id, '^SP-(\\d+)'))[1]::int), 0) as max from aic.supplier_products");
    const rekeyNumber = Number(max) + 100;
    await db.txQuery('insert into aic.supplier_products (supplier_product_id, supplier_product_name, cost_per_unit) values ($1, $2, $3)', [`SP-${rekeyNumber}~r${rekeyNumber + 1}`, marker, 1]);
    const [product] = await db.txQuery('select product_id from aic.products order by source_row limit 1');
    const [supplier] = await db.txQuery("select company_id from aic.companies where company_type in ('Supplier', 'Both') order by source_row limit 1");
    const created = await supplierProducts.addSupplierProduct({ productId: product.product_id, supplierId: supplier.company_id, supplierProductCode: marker.slice(0, 8), supplierProductName: marker, costPerUnit: 123.45, isPreferredSupplier: false, status: 'active' }, actor);
    assert.equal(created.supplierProductId, `SP-${String(rekeyNumber + 2).padStart(6, '0')}`);
    const updated = await supplierProducts.updateSupplierProduct({ supplierProductId: created.supplierProductId, costPerUnit: 234.56 }, actor);
    assert.equal(updated.costPerUnit, 234.56);
    const [saved] = await db.txQuery('select cost_per_unit::text cost, created_by, updated_by from aic.supplier_products where supplier_product_id = $1', [created.supplierProductId]);
    assert.equal(Number(saved.cost), 234.56);
    assert.equal(saved.created_by, actor);
    assert.equal(saved.updated_by, actor);
    assert.equal((await supplierProducts.deactivateSupplierProduct(created.supplierProductId, actor)).status, 'inactive');
  })],
  ['product create and update by key', () => inRolledBack(async () => {
    const [{ max }] = await db.txQuery("select coalesce(max((regexp_match(product_id, '^PROD-(\\d+)'))[1]::int), 0) as max from aic.products");
    const rekeyNumber = Number(max) + 100;
    await db.txQuery('insert into aic.products (product_id, product_code, product_name) values ($1, $2, $3)', [`PROD-${rekeyNumber}~r${rekeyNumber + 1}`, marker.slice(0, 8) + 'X', marker]);
    const category = (await references.getProductCategories()).find(row => row.status === 'active');
    const unit = (await references.getProductUnits()).find(row => row.status === 'active');
    const payload = { productCode: marker.slice(0, 8), productName: marker, productCategoryId: category.productCategoryId, unitId: unit.unitId, defaultSellingPrice: 123.45, status: 'active' };
    const created = await products.addProduct(payload, actor);
    assert.equal(created.productId, `PROD-${String(rekeyNumber + 2).padStart(6, '0')}`);
    const updated = await products.updateProduct({ productId: created.productId, defaultSellingPrice: 234.56 }, actor);
    assert.equal(updated.defaultSellingPrice, 234.56);
    const [saved] = await db.txQuery('select default_selling_price::text amount, created_by, updated_by from aic.products where product_id = $1', [created.productId]);
    assert.equal(Number(saved.amount), 234.56);
    assert.equal(saved.created_by, actor);
    assert.equal(saved.updated_by, actor);
    assert.equal((await products.deactivateProduct(created.productId, actor)).status, 'inactive');
  })],
  ['product category and unit create and update by key', () => inRolledBack(async () => {
    const [{ maxCategory }] = await db.txQuery("select coalesce(max((regexp_match(product_category_id, '^PCAT-(\\d+)'))[1]::int), 0) as \"maxCategory\" from aic.product_categories");
    const [{ maxUnit }] = await db.txQuery("select coalesce(max((regexp_match(unit_id, '^UNIT-(\\d+)'))[1]::int), 0) as \"maxUnit\" from aic.product_units");
    await db.txQuery('insert into aic.product_categories (product_category_id, category_code, category_name, status) values ($1, $2, $3, $4)', [`PCAT-${maxCategory + 100}~r${maxCategory + 101}`, marker.slice(0, 8) + 'X', marker, 'active']);
    await db.txQuery('insert into aic.product_units (unit_id, unit_code, unit_name, status) values ($1, $2, $3, $4)', [`UNIT-${maxUnit + 100}~r${maxUnit + 101}`, marker.slice(0, 8) + 'X', marker, 'active']);
    const category = await references.addProductCategory({ categoryCode: marker.slice(0, 8), categoryName: marker, status: 'active', requiresSerial: true, trackInventory: false });
    const unit = await references.addProductUnit({ unitCode: marker.slice(0, 8), unitName: marker, status: 'active' });
    assert.equal(category.productCategoryId, `PCAT-${String(maxCategory + 102).padStart(6, '0')}`);
    assert.equal(unit.unitId, `UNIT-${String(maxUnit + 102).padStart(6, '0')}`);
    assert.equal((await references.updateProductCategory(category.productCategoryId, { categoryName: marker + '-edited' })).categoryName, marker + '-edited');
    assert.equal((await references.updateProductUnit(unit.unitId, { unitName: marker + '-edited' })).unitName, marker + '-edited');
    const [catAudit] = await db.txQuery('select created_by, updated_by from aic.product_categories where product_category_id = $1', [category.productCategoryId]);
    const [unitAudit] = await db.txQuery('select created_by, updated_by from aic.product_units where unit_id = $1', [unit.unitId]);
    assert.equal(catAudit.created_by, actor);
    assert.equal(catAudit.updated_by, actor);
    assert.equal(unitAudit.created_by, actor);
    assert.equal(unitAudit.updated_by, actor);
  })],
  ['warehouse create, update and activation by business key', () => inRolledBack(async () => {
    const [{ max }] = await db.txQuery("select coalesce(max((regexp_match(warehouse_id, '^WH-(\\d+)'))[1]::int), 0) as max from aic.warehouses");
    const rekeyNumber = Number(max) + 100;
    await db.txQuery('insert into aic.warehouses (warehouse_id, company_id, code, name) values ($1, $2, $3, $4)', [`WH-${rekeyNumber}~r${rekeyNumber + 1}`, 'COMP-7', marker.slice(0, 8) + 'X', marker + '-rekey']);
    const input = { code: marker.slice(0, 8), name: marker, addressLines: 'Test address', cityProvincePostal: 'Test city', contactPersonPhone: '', sortOrder: 0 };
    const created = await warehouses.addWarehouse(input, actor);
    assert.equal(created.warehouseId, `WH-${rekeyNumber + 2}`);
    const updated = await warehouses.updateWarehouse(created.id, { ...input, name: marker + '-edited' }, actor);
    assert.equal(updated.name, marker + '-edited');
    const inactive = await warehouses.setWarehouseActive(created.id, false, actor);
    assert.equal(inactive.active, false);
    const [audit] = await db.txQuery('select created_by, updated_by from aic.warehouses where warehouse_id = $1', [created.warehouseId]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
  })],
  ['customer price amount, audit and deactivate round-trip', () => inRolledBack(async () => {
    const [company] = await db.txQuery("select company_id from aic.companies where company_type in ('Customer', 'Both') order by source_row limit 1");
    const [product] = await db.txQuery('select product_id from aic.products order by source_row limit 1');
    const created = await customerPrices.addCustomerPrice({ customerId: company.company_id, productId: product.product_id, pricePerUnit: 123.45, status: 'active' }, actor);
    const updated = await customerPrices.updateCustomerPrice({ customerProductPriceId: created.customerProductPriceId, pricePerUnit: 234.56 }, actor);
    assert.equal(updated.pricePerUnit, 234.56);
    const [saved] = await db.txQuery('select price_per_unit::text amount, created_by, updated_by from aic.customer_prices where customer_product_price_id = $1', [created.customerProductPriceId]);
    assert.equal(Number(saved.amount), 234.56);
    assert.equal(saved.created_by, actor);
    assert.equal(saved.updated_by, actor);
    const inactive = await customerPrices.deactivateCustomerPrice(created.customerProductPriceId, actor);
    assert.equal(inactive.status, 'inactive');
  })],
  ['vehicle create, update and delete by vehicle key', () => inRolledBack(async () => {
    const [{ max }] = await db.txQuery("select coalesce(max((regexp_match(vehicle_id, '^VEH-(\\d+)'))[1]::int), 0) as max from aic.vehicles");
    const rekeyNumber = Number(max) + 100;
    await db.txQuery('insert into aic.vehicles (vehicle_id, make_model, license_plate) values ($1, $2, $3)', [`VEH-${rekeyNumber}~r${rekeyNumber + 1}`, marker, marker.slice(0, 8)]);
    const created = await vehicles.addVehicle({ makeAndModel: marker, licensePlate: marker.slice(0, 8) }, actor);
    assert.equal(created.vehicleId, `VEH-${rekeyNumber + 2}`);
    const updated = await vehicles.updateVehicle(created.vehicleId, { licensePlate: 'TEST-PLATE' }, actor);
    assert.equal(updated.licensePlate, 'TEST-PLATE');
    const [audit] = await db.txQuery('select created_by, updated_by from aic.vehicles where vehicle_id = $1', [created.vehicleId]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
    await vehicles.deleteVehicle(created.vehicleId);
    const remaining = await db.txQuery('select vehicle_id from aic.vehicles where vehicle_id = $1', [created.vehicleId]);
    assert.equal(remaining.length, 0);
  })],
  ['user approver create and delete by config key', () => inRolledBack(async () => {
    const [user] = await db.txQuery('select user_id from aic.users order by source_row limit 1');
    const created = await userApprovers.addUserApprover({ departmentId: 0, requesterUserId: user.user_id, approverUserId: user.user_id, approvalLevel: 1, approvalType: 'FTI' });
    assert.ok(created.configId);
    const [audit] = await db.txQuery('select created_by from aic.user_approvers where config_id = $1', [created.configId]);
    assert.equal(audit.created_by, actor);
    await userApprovers.deleteUserApprover(created.configId);
    const rows = await db.txQuery('select config_id from aic.user_approvers where config_id = $1', [created.configId]);
    assert.equal(rows.length, 0);
  })],
  ['payment terms create and update with actor audit', () => inRolledBack(async () => {
    const created = await paymentTerms.addPaymentTerm({ code: marker.slice(0, 8), name: marker, description: '', balanceTerms: '', status: 'Active', sortOrder: 0 }, actor);
    assert.match(created.paymentTermId, /^PT-\d+$/);
    const updated = await paymentTerms.updatePaymentTerm({ paymentTermId: created.paymentTermId, name: marker + '-edited' }, actor);
    assert.equal(updated.name, marker + '-edited');
    const [audit] = await db.txQuery('select created_by, updated_by from aic.payment_terms where payment_term_id = $1', [created.paymentTermId]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
  })],
  ['positions create, update and delete by key', () => inRolledBack(async () => {
    const created = await positions.addPosition({ positionTitle: marker });
    assert.equal((await positions.getPositionById(created.positionId)).positionTitle, marker);
    const updated = await positions.updatePosition(created.positionId, { positionTitle: marker + '-edited' });
    assert.equal(updated.positionTitle, marker + '-edited');
    const [audit] = await db.txQuery('select created_by, updated_by from aic.positions where position_id = $1', [created.positionId]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
    await positions.deletePosition(created.positionId);
    assert.equal(await positions.getPositionById(created.positionId), null);
  })],
  ['miscellaneous create, update and delete by key', () => inRolledBack(async () => {
    const code = 'TEST-' + marker.slice(0, 8).toUpperCase();
    const created = await miscellaneous.addMiscellaneous({ code, description: marker });
    assert.equal(created.code, code);
    const updated = await miscellaneous.updateMiscellaneous({ code, description: marker + '-edited' });
    assert.equal(updated.description, marker + '-edited');
    const [audit] = await db.txQuery('select created_by, updated_by from aic.miscellaneous where code = $1', [code]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
    await miscellaneous.deleteMiscellaneous(code);
    assert.equal((await miscellaneous.getAllMiscellaneous()).some(row => row.code === code), false);
  })],
  ['rekeyed IDs reserve the original number and import row suffix', async () => {
    assert.equal(contacts.nextContactId([['cont_25~r26']]), 'cont_27');
    assert.equal(contacts.nextContactId([['cont_30'], ['cont_25~r26']]), 'cont_31');
  }],
  ['contact writes isolate the rekeyed primary key and preserve its sibling', () => inRolledBack(async () => {
    const original = (await contacts.getCompanyContacts()).find(row => row.contactId === 'cont_25~r26');
    assert.ok(original);
    const get = id => db.txQuery('select full_name, updated_by from aic.company_contacts where contact_id = $1', [id]);
    const [sibling] = await get('cont_25');
    const edited = await contacts.updateCompanyContactInSheets({ id: original.id, fullName: marker });
    assert.equal(edited.contactId, original.contactId);
    assert.equal((await get(original.contactId))[0]?.updated_by, actor);
    assert.equal((await get(original.contactId))[0]?.full_name, marker);
    await contacts.deleteCompanyContactFromSheets(original.id);
    assert.equal((await get(original.contactId)).length, 0);
    assert.ok(JSON.stringify((await get('cont_25'))[0]) === JSON.stringify(sibling));
    const created = await contacts.addCompanyContact({ contactId: '', companyId: '', fullName: marker, email: '', phone: '0123', isPrimary: false });
    const [saved] = await db.txQuery('select created_by, phone from aic.company_contacts where contact_id = $1', [created.contactId]);
    assert.equal(saved.created_by, actor);
    assert.equal(saved.phone, '0123');
  })],
  ['contact edit, deletion and creation rolled back', async () => {
    const [{ rekeyed, scratch }] = await db.dbQuery('select count(*) filter (where contact_id = $1)::int rekeyed, count(*) filter (where full_name = $2)::int scratch from aic.company_contacts', ['cont_25~r26', marker]);
    assert.equal(rekeyed, 1);
    assert.equal(scratch, 0);
  }],
  ['an imported orphan link survives unrelated edits and a failed unlink rolls back the entire edit', () => inRolledBack(async () => {
    const [fixture] = await db.txQuery("select contact_id from aic.company_contacts where company_id is null and import_raw->>'CompanyId' is not null limit 1");
    assert.ok(fixture);
    const byKey = async () => (await contacts.getCompanyContacts()).find(row => row.contactId === fixture.contact_id);
    const original = await byKey();
    const edited = await contacts.updateCompanyContactInSheets({ id: original.id, companyId: original.companyId, fullName: marker });
    assert.equal(edited.fullName, marker);
    await assert.rejects(contacts.updateCompanyContactInSheets({ id: original.id, companyId: '', fullName: marker + '-clear' }), /imported company link cannot be cleared/);
    const after = await byKey();
    assert.ok(after.companyId === original.companyId);
    assert.equal(after.fullName, marker);
  })],
  ...[
    ['paymentTermSheets', 'getPaymentTerms', 'payment_terms'],
    ['miscellaneousSheets', 'getAllMiscellaneous', 'miscellaneous'],
    ['vehicleSheets', 'getVehicles', 'vehicles'],
    ['customerPriceSheets', 'getCustomerPricesOnly', 'customer_prices'],
    ['companyContactSheets', 'getCompanyContacts', 'company_contacts'],
    ['locationAddressSheets', 'getLocationAddresses', 'location_addresses'],
    ['userApproverSheets', 'getUserApprovers', 'user_approvers'],
  ].map(([module, reader, table]) => [reader, async () => {
    const records = await harness.load(`src/lib/${module}.ts`)[reader]();
    const [{ count }] = await db.dbQuery(`select count(*)::int as count from aic.${table}`);
    assert.equal(records.length, count);
  }]),
  ['departments read count, create, update and delete', () => inRolledBack(async () => {
    const all = await departments.getDepartments();
    const [{ count }] = await db.txQuery('select count(*)::int as count from aic.departments');
    assert.equal(all.length, count);
    const created = await departments.addDepartment({ departmentName: marker });
    assert.equal(created.departmentName, marker);
    assert.deepEqual(await departments.getDepartmentById(created.departmentId), created);
    const changed = await departments.updateDepartment(created.departmentId, { departmentName: marker + '-edited' });
    assert.equal(changed.departmentName, marker + '-edited');
    const [audit] = await db.txQuery('select created_by, updated_by from aic.departments where department_id = $1', [created.departmentId]);
    assert.equal(audit.created_by, actor);
    assert.equal(audit.updated_by, actor);
    await departments.deleteDepartment(created.departmentId);
    assert.equal(await departments.getDepartmentById(created.departmentId), null);
    await departments.addDepartment({ departmentName: marker });
  })],
  ['department create rolled back', async () => {
    const [{ count }] = await db.dbQuery('select count(*)::int as count from aic.departments where department_name = $1', [marker]);
    assert.equal(count, 0);
  }],
]).finally(closePool);
