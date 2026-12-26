'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{Client}=require('pg'),E=require('./environment.cjs');
test('native copper receipt, preparation, sampling, weighing and formal outbound',async()=>{
 const separateFixture=process.env.WMS_COPPER_SEPARATE_FIXTURE==='1';
 const database=separateFixture?await E.database():null;
 let f=database?null:E.fixture(),app;const steps=[];
 const c=database?.client||new Client(E.options(f.database));if(!database)await c.connect();
 try{
 if(database){
  await require('../../scripts/production-db.cjs').migrate(c,{apply:true,appPassword:process.env.WMS_TEST_APP_PASSWORD,environment:'test'});
  f=await E.seed(c,database.name);
  const reference=f.customers.CU_CATHODE,creator=f.accounts.find(account=>account.role==='admin');
  await c.query(`INSERT INTO export_licenses (product_code,project_id,customer_id,cu_contract_id,
   applied_on,proforma_no,license_no,quantity,unit_basis,unit,currency,valid_from,valid_until,state,created_by)
   VALUES('CU_CATHODE',$1,$2,$3,current_date-1,'SYNTH-REFERENCE','SYNTH-REFERENCE',100,'PHYSICAL_MT','MT','USD',
    current_date-1,current_date+365,'ISSUED',$4)`,[f.project,reference.id,reference.contract,creator.id]);
 }
 for(const [role,permissions]of [['production_operator',['receipt:write','receipt:read']],['sales_manager',['plan:write']],['logistics_field_operator',['load:write','load:execute','allocation:write','allocation:read']]])for(const p of permissions)await c.query('INSERT INTO role_permissions VALUES($1,$2) ON CONFLICT DO NOTHING',[role,p]);
 app=await require('../../server/app.cjs').build({config:f.appCfg});const sessions={};let ip=1;
 const signIn=async account=>{
  const response=await app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'127.95.0.'+(ip++),
   headers:{origin:f.appCfg.origin},payload:{username:account.username,password:account.password}});
  assert.equal(response.statusCode,200,'Sign in as '+account.role);
  sessions[account.role]={origin:f.appCfg.origin,cookie:response.cookies.map(cookie=>cookie.name+'='+cookie.value).join('; '),
   'x-csrf-token':response.json().csrfToken};
 };
 for(const account of f.accounts)await signIn(account);
 const request=(url,role='admin',body,key=crypto.randomUUID())=>app.inject({method:body?'POST':'GET',url:'/api/v1'+url,headers:{...sessions[role],'x-product-code':'CU_CATHODE','idempotency-key':key},...(body?{payload:body}:{})});
 const api=async(url,role='admin',body,expected=200)=>{const r=await request(url,role,body);assert.equal(r.statusCode,expected,url+' '+r.body.slice(0,250));return r.json();};
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),seq=String(Date.now()),customer=f.customers.CU_CATHODE;
 const contract=await api('/contracts','admin',{project_id:f.project,customer_id:customer.id,contract_no:'RC3-CU-'+seq,effective_date:today,end_date:'2099-12-31',active:true});
 assert.equal((await api('/contracts/'+contract.id)).validity,'VALID');
 const managerPlan=await api('/plans','sales_manager',{project_id:f.project,customer_id:customer.id,contract_id:contract.id,target_weight:'20',quantity_tolerance:'5',preparation_month:today.slice(0,7),remark:'Synthetic manager submission'});
 const managerApproval=await api('/sales-workflow/plans/'+managerPlan.id);
 const ownSalesReview=await api('/sales-workflow/plans/'+managerPlan.id+'/review','sales_manager',{version:managerApproval.approval_version,decision:'APPROVED'});assert.equal(ownSalesReview.approval_state,'COMMERCE_PENDING');
 await api('/sales-workflow/plans/'+managerPlan.id+'/review','sales_manager',{version:ownSalesReview.approval_version,decision:'APPROVED'},403);
 const plan=await api('/plans','sales_operator',{project_id:f.project,customer_id:customer.id,contract_id:contract.id,target_weight:'100',quantity_tolerance:'5',preparation_month:today.slice(0,7),remark:'Synthetic rc2 copper'});
 for(const role of ['sales_manager','commerce_manager']){const p=await api('/sales-workflow/plans/'+plan.id);await api('/sales-workflow/plans/'+plan.id+'/review',role,{version:p.approval_version,decision:'APPROVED'});}steps.push('sales plan two independent approvals');
 const P=require('./preparation-fixture.cjs'),cu='CU_CATHODE',planApi=(role,product,url,body)=>api(url,role,body);
 const primary=E.receiptBundle(today,seq),secondary=E.receiptBundle(today,seq,1),number=primary.bundle_no,otherNumber=secondary.bundle_no;
 const lines=[primary,secondary].map(bundle=>({...bundle,sheets_per_bundle:48,inbound_at:new Date().toISOString()}));
 let receipt=await api('/receipts','production_operator',{project_id:f.project,lines});
 await api('/receipts','production_operator',{project_id:f.project,lines:[{bundle_no:number,sheets_per_bundle:48,production_date:today,inbound_at:new Date().toISOString()}]},409);
 receipt=await api('/receipts/'+receipt.id+'/submit','production_operator',{version:receipt.version});await api('/receipts/'+receipt.id+'/confirm','production_manager',{version:receipt.version});const {rows:received}=await c.query('SELECT id,bundle_no FROM bundles WHERE receipt_id=$1',[receipt.id]);
 const bundle=received.find(b=>b.bundle_no===number),other=received.find(b=>b.bundle_no===otherNumber);assert(bundle&&other);assert.equal((await api('/bundles/'+encodeURIComponent(number))).physical_status,'IN_STOCK');steps.push('new contract, scoped stock lookup, unique bundle and independent receipt review');
 await c.query("UPDATE stock_map_source SET status='VERIFIED',source_sha256=$1,source_name='Synthetic CI geometry',notes='Synthetic test geometry only'",[crypto.createHash('sha256').update('RC2-SYNTHETIC-MAP').digest('hex')]);await c.query("UPDATE stock_map_cells SET x=0,y=0,width=100,height=100 WHERE code IN('P1-01','P5')");const location=(await c.query("SELECT * FROM locations WHERE project_id=$1 AND code='P1-01'",[f.project])).rows[0]||await api('/masters/locations','admin',{project_id:f.project,warehouse_id:f.warehouse,code:'P1-01',active:true});
 await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code='P1-01' WHERE id=$1",[location.id]);const suggestion=await api('/v261/lots/suggestion','logistics_field_operator');assert.match(suggestion.lot_no,/^RMM-CU-\d{4}-\d{2,}$/);const serial=Math.max(100,Number(suggestion.lot_no.split('-').at(-1)));const approvedWork=await P.approved(planApi,cu,plan.id,suggestion.lot_no.replace(/-[0-9]+$/,'-'+serial));assert((await api('/v261/lots/suggestion','logistics_field_operator')).lot_no.endsWith('-'+(serial+1)));
 let lot=await api('/v261/lots','logistics_field_operator',{preparation_plan_id:approvedWork.id,planned_location_id:location.id,items:[{bundle_id:bundle.id,sample_required:true},{bundle_id:other.id,sample_required:false}]});
 assert.equal(lot.lot_no,approvedWork.batch_no);
 const blockedWork=await P.approved(planApi,cu,plan.id,P.batch(cu,88));
 const occupied=await request('/v261/lots','logistics_field_operator',{preparation_plan_id:blockedWork.id,planned_location_id:location.id,items:[{bundle_id:other.id,sample_required:false}]});
 assert.equal(occupied.statusCode,409,occupied.body);
 assert.equal((await c.query('SELECT count(*)::int n FROM lot_location_claims WHERE location_id=$1 AND released_at IS NULL',[location.id])).rows[0].n,1);
 lot=await api('/v261/lots/'+lot.id,'logistics_field_operator');
 const samplePath='/v261/lots/'+lot.id+'/items/'+bundle.id+'/sample-stage';
 assert.equal(lot.items.find(item=>item.id===bundle.id).sample_stage,'WAITING');
 for(const stage of ['IN_PROGRESS','RETURNED']){
  await api(samplePath,'logistics_field_operator',{version:lot.version,stage,...(stage==='RETURNED'?{repacked:true}:{})});
  lot=await api('/v261/lots/'+lot.id,'logistics_field_operator');
  assert.equal(lot.items.find(item=>item.id===bundle.id).sample_stage,stage);
 }
 lot=(await api('/v262/lots/'+lot.id+'/weigh','logistics_field_operator',{version:lot.version,items:lot.items.map(b=>({bundle_id:b.id,item_version:b.item_version,gross_weight:'2.0350',seal_no:'RC2-CU-'+seq+'-'+b.id.slice(0,8)}))})).lot;
 assert.equal((await c.query('SELECT (net_weight=2.0325::numeric) v FROM bundles WHERE id=$1',[bundle.id])).rows[0].v,true);
 const inventory=await api('/inventory?'+new URLSearchParams({business_status:'备货作业中',search:number}));
 assert.equal(inventory.items.length,1);assert.equal(inventory.items[0].business_status,'备货作业中');
 const overviewUrl='/v34/overview?'+new URLSearchParams({project_id:f.project,from:today,to:today});
 const earlier=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
 const prior=await api('/v34/overview?'+new URLSearchParams({project_id:f.project,from:earlier,to:earlier}));
 assert.equal(prior.window.history_unavailable,true);assert.equal(prior.chart_trend.rows[0].period,earlier);
 assert.equal(prior.chart_trend.rows[0].stock_units,null);
 assert.equal(prior.chart_trend.rows[0].stock_unprepared_bundles,null);
 assert.equal(prior.chart_trend.rows[0].stock_prepared_net_mt,null);
 const workingOverview=await api(overviewUrl);
 assert.equal(workingOverview.metrics.preparing.bundles,2);
 assert.equal(workingOverview.metrics.preparing.batches,1);
 assert.equal(workingOverview.chart_trend.rows[0].stock_units,workingOverview.metrics.physical.bundles);
 assert.equal(workingOverview.chart_trend.rows[0].stock_unprepared_bundles,2);
 assert.equal(Number(workingOverview.chart_trend.rows[0].stock_prepared_net_mt),0);
 assert.equal(workingOverview.chart_trend.rows[0].inbound_units,2);
 assert.equal(workingOverview.analysis.states.find(s=>s.key==='preparing').quantity,2);
 assert.equal(workingOverview.chart_trend.rows[0].inbound_bundles,2);
 const mapQuery=new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse,preparation_batch:approvedWork.batch_no,bundle_no:number});
 const choices='/loading-plans/unified/lots?sales_plan_id='+plan.id;
 assert(!(await api(choices)).items.some(x=>x.id===lot.id),'Work in progress cannot be selected');
 const map=await api('/stock-map?'+mapQuery);assert.equal(map.summary.bundle_count,1);
 const productionArea=map.locations.find(x=>x.map_usage==='TEMPORARY');assert(productionArea);
 const productionInventory=await api('/inventory?'+new URLSearchParams({location:'新生产捆包堆存区',search:otherNumber}));
 assert.equal(productionInventory.items[0].id,otherNumber);
 assert.equal(map.summary.net_weight,null);
 assert.equal((await c.query('SELECT weight,gross_weight FROM inventory_view WHERE uuid=$1',[bundle.id])).rows[0].weight,null);
 lot=await api('/v261/lots/'+lot.id+'/submit','logistics_field_operator',{version:lot.version});
 assert(!(await api(choices)).items.some(x=>x.id===lot.id),'Pending completion review cannot be selected');
 const pendingOverview=await api(overviewUrl);
 assert.equal(pendingOverview.metrics.preparing.bundles,2);
 assert.equal(pendingOverview.metrics.prepared_pending_outbound.bundles,0);
 assert.equal(pendingOverview.customers.find(row=>row.customer_id===plan.customer_id)?.prepared_bundles,0);
 const lotTask=(await api('/v34/todos','site_supervisor')).items.find(row=>row.kind==='LOT_REVIEW'&&row.id===lot.id);
 assert.equal(lotTask.business_batch_no,approvedWork.batch_no);
 assert.equal(lotTask.href,'/preparation/'+lot.id);
 assert.equal((await api('/stock-map?'+mapQuery)).summary.net_weight,null);
 await api('/v261/lots/'+lot.id+'/approve','site_supervisor',{version:lot.version,all_weighed_and_stored:true});
 assert.equal((await api(choices)).items.find(x=>x.id===lot.id)?.bundle_count,2);
 assert.equal(Number((await api('/stock-map?'+mapQuery)).summary.net_weight),2.0325);
 const approvedOverview=await api(overviewUrl);
 assert.equal(approvedOverview.metrics.prepared_pending_outbound.batches,1);
 assert.equal(approvedOverview.metrics.prepared_pending_outbound.bundles,2);
 assert.equal(approvedOverview.metrics.preparing.bundles,0);
 assert.equal(approvedOverview.chart_trend.rows[0].stock_unprepared_bundles,0);
 assert.equal(Number(approvedOverview.chart_trend.rows[0].stock_prepared_net_mt),4.065);
 assert.equal(Number(approvedOverview.chart_trend.rows[0].inbound_net_weight),4.065);
 const detail=await api('/stock-map/locations/'+location.id+'?'+mapQuery);assert.equal(detail.items[0].id,number);steps.push('native sampling, repacking, location assignment and gross minus 2.5kg');
 const workbook=new(require('exceljs').Workbook)();
 const dispatchSheet=workbook.addWorksheet('Dispatch'),plate='RC3-CU-'+seq;
 dispatchSheet.addRows([['Horse','Trailer','Capacity','Transporter','Destination'],
  [plate,'RC3-TRAILER',30,'Synthetic Carrier',''],['ALT-'+seq,'RC3-ALT',30,'Synthetic Carrier','Synthetic Depot']]);
 const dispatchPath='/plans/'+plan.id+'/dispatch',shipment_month=today.slice(0,7);
 const dispatchBody={file_name:'synthetic-rc3.xlsx',file_base64:Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64')};
 const wrongMonth=await request(dispatchPath+'/import-preview','admin',{...dispatchBody,shipment_month:'2000-01'});
 assert.equal(wrongMonth.statusCode,409);
 const preview=await api(dispatchPath+'/import-preview','admin',dispatchBody);
 assert.equal(preview.items.length,2);
 const imported=await api(dispatchPath,'admin',{...dispatchBody,preview_sha256:preview.file_sha256});
 assert.equal(imported.added_count,2);
 const {vehicles}=await api(dispatchPath+'?shipment_month='+shipment_month);
 const arrivals=[],arrivalVehicles=[vehicles.find(v=>v.truck_no===plate),vehicles.find(v=>v.truck_no==='ALT-'+seq)];
 const arrivalBody={arrived_at:new Date().toISOString(),trailer_one:'RC3-TRAILER-'+seq,trailer_two:'N/A',driver_name:'Synthetic Driver '+seq,passport_no:'Synthetic Passport '+seq,transporter:'Synthetic Transport'};
 for(const [i,vehicle] of arrivalVehicles.entries()){
  assert.equal(Number(vehicle.capacity_tonnes),30);
  const url='/loading-plans/arrivals/'+vehicle.id;
  if(i){
   const conflict=await api(url,'admin',{...arrivalBody,trailer_one:'RC3-ALT',trailer_two:arrivalBody.trailer_one.toLowerCase().replaceAll('-',' ')},409);
   assert(conflict.error.includes(plate));
   assert(conflict.error.includes('Synthetic CU-AUDIT'));
  }
  const body=i?{...arrivalBody,trailer_one:'RC3-ALT-'+seq,driver_name:'Alternate Driver '+seq,passport_no:'Alternate Passport '+seq}:{...arrivalBody,container_no:'DEMO-CONTAINER-'+seq};
  arrivals.push(await api(url,'admin',body));
 }
 const books='/export-permits/record-books',newBook=(kind,value,fields={})=>api(books,'sales_operator',{contract_id:contract.id,kind,value,...fields});
 const bank=await newBook('issuing_bank','Synthetic issuing bank 1'),otherBank=await newBook('issuing_bank','Synthetic issuing bank 2');
 const account=await newBook('issuing_bank_account','SYNTH-ACCT-001',{bank_id:bank.id,account_name:'Synthetic local holder',swift_code:'tst1cd01'});
 const offshoreBank=await newBook('offshore_bank','Synthetic offshore bank');
 const offshoreAccount=await newBook('offshore_bank_account','SYNTH-OFFSHORE-002',{
  bank_id:offshoreBank.id,account_name:'Synthetic offshore holder',swift_code:'TST2GB2L123'});
 await api(books,'sales_operator',{contract_id:contract.id,kind:'issuing_bank_account',value:'SYNTH-ACCT-001',bank_id:bank.id},409);
 await api(books,'sales_operator',{contract_id:contract.id,kind:'offshore_bank_account',value:'SYNTH-BAD',bank_id:bank.id},400);
 assert((await api(books+'?contract_id='+customer.contract,'sales_operator')).items.some(row=>row.id===account.id&&row.bank_id===bank.id));
 await api(books+'?contract_id='+f.customers.CO_HYDROXIDE.contract,'customer_admin',undefined,404);
 await api(books+'?contract_id='+contract.id,'limited_viewer',undefined,403);
 const emptyOptions=await api('/export-permits/options?sales_plan_id='+plan.id);
 // The integration fixture already has an active copper permit on another contract.
 assert.equal(emptyOptions.unavailable_reason,'CONTRACT_MISMATCH');
 const permit=await api('/export-permits','sales_operator',{contract_id:contract.id,applied_on:today,proforma_no:'RMM-2609-CU-MECR-7500',quantity:'7500',unit_basis:'PHYSICAL_MT',unit:'MT',currency:'USD',unit_price:'1234.567891',price_unit:'USD/MT'});
 const permitPath='/export-permits/'+permit.id,licenseAction=async(action,payload)=>{
  const current=await api(permitPath),pending=await api(permitPath+'/actions','sales_operator',{action,payload,version:current.version,reason:'Synthetic licence acceptance'});
  await api(permitPath+'/actions/'+pending.id,'sales_operator',{decision:'APPROVED',note:'Unauthorized self approval'},403);
  return api(permitPath+'/actions/'+pending.id,'sales_manager',{decision:'APPROVED',note:'Synthetic independent review'});
 };
 await licenseAction('ISSUE',{license_no:'RC3-LICENSE',valid_from:today,valid_until:'2099-12-30'});
 const {version}=await api(permitPath);
 await api(permitPath+'/actions','sales_operator',{action:'AMEND',version,reason:'Synthetic wrong bank',payload:{processing_records:{issuing_bank:otherBank.id,issuing_bank_account:account.id}}},400);
 const amended=await licenseAction('AMEND',{processing_records:{issuing_bank:bank.id,issuing_bank_account:account.id,
  offshore_bank:offshoreBank.id,offshore_bank_account:offshoreAccount.id}});
 assert.equal(amended.issuing_bank_account,'SYNTH-ACCT-001');
 assert.equal(amended.issuing_bank_swift,'TST1CD01');
 assert.equal(amended.offshore_bank_swift,'TST2GB2L123');
 assert.equal(amended.history[0].processing_changes.issuing_bank_account,'SYNTH-ACCT-001');
 const updatedBook=await app.inject({method:'PATCH',url:'/api/v1'+books+'/'+account.id,
  headers:{...sessions.sales_operator,'x-product-code':'CU_CATHODE','idempotency-key':crypto.randomUUID()},
  payload:{project_id:f.project,version:account.version,value:account.value,account_name:'Book changed after approval',swift_code:'TST1CD02'}});
 assert.equal(updatedBook.statusCode,200,updatedBook.body);
 assert.equal((await c.query("SELECT count(*)::int n FROM audit_logs WHERE action LIKE 'export_license%' AND (after_data::text LIKE '%SYNTH-ACCT-001%' OR before_data::text LIKE '%SYNTH-ACCT-001%')")).rows[0].n,0);

 const expired=await api('/export-permits','sales_operator',{contract_id:contract.id,applied_on:'2020-01-01',proforma_no:'SYNTH-EXPIRED-'+seq,quantity:'1',unit_basis:'PHYSICAL_MT',unit:'MT',currency:'USD'});
 const expiredPath='/export-permits/'+expired.id;
 const expiredIssue=await api(expiredPath+'/actions','sales_manager',{action:'ISSUE',payload:{license_no:'SYNTH-EXPIRED-'+seq,valid_from:'2020-01-01',valid_until:'2020-12-31'},version:expired.version,reason:'Synthetic expired licence'});
 assert.equal((await api(expiredPath+'/actions/'+expiredIssue.id,'sales_manager',{decision:'APPROVED',note:'Synthetic historical verification'})).status,'EXPIRED');
 assert((await api('/export-permits?status=EXPIRED')).items.some(x=>x.id===expired.id));
 await api('/export-permits','sales_operator',{contract_id:contract.id,applied_on:today,proforma_no:permit.proforma_no.toLowerCase(),quantity:'1',unit_basis:'PHYSICAL_MT',unit:'MT',currency:'USD'},409);
 await api(permitPath,'production_operator',undefined,403);
 await api('/export-permits','limited_viewer',undefined,403);
 const content=Buffer.from('%PDF-1.7\n% Synthetic archived attachment\n%%EOF\n');
 const digest=crypto.createHash('sha256').update(content).digest('hex');
 const {rows:[archivedAttachment]}=await c.query(
  "INSERT INTO export_license_attachments(license_id,category,filename,mime,content,sha256,created_by) VALUES($1,'PROFORMA','Synthetic proforma.pdf','application/pdf',$2,$3,$4) RETURNING id",
  [permit.id,content,digest,f.accounts.find(a=>a.role==='admin').id]);
 assert.equal((await api(permitPath)).attachments,undefined);
 assert.equal((await request(permitPath+'/attachments','sales_operator',{category:'PROFORMA',filename:'New.pdf',base64:content.toString('base64')})).statusCode,404);
 assert.equal((await request(permitPath+'/attachments/'+archivedAttachment.id,'sales_operator')).statusCode,404);
 assert.deepEqual((await c.query('SELECT content FROM export_license_attachments WHERE id=$1',[archivedAttachment.id])).rows[0].content,content);
 const planBody={sales_plan_id:plan.id,arrival_id:arrivals[0].id,license_id:permit.id,transporter:'Synthetic Transport',destination:'Synthetic Destination',planned_load_date:today,allocation_ids:[lot.id]};
 const blocked=await request('/loading-plans/unified','admin',planBody);
 assert.equal(blocked.statusCode,409,blocked.body);
 assert.match(blocked.body,/派车资料不全/);
 for(const legacy of ['/loading-plans','/loading-plan-documents'])
  await api(legacy,'admin',planBody,409);
 const customerBook='/customers/'+customer.id+'/transport-book';
 for(const field of ['transporter','destination'])
  await api(customerBook,'admin',{field,value:'Retired transport record'},400);
 const legacyBook=await api(customerBook,'admin',{field:'export_license_no',value:'SYNTH-OTHER-LICENSE'});
 assert((await api(customerBook)).items.some(row=>row.id===legacyBook.id));
 const corrected=new(require('exceljs').Workbook)();
 corrected.addWorksheet('Dispatch').addRows([['Horse','Transporter','Destination'],
  [plate.toLowerCase().replaceAll('-',' '),'Do not overwrite saved carrier','Synthetic Depot']]);
 const correctedFile={file_name:'synthetic-updated-dispatch.xlsx',
  file_base64:Buffer.from(await corrected.xlsx.writeBuffer()).toString('base64')};
 const correctedPreview=await api(dispatchPath+'/import-preview','admin',correctedFile);
 assert.deepEqual(correctedPreview.items.map(row=>row.action),['FILL_TRANSPORT']);
 const backfill=await api(dispatchPath,'admin',{...correctedFile,preview_sha256:correctedPreview.file_sha256});
 assert.deepEqual([backfill.added_count,backfill.transport_filled_count],[0,1]);
 const refreshed=(await api(dispatchPath)).vehicles.find(row=>row.id===arrivalVehicles[0].id);
 assert.equal(refreshed.transporter,'Synthetic Carrier');
 assert.equal(refreshed.destination,'Synthetic Depot');
 steps.push('dispatch route verification, standard Excel backfill and licence record book');
 await api('/loading-plans/unified','admin',{...planBody,license_id:expired.id},409);
 const sameDay=await api('/export-permits','sales_operator',{contract_id:contract.id,applied_on:today,proforma_no:'SYNTH-SAME-DAY-'+seq,quantity:'25',unit_basis:'PHYSICAL_MT',unit:'MT',currency:'USD'});
 const dayPath='/export-permits/'+sameDay.id,issue=await api(dayPath+'/actions','sales_operator',{version:sameDay.version,action:'ISSUE',reason:'Synthetic expiry boundary',payload:{license_no:'SYNTH-DAY-'+seq,valid_from:today,valid_until:today}});
 const issuedSameDay=await api(dayPath+'/actions/'+issue.id,'sales_manager',{decision:'APPROVED',note:'Synthetic review'});
 const soon=await api('/export-permits?status=EXPIRING');
 assert(soon.items.some(item=>item.id===sameDay.id));
 const extension={version:issuedSameDay.version,action:'EXTEND',reason:'Synthetic expiry extension',payload:{extension_on:today,extended_until:'2099-12-31',reference:'Synthetic expiry extension'}};
 const chosen='/export-permits/options?'+new URLSearchParams({sales_plan_id:plan.id,planned_load_date:'2099-12-01'});
 assert(!(await api(chosen)).items.some(item=>item.id===sameDay.id));
 await api(dayPath+'/actions','sales_operator',{...extension,payload:{...extension.payload,extended_until:today}},400);
 const pendingExtension=await api(dayPath+'/actions','sales_operator',extension);
 await api(dayPath+'/actions','sales_operator',extension,409);
 assert(!(await api(chosen)).items.some(item=>item.id===sameDay.id));
 const updated=await api(dayPath+'/actions/'+pendingExtension.id,'sales_manager',{decision:'APPROVED',note:'Synthetic extension reviewed'});
 assert.equal(updated.effective_until,'2099-12-31');
 assert.equal(String(updated.valid_until).slice(0,10),today);
 assert.equal(updated.history.find(x=>x.id===pendingExtension.id).result.previous_effective_until,today);
 assert((await api(chosen)).items.some(item=>item.id===sameDay.id));
 assert(!(await api('/export-permits?status=EXPIRING')).items.some(item=>item.id===sameDay.id));

 const {transporter,destination,...autoPlan}=planBody;
 const rejectedPlan=await api('/loading-plans/unified','admin',{...autoPlan,license_id:undefined,auto_invoice:true},409);
 assert.match(rejectedPlan.error,/出口许可证/);
 await api('/loading-plans/unified','admin',{...planBody,transporter:'  '},400);
 await api('/loading-plans/unified','admin',{...planBody,destination:'  '},400);
 const invoiceTaken=async invoice_no=>(await api('/export-permits/invoice-number?'+new URLSearchParams({sales_plan_id:plan.id,invoice_no}))).duplicate;
 const unlicensedContract=await api('/contracts','admin',{project_id:f.project,customer_id:customer.id,
  contract_no:'RC3-NO-LICENSE-'+seq,effective_date:today,end_date:'2099-12-31',active:true});
 const otherContract=await api('/plans','sales_operator',{project_id:f.project,customer_id:customer.id,contract_id:unlicensedContract.id,
  target_weight:'25',quantity_tolerance:'5',preparation_month:shipment_month,remark:'Synthetic permit contract mismatch'});
 const mismatched=await api('/export-permits/options?sales_plan_id='+otherContract.id);
 assert.equal(mismatched.unavailable_reason,'CONTRACT_MISMATCH');
 assert.deepEqual(mismatched.items,[]);
 const repairLicense=await api('/export-permits','sales_operator',{contract_id:contract.id,applied_on:today,
  proforma_no:'SYNTH-REPAIR-'+seq,quantity:'25',unit_basis:'PHYSICAL_MT',unit:'MT',currency:'USD'});
 const repairPath='/export-permits/'+repairLicense.id+'/actions';
 const issueRepair=await api(repairPath,'sales_operator',{version:repairLicense.version,action:'ISSUE',
  reason:'Synthetic unlicensed plan repair',payload:{license_no:'SYNTH-REPAIR-'+seq,valid_from:today,valid_until:'2099-12-31'}});
 await api(repairPath+'/'+issueRepair.id,'sales_manager',{decision:'APPROVED',note:'Synthetic license review'});
 const adminId=f.accounts.find(account=>account.role==='admin').id,oldInvoice='SYNTH-NO-LICENSE-'+seq;
 await c.query('BEGIN');
 let missingLicense;
 try{
  const {rows:[oldGroup]}=await c.query(`INSERT INTO loading_plan_groups(sales_plan_id,name,created_by,invoice_no)
   VALUES($1,'Existing unlicensed plan',$2,$3) RETURNING id`,[plan.id,adminId,oldInvoice]);
  const {rows:[oldDoc]}=await c.query(`INSERT INTO loading_plan_documents(group_id,created_by,invoice_no,
   packing_list_no,vehicle_no,planned_load_date,arrival_id,direct_entry) VALUES($1,$2,$3,$3||'-PL',$4,$5,$6,true) RETURNING *`,
   [oldGroup.id,adminId,oldInvoice,plate,today,arrivals[0].id]);
  missingLicense=oldDoc;
  await c.query('INSERT INTO loading_plan_lots(document_id,allocation_id) VALUES($1,$2)',[missingLicense.id,lot.id]);
  await c.query('INSERT INTO loading_plan_lot_locks(allocation_id,document_id,actor_id) VALUES($1,$2,$3)',[lot.id,missingLicense.id,adminId]);
  await c.query('COMMIT');
 }catch(error){await c.query('ROLLBACK');throw error;}
 const changedLicense=async version=>app.inject({method:'PATCH',url:'/api/v1/loading-plans/unified/documents/'+missingLicense.id,
  headers:{...sessions.admin,'x-product-code':'CU_CATHODE','idempotency-key':crypto.randomUUID()},
  payload:{...planBody,license_id:repairLicense.id,version}});
 const beginLoading=d=>api('/v31/loads','admin',{document_id:d.id,document_version:d.version,bundle_ids:[bundle.id,other.id]});
 const verifyCancel=async(loading,details)=>{
  const q=await api('/v27/corrections','admin',{loading_id:loading.id,version:loading.version,kind:'CANCEL_LOAD',
   reason:'Synthetic missing export license',details:{physical_return_verified:true,physical_evidence:'Verified entire physical stock',...details}});
  let current=q;
  for(const action of ['authorize','verify-return','apply'])current=await api('/v27/corrections/'+q.id+'/'+action,'admin',
   {version:current.version,reason:'Synthetic return independently checked'});
  return api('/v27/corrections/'+current.id);
 };
 const originalBatch=await api('/v261/lots/'+lot.id);
 const firstUnlicensedLoad=await beginLoading(missingLicense);
 assert.equal((await changedLicense(missingLicense.version)).statusCode,409);
 const kept=await verifyCancel(firstUnlicensedLoad,{return_target:'PREPARED'});
 assert.equal(kept.preparation_recovery.state,'PRESERVED');
 const directReturnPath='/v261/lots/'+lot.id;
 const keptLot=await api(directReturnPath);
 assert.equal(keptLot.workflow_state,'PREPARED');
 assert.equal(keptLot.reopen_mode,'RETURNED');
 assert.equal((await api(directReturnPath,'logistics_field_operator')).reopen_blocker,'REVIEW_PERMISSION');
 // An older return may have its immutable approval step but no structured lot link.
 await c.query('BEGIN');
 try{
  await c.query('ALTER TABLE copper_outbound_return_preparations DISABLE TRIGGER copper_outbound_return_preparations_immutable');
  assert.equal((await c.query('UPDATE copper_outbound_return_preparations SET allocation_ids=ARRAY[gen_random_uuid()] WHERE correction_id=$1',[kept.id])).rowCount,1);
  assert.deepEqual((await c.query('SELECT * FROM copper_preparation_reopen_status($1)',[lot.id])).rows,
   [{mode:'RETURNED',blocker:null}]);
 }finally{await c.query('ROLLBACK');}
 assert.deepEqual((await c.query('SELECT id FROM reservations WHERE allocation_id=$1 AND released_at IS NULL ORDER BY id',[lot.id])).rows.length,2);
 const planAfterUnload=await api('/loading-plans/unified/documents/'+missingLicense.id);
 assert(planAfterUnload._approval.related.some(r=>r.id===kept.id&&r.history.items.some(event=>event.action==='VERIFY_RETURN')));
 const permitRepair=await changedLicense(planAfterUnload.version);
 assert.equal(permitRepair.statusCode,200,permitRepair.body);
 assert.equal(permitRepair.json().export_license.license_id,repairLicense.id);
 assert.equal(permitRepair.json().id,missingLicense.id);
 const secondUnlicensedLoad=await beginLoading(permitRepair.json());
 const {rows:[p5Return]}=await c.query("SELECT id FROM locations WHERE project_id=$1 AND map_usage='TEMPORARY' AND active ORDER BY code LIMIT 1",[f.project]);
 const oldUnload=await verifyCancel(secondUnlicensedLoad,{return_location_id:p5Return.id});
 assert.equal((await api('/v261/lots/'+lot.id)).workflow_state,'CANCELLED');
 assert.equal(oldUnload.preparation_recovery.state,'READY',JSON.stringify(oldUnload.preparation_recovery));
 const reusable=async()=>(await c.query('SELECT copper_reusable_cancelled_correction($1) AS correction',[lot.id])).rows[0].correction;
 assert.equal(await reusable(),null,'An active loading plan still reserves the cancelled lot');
 const reuseActor=f.accounts.find(a=>a.role==='export_supervisor').id;
 await c.query('BEGIN');
 try{
  await c.query("UPDATE loading_plan_documents SET cancelled_at=clock_timestamp(),cancelled_by=$2,cancel_reason='Synthetic verified release',version=version+1 WHERE id=$1",[missingLicense.id,supervisorForReuse()]);
  assert.equal(await reusable(),oldUnload.id);
  await c.query('SELECT copper_claim_cancelled_preparation_number($1,$2)',[reuseActor,lot.lot_no]);
  const {rows:[history]}=await c.query("SELECT a.workflow_state,p.state,a.cancellation_observation->>'released_correction_id' correction FROM allocations a JOIN preparation_plans p ON p.allocation_id=a.id WHERE a.id=$1",[lot.id]);
  assert.deepEqual(history,{workflow_state:'CANCELLED',state:'CANCELLED',correction:oldUnload.id});
  const {rows:[replacement]}=await c.query(`INSERT INTO preparation_plans(product_code,project_id,customer_id,cu_sales_plan_id,batch_no,shipment_month,created_by)
   SELECT product_code,project_id,customer_id,cu_sales_plan_id,batch_no,shipment_month,$2 FROM preparation_plans WHERE allocation_id=$1 RETURNING id,state`,[lot.id,reuseActor]);
  assert.equal(replacement.state,'DRAFT');
  assert.notEqual(replacement.id,approvedWork.id);
 }finally{await c.query('ROLLBACK');}
 function supervisorForReuse(){return f.accounts.find(account=>account.role==='site_supervisor').id;}
 const recoverOld='/v27/corrections/'+oldUnload.id+'/restore-preparation';
 await api(recoverOld,'admin',{version:oldUnload.version,reason:'Synthetic return without confirmation'},400);
 const oldRecovery=await api(recoverOld,'admin',{version:oldUnload.version,reason:'Synthetic verification of original slot and seals',confirm_prepared_return:true});
 assert.equal(oldRecovery.state,'RESTORED',JSON.stringify(oldRecovery));
 const recoveredLot=await api('/v261/lots/'+lot.id);
 assert.equal(recoveredLot.workflow_state,'PREPARED');
 assert.equal(recoveredLot.reviewed_at,originalBatch.reviewed_at);
 assert(recoveredLot.items.every(row=>row.location_id===lot.planned_location_id&&row.active_assignment));
 const restoredHistory=recoveredLot._approval.related.find(row=>row.id===oldUnload.id);
 assert(restoredHistory.history.items.some(event=>event.action==='RESTORE_PREPARED'));
 assert.deepEqual((await c.query(`SELECT event_type,count(*)::int n FROM inventory_events WHERE after_data->>'correction_id'=$1
  GROUP BY event_type ORDER BY event_type`,[oldUnload.id])).rows,[{event_type:'LOCK',n:2},{event_type:'MOVE',n:2},{event_type:'UNLOAD',n:2}]);
 const readyAgain=await api('/loading-plans/unified/documents/'+missingLicense.id);
 await api('/loading-plan-documents/'+readyAgain.id+'/cancel','admin',{version:readyAgain.version,reason:'Synthetic completed correction fixture'});
 steps.push('unlicensed legacy plans accept a permit after a verified unload; both prepared return and safe recovery of an older unload retain approval history');
 const releasedLotPath='/v261/lots/'+lot.id;
 const listPreparation=async status=>(await api('/v34/lists/lots?'+new URLSearchParams({search:recoveredLot.lot_no,status}))).items.find(row=>row.id===lot.id);
 const unmatch=async (load,reason)=>{
  const response=await app.inject({method:'PATCH',url:'/api/v1/v31/loads/'+load.id,headers:{...sessions.admin,
   'x-product-code':'CU_CATHODE','idempotency-key':crypto.randomUUID()},payload:{version:load.version,document_id:null,note:reason}});
  assert.equal(response.statusCode,200,response.body);
 };
 const currentArrival=async()=>(await api('/loading-plans/arrivals?'+new URLSearchParams({vehicle_id:arrivalVehicles[0].id}))).items[0];
 const supervisorId=f.accounts.find(account=>account.role==='site_supervisor').id;
 for(const release of ['reject','legacy-reject','cancel','unmatch']){
  const repeatPlan=await api('/loading-plans/unified','admin',{...autoPlan,invoice_no:'SYNTH-'+release.toUpperCase()+'-'+seq});
  assert.equal((await api(releasedLotPath)).reopen_blocker,'ACTIVE_PLAN');
  assert.equal((await currentArrival()).plan_document_id,repeatPlan.id);
  const repeatLoad=await beginLoading(repeatPlan);
  assert.equal((await listPreparation('PARTIAL')).workflow_state,'PARTIAL');
  assert.equal((await c.query('SELECT copper_preparation_can_resume($1) AS ready',[lot.id])).rows[0].ready,false);
  const reason='Synthetic weight correction is required before loading';
  if(release==='reject'){
   const denied=await api('/v26/loads/'+repeatLoad.id+'/reject','site_supervisor',{version:repeatLoad.version,note:reason});
   assert.equal(denied.workflow_state,'REJECTED');
  }else if(release==='legacy-reject'){
   const oldCorrection=await api('/v27/corrections','logistics_field_operator',{loading_id:repeatLoad.id,
    version:repeatLoad.version,kind:'CANCEL_LOAD',reason,details:{return_target:'PREPARED',
     physical_return_verified:true,physical_evidence:'Synthetic correction submitted before loading rejection'}});
   await c.query('SELECT v32_prior_load_action($1,$2,$3,$4,$5)',[supervisorId,repeatLoad.id,repeatLoad.version,'reject',{note:reason}]);
   await c.query('SELECT copper_resume_preparations_after_release($1)',[repeatLoad.id]);
   const apparentCancellation=await api('/loading-plans/unified/documents/'+repeatPlan.id);
   assert.equal(apparentCancellation.status,'CANCELLED');
   assert.equal(apparentCancellation.cancelled_at,null);
   const releasedRow=(await api(permitPath)).allocations.find(row=>row.plan_id===repeatPlan.id);
   assert.equal(releasedRow.state,'RELEASED');
   assert.equal(Number(releasedRow.active_reserved_quantity),0);
   assert(Number(releasedRow.reserved_quantity)>0);
   assert.equal(releasedRow.batch_no,lot.lot_no);
   assert.equal((await currentArrival()).arrival_state,'PLANNED');
   assert.equal((await api(releasedLotPath)).reopen_blocker,'ACTIVE_PLAN');
   const action='/v27/corrections/'+oldCorrection.id;
   await api(action+'/authorize','admin',{version:oldCorrection.version,reason},409);
   const rejected=await api(action+'/reject','admin',{version:oldCorrection.version,reason});
   assert.equal(rejected.status,'REJECTED');
   assert((await api('/loading-plans/unified/documents/'+repeatPlan.id)).cancelled_at);
   await c.query('SELECT copper_close_rejected_loading_plan($1)',[repeatLoad.id]);
   await c.query('SELECT copper_close_rejected_loading_plan($1)',[repeatLoad.id]);
  }else if(release==='cancel'){
   const cancelled=await api('/loads/'+repeatLoad.id+'/cancel','admin',{version:repeatLoad.version,reason});
   assert.equal(cancelled.workflow_state,'CANCELLED');
  }else{
   await unmatch(repeatLoad,reason);
  }
  assert.equal((await listPreparation('PREPARED')).workflow_state,'PREPARED');
  assert.equal(await listPreparation('PARTIAL'),undefined);
  const afterRelease=await api(releasedLotPath);
  assert.equal(afterRelease.workflow_state,'PREPARED');
  assert.equal(afterRelease.reviewed_at,recoveredLot.reviewed_at);
  assert.equal(afterRelease.quantities.loaded_count,0);
  assert.equal(afterRelease.quantities.outbound_count,0);
  assert(afterRelease.items.every(row=>row.active_assignment));
  if(release==='unmatch'){
   const emptyLoad=await api('/loads/'+repeatLoad.id);
   await api('/loads/'+repeatLoad.id+'/cancel','admin',{version:emptyLoad.version,reason});
  }
  const documentAfterRelease=await api('/loading-plans/unified/documents/'+repeatPlan.id);
  if(release.endsWith('reject')){
   assert.equal(documentAfterRelease.status,'CANCELLED');
   assert(documentAfterRelease.cancelled_at);
   assert.equal(documentAfterRelease.loading_id,repeatLoad.id);
   assert.equal((await c.query('SELECT count(*)::int n FROM loading_plan_lot_locks WHERE document_id=$1',[repeatPlan.id])).rows[0].n,0);
   assert.equal((await c.query("SELECT count(*)::int n FROM audit_logs WHERE entity_id=$1 AND action='copper_rejected_loading_plan_closed'",[repeatPlan.id])).rows[0].n,1);
  }else{
   const active=(await api(permitPath)).allocations.find(row=>row.plan_id===repeatPlan.id);
   assert.equal(active.state,'RESERVED');
   assert(Number(active.active_reserved_quantity)>0);
   await api('/loading-plan-documents/'+repeatPlan.id+'/cancel','admin',{version:documentAfterRelease.version,reason});
  }
  const arrivalAfterRelease=await currentArrival();
  assert.equal(arrivalAfterRelease.arrival_state,'WAITING_PLAN');
  assert.equal(arrivalAfterRelease.plan_document_id,null);
  assert.equal((await api(permitPath)).allocations.find(row=>row.plan_id===repeatPlan.id).state,'RELEASED');
  assert.equal((await api(releasedLotPath)).reopen_mode,'RETURNED');
  if(release==='reject'){
   const base='/v27/corrections';
   const rejectedLoad=await api('/loads/'+repeatLoad.id);
   assert.equal((await api('/outbound-workspace/orders/'+repeatLoad.id+'/corrections')).can_correct_rejected_load,true);
   let correction=await api(base,'logistics_field_operator',{loading_id:repeatLoad.id,version:rejectedLoad.version,
    kind:'CANCEL_LOAD',reason,details:{return_target:'PREPARED',physical_return_verified:true,physical_evidence:'Synthetic verified return after rejection'}});
   for(const action of ['authorize','verify-return','apply']){
    correction=await api(base+'/'+correction.id+'/'+action,'admin',{version:correction.version,reason});
   }
   assert.equal(correction.status,'APPLIED');
   assert.equal((await api(releasedLotPath)).workflow_state,'PREPARED');
  }
 }
 // Reproduce the state left by an older release and run the upgrade's repair.
 await c.query("UPDATE allocations SET workflow_state='PARTIAL' WHERE id=$1",[lot.id]);
 await c.query('SELECT copper_resume_preparations_after_release(NULL)');
 assert.equal((await listPreparation('PREPARED')).workflow_state,'PREPARED');
 assert.equal((await api(releasedLotPath)).reopen_mode,'RETURNED');

 const firstDocument=await api('/loading-plans/unified','admin',autoPlan);
 const byPlate=plate.toLowerCase().replaceAll('-',' ');
 const arrivalsByPlate=await api('/loading-plans/arrivals?'+new URLSearchParams({truck_no:byPlate,shipment_month}));
 assert.deepEqual(arrivalsByPlate.items.map(row=>row.arrival_id),[arrivals[0].id]);
 const plansByPlate=await api('/v34/lists/loading?'+new URLSearchParams({truck_no:byPlate}));
 assert.deepEqual(plansByPlate.items.filter(row=>row.state!=='CANCELLED').map(row=>row.id),[firstDocument.id]);
 assert.equal(firstDocument.transporter,'Synthetic Carrier');
 assert.equal(firstDocument.destination,'Synthetic Depot');
 assert.equal(firstDocument.invoice_no,permit.proforma_no+'-01');
 let quota=await api(permitPath);assert.equal(Number(quota.reserved),4.065);assert.equal(Number(quota.used),0);assert.equal(Number(quota.remaining),7500);
 await api(permitPath+'/actions','sales_operator',{action:'CLOSE',payload:{closed_on:today,reference:'Synthetic closure with active reservation'},version:quota.version,reason:'Synthetic guard check'},409);
 await api('/loading-plan-documents/'+firstDocument.id+'/cancel','admin',{version:firstDocument.version,reason:'Synthetic release'});
 quota=await api(permitPath);assert.equal(Number(quota.reserved),0);assert.equal(Number(quota.available),7500);
 assert.equal(quota.allocations.find(a=>a.plan_id===firstDocument.id).state,'RELEASED');
 assert.equal(await invoiceTaken(firstDocument.invoice_no),false);
 const voidInvoice='SYNTH-VOID-INV-'+seq;
 await c.query(`INSERT INTO export_license_allocations(license_id,product_code,cu_plan_id,batch_id,invoice_no,reserved_quantity,state,created_by,closed_at)
  SELECT license_id,product_code,cu_plan_id,batch_id,$2,reserved_quantity,'VOID',created_by,clock_timestamp()
  FROM export_license_allocations WHERE cu_plan_id=$1`,[firstDocument.id,voidInvoice]);
 assert.equal(await invoiceTaken(voidInvoice),false);
 const reusedVoided=await api('/loading-plans/unified','admin',{...autoPlan,invoice_no:voidInvoice});
 assert.equal(reusedVoided.invoice_no,voidInvoice);
 assert.equal(await invoiceTaken(voidInvoice),true);
 await api('/loading-plan-documents/'+reusedVoided.id+'/cancel','admin',{version:reusedVoided.version,reason:'Synthetic void number reuse check'});
 const reused=await api('/loading-plans/unified','admin',{...autoPlan,invoice_no:firstDocument.invoice_no});
 assert.equal(reused.invoice_no,firstDocument.invoice_no);
 assert.equal(await invoiceTaken(reused.invoice_no),true);
 await api('/loading-plan-documents/'+reused.id+'/cancel','admin',{version:reused.version,reason:'Synthetic licensed reuse check'});
 const monthPath='/preparation-plans/'+approvedWork.id,monthPlan=await api(monthPath,'export_supervisor');
 await P.salesPlan(planApi,{...f,customers:{...f.customers,[cu]:{...customer,contract:contract.id}}},cu,'2099-05');
 const monthInput={version:monthPlan.version,month:'2099-05',reason:'Try change before loading plan creation'};
 const pendingMonth=await api(monthPath+'/month-change/request','export_supervisor',monthInput);
 const monthRequest=pendingMonth.monthChanges.find(change=>change.state==='PENDING').id;
 const race=await Promise.all([request('/loading-plans/unified','admin',planBody),request('/loading-plans/unified','logistics_manager',planBody)]);
 assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409],race.map(r=>r.body).join(' '));
 const document=race.find(r=>r.statusCode===200).json();
 const blockedMonth=await api(monthPath,'logistics_manager');
 assert.equal(blockedMonth.actions.approve_month,false);
 await api(monthPath+'/month-change/request','export_supervisor',monthInput,409);
 await api(monthPath+'/month-change/approve','logistics_manager',{request_id:monthRequest},409);
 const returnedMonth=await api(monthPath+'/month-change/reject','logistics_manager',{request_id:monthRequest,reason:'Loading plan already created'});
 assert.equal(returnedMonth.shipment_month,monthPlan.shipment_month);
 const editResponse=await app.inject({method:'PATCH',url:'/api/v1/loading-plans/unified/documents/'+document.id,headers:{...sessions.admin,'x-product-code':'CU_CATHODE','idempotency-key':crypto.randomUUID()},payload:{...planBody,version:document.version}});
 assert.equal(editResponse.statusCode,200,editResponse.body);
 assert.equal(editResponse.json().id,document.id);
 assert.equal(editResponse.json().invoice_no,document.invoice_no);
 document.version=editResponse.json().version;
 assert.equal(document.invoice_no,permit.proforma_no+'-02');
 assert.equal(document.packing_list_no,document.invoice_no+'-PL');
 const byArrival=await api('/v34/lists/loading?arrival_date='+today);
 assert(byArrival.items.some(r=>r.id===document.id));
 assert(!(await api('/v34/lists/loading?arrival_date=2000-01-01')).items.some(r=>r.id===document.id));
 for(const search of [document.invoice_no,document.packing_list_no,approvedWork.batch_no,contract.contract_no]){
  const filtered=await api('/v34/lists/loading?'+new URLSearchParams({search,planned_load_date:today}));
  assert(filtered.items.some(r=>r.id===document.id),search);
 }
 assert(!(await api('/v34/lists/loading?planned_load_date=2000-01-01')).items.some(r=>r.id===document.id));
 await api('/loading-plans/unified','admin',{...planBody,arrival_id:arrivals[1].id,invoice_no:'RC3-ALT-'+seq},409);
 let load=await api('/v31/loads','admin',{document_id:document.id,document_version:document.version,bundle_ids:[bundle.id]});
 const pendingLot=(await api('/v34/lists/lots?search='+encodeURIComponent(approvedWork.batch_no))).items.find(row=>row.id===lot.id);
 assert.equal(pendingLot.workflow_state,'PARTIAL');
 assert.equal(pendingLot.outbound_bundles,0);
 const loadTask=(await api('/v34/todos','site_supervisor')).items.find(row=>row.kind==='LOAD_REVIEW'&&row.id===load.id);
 assert.equal(loadTask.business_batch_no,approvedWork.batch_no);
 assert.equal(loadTask.document_no,load.code);
 assert.equal(loadTask.href,'/outbounds/loads/'+load.id);
 const closePath='/sales-workflow/plans/'+plan.id,closing=await api(closePath,'sales_operator');
 assert.equal(closing.close_eligibility,'AVAILABLE');
 assert.equal(closing.close_readiness.ready,false);
 await api(closePath+'/close','sales_operator',{version:closing.version,reason:'Synthetic in-flight loading check'},409);
 const loadingOverview=await api(overviewUrl);
 assert.equal(loadingOverview.metrics.loading.batches,1);
 assert.equal(loadingOverview.metrics.loading.bundles,1);
 assert.equal(loadingOverview.metrics.prepared_pending_outbound.bundles,1);
 assert.equal(Number(loadingOverview.chart_trend.rows[0].stock_prepared_net_mt),4.065);
 steps.push('Excel dispatch capacity, arrival registration, native loading plan and duplicate batch lock');
 const approvedUrl='/v26/loads/'+load.id+'/approve',approvedBody={version:load.version},approvalKey=crypto.randomUUID();
 const approvals=await Promise.all([request(approvedUrl,'site_supervisor',approvedBody,approvalKey),request(approvedUrl,'site_supervisor',approvedBody,approvalKey)]);
 for(const response of approvals)assert.equal(response.statusCode,200,response.body);
 assert.deepEqual(approvals[0].json(),approvals[1].json());load=approvals[0].json();
 const p3=(await c.query("SELECT b.location_id,b.bundle_no,b.net_weight,b.seal_no,p3.customer_id AS p3_customer_id,l.map_usage FROM bundles b JOIN locations l ON l.id=b.location_id LEFT JOIN copper_leftover_custody p3 ON p3.bundle_id=b.id WHERE b.id=$1",[other.id])).rows[0];
 assert.equal(p3.map_usage,'LEFTOVER');assert.equal(p3.p3_customer_id,customer.id);assert.equal(p3.bundle_no,otherNumber);assert.equal(Number(p3.net_weight),2.0325);assert(p3.seal_no);
 assert.equal((await c.query('SELECT count(*)::int n FROM lot_bundle_releases WHERE loading_id=$1 AND bundle_id=$2',[load.id,other.id])).rows[0].n,1);
 assert.equal((await c.query('SELECT count(*)::int n FROM lot_bundle_releases WHERE loading_id=$1 AND bundle_id=$2',[load.id,bundle.id])).rows[0].n,0);
 const afterRelease=(await api(overviewUrl)).chart_trend.rows[0];
 assert.equal(afterRelease.stock_unprepared_bundles,1);
 assert.equal(Number(afterRelease.stock_prepared_net_mt),2.0325);
 const p3map=await api('/stock-map?'+new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse,region:'P3'}));
 assert.equal(p3map.cells.filter(x=>x.region_code==='P3').length,1);
 assert.equal(p3map.region_summary.find(x=>x.region_code==='P3').bundle_count,1);
 const leftover=(await api('/stock-map/pdf-data?'+new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse,
  customer_id:customer.id,preparation_batch:approvedWork.batch_no}))).locations.find(x=>x.id===p3.location_id).matched.customer_batch_groups[0];
 assert.equal(leftover.batch_no,approvedWork.batch_no);
 assert.equal(leftover.active_preparation,false);
 assert.equal(leftover.leftover,true);
 assert.equal(Number(leftover.known_net_weight),2.0325);
 const p3detail=await api('/stock-map/locations/'+p3.location_id+'?'+new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse,customer_id:customer.id,preparation_batch:approvedWork.batch_no}));
 assert.equal(p3detail.items[0].id,otherNumber);assert.equal(p3detail.items[0].preparation_batch,approvedWork.batch_no);
 const stockP3=await api('/inventory?'+new URLSearchParams({location:'P3-LEFTOVER',search:otherNumber}));assert.equal(stockP3.items[0].id,otherNumber);
 const p5=p3map.locations.find(x=>x.map_usage==='TEMPORARY');assert(p5);assert.equal(p5.current.bundle_count,0);
 const workspace=async()=>(await api('/outbound-workspace?'+new URLSearchParams({search:load.code}))).items.find(row=>row.id===load.id);
 load=await api('/v26/loads/'+load.id+'/depart','logistics_field_operator',{version:load.version,actual_departure:true,outbound_date:earlier});
 const waitingForLogistics=await workspace();
 assert.equal(waitingForLogistics.workflow_state,'DEPARTED_PENDING');
 assert.equal(waitingForLogistics.logistics_review_by,null);
 const labelPreview=(role='admin')=>app.inject({method:'GET',url:'/labels/copper-loads/'+load.id,headers:sessions[role]});
 assert.equal((await labelPreview()).statusCode,409);
 assert.equal((await labelPreview('limited_viewer')).statusCode,403);
 assert.equal((await api('/loads/'+load.id,'logistics_office_operator')).can_print_product_labels,false);
 const exportReviewer=f.accounts.find(account=>account.role==='export_supervisor'),permission='outbound:logistics-review';
 const reviewPathForExport='/v26/loads/'+load.id+'/logistics-approve',reviewVersion={version:load.version};
 await api(reviewPathForExport,exportReviewer.role,reviewVersion,403);
 const exportRole=(await api('/security/roles')).items.find(row=>row.code===exportReviewer.role);
 const grant=await app.inject({method:'PUT',url:'/api/v1/security/roles/'+exportRole.code,
  headers:{...sessions.admin,'x-product-code':cu,'idempotency-key':crypto.randomUUID()},
  payload:{version:exportRole.version,permissions:[...exportRole.permissions,permission]}});
 assert.equal(grant.statusCode,200,grant.body);
 await signIn(exportReviewer);
 assert.equal((await api('/loads/'+load.id,exportReviewer.role)).workflow_state,'DEPARTED_PENDING');
 load=await api(reviewPathForExport,exportReviewer.role,reviewVersion);
 const waitingForProduction=await workspace();
 assert.equal(waitingForProduction.workflow_state,'DEPARTED_PENDING');
 assert.equal(waitingForProduction.logistics_review_by,exportReviewer.id);
 const labelResponse=await labelPreview('logistics_field_operator');
 assert.equal(labelResponse.statusCode,200,labelResponse.body.slice(0,500));
 assert.match(labelResponse.body,/COPPER CATHODE/);
 assert.match(labelResponse.body,/class="operator"><span>Audit logistics_field_operator<\/span>/);
 const productionLabelDate=new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(bundle.production_date||today)).replace('Sept','Sep');
 assert(labelResponse.body.includes('class="production-date">'+productionLabelDate+'</td>'));
 assert.match(labelResponse.body,/2,032\.50/);
 assert.equal((labelResponse.body.match(/<article class="product-label"/g)||[]).length,1);
 const signature=labelResponse.body.match(/data-signature="([0-9a-f]{64})"/)[1];
 const printPath='/loads/'+load.id+'/product-labels/print';
 await api(printPath,'logistics_field_operator',{signature:'stale'},409);
 assert.deepEqual(await api(printPath,'logistics_field_operator',{signature}),{count:1});
 const bpPath='/customs/bp',bpIds=[load.id];
 const initialTemplate=await api(bpPath+'/template');
 const templateFields={...initialTemplate.fields,rccm:'SYNTHETIC-RCCM',id_nat:'SYNTHETIC-ID',nif:'SYNTHETIC-NIF',contact:'Synthetic contact'};
 await api(bpPath+'/template','sales_operator',undefined,403);
 await api(bpPath+'/template','sales_operator',{revision:initialTemplate.revision,fields:templateFields},403);
 assert.equal(initialTemplate.revision,0);
 assert((await api(bpPath)).items.some(row=>row.source_ids.includes(load.id)));
 const bpDraft=await api(bpPath+'/preview','admin',{ids:bpIds});
 assert.equal(bpDraft.template_revision,0);
 const identity=[['RCCM','rccm'],['ID-NAT','id_nat'],['NIF','nif'],['Contact','contact']];
 for(const [,field] of identity)assert(bpDraft.header[field]&&bpDraft.header[field]===initialTemplate.fields[field],field);
 const bpRows=bpDraft.rows;
 assert.equal(bpRows[0].trailer_two,'N/A');
 assert.match(bpDraft.number,/^\d{3,}\/\d{4}\/CU$/);
 const agency=await api(bpPath+'/agencies','admin',{project_id:f.project,name:'Synthetic clearance agency '+seq});
 const sharedAgencies=await app.inject({method:'GET',url:'/api/v1/cobalt'+bpPath+'/agencies',headers:{...sessions.admin,'x-product-code':'CO_HYDROXIDE'}});
 assert.equal(sharedAgencies.statusCode,200);assert(sharedAgencies.json().items.some(item=>item.id===agency.id));
 const revise=(method,url,body,key=crypto.randomUUID())=>app.inject({method,url:'/api/v1'+url,
  headers:{...sessions.admin,'x-product-code':'CU_CATHODE','idempotency-key':key},payload:body});
 const suffix='/'+today.slice(0,4)+'/CU',manualSerial=BigInt(seq)+2147483648n;
 const manualNumber=manualSerial+suffix,correctedSerial=manualSerial+10n;
 const declaration={mode:'ROAD',border:'Sakania',signature_date:today};
 const {rows:[higherBP]}=await c.query(`INSERT INTO customs_bp_documents(product_code,document_no,source_ids,source_context,snapshot,created_by)
  VALUES('CU_CATHODE',$1,$2,$3,$4,$5) RETURNING id`,[manualNumber,[crypto.randomUUID()],
  JSON.stringify([{project_id:f.project,customer_id:customer.id,warehouse_id:f.warehouse}]),
  {number:manualNumber,header:{...bpDraft.header,...declaration,agency:agency.name},rows:bpRows,template_revision:0},f.accounts[0].id]);
 assert.equal((await api(bpPath+'/preview','admin',{ids:bpIds})).number,(manualSerial+1n)+suffix);
 const correctedNumber=correctedSerial+suffix,correction=await revise('PATCH',bpPath+'/'+higherBP.id,
  {revision:1,number:correctedNumber,header:declaration});
 assert.equal(correction.statusCode,200,correction.body);
 assert.equal((await api(bpPath+'/preview','admin',{ids:bpIds})).number,(correctedSerial+1n)+suffix);
 const previousNumber=await revise('PATCH',bpPath+'/'+higherBP.id,
  {revision:2,number:manualNumber,header:declaration});
 assert.equal(previousNumber.statusCode,200,previousNumber.body);
 assert.equal((await api(bpPath+'/preview','admin',{ids:bpIds})).number,(correctedSerial+1n)+suffix);
 const bpBody={ids:bpIds,token:bpDraft.token,header:{mode:'RAILWAY',border:'Sakania',signature_date:today},
  number:'SYNTHETIC-MANUAL-CU-'+seq,agency_id:agency.id,agency_version:agency.version};
 await api(bpPath+'/print/preview','admin',{...bpBody,header:{...bpBody.header,destination:'OVERRIDE'}},400);
 await api(bpPath+'/print/preview','admin',{...bpBody,rows:[{...bpRows[0],net_mt:'999.9'}]},400);
 const bpPreview=await api(bpPath+'/print/preview','admin',bpBody);
 assert.equal(bpPreview.number,bpBody.number);
 assert.match(bpPreview.content,/RAILWAY[\s\S]*CHINA/);
 const issuance=await Promise.all([request(bpPath,'admin',bpBody),request(bpPath,'admin',bpBody)]);
 assert.deepEqual(issuance.map(r=>r.statusCode).sort(),[200,409]);
 assert.equal(issuance.find(r=>r.statusCode===409).json().error,'BP_BATCH_LOCKED');
 const bpDoc=issuance.find(r=>r.statusCode===200).json();
 assert.equal(bpDoc.document_no,bpBody.number);
 const archiveFilters={document_no:bpDoc.document_no.toLowerCase(),batch_no:bpRows[0].batch,customer_id:customer.id,generated_date:today};
 const bpList=await api(bpPath+'?'+new URLSearchParams(archiveFilters));
 assert.equal(bpList.document_total,1);
 assert.deepEqual(bpList.documents.map(row=>row.id),[bpDoc.id]);
 assert.equal(bpList.documents[0].customer,bpDraft.header.customer);
 assert.equal(bpList.documents[0].vehicle_count,bpRows.length);
 assert.equal(Number(bpList.documents[0].net_mt),Number(bpRows[0].net_mt));
 assert.equal(Number(bpList.documents[0].gross_mt),Number(bpRows[0].gross_mt));
 assert(bpList.customer_options.some(row=>row.id===customer.id));
 assert.equal(bpList.documents[0].items,undefined);
 assert.equal((await api(bpPath+'?'+new URLSearchParams({...archiveFilters,batch_no:'UNMATCHED'}))).document_total,0);
 assert.deepEqual((await api(bpPath+'/'+bpDoc.id+'/batches')).items,[{batch:bpRows[0].batch,truck:bpRows[0].truck,code:load.code,
  packing_list_no:bpRows[0].packing_list_no,net_mt:bpRows[0].net_mt,gross_mt:bpRows[0].gross_mt,loading_date:bpRows[0].loading_date}]);
 assert(!(await api(bpPath)).items.some(row=>row.source_ids.includes(load.id)));
 await api(bpPath+'/preview','admin',{ids:bpIds},409);
 await api(bpPath,'admin',{...bpBody,number:bpBody.number.toLowerCase()},409);
 const sheetResponse=await request(bpPath+'/'+bpDoc.id+'/print');
 assert.equal(sheetResponse.statusCode,200);assert(sheetResponse.body.includes(bpPreview.content));
 for(const [label,field] of identity)assert(sheetResponse.body.includes(label+': '+initialTemplate.fields[field]),label);
 const issuedTemplate=await api(bpPath+'/template','admin',{revision:initialTemplate.revision,fields:templateFields});
 const {rows:[templateAudit]}=await c.query(`SELECT id,scope_context,before_data,after_data FROM audit_logs
  WHERE entity_type='customs_bp_templates' AND entity_id=$1 AND action='customs_bp_template_saved'`,[issuedTemplate.id]);
 assert(templateAudit,'Saving a BP template records an audit event');
 assert.equal(templateAudit.scope_context,null);
 assert.equal(templateAudit.before_data.revision,initialTemplate.revision);
 assert.equal(templateAudit.after_data.revision,issuedTemplate.revision);
 const configured=await api(bpPath+'/template');
 assert.equal(configured.revision,1);
 assert.equal(configured.fields.contact,templateFields.contact);
 await api(bpPath+'/template','admin',{revision:issuedTemplate.revision,fields:{...templateFields,title:'Synthetic replacement heading',contact:'Updated future contact'}});
 const legacyNo='SYNTHETIC-LEGACY-'+seq;
 const {rows:[legacyBP]}=await c.query(`INSERT INTO customs_bp_documents(product_code,document_no,source_ids,source_context,snapshot,created_by)
  SELECT product_code,$2,source_ids,source_context,
   (snapshot-'original'-'template_revision'-'template_title')||jsonb_build_object('number',$2::text,
    'header',(snapshot->'header')-'rccm'-'id_nat'-'nif'-'contact','rows',jsonb_build_array((snapshot->'rows'->0)-'loading_date')),
   created_by FROM customs_bp_documents WHERE id=$1 RETURNING id,snapshot`,[bpDoc.id,legacyNo]);
 const legacyPrint=await request(bpPath+'/'+legacyBP.id+'/print');
 assert.equal(legacyPrint.statusCode,200);
 for(const [label,field] of identity)assert(legacyPrint.body.includes(label+': '+templateFields[field]),label);
 assert.equal((await api(bpPath+'/'+legacyBP.id+'/batches')).items[0].loading_date,bpRows[0].loading_date);
 assert.deepEqual((await c.query('SELECT snapshot FROM customs_bp_documents WHERE id=$1',[legacyBP.id])).rows[0].snapshot,legacyBP.snapshot);
 const edit={revision:1,header:{...bpBody.header,border:'Mokambo'}};
 const bpEditKey=crypto.randomUUID(),revision=await revise('PATCH',bpPath+'/'+bpDoc.id,edit,bpEditKey);
 assert.equal(revision.statusCode,200,revision.body);
 assert.deepEqual(revision.json(),{id:bpDoc.id,document_no:bpDoc.document_no,revision:2});
 const committed=await api(bpPath+'/operations/status?'+new URLSearchParams({key:bpEditKey,path:bpPath+'/'+bpDoc.id,method:'PATCH'}));
 assert.equal(committed.committed,true);
 assert.equal((await revise('PATCH',bpPath+'/'+bpDoc.id,edit)).statusCode,409);
 assert.match((await request(bpPath+'/'+bpDoc.id+'/print?revision=1')).body,/Sakania/);
 assert.match((await request(bpPath+'/'+bpDoc.id+'/print')).body,/Mokambo/);
 assert((await request(bpPath+'/'+bpDoc.id+'/print')).body.includes(templateFields.title));
 const bpArchive=await api(bpPath+'/'+bpDoc.id);
 assert.deepEqual(bpArchive.versions.map(row=>row.revision),[2,1]);
 assert.equal(bpArchive.header.agency,agency.name);
 assert.equal(bpArchive.template_revision,0);
 assert(bpArchive.header.contact===initialTemplate.fields.contact,'An existing BP retains its original contact');
 const removed=await revise('DELETE',bpPath+'/agencies/'+agency.id,{version:agency.version});
 assert.equal(removed.statusCode,200,removed.body);
 assert(!(await api(bpPath+'/agencies')).items.some(row=>row.id===agency.id));
 assert((await request(bpPath+'/'+bpDoc.id+'/print')).body.includes(agency.name));
 steps.push('BP source claim race, protected fields, shared agency book and append-only revisions');
 const datedOverview=async(date,asOf)=>{
  const filters={project_id:f.project,contract_no:contract.contract_no,from:date,to:date};
  if(asOf)filters.as_of=asOf;
  return (await api('/v34/overview?'+new URLSearchParams(filters))).chart_trend.rows[0];
 };
 assert.equal((await datedOverview(earlier)).vehicles,0);
 assert.notEqual((await c.query('SELECT physical_status FROM bundles WHERE id=$1',[bundle.id])).rows[0].physical_status,'OUTBOUND');const final='/v26/loads/'+load.id+'/manager-approve',finalBody={version:load.version},key=crypto.randomUUID();
 const results=await Promise.all([request(final,'production_manager',finalBody,key),request(final,'production_manager',finalBody,key)]);
 assert.equal(results[0].statusCode,200,results[0].body);assert.equal(results[1].statusCode,200,results[1].body);
 assert.deepEqual(results[0].json(),results[1].json());
 assert.equal((await api('/bundles/'+encodeURIComponent(number))).physical_status,'OUTBOUND');
 const actualPosting=(await c.query('SELECT manager_at FROM loading_orders WHERE id=$1',[load.id])).rows[0].manager_at;
 const beforeDateCorrection=new Date().toISOString();
 assert.equal((await datedOverview(earlier)).vehicles,1);
 assert.equal((await datedOverview(today)).vehicles,0);
 const correctionPath='/v26/loads/'+load.id+'/outbound-date-corrections';
 assert.equal((await api(correctionPath)).outbound_date,earlier);
 await api(correctionPath,'admin',{expected_date:today,outbound_date:earlier,reason:'Stale date'},409);
 const proposed={expected_date:earlier,outbound_date:today,reason:'Synthetic business date reconciliation'};
 const pending=await api(correctionPath,'admin',proposed);
 assert.equal(pending.state,'PENDING_LOGISTICS');
 await api(correctionPath,'admin',proposed,409);
 const reviewPath=correctionPath+'/'+pending.id+'/review',review={version:pending.version,decision:'APPROVED',note:'Checked source records'};
 await api(reviewPath,'production_manager',review,403);
 assert.equal((await api(correctionPath)).items.find(row=>row.id===pending.id).can_review,true);
 assert((await api('/v34/ui461/tasks')).pending.some(task=>task.id===pending.id&&task.kind==='OUTBOUND_DATE_LOGISTICS_REVIEW'));
 const logistics=await api(reviewPath,'admin',review);
 assert.equal(logistics.state,'PENDING_PRODUCTION');
 assert.equal((await api(correctionPath)).outbound_date,earlier);
 assert.equal((await datedOverview(earlier)).vehicles,1);
 assert((await api('/v34/ui461/tasks')).pending.some(task=>task.id===pending.id&&task.kind==='OUTBOUND_DATE_PRODUCTION_REVIEW'));
 const effective=await api(reviewPath,'admin',{...review,version:logistics.version});
 assert.equal(effective.outbound_date,today);
 const dateEvidence=(await c.query('SELECT requested_by,logistics_by,production_by FROM outbound_date_corrections WHERE id=$1',[pending.id])).rows[0];
 const adminActor=f.accounts.find(actor=>actor.role==='admin').id;
 assert.deepEqual(dateEvidence,{requested_by:adminActor,logistics_by:adminActor,production_by:adminActor});
 assert.deepEqual((await c.query('SELECT action FROM audit_logs WHERE entity_id=$1 ORDER BY id',[pending.id])).rows.map(row=>row.action),
  ['outbound_date_correction_requested','outbound_date_correction_logistics_approved','outbound_date_correction_production_approved']);
 assert.equal((await datedOverview(today)).vehicles,1);
 assert.equal((await datedOverview(earlier)).vehicles,0);
 assert.equal((await datedOverview(earlier,beforeDateCorrection)).vehicles,1);
 assert.deepEqual((await c.query('SELECT manager_at FROM loading_orders WHERE id=$1',[load.id])).rows[0].manager_at,actualPosting);
 assert.equal((await api('/bundles/'+encodeURIComponent(number))).physical_status,'OUTBOUND');
 quota=await api(permitPath);
 assert.equal(Number(quota.reserved),2.0325);
 assert.equal(Number(quota.used),0);
 assert.equal(Number(quota.available),7497.9675);
 const postedReservation=quota.allocations.find(a=>a.plan_id===document.id);
 assert.equal(Number(postedReservation.reserved_quantity),4.065);
 assert.equal(Number(postedReservation.active_reserved_quantity),2.0325);
 assert.equal(Number(postedReservation.net_mt),2.0325);
 assert.equal(postedReservation.state,'RESERVED');
 assert.equal(postedReservation.actual_exit_at,null);
 await api(permitPath+'/actions','sales_operator',{action:'SETTLE',payload:{},version:quota.version,reason:'Retired manual action'},409);
 await licenseAction('EXTEND',{extension_on:today,extended_until:'2099-12-31',reference:'Synthetic extension'});
 assert.match((await api(permitPath)).valid_until,/2099-12-30/);
 const redesigned=await api('/sales-workflow/plans/'+plan.id);
 assert.equal(Number(redesigned.execution.posted),2.0325);
 assert.equal(Number(redesigned.execution.fulfillment),0);
 assert(redesigned.related.loading.some(row=>row.id===document.id&&row.status==='OUTBOUND'));
 assert(redesigned.related.licenses.some(row=>row.id===permit.id));
 const list=await api('/sales-workflow/plans?buyer_contract='+encodeURIComponent(contract.contract_no));
 assert(list.items.some(row=>row.id===plan.id&&Number(row.execution.posted)===2.0325));
 const shipping=await api('/shipping/'+load.id),generate={expected_revision:0,transport_version:shipping.transport.version,source_signature:shipping.source_signature,unit_price_usd:'1234.56'};
 const packingPath='/customs/packing-list',packingFilter={search:approvedWork.batch_no,customer_id:customer.id,created_date:today,page_size:'10'};
 const pendingPacking=await api(packingPath+'?'+new URLSearchParams({...packingFilter,document_status:'MISSING'}));
 const packingRow=pendingPacking.items.find(row=>row.id===load.id);
 assert.equal(pendingPacking.page_size,10);
 assert.equal(packingRow?.loading_plan_id,document.id);
 assert.equal(packingRow?.loading_date,bpRows[0].loading_date);
 assert(pendingPacking.customer_options.some(row=>row.id===customer.id));
 assert.equal(shipping.generation_blocker,null);
 const shippingPath='/shipping/'+load.id;
 // Simulate a previously posted plan that predates required license validation.
 await E.withMissingLegacyLicense(c,document.id,async()=>{
  const incomplete=await api(shippingPath);
  const expected={code:'SHIPPING_TRANSPORT_REQUIRED',details:{fields:['eb_license'],posted:true}};
  assert.deepEqual(incomplete.generation_blocker,expected);
  const denied=await api(shippingPath+'/packing-list','admin',{...generate,source_signature:incomplete.source_signature},409);
  assert.equal(denied.code,expected.code);
  assert.deepEqual(denied.details,expected.details);
  assert.equal((await api(shippingPath)).document,null);
 });
 await api('/shipping/'+load.id+'/packing-list','admin',{...generate,unit_price_usd:undefined},400);
 assert.equal((await api('/shipping/'+load.id)).document,null);
 await api('/shipping/'+load.id+'/packing-list','admin',{...generate,unit_price_usd:'-1'},400);
 const packingAudit=await api('/v27/audit?'+new URLSearchParams({category:'FAILURE',search:document.packing_list_no}));
 assert(packingAudit.items.some(row=>row.entity_id===load.id&&row.after_data?.stage==='GENERATE_SHIPPING_DOCUMENTS'));
 await api('/shipping/'+load.id+'/packing-list','admin',generate);
 assert.equal(await require('../../server/export-license-plans.cjs').hasInvoice(c,document.invoice_no,document.id),true);
 const generatedPacking=await api(packingPath+'?'+new URLSearchParams({...packingFilter,document_status:'GENERATED'}));
 assert.equal(generatedPacking.items.find(row=>row.id===load.id)?.revision,1);
 assert.equal((await api(packingPath+'/'+load.id+'/revisions')).items[0].revision,1);
 const archive=await request('/shipping/'+load.id+'/packing-list.xlsx');
 assert.equal(archive.statusCode,200);
 const invoiceBook=new(require('exceljs').Workbook)();await invoiceBook.xlsx.load(archive.rawPayload);
 const inv=invoiceBook.getWorksheet('INV');
 assert.equal((await labelPreview()).statusCode,200);
 assert.equal((await api('/loads/'+load.id,'logistics_office_operator')).can_print_product_labels,true);
 const officeLabel=await labelPreview('logistics_office_operator');
 assert.equal(officeLabel.statusCode,200);
 assert.match(officeLabel.body,/class="operator"><span>Audit logistics_office_operator<\/span>/);
 const supervisorRole=(await api('/security/roles')).items.find(row=>row.code==='site_supervisor');
 assert(supervisorRole.permissions.includes('load:label-print'));
 assert.equal((await api('/loads/'+load.id,'site_supervisor')).can_print_product_labels,true);
 const supervisorLabel=await labelPreview('site_supervisor');
 assert.equal(supervisorLabel.statusCode,200);
 assert.match(supervisorLabel.body,/class="operator"><span>Audit site_supervisor<\/span>/);
 const officeSignature=officeLabel.body.match(/data-signature="([0-9a-f]{64})"/)[1];
 const supervisorSignature=supervisorLabel.body.match(/data-signature="([0-9a-f]{64})"/)[1];
 assert.deepEqual(await api(printPath,'logistics_office_operator',{signature:officeSignature}),{count:1});
 await api(printPath,'site_supervisor',{signature:officeSignature},409);
 assert.deepEqual(await api(printPath,'site_supervisor',{signature:supervisorSignature}),{count:1});
 await api(printPath,'limited_viewer',{signature:officeSignature},403);
 const withoutLogisticsFields={query:(sql,values)=>c.query(`WITH loading_orders AS (
  SELECT id,status,workflow_state,manager_at,actual_departed_at,
   NULL::timestamptz logistics_review_at,NULL::uuid logistics_review_by
  FROM public.loading_orders WHERE id=$1
 ) `+sql,values)};
 assert.equal(await require('../../server/copper-product-labels.cjs').eligible(withoutLogisticsFields,load.id),true);
  for(const sheet of invoiceBook.worksheets)assert.equal(sheet.getCell('E7').value.toISOString().slice(0,10),today);
 assert.equal(inv.pageSetup.fitToPage,true);
 assert.equal(inv.pageSetup.fitToWidth,1);
 assert.equal(inv.pageSetup.fitToHeight,1);
 assert.equal(invoiceBook.getWorksheet('PL').pageSetup.fitToHeight,0);
 assert.equal(invoiceBook.getWorksheet('PL').getCell('E24').value,'N/A');
 assert.equal(inv.getCell('D30').numFmt,'#,##0.000');
 assert.equal(inv.getCell('D30').result,2.033);
 assert.equal(inv.getCell('E30').numFmt,'#,##0.000');
 assert.equal(inv.getCell('E30').result,2.035);
 assert.equal(inv.getCell('E14').alignment.shrinkToFit,true);
 assert.equal(inv.getCell('A42').text,'Bank Name: Synthetic offshore bank');
 assert.equal(inv.getCell('A43').text,'Account Name: Synthetic offshore holder');
 assert.equal(inv.getCell('A44').text,'Account Number: SYNTH-OFFSHORE-002');
 assert.equal(inv.getCell('A45').text,'SWIFT: TST2GB2L123');
 assert.equal(inv.getCell('A48').text,'Bank Name: Synthetic issuing bank 1');
 assert.equal(inv.getCell('A49').text,'Account Name: Synthetic local holder');
 assert.equal(inv.getCell('A50').text,'Account Number: SYNTH-ACCT-001');
 assert.equal(inv.getCell('A51').text,'SWIFT: TST1CD01');
 const invoicePreview=await api('/shipping/'+load.id+'/invoice/preview');
 assert.match(JSON.stringify(invoicePreview.layout),/SWIFT: TST1CD01/);
 assert.match(JSON.stringify(invoicePreview.layout),/SWIFT: TST2GB2L123/);
 const shippingDoc='/shipping/'+load.id;
 const {rows:[issuedCustomer]}=await c.query('SELECT name,address FROM customers WHERE id=$1',[customer.id]);
 const changedName='Synthetic renamed copper consignee';
 await c.query('UPDATE customers SET name=$2,address=$3 WHERE id=$1',[customer.id,changedName,'Synthetic revised address']);
 try{
  const changed=await api(shippingDoc);
  assert.equal(changed.customer_name,changedName);
  assert.equal(changed.document_stale,true);
  const original=await api(shippingDoc+'/packing-list/preview?revision=1');
  assert.equal(original.snapshot.customer_name,issuedCustomer.name);
  const originalFile=await request(shippingDoc+'/packing-list.xlsx?revision=1');
  assert.equal(originalFile.statusCode,200);
  assert.deepEqual(originalFile.rawPayload,archive.rawPayload);
 }finally{
  await c.query('UPDATE customers SET name=$2,address=$3 WHERE id=$1',[customer.id,issuedCustomer.name,issuedCustomer.address]);
 }
 steps.push('customer master changes cannot rewrite issued copper packing or commercial invoice bytes');
 assert.equal(inv.getCell('F30').value,1234.56);
 assert.equal(inv.getCell('F31').value,50);
 assert.equal(inv.getCell('G30').result,2509.86);
 assert.equal(inv.getCell('G31').result,101.75);
 assert.equal(inv.getCell('G33').result,2611.61);
 const salesPath='/sales-workflow/plans/'+plan.id,postedBatch=(await api(salesPath)).posted_batches.find(row=>row.loading_id===load.id);
 assert.equal(postedBatch.batch_id,lot.id);
 assert.equal(postedBatch.confirmed_at,null);
 assert.equal(postedBatch.loading_date,today);
 assert.equal(Number((await api(salesPath)).control.invoiced_net_weight),0);
 const invoiceBody={loading_id:load.id,batch_id:lot.id,invoice_no:postedBatch.source_invoice_no||'SYNTHETIC-CU-INVOICE'};
 await api(salesPath+'/confirm-invoice','logistics_field_operator',invoiceBody,403);
 const confirmations=await Promise.all([api(salesPath+'/confirm-invoice','sales_operator',invoiceBody),api(salesPath+'/confirm-invoice','sales_operator',invoiceBody)]);
 assert.equal(confirmations[0].confirmed_at,confirmations[1].confirmed_at);
 assert.equal(Number((await api(salesPath)).control.invoiced_net_weight),2.0325);
 assert.equal((await c.query('SELECT count(*)::int n FROM sales_invoice_confirmations WHERE loading_id=$1',[load.id])).rows[0].n,1);
 assert.equal((await api('/bundles/'+encodeURIComponent(number))).physical_status,'OUTBOUND');
 const fulfilment=await api('/v34/reports?type=fulfilment&from='+today.slice(0,7)+'-01&to='+today+'&contract_id='+contract.id);
 assert.equal(Number(fulfilment.items.find(r=>r.id===plan.id).invoiced_net_weight),2.0325);
 const reuse='/loading-plans/arrivals/'+arrivalVehicles[1].id;
 await api(reuse,'admin',{...arrivalBody,version:arrivals[1].version},409);
 const gate=await api('/gate-permits/from/'+load.id,'admin',{});
 const repair=require('../../scripts/reconcile-copper-license.cjs');
 const reconcileOptions={license:document.export_license_no,reason:'Synthetic allocation recovery test',
  shipments:[{plan:document.id,load:load.id,invoice:document.invoice_no,net:'2.0325'}]};
 await assert.rejects(repair.reconcile(c,reconcileOptions),{code:'LICENSE_REPAIR_SHIPMENT_EVIDENCE_MISMATCH'});
 const gatePath='/gate-permits/'+gate.permit_id,issued=await api(gatePath);
 await api(gatePath+'/print','admin',{version:issued.permit.version,business_date:'2026-02-30'},400);
 const usualJob=await api(gatePath+'/print','admin',{version:issued.permit.version});
 assert.equal(usualJob.business_date,today);
 const changedDate='2026-05-12';
 const job=await api(gatePath+'/print','admin',{version:issued.permit.version,business_date:changedDate});
 const view=gatePath+'/revisions/'+job.revision+'/view';
 const printedPage=await request(view+'?job='+job.job_id);
 assert.equal(printedPage.statusCode,200);
 assert.match(printedPage.body,/<td data-cell="D2"[^>]*>12 May 2026<\/td>/);
 assert.doesNotMatch((await request(view)).body,/<td data-cell="D2"[^>]*>12 May 2026<\/td>/);
 assert.equal((await request(view+'?job='+job.job_id,'sales_manager')).statusCode,404);
 const printed=await api(gatePath);
 assert.equal(printed.revisions[0].file_sha256,issued.revisions[0].file_sha256);
 assert.equal(printed.revisions[0].snapshot.business_date,issued.revisions[0].snapshot.business_date);
 assert(printed.history.some(row=>row.after_data?.job_id===job.job_id&&row.after_data.business_date===changedDate));
 const gateFile=gatePath+'/revisions/'+job.revision+'/file';
 const gateOriginal=await request(gateFile),gatePrintCopy=await request(gateFile+'?layout=print');
 assert.equal(gateOriginal.statusCode,200);
 assert.equal(gatePrintCopy.statusCode,200);
 assert.match(gatePrintCopy.headers['content-disposition'],/-print\.xlsx/);
 assert.equal(crypto.createHash('sha256').update(gateOriginal.rawPayload).digest('hex'),issued.revisions[0].file_sha256);
 assert.deepEqual(gatePrintCopy.rawPayload,gateOriginal.rawPayload,'New Excel permits are already set to print on one page');

 const clearanceBase='/customs/clearance-files',releaseBase='/customs/release-files',clearancePath=clearanceBase+'/'+bpDoc.id;
 const clearanceQuery=clearanceBase+'?'+new URLSearchParams({bp:bpDoc.document_no});
 const clearanceGroup=async()=>(await api(clearanceQuery)).groups.find(group=>group.id===bpDoc.id);
 const pendingClearance=await clearanceGroup();
 assert.equal(pendingClearance.items[0].lot,bpRows[0].batch);
 assert.equal(pendingClearance.items[0].dates.ready,null);
 assert.equal((await request(clearanceQuery,'limited_viewer')).statusCode,403);
 const clearanceSelection=group=>group.items.map(row=>({id:row.id,version:row.version}));
 const clearanceInput={revision:pendingClearance.revision,all:true,items:clearanceSelection(pendingClearance),
  dates:{declared:today,labDate:today,ready:today},steps:{printed:true,cgw:true}};
 await api(clearancePath,'admin',{...clearanceInput,revision:pendingClearance.revision+1},409);
 await api(releaseBase,'admin',{groups:[{id:bpDoc.id,revision:pendingClearance.revision,items:clearanceSelection(pendingClearance)}]},409);
 assert.equal((await api(clearancePath,'admin',clearanceInput)).updated,1);
 await api(clearancePath,'admin',clearanceInput,409);
 const readyClearance=await clearanceGroup();
 assert.equal(readyClearance.items[0].dates.ready,today);
 assert.equal(readyClearance.items[0].steps.cgw,true);
 const releaseInput={groups:[{id:bpDoc.id,revision:readyClearance.revision,items:clearanceSelection(readyClearance)}]};
 const releaseKey=crypto.randomUUID();
 const generated=await request(releaseBase,'admin',releaseInput,releaseKey);
 assert.equal(generated.statusCode,200,generated.body.slice(0,250));
 const handover=generated.json();
 assert.deepEqual((await request(releaseBase,'admin',releaseInput,releaseKey)).json(),handover);
 await api(releaseBase,'admin',releaseInput,409);
 const workflow=(await api('/security/roles')).catalog.workflow;
 for(const permission of ['customs:clearance-files','customs:release-files']){
  assert.equal(workflow[permission].module,'customs');
  assert.deepEqual(workflow[permission].products,['CU_CATHODE']);
 }
 const archivedRelease=(await api(releaseBase)).items[0];
 assert.equal(archivedRelease.document_no,handover.document_no);
 assert.deepEqual(archivedRelease.bp_numbers,[bpDoc.document_no]);
 const viewer=f.accounts.find(account=>account.role==='limited_viewer');
 const {rows:[{role_code:viewerRole}]}=await c.query('SELECT role_code FROM users WHERE id=$1',
  [viewer.id]);
 for(const permission of ['customs:clearance-files','customs:release-files']){
  await c.query('INSERT INTO role_permissions VALUES($1,$2)',[viewerRole,permission]);
  try{
   await signIn(viewer);
   const releaseOnly=permission==='customs:release-files',expected=releaseOnly?200:403;
   assert.equal((await request(clearanceQuery,'limited_viewer')).statusCode,releaseOnly?403:200);
   assert.equal((await app.inject({url:'/customs/clearance-files',headers:sessions.limited_viewer})).statusCode,releaseOnly?403:200);
   assert.equal((await app.inject({url:'/customs/release-files',headers:sessions.limited_viewer})).statusCode,expected);
   if(releaseOnly)await api(clearancePath,'limited_viewer',clearanceInput,403);
   else await api(releaseBase,'limited_viewer',releaseInput,403);
   for(const url of [releaseBase,releaseBase+'/candidates',releaseBase+'/'+handover.id+'/print'])
    assert.equal((await request(url,'limited_viewer')).statusCode,expected,url);
   const recovery=route=>clearanceBase+'/operations/status?'+new URLSearchParams({path:route,method:'POST',key:releaseKey});
   assert.equal((await request(recovery(releaseBase),'limited_viewer')).statusCode,expected);
   assert.equal((await request(recovery(clearancePath),'limited_viewer')).statusCode,releaseOnly?403:200);
  }finally{await c.query('DELETE FROM role_permissions WHERE role_code=$1 AND permission_code=$2',[viewerRole,permission]);}
 }
 await signIn(viewer);
 assert.deepEqual(await api(releaseBase+'?page=2'),{page:2,page_size:25,total:1,items:[]});
 const printPathForHandover=releaseBase+'/'+handover.id+'/print';
 const signed=await request(printPathForHandover);
 const releaseCandidate=(await api(releaseBase+'/candidates?'+new URLSearchParams({bp:bpDoc.document_no})))
  .groups.find(group=>group.id===bpDoc.id).items[0];
 assert.equal(releaseCandidate.net_mt,'2.0325');
 assert.equal(releaseCandidate.gross_mt,'2.0350');
 assert.match(releaseCandidate.driver,/Driver/);
 assert.match(releaseCandidate.passport,/Passport/);
 assert.equal(Object.hasOwn((await clearanceGroup()).items[0],'passport'),false);
 const {rows:[{snapshot:releaseSnapshot}]}=await c.query('SELECT snapshot FROM copper_release_documents WHERE id=$1',[handover.id]);
 for(const field of ['driver','passport','net_mt','gross_mt']){
  assert.equal(releaseSnapshot.rows[0][field],releaseCandidate[field]);
  assert(signed.body.includes(releaseCandidate[field]));
 }
 const legacyReleaseSnapshot={...releaseSnapshot,rows:releaseSnapshot.rows.map(({driver,passport,net_mt,gross_mt,...row})=>row)};
 await c.query('UPDATE copper_release_documents SET snapshot=$2 WHERE id=$1',[handover.id,legacyReleaseSnapshot]);
 try{
  const reprint=await request(printPathForHandover);
  assert.equal(reprint.statusCode,200,reprint.body.slice(0,250));
  assert.equal(reprint.body,signed.body);
  const {rows:[{snapshot}]}=await c.query('SELECT snapshot FROM copper_release_documents WHERE id=$1',[handover.id]);
  assert.deepEqual(snapshot,legacyReleaseSnapshot);
 }finally{await c.query('UPDATE copper_release_documents SET snapshot=$2 WHERE id=$1',[handover.id,releaseSnapshot]);}
 assert.equal(signed.statusCode,200);
 assert.match(signed.body,/Buyer’s Escort/);
 assert.match(signed.body,/Clearance Document Handover/);
 assert.equal((await api(gatePath)).permit.state,'READY');
 await api(gatePath+'/exit','sales_manager',{version:printed.permit.version,actual_exit_at:new Date().toISOString(),actual_exit:true,printed_permit_checked:true});
 quota=await api(permitPath);assert.equal(Number(quota.reserved),0);assert.equal(Number(quota.used),2.0325);
 assert.equal(Number(quota.remaining),7497.9675);
 assert.equal(Number(quota.available),7497.9675);
 assert(quota.allocations.find(a=>a.plan_id===document.id).actual_exit_at);
 assert.equal((await repair.reconcile(c,reconcileOptions)).shipments[0].action,'ALREADY_SETTLED');
 // Model an older shipment saved without a quota allocation, after its gate confirmation.
 assert.equal((await c.query('DELETE FROM export_license_allocations WHERE cu_plan_id=$1',[document.id])).rowCount,1);
 await assert.rejects(repair.reconcile(c,{...reconcileOptions,apply:true}),{code:'LICENSE_REPAIR_VERIFIED_BACKUP_REQUIRED'});
 await assert.rejects(repair.reconcile(c,{...reconcileOptions,
  shipments:[{...reconcileOptions.shipments[0],net:'2.0326'}]}),{code:'LICENSE_REPAIR_SHIPMENT_EVIDENCE_MISMATCH'});
 assert.equal((await repair.reconcile(c,reconcileOptions)).shipments[0].action,'WOULD_SETTLE');
 assert.equal(Number((await api(permitPath)).used),0);
 const repairApply={...reconcileOptions,apply:true,backupVerified:true};
 await assert.rejects(repair.reconcile(c,{...repairApply,
  shipments:[...repairApply.shipments,{...repairApply.shipments[0],plan:crypto.randomUUID()}]}),
 {code:'LICENSE_REPAIR_SHIPMENT_EVIDENCE_MISMATCH'});
 assert.equal(Number((await api(permitPath)).used),0);
 const {load:repairLoad,plan:repairPlan,invoice:repairInvoice,net:repairNet}=reconcileOptions.shipments[0];
 const repairDigest=value=>crypto.createHash('sha256').update(value).digest('hex');
 const fingerprint=repairDigest([repairPlan,repairLoad,reconcileOptions.license,repairInvoice,repairNet].join('|'));
 await c.query('BEGIN');
 try{
  const migration=require('../../scripts/migration-chain.cjs').load()
   .find(entry=>entry.version==='267_v495_reconcile_copper_license_usage.sql');
  await c.query(migration.sql);
  await c.query('TRUNCATE pg_temp.copper_license_repair_267');
  await c.query('INSERT INTO pg_temp.copper_license_repair_267 VALUES (1,$1,$2,$3)',
   [repairDigest(repairPlan),repairDigest(repairLoad),fingerprint]);
  await c.query('SAVEPOINT incomplete_repair_scope');
  await c.query('INSERT INTO pg_temp.copper_license_repair_267 VALUES (2,$1,$2,$3)',
   [repairDigest(crypto.randomUUID()),repairDigest(crypto.randomUUID()),fingerprint]);
  await assert.rejects(repair.reconcileMigration267(c),{code:'LICENSE_REPAIR_267_TARGET_EVIDENCE_MISMATCH'});
  await c.query('ROLLBACK TO SAVEPOINT incomplete_repair_scope');
  await repair.reconcileMigration267(c);
  await repair.reconcileMigration267(c);
  await c.query('COMMIT');
 }catch(error){await c.query('ROLLBACK');throw error;}
 assert.equal((await repair.reconcile(c,repairApply)).shipments[0].action,'ALREADY_SETTLED');
 assert.equal(Number((await api(permitPath)).used),2.0325);
 assert.equal((await c.query(`SELECT count(*)::int n FROM audit_logs
  WHERE entity_id=$1 AND action='export_license_gate_usage_reconciled'
    AND after_data->>'migration'='267_v495_reconcile_copper_license_usage'`,[document.id])).rows[0].n,1);

 const ledgerFilters={kind:'copper-export-ledger',from:today,to:today,vehicle:plate};
 const ledger=await api('/report-center?'+new URLSearchParams(ledgerFilters));
 assert.equal(ledger.detail.rows.length,1);
 assert.equal(ledger.detail.columns.find(col=>col.key==='arrival').label,'到厂日期 / Arrive Date');
 assert(ledger.detail.columns.every(col=>col.zh&&col.en));
 assert.equal(Number(ledger.detail.rows[0].net),2.0325);
 assert.equal(ledger.detail.rows[0].exit,today);
 assert.equal(ledger.detail.rows[0].ready,today);
 assert.equal(ledger.detail.rows[0].capacity!=null,true);
 assert.equal(ledger.detail.rows[0].arrival,today);
 assert.equal(ledger.detail.rows[0].container,'DEMO-CONTAINER-'+seq);
 assert.equal(ledger.detail.rows[0].agency,agency.name);
 assert.equal(Number(ledger.detail.rows[0].unitPrice),1234.56);
 const ledgerFile=await request('/report-center/export','admin',ledgerFilters);
 assert.equal(ledgerFile.statusCode,200,ledgerFile.body.slice(0,170));
 const ledgerBook=new(require('exceljs').Workbook)();await ledgerBook.xlsx.load(ledgerFile.rawPayload);
 assert.deepEqual(ledgerBook.worksheets.map(s=>s.name),['Export License','Lot Preparation','Allocation','Copper General table','BP Tracking']);
 const ledgerMain=ledgerBook.getWorksheet('Copper General table');
 assert.equal(ledgerMain.getCell('A1').value,'阴极铜出口总台账 / Copper Cathode Export General Table');
 assert(!ledgerMain.getRow(3).values.includes('Sampling Bundle No.'));
 assert.equal(ledgerMain.getCell('X4').value,2.0325);
 assert.equal(ledgerMain.getCell('Z4').value,Number(ledger.detail.rows[0].capacity));
 assert.equal(ledgerMain.getCell('S4').result,101.75);
 assert.equal(ledgerMain.getCell('T4').result,2509.2432);
 assert.equal(ledgerMain.getCell('U4').result,2610.9932);
 assert.match(ledgerMain.getCell('T4').formula,/X4\*R4/);
 assert.equal(ledgerBook.getWorksheet('Export License').getCell('R3').value,2.0325);
 assert.equal(ledgerBook.getWorksheet('Export License').getCell('X3').value,7497.9675);
 const importedDate='2026-10-02';
 await c.query(`INSERT INTO copper_export_ready_dates(project_id,lot_no,invoice_no,arrived_on,weekly_price,weight_limit,agency,source_sha256,source_row)
  VALUES($1,upper($2),upper($3),$4,12000.75,42,'Original workbook agency',repeat('a',64),12)`,
  [f.project,ledger.detail.rows[0].lot,ledger.detail.rows[0].invoice,importedDate]);
 const supplemented=(await api('/report-center?'+new URLSearchParams(ledgerFilters))).detail.rows[0];
 assert.equal(supplemented.arrival,importedDate);
 assert.equal(Number(supplemented.unitPrice),12000.75);
 assert.equal(Number(supplemented.capacity),42);
 assert.equal(supplemented.agency,'Original workbook agency');

 const closed=await licenseAction('CLOSE',{closed_on:today,reference:'Synthetic closure'});
 assert.equal(closed.status,'CLOSED');
 await api(reuse,'admin',{...arrivalBody,version:arrivals[1].version});

 const report=await api('/v34/reports?type=outbound&group_by=vehicle_no&from='+today+'&to='+today+'&contract_id='+contract.id);
 const line=report.items.find(item=>item.vehicle_no===plate);assert(line);
 assert.equal(line.bundles,1);assert.equal(Number(line.net_weight),2.0325);
 const chart=(await api(overviewUrl)).chart_trend.rows[0];assert.equal(chart.vehicles,1);assert.equal(Number(chart.net_weight),2.0325);
 assert.equal(chart.stock_unprepared_bundles,1);
 assert.equal(Number(chart.stock_prepared_net_mt),0);
 const exported=await request('/v34/reports/export','admin',{type:'outbound',group_by:'vehicle_no',from:today,to:today,contract_id:contract.id});
 assert.equal(exported.statusCode,200,exported.body.slice(0,200));
 const exportedBook=new(require('exceljs').Workbook)();await exportedBook.xlsx.load(exported.rawPayload);
 const cells=JSON.stringify(exportedBook.worksheets.map(sheet=>sheet.getSheetValues()));
 assert(cells.includes('2.0325'));
  const reviseDate=await api(correctionPath,'logistics_field_operator',{expected_date:today,outbound_date:earlier,reason:'Verify corrected shipment date on issued documents'});
  const reviseDatePath=correctionPath+'/'+reviseDate.id+'/review';
  const firstReview=await api(reviseDatePath,'logistics_manager',{version:reviseDate.version,decision:'APPROVED'});
  await api(reviseDatePath,'production_manager',{version:firstReview.version,decision:'APPROVED'});
  const updatedShipping=await api('/shipping/'+load.id);
  assert.equal(updatedShipping.document_date,earlier);
  assert.equal(updatedShipping.document_date_stale,true);
  const waitingForReissue=await api(packingPath+'?'+new URLSearchParams({...packingFilter,document_status:'MISSING'}));
  assert.equal(waitingForReissue.items.find(row=>row.id===load.id)?.document_date_stale,true);
  await api('/shipping/'+load.id+'/invoice/preview','admin',undefined,409);
  assert.equal((await request('/shipping/'+load.id+'/packing-list.xlsx')).statusCode,409);
  const original=await request('/shipping/'+load.id+'/packing-list.xlsx?revision=1');
  assert.equal(original.statusCode,200);
  assert.deepEqual(original.rawPayload,archive.rawPayload);
  const regeneration={...generate,expected_revision:1,source_signature:updatedShipping.source_signature};
  assert.equal((await api('/shipping/'+load.id+'/packing-list','admin',regeneration)).revision,2);
  const reissued=await request('/shipping/'+load.id+'/packing-list.xlsx');
  assert.equal(reissued.statusCode,200);
  const reissuedBook=new(require('exceljs').Workbook)();await reissuedBook.xlsx.load(reissued.rawPayload);
  const shownDay=new Date(earlier+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
  for(const [sheet,path] of [['INV','/invoice/preview'],['PL','/packing-list/preview']]){
   assert.equal(reissuedBook.getWorksheet(sheet).getCell('E7').value.toISOString().slice(0,10),earlier);
   const {layout}=await api('/shipping/'+load.id+path);
   assert.equal(layout.rows.flatMap(row=>row.cells).find(cell=>cell.address==='E7').text,shownDay);
  }
 const customerB=(await c.query("INSERT INTO customers(project_id,code,name,product_code) VALUES($1,$2,$3,'CU_CATHODE') RETURNING id",[f.project,'P3-B-'+seq,'Synthetic customer B'])).rows[0];
 const contractB=await api('/contracts','admin',{project_id:f.project,customer_id:customerB.id,contract_no:'P3-B-'+seq,effective_date:today,end_date:'2099-12-31',active:true});
 const planB=await api('/plans','sales_operator',{project_id:f.project,customer_id:customerB.id,contract_id:contractB.id,target_weight:'20',quantity_tolerance:'5',preparation_month:today.slice(0,7),remark:'Synthetic P3 isolation'});
 for(const role of ['sales_manager','commerce_manager']){const p=await api('/sales-workflow/plans/'+planB.id);await api('/sales-workflow/plans/'+planB.id+'/review',role,{version:p.approval_version,decision:'APPROVED'});}
 const query=plan_id=>'/v261/candidates?'+new URLSearchParams({plan_id,search:otherNumber});
 assert.equal((await api(query(planB.id),'logistics_field_operator')).total,0);
 assert.equal((await api(query(plan.id),'logistics_field_operator')).total,1);
 // A legacy record for customer B shares the physical P3 area with the
 // native remainder from customer A. The application must keep both scopes separate.
 const otherCustomerBundle='P3-LEGACY-B-'+seq;
 await c.query("INSERT INTO bundles(bundle_no,project_id,batch_id,location_id,customer_id,net_weight,physical_status,sample_status,inbound_date,inbound_at,data_kind) SELECT $2,project_id,batch_id,$3,$4,1,'IN_STOCK','NOT_SAMPLED',current_date,now(),'REAL' FROM bundles WHERE id=$1",[other.id,otherCustomerBundle,p3.location_id,customerB.id]);
 const shared=await api('/stock-map/locations/'+p3.location_id+'?'+new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse}));
 assert.equal(shared.summary.bundle_count,2);
 assert.deepEqual(shared.items.map(r=>r.id).sort(),[otherNumber,otherCustomerBundle].sort());
 const scoped=await api('/stock-map/locations/'+p3.location_id+'?'+new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse}),'customer_admin');
 assert.deepEqual(scoped.items.map(r=>r.id),[otherNumber]);
 const bOnly=await api('/stock-map/locations/'+p3.location_id+'?'+new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse,customer_id:customerB.id}));
 assert.deepEqual(bOnly.items.map(r=>r.id),[otherCustomerBundle]);
 const secondLotNo=(await api('/v261/lots/suggestion','logistics_field_operator')).lot_no;
 const validWork=await P.approved(planApi,cu,plan.id,secondLotNo);
 const wrongWork=await P.approved(planApi,cu,planB.id,P.batch(cu,89));
 const selection={planned_location_id:location.id,items:[{bundle_id:other.id,sample_required:false}]};
 const rejected=await request('/v261/lots','logistics_field_operator',{...selection,preparation_plan_id:wrongWork.id});
 assert.equal(rejected.statusCode,409,rejected.body);
 assert.equal((await c.query('SELECT count(*)::int n FROM reservations WHERE bundle_id=$1 AND released_at IS NULL',[other.id])).rows[0].n,0);
 const reprepare=await api('/v261/lots','logistics_field_operator',{...selection,preparation_plan_id:validWork.id});
 assert(reprepare.id!==lot.id);
 assert.equal((await c.query('SELECT count(*)::int n FROM reservations WHERE bundle_id=$1 AND released_at IS NULL',[other.id])).rows[0].n,1);
 const reservedInP3=(await api('/stock-map?'+new URLSearchParams({project_id:f.project,warehouse_id:f.warehouse,
  bundle_no:otherNumber}))).locations.find(x=>x.id===p3.location_id).matched.customer_batch_groups[0];
 assert.equal(reservedInP3.batch_no,reprepare.lot_no);
 assert.equal(reservedInP3.active_preparation,true);
 assert.equal(reservedInP3.leftover,false);
 const cancelled=await api('/v261/lots/'+reprepare.id+'/cancel','admin',{version:reprepare.version,note:'Synthetic cancellation after P3 reuse',current_state_verified:true,observation:'Bundle remains in P3'});
 assert.equal(cancelled.workflow_state,'CANCELLED');
 assert.equal((await c.query('SELECT location_id FROM bundles WHERE id=$1',[other.id])).rows[0].location_id,p3.location_id);
 assert.equal((await api(query(plan.id),'logistics_field_operator')).total,1);
 steps.push('P3 supervised release, repeat approval, scoped map, cross-customer refusal, same-customer reuse and cancellation');
 steps.push('independent approvals, idempotent final inventory deduction, outbound report and Excel agreement');
 await api('/receipts','production_operator',{project_id:f.project,lines:[{...E.receiptBundle(today,seq,2),sheets_per_bundle:48,inbound_at:new Date().toISOString()}]});
 const uiWorkPlan=await P.approved(planApi,cu,plan.id,P.batch(cu,99));
 const previewInvoice='/export-permits/options?'+new URLSearchParams({sales_plan_id:plan.id,invoice_preview_id:sameDay.id,planned_load_date:today});
 assert.equal((await api(previewInvoice)).invoice_preview,sameDay.proforma_no+'-01');
 // Keep the legacy padded number verbatim and continue from its numeric suffix.
 const historical=sameDay.proforma_no+'-000099';
 await c.query('INSERT INTO loading_plan_groups(sales_plan_id,name,invoice_no,created_by) VALUES($1,$2,$3,$4)',[plan.id,'Synthetic historical numbering',historical,f.accounts.find(a=>a.role==='admin').id]);
 assert.equal((await api(previewInvoice)).invoice_preview,sameDay.proforma_no+'-100');
 const ready=[];
 let pendingForLoading;
 for(const [i,code] of ['P1-02','P1-03'].entries()){
  const {rows:[slot]}=await c.query(`INSERT INTO locations(project_id,warehouse_id,code,map_cell_code,map_usage)
   VALUES($1,$2,$3,$3,'FORMAL') ON CONFLICT(project_id,code) DO UPDATE SET map_cell_code=EXCLUDED.map_cell_code,map_usage='FORMAL' RETURNING id`,[f.project,f.warehouse,code]);
  const fresh=E.receiptBundle(today,seq,3+i),freshNo=fresh.bundle_no;
  const inbound=await api('/receipts','production_operator',{project_id:f.project,lines:[{...lines[0],...fresh}]});
  const sent=await api('/receipts/'+inbound.id+'/submit','production_operator',{version:inbound.version});
  await api('/receipts/'+inbound.id+'/confirm','production_manager',{version:sent.version});
  const {rows:[unit]}=await c.query('SELECT id FROM bundles WHERE bundle_no=$1',[freshNo]);
  const work=await P.approved(planApi,cu,plan.id,P.batch(cu,90+i));
  let batch=await api('/v261/lots','logistics_field_operator',{preparation_plan_id:work.id,planned_location_id:slot.id,items:[{bundle_id:unit.id,sample_required:false}]});
  batch=await api('/v261/lots/'+batch.id,'logistics_field_operator');
  batch=(await api('/v262/lots/'+batch.id+'/weigh','logistics_field_operator',{version:batch.version,items:batch.items.map(b=>({bundle_id:b.id,item_version:b.item_version,gross_weight:'2.0350',seal_no:'V475-CONCURRENT-'+seq+'-'+i}))})).lot;
  batch=await api('/v261/lots/'+batch.id+'/submit','logistics_field_operator',{version:batch.version});
  if(i===0)pendingForLoading=batch;
  else await api('/v261/lots/'+batch.id+'/approve','site_supervisor',{version:batch.version,all_weighed_and_stored:true});
  ready.push(batch.id);
 }
 const trucks=new(require('exceljs').Workbook)(),sheet=trucks.addWorksheet('Dispatch');
 const plates=['V475-A-'+seq,'V475-B-'+seq];sheet.addRows([['Horse','Trailer','Capacity','Transporter','Destination'],
  ...plates.map((plate,i)=>[plate,'V475-T-'+i+'-'+seq,30,'Synthetic Carrier','Synthetic Depot'])]);
 const upload={file_name:'synthetic-v475.xlsx',file_base64:Buffer.from(await trucks.xlsx.writeBuffer()).toString('base64')};
 const validated=await api(dispatchPath+'/import-preview','admin',upload);
 await api(dispatchPath,'admin',{...upload,preview_sha256:validated.file_sha256});
 const candidates=(await api(dispatchPath+'?shipment_month='+shipment_month)).vehicles,readyArrivals=[];
 for(const [i,truck] of plates.entries()){
  const vehicle=candidates.find(item=>item.truck_no===truck);
  readyArrivals.push(await api('/loading-plans/arrivals/'+vehicle.id,'admin',{...arrivalBody,trailer_one:'V475-T-'+i+'-'+seq,driver_name:'Synthetic V475 Driver '+i,passport_no:'Synthetic V475 Passport '+i}));
 }
 const submittedTooSoon=await request('/loading-plans/unified','admin',{...planBody,license_id:sameDay.id,
  arrival_id:readyArrivals[0].id,allocation_ids:[pendingForLoading.id]});
 assert.equal(submittedTooSoon.statusCode,409,submittedTooSoon.body);
 assert.match(submittedTooSoon.json().error,/已审核完成/);
 await c.query('BEGIN');
 try{
  const actor=f.accounts.find(a=>a.role==='admin').id;
  const {rows:[group]}=await c.query('INSERT INTO loading_plan_groups(sales_plan_id,name,created_by,invoice_no) VALUES($1,$2,$3,$4) RETURNING id',
   [plan.id,'Synthetic preparation guard test',actor,'SYNTH-GUARD-'+seq]);
  const {rows:[document]}=await c.query('INSERT INTO loading_plan_documents(group_id,created_by,planned_load_date,arrival_required) VALUES($1,$2,$3,false) RETURNING id',
   [group.id,actor,today]);
  await assert.rejects(c.query('INSERT INTO loading_plan_lots(document_id,allocation_id) VALUES($1,$2)',[document.id,pendingForLoading.id]),
   /只能新增已审核完成的备货批次/);
 }finally{await c.query('ROLLBACK');}
 await api('/v261/lots/'+pendingForLoading.id+'/approve','site_supervisor',{version:pendingForLoading.version,all_weighed_and_stored:true});
 const tightPermit=await api('/export-permits','sales_operator',{contract_id:contract.id,applied_on:today,
  proforma_no:'SYNTH-LAST-QUOTA-'+seq,quantity:'2.0325'});
 const tightPath='/export-permits/'+tightPermit.id;
 const issueTight=await api(tightPath+'/actions','sales_operator',{version:tightPermit.version,action:'ISSUE',
  reason:'Synthetic last-balance race',payload:{license_no:'SYNTH-TIGHT-'+seq,valid_from:today,valid_until:today}});
 await api(tightPath+'/actions/'+issueTight.id,'sales_manager',{decision:'APPROVED',note:'Synthetic last-balance race'});
 const finalCapacity=await Promise.all(ready.map((id,i)=>request('/loading-plans/unified',
  i===0?'admin':'logistics_manager',{...planBody,license_id:tightPermit.id,arrival_id:readyArrivals[i].id,allocation_ids:[id]})));
 assert.deepEqual(finalCapacity.map(result=>result.statusCode).sort(),[200,409],finalCapacity.map(result=>result.body).join(' '));
 const winner=finalCapacity.find(result=>result.statusCode===200).json();
 assert.match(finalCapacity.find(result=>result.statusCode===409).json().error,/可分配额度不足/);
 const exhausted=await api(tightPath);
 assert.equal(Number(exhausted.reserved),2.0325);
 assert.equal(Number(exhausted.available),0);
 assert.deepEqual(exhausted.allocations.map(allocation=>allocation.plan_id),[winner.id]);
 await api('/loading-plan-documents/'+winner.id+'/cancel','admin',{version:winner.version,reason:'Synthetic quota release after racing plans'});
 const released=await api(tightPath);
 assert.equal(Number(released.available),2.0325);
 assert.equal(released.allocations[0].state,'RELEASED');
 steps.push('two independent loading-plan operators cannot exceed the final licence balance; cancellation restores it once');
 const concurrent=await Promise.all(ready.map((id,i)=>request('/loading-plans/unified','admin',{...planBody,license_id:sameDay.id,arrival_id:readyArrivals[i].id,allocation_ids:[id]})));
 E.save('v491-quota-race-results.json',{status:'PASS',syntheticOnly:true,roles:['admin','logistics_manager'],
  responses:finalCapacity.map(r=>r.statusCode),limitMt:exhausted.quantity,reservedMt:exhausted.reserved,
  availableAfterRaceMt:exhausted.available,availableAfterCancelMt:released.available,
  keptInvoiceNo:winner.invoice_no,afterCancel:released.allocations[0].state});
 assert.deepEqual(concurrent.map(response=>response.statusCode),[200,200],concurrent.map(response=>response.body).join(' '));
 assert.deepEqual(concurrent.map(response=>response.json().invoice_no).sort(),[sameDay.proforma_no+'-100',sameDay.proforma_no+'-101']);
 assert.equal((await c.query('SELECT count(*)::int n FROM loading_plan_groups WHERE invoice_no=$1',[historical])).rows[0].n,1);
 steps.push('same-prefix invoice preview, legacy padded suffix, concurrent distinct loading plans, sequences above 99');
  const correctionBase='/v27/corrections',postedLoad=await api('/loads/'+load.id);
  const {rows:[returnLocation]}=await c.query("SELECT id FROM locations WHERE project_id=$1 AND map_usage='TEMPORARY' AND active ORDER BY code LIMIT 1",[f.project]);
  const returnRequest={loading_id:load.id,version:postedLoad.version,kind:'RETURN_OUTBOUND',reason:'Synthetic physical return evidence',
   details:{return_location_id:returnLocation.id,physical_return_verified:true,physical_evidence:'Synthetic inspection recorded'}};
  const body=row=>({version:row.version,reason:'Synthetic return approval evidence'});
  const stage=async(row,action,role='admin',status=200)=>api(correctionBase+'/'+row.id+'/'+action,role,body(row),status);
  const supervisor=f.accounts.find(account=>account.role==='site_supervisor');
  const added=(await c.query("INSERT INTO role_permissions VALUES('site_supervisor','load:write') ON CONFLICT DO NOTHING")).rowCount;
  try{
   if(added)await signIn(supervisor);
   const staffRequest=await api(correctionBase,'site_supervisor',returnRequest);
   const approved=await stage(staffRequest,'authorize');
   await stage(approved,'verify-return','site_supervisor',409);
   await stage(approved,'reject');
  }finally{
   if(added){
    await c.query("DELETE FROM role_permissions WHERE role_code='site_supervisor' AND permission_code='load:write'");
    await signIn(supervisor);
   }
  }
  const loadPath='/loads/'+load.id,lotPath='/v261/lots/'+lot.id;
  const snapshotLoad=async ()=>(await c.query('SELECT status,workflow_state,actual_departed_at,manager_at FROM loading_orders WHERE id=$1',[load.id])).rows[0];
  const outboundByDate='/v34/overview?'+new URLSearchParams({project_id:f.project,customer_id:customer.id,from:postedLoad.outbound_date,to:postedLoad.outbound_date});
  const previousLoad=await snapshotLoad(),previousLot=await api(lotPath),previousOutbound=(await api(outboundByDate)).outbound;
  const {rows:[originalItem]}=await c.query('SELECT reservation_id,original_weight,seal_no_snapshot,sheets_snapshot FROM loading_items WHERE loading_id=$1 AND bundle_id=$2',[load.id,bundle.id]);
  const {rows:[originalReservation]}=await c.query('SELECT * FROM reservations WHERE id=$1',[originalItem.reservation_id]);
  const snapshotRemainder=async ()=>(await c.query('SELECT to_jsonb(b) bundle,to_jsonb(p3) custody FROM bundles b LEFT JOIN copper_leftover_custody p3 ON p3.bundle_id=b.id WHERE b.id=$1',[other.id])).rows[0];
  const previousRemainder=await snapshotRemainder();

  const adminRequest=await api(correctionBase,'admin',returnRequest);
  await stage(adminRequest,'verify-return','admin',409);
  const authorized=await stage(adminRequest,'authorize');
  assert.equal(authorized.status,'AUTHORIZED');
  await stage(authorized,'apply','admin',409);
  const verified=await stage(authorized,'verify-return');
  assert.equal(verified.status,'RETURN_VERIFIED');
  assert.equal(verified.authorized_by,adminRequest.requested_by);
  assert.equal(verified.verified_by,adminRequest.requested_by);
  assert.equal((await api(loadPath)).workflow_state,'OUTBOUND');
  assert.equal((await api('/bundles/'+encodeURIComponent(number))).physical_status,'OUTBOUND');
  assert.equal((await api(lotPath)).workflow_state,previousLot.workflow_state);
  assert.deepEqual((await api(outboundByDate)).outbound,previousOutbound);
  assert.equal((await c.query("SELECT count(*)::int n FROM inventory_events WHERE after_data->>'correction_id'=$1",[verified.id])).rows[0].n,0);

  const applied=await stage(verified,'apply');
  assert.equal(applied.status,'APPLIED');
  await stage(verified,'apply','admin',409);
  const updatedCorrection=await api(correctionBase+'/'+applied.id);
  assert.equal(updatedCorrection.preparation_recovery.state,'RESTORED');
  assert.deepEqual(updatedCorrection.preparation_recovery.allocation_ids,[lot.id]);
  for(const action of ['REQUEST','authorize','verify-return','apply','restore-preparation'])
   assert(updatedCorrection.steps.some(step=>step.action===action),action);
  const returnedLoad=await api(loadPath);
  assert.equal(returnedLoad.status,'REVERSED');
  assert.equal(returnedLoad.workflow_state,'REVERSED');
  assert.deepEqual(await snapshotLoad(),previousLoad,'The original posted outbound record stays available for audit');
  assert.equal(returnedLoad.items.find(row=>row.id===bundle.id).seal_no,originalItem.seal_no_snapshot);
  const returnedList=await api('/v34/lists/loads?'+new URLSearchParams({search:load.code,status:'REVERSED'}));
  assert(returnedList.items.some(row=>row.id===load.id&&row.status==='REVERSED'));
  assert(!(await api('/v34/lists/loads?'+new URLSearchParams({search:load.code,status:'OUTBOUND'}))).items.some(row=>row.id===load.id));
  assert(!(await api(bpPath)).items.some(row=>row.source_ids.includes(load.id)));
  const returnedBP=bpPath+'/'+bpDoc.id;
  assert.equal((await api(returnedBP)).source_pending,true);
  assert.equal((await api(bpPath+'?'+new URLSearchParams(archiveFilters))).documents[0].source_pending,true);
  assert.equal((await request(returnedBP+'/print')).statusCode,409);
  assert.equal((await request(returnedBP+'/excel?revision=2')).statusCode,409);
  assert.equal((await request(returnedBP+'/print?revision=1')).statusCode,200);
  assert(!(await api(salesPath)).posted_batches.some(row=>row.loading_id===load.id));
  assert.equal((await api(outboundByDate)).outbound.vehicles,previousOutbound.vehicles-1);
  assert.equal((await c.query('SELECT count(*)::int n FROM sales_invoice_confirmations WHERE loading_id=$1',[load.id])).rows[0].n,1);

  const reopened=await api(lotPath,'logistics_field_operator');
  assert.equal(reopened.lot_no,previousLot.lot_no);
  assert.equal(reopened.workflow_state,'RECTIFY');
  assert.equal(reopened.status,'LOCKED');
  assert.equal(reopened.quantities.original_count,2);
  assert.equal(reopened.quantities.effective_count,1);
  assert.equal(reopened.quantities.released_count,1);
  assert.equal(reopened.quantities.loaded_count,0);
  assert.equal(reopened.quantities.outbound_count,0);
  const reopenedRow=reopened.items.find(row=>row.id===bundle.id);
  assert.equal(reopenedRow.location_id,returnLocation.id);
  assert.equal(reopenedRow.seal_no,originalItem.seal_no_snapshot);
  assert.equal(Number(reopenedRow.net_weight),Number(originalItem.original_weight));
  assert.equal(reopenedRow.active_assignment,true);
  assert.equal(reopened.items.find(row=>row.id===other.id).active_assignment,false);
  assert.deepEqual(await snapshotRemainder(),previousRemainder,'Unloaded P3 stock and custody must stay unchanged');
  const actualReturn=(await api('/inventory?'+new URLSearchParams({search:number}))).items.find(row=>row.id===number);
  assert.equal(actualReturn.inventory_state_code,'PREPARATION_LOCKED');
  const {rows:currentReservations}=await c.query('SELECT id,bundle_id,weight FROM reservations WHERE allocation_id=$1 AND released_at IS NULL',[lot.id]);
  assert.equal(currentReservations.length,1);
  assert.equal(currentReservations[0].bundle_id,bundle.id);
  assert.notEqual(currentReservations[0].id,originalReservation.id);
  assert.equal(Number(currentReservations[0].weight),Number(originalReservation.weight));
  assert.deepEqual((await c.query('SELECT * FROM reservations WHERE id=$1',[originalReservation.id])).rows[0],originalReservation);
  assert.equal((await c.query('SELECT count(*)::int n FROM lot_location_claims WHERE allocation_id=$1 AND location_id=$2 AND released_at IS NULL',[lot.id,location.id])).rows[0].n,1);
  assert.equal((await c.query('SELECT count(*)::int n FROM loading_plan_lot_locks WHERE allocation_id=$1',[lot.id])).rows[0].n,0);
  assert((await c.query('SELECT cancelled_at FROM loading_plan_documents WHERE id=$1',[document.id])).rows[0].cancelled_at);
  const {rows:returnEvents}=await c.query("SELECT bundle_id,physical_delta,after_data FROM inventory_events WHERE event_type='REVERSAL' AND after_data->>'correction_id'=$1",[applied.id]);
  assert.equal(returnEvents.length,1);
  assert.equal(returnEvents[0].bundle_id,bundle.id);
  assert.equal(Number(returnEvents[0].physical_delta),Number(originalItem.original_weight));
  assert.equal(returnEvents[0].after_data.location_id,returnLocation.id);
  assert(!(await api(choices)).items.some(row=>row.id===lot.id),'A returned preparation requires reapproval before planning another loading');

  const reweighed=(await api('/v262/lots/'+lot.id+'/weigh','logistics_field_operator',{version:reopened.version,
   items:[{bundle_id:bundle.id,item_version:reopenedRow.item_version,gross_weight:'2.0400',seal_no:'SYNTH-RETURN-'+seq}],note:'Synthetic return reweigh evidence'})).lot;
  const reSubmitted=await api(lotPath+'/submit','logistics_field_operator',{version:reweighed.version});
  await api(lotPath+'/approve','site_supervisor',{version:reSubmitted.version,all_weighed_and_stored:true});
  assert.equal((await api(choices)).items.find(row=>row.id===lot.id)?.bundle_count,1);
  const returnPlate='SYNTH-RETURN-'+seq,returnBook=new(require('exceljs').Workbook)();
  returnBook.addWorksheet('Dispatch').addRows([['Horse','Capacity','Transporter','Destination'],[returnPlate,30,'Synthetic Carrier','Synthetic Depot']]);
  const returnFile={file_name:'synthetic-return-rebook.xlsx',file_base64:Buffer.from(await returnBook.xlsx.writeBuffer()).toString('base64')};
  const returnFilePreview=await api(dispatchPath+'/import-preview','admin',returnFile);
  await api(dispatchPath,'admin',{...returnFile,preview_sha256:returnFilePreview.file_sha256});
  const returnVehicle=(await api(dispatchPath)).vehicles.find(row=>row.truck_no===returnPlate);
  const nextArrival=await api('/loading-plans/arrivals/'+returnVehicle.id,'admin',{...arrivalBody,trailer_one:returnPlate+'-TR',
   driver_name:'Synthetic return shipment driver '+seq,passport_no:'Fresh return shipment passport '+seq});
  const nextDocument=await api('/loading-plans/unified','admin',{...planBody,license_id:sameDay.id,arrival_id:nextArrival.id,return_from:document.id});
  assert.notEqual(nextDocument.id,document.id);
  const nextLoad=await api('/v31/loads','admin',{document_id:nextDocument.id,document_version:nextDocument.version,bundle_ids:[bundle.id]});
  assert.notEqual(nextLoad.id,load.id);
  const {rows:[nextLoadingItem]}=await c.query('SELECT active,reservation_id,seal_no_snapshot FROM loading_items WHERE loading_id=$1 AND bundle_id=$2',[nextLoad.id,bundle.id]);
  assert.equal(nextLoadingItem.active,true);
  assert.equal(nextLoadingItem.reservation_id,currentReservations[0].id);
  assert.equal(nextLoadingItem.seal_no_snapshot,'SYNTH-RETURN-'+seq);
  assert.deepEqual(await snapshotRemainder(),previousRemainder);
  assert.equal((await api(loadPath)).items.find(row=>row.id===bundle.id).seal_no,originalItem.seal_no_snapshot);
  steps.push('copper formal return preserves original outbound evidence, reopens only returned preparation stock and allows independent reapproval');
  let postedAgain=nextLoad;
  for(const [action,role,fields]of [['approve','site_supervisor',{}],['depart','logistics_field_operator',{actual_departure:true,outbound_date:today}],
   ['logistics-approve','logistics_manager',{}]])
   postedAgain=await api('/v26/loads/'+nextLoad.id+'/'+action,role,{version:postedAgain.version,...fields});
  await api(returnedBP+'/sync','admin',{revision:2},409);
  assert.equal((await api(returnedBP)).revision,2);
  postedAgain=await api('/v26/loads/'+nextLoad.id+'/manager-approve','production_manager',{version:postedAgain.version});
  const updatedBP=await api(returnedBP);
  assert.equal(updatedBP.number,bpDoc.document_no);
  assert.deepEqual(updatedBP.source_ids,[nextLoad.id]);
  assert.deepEqual(updatedBP.versions.map(row=>row.revision),[3,2,1]);
  assert.equal(updatedBP.source_pending,false);
  assert.equal(updatedBP.header.border,'Mokambo');
  const refreshedRow=(await api(returnedBP+'/batches')).items[0];
  assert.equal(Number(refreshedRow.net_mt),2.0375);
  assert.equal(Number(refreshedRow.gross_mt),2.04);
  assert.equal(refreshedRow.truck,returnPlate);
  assert.match((await request(returnedBP+'/print')).body,/>2\.038</);
  const bpExcel=new(require('exceljs').Workbook)();
  await bpExcel.xlsx.load((await request(returnedBP+'/excel')).rawPayload);
  const bpExcelValues=bpExcel.worksheets[0].getSheetValues().flat();
  assert(bpExcelValues.includes(2.038));
  assert(!bpExcelValues.includes(2.0375));
  assert(bpExcelValues.includes(2.04));
  const priorExcel=new(require('exceljs').Workbook)();
  await priorExcel.xlsx.load((await request(returnedBP+'/excel?revision=1')).rawPayload);
  const tonnes=require('../../dist/tonnes.js');
  const priorNet=Number(tonnes.fixed(tonnes.scaled(bpRows[0].net_mt,3),3));
  assert(priorExcel.worksheets[0].getSheetValues().flat().includes(priorNet));
  assert.match((await request(returnedBP+'/print?revision=2')).body,/Mokambo/);
  const keepRequest=await api(correctionBase,'admin',{...returnRequest,loading_id:nextLoad.id,version:postedAgain.version,
   details:{return_target:'PREPARED',physical_return_verified:true,physical_evidence:'Synthetic physical return to the original preparation slot'}});
  const keepApplied=await stage(await stage(await stage(keepRequest,'authorize'),'verify-return'),'apply');
  const savedPrepared=await api(lotPath);
  assert.equal(savedPrepared.workflow_state,'PREPARED');
  assert.equal(savedPrepared.items.find(row=>row.id===bundle.id).location_id,lot.planned_location_id);
  assert.equal((await api(correctionBase+'/'+keepApplied.id)).preparation_recovery.state,'RESTORED');
  const {rows:[delta]}=await c.query("SELECT count(*)::int n,sum(physical_delta)::text mt FROM inventory_events WHERE event_type='REVERSAL' AND after_data->>'correction_id'=$1",[keepApplied.id]);
  assert.equal(delta.n,1);
  assert.equal(Number(delta.mt),2.0375);
  assert.equal(savedPrepared.reopen_mode,'RETURNED');
  const reopenRequest={version:savedPrepared.version,note:'Verified stock issue return for a corrected weight'};
  await api(lotPath+'/reopen','logistics_field_operator',reopenRequest,403);
  await api(lotPath+'/reopen','site_supervisor',{...reopenRequest,note:' '},409);
  const reopenedReturn=await api(lotPath+'/reopen','site_supervisor',reopenRequest);
  assert.equal(reopenedReturn.workflow_state,'RECTIFY');
  const correctionLot=await api(lotPath,'logistics_field_operator');
  const correctedRow=correctionLot.items.find(row=>row.id===bundle.id);
  const correctedWeight=(await api('/v262/lots/'+lot.id+'/weigh','logistics_field_operator',{version:correctionLot.version,
   items:[{bundle_id:bundle.id,item_version:correctedRow.item_version,gross_weight:'2.0700',seal_no:'SYNTH-REWEIGH-'+seq}]})).lot;
  const awaitingReapproval=await api(lotPath+'/submit','logistics_field_operator',{version:correctedWeight.version});
  await api(lotPath+'/approve','site_supervisor',{version:awaitingReapproval.version,all_weighed_and_stored:true});
  assert.equal(Number((await api(lotPath)).items.find(row=>row.id===bundle.id).gross_weight),2.07);
  const {rows:[archivedItem]}=await c.query('SELECT original_weight FROM loading_items WHERE loading_id=$1 AND bundle_id=$2',[nextLoad.id,bundle.id]);
  assert.equal(Number(archivedItem.original_weight),2.0375);
  const preparedDocument=await api('/loading-plans/unified','admin',{...planBody,license_id:sameDay.id,
   arrival_id:nextArrival.id,return_from:nextDocument.id});
  const preparedLoad=await api('/v31/loads','admin',{document_id:preparedDocument.id,document_version:preparedDocument.version,bundle_ids:[bundle.id]});
  const reservedForLoading=await api(lotPath);
  assert.equal(reservedForLoading.reopen_mode,null);
  await api(lotPath+'/reopen','site_supervisor',{...reopenRequest,version:reservedForLoading.version},409);
  steps.push('a posted shipment can return directly to the original prepared slot with exactly one reversal and be planned again');

  // Commit the old return implementation first so the evidence cases use separate inventory revisions.
  const legacyDocument=concurrent[0].json(),legacyAllocation=ready[0];
  const {rows:[legacyBundle]}=await c.query('SELECT b.id,b.bundle_no FROM allocation_items i JOIN bundles b ON b.id=i.bundle_id WHERE i.allocation_id=$1',[legacyAllocation]);
  let legacyLoad=await api('/v31/loads','admin',{document_id:legacyDocument.id,document_version:legacyDocument.version,bundle_ids:[legacyBundle.id]});
  for(const [action,role,extra]of [['approve','site_supervisor',{}],['depart','logistics_field_operator',{actual_departure:true,outbound_date:today}],
   ['logistics-approve','logistics_manager',{}],['manager-approve','production_manager',{}]])
   legacyLoad=await api('/v26/loads/'+legacyLoad.id+'/'+action,role,{version:legacyLoad.version,...extra});
  const legacyRequest=await api(correctionBase,'admin',{...returnRequest,loading_id:legacyLoad.id,version:legacyLoad.version});
  const legacyVerified=await stage(await stage(legacyRequest,'authorize'),'verify-return');
  const repairActor=f.accounts.find(account=>account.role==='admin').id,legacyCorrectionPath=correctionBase+'/'+legacyRequest.id;
  const {rows:[legacyApplied]}=await c.query("SELECT * FROM v32_prior_correction_action($1,$2,$3,'apply',$4)",
   [repairActor,legacyVerified.id,legacyVerified.version,'Synthetic legacy posting before preparation recovery was available']);
  assert.equal(legacyApplied.status,'APPLIED');
  const evidenceState=async ()=>(await c.query('SELECT copper_return_preparation_state($1) AS recovery',[legacyApplied.id])).rows[0].recovery;
  const trace=async ()=>(await c.query("SELECT (SELECT count(*)::int FROM inventory_events WHERE event_type='REVERSAL' AND after_data->>'correction_id'=$1) AS returns,(SELECT count(*)::int FROM reservations WHERE bundle_id=$2 AND released_at IS NULL) AS reserved",[legacyApplied.id,legacyBundle.id])).rows[0];
  assert.equal((await evidenceState()).state,'READY');
  assert.deepEqual(await trace(),{returns:1,reserved:0});

  async function expectUnchangedBlocked(change,reason,recheckable=false){
   await c.query('BEGIN');
   try{
    await change();
    const state=await evidenceState();
    assert.equal(state.state,'BLOCKED',JSON.stringify(state));
    assert.equal(state.blocker,'RETURNED_STOCK_CHANGED');
    assert(state.stock_blockers.some(row=>row.bundle_no===legacyBundle.bundle_no&&row.reason===reason),JSON.stringify(state));
    const initial=await trace();
    const {rows:[attempt]}=await c.query('SELECT copper_restore_return_with_plan($1,$2,$3,$4) recovery',
     [repairActor,legacyApplied.id,legacyApplied.version,'Synthetic blocked recovery diagnostic']);
    assert.deepEqual(attempt.recovery,state);
    assert.deepEqual(await trace(),initial);
    const {rows:[{evidence}]}=await c.query('SELECT copper_return_recheck_evidence($1) evidence',[legacyApplied.id]);
    assert.equal(!!evidence,recheckable);
   }finally{await c.query('ROLLBACK');}
  }
  const {rows:[returnLot]}=await c.query('SELECT planned_location_id FROM allocations WHERE id=$1',[legacyAllocation]);
  await expectUnchangedBlocked(async()=>{
   for(const target of [returnLot.planned_location_id,returnLocation.id]){
    const {rows:[move]}=await c.query('INSERT INTO stock_moves(project_id,customer_id,target_location_id,reason,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id',
     [f.project,customer.id,target,'Synthetic movement away from and back to the return area',repairActor]);
    await c.query('INSERT INTO stock_move_items SELECT $1,id,location_id,version FROM bundles WHERE id=$2',[move.id,legacyBundle.id]);
    await c.query('SELECT confirm_stock_move($1,$2)',[repairActor,move.id]);
   }
  },'SUBSEQUENT_STOCK_ACTIVITY');
  async function cancelLaterLot(withWeighing){
   const {rows:[newLot]}=await c.query('SELECT * FROM v261_create($1,$2,$3,$4,$5)',
    [repairActor,plan.id,blockedWork.batch_no,returnLot.planned_location_id,JSON.stringify([{bundle_id:legacyBundle.id,sample_required:false}])]);
   if(withWeighing)await c.query("INSERT INTO lot_work_history(allocation_id,bundle_id,action,actor_id) VALUES($1,$2,'WEIGH',$3)",
    [newLot.id,legacyBundle.id,repairActor]);
   await c.query("SELECT v261_lot_action($1,$2,$3,'cancel',$4)",[repairActor,newLot.id,newLot.version,
    {note:'Synthetic later preparation cancelled',current_state_verified:true,observation:'Original physical return location unchanged'}]);
   assert.equal((await trace()).reserved,0);
  }
  await expectUnchangedBlocked(()=>cancelLaterLot(false),'SUBSEQUENT_STOCK_ACTIVITY',true);
  await expectUnchangedBlocked(()=>cancelLaterLot(true),'SUBSEQUENT_STOCK_ACTIVITY');
  await expectUnchangedBlocked(async()=>{
   const {rows:[exception]}=await c.query(`INSERT INTO inventory_exceptions(project_id,warehouse_id,customer_id,bundle_no,
    category,source_key,related_kind,description,responsible_id,created_by)
    VALUES($1,$2,$3,$4,'WEIGHT','synthetic-return-weight','bundle','Synthetic pending stock adjustment',$5,$5) RETURNING id`,
    [f.project,f.warehouse,customer.id,legacyBundle.bundle_no,repairActor]);
   const {rows:[adjustment]}=await c.query('INSERT INTO stock_adjustments(project_id,exception_id,reason,created_by) VALUES($1,$2,$3,$4) RETURNING id',
    [f.project,exception.id,'Synthetic pending stock adjustment',repairActor]);
   await c.query(`INSERT INTO adjustment_lines(adjustment_id,bundle_no,kind,before_data,after_data,expected_version)
    SELECT $1,bundle_no,'WEIGHT',to_jsonb(b),jsonb_build_object('net_weight',net_weight+1),version FROM bundles b WHERE id=$2`,[adjustment.id,legacyBundle.id]);
  },'STOCK_ADJUSTMENT_PENDING');
  await expectUnchangedBlocked(async()=>{
   // Synthetic later stock-issue evidence, while the current stock happens to match the old snapshot.
   await c.query(`INSERT INTO inventory_events(bundle_id,event_type,physical_delta,actor_id,before_data,after_data)
    SELECT id,'OUTBOUND',-net_weight,$2,to_jsonb(b),jsonb_build_object('loading_id',$3::uuid) FROM bundles b WHERE id=$1`,
   [legacyBundle.id,repairActor,nextLoad.id]);
  },'SUBSEQUENT_STOCK_ACTIVITY');
  await expectUnchangedBlocked(async()=>{
   await c.query('ALTER TABLE inventory_events DISABLE TRIGGER immutable_events');
   await c.query("UPDATE inventory_events SET after_data=after_data-'correction_id' WHERE event_type='REVERSAL' AND after_data->>'correction_id'=$1",[legacyApplied.id]);
  },'RETURN_EVIDENCE_MISSING');
  await expectUnchangedBlocked(async()=>{
   await c.query('ALTER TABLE inventory_events DISABLE TRIGGER event_revision');
   await c.query(`INSERT INTO inventory_events(bundle_id,event_type,physical_delta,actor_id,before_data,after_data,revision_id,occurred_at)
    SELECT bundle_id,event_type,physical_delta,actor_id,before_data,after_data,revision_id,occurred_at
    FROM inventory_events WHERE event_type='REVERSAL' AND after_data->>'correction_id'=$1`,[legacyApplied.id]);
  },'RETURN_EVIDENCE_MISSING');

  const {rows:[beforeMetadata]}=await c.query('SELECT version,sheets_per_bundle,physical_status,location_id,net_weight FROM bundles WHERE id=$1',[legacyBundle.id]);
  const bundleCorrectionPath='/bundles/'+legacyBundle.id+'/corrections';
  const sheetCorrection=await api(bundleCorrectionPath,'admin',{version:beforeMetadata.version,
   changes:{sheets_per_bundle:beforeMetadata.sheets_per_bundle+1},reason:'Synthetic approved metadata-only correction after return'});
  await api(bundleCorrectionPath+'/'+sheetCorrection.id+'/review','admin',{decision:'APPROVED',note:'Verified corrected paper label'});
  assert.equal((await api(legacyCorrectionPath)).preparation_recovery.state,'READY');
  const seal='SYNTH-LEGACY-RETURN-'+seq;
  const sealCorrection=await api(bundleCorrectionPath,'admin',{version:beforeMetadata.version+1,
   changes:{seal_no:seal},reason:'Synthetic approved seal correction after return'});
  await api(bundleCorrectionPath+'/'+sealCorrection.id+'/review','admin',{decision:'APPROVED',note:'Verified corrected seal label'});
  assert.equal((await api(legacyCorrectionPath)).preparation_recovery.state,'READY');
  const later=await api('/v261/lots','logistics_field_operator',{preparation_plan_id:blockedWork.id,
   planned_location_id:returnLot.planned_location_id,items:[{bundle_id:legacyBundle.id,sample_required:false}]});
  assert.equal((await api(legacyCorrectionPath)).preparation_recheck.offer,null);
  const revoked=await api('/v262/lots/'+later.id+'/revoke','logistics_field_operator',{version:later.version,
   reason:'Synthetic unused preparation cancellation',work_stopped:true,physical_state_verified:true,
   observation:'Inherited weighing only. No physical movement or loading.'});
  assert.equal(revoked.workflow_state,'CANCELLED');
  const getRecheck=role=>api(legacyCorrectionPath,role);
  const route=legacyCorrectionPath+'/preparation-rechecks';
  const draft=await getRecheck('site_supervisor'),offer=draft.preparation_recheck.offer;
  assert.equal(draft.preparation_recovery.state,'BLOCKED');
  assert(offer,JSON.stringify(draft.preparation_recovery));
  assert.equal(offer.evidence.bundles[0].bundle_no,legacyBundle.bundle_no);
  assert.deepEqual(offer.evidence.bundles[0].cycles.map(cycle=>cycle.allocation_id),[later.id]);
  assert.equal(offer.evidence.originals[0].id,legacyAllocation);
  const originalEvents=(await c.query('SELECT * FROM inventory_events WHERE bundle_id=$1 ORDER BY id',[legacyBundle.id])).rows;
  const laterReservation=(await c.query('SELECT * FROM reservations WHERE allocation_id=$1 AND bundle_id=$2',[later.id,legacyBundle.id])).rows[0];
  const requestBody=(doc,expected=doc.preparation_recheck.offer.evidence.bundles[0])=>({
   version:doc.version,reason:'Physical location and net weight verified',confirmed:true,token:doc.preparation_recheck.offer.token,
   measurements:{[expected.bundle_id]:{location_code:expected.location_code,net_weight:expected.net_weight}}
  });
  const draftBody=requestBody(draft);
  await api(route,'production_operator',draftBody,403);
  const weight=offer.evidence.bundles[0],wrongWeight=requestBody(draft,{...weight,net_weight:'999'});
  assert.equal((await api(route,'site_supervisor',wrongWeight,409)).code,'V27_RETURN_RECHECK_MEASUREMENTS');
  const wrongLocation=requestBody(draft,{...weight,location_code:'Another stock location'});
  assert.equal((await api(route,'site_supervisor',wrongLocation,409)).code,'V27_RETURN_RECHECK_MEASUREMENTS');
  await api(route,'site_supervisor',{...draftBody,confirmed:false},400);
  const oldAttempt=await api(route,'site_supervisor',draftBody);
  assert.equal(oldAttempt.state,'PENDING');
  assert.deepEqual(await trace(),{returns:1,reserved:0});
  const recheckReviewPath=id=>route+'/'+id+'/review';
  const reviewBody=(doc,decision='APPROVED')=>({version:doc.version,decision,confirmed:true,reason:'Reviewed physical checks and movement history'});
  const reviewed=await getRecheck('production_manager');
  assert.equal(reviewed.preparation_recheck.can_review,true);
  assert.equal(reviewed.preparation_recheck.evidence_current,true);
  assert((await api('/v34/ui461/tasks','production_manager')).pending.some(task=>task.id===oldAttempt.recheck_id&&task.kind==='RETURN_PREPARATION_REVIEW'));
  await api(recheckReviewPath(oldAttempt.recheck_id),'site_supervisor',reviewBody(reviewed),403);
  const correctedSheets=await api(bundleCorrectionPath,'admin',{version:beforeMetadata.version+2,
   changes:{sheets_per_bundle:beforeMetadata.sheets_per_bundle+2},reason:'Synthetic metadata changed while recovery was awaiting approval'});
  await api(bundleCorrectionPath+'/'+correctedSheets.id+'/review','admin',{decision:'APPROVED',note:'Confirmed actual sheet count'});
  const stale=await getRecheck('production_manager');
  assert.equal(stale.preparation_recheck.evidence_current,false);
  assert.equal((await api(recheckReviewPath(oldAttempt.recheck_id),'production_manager',reviewBody(stale),409)).code,'V27_RETURN_RECHECK_STALE');
  assert.equal((await api(recheckReviewPath(oldAttempt.recheck_id),'production_manager',reviewBody(stale,'REJECTED'))).state,'REJECTED');
  assert.deepEqual(await trace(),{returns:1,reserved:0});

  const nextRequest=await api(route,'site_supervisor',requestBody(await getRecheck('site_supervisor')));
  const waiting=await getRecheck('production_manager'),decision=reviewBody(waiting),reviewKey=crypto.randomUUID();
  await api(recheckReviewPath(nextRequest.recheck_id),'production_manager',{...decision,confirmed:false},400);
  const replies=await Promise.all([request(recheckReviewPath(nextRequest.recheck_id),'production_manager',decision,reviewKey),
   request(recheckReviewPath(nextRequest.recheck_id),'production_manager',decision,reviewKey)]);
  assert.deepEqual(replies.map(r=>r.statusCode),[200,200],replies.map(r=>r.body).join(' '));
  assert.deepEqual(replies[0].json(),replies[1].json());
  const {state:approvalState,preparation_recovery:repaired}=replies[0].json();
  assert.equal(approvalState,'APPROVED');
  assert.equal(repaired.state,'RESTORED');
  assert.deepEqual(repaired.allocation_ids,[legacyAllocation]);
  assert.deepEqual(await trace(),{returns:1,reserved:1});
  await api(recheckReviewPath(nextRequest.recheck_id),'production_manager',decision,409);
  assert.equal((await api('/v261/lots/'+legacyAllocation)).workflow_state,'RECTIFY');
  assert.deepEqual((await c.query('SELECT * FROM reservations WHERE id=$1',[laterReservation.id])).rows[0],laterReservation);
  const eventsAfter=(await c.query('SELECT * FROM inventory_events WHERE bundle_id=$1 ORDER BY id',[legacyBundle.id])).rows;
  assert.deepEqual(eventsAfter.slice(0,-1),originalEvents);
  assert.equal(eventsAfter.at(-1).event_type,'LOCK');
  assert.equal(Number(eventsAfter.at(-1).physical_delta),0);
  const history=await getRecheck('admin');
  assert.deepEqual(history.preparation_recheck.requests.map(r=>r.state),['APPROVED','REJECTED']);
  assert(history.steps.some(s=>s.action==='approve-preparation-recheck'));
  assert(!(await api('/v34/ui461/tasks','production_manager')).pending.some(task=>task.id===nextRequest.recheck_id));
  const {rows:[afterMetadata]}=await c.query('SELECT sheets_per_bundle,physical_status,location_id,net_weight FROM bundles WHERE id=$1',[legacyBundle.id]);
  assert.deepEqual(afterMetadata,{sheets_per_bundle:beforeMetadata.sheets_per_bundle+2,physical_status:beforeMetadata.physical_status,
   location_id:beforeMetadata.location_id,net_weight:beforeMetadata.net_weight});
  const restoredLegacyBundle=(await api('/v261/lots/'+legacyAllocation)).items.find(row=>row.id===legacyBundle.id);
  assert.equal(restoredLegacyBundle.seal_no,seal);
  assert.equal(restoredLegacyBundle.seal_valid,false);
  const activeLot=await api(lotPath,'logistics_field_operator');
  assert.equal(activeLot.preapproval.has_loading,true);
  assert.equal(activeLot.preapproval.can_revoke,false);

  const restoredPath='/v261/lots/'+legacyAllocation;
  const restored=await api(restoredPath,'logistics_field_operator');
  assert.equal(restored.preapproval.was_approved,true);
  assert.equal(restored.preapproval.has_active_approval,false);
  assert.equal(restored.preapproval.has_loading,false);
  assert.equal(restored.preapproval.can_reselect,true);
  const {rows:[workPlan]}=await c.query('SELECT id FROM preparation_plans WHERE allocation_id=$1',[legacyAllocation]);
  const issueHistory=async()=>(await c.query(`SELECT
   (SELECT to_jsonb(l) FROM loading_orders l WHERE l.id=$1) load,
   (SELECT to_jsonb(q) FROM outbound_corrections q WHERE q.id=$2) correction,
   (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.bundle_id) FROM loading_items i WHERE i.loading_id=$1) items`,
   [legacyLoad.id,legacyApplied.id])).rows[0];
  const originalIssueHistory=await issueHistory();
  const revokePath='/v262/lots/'+legacyAllocation+'/revoke';
  const revoke={version:restored.version,reason:'Synthetic wrong bundle in restored lot',work_stopped:true,
   physical_state_verified:true,observation:'Checked the returned bundle at its current physical location'};
  await api(revokePath,'production_operator',revoke,403);
  await api(revokePath,'logistics_field_operator',{...revoke,physical_state_verified:false},409);
  assert.deepEqual(await trace(),{returns:1,reserved:1});
  const cancelledReturn=await api(revokePath,'logistics_field_operator',revoke);
  assert.equal(cancelledReturn.reopened_preparation_plan_id,workPlan.id);
  assert.equal(cancelledReturn.workflow_state,'CANCELLED');
  await api(revokePath,'logistics_field_operator',revoke,409);
  assert.deepEqual(await trace(),{returns:1,reserved:0});
  const eventsAfterRevoke=(await c.query('SELECT * FROM inventory_events WHERE bundle_id=$1 ORDER BY id',[legacyBundle.id])).rows;
  assert.deepEqual(eventsAfterRevoke.slice(0,-1),eventsAfter);
  assert.equal(eventsAfterRevoke.at(-1).event_type,'UNLOCK');
  assert.equal(Number(eventsAfterRevoke.at(-1).physical_delta),0);
  assert(eventsAfterRevoke.at(-1).after_data.return_reservation_id);

  const candidate={...E.receiptBundle(today,seq,6),sheets_per_bundle:48,inbound_at:new Date().toISOString()};
  const rightReceipt=await api('/receipts','production_operator',{project_id:f.project,lines:[candidate]});
  const rightSubmitted=await api('/receipts/'+rightReceipt.id+'/submit','production_operator',{version:rightReceipt.version});
  await api('/receipts/'+rightReceipt.id+'/confirm','production_manager',{version:rightSubmitted.version});
  const {rows:[rightBundle]}=await c.query('SELECT id FROM bundles WHERE bundle_no=$1',[candidate.bundle_no]);
  const reselectedLot=await api('/v261/lots','logistics_field_operator',{preparation_plan_id:workPlan.id,
   planned_location_id:returnLot.planned_location_id,items:[{bundle_id:rightBundle.id,sample_required:false}]});
  assert.notEqual(reselectedLot.id,legacyAllocation);
  assert.equal(reselectedLot.lot_no,restored.lot_no);
  assert.deepEqual((await api('/v261/lots/'+reselectedLot.id)).items.map(row=>row.id),[rightBundle.id]);
  assert.deepEqual(await issueHistory(),originalIssueHistory);
  assert.deepEqual((await c.query('SELECT sheets_per_bundle,physical_status,location_id,net_weight FROM bundles WHERE id=$1',
   [legacyBundle.id])).rows[0],afterMetadata);
  steps.push('an approved metadata correction preserves eligibility for an older copper return, while real later inventory evidence blocks recovery per bundle');
  steps.push('revoked later preparation requires measured evidence, separate review and a fresh stock check before one audited restore');
  steps.push('a restored return can release the wrong bundle and reuse the lot number, while active loading remains protected');
 // The browser creates a new lot and must have its own vacant formal slot.
 let revisionLot=await api('/v261/lots/'+reselectedLot.id,'logistics_field_operator');
 revisionLot=(await api('/v262/lots/'+revisionLot.id+'/weigh','logistics_field_operator',{version:revisionLot.version,
  items:revisionLot.items.map(item=>({bundle_id:item.id,item_version:item.item_version,gross_weight:'2.0350',seal_no:'SYN-BP-SEAL-'+seq}))})).lot;
 revisionLot=await api('/v261/lots/'+revisionLot.id+'/submit','logistics_field_operator',{version:revisionLot.version});
 await api('/v261/lots/'+revisionLot.id+'/approve','site_supervisor',{version:revisionLot.version,all_weighed_and_stored:true});
 const bpPlan=await api('/loading-plans/unified','admin',{...planBody,license_id:sameDay.id,arrival_id:readyArrivals[0].id,
  allocation_ids:[revisionLot.id]});
 const revisionOrders=[];
 for(const [planned,allocationId] of [[concurrent[1].json(),ready[1]],[bpPlan,revisionLot.id]]){
  const {rows:[unit]}=await c.query('SELECT bundle_id FROM reservations WHERE allocation_id=$1 AND released_at IS NULL',[allocationId]);
  let freshLoad=await api('/v31/loads','admin',{document_id:planned.id,document_version:planned.version,bundle_ids:[unit.bundle_id]});
  for(const [action,role,extra] of [
   ['approve','site_supervisor',{}],['depart','logistics_field_operator',{actual_departure:true,outbound_date:today}],
   ['logistics-approve','logistics_manager',{}]
  ])freshLoad=await api('/v26/loads/'+freshLoad.id+'/'+action,role,{version:freshLoad.version,...extra});
  revisionOrders.push(freshLoad.id);
 }
 const bpOriginal=await api(bpPath+'/preview','admin',{ids:[revisionOrders[0]]});
 const activeAgency=await api(bpPath+'/agencies','admin',{project_id:f.project,name:'Synthetic BP revision agency'});
 const bpIssued=await api(bpPath,'admin',{...bpBody,ids:[revisionOrders[0]],token:bpOriginal.token,
  number:'SYN-BP-REVISE-'+seq,agency_id:activeAgency.id,agency_version:activeAgency.version});
 const bpCase=await require('./bp-lot-revision.cjs').verifyBatchRevision(api,request,
  (path,body,key)=>revise('PATCH',path,body,key),bpPath,bpIssued.id,revisionOrders[1]);
 assert.deepEqual((await c.query('SELECT source_ids FROM customs_bp_documents WHERE id=$1',[bpIssued.id])).rows[0].source_ids,[revisionOrders[0]]);
 steps.push('Copper BP reselects approved lots, releases removed assignments, and stores immutable outputs');
 const returnUnit=E.receiptBundle(today,seq,7);
 const returnInbound=await api('/receipts','production_operator',{project_id:f.project,lines:[{...lines[0],...returnUnit}]});
 const returnSubmitted=await api('/receipts/'+returnInbound.id+'/submit','production_operator',{version:returnInbound.version});
 await api('/receipts/'+returnInbound.id+'/confirm','production_manager',{version:returnSubmitted.version});
 const {rows:[returnBundle]}=await c.query('SELECT id FROM bundles WHERE bundle_no=$1',[returnUnit.bundle_no]);
 const {rows:[returnSlot]}=await c.query(`INSERT INTO locations(project_id,warehouse_id,code,map_cell_code,map_usage)
  VALUES($1,$2,'P1-05','P1-05','FORMAL') RETURNING id`,[f.project,f.warehouse]);
 const priorMonth=new Date(shipment_month+'-01T00:00:00Z');
 priorMonth.setUTCMonth(priorMonth.getUTCMonth()-1);
 const unloadMonth=priorMonth.toISOString().slice(0,7);
 const unloadSale=await api('/plans','sales_operator',{project_id:f.project,customer_id:customer.id,contract_id:contract.id,
  target_weight:'20',quantity_tolerance:'5',preparation_month:unloadMonth,remark:'Synthetic cross-month vehicle reload'});
 for(const role of ['sales_manager','commerce_manager']){
  const pending=await api('/sales-workflow/plans/'+unloadSale.id);
  await api('/sales-workflow/plans/'+unloadSale.id+'/review',role,{version:pending.approval_version,decision:'APPROVED'});
 }
 const returnWork=await P.approved(planApi,cu,unloadSale.id,P.batch(cu,97));
 const startedReturnLot=await api('/v261/lots','logistics_field_operator',{preparation_plan_id:returnWork.id,
  planned_location_id:returnSlot.id,items:[{bundle_id:returnBundle.id,sample_required:false}]});
 let returnLotForCancel=await api('/v261/lots/'+startedReturnLot.id,'logistics_field_operator');
 returnLotForCancel=(await api('/v262/lots/'+startedReturnLot.id+'/weigh','logistics_field_operator',{version:returnLotForCancel.version,
  items:returnLotForCancel.items.map(item=>({bundle_id:item.id,item_version:item.item_version,gross_weight:'2.0350',seal_no:'SYN-UNLOAD-SEAL-'+seq}))})).lot;
 returnLotForCancel=await api('/v261/lots/'+startedReturnLot.id+'/submit','logistics_field_operator',{version:returnLotForCancel.version});
 await api('/v261/lots/'+startedReturnLot.id+'/approve','site_supervisor',{version:returnLotForCancel.version,all_weighed_and_stored:true});
 const unloadTruck='SYN-UNLOAD-'+seq,unloadTrailer=unloadTruck+'-TR';
 const unloadBook=new(require('exceljs').Workbook)();
 unloadBook.addWorksheet('Dispatch').addRows([['Horse','Trailer','Capacity','Transporter','Destination'],
  [unloadTruck,unloadTrailer,30,'Synthetic Carrier','Synthetic Depot']]);
 const unloadUpload={file_name:'synthetic-unload.xlsx',file_base64:Buffer.from(await unloadBook.xlsx.writeBuffer()).toString('base64')};
 const unloadDispatch='/plans/'+unloadSale.id+'/dispatch';
 const unloadPreview=await api(unloadDispatch+'/import-preview','admin',unloadUpload);
 await api(unloadDispatch,'admin',{...unloadUpload,preview_sha256:unloadPreview.file_sha256});
 const unloadVehicle=(await api(unloadDispatch+'?shipment_month='+unloadMonth)).vehicles.find(vehicle=>vehicle.truck_no===unloadTruck);
 const unloadArrival=await api('/loading-plans/arrivals/'+unloadVehicle.id,'admin',{...arrivalBody,trailer_one:unloadTrailer,
  driver_name:'Synthetic unload driver '+seq,passport_no:'Synthetic unload passport '+seq});
 const planForUnload=await api('/loading-plans/unified','admin',{...planBody,sales_plan_id:unloadSale.id,
  license_id:repairLicense.id,arrival_id:unloadArrival.id,
  allocation_ids:[startedReturnLot.id]});
 assert.equal(planForUnload.shipment_month,unloadMonth);
 const arrivalPath='/loading-plans/arrivals?vehicle_id='+unloadVehicle.id;
 const arrivalProgress=async status=>{
  const {items}=await api(arrivalPath+'&status='+status);
  assert.equal(items.length,1,status);
  assert.equal(items[0].plan_document_id,planForUnload.id);
  assert.equal(items[0].shipment_month,unloadMonth);
  assert.equal(items[0].arrival_state,status);
 };
 await arrivalProgress('PLANNED');
 let departureLoad=await api('/v31/loads','admin',{document_id:planForUnload.id,document_version:planForUnload.version,bundle_ids:[returnBundle.id]});
 await arrivalProgress('MATCHED');
 for(const [action,role,extra] of [
  ['approve','site_supervisor',{}],['depart','logistics_field_operator',{actual_departure:true,outbound_date:today}],
  ['logistics-approve','logistics_manager',{}]
 ]){
  departureLoad=await api('/v26/loads/'+departureLoad.id+'/'+action,role,{version:departureLoad.version,...extra});
  if(action==='approve')await arrivalProgress('LOADING');
 }
 assert.equal(departureLoad.workflow_state,'DEPARTED_PENDING');
 await arrivalProgress('PENDING_OUTBOUND');
 const earlierLoadDetail=await api('/loads/'+departureLoad.id);
 assert.equal(earlierLoadDetail.loading_plan.shipment_month,unloadMonth);
 assert.equal(earlierLoadDetail.weight_summary.shipment_month,unloadMonth);
 assert.equal(earlierLoadDetail.weight_summary.limit_source,'DISPATCH');
 const claims=async()=>(await c.query('SELECT * FROM lot_location_claims WHERE allocation_id=$1 ORDER BY id',[startedReturnLot.id])).rows;
 const originalClaims=await claims();
 assert(originalClaims.length&&originalClaims.every(claim=>claim.released_at),'Logistics review released the original location');
 const incorrectPlate='SYNTH-WRONG-'+seq;
 const {rows:legacy}=await c.query(`INSERT INTO outbound_corrections(loading_id,kind,status,reason,requested_by,
  authorized_by,authorized_at,applied_at,original_snapshot,proposed_data,bundle_snapshot)
  SELECT l.id,'VEHICLE',previous.status,'Synthetic pre-upgrade vehicle correction',$2,$2,clock_timestamp(),
   CASE WHEN previous.status='APPLIED' THEN clock_timestamp() END,to_jsonb(l),jsonb_build_object('vehicle_no',$3::text),
   (SELECT jsonb_agg(jsonb_build_object('bundle_id',i.bundle_id)) FROM loading_items i
     WHERE i.loading_id=l.id AND NOT i.plan_removed)
  FROM loading_orders l CROSS JOIN (VALUES ('APPLIED'),('AUTHORIZED')) previous(status)
  WHERE l.id=$1 RETURNING *`,[departureLoad.id,adminId,incorrectPlate]);
 departureLoad=(await c.query('UPDATE loading_orders SET vehicle_no=$2,version=version+1 WHERE id=$1 RETURNING *',
  [departureLoad.id,incorrectPlate])).rows[0];
 const historic=legacy.find(row=>row.status==='APPLIED'),open=legacy.find(row=>row.status==='AUTHORIZED');
 const blockedVehicle=await api(correctionBase,'admin',{loading_id:departureLoad.id,version:departureLoad.version,
  kind:'VEHICLE',reason:'Synthetic test of retired vehicle correction',details:{vehicle_no:'SYNTH-RETIRED'}},409);
 assert.equal(blockedVehicle.code,'V27_VEHICLE_CORRECTION_RETIRED');
 assert.equal((await stage(open,'apply','admin',409)).code,'V27_VEHICLE_CORRECTION_RETIRED');
 assert.equal((await stage(open,'reject')).status,'REJECTED');
 {
 const shippingPath='/shipping/'+departureLoad.id,packingPath=shippingPath+'/packing-list';
 const generateVersion=async d=>api(packingPath,'admin',{expected_revision:d.document?.revision||0,transport_version:d.transport.version,
  source_signature:d.source_signature,unit_price_usd:'12000'});
 const wrong=await api(shippingPath);
 assert.equal(wrong.loading_plan.vehicle_no,unloadTruck);
 assert.equal(wrong.transport.fields.vehicle_no,incorrectPlate);
 assert.equal((await api('/loads/'+departureLoad.id)).shipping_vehicle_no,incorrectPlate);
 const legacyArchive=await generateVersion(wrong);
 assert.equal((await api(packingPath+'/preview')).snapshot.transport.vehicle_no,incorrectPlate);
 const restore=require('../../scripts/restore-planned-vehicle.cjs').restore;
 const data={loading:departureLoad.code,correction:historic.code,reviewer:f.accounts.find(a=>a.role==='admin').username,
  truck:unloadTruck,'trailer-one':unloadTrailer,reason:'Synthetic gate record verifies the original tractor and trailer'};
 await assert.rejects(restore(c,{apply:true,data:{...data,'trailer-one':'OTHER-TRAILER'}}),{message:'VEHICLE_RESTORE_PLAN_ARRIVAL_MISMATCH'});
 await assert.rejects(restore(c,{apply:true,data:{...data,reviewer:f.accounts.find(a=>a.role==='production_operator').username}}),
  {message:'Workflow permission or data scope denied'});
 assert.equal((await c.query("SELECT has_function_privilege('musonoi_app','copper_restore_planned_vehicle(uuid,text,text,text,text,text)','EXECUTE') allowed")).rows[0].allowed,false);
 const dry=await restore(c,{apply:false,data});
 assert.equal(dry.status,'DRY_RUN_ROLLED_BACK');
 assert.equal((await api(shippingPath)).transport.fields.vehicle_no,incorrectPlate);
 const outcome=await restore(c,{apply:true,data});
 assert.equal(outcome.vehicle_no,unloadTruck);
 assert.equal(outcome.trailer_one,unloadTrailer);
 await assert.rejects(restore(c,{apply:true,data}),{message:'VEHICLE_RESTORE_CORRECTION_CHANGED'});
 const repaired=await api(shippingPath);
 assert.equal(repaired.authorized_correction,null);
 assert.equal(repaired.transport.fields.vehicle_no,unloadTruck);
 assert.equal(repaired.transport.fields.trailer_one,unloadTrailer);
 assert.equal(repaired.document_vehicle_stale,true);
 departureLoad=await api('/loads/'+departureLoad.id);
 assert.equal(departureLoad.shipping_vehicle_no,unloadTruck);
 assert.equal(departureLoad.workflow_state,'DEPARTED_PENDING');
 assert.equal(departureLoad.items[0].id,returnBundle.id);
 const byLoad=(await api('/outbound-workspace?vehicle_no='+unloadTruck)).items.find(item=>item.id===departureLoad.id);
 assert.equal(byLoad.shipping_vehicle_no,unloadTruck);
 assert(!(await api('/outbound-workspace?vehicle_no='+incorrectPlate)).items.some(item=>item.id===departureLoad.id));
 const customs='/customs/packing-list?'+new URLSearchParams({search:planForUnload.packing_list_no,document_status:'MISSING'});
 const byDocument=(await api(customs)).items.find(item=>item.id===departureLoad.id);
 assert.equal(byDocument.shipping_vehicle_no,unloadTruck);
 assert.equal(byDocument.document_vehicle_stale,true);
 assert.equal((await request(packingPath+'.xlsx')).statusCode,409);
 const savedLegacy=await api(packingPath+'/preview?revision='+legacyArchive.revision);
 assert.equal(savedLegacy.snapshot.transport.vehicle_no,incorrectPlate);
 const savedFile=await request(packingPath+'.xlsx?revision='+legacyArchive.revision);
 assert.equal(savedFile.statusCode,200);
 assert.equal(crypto.createHash('sha256').update(savedFile.rawPayload).digest('hex'),legacyArchive.file_sha256);
 const regenerated=await generateVersion(repaired);
 assert.equal(regenerated.revision,legacyArchive.revision+1);
 assert.equal((await api(packingPath+'/preview')).snapshot.transport.vehicle_no,unloadTruck);
 const repairedFile=await request(packingPath+'.xlsx');
 assert.equal(repairedFile.statusCode,200);
 const issuedWorkbook=new(require('exceljs').Workbook)();
 await issuedWorkbook.xlsx.load(repairedFile.rawPayload);
 assert.equal(issuedWorkbook.getWorksheet('PL').getCell('E22').text,unloadTruck);
 assert((await api(correctionBase+'/'+historic.id)).steps.some(step=>step.action==='restore-planned-vehicle'));
 steps.push('verified vehicle restoration preserves the applied correction and old Excel, and marks the current document stale until regenerated');
 }
 const oldPackingArchive='/shipping/'+departureLoad.id+'/packing-list.xlsx';
 const issuedBeforeUnload=await request(oldPackingArchive+'?revision=2');
 assert.equal(issuedBeforeUnload.statusCode,200);
 const unloadBPSources=[departureLoad.id,revisionOrders[0]];
 const beforeUnloadSource=await api(bpPath+'/preview','admin',{ids:unloadBPSources});
 const unloadedBP=await api(bpPath,'admin',{...bpBody,number:'SYNTHETIC-BP-UNLOAD-'+seq,
  ids:unloadBPSources,token:beforeUnloadSource.token,agency_id:activeAgency.id,agency_version:activeAgency.version});
 const unloadedBPPath=bpPath+'/'+unloadedBP.id;
 const groupedQuery=clearanceBase+'?'+new URLSearchParams({bp:unloadedBP.document_no});
 const groupState=async()=>(await api(groupedQuery)).groups.find(group=>group.id===unloadedBP.id);
 const twoLots=await groupState();
 assert.equal(twoLots.items.length,2);
 const groupPath=clearanceBase+'/'+unloadedBP.id;
 await api(groupPath,'admin',{revision:twoLots.revision,all:true,items:clearanceSelection(twoLots).slice(0,1),dates:{ready:today}},409);
 const {updated:groupUpdated}=await api(groupPath,'admin',{revision:twoLots.revision,all:true,items:clearanceSelection(twoLots),
  dates:{declared:today,labDate:today},steps:{printed:true,cgw:true,ex1:false}});
 assert.equal(groupUpdated,2);
 const completedGroup=await groupState();
 assert(completedGroup.items.every(row=>row.dates.labDate===today&&row.dates.declared===today&&row.steps.cgw===true&&row.steps.ex1===false));
 assert(completedGroup.items.every(row=>row.dates.ready===null));
 assert.equal(completedGroup.timing.finished,false);
 assert.equal(completedGroup.timing.end,today);
 assert(completedGroup.timing.calendar_days>=1);
 steps.push('clearance dates and progress update atomically across one BP with multiple lots');
 if(process.env.WMS_CLEARANCE_BROWSER==='1'){
  const {chromium}=require('playwright'),origin=f.appCfg.origin;
  await app.listen({host:'127.0.0.1',port:f.appCfg.port});
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
  try{
   const context=await browser.newContext({viewport:{width:1440,height:900}});
   const page=await context.newPage();
   const admin=f.accounts.find(row=>row.role==='admin');
   const login=await page.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:admin.username,password:admin.password}});
   assert.equal(login.status(),200);
   await page.addLocatorHandler(page.locator('#task-notice[open] [data-task-dismiss]'),button=>button.click());
   const browserTime=new Date();
   await page.clock.install({time:browserTime});
   await page.goto(origin+'/customs/clearance-files?'+new URLSearchParams({bp:unloadedBP.document_no}));
   await page.locator('[data-customs-nav] [aria-current=page]').waitFor();
   assert.equal(await page.locator('.clearance-step').count(),8);
   await page.locator('[data-clearance-all]').click();
   assert.equal(await page.locator('#clearance-editor input[type=date]').count(),3);
   assert.equal(await page.locator('#clearance-editor select').count(),8);
   await page.locator('#clearance-editor input[name=labDate]').fill(today);
   await page.locator('#clearance-editor select[name=step-gu]').selectOption('true');
   const durationRequest='**/api/v1/customs/clearance-files?*';
   const tomorrow=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10);
   await page.route(durationRequest,async route=>{
    const response=await route.fetch(),data=await response.json();
    for(const group of data.groups)if(group.timing)group.timing={...group.timing,end:tomorrow,calendar_days:group.timing.calendar_days+1};
    await route.fulfill({response,json:data});
   });
   await page.clock.setFixedTime(new Date(browserTime.getTime()+86400000));
   await page.clock.fastForward(61000);
   await page.locator('.clearance-duration-caption').filter({hasText:tomorrow}).waitFor();
   assert.equal(await page.locator('#clearance-editor select[name=step-gu]').inputValue(),'true');
   assert.equal(await page.locator('#clearance-editor input[name=labDate]').inputValue(),today);
   await page.unroute(durationRequest);
   await page.clock.setFixedTime(browserTime);
   await page.locator('#clearance-editor button[type=submit]').click();
   await page.locator('.clearance-step').filter({hasText:'GU'}).filter({hasText:'2/2'}).waitFor();
   const timing=page.locator('[data-clearance-timing]');
   await timing.locator('.running').waitFor();
   assert.deepEqual(await timing.locator('strong').allTextContents(),
    [String(completedGroup.timing.calendar_days),String(completedGroup.timing.working_days)]);
   for(const width of [1440,1280,390]){
    await page.setViewportSize({width,height:850});
    const cards=await timing.locator('.clearance-duration-metric').evaluateAll(nodes=>nodes.map(node=>{
     const {left,right,y}=node.getBoundingClientRect();
     return {left,right,y,align:getComputedStyle(node).textAlign};
    }));
    assert.equal(cards.length,2);
    assert(cards.every(card=>card.align==='center'&&card.left>=0&&card.right<=width&&card.y===cards[0].y));
   }
   await page.locator('[data-clearance-all]').click();
   await page.locator('#clearance-editor input[name=ready]').fill(today);
   await page.locator('#clearance-editor button[type=submit]').click();
   await timing.locator('.finished').waitFor();
   const completed=await page.request.get(origin+'/api/v1'+groupedQuery);
   assert.equal(completed.status(),200);
   assert.equal((await completed.json()).groups.find(group=>group.id===unloadedBP.id).timing.end,today);
   const layout=await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth,
    overflowing:[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('.table-scroll')).slice(0,10).map(e=>[e.tagName,e.id,e.className])}));
   assert(layout.width<=layout.viewport+1,JSON.stringify(layout));
   await page.locator('[data-customs-nav] a[href="/customs/release-files"]').click();
   const download=page.locator('a[href*="'+handover.id+'/print"]');
   await download.waitFor();
   const response=await page.request.get(new URL(await download.getAttribute('href'),origin).href);
   assert.equal(response.status(),200);
   assert.match(await response.text(),/Buyer’s Escort/);
   assert.equal(await download.locator('xpath=ancestor::tr/td[2]').innerText(),bpDoc.document_no);
   const printedPage=await page.context().newPage();
   await printedPage.goto(new URL(await download.getAttribute('href'),origin).href);
   await printedPage.locator('header img').evaluate(img=>img.decode());
   assert.equal(await printedPage.locator('thead th').count(),8);
   assert.equal(await printedPage.locator('thead th:last-child').innerText(),'商业发票号\nCommercial Invoice No.');
   for(const removed of ['清关文件备妥日期','装箱单号'])assert.equal(await printedPage.getByText(removed).count(),0);
   const dimensions=pdf=>[...(pdf.toString('latin1').matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g))]
    .map(([,width,height])=>[Math.round(Number(width)),Math.round(Number(height))]);
   const checkOrientation=async(expected)=>{
    const pdf=await printedPage.pdf({preferCSSPageSize:true,printBackground:true}),sizes=dimensions(pdf);
    assert(sizes.length>0);
    assert(sizes.every((size)=>size.every((value,i)=>Math.abs(value-expected[i])<2)),JSON.stringify(sizes));
    return sizes.length;
   };
   const direction=printedPage.locator('#clearance-print-direction');
   assert.equal(await direction.inputValue(),'landscape');
   assert.equal(await checkOrientation([842,595]),1);
   await direction.selectOption('portrait');
   assert.equal(await checkOrientation([595,842]),1);
   await printedPage.emulateMedia({media:'print'});
   assert.equal(await printedPage.locator('.clearance-print-controls').isVisible(),false);
   await printedPage.emulateMedia({media:null});
   await printedPage.locator('tbody').evaluate(body=>{
    const source=body.rows[0];
    for(let i=2;i<=60;i++){
     const row=source.cloneNode(true);
     row.cells[0].textContent='SYNTHETIC-RELEASE-LOT-'+i;
     body.append(row);
    }
   });
   assert(await checkOrientation([595,842])>1);
   await direction.selectOption('landscape');
   assert(await checkOrientation([842,595])>1);
   await printedPage.close();

   // Keep business data from the real API and simulate list sizes for direct navigation.
   let pageCount=7;
   await page.route(/\/api\/v1\/customs\/(?:clearance-files|release-files(?:\/candidates)?)(?:\?|$)/,async route=>{
    const original=await route.fetch(),data=await original.json();
    await route.fulfill({response:original,json:{...data,total:data.page_size*pageCount}});
   });
   for(const url of ['/customs/clearance-files','/customs/release-files']){
    await page.goto(origin+url+'?'+new URLSearchParams({page:2,release_page:2,bp:unloadedBP.document_no}));
    await page.locator('.clearance-page-links [aria-current=page]').first().waitFor();
    const strips=page.locator('.clearance-page-links');
    for(const width of [1440,1280,390]){
     await page.setViewportSize({width,height:900});
     const layout=await strips.evaluateAll(nodes=>nodes.map(node=>{
      const items=[...node.children],current=node.querySelector('[aria-current=page]');
      const rects=items.map(item=>item.getBoundingClientRect());
      return {labels:items.map(item=>item.textContent),oneRow:rects.every(rect=>rect.y===rects[0].y),
       compact:rects.every(rect=>rect.width<=44),fits:node.scrollWidth<=node.clientWidth+1,
       highlight:getComputedStyle(current).backgroundColor,plain:getComputedStyle(items[1]).backgroundColor};
     }));
     assert.equal(layout.length,url.endsWith('release-files')?2:1);
     for(const strip of layout){
      assert.deepEqual(strip.labels,['«','1','2','3','4','5','6','7','»']);
      assert(strip.oneRow&&strip.compact&&strip.fits,JSON.stringify({width,strip}));
      assert.notEqual(strip.highlight,strip.plain);
     }
     if(width===1440&&url.endsWith('clearance-files')&&process.env.WMS_PAGER_SCREENSHOT)
      await strips.first().screenshot({path:process.env.WMS_PAGER_SCREENSHOT});
    }
    await strips.first().getByRole('link',{name:/上一页|Previous/}).click();
    await strips.first().locator('[aria-current=page]').filter({hasText:/^1$/}).waitFor();
    assert.equal(await strips.first().locator('span[aria-hidden=true]').first().innerText(),'«');
   }
   pageCount=12;
   for(const url of ['/customs/clearance-files','/customs/release-files']){
    await page.goto(origin+url+'?bp='+encodeURIComponent(unloadedBP.document_no));
    const lots=page.locator('.clearance-pager').first();
    await lots.locator('a').filter({hasText:/^4$/}).click();
    await lots.locator('[aria-current=page]').filter({hasText:/^4$/}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('bp'),unloadedBP.document_no);
    await lots.locator('input[name=page]').fill('10');
    await lots.locator('button[type=submit]').click();
    await lots.locator('[aria-current=page]').filter({hasText:/^10$/}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('page'),'10');
   }
   const archivePager=page.locator('.clearance-pager').last();
   await archivePager.locator('a').filter({hasText:/^4$/}).click();
   await archivePager.locator('[aria-current=page]').filter({hasText:/^4$/}).waitFor();
   const params=new URL(page.url()).searchParams;
   assert.equal(params.get('page'),'10');
   assert.equal(params.get('release_page'),'4');
  }finally{await browser.close();}
  await signIn(f.accounts.find(row=>row.role==='admin'));
  steps.push('clearance browser bulk modal and release archive print link');
 }

 const unaffectedBPRow=(await api(unloadedBPPath)).rows.find(row=>row.id===revisionOrders[0]);
 const unloadRequest=await api(correctionBase,'admin',{loading_id:departureLoad.id,version:departureLoad.version,
  kind:'CANCEL_LOAD',reason:'Synthetic unloading after vehicle correction',
  details:{return_target:'PREPARED',physical_return_verified:true,physical_evidence:'Matching original slot, net weight and seal'}});
 const authorizedUnload=await stage(unloadRequest,'authorize');
 const competingWork=await P.approved(planApi,cu,plan.id,P.batch(cu,98));
 const competingLot=await api('/v261/lots','logistics_field_operator',{preparation_plan_id:competingWork.id,
  planned_location_id:returnSlot.id,items:[{bundle_id:other.id,sample_required:false}]});
 const blockedUnload=await stage(authorizedUnload,'verify-return','admin',409);
 assert.equal(blockedUnload.code,'V27_RETURN_PREPARED_BLOCKED');
 assert.match(blockedUnload.error,/ · .*占用状态不符合退回条件/);
 assert.equal((await api(correctionBase+'/'+unloadRequest.id)).status,'AUTHORIZED');
 assert.deepEqual(await claims(),originalClaims);
 await api('/v261/lots/'+competingLot.id+'/cancel','admin',{version:competingLot.version,
  note:'Synthetic release of the competing lot',current_state_verified:true,observation:'Original slot still empty'});
 const checkedUnload=await stage(authorizedUnload,'verify-return');
 const unloadPath=correctionBase+'/'+checkedUnload.id+'/apply',unloadKey=crypto.randomUUID();
 const completed=await request(unloadPath,'admin',body(checkedUnload),unloadKey);
 assert.equal(completed.statusCode,200,completed.body);
 const repeated=await request(unloadPath,'admin',body(checkedUnload),unloadKey);
 assert.equal(repeated.statusCode,200,repeated.body);
 assert.deepEqual(repeated.json(),completed.json());
 assert.equal((await api('/loads/'+departureLoad.id)).status,'CANCELLED');
 assert.equal((await api(unloadedBPPath)).source_pending,true);
 assert.equal((await request(unloadedBPPath+'/print')).statusCode,409);
 assert.equal((await api(correctionBase+'/'+unloadRequest.id)).preparation_recovery.state,'PRESERVED');
 const unloadedLot=await api('/v261/lots/'+startedReturnLot.id);
 assert.equal(unloadedLot.workflow_state,'PREPARED');
 assert.equal(unloadedLot.reopen_mode,'RETURNED');
 const restoredClaims=await claims();
 assert.deepEqual(restoredClaims.slice(0,-1),originalClaims);
 assert.equal(restoredClaims.at(-1).location_id,returnSlot.id);
 assert.equal(restoredClaims.at(-1).released_at,null);
 assert.equal((await c.query('SELECT count(*)::int n FROM audit_logs WHERE action=$1 AND after_data->>\'correction_id\'=$2',
  ['lot_location_claimed',unloadRequest.id])).rows[0].n,1);
 assert.deepEqual((await c.query(`SELECT event_type,physical_delta::real delta FROM inventory_events
  WHERE after_data->>'correction_id'=$1 ORDER BY id`,[unloadRequest.id])).rows,[{event_type:'UNLOAD',delta:0}]);
 assert.deepEqual((await c.query('SELECT * FROM outbound_corrections WHERE id=$1',[historic.id])).rows[0],historic);
 steps.push('verified unload reclaims the vacant original slot once, refuses competing lots and retains old vehicle correction evidence');
 await arrivalProgress('PLANNED');
 const originalPlan=await api('/loading-plans/unified/documents/'+planForUnload.id);
 assert.equal(originalPlan.status,'WAITING');
 assert.equal((await request(oldPackingArchive)).statusCode,409);
 const cancelledArchive=await request(oldPackingArchive+'?revision=2');
 assert.equal(cancelledArchive.statusCode,200);
 assert.deepEqual(cancelledArchive.rawPayload,issuedBeforeUnload.rawPayload);
 assert.equal((await request(oldPackingArchive+'?revision=2','limited_viewer')).statusCode,403);
 await assert.rejects(c.query('SELECT v32_assert_packing_number($1,$2,NULL)',
  [originalPlan.packing_list_no.toLowerCase(),document.id]),{code:'23514'});
 assert.equal((await c.query(`SELECT has_column_privilege('musonoi_app','packing_list_documents',
  'released_for_plan_id','UPDATE') can_release`)).rows[0].can_release,false);
 const unloadedLotPath='/v261/lots/'+unloadedLot.id;
 const reopenedUnload=await api(unloadedLotPath+'/reopen','site_supervisor',{version:unloadedLot.version,note:'Reviewed after unloading'});
 assert.equal(reopenedUnload.workflow_state,'RECTIFY');
 await api('/v31/loads','admin',{document_id:originalPlan.id,document_version:originalPlan.version,bundle_ids:[returnBundle.id]},409);
 const reviewedAgain=await api(unloadedLotPath+'/submit','logistics_field_operator',{version:reopenedUnload.version});
 await api(unloadedLotPath+'/approve','site_supervisor',{version:reviewedAgain.version,all_weighed_and_stored:true});
 let rebuilt=await api('/v31/loads','admin',{document_id:originalPlan.id,document_version:originalPlan.version,
  bundle_ids:[returnBundle.id]});
 for(const [action,role,extra] of [
  ['approve','site_supervisor',{}],['depart','logistics_field_operator',{actual_departure:true,outbound_date:today}],
  ['logistics-approve','logistics_manager',{}]
 ])rebuilt=await api('/v26/loads/'+rebuilt.id+'/'+action,role,{version:rebuilt.version,...extra});
 // A replacement posted by an older release is synchronized through the BP archive.
 const bpIssueActor=f.accounts.find(account=>account.role==='production_manager').id;
 rebuilt=(await c.query('SELECT * FROM v26_load_action($1,$2,$3,$4,$5)',[bpIssueActor,rebuilt.id,rebuilt.version,'manager-approve',{}])).rows[0];
 assert.equal(rebuilt.workflow_state,'OUTBOUND');
 assert.equal((await api(unloadedBPPath)).source_pending,true);
 const gateRows=async()=> (await api('/gate-permits?'+new URLSearchParams({batch_no:unloadedLot.lot_no}),'sales_operator')).items;
 assert.equal((await gateRows()).find(row=>row.order_id===rebuilt.id).bp_number,null);
 assert(!(await api(bpPath)).items.some(row=>row.source_ids.includes(rebuilt.id)));
 assert((await api(bpPath+'?'+new URLSearchParams({document_id:unloadedBP.id,batch_no:unloadedLot.lot_no}))).items.some(row=>row.source_ids.includes(rebuilt.id)));
 await api(unloadedBPPath+'/sync','limited_viewer',{revision:1},403);
 const syncedBP=await api(unloadedBPPath+'/sync','admin',{revision:1});
 assert.equal(syncedBP.document_no,unloadedBP.document_no);
 assert.equal(syncedBP.revision,2);
 const gateAfterSync=await gateRows();
 assert.equal(gateAfterSync.find(row=>row.order_id===rebuilt.id).bp_number,unloadedBP.document_no);
 assert(!gateAfterSync.some(row=>row.order_id===departureLoad.id));
 const syncedDocument=await api(unloadedBPPath);
 assert.deepEqual([...syncedDocument.source_ids].sort(),[rebuilt.id,revisionOrders[0]].sort());
 assert.deepEqual(syncedDocument.rows.find(row=>row.id===revisionOrders[0]),unaffectedBPRow);
 assert.equal((await request(unloadedBPPath+'/print')).statusCode,200);
 await api(unloadedBPPath+'/sync','admin',{revision:1},409);
 await arrivalProgress('OUTBOUND');
 const legacyFilter=await api(arrivalPath+'&status=PLANNED');
 assert.equal(legacyFilter.items[0].arrival_state,'OUTBOUND');
 for(const [month,expected] of [[unloadMonth,true],[shipment_month,false]]){
  const params=new URLSearchParams({shipment_month:month,truck_no:unloadTruck,status:'COMPLETED'});
  const result=await api('/v34/lists/loading?'+params);
  assert.equal(result.items.some(row=>row.id===originalPlan.id&&row.loading_id===rebuilt.id),expected);
 }
 const Excel=require('exceljs'),exportedPlans=await request('/v34/lists/loading/export','admin',
  {shipment_month:unloadMonth,truck_no:unloadTruck,status:'COMPLETED'});
 assert.equal(exportedPlans.statusCode,200);
 const planExcel=new Excel.Workbook();
 await planExcel.xlsx.load(exportedPlans.rawPayload);
 assert.equal(planExcel.worksheets[0].getRow(2).getCell(2).text,unloadMonth);
 assert.equal(planExcel.worksheets[0].getRow(2).getCell(9).text,'已完成');
 const exportedArrival=await request('/loading-plans/arrivals/export','admin',
  {shipment_month:unloadMonth,truck_no:unloadTruck,status:'OUTBOUND'});
 assert.equal(exportedArrival.statusCode,200);
 const excel=new Excel.Workbook();
 await excel.xlsx.load(exportedArrival.rawPayload);
 assert.equal(excel.worksheets[0].getRow(7).getCell(7).text,'已正式出库');
 const rebuiltShipping=await api('/shipping/'+rebuilt.id);
 const issuePath='/shipping/'+rebuilt.id+'/packing-list',issueBody={expected_revision:0,
  transport_version:rebuiltShipping.transport.version,source_signature:rebuiltShipping.source_signature,unit_price_usd:'12000'};
 const issuedTogether=await Promise.all([request(issuePath,'admin',issueBody),request(issuePath,'admin',issueBody)]);
 assert.deepEqual(issuedTogether.map(result=>result.statusCode).sort(),[200,409]);
 const rebuiltPacking=issuedTogether.find(result=>result.statusCode===200).json();
 assert.equal(rebuiltPacking.document_no,originalPlan.packing_list_no);
 const reissuePreview=await api(issuePath+'/preview');
 assert.equal(reissuePreview.snapshot.transport.vehicle_no,unloadTruck);
 assert.equal(reissuePreview.snapshot.document_date,today);
 assert.equal(reissuePreview.snapshot.loading_plan.shipment_month,unloadMonth);
 const originalNumber=await c.query(`SELECT loading_id,released_for_plan_id FROM packing_list_documents WHERE document_no=$1`,
  [originalPlan.packing_list_no]);
 assert.deepEqual(new Map(originalNumber.rows.map(row=>[row.loading_id,row.released_for_plan_id])),
  new Map([[departureLoad.id,originalPlan.id],[rebuilt.id,null]]));
 assert.equal((await c.query(`SELECT count(*)::int n FROM audit_logs
  WHERE action='copper_packing_number_released' AND after_data->>'correction_id'=$1`,[unloadRequest.id])).rows[0].n,1);
 assert.equal((await c.query(`SELECT count(*)::int n FROM inventory_events
  WHERE bundle_id=$1 AND event_type='OUTBOUND'`,[returnBundle.id])).rows[0].n,1);
 steps.push('verified pre-posting cancellation transfers the current number to the reloaded original plan and preserves the old Excel');
 steps.push('linked dispatch month and posted loading state agree across detail, arrival filters, plan query and Excel');
 {
 const transportPath='/v26/loads/'+rebuilt.id+'/outbound-transport-corrections';
 const transportBefore=await api(transportPath,'logistics_field_operator');
 assert.equal(transportBefore.plan_id,originalPlan.id);
 assert.equal(transportBefore.transport.vehicle_no,unloadTruck);
 const transport={vehicle_no:'AUDIT-CORRECTED-PLATE',trailer_one:'AUDIT-TRAILER-1',trailer_two:'AUDIT-TRAILER-2',
  container_no:'AUDIT-CONTAINER',driver_name:'Synthetic Corrected Driver',passport_no:'AUDIT-PASSPORT'};
 const correction={token:transportBefore.token,transport,reason:'Synthetic transport evidence checked'};
 await api(transportPath,'limited_viewer',correction,403);
 await api(transportPath,'logistics_field_operator',{...correction,token:'stale'},409);
 const requested=await api(transportPath,'logistics_field_operator',correction);
 await api(transportPath,'logistics_field_operator',correction,409);
 const transportReview=transportPath+'/'+requested.id+'/review';
 const reviewTransport={version:requested.version,decision:'APPROVED'};
 await api(transportReview,'production_manager',reviewTransport,403);
 assert((await api('/v34/ui461/tasks','logistics_manager')).pending.some(t=>t.id===requested.id&&t.kind==='OUTBOUND_TRANSPORT_LOGISTICS_REVIEW'));
 const transportReviewed=await api(transportReview,'logistics_manager',reviewTransport);
 const planInfo='/loading-plans/unified/documents/'+originalPlan.id;
 assert.equal((await api(planInfo)).vehicle_no,unloadTruck);
 const oldBP=await api(unloadedBPPath);
 assert.equal(oldBP.revision,2);
 const archiveBefore=(await request(unloadedBPPath+'/print?revision=2')).body;
 const effectiveTransport=await api(transportReview,'production_manager',{...reviewTransport,version:transportReviewed.version});
 assert.equal(effectiveTransport.state,'APPROVED');
 const transportBP=await api(unloadedBPPath);
 assert.equal(transportBP.revision,3);
 assert.equal(transportBP.number,oldBP.number);
 assert.equal(transportBP.source_pending,false);
 assert.deepEqual(transportBP.rows.find(row=>row.id===revisionOrders[0]),unaffectedBPRow);
 assert.equal(transportBP.rows.find(row=>row.id===rebuilt.id).trailer_one,transport.trailer_one);
 assert.equal((await request(unloadedBPPath+'/print?revision=2')).body,archiveBefore);
 const currentBP=(await request(unloadedBPPath+'/print')).body;
 assert(currentBP.includes(transport.trailer_one));
 const bpExcel=await request(unloadedBPPath+'/excel');
 assert.equal(bpExcel.statusCode,200,bpExcel.body.slice(0,200));
 const transportBook=new(require('exceljs').Workbook)();
 await transportBook.xlsx.load(bpExcel.rawPayload);
 assert(JSON.stringify(transportBook.worksheets[0].getSheetValues()).includes(transport.trailer_one));
 await api(unloadedBPPath+'/sync','admin',{revision:3},409);
 // Simulate an existing BP saved by the previous release after the approval.
 await c.query(`INSERT INTO customs_bp_revisions(document_id,revision,snapshot,created_by)
  SELECT document_id,4,snapshot,created_by FROM customs_bp_revisions WHERE document_id=$1 AND revision=2`,[unloadedBP.id]);
 assert.equal((await api(unloadedBPPath)).source_pending,true);
 assert.equal((await request(unloadedBPPath+'/excel')).statusCode,409);
 assert.equal((await api(unloadedBPPath+'/sync','admin',{revision:4})).revision,5);
 assert.equal((await api(unloadedBPPath)).rows.find(row=>row.id===rebuilt.id).trailer_one,transport.trailer_one);
 const correctedPlan=await api(planInfo);
 assert.equal(correctedPlan.vehicle_no,transport.vehicle_no);
 assert.deepEqual(correctedPlan.corrected_transport,transport);
 assert.deepEqual((await api('/loads/'+rebuilt.id)).corrected_transport,transport);
 const shipping=await api('/shipping/'+rebuilt.id);
 assert.equal(shipping.document_stale,true);
 for(const [key,value] of Object.entries(transport))assert.equal(shipping.transport.fields[key],value);
 assert.equal((await api(issuePath+'/preview?revision=1')).snapshot.transport.vehicle_no,unloadTruck);
 assert.equal((await c.query('SELECT vehicle_no FROM loading_orders WHERE id=$1',[rebuilt.id])).rows[0].vehicle_no,unloadTruck);
 const fresh=await api(transportPath,'logistics_field_operator');
 const followup=await api(transportPath,'logistics_field_operator',{token:fresh.token,transport:{driver_name:'Rejected edit'},reason:'Synthetic rejection'});
 await api(transportPath+'/'+followup.id+'/review','logistics_manager',{version:followup.version,decision:'REJECTED',note:'Rejected evidence'});
 assert.deepEqual((await api(transportPath)).transport,transport);
 steps.push('posted copper transport correction requires both reviews, updates the linked plan and keeps the archived file');
 const transferSource='/sales-workflow/plans/'+unloadSale.id,transferTarget='/sales-workflow/plans/'+plan.id;
 const saleBefore=await api(transferSource),targetBefore=await api(transferTarget);
 const postedBatch=saleBefore.posted_batches.find(row=>row.loading_id===rebuilt.id);
 assert(postedBatch);
 const path=transferSource+'/batch-month',transferInput={batch_id:postedBatch.batch_id,target_plan_id:plan.id,reason:'Synthetic prior month ownership'};
 await api(path+'/request','logistics_field_operator',transferInput,403);
 const monthTransfer=await api(path+'/request','sales_operator',transferInput);
 assert((await api(transferSource)).posted_batches.some(row=>row.batch_id===postedBatch.batch_id));
 await api(path+'/request','sales_operator',transferInput,409);
 await api(path+'/review','sales_operator',{request_id:monthTransfer.id,decision:'APPROVED'},403);
 await api(path+'/review','sales_manager',{request_id:monthTransfer.id,decision:'APPROVED'});
 const saleAfter=await api(transferSource),targetAfter=await api(transferTarget);
 const moved=targetAfter.posted_batches.find(row=>row.loading_id===rebuilt.id&&row.batch_id===postedBatch.batch_id);
 assert.equal(moved.net_mt,postedBatch.net_mt);
 assert(!saleAfter.posted_batches.some(row=>row.batch_id===postedBatch.batch_id));
 const tonnes=require('../../dist/tonnes.js'),scaled=x=>tonnes.scaled(x,6);
 assert.equal(scaled(saleBefore.execution.posted)-scaled(saleAfter.execution.posted),scaled(postedBatch.net_mt));
 assert.equal(scaled(targetAfter.execution.posted)-scaled(targetBefore.execution.posted),scaled(postedBatch.net_mt));
 assert.equal(scaled(targetAfter.control.outbound_net_weight)-scaled(targetBefore.control.outbound_net_weight),scaled(postedBatch.net_mt));
 assert.equal((await request(unloadedBPPath+'/print?revision=2')).body,archiveBefore);
 assert.equal((await c.query('SELECT plan_id FROM allocations WHERE id=$1',[postedBatch.batch_id])).rows[0].plan_id,unloadSale.id);
 const invoiceInput={loading_id:moved.loading_id,batch_id:moved.batch_id,invoice_no:moved.source_invoice_no};
 await api(transferTarget+'/confirm-invoice','sales_operator',invoiceInput);
 const {rows:[confirmed]}=await c.query('SELECT * FROM sales_invoice_confirmations WHERE loading_id=$1 AND batch_id=$2',[moved.loading_id,moved.batch_id]);
 assert.equal(confirmed.plan_id,unloadSale.id);
 assert.equal((await api(transferTarget)).posted_batches.find(row=>row.loading_id===rebuilt.id).invoice_no,invoiceInput.invoice_no);
 }
 const {rows:[uiLocation]}=await c.query(`INSERT INTO locations(project_id,warehouse_id,code,map_cell_code,map_usage)
  VALUES($1,$2,'P1-04','P1-04','FORMAL') RETURNING id`,[f.project,f.warehouse]);
 E.save(separateFixture?'v491-copper-snapshots-results.json':'rc2-copper-results.json',{status:'PASS',steps,syntheticOnly:true,database:f.database,plan:plan.id,plannedLocation:uiLocation.id,remainingBundle:other.id,uiWorkPlan:uiWorkPlan.id,uiBatch:uiWorkPlan.batch_no,bpCase,
  correctionCase:{id:keepApplied.id,reversed:nextLoad.id,active:preparedLoad.id,lot:lot.id,earlierPlan:nextDocument.id,sale:plan.id},
  reissueCase:{load:rebuilt.id,plan:originalPlan.id,truck:unloadTruck,month:unloadMonth,packingList:rebuiltPacking.document_no}});
 }finally{await app?.close();await c.end();}
});
