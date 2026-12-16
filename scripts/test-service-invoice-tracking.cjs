/* eslint-disable @typescript-eslint/no-require-imports -- Isolated Sheets and authentication fixtures. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const path = require('node:path');
function load(file,mocks={}) {
  const fixture={exports:{}};
  const output=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  new Function('require','module','exports',output)(id=>Object.hasOwn(mocks,id)?mocks[id]:id.startsWith('@/')?{}:id.startsWith(".") ? load(path.resolve(path.dirname(file), id.endsWith(".ts") ? id : `${id}.ts`), mocks) : require(id),fixture,fixture.exports);
  return fixture.exports;
}
async function main() {
  const tracking=load('src/lib/serviceInvoiceTracking.ts');
  const summary=load('src/lib/serviceInvoiceSummary.ts',{'./serviceInvoiceTracking':tracking});
  const filters=load('src/lib/serviceInvoiceFilters.ts',{'./serviceInvoiceTracking':tracking,'./serviceInvoiceSummary':summary});
  assert.deepEqual(tracking.parseInvoiceMetadata('COMPLETED'),{status:'COMPLETED'});
  assert.equal(tracking.paymentStatusFor('paid',{}),'full');
  assert.equal(tracking.paymentStatusFor('created',{}),'unpaid');
  const empty={customers:[],categories:[],dateFrom:'',dateTo:'',month:''};
  const combo={customerId:'c1',date:'2026-10-02',category:'Parts / Consumables',categorySource:'manual',manualCategories:['Parts','Consumables'],paymentStatus:'partial',scannedStatus:'scanned',status:'created'};
  assert(filters.matchesInvoiceFilters(combo,{...empty,categories:['Parts'],paymentStatuses:['partial'],scannedStatuses:['scanned']}));
  assert(filters.matchesInvoiceFilters(combo,{...empty,categories:['Project','Consumables']}));
  assert(!filters.matchesInvoiceFilters(combo,{...empty,categories:['PMS']}));
  assert(!filters.matchesInvoiceFilters(combo,{...empty,scannedStatuses:['not_scanned']}));
  assert(!filters.matchesInvoiceFilters(combo,{...empty,paymentStatuses:['full']}));
  let row=Array(21).fill(''); row[0]='1001';row[1]='2026-10-02';row[2]='c1';row[3]='Admin';row[8]='created';row[12]='tech';row[13]='Technician';row[20]='TR_NUMBER';
  row[19]=JSON.stringify({manualCategories:['Parts'],status:'COMPLETED',fulfillmentIds:['f1'],custom:'preserve'});
  let writes=[]; let filesRead=0; let fixtureRows;
  let invoiceRowFixture, itemFixture, lookup=async()=>({categories:new Map(),deliveryLinks:new Map()});
  const sheets={spreadsheets:{values:{
    get:async({range})=>invoiceRowFixture&&range.startsWith('ServiceInvoices!A')&&range.endsWith('T2')?{data:{values:[invoiceRowFixture]}}:itemFixture&&range.startsWith('ServiceInvoiceItems')?{data:{values:itemFixture}}:({data:{values:range.endsWith('A2:A')?(fixtureRows||[row]).map(item=>[item[0]]):range.endsWith('A2:U')?(fixtureRows||[row]):range.endsWith('T2')?[[row[19]]]:range.endsWith('T3')?[['{}']]:range.startsWith('ServiceInvoiceItems')?[]:[row]}}),
    batchUpdate:async(request)=>{writes.push(request);for(const entry of request.requestBody.data){if(entry.range.endsWith('T2'))row[19]=entry.values[0][0];if(entry.range.endsWith('G2:I2'))row[8]=entry.values[0][2];if(entry.range.endsWith('J2'))row[9]=entry.values[0][0];}},
    update:async(request)=>{writes.push(request);if(request.range.endsWith('A2:U2'))row=request.requestBody.values[0];},
  }}};
  const drive={files:{get:async({fileId})=>{filesRead++;if(fileId==='inaccessible')throw new Error('Denied');return {data:{name:fileId==='scan'?'SI-SCANNED_1001_test.pdf':'SI-10-2026-1001_Acme.pdf',trashed:false}};}}};
  const storage=load('src/lib/serviceInvoiceSheets.ts',{
    './serviceInvoiceTracking':tracking,
    '@/lib/googleSheets':{getSheetsClient:async()=>sheets,getDatabaseSpreadsheetId:async()=>'fixture',getDriveUploadClient:async()=>drive},
    '@/lib/serviceInvoiceFilters':filters,
    '@/lib/companySheets':{getCompanies:async()=>[]},
    '@/lib/userSheets':{getUsers:async()=>[]},
    '@/lib/documentHandoverSheets':{getDocumentHandovers:async()=>[]},
  });
  await storage.updateServiceInvoicePayment('1001','partial','admin');
  let metadata=JSON.parse(row[19]);assert.equal(metadata.paymentStatus,'partial');assert.equal(metadata.custom,'preserve');assert.deepEqual(metadata.fulfillmentIds,['f1']);assert.equal(metadata.paymentHistory[0].changedBy,'admin');assert.equal(metadata.paymentHistory[0].previousStatus,'unpaid');
  const before=writes.length;
  await assert.rejects(storage.cancelAndCreateCorrectedServiceInvoice('1001','admin','Correction'),/Resolve recorded payments/);
  await assert.rejects(storage.updateServiceInvoice('1001',{status:'void',statusReason:'Error'},'admin'),/Resolve recorded payments/);
  await assert.rejects(storage.deleteServiceInvoice('1001'),/Resolve recorded payments/);
  assert.equal(writes.length,before);
  await assert.rejects(storage.updateServiceInvoicePayment('1001','invalid','admin'),/Invalid payment/);
  await storage.updateServiceInvoicePayment('1001','unpaid','admin');
  await assert.rejects(storage.cancelAndCreateCorrectedServiceInvoice('1001','admin','  '),/reason is required/);
  await assert.rejects(storage.updateServiceInvoice('1001',{status:'void'},'admin'),/reason is required/);
  await storage.recordServiceInvoiceScan('1001','https://drive.google.com/file/d/newscan/view','uploader');
  metadata=JSON.parse(row[19]);assert.equal(metadata.scannedBy,'uploader');assert.equal(metadata.paymentStatus,'unpaid');assert.equal(metadata.custom,'preserve');assert.equal(metadata.status,'COMPLETED');
  const result=await storage.updateServiceInvoice('1001',{status:'void',statusReason:' Wrong paper number '},'admin');
  assert.equal(result.status,'void');metadata=JSON.parse(row[19]);assert.equal(metadata.statusReason,'Wrong paper number');assert.equal(metadata.statusHistory[0].changedBy,'admin');assert.equal(metadata.scannedFileLink,'https://drive.google.com/file/d/newscan/view');
  row[8]='draft';await assert.rejects(storage.updateServiceInvoicePayment('1001','full','admin'),/active invoices/);
  row[8]='paid';row[19]='{}';await storage.updateServiceInvoicePayment('1001','partial','admin');assert.equal(row[8],'created');assert.equal(JSON.parse(row[19]).paymentHistory[0].previousStatus,'full');
  row[8]='created'; row[19]=JSON.stringify({paymentStatus:'unpaid',manualCategories:['Parts'],scannedFileLink:'https://drive.google.com/file/d/newscan/view'});
  const draft=row.slice(); draft[0]='DRAFT-2';draft[8]='draft';draft[19]=JSON.stringify({replacesInvoiceNo:'1001'});
  fixtureRows=[row,draft];
  assert.equal(await storage.cancelAndCreateCorrectedServiceInvoice('1001','admin','Correct paper number'),'DRAFT-2');
  metadata=JSON.parse(row[19]);assert.equal(metadata.statusReason,'Correct paper number');assert.equal(metadata.statusHistory[0].status,'cancelled');assert.equal(metadata.scannedFileLink,'https://drive.google.com/file/d/newscan/view');
  const base=row.slice();base[8]='paid';base[19]='';
  const scanned=base.slice();scanned[0]='1002';scanned[9]='https://drive.google.com/file/d/scan/view';
  const generated=base.slice();generated[0]='1003';generated[9]='https://drive.google.com/file/d/generated/view';
  const inaccessible=base.slice();inaccessible[0]='1004';inaccessible[9]='https://drive.google.com/file/d/inaccessible/view';
  fixtureRows=[scanned,generated,inaccessible];
  const list=await storage.getServiceInvoices();
  assert.equal(list.find(item=>item.invoiceNo==='1002').scannedStatus,'scanned');
  assert.equal(list.find(item=>item.invoiceNo==='1003').scannedStatus,'not_scanned');
  assert.equal(list.find(item=>item.invoiceNo==='1004').scanVerificationPending,true);
  assert(list.every(item=>item.status==='created'&&item.paymentStatus==='full'));
  const reads=filesRead;await storage.regenerateStoredServiceInvoicePdfsForDr(1);assert.equal(filesRead,reads);
  let session=new Response(null,{status:401});let paymentCalls=0;
  const route=load('src/app/api/service-invoices/[invoiceNo]/route.ts',{
    '@/lib/auth/session':{requireAuthenticatedSession:async()=>session,isAdminUser:user=>user.admin},
    '@/lib/serviceInvoiceTracking':tracking,
    '@/lib/serviceInvoiceSheets':{updateServiceInvoicePayment:async(no,value,user)=>{tracking.validatePaymentStatus(value);assert.equal(user,'admin');paymentCalls++;}},
  });
  const context={params:Promise.resolve({invoiceNo:'1001'})};
  const request=body=>new Request('http://test',{method:'PATCH',body:JSON.stringify(body)});
  assert.equal((await route.PATCH(request({paymentStatus:'partial'}),context)).status,401);
  session={userId:'staff',admin:false};assert.equal((await route.PATCH(request({paymentStatus:'partial'}),context)).status,403);assert.equal(paymentCalls,0);
  session={userId:'admin',admin:true};assert.equal((await route.PATCH(request({paymentStatus:'partial'}),context)).status,200);assert.equal(paymentCalls,1);
  assert.equal((await route.PATCH(request({paymentStatus:'bad'}),context)).status,400);
  assert.equal((await route.PUT(request({paymentStatus:'unpaid'}),context)).status,400);
  const disabledPdf=load('src/app/api/service-invoices/save-pdf/route.ts',{'@/lib/auth/session':{requireAuthenticatedSession:async()=>session}});
  assert.equal((await disabledPdf.POST()).status,410);
  // Upload persistence uses the signed actor; the service must send the invoice number.
  let scanSaved, trackerStep, uploadedName;
  const upload=load('src/app/api/service-invoices/upload-scanned/route.ts',{
    '@/lib/auth/session':{requireAuthenticatedSession:async()=>session},
    '@/lib/googleSheets':{getSheetsClient:async()=>sheets,getDatabaseSpreadsheetId:async()=>'fixture',getDriveUploadClient:async()=>({files:{create:async({requestBody})=>{uploadedName=requestBody.name;return {data:{id:'newscan'}};}},permissions:{create:async()=>{}}})},
    '@/lib/scanUploadAccess':{canUploadScans:async()=>true,SCAN_UPLOAD_FORBIDDEN_MESSAGE:'no'},
    '@/lib/serviceInvoiceFilters':filters,
    '@/lib/invoiceCategoryLookup':{readInvoiceCategoryLookup:(links)=>lookup(links)},
    '@/lib/scannedCopyFileName':load('src/lib/scannedCopyFileName.ts'),
    '@/lib/scannedCopyDrive':{scanCustomerName:async(id)=>id,trashReplacedScan:async()=>undefined,trashLeftoverScans:async()=>undefined,SERVICE_INVOICE_SCAN_KEY:'serviceInvoiceScan',noDateWarning:(label)=>`no date ${label}`},
    '@/lib/serviceInvoiceSheets':{recordServiceInvoiceScan:async(no,link,actor)=>{scanSaved={no,link,actor};}},
    '@/lib/documentHandoverSheets':{trackerWarningAfterScan:async(input)=>{trackerStep=input;return undefined;}},
    '@/lib/companySheets':{getCompanies:async()=>[]},
  });
  const form=new FormData();form.append('invoiceNo','1002');form.append('file',new File(['PDF fixture'],'scan.pdf',{type:'application/pdf'}));
  assert.equal((await upload.POST(new Request('http://test',{method:'POST',body:form}))).status,200);
  assert.deepEqual(scanSaved,{no:'1002',link:'https://drive.google.com/file/d/newscan/view',actor:'admin'});
  assert.match(uploadedName,/^SR-1002 \(\d{2}-\d{2}-\d{4}\)\.pdf$/);
  // The saved scan then returns its Document Tracker entry as the uploader.
  assert.equal(trackerStep.documentType,'service_invoice');assert.equal(trackerStep.documentNumber,'1002');assert.equal(trackerStep.actor,session);
  let posted;
  const service=load('src/lib/services/service-invoice.service.ts',{axios:{post:async(_url,data)=>{posted=data;return {data:{fileLink:'scan'}};}}}).default;
  await service.uploadScanned('1002',new File(['PDF fixture'],'scan.pdf',{type:'application/pdf'}));
  assert.equal(posted.get('invoiceNo'),'1002');
  // Contract and manual PMS need no Sales Order or DR reads.
  lookup=async()=>{throw new Error('lookup not needed');};
  const uploadAs=async({contractId='',drNumber='',metadata={},lines=[]})=>{
    invoiceRowFixture=Array(21).fill('');
    Object.assign(invoiceRowFixture,{0:'1002',1:'2026-10-10',2:'c1',10:contractId,11:drNumber,19:JSON.stringify(metadata)});
    itemFixture=lines.map(line=>['1002',line]);
    itemFixture.push(['9999','PMS FOR THE MONTH OF JANUARY 2020']);
    const body=new FormData();body.append('invoiceNo','1002');body.append('file',new File(['PDF'],'scan.pdf',{type:'application/pdf'}));
    return (await upload.POST(new Request('http://test',{method:'POST',body}))).json();
  };
  await uploadAs({contractId:'CON-1',lines:['PMS FOR THE MONTH OF SEPTEMBER 2026']});
  assert.equal(uploadedName,'SR-1002-c1 (PMS SEP 2026) (10-10-2026).pdf');
  await uploadAs({metadata:{manualCategories:['PMS']}});
  assert.equal(uploadedName,'SR-1002-c1 (PMS OCT 2026) (10-10-2026).pdf');
  lookup=async(links)=>{assert.equal(links,true);return {categories:new Map([['so1','Parts / PMS']]),deliveryLinks:new Map([[5,'so1']])};};
  await uploadAs({drNumber:'5'});
  assert.equal(uploadedName,'SR-1002-c1 (PMS OCT 2026) (10-10-2026).pdf');
  lookup=async()=>{throw new Error('Sheets quota');};
  const degraded=await uploadAs({drNumber:'5'});
  assert.equal(uploadedName,'SR-1002-c1 (10-10-2026).pdf');
  assert.equal(degraded.success,true);assert.match(degraded.statusWarning,/PMS tag/);
  // A scan that reached Drive but was never saved on the invoice goes to the trash with the next upload.
  const stored=[]; let clock=0; let saveFails=true;
  const fakeDrive={
    files:{
      create:async({requestBody})=>{const file={id:'f'+(++clock),name:requestBody.name,appProperties:requestBody.appProperties,createdTime:'2026-12-14T0'+clock+':00:00.000Z',trashed:false};stored.push(file);return {data:{id:file.id,createdTime:file.createdTime}};},
      list:async({q})=>{const [,key,value]=/key='([^']+)' and value='([^']+)'/.exec(q);return {data:{files:stored.filter(file=>!file.trashed&&file.appProperties?.[key]===value)}};},
      get:async({fileId})=>({data:stored.find(file=>file.id===fileId)}),
      update:async({fileId,requestBody})=>{Object.assign(stored.find(file=>file.id===fileId),requestBody);return {data:{}};},
    },
    permissions:{create:async()=>{}},
  };
  const retryRoute=load('src/app/api/service-invoices/upload-scanned/route.ts',{
    '@/lib/auth/session':{requireAuthenticatedSession:async()=>session},
    '@/lib/googleSheets':{getSheetsClient:async()=>sheets,getDatabaseSpreadsheetId:async()=>'fixture',getDriveUploadClient:async()=>fakeDrive},
    '@/lib/scanUploadAccess':{canUploadScans:async()=>true,SCAN_UPLOAD_FORBIDDEN_MESSAGE:'no'},
    '@/lib/serviceInvoiceFilters':filters,
    '@/lib/invoiceCategoryLookup':{readInvoiceCategoryLookup:async()=>({categories:new Map(),deliveryLinks:new Map()})},
    '@/lib/scannedCopyFileName':load('src/lib/scannedCopyFileName.ts'),
    '@/lib/scannedCopyDrive':load('src/lib/scannedCopyDrive.ts',{'@/lib/companySheets':{getCompanies:async()=>[]},'@/lib/scannedCopyFileName':load('src/lib/scannedCopyFileName.ts')}),
    '@/lib/serviceInvoiceSheets':{recordServiceInvoiceScan:async()=>{if(saveFails)throw new Error('Sheets quota');}},
    '@/lib/documentHandoverSheets':{trackerWarningAfterScan:async()=>undefined},
  });
  const send=()=>{const body=new FormData();body.append('invoiceNo','1002');body.append('file',new File(['PDF'],'scan.pdf',{type:'application/pdf'}));return retryRoute.POST(new Request('http://test',{method:'POST',body}));};
  invoiceRowFixture=Array(21).fill(''); Object.assign(invoiceRowFixture,{0:'1002',1:'2026-10-10',2:'c1'}); itemFixture=undefined;
  stored.push({id:'hand',name:'SR-1002-BY HAND.pdf',createdTime:'2026-01-01T00:00:00.000Z',trashed:false});
  stored.push({id:'other',name:'another invoice',appProperties:{serviceInvoiceScan:'9999'},createdTime:'2026-01-01T00:00:00.000Z',trashed:false});
  assert.equal((await send()).status,500);
  saveFails=false;
  assert.equal((await send()).status,200);
  assert.deepEqual(stored.map(file=>[file.id,file.trashed]),[['hand',false],['other',false],['f1',true],['f2',false]]);
  // A newer file, from an upload running at the same moment, is left alone.
  stored.push({id:'newer',name:'concurrent',appProperties:{serviceInvoiceScan:'1002'},createdTime:'2027-01-01T00:00:00.000Z',trashed:false});
  assert.equal((await send()).status,200);
  assert.equal(stored.find(file=>file.id==='newer').trashed,false);
  assert.equal(stored.find(file=>file.id==='f2').trashed,true);
  const report=summary.buildServiceInvoiceSummaryReport([{...combo,invoiceNo:'1001',companyName:'Acme',createdAt:'2026-10-02T00:00:00Z',items:[{quantity:2,unitPrice:100}]}],'all');
  assert.equal(report.paymentTotals.partial.amount,200);assert.equal(report.scannedTotals.scanned.count,1);assert.equal(report.categories[0].category,'Parts / Consumables');
  console.log('PASS tracking history, legacy Paid/scans, category combinations, admin payment gate, paid cancellation/void/delete protection, reasons, preserved scan evidence and report totals');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
