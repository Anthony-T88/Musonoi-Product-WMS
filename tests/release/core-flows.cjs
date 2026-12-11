'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),E=require('./environment.cjs');
test('native cobalt match independence, cancellation, rematch, formal outbound and reports',async t=>{
 const {client:c,name}=await E.database(),browserApproval=process.env.WMS_COBALT_APPROVAL_BROWSER==='1';
 let app;const checks=[];
 const check=(name,fn)=>t.test(name,async()=>{try{await fn();checks.push({name,status:'PASS'});}catch(e){checks.push({name,status:'FAIL'});throw e;}});
 try{
 await require('../../scripts/production-db.cjs').migrate(c,{apply:true,appPassword:process.env.WMS_TEST_APP_PASSWORD,environment:'test'});
 const f=await E.seed(c,name);
 if(browserApproval)f.appCfg={...f.appCfg,port:4419,origin:'http://127.0.0.1:4419'};
 const password=crypto.randomBytes(18).toString('base64url'),username='audit_license_warehouse';
 const {rows:[scoped]}=await c.query("INSERT INTO users(username,display_name,password_hash,role_code) "+
  "VALUES($1,'Synthetic scoped logistics manager',$2,'logistics_manager') RETURNING id",
  [username,require('../../server/security.cjs').hashPassword(password)]);
 await c.query('INSERT INTO user_scopes(user_id,project_id,warehouse_id) VALUES($1,$2,$3)',[scoped.id,f.project,f.warehouse]);
 f.accounts.push({id:scoped.id,username,password,role:'warehouse_manager'});
 await c.query("INSERT INTO role_permissions SELECT 'logistics_field_operator',unnest(ARRAY['loading-plan:match','load:write','load:execute']) ON CONFLICT DO NOTHING");app=await require('../../server/app.cjs').build({config:f.appCfg});const sessions={};let ip=1;
 const signIn=async a=>{const r=await app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'127.93.0.'+(ip++),headers:{origin:f.appCfg.origin},payload:{username:a.username,password:a.password}});assert.equal(r.statusCode,200);sessions[a.role]={origin:f.appCfg.origin,cookie:r.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':r.json().csrfToken};};
 for(const a of f.accounts)await signIn(a);
 const request=(url,role='admin',body,key=crypto.randomUUID())=>app.inject({method:body?'POST':'GET',url:'/api/v1'+url,headers:{...sessions[role],'x-product-code':'CO_HYDROXIDE','idempotency-key':key},...(body?{payload:body}:{})});
 const api=async(url,role,body,expected=200)=>{const r=await request(url,role,body);assert.equal(r.statusCode,expected,url+' '+r.body.slice(0,250));return r.json();};
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),salt=crypto.randomBytes(4).toString('hex'),customer=f.customers.CO_HYDROXIDE;
 const trend=async preparation=>Number((await api('/cobalt/overview?'+new URLSearchParams({from:today,to:today,preparation_id:preparation}))).chart_trend.rows[0].stock_prepared_net_mt);
 const P=require('./preparation-fixture.cjs'),co='CO_HYDROXIDE',planApi=(role,product,url,body)=>api(url,role,body);
 let sales,prep,plan,matched,review,preview,licensePath,bagMatchRace,intakePlan;
 const intakeActor='admin';
 await check('two independent sales approvals and a dispatch arrival feed the loading plan',async()=>{
  sales=await api('/cobalt/sales/plans','sales_operator',{project_id:f.project,customer_id:customer.id,contract_id:customer.contract,target_weight:'100',shipment_month:today.slice(0,7),planned_vehicle_count:2,status:'OPEN',remark:'Synthetic rc2 flow'});
  assert.equal(sales.warehouse_id,f.warehouse);
  assert.equal(sales.destination,'');
  for(const role of ['sales_manager','commerce_manager']){const d=await api('/cobalt/sales-workflow/plans/'+sales.id,role);await api('/cobalt/sales-workflow/plans/'+sales.id+'/review',role,{version:d.approval_version,decision:'APPROVED'});}sales=await api('/cobalt/sales-workflow/plans/'+sales.id);
  const vehiclePath='/cobalt/sales/plans/'+sales.id+'/dispatch/vehicles';
  await api(vehiclePath,'logistics_manager',{plan_version:sales.version,shipment_month:'2000-01',truck_no:'MISMATCH-'+salt},409);
  const vehicle=await api(vehiclePath,'logistics_manager',{plan_version:sales.version,truck_no:'RC2-'+salt,capacity_tonnes:'30',trailer_no:'RC2-TRAILER-'+salt,driver_name:'Synthetic Driver '+salt,passport_no:'Synthetic Passport '+salt,destination:'Synthetic Depot'});
  assert.equal(vehicle.shipment_month,sales.shipment_month);
  f.rc2arrival=await api('/cobalt/sales/arrivals/'+vehicle.id,'logistics_field_operator',{dispatch_version:vehicle.version,arrived_at:new Date(Date.now()-1000).toISOString(),trailer_one:'RC2-TRAILER-'+salt,trailer_two:'N/A',driver_name:'Synthetic Driver '+salt,passport_no:'Synthetic Passport '+salt,transporter:'Synthetic Transport',container_no:'',exception_remark:'Synthetic arrival'});
 });
 await check('cobalt legacy order and short lot suffix resolve to one preparation number',async()=>{
  const base='/cobalt/preparation-plans',actor='export_supervisor';
  const body=batch_no=>({batch_no,allocate_at_loading:true,warehouse_id:f.warehouse});
  const batch='RMM-CO-2026-174';
  const saved=await api(base,actor,body('RM-CO-174-2026'));
  assert.equal(saved.batch_no,batch);
  await api(base,actor,body('RMM-CO-174-2026'),409);
  assert((await api(base+'?batch_no=RM-CO-174-2026',actor)).items.some(row=>row.id===saved.id));
  assert((await api(base+'/occupied?search=RMM-CO-174-2026',actor)).items.some(row=>row.batch_no===batch));
  const short=await api(base,actor,body('RMM-CO-2026-13'));
  assert.equal(short.batch_no,'RMM-CO-2026-013');
  await api(base,actor,body('RMM-CO-2026-013'),409);
  const cancelled=await api(base+'/'+short.id+'/cancel',actor,{version:short.version,reason:'Synthetic draft cancellation'});
  assert.equal(cancelled.state,'CANCELLED');
  const recreated=await api(base,actor,body('RMM-CO-2026-013'));
  const pending=await api(base+'/'+recreated.id+'/submit',actor,{version:recreated.version});
  assert.equal((await api(base+'/'+recreated.id+'/cancel',actor,{version:pending.version,reason:'Synthetic pending cancellation'})).state,'CANCELLED');
  await api(base+'/batch',actor,{items:[body('RMM-CO-2026-15'),body('RM-CO-015-2026')]},400);
 });
 await check('cobalt sales submitter can cancel before approval and the closed draft cannot be approved',async()=>{
  const draft=await api('/cobalt/sales/plans','sales_operator',{project_id:f.project,warehouse_id:f.warehouse,
   customer_id:customer.id,contract_id:customer.contract,target_weight:'30',shipment_month:'2099-10',planned_vehicle_count:1,status:'OPEN'});
  const path='/cobalt/sales-workflow/plans/'+draft.id,detail=await api(path);
  const body={version:detail.approval_version,reason:'Synthetic cancellation'};
  await api(path+'/cancel','admin',body,403);
  const cancelled=await api(path+'/cancel','sales_operator',body);
  assert.equal(cancelled.approval_state,'CANCELLED');
  assert.equal((await api(path)).cancel_reason,body.reason);
  await api(path+'/review','sales_manager',{version:cancelled.approval_version,decision:'APPROVED'},409);
 });
 await check('cobalt template imports weights and physical bag labels before receipt',async()=>{
  const plan=await P.approved(planApi,co,sales.id,P.batch(co,Number.parseInt(salt.slice(0,6),16)+3001));
  const draft=await api('/cobalt/preparations','logistics_field_operator',{preparation_plan_id:plan.id,total_bags:2});
  const path='/cobalt/preparations/'+draft.id,actor='logistics_field_operator';
  await api(path+'/submit',actor,{version:draft.version});
  const work=await api(path+'/work',actor),xlsx=require('xlsx'),wb=xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb,xlsx.utils.aoa_to_sheet([
   ['COBALT PACKING LIST'],['Lot No: '+plan.batch_no],
   ['No',"Product's Description",'Bags No','Seal No','Net  Weight (KG)','Gross  Weight (KG)','Sample check','Seal check'],
   [1,'Cobalt Hydroxide','MUS-CO-251014-801','001701',647,650,true,true],
   [2,'Cobalt Hydroxide','MUS-CO-251014-802','001702',648,651,false,true]
  ]),'Sheet1');
  const body={batch_version:work.work.version,file_base64:xlsx.write(wb,{type:'base64',bookType:'xlsx'})};
  const preview=await api(path+'/work/sheet-preview',actor,body);
  assert.equal(preview.items.length,2);
  assert.equal(preview.items[0].seal_no,'001701');
  await api(path+'/work/save',actor,body);
  const updated=await api(path+'/work',actor);
  const bag=updated.bags[0];assert.equal(bag.bag_no,'MUS-CO-251014-801');
  assert.equal(bag.actual_net_kg,'647');assert.equal(bag.sampled,true);assert.equal(bag.seal_no,'001701');
  await api(path+'/work/save',actor,{batch_version:updated.work.version,bags:[{bag_id:bag.bag_id,version:bag.version,bag_no:'MUS-CO-251014-903'}]});
  assert.equal((await api(path+'/work',actor)).bags[0].bag_no,'MUS-CO-251014-903');
 });
 await check('native preparation preserves exact ARECOMS precision through same-account approved receipt',async()=>{
  intakePlan=await P.approved(planApi,co,sales.id,P.batch(co,Number.parseInt(salt.slice(0,6),16)+1000));
  prep=await api('/cobalt/preparations',intakeActor,{preparation_plan_id:intakePlan.id,project_id:f.project,warehouse_id:f.warehouse,total_bags:1});const base='/cobalt/preparations/'+prep.id;
  assert.equal(await trend(prep.id),0);
  await api(base+'/submit',intakeActor,{version:prep.version});let w=await api(base+'/work',intakeActor);
  await api(base+'/work/save',intakeActor,{batch_version:w.work.version,arecoms_quantity_mt:'1.23456789',bags:w.bags.map(b=>({bag_id:b.bag_id,version:b.version,actual_gross_kg:'650.123',seal_no:'RC2-SEAL-'+salt,sampled:true}))});w=await api(base+'/work');
  const zone=(await c.query('SELECT zone_id FROM co_locations WHERE id=$1',[f.location])).rows[0].zone_id;await c.query("SELECT set_config('musonoi.co_location_reason','Synthetic rc2 location',false)");const loc=(await c.query('INSERT INTO co_locations(zone_id,project_id,warehouse_id,code,x,y,width,height,updated_by) VALUES($1,$2,$3,$4,300,100,100,100,$5) RETURNING *',[zone,f.project,f.warehouse,'RC2-'+salt,f.accounts.find(a=>a.role==='admin').id])).rows[0];
  const place={preparation_id:prep.id,batch_version:w.work.version,selection:'ALL',target_location_id:loc.id,target_version:loc.version,source:'PREPARATION'},pv=await api('/cobalt/stock/place-preview',intakeActor,place);await api('/cobalt/stock/place',intakeActor,{...place,preview_hash:pv.preview_hash});await api(base+'/work/submit',intakeActor,{batch_version:w.work.version});w=await api(base+'/work');await api(base+'/work/approve',intakeActor,{batch_version:w.work.version});let p=await api(base);await api(base+'/production-approve',intakeActor,{version:p.version});
  const raw=(await c.query('SELECT arecoms_quantity_mt::text v FROM co_work_batches WHERE preparation_id=$1',[prep.id])).rows[0].v;assert.equal(raw,'1.23456789');assert.equal((await api('/cobalt/stock/batches/'+prep.id)).batch.arecoms_display_mt,'1.23457');
  assert.equal(await trend(prep.id),0.647123);
  const s=await api('/cobalt/stock/summary');assert.equal(s.completed_arecoms_mt,'1.23456789');assert.equal(s.confirmed_arecoms_batches,1);assert(s.unconfirmed_arecoms_batches===0);
  const report=await api('/cobalt/reports');assert.equal(report.inventorySummary.confirmed_arecoms_mt,'1.23456789');assert.equal(report.inventorySummary.arecoms_unconfirmed_batches,0);
  const exported=await request('/cobalt/stock/export');assert.equal(exported.statusCode,200);const book=new(require('exceljs').Workbook)();await book.xlsx.load(exported.rawPayload);const text=JSON.stringify(book.worksheets[0].getSheetValues());assert(text.includes('1.23457'));assert(text.includes('1.23456789'));
 });
 await check('matching requires current versions and a complete independent preparation',async()=>{
  const options=await api('/cobalt/loading/options?sales_plan_id='+sales.id),a=options.arrivals.find(a=>a.id===f.rc2arrival.id);assert(a);
  const query=new URLSearchParams({sales_plan_id:sales.id,preparation_id:prep.id,arrival_id:a.id});
  const previewPath='/cobalt/loading/preview?'+query;
  const blockedPreview=await request(previewPath);
  assert.equal(blockedPreview.statusCode,409,blockedPreview.body);
  assert.match(blockedPreview.body,/派车资料不全/);
  const blockedSave=await request('/cobalt/loading/plans','logistics_manager',{
   ...Object.fromEntries(query),planned_load_date:today,transporter:'Manual Carrier',destination:'Manual Depot'});
  assert.equal(blockedSave.statusCode,409,blockedSave.body);
  assert.match(blockedSave.body,/派车资料不全/);
  const updatedDispatch=new(require('exceljs').Workbook)();
  updatedDispatch.addWorksheet('Dispatch').addRows([['Horse','Transporter','Destination'],
   [a.truck_no.toLowerCase(),'Synthetic Carrier','Do not overwrite saved depot']]);
  const dispatch='/cobalt/sales/plans/'+sales.id+'/dispatch',file={file_name:'synthetic-updated-dispatch.xlsx',
   file_base64:Buffer.from(await updatedDispatch.xlsx.writeBuffer()).toString('base64'),plan_version:sales.version};
  const validated=await api(dispatch+'/import-preview','logistics_manager',file);
  assert.deepEqual(validated.items.map(row=>row.action),['FILL_TRANSPORT']);
  const filled=await api(dispatch+'/import','logistics_manager',{...file,shipment_month:validated.shipment_month,
   preview_sha256:validated.file_sha256});
  assert.deepEqual([filled.added_count,filled.transport_filled_count],[0,1]);
  preview=await api(previewPath);
  assert.equal(preview.preparation_ready,true);
  const optionsUrl='/cobalt/loading/options?sales_plan_id='+sales.id;
  const incompletePlan=await P.approved(planApi,co,sales.id,P.batch(co,Number.parseInt(salt.slice(0,6),16)+2000));
  const incomplete=await api('/cobalt/preparations',intakeActor,{preparation_plan_id:incompletePlan.id,
   project_id:f.project,warehouse_id:f.warehouse,total_bags:1});
  const newPlan={...Object.fromEntries(query),planned_load_date:today,...preview.versions};
  const tooSoon=await api('/cobalt/loading/plans','logistics_manager',{...newPlan,preparation_id:incomplete.id},409);
  assert.equal(tooSoon.error,'CO_LOADING_NOT_READY');
  assert((await api(optionsUrl)).batches.some(row=>row.id===prep.id));
  assert(!(await api(optionsUrl)).batches.some(row=>row.id===incomplete.id));

  const workPath='/cobalt/preparations/'+prep.id+'/work';
  const amendment=await api(workPath+'/amend-request',intakeActor,{batch_version:preview.versions.batch_version,reason:'Synthetic pending correction'});
  assert(!(await api(optionsUrl)).batches.some(row=>row.id===prep.id));
  assert.equal((await api(previewPath)).preparation_ready,false);
  const staleAfterAmendment=await api('/cobalt/loading/plans','logistics_manager',newPlan,409);
  assert.equal(staleAfterAmendment.error,'CO_LOADING_NOT_READY');
  const actor=f.accounts.find(row=>row.role==='logistics_manager').id;
  await assert.rejects(c.query(`INSERT INTO co_loading_plans(sales_plan_id,preparation_id,arrival_id,planned_load_date,destination,created_by,updated_by)
   VALUES($1,$2,$3,$4,'Synthetic guard test',$5,$5)`,[sales.id,prep.id,a.id,today,actor]),/CO_LOADING_NOT_READY/);
  await api(workPath+'/amend-reject','site_supervisor',{batch_version:amendment.version,reason:'Synthetic cancelled correction'});
  assert((await api(optionsUrl)).batches.some(row=>row.id===prep.id));
  preview=await api(previewPath);
  assert.equal(preview.preparation_ready,true);
  const permit=await api('/cobalt/export-permits','sales_operator',{contract_id:customer.contract,applied_on:today,proforma_no:'RMM-CO-'+salt,quantity:'30',unit_basis:'COBALT_MT',unit:'Co MT',currency:'USD'});
  const path=licensePath='/cobalt/export-permits/'+permit.id,issue=await api(path+'/actions','sales_operator',{action:'ISSUE',payload:{license_no:'RC2-LICENSE',valid_from:today,valid_until:today},version:permit.version,reason:'Synthetic cobalt licence'});
  const issued=await api(path+'/actions/'+issue.id,'sales_manager',{decision:'APPROVED',note:'Synthetic independent cobalt review'});
  const optionsPath='/cobalt/export-permits/options?'+new URLSearchParams({sales_plan_id:sales.id,planned_load_date:'2099-12-01'});
  assert(!(await api(optionsPath)).items.some(item=>item.id===permit.id));
  const extension=await api(path+'/actions','sales_operator',{action:'EXTEND',version:issued.version,reason:'Synthetic cobalt licence extension',
   payload:{extension_on:today,extended_until:'2099-12-31',reference:'Cobalt renewal test'}});
  assert(!(await api(optionsPath)).items.some(item=>item.id===permit.id));
  const extended=await api(path+'/actions/'+extension.id,'sales_manager',{decision:'APPROVED',note:'Synthetic independent extension review'});
  assert.equal(extended.effective_until,'2099-12-31');
  assert.equal(extended.history.find(item=>item.id===extension.id).result.previous_effective_until,today);
  assert((await api(optionsPath)).items.some(item=>item.id===permit.id));
  const role='warehouse_manager',filter=new URLSearchParams({sales_plan_id:sales.id,planned_load_date:today});
  const permitOptions='/cobalt/export-permits/options?';
  assert((await api(permitOptions+filter,role)).items.some(row=>row.id===permit.id));
  const unavailable=await api(permitOptions+new URLSearchParams({...Object.fromEntries(filter),planned_load_date:'2100-01-01'}),role);
  assert.equal(unavailable.unavailable_reason,'DATE_MISMATCH');
  const previewFilter=new URLSearchParams(filter);previewFilter.set('invoice_preview_id',permit.id);
  assert.equal((await api(permitOptions+previewFilter,role)).invoice_preview,permit.proforma_no+'-01');
  const registry=await request(path,role);
  assert([403,404].includes(registry.statusCode),'Plan scope must not grant access to the permit registry');
  const planFields={sales_plan_id:sales.id,preparation_id:prep.id,arrival_id:a.id,planned_load_date:today,remark:'Synthetic rc2 matching',...preview.versions};
  const invoiceTaken=async invoice_no=>(await api('/cobalt/export-permits/invoice-number?'+new URLSearchParams({sales_plan_id:sales.id,invoice_no}),role)).duplicate;
  const cancel=async(doc,actor=role,expected=200,version=doc.version)=>
   api('/cobalt/loading/plans/'+doc.id+'/cancel',actor,{version,reason:'Synthetic invoice reuse'},expected);
  const missingLicense=await api('/cobalt/loading/plans',role,planFields,409);
  assert.match(missingLicense.error,/出口许可证/);
  const manualFields={...planFields,license_id:permit.id,invoice_no:'RC2-MANUAL-'+salt};
  const monthPath='/cobalt/preparation-plans/'+intakePlan.id,monthPlan=await api(monthPath,'export_supervisor');
  const input={version:monthPlan.version,month:'2099-06',reason:'Adjust cobalt preparation schedule'};
  const monthTarget=await P.salesPlan(planApi,f,co,input.month);
  const pending=await api(monthPath+'/month-change/request','export_supervisor',input);
  const monthRequest=pending.monthChanges.find(change=>change.state==='PENDING').id;
  const manual=await api('/cobalt/loading/plans',role,manualFields);
  assert.equal((await api(monthPath,'logistics_manager')).monthChangeBlock,'OUTBOUND_ACTIVE');
  await api(monthPath+'/month-change/approve','logistics_manager',{request_id:monthRequest},409);
  assert.equal(await invoiceTaken(manual.invoice_no.toLowerCase()),true);
  await cancel(manual,'production_operator',403);
  await cancel(manual,role,409,manual.version+1);
  const cancelled=await cancel(manual);
  const changedMonth=await api(monthPath+'/month-change/approve','logistics_manager',{request_id:monthRequest});
  assert.equal(changedMonth.shipment_month,input.month);
  assert.equal(changedMonth.sales_shipment_month,input.month);
  assert.equal(changedMonth.sales_plan_id,monthTarget);
  const undo=await api(monthPath+'/month-change/request','export_supervisor',{version:changedMonth.version,month:sales.shipment_month,reason:'Restore allocation for existing fixture'});
  await api(monthPath+'/month-change/approve','logistics_manager',{request_id:undo.monthChanges.find(row=>row.state==='PENDING').id});
  assert.equal(cancelled.status,'CANCELLED');
  assert.equal(cancelled.cancel_reason,'Synthetic invoice reuse');
  const arrival=(await api('/cobalt/sales/arrivals?sales_plan_id='+sales.id)).items.find(row=>row.arrival_id===a.id);
  assert(arrival&&!arrival.loading_plan_id);
  assert.equal((await api('/cobalt/loading/plans/'+manual.id)).plan.invoice_no,manual.invoice_no);
  assert.equal(await invoiceTaken(manual.invoice_no),false);
  const reused=await api('/cobalt/loading/plans',role,manualFields);
  assert.notEqual(reused.id,manual.id);
  assert.equal(reused.invoice_no,manual.invoice_no);
  await cancel(reused);
  const licensedFields={...planFields,license_id:permit.id};
  const licensed=await api('/cobalt/loading/plans',role,licensedFields);
  assert.equal(licensed.invoice_no,permit.proforma_no+'-01');
  await cancel(licensed);
  assert.equal((await api(path)).allocations.find(row=>row.plan_id===licensed.id).state,'RELEASED');
  assert.equal(await invoiceTaken(licensed.invoice_no),false);
  const readiness=(await c.query("SELECT v468_close_readiness('CO_HYDROXIDE',$1) AS state",[sales.id])).rows[0].state;
  assert.equal(readiness.pending_loading_plans,0);
  plan=await api('/cobalt/loading/plans',role,{...licensedFields,invoice_no:licensed.invoice_no});
  assert.equal(plan.transporter,'Synthetic Carrier');
  assert.equal(plan.destination,'Synthetic Depot');
  assert.equal(plan.invoice_no,permit.proforma_no+'-01');
  const byPlate=a.truck_no.toLowerCase().replaceAll('-',' ');
  const arrivalsByPlate=await api('/cobalt/sales/arrivals?'+new URLSearchParams({truck_no:byPlate}));
  assert.deepEqual(arrivalsByPlate.items.map(row=>row.arrival_id),[a.id]);
  const plansByPlate=await api('/cobalt/loading/plans?'+new URLSearchParams({truck_no:byPlate}));
  assert.deepEqual(plansByPlate.items.filter(row=>row.status!=='CANCELLED').map(row=>row.id),[plan.id]);
  assert(plansByPlate.items.some(row=>row.id===manual.id&&row.status==='CANCELLED'));
  assert(plansByPlate.items.some(row=>row.id===licensed.id&&row.status==='CANCELLED'));
  assert.equal(plan.packing_list_no,plan.invoice_no+'-PL');
  assert.equal(Number((await api(path)).reserved),0.647123);
  assert.equal(Number((await api(path)).used),0);
  const registered=await api('/cobalt/sales/arrivals?sales_plan_id='+sales.id+'&arrival_state=PLANNED');
  assert.equal(registered.items[0].loading_plan_id,plan.id);assert.equal(registered.state_counts.PLANNED,1);
  await api('/cobalt/sales/arrivals/'+a.dispatch_vehicle_id,'logistics_field_operator',{
   dispatch_version:a.dispatch_version||a.vehicle_version||1,version:a.version,arrived_at:new Date().toISOString(),
   trailer_one:'RC2-TRAILER-'+salt,driver_name:'Synthetic Driver '+salt,passport_no:'Synthetic Passport '+salt,transporter:'Synthetic Transport'
  },409);
  await api('/cobalt/loading/plans','logistics_manager',{sales_plan_id:sales.id,preparation_id:prep.id,arrival_id:a.id,
   planned_load_date:today,destination:'Synthetic destination',invoice_no:'DUPLICATE-'+salt,export_license_no:'RC2-LICENSE',remark:'',...preview.versions},409);
  const match=async(race=false)=>{
   const path='/cobalt/loading/plans/'+plan.id,d=await api(path);
   const p=await api('/cobalt/loading/preview?plan_id='+plan.id+'&sales_plan_id='+sales.id+'&preparation_id='+prep.id+'&arrival_id='+a.id);
   const body={version:d.plan.version,preview_hash:p.preview_hash};
   if(race){
    const roles=['logistics_field_operator','admin'];
    const responses=await Promise.all(roles.map(role=>request(path+'/match',role,body)));
    assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
    const totals=(await c.query(`SELECT (SELECT count(*)::int FROM co_loading_orders WHERE plan_id=$1) orders,
     (SELECT count(*)::int FROM co_loading_bag_locks WHERE preparation_id=$2 AND released_at IS NULL) active_bag_locks`,[plan.id,prep.id])).rows[0];
    assert.deepEqual(totals,{orders:1,active_bag_locks:1});
    bagMatchRace={roles,http:responses.map(r=>r.statusCode),...totals};
   }else await api(path+'/match','logistics_field_operator',body);
   return api(path);
  };
  f.rc2match=match;matched=await match(true);
  const loadTask=(await api('/cobalt/ui461/tasks','logistics_field_operator')).pending.find(row=>row.kind==='CO_LOAD_START'&&row.id===matched.order.id);
  assert.equal(loadTask.business_batch_no,prep.preparation_batch_no);
  assert.equal(loadTask.document_no,matched.order.code);
  assert.equal(loadTask.href,'/outbounds/'+matched.order.id);
  const blocked=await api('/cobalt/preparations/'+prep.id+'/reversal','site_supervisor');
  assert.equal(blocked.block,'MATCHED');
  await api('/cobalt/preparations/'+prep.id+'/reversal','site_supervisor',
   {version:blocked.version,reason:'Synthetic guarded reversal',observation:'Validation only',verified:true},409);
  const scopedMap=id=>api('/cobalt/stock/map?'+new URLSearchParams({warehouse_id:f.warehouse,preparation_id:prep.id,customer_id:id}));
  assert.equal((await scopedMap(customer.id)).summary.bags,1);
  assert.equal((await scopedMap(crypto.randomUUID())).summary.bags,0);
  review=await api('/cobalt/loading/orders/'+matched.order.id+'/requests','logistics_field_operator',{version:matched.order.version,kind:'CANCEL_MATCH',reason:'Synthetic cancellation proof'});
 });
 await check('cobalt matching review follows the active grant and checks the record version',async()=>{
  const body={version:review.version,order_version:matched.order.version,note:'Synthetic review'};
  await api('/cobalt/loading/reviews/'+review.id+'/approve','production_manager',body,403);
  await api('/cobalt/loading/reviews/'+review.id+'/approve','site_supervisor',{...body,version:review.version+1},409);
  const id=f.accounts.find(a=>a.role==='site_supervisor').id;await c.query("DELETE FROM role_permissions WHERE role_code='site_supervisor' AND permission_code='co:loading-review'");
  assert.equal((await request('/cobalt/loading/reviews/'+review.id+'/approve','site_supervisor',body)).statusCode,401);
  await c.query("INSERT INTO role_permissions VALUES('site_supervisor','co:loading-review')");const a=f.accounts.find(a=>a.id===id),r=await app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'127.94.0.1',headers:{origin:f.appCfg.origin},payload:{username:a.username,password:a.password}});sessions.site_supervisor={origin:f.appCfg.origin,cookie:r.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':r.json().csrfToken};
  await api('/cobalt/loading/reviews/'+review.id+'/approve','admin',body);assert.equal((await api('/cobalt/loading/plans/'+plan.id)).plan.status,'DRAFT');
  assert.equal((await api('/cobalt/stock/map?'+new URLSearchParams({warehouse_id:f.warehouse,preparation_id:prep.id,customer_id:customer.id}))).summary.bags,0);
  matched=await f.rc2match();
  await c.query('BEGIN');try{
   await c.query("INSERT INTO role_permissions VALUES('site_supervisor','loading-plan:match') ON CONFLICT DO NOTHING");
   const self=(await c.query("INSERT INTO co_loading_reviews(order_id,kind,expected_order_version,reason,requested_by) VALUES($1,'CANCEL_MATCH',$2,'Synthetic authorized self review',$3) RETURNING id",[matched.order.id,matched.order.version,id])).rows[0];
   assert.equal((await c.query("UPDATE co_loading_reviews SET status='APPROVED',version=version+1,reviewed_by=$2,reviewed_at=now(),review_note='Synthetic self review' WHERE id=$1 RETURNING reviewed_by",[self.id,id])).rows[0].reviewed_by,id);
  }finally{await c.query('ROLLBACK');}
 });
 await check('formal outbound alone deducts inventory after independent load, logistics and production approvals',async()=>{
  const tomorrow=new Date(Date.parse(today)+86400000).toISOString().slice(0,10);
  const issuePoint=async day=>(await api('/cobalt/overview?'+new URLSearchParams({from:day,to:day,preparation_id:prep.id}))).chart_trend.rows[0];
  const base='/cobalt/execution/orders/'+matched.order.id,act=async(action,role,extra={})=>{const d=await api(base);await api(base+'/'+action,role,{...(action==='start'?{order_version:d.order.version}:{version:d.execution.version}),note:'Synthetic rc2 '+action,...extra});};
  await api('/cobalt/packing/orders/'+matched.order.id,'admin',undefined,409);
  const bp='/cobalt/customs/bp',ids=[matched.order.id];
  await api(bp+'/preview','admin',{ids},409);
  await act('start','logistics_field_operator');await act('confirm','logistics_field_operator',{confirmation:'ALL_BAGS'});await act('approve','site_supervisor');await act('depart','logistics_field_operator',{actual_departure:true,outbound_date:tomorrow});await act('submit-outbound','logistics_field_operator');await act('logistics-approve','logistics_manager');
  assert.equal(await issuePoint(tomorrow),undefined);
  await api(bp,'sales_operator',undefined,403);
  const template=await api(bp+'/template');
  assert.equal(template.revision,0);
  assert((await api(bp)).items.some(row=>row.source_ids.includes(ids[0])));
  const bpData=await api(bp+'/preview','admin',{ids});
  assert.equal(bpData.template_revision,0);
  for(const field of ['rccm','id_nat','nif','contact'])
   assert(bpData.header[field]&&bpData.header[field]===template.fields[field],field);
  assert.equal(bpData.header.destination,'CHINA');
  assert.equal(bpData.header.loading_date,today);
  const bpRows=bpData.rows;
  assert.equal(bpRows[0].trailer_two,'N/A');
  const agent=await api(bp+'/agencies','admin',{project_id:f.project,name:'Synthetic Cobalt Agency'});
  const bpBody={ids,token:bpData.token,header:{mode:'ROAD',border:'Kasumbalesa',signature_date:today},number:'',agency_id:agent.id,agency_version:agent.version};
  assert.match(bpData.number,/^\d{3}\/\d{4}\/CO$/);
  const proof=await api(bp+'/print/preview','admin',bpBody);
  assert.equal(proof.number,bpData.number);
  assert(proof.content.includes(bpRows[0].truck));
  assert.equal((await c.query('SELECT count(*)::int n FROM customs_bp_documents')).rows[0].n,0);
  const bpDoc=await api(bp,'admin',bpBody);
  assert.equal(bpDoc.document_no,bpData.number);
  assert(!(await api(bp)).items.some(row=>row.source_ids.includes(ids[0])));
  await api(bp+'/preview','admin',{ids},409);
  const filters={document_no:bpDoc.document_no,batch_no:bpRows[0].batch,customer_id:customer.id,generated_date:today};
  const listed=await api(bp+'?'+new URLSearchParams(filters));
  assert.deepEqual(listed.documents.map(row=>[row.id,row.customer]),[[bpDoc.id,bpData.header.customer]]);
  assert.deepEqual((await api(bp+'/'+bpDoc.id+'/batches')).items,
   [{batch:bpRows[0].batch,truck:bpRows[0].truck,code:matched.order.code,packing_list_no:bpRows[0].packing_list_no,
    net_mt:bpRows[0].net_mt,gross_mt:bpRows[0].gross_mt,loading_date:bpRows[0].loading_date}]);
  await api(bp+'/'+bpDoc.id+'/batches','sales_operator',undefined,403);
  await api(bp+'/'+bpDoc.id+'/batches','customer_admin',undefined,404);
  assert.equal((await api(bp+'?'+new URLSearchParams({...filters,generated_date:'2000-01-01'}))).document_total,0);
  assert.equal((await api(bp+'?'+new URLSearchParams({...filters,document_page:2}))).documents.length,0);
  await api(bp+'/print/preview','admin',{...bpBody,number:bpDoc.document_no.toLowerCase()},409);
  const print=await request(bp+'/'+bpDoc.id+'/print');
  assert.equal(print.statusCode,200);assert(print.body.includes(proof.content));
  const exportResponse=await request(bp+'/'+bpDoc.id+'/excel');
  assert.equal(exportResponse.statusCode,200);
  const workbook=new(require('exceljs').Workbook)();
  await workbook.xlsx.load(exportResponse.rawPayload);
  const sheet=workbook.worksheets[0];
  const trailerTwo=sheet.getRow(15).values.indexOf('TRAILER 2');
  assert(trailerTwo>0);
  assert.equal(sheet.getCell(16,trailerTwo).value,'N/A');
  for(const [cell,label,field] of [['A4','RCCM','rccm'],['A5','ID-NAT','id_nat'],['A6','NIF','nif'],['A7','Contact','contact']])
   assert(sheet.getCell(cell).text===label+': '+template.fields[field],label);
  await api(bp+'/'+bpDoc.id+'/print','customer_admin',undefined,404);
  const editedBpNumber='SYNTHETIC-GATE-BP-CO';
  const edit=await app.inject({method:'PATCH',url:'/api/v1'+bp+'/'+bpDoc.id,headers:{...sessions.admin,'x-product-code':co,'idempotency-key':crypto.randomUUID()},
   payload:{revision:1,number:editedBpNumber,header:{mode:'RAILWAY',border:'Mokambo',signature_date:today}}});
  assert.equal(edit.statusCode,200,edit.body);assert.equal(edit.json().revision,2);
  assert.match((await request(bp+'/'+bpDoc.id+'/print')).body,/RAILWAY[\s\S]*Mokambo/);
  assert.equal(await trend(prep.id),0.647123);
  assert.equal((await c.query("SELECT count(*)::int n FROM co_inventory WHERE preparation_id=$1 AND status<>'OUTBOUND'",[prep.id])).rows[0].n,1);const d=await api(base),key=crypto.randomUUID(),body={version:d.execution.version,note:'Synthetic rc3 final approval'};
  await api(base+'/production-approve','production_manager',{...body,version:body.version-1},409);
  const auditSearch='/v27/audit?'+new URLSearchParams({category:'FAILURE',search:prep.preparation_batch_no});
  const failedApproval=(await api(auditSearch)).items.find(row=>row.entity_id===matched.order.id&&row.after_data?.stage==='FINAL_STOCK_ISSUE');
  assert.equal(failedApproval?.entity_type,'co_loading_orders');
  assert.equal(failedApproval.after_data.code,'CO_EXECUTION_STALE');
  assert.equal((await api(base)).execution.state,'LOGISTICS_APPROVED');
  let approvals;
  if(browserApproval){
   await app.listen({host:'127.0.0.1',port:f.appCfg.port});
   const approver=f.accounts.find(user=>user.role==='production_manager');
   const browser=await require('playwright').chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||undefined});
   const route='/api/v1'+base+'/production-approve';
   try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.addInitScript(id=>localStorage.setItem('musonoi-product:'+id,'CO_HYDROXIDE'),approver.id);
    await page.addLocatorHandler(page.locator('#task-notice[open]'),()=>page.evaluate(()=>document.querySelector('#task-notice [data-task-dismiss]')?.click()));
    await page.goto(f.appCfg.origin+'/outbounds/'+matched.order.id);
    await page.locator('#login-username').fill(approver.username);
    await page.locator('#login-password').fill(approver.password);
    await page.locator('#login-form button[type=submit]').click();
    await page.locator('[data-execution-action=production-approve]').click();
    const pending=page.waitForResponse(response=>response.url().endsWith(route)&&response.request().method()==='POST');
    await page.locator('#operation-confirm-accept').click();
    const posted=await pending;
    assert.equal(posted.status(),200);
    const headers=await posted.request().allHeaders(),payload=posted.request().postDataJSON(),original=await posted.json();
    approvals=await Promise.all([1,2].map(()=>app.inject({method:'POST',url:route,headers,payload})));
    for(const replay of approvals)assert.deepEqual(replay.json(),original);
   }finally{await browser.close();}
   await signIn(approver);
  }else{
   approvals=await Promise.all([request(base+'/production-approve','production_manager',body,key),request(base+'/production-approve','production_manager',body,key)]);
  }
  assert.equal(approvals[0].statusCode,200,approvals[0].body);
  assert.equal(approvals[1].statusCode,200,approvals[1].body);
  assert.deepEqual(approvals[0].json(),approvals[1].json());
  assert.equal((await c.query('SELECT count(*)::int n FROM co_outbounds WHERE order_id=$1',[matched.order.id])).rows[0].n,1);
  const future=await issuePoint(tomorrow);
  assert.equal(future.vehicles,1);
  assert.equal(future.stock_units,null);
  assert.equal((await issuePoint(today)).vehicles,0);
  const futureShipping=await api('/report-center?'+new URLSearchParams({kind:'shipping',source:'ONLINE',from:tomorrow,to:tomorrow}));
  assert.deepEqual(futureShipping.detail.rows.map(row=>row.date),[tomorrow]);
  const correctionPath=base+'/outbound-date-corrections',declared=await api(correctionPath);
  assert.equal(declared.outbound_date,tomorrow);
  const correction=await api(correctionPath,'logistics_field_operator',{expected_date:tomorrow,outbound_date:today,reason:'Synthetic cobalt checked business date'});
  const reviewPath=correctionPath+'/'+correction.id+'/review',decision={decision:'APPROVED',note:'Agrees with declaration'};
  const applicant=f.accounts.find(account=>account.role==='logistics_field_operator');
  const added=(await c.query("INSERT INTO role_permissions VALUES('logistics_field_operator','outbound:logistics-review') ON CONFLICT DO NOTHING")).rowCount;
  try{
   if(added)await signIn(applicant);
   await api(reviewPath,'logistics_field_operator',{...decision,version:correction.version},403);
   await assert.rejects(()=>c.query(`UPDATE outbound_date_corrections SET
    state='PENDING_PRODUCTION',version=2,logistics_by=requested_by,logistics_at=clock_timestamp(),logistics_note=''
    WHERE id=$1`,[correction.id]),{code:'23514',message:'OUTBOUND_DATE_INDEPENDENT_REVIEW_REQUIRED'});
  }finally{
   if(added){
    await c.query("DELETE FROM role_permissions WHERE role_code='logistics_field_operator' AND permission_code='outbound:logistics-review'");
    await signIn(applicant);
   }
  }
  const logistics=await api(reviewPath,'logistics_manager',{...decision,version:correction.version});
  assert.equal(logistics.outbound_date,tomorrow);
  assert.equal((await issuePoint(tomorrow)).vehicles,1);
  const effective=await api(reviewPath,'production_manager',{...decision,version:logistics.version});
  assert.equal(effective.outbound_date,today);
  assert.equal(await issuePoint(tomorrow),undefined);
  assert.equal((await issuePoint(today)).vehicles,1);
  assert.equal((await api('/cobalt/preparations/'+prep.id+'/reversal','site_supervisor')).block,'LOADED');
  const gateList=await api('/cobalt/gate-permits','sales_operator');
  assert.equal(gateList.items.find(row=>row.order_id===matched.order.id).bp_number,editedBpNumber);
  const allocation=(await api(licensePath)).allocations.find(row=>row.plan_id===plan.id);
  assert.equal(allocation.bp_number,editedBpNumber);
  assert.equal(allocation.batch_no,prep.preparation_batch_no);
  assert.equal((await api('/cobalt/gate-permits?bp_number='+editedBpNumber,'sales_operator')).total,1);
  const permitJob=await api('/cobalt/gate-permits/from/'+matched.order.id,'admin',{});
  const gatePath='/cobalt/gate-permits/'+permitJob.permit_id,current=await api(gatePath);
  const dated=await api(gatePath+'/print','admin',{version:current.permit.version,business_date:'2026-05-12'});
  const gatePage=await request(gatePath+'/revisions/'+dated.revision+'/view?job='+dated.job_id);
  assert.equal(gatePage.statusCode,200);
  assert.match(gatePage.body,/<td data-cell="D2"[^>]*>12 May 2026<\/td>/);
  assert.equal((await api(gatePath)).revisions[0].snapshot.business_date,current.revisions[0].snapshot.business_date);
  const beforeExit=await api(licensePath);
  assert.equal(Number(beforeExit.used),0);
  assert.equal(Number(beforeExit.reserved),0.647123);
  const exitBody={version:current.permit.version,actual_exit_at:new Date().toISOString(),actual_exit:true,printed_permit_checked:true};
  const exitKey=crypto.randomUUID();
  const exitResponses=await Promise.all([request(gatePath+'/exit','sales_manager',exitBody,exitKey),request(gatePath+'/exit','sales_manager',exitBody,exitKey)]);
  assert.deepEqual(exitResponses.map(result=>result.statusCode),[200,200]);
  assert.equal(Number((await api(licensePath)).used),0.647123);
  assert.equal((await api(base)).execution.state,'OUTBOUND');assert.equal((await c.query("SELECT count(*)::int n FROM co_inventory WHERE preparation_id=$1 AND status<>'OUTBOUND'",[prep.id])).rows[0].n,0);
  assert.equal(await trend(prep.id),0);
  await assert.rejects(()=>c.query("UPDATE co_loading_reviews SET reason='tamper' WHERE id=$1",[review.id]));
 });
 await check('sales confirmation alone adds posted cobalt net weight to fulfilment',async()=>{
  const path='/cobalt/sales-workflow/plans/'+sales.id,detail=await api(path);
  const batch=detail.posted_batches.find(row=>row.loading_id===matched.order.id);
  assert.equal(batch.batch_id,prep.id);assert.equal(batch.confirmed_at,null);
  const {rows:[execution]}=await c.query('SELECT confirmed_at FROM co_load_executions WHERE order_id=$1',[matched.order.id]);
  assert.equal(batch.loading_date,new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(execution.confirmed_at));
  assert.equal(Number(detail.control.invoiced_net_weight),0);
  assert((await api('/cobalt/stock?stock_state=OUTBOUND&phase=OUTBOUND')).items.some(row=>row.preparation_id===prep.id));
  const body={loading_id:matched.order.id,batch_id:prep.id,invoice_no:batch.source_invoice_no||'SYNTHETIC-CO-INVOICE'};
  await api(path+'/confirm-invoice','logistics_field_operator',body,403);
  await api(path+'/confirm-invoice','sales_operator',{...body,batch_id:crypto.randomUUID()},404);
  await api(path+'/confirm-invoice','sales_operator',body);
  await api(path+'/confirm-invoice','sales_operator',body);
  const updated=await api(path);
  assert.equal(Number(updated.control.invoiced_net_weight),0.647123);
  assert.equal(updated.posted_batches[0].invoice_no,body.invoice_no);
  const report=await api('/cobalt/reports?sales_plan_id='+sales.id);
  assert.equal(Number(report.execution[0].invoiced_net_kg),647.123);
  assert.equal((await api('/cobalt/metal/outbounds/'+matched.order.id)).shipment_status,'PENDING_ARECOMS');
 });
 await check('authorized ARECOMS saves update totals immediately while preserving physical posting',async()=>{
  const base='/cobalt/metal/outbounds/'+matched.order.id,initial=await api(base);
  assert.equal(initial.shipment_status,'PENDING_ARECOMS');assert.equal(initial.legacy_metal_mt,'1.23456789');
  assert.equal(initial.estimated_metal_mt,'0.23296428');assert.equal(initial.estimated_mt,'0.23296');
  assert.equal(initial.net_mt,'0.6471');assert.equal(initial.confirmed_mt,null);assert.equal(initial.difference_mt,null);
  const precision=(await c.query(`SELECT round(co_estimated_metal_mt(30000),5)::text thirty,
   round(co_estimated_metal_mt(647),5)::text one,round(co_estimated_metal_mt(647.011*2),5)::text combined,
   (round(co_estimated_metal_mt(647.011),5)*2)::text rounded_per_bag,
   round(10.92345-co_estimated_metal_mt(30000),5)::text difference`)).rows[0];
  assert.deepEqual(precision,{thirty:'10.80000',one:'0.23292',combined:'0.46585',rounded_per_bag:'0.46584',difference:'0.12345'});
  const pending='/cobalt/metal?view=outbound&status=PENDING_ARECOMS';
  assert((await api(pending)).items.some(r=>r.order_id===matched.order.id));
  assert((await api(pending,'logistics_manager')).items.some(r=>r.order_id===matched.order.id));
  assert.equal((await api(base,'logistics_manager')).can_submit,true);
  const officeRole='logistics_office_operator',office=f.accounts.find(a=>a.role===officeRole);
  const page='/cobalt-metal?view=outbound&detail='+matched.order.id;
  const readPage=role=>app.inject({url:page,headers:{cookie:sessions[role].cookie+'; musonoi_product=CO_HYDROXIDE'}});
  assert.equal((await readPage(officeRole)).statusCode,200);
  assert.equal((await readPage('limited_viewer')).statusCode,403);
  assert.equal((await api('/cobalt/metal',officeRole)).view,'inventory');
  assert((await api(pending,officeRole)).items.some(r=>r.order_id===matched.order.id));
  const officeDetail=await api(base,officeRole);
  assert.equal(officeDetail.can_submit,true);
  assert.equal(officeDetail.can_decide,false);
  await api('/cobalt/execution/outbounds',officeRole,undefined,403);
  await api(base,'limited_viewer',undefined,403);
  await api(base,'customer_admin',undefined,404);
  assert.equal((await app.inject({url:'/api/v1'+base,headers:{...sessions.admin,'x-product-code':'CU_CATHODE'}})).statusCode,409);
  const proposal={version:0,amount_mt:'0.35641',reason:'Independent synthetic assay'};
  try{
   await c.query('UPDATE user_scopes SET customer_id=$2 WHERE user_id=$1',[office.id,f.customers.CU_CATHODE.id]);
   await signIn(office);
   assert(!(await api(pending,officeRole)).items.some(r=>r.order_id===matched.order.id));
   await api(base,officeRole,undefined,404);
   await api(base+'/submit',officeRole,proposal,404);
  }finally{
   await c.query('UPDATE user_scopes SET customer_id=NULL WHERE user_id=$1',[office.id]);
   await signIn(office);
  }
  await api(base+'/submit','limited_viewer',proposal,403);
  await api(base+'/submit',officeRole,{...proposal,amount_mt:'0.00000'},400);
  await api(base+'/submit',officeRole,{...proposal,amount_mt:'0.123456'},400);
  const legacyGrant=await c.query("DELETE FROM role_permissions WHERE role_code=$1 AND permission_code='co:metal-submit'",[officeRole]);
  await signIn(office);
  assert((await api('/me',officeRole)).permissions.includes('co:metal-read'));
  const key=crypto.randomUUID(),submissions=await Promise.all([request(base+'/submit',officeRole,proposal,key),request(base+'/submit',officeRole,proposal,key)]);
  assert(submissions.every(r=>r.statusCode===200),submissions.map(r=>r.body).join(' '));
  assert.deepEqual(submissions[0].json(),submissions[1].json());
  const status=path=>'/cobalt/operations/status?'+new URLSearchParams({key,path,method:'POST'});
  const submitStatus=status(base+'/submit');
  const removed=await c.query("DELETE FROM role_permissions WHERE role_code=$1 AND permission_code='co:read'",[officeRole]);
  try{
   await signIn(office);
   const receipt=await api(submitStatus,officeRole);
   assert.equal(receipt.state,'CONFIRMED');
   assert.equal(receipt.entity_id,matched.order.id);
   assert.equal((await api(submitStatus,'logistics_manager')).state,'UNKNOWN');
   await api(submitStatus,'site_supervisor',undefined,403);
   await api(status(base+'/confirm'),officeRole,undefined,403);
   await api(status('/cobalt/preparations/'+prep.id+'/submit'),officeRole,undefined,403);
   await c.query('UPDATE user_scopes SET customer_id=$2 WHERE user_id=$1',[office.id,f.customers.CU_CATHODE.id]);
   await signIn(office);
   await api(submitStatus,officeRole,undefined,403);
  }finally{
   if(removed.rowCount)await c.query("INSERT INTO role_permissions VALUES($1,'co:read')",[officeRole]);
   if(legacyGrant.rowCount)await c.query("INSERT INTO role_permissions VALUES($1,'co:metal-submit')",[officeRole]);
   await c.query('UPDATE user_scopes SET customer_id=NULL WHERE user_id=$1',[office.id]);
   await signIn(office);
  }
  assert.equal(submissions[0].json().action,'CONFIRMED');
  await api(base+'/submit',officeRole,proposal,409);
  const retired=await request(base+'/confirm',officeRole,{version:1,reason:'Old approval is no longer required'});
  assert.equal(retired.statusCode,409);
  assert.equal(retired.json().error,'CO_ROUTE_NOT_AVAILABLE');
  const complete=await api(base);
  assert.equal(complete.shipment_status,'COMPLETED');assert.equal(complete.confirmed_mt,'0.35641');
  const unauthorized=f.accounts.find(account=>account.role==='limited_viewer').id;
  await assert.rejects(()=>c.query(
   "INSERT INTO co_metal_events(outbound_id,version,action,amount_mt,actor_id,reason) VALUES($1,2,'CONFIRMED',$2,$3,$4)",
   [initial.outbound_id,proposal.amount_mt,unauthorized,proposal.reason]),/CO_METAL_PERMISSION/);
  const quota=await api(licensePath);
  assert.equal(Number(quota.used),0.647123);
  assert.equal(Number(quota.reserved),0);
  await api(licensePath+'/actions','sales_operator',{action:'CORRECT',version:quota.version,reason:'Retired manual correction',payload:{}},409);
  assert.equal((await api(base)).confirmed_mt,'0.35641');
  assert.equal(complete.difference_mt,'0.12345');assert.equal(complete.history.length,1);assert(complete.confirmed_by&&complete.confirmed_at);
  assert(!(await api(pending)).items.some(r=>r.order_id===matched.order.id));
  const period=await api('/cobalt/overview?from='+today+'&to='+today);
  assert.equal(period.metal.months.at(-1).confirmed_mt,'0.35641');
  assert.equal(period.metal.months.at(-1).pending,0);
  const revision=await api(base+'/submit',officeRole,{version:1,amount_mt:'0.40000',reason:'Synthetic revision'});
  assert.equal(revision.version,2);
  assert.equal((await api(base)).confirmed_mt,'0.40000');
  const reset={version:2,amount_mt:'0.35641',reason:'Restore the verified assay value'};
  const decisions=await Promise.all([request(base+'/submit',officeRole,reset),request(base+'/submit',officeRole,reset)]);
  assert.deepEqual(decisions.map(r=>r.statusCode).sort(),[200,409]);
  const saved=await api(base);
  assert.equal(saved.confirmed_mt,'0.35641');
  assert.deepEqual(saved.history.map(event=>[event.action,event.actor_id]),Array.from({length:3},()=>['CONFIRMED',office.id]));
  const workbook=new(require('exceljs').Workbook)(),exported=await request('/cobalt/metal/export?view=outbound&search='+matched.order.code);
  assert.equal(exported.statusCode,200,exported.body.slice(0,250));await workbook.xlsx.load(exported.rawPayload);
  const sheet=workbook.worksheets[0];assert.equal(sheet.getCell('H2').numFmt,'0.0000');
  assert.equal(sheet.getCell('J2').numFmt,'0.00000');assert.equal(sheet.getCell('J2').value,0.35641);
  assert.equal(sheet.getCell('K2').value,0.12345);assert.equal(sheet.getCell('N2').value,'0.35641');
  assert.equal((await c.query("SELECT count(*)::int n FROM co_inventory WHERE preparation_id=$1 AND status<>'OUTBOUND'",[prep.id])).rows[0].n,0);
  await assert.rejects(()=>c.query("UPDATE co_metal_events SET reason='tamper' WHERE outbound_id=$1",[initial.outbound_id]),/CO_RECORD_IMMUTABLE/);
 });
 await check('archived Packing List reconciles bag, seal and physical weight with the final outbound report',async()=>{
  const base='/cobalt/packing/orders/'+matched.order.id;
  const details=await api(base);
  const packing='/cobalt/customs/packing-list';
  const filter={search:details.source.preparation_batch_no,customer_id:customer.id,created_date:today,page_size:'25'};
  const pending=await api(packing+'?'+new URLSearchParams({...filter,document_status:'MISSING'}));
  assert.equal(pending.page_size,25);
  assert.equal(pending.items.find(row=>row.order_id===matched.order.id)?.destination,plan.destination);
  const {rows:[executed]}=await c.query("SELECT (confirmed_at AT TIME ZONE 'Africa/Lubumbashi')::date::text date FROM co_load_executions WHERE order_id=$1",[matched.order.id]);
  assert.equal(pending.items.find(row=>row.order_id===matched.order.id)?.loading_date,executed.date);
  assert(pending.customer_options.some(row=>row.id===customer.id));
  await api(base+'/generate','admin',{expected_revision:1,source_signature:details.source_signature,reason:'Stale synthetic packing generation'},409);
  const packingAudit=await api('/v27/audit?'+new URLSearchParams({category:'FAILURE',search:details.source.document_no}));
  assert(packingAudit.items.some(row=>row.entity_id===matched.order.id&&row.after_data?.stage==='GENERATE_SHIPPING_DOCUMENTS'&&
   row.after_data.code==='CO_PACKING_STALE'));
  const generated=await api(base+'/generate','admin',{expected_revision:0,source_signature:details.source_signature,reason:'Synthetic rc3 integration evidence'});
  const listed=await api(packing+'?'+new URLSearchParams({...filter,document_status:'GENERATED'}));
  assert.equal(listed.items.find(row=>row.order_id===matched.order.id)?.packing_revision,1);
  const revisions=packing+'/'+matched.order.id+'/revisions';
  assert.equal((await api(revisions)).items[0].revision,1);
  await api(revisions,'customer_admin',undefined,404);
  const downloaded=await request(base+'/file');assert.equal(downloaded.statusCode,200);
  assert.equal(crypto.createHash('sha256').update(downloaded.rawPayload).digest('hex'),generated.file_sha256);
  assert.equal(downloaded.headers['x-content-sha256'],generated.file_sha256);
  const book=new(require('exceljs').Workbook)();await book.xlsx.load(downloaded.rawPayload);
  const sheet=book.worksheets[0],bag=(await api('/cobalt/stock/batches/'+prep.id)).items[0];
   assert.equal(details.source.shipping_date,today);
   assert.equal(sheet.getCell('E7').value.toISOString().slice(0,10),today);
  assert.equal(sheet.getCell('E24').value,'N/A');
  assert.equal(sheet.getCell('C30').value,bag.bag_no);
  assert.equal(sheet.getCell('E30').value,'RC2-SEAL-'+salt);
  assert.equal(sheet.getCell('F30').value,647.123);
  assert.equal(sheet.getCell('G30').value,650.123);
  const {rows:[customerAtIssue]}=await c.query('SELECT name FROM co_customer_profiles WHERE id=$1',[customer.id]);
  await c.query('UPDATE co_customer_profiles SET name=$2,version=version+1 WHERE id=$1',[customer.id,'Synthetic renamed cobalt consignee']);
  try{
   assert.equal((await api(base)).source.customer.name,details.source.customer.name);
   const archived=await request(base+'/revisions/1/file');
   assert.equal(archived.statusCode,200);
   assert.deepEqual(archived.rawPayload,downloaded.rawPayload);
  }finally{
   await c.query('UPDATE co_customer_profiles SET name=$2,version=version+1 WHERE id=$1',[customer.id,customerAtIssue.name]);
  }
  const report=await api('/cobalt/reports');
  assert.equal(report.shippingSummary.arecoms_mt,'0.35641');
  const outbound=report.outbound.find(item=>item.document_no===generated.document_no);
  assert(outbound);assert.equal(Number(outbound.actual_net_kg),647.123);
  const exported=await request('/cobalt/reports/export','admin',{filters:report.filters,signature:report.signature});
  assert.equal(exported.statusCode,200,exported.body.slice(0,200));
  const reportsBook=new(require('exceljs').Workbook)();await reportsBook.xlsx.load(exported.rawPayload);
  assert(JSON.stringify(reportsBook.worksheets.map(ws=>ws.getSheetValues())).includes('0.35641'));
   const earlier=new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
   const correctionPath='/cobalt/execution/orders/'+matched.order.id+'/outbound-date-corrections';
   const amend=await api(correctionPath,'admin',{expected_date:today,outbound_date:earlier,reason:'Verify corrected shipment date on cobalt packing list'});
   const reviewPath=correctionPath+'/'+amend.id+'/review';
   const firstReview=await api(reviewPath,'admin',{version:amend.version,decision:'APPROVED'});
   await api(reviewPath,'admin',{version:firstReview.version,decision:'APPROVED'});
   const newSource=await api(base);
   assert.equal(newSource.source.shipping_date,earlier);
   assert.equal(newSource.document_date_stale,true);
   assert.equal(newSource.revisions[0].current,false);
   const waitingForReissue=await api(packing+'?'+new URLSearchParams({...filter,document_status:'MISSING'}));
   assert.equal(waitingForReissue.items.find(row=>row.order_id===matched.order.id)?.document_date_stale,true);
   assert.equal((await request(base+'/file')).statusCode,409);
   const original=await request(base+'/revisions/1/file');
   assert.equal(original.statusCode,200);
   assert.deepEqual(original.rawPayload,downloaded.rawPayload);
   const {layout}=await api(base+'/preview');
   const shownDay=new Date(earlier+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
   assert.equal(layout.rows.flatMap(row=>row.cells).find(cell=>cell.address==='E7').text,shownDay);
   assert.equal((await api(base+'/generate','admin',{expected_revision:1,source_signature:newSource.source_signature,reason:'Corrected shipment date after two approvals'})).revision,2);
   const reissued=await request(base+'/file');assert.equal(reissued.statusCode,200);
   const reissuedBook=new(require('exceljs').Workbook)();await reissuedBook.xlsx.load(reissued.rawPayload);
   assert.equal(reissuedBook.worksheets[0].getCell('E7').value.toISOString().slice(0,10),earlier);
   const transportPath='/cobalt/execution/orders/'+matched.order.id+'/outbound-transport-corrections';
   const originalTransport=await api(transportPath,'logistics_field_operator');
   const replacement={vehicle_no:'CO-AUDIT-CORRECTED',trailer_one:'CO-TRAILER-1',trailer_two:'CO-TRAILER-2',
    container_no:'CO-CONTAINER',driver_name:'Synthetic Cobalt Driver',passport_no:'CO-AUDIT-PASSPORT'};
   const transportRequest=await api(transportPath,'logistics_field_operator',{token:originalTransport.token,transport:replacement,reason:'Verified cobalt transport evidence'});
   const transportReview=transportPath+'/'+transportRequest.id+'/review',yes={version:transportRequest.version,decision:'APPROVED'};
   const logisticsTransport=await api(transportReview,'logistics_manager',yes);
   const linkedPlan='/cobalt/loading/plans/'+originalTransport.plan_id;
   assert.equal((await api(linkedPlan)).plan.vehicle_no,originalTransport.transport.vehicle_no);
   const {rows:[{id:bpId}]}=await c.query(`SELECT id FROM customs_bp_documents
    WHERE product_code='CO_HYDROXIDE' AND coalesce(current_source_ids,source_ids) @> ARRAY[$1::uuid]`,[matched.order.id]);
   const bpArchive='/cobalt/customs/bp/'+bpId,priorBP=await api(bpArchive);
   await api(transportReview,'production_manager',{...yes,version:logisticsTransport.version});
   const refreshedBP=await api(bpArchive);
   assert.equal(refreshedBP.revision,priorBP.revision+1);
   assert.equal(refreshedBP.number,priorBP.number);
   assert.equal(refreshedBP.rows.find(row=>row.id===matched.order.id).trailer_one,replacement.trailer_one);
   assert.equal(refreshedBP.source_pending,false);
   const correctedPlan=await api(linkedPlan);
   assert.deepEqual(correctedPlan.plan.corrected_transport,replacement);
   assert.equal(correctedPlan.plan.vehicle_no,replacement.vehicle_no);
   const correctedSource=await api(base);
   assert.equal(correctedSource.source.transport.truck_no,replacement.vehicle_no);
   assert.equal(correctedSource.source.transport.passport_no,replacement.passport_no);
   assert.equal(correctedSource.document_transport_stale,true);
   assert.equal((await request(base+'/file')).statusCode,409);
   const waitingTransport=await api(packing+'?'+new URLSearchParams({...filter,document_status:'MISSING'}));
   assert.equal(waitingTransport.items.find(row=>row.order_id===matched.order.id)?.document_transport_stale,true);
   assert.equal((await api(base+'/generate','admin',{expected_revision:2,source_signature:correctedSource.source_signature,reason:'Corrected vehicle and driver details'})).revision,3);
   assert.deepEqual((await request(base+'/revisions/1/file')).rawPayload,downloaded.rawPayload);
   if(browserApproval)E.save('v491-cobalt-issue-evidence.json',{status:'PASS',syntheticOnly:true,browserApproval:true,
    lot:prep.preparation_batch_no,loading:matched.order.code,outbound:details.source.outbound_no,
    packingList:generated.document_no,packingVersion1Sha256:generated.file_sha256,originalDate:today,correctedDate:earlier,
    archivedFileUnchanged:true,bagMatchRace,finishedBags:1,grossKg:sheet.getCell('G30').value,netKg:sheet.getCell('F30').value,
    estimatedMetalMt:'0.23296',confirmedMetalMt:report.shippingSummary.arecoms_mt});
 });
 await check('posted cobalt batch moves to the approved sales month with the original confirmed invoice',async()=>{
  const source='/cobalt/sales-workflow/plans/'+sales.id,targetId=await P.salesPlan(planApi,f,co,'2099-01'),target='/cobalt/sales-workflow/plans/'+targetId;
  const before=await api(source),row=before.posted_batches.find(r=>r.loading_id===matched.order.id);
  assert(row?.confirmed_at);
  const archiveUrl='/cobalt/packing/orders/'+matched.order.id,archive=await api(archiveUrl);
  if(!app.server.listening)await app.listen({host:'127.0.0.1',port:f.appCfg.port});
  const browser=await require('playwright').chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||undefined});
  const applicant=f.accounts.find(a=>a.role==='sales_operator');
  let change;
  try{
   const page=await browser.newPage({viewport:{width:1280,height:900}});
   await page.addInitScript(id=>localStorage.setItem('musonoi-product:'+id,'CO_HYDROXIDE'),applicant.id);
   await page.addLocatorHandler(page.locator('#task-notice[open] [data-task-dismiss]'),button=>button.click());
   await page.goto(f.appCfg.origin+'/sales-plans/'+sales.id);
   await page.locator('#login-username').fill(applicant.username);
   await page.locator('#login-password').fill(applicant.password);
   await page.locator('#login-form button[type=submit]').click();
   const locale=page.locator('.top-actions [data-language]');
   for(const [lang,label] of [['en','Stock Issue and Invoice Confirmation'],['fr','Sorties de stock et confirmation des factures']]){
    await locale.selectOption(lang);
    await page.locator('#sales-invoice-batches h2').getByText(label,{exact:true}).waitFor();
    assert(await page.locator('.sales-execution-metrics + .sales-plan-fields').isVisible());
   }
   await page.locator('[data-sales-month-select]').first().check();
   await page.locator('#sales-month-bulk').click();
   const form=page.locator('#sales-batch-month-form');
   await form.locator('[name=target_plan_id]').selectOption(targetId);
   await form.locator('[name=reason]').fill('Synthetic sales month reassignment');
   const sent=page.waitForResponse(r=>r.url().endsWith('/batch-month/request')&&r.request().method()==='POST');
   await form.locator('button').click();
   const response=await sent;assert.equal(response.status(),200,await response.text());change=await response.json();
   await page.locator('#sales-batch-month-transfers tbody tr').filter({hasText:'2099-01'}).waitFor();
  }finally{await browser.close();await signIn(applicant);}
  assert.equal(change.batch_id,prep.id);
  const exported=await request(source+'/posted-batches/export');
  assert.equal(exported.statusCode,200,exported.body.slice(0,250));
  const stockIssueBook=new(require('exceljs').Workbook)();await stockIssueBook.xlsx.load(exported.rawPayload);
  const exportedRow=stockIssueBook.worksheets[0].getRow(7);
  assert.equal(exportedRow.getCell(2).value,row.batch_no);
  assert.equal(exportedRow.getCell(4).value,Number(require('../../dist/tonnes.js').format(row.net_mt)));
  assert.equal(exportedRow.getCell(4).numFmt,'#,##0.0000');
  assert.equal(exportedRow.getCell(5).value,row.invoice_no);
  assert.equal((await request(source+'/posted-batches/export','sales_operator')).statusCode,
   (await api('/me','sales_operator')).permissions.includes('inventory:export')?200:403);
  const review={request_id:change.id,decision:'APPROVED'};
  assert((await api('/cobalt/ui461/tasks','sales_manager')).pending.some(t=>t.id===change.id&&t.kind==='SALES_BATCH_MONTH_REVIEW'));
  await api(source+'/batch-month/review','logistics_manager',review,403);
  await api(target+'/batch-month/review','sales_manager',review);
  const after=await api(source),to=await api(target),moved=to.posted_batches.find(r=>r.loading_id===row.loading_id);
  assert(moved);assert(!after.posted_batches.some(r=>r.loading_id===row.loading_id));
  assert.equal(moved.invoice_no,row.invoice_no);assert.equal(moved.confirmed_at,row.confirmed_at);assert.equal(moved.confirmed_by,row.confirmed_by);
  assert.equal(Number(to.execution.posted),Number(row.net_mt));assert.equal(Number(to.execution.invoiced),Number(row.net_mt));
  const oldReport=(await api('/cobalt/reports?sales_plan_id='+sales.id)).execution.find(p=>p.id===sales.id);
  const newReport=(await api('/cobalt/reports?month=2099-01&sales_plan_id='+targetId)).execution.find(p=>p.id===targetId);
  assert.equal(Number(oldReport.invoiced_net_kg),0);
  assert.equal(Number(newReport.actual_net_kg),Number(row.net_mt)*1000);
  assert.equal(Number(newReport.invoiced_net_kg),Number(row.net_mt)*1000);
  assert.deepEqual(await api(archiveUrl),archive);
  const stored=(await c.query('SELECT * FROM sales_invoice_confirmations WHERE product_code=$1 AND loading_id=$2',[co,row.loading_id])).rows;
  assert.equal(stored.length,1);assert.equal(stored[0].plan_id,sales.id);
  const reversal={batch_ids:[prep.id,'ffffffff-ffff-ffff-ffff-ffffffffffff'],target_plan_id:sales.id,reason:'Verify transaction rollback'};
  await api(target+'/batch-month/request','admin',reversal,409);
  const {items:[undo]}=await api(target+'/batch-month/request','admin',{...reversal,batch_ids:[prep.id]});
  assert((await api(target)).batch_month_transfers.history.find(change=>change.id===undo.id).can_review);
  await api(target+'/batch-month/review','admin',{request_ids:[undo.id,'ffffffff-ffff-ffff-ffff-ffffffffffff'],decision:'APPROVED'},409);
  const {items:[approved]}=await api(target+'/batch-month/review','admin',{request_ids:[undo.id],decision:'APPROVED'});
  assert.equal(approved.reviewed_by,undo.requested_by);
  assert((await api(source)).posted_batches.some(item=>item.loading_id===row.loading_id));
 });
 await check('administrator completes sequential loading and outbound approvals and posts once without ARECOMS',async()=>{
  const role='logistics_field_operator',manager='logistics_manager';
  const pp='/cobalt/preparation-plans',lot=P.batch(co,Number.parseInt(salt.slice(0,6),16)+1001);
  const draft=(await api(pp+'/batch','export_supervisor',{
   items:[{warehouse_id:f.warehouse,batch_no:lot,allocate_at_loading:true}],submit:true
  })).items[0];
  const pending=await api(pp+'/'+draft.id);
  const intakePlan=await api(pp+'/'+draft.id+'/approve','logistics_manager',{version:pending.version});
  const assignment=()=>api(pp+'/'+draft.id);
  assert.deepEqual([intakePlan.customer_id,intakePlan.contract_no,intakePlan.shipment_month],[null,null,null]);
  const p=await api('/cobalt/preparations',role,{preparation_plan_id:intakePlan.id,project_id:f.project,warehouse_id:f.warehouse,total_bags:1});
  const receipt='/cobalt/preparations/'+p.id,work=receipt+'/work';
  await api(receipt+'/submit',role,{version:p.version});
  let w=await api(work,role),bag=w.bags[0];
  await api(work+'/save',role,{batch_version:w.work.version,bags:[{bag_id:bag.bag_id,version:bag.version,actual_gross_kg:'650',seal_no:'NO-ASSAY-'+salt,sampled:true}]});
  w=await api(work,role);
  assert.equal(w.metal.measured_estimated_mt,'0.23292');
  const loc=(await c.query('SELECT id,version FROM co_locations WHERE code=$1',['RC2-'+salt])).rows[0];
  const place={preparation_id:p.id,batch_version:w.work.version,selection:'ALL',target_location_id:loc.id,target_version:loc.version,source:'PREPARATION'};
  const position=await api('/cobalt/stock/place-preview','site_supervisor',place);
  await api('/cobalt/stock/place','site_supervisor',{...place,preview_hash:position.preview_hash});
  await api(work+'/submit',role,{batch_version:w.work.version});w=await api(work,role);
  await api(work+'/approve','site_supervisor',{batch_version:w.work.version});
  await api(receipt+'/production-approve','production_manager',{version:(await api(receipt)).version});
  const inStock=await api('/cobalt/metal?preparation_id='+p.id);
  assert.equal(inStock.items[0].bags,1);assert.equal(inStock.items[0].net_mt,'0.6470');assert.equal(inStock.items[0].estimated_mt,'0.23292');
  assert.equal((await api(receipt)).metal.inventory.estimated_mt,'0.23292');
  const vehicle=await api('/cobalt/sales/plans/'+sales.id+'/dispatch/vehicles',manager,{
   plan_version:(await api('/cobalt/sales-workflow/plans/'+sales.id)).version,shipment_month:today.slice(0,7),truck_no:'NA'+salt.toUpperCase(),
   capacity_tonnes:'30',trailer_no:'NEW-TRAILER',driver_name:'Second Driver',passport_no:'Second Passport',transporter:'Second Carrier',destination:'Synthetic Depot'});
  const arrival=await api('/cobalt/sales/arrivals/'+vehicle.id,role,{
   dispatch_version:vehicle.version,arrived_at:new Date(Date.now()-1000).toISOString(),trailer_one:'NEW-TRAILER',trailer_two:'',
   driver_name:'Second Driver',passport_no:'Second Passport',transporter:'Second Carrier',container_no:'',exception_remark:''});
  const args=new URLSearchParams({sales_plan_id:sales.id,preparation_id:p.id,arrival_id:arrival.id}),pv=await api('/cobalt/loading/preview?'+args);
  assert.equal(pv.ready,true,JSON.stringify(pv.issues));
  const license_id=licensePath.split('/').at(-1),data={...Object.fromEntries(args),planned_load_date:today,destination:'Synthetic destination',remark:'',...pv.versions};
  const suggested=(await api('/cobalt/export-permits/options?'+new URLSearchParams({sales_plan_id:sales.id,planned_load_date:today,invoice_preview_id:license_id}),manager)).invoice_preview;
  const first=await api('/cobalt/loading/plans','admin',{...data,license_id,auto_invoice:true});
  assert.equal(first.invoice_no,suggested);
  const assigned=await assignment();
  assert.deepEqual([assigned.sales_plan_id,assigned.customer_id,assigned.shipment_month],[sales.id,customer.id,sales.shipment_month]);
  await api('/cobalt/loading/plans/'+first.id+'/cancel','admin',{version:first.version,reason:'Release synthetic unassigned batch'});
  const released=await assignment();
  assert.deepEqual([released.sales_plan_id,released.customer_id,released.shipment_month],[null,null,null]);
  assert(released.events.some(e=>e.loading_plan_id===first.id&&e.reason==='LOADING_ALLOCATION_RELEASED'));
  const lp=await api('/cobalt/loading/plans','admin',{...data,license_id,auto_invoice:true});
  assert.notEqual(lp.invoice_no,first.invoice_no);
  assert.equal(lp.packing_list_no,lp.invoice_no+'-PL');
  const match=await api('/cobalt/loading/preview?'+new URLSearchParams({...Object.fromEntries(args),plan_id:lp.id}));
  await api('/cobalt/loading/plans/'+lp.id+'/match','admin',{version:lp.version,preview_hash:match.preview_hash});
  const order=(await api('/cobalt/loading/plans/'+lp.id)).order,execution='/cobalt/execution/orders/'+order.id;
  const advance=async(action,extra={})=>{
   const data=await api(execution);
   return api(execution+'/'+action,'admin',{...(action==='start'?{order_version:data.order.version}:{version:data.execution.version}),note:'No assay fixture',...extra});
  };
  assert.equal((await api(execution)).shipment_status,'PENDING_OUTBOUND');
  assert.equal((await api('/cobalt/metal?preparation_id='+p.id)).items[0].bags,1);
  await advance('start');await advance('confirm',{confirmation:'ALL_BAGS'});await advance('approve');
  await advance('depart',{actual_departure:true,outbound_date:today});
  await advance('submit-outbound');
  const submitted=await api(execution);
  await api(execution+'/production-approve','admin',{version:submitted.execution.version},409);
  await advance('logistics-approve');await advance('production-approve');
  const posted=await api(execution);
  const adminId=f.accounts.find(account=>account.role==='admin').id;
  for(const key of ['started_by','confirmed_by','load_reviewed_by','submitted_by','logistics_by','production_by'])
   assert.equal(posted.execution[key],adminId,key);
  const metal=await api('/cobalt/metal/outbounds/'+order.id);
  assert.equal(metal.legacy_metal_mt,null);assert.equal(metal.confirmed_mt,null);assert.equal(metal.shipment_status,'PENDING_ARECOMS');
  assert.equal((await api('/cobalt/metal?preparation_id='+p.id)).items.length,0);
  assert((await api('/cobalt/metal?view=outbound&status=PENDING_ARECOMS')).items.some(r=>r.order_id===order.id));
  const bpBase='/cobalt/customs/bp',existingBP=(await api(bpBase)).documents[0];
  assert(existingBP);
  await require('./bp-lot-revision.cjs').verifyBatchRevision(api,request,
   (path,body,key=crypto.randomUUID())=>app.inject({method:'PATCH',url:'/api/v1'+path,payload:body,
    headers:{...sessions.admin,'x-product-code':'CO_HYDROXIDE','idempotency-key':key}}),bpBase,existingBP.id,order.id);
  const migration=require('node:fs').readFileSync(require('node:path').join(__dirname,
   '../../db/migrations/251_v493_export_license_gate_usage.sql'),'utf8');
  await c.query('BEGIN');
  try{
   // Restore pre-upgrade data around actual completed and unexited synthetic vehicle workflows.
   await c.query(`DROP TRIGGER export_license_record_gate_exit ON gate_exits;
    DROP FUNCTION export_license_record_gate_exit();
    DROP VIEW export_license_gate_evidence;
    ALTER TABLE export_license_allocations DROP COLUMN gate_exit_permit_id;
    ALTER TABLE export_licenses DROP CONSTRAINT export_license_physical_tonnes;`);
   await c.query("UPDATE export_licenses SET standard_amount=false,unit_basis='COBALT_MT',unit='CO-MT' WHERE id=$1",[license_id]);
   const {rows:[before]}=await c.query('SELECT quantity FROM export_licenses WHERE id=$1',[license_id]);
   const exited=(await c.query(`UPDATE export_license_allocations SET state='RESERVED',used_quantity=0,
    closed_at=NULL,reserved_quantity=0.35641 WHERE co_plan_id=$1 RETURNING id`,[plan.id])).rows[0];
   const unexited=(await c.query(`UPDATE export_license_allocations SET reserved_quantity=0.23292
    WHERE co_plan_id=$1 RETURNING id`,[lp.id])).rows[0];
   const settled=(await c.query(`UPDATE export_license_allocations SET state='SETTLED',
    invoice_no=$2,used_quantity=0.22222 WHERE id=(SELECT id FROM export_license_allocations
      WHERE license_id=$1 AND state='RELEASED' ORDER BY created_at,id LIMIT 1) RETURNING id`,
   [license_id,'SYNTH-HISTORIC-SETTLED-'+salt])).rows[0];
   const pending=(await c.query(`INSERT INTO export_license_actions (license_id,action,payload,reason,requested_by)
    VALUES($1,'SETTLE','{}','Synthetic legacy request',$2) RETURNING id`,[license_id,adminId])).rows[0];
   await c.query(migration);
   const {rows:[licensed]}=await c.query('SELECT quantity,unit_basis,unit FROM export_licenses WHERE id=$1',[license_id]);
   assert.deepEqual(licensed,{quantity:before.quantity,unit_basis:'PHYSICAL_MT',unit:'MT'});
   const row=async id=>(await c.query('SELECT state,reserved_quantity,used_quantity,gate_exit_permit_id FROM export_license_allocations WHERE id=$1',[id])).rows[0];
   const converted=await row(exited.id),stillReserved=await row(unexited.id),unchanged=await row(settled.id);
   assert.equal(converted.state,'SETTLED');
   assert(converted.gate_exit_permit_id);
   assert.equal(Number(converted.used_quantity),0.647123);
   assert.equal(stillReserved.state,'RESERVED');
   assert.equal(Number(stillReserved.reserved_quantity),0.647);
   assert.equal(stillReserved.gate_exit_permit_id,null);
   assert.equal(unchanged.state,'SETTLED');
   assert.equal(Number(unchanged.used_quantity),0.22222);
   assert.equal(unchanged.gate_exit_permit_id,null);
   assert.equal((await c.query('SELECT decision FROM export_license_actions WHERE id=$1',[pending.id])).rows[0].decision,'REJECTED');
  }finally{await c.query('ROLLBACK');}
  if(!browserApproval)E.save('rc2-cobalt-browser-fixture.json',{database:name,account:f.accounts.find(account=>account.role==='admin'),
   planId:sales.id,batchNo:intakePlan.batch_no});
 });
 await check('two posted lots share a single reassignment request and approval transaction',async()=>{
  const source='/cobalt/sales-workflow/plans/'+sales.id,original=await api(source);
  const batches=original.posted_batches.filter(item=>!item.historical_source_id);
  assert.equal(batches.length,2);
  const batchIds=batches.map(batch=>batch.batch_id);
  const {items:targets}=await api(source+'/batch-month/options?batch_id='+batchIds[0]);
  const target=targets.find(plan=>plan.shipment_month==='2099-01');
  assert(target);
  const {items:changes}=await api(source+'/batch-month/request','admin',{
   batch_ids:batchIds,target_plan_id:target.id,reason:'Synthetic reassignment of two lots'
  });
  assert.equal(changes.length,2);
  assert.equal((await api(source)).posted_batches.length,2);
  const {items:approved}=await api(source+'/batch-month/review','admin',{
   request_ids:changes.map(change=>change.id),decision:'APPROVED'
  });
  assert.equal(approved.length,2);
  const destination=await api('/cobalt/sales-workflow/plans/'+target.id);
  assert.deepEqual(destination.posted_batches.map(batch=>batch.batch_id).sort(),batchIds.sort());
  assert.equal((await api(source)).posted_batches.length,0);
 });
 }finally{await app?.close();await c.end();E.save(browserApproval?'v491-cobalt-browser-suite.json':'rc2-core-results.json',
  {checks,status:checks.every(x=>x.status==='PASS')?'PASS':'FAIL',syntheticOnly:true});}
});
