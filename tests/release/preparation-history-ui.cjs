'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path');
const X=require('xlsx'),{chromium}=require('playwright'),E=require('./environment.cjs'),P=require('./preparation-fixture.cjs');
const {migrate}=require('../../scripts/production-db.cjs');
const products=['CU_CATHODE','CO_HYDROXIDE'];
const cobalt=product=>product==='CO_HYDROXIDE';
const prefix=product=>cobalt(product)?'/cobalt':'';
const routes={RECEIPT:'/receipts',LOADING_PLAN:'/loading-plans',LOADING_ORDER:'/outbounds',OUTBOUND:'/stock-outbound'};

async function archive(api,f,product,suffix=''){
 const co=cobalt(product),tag=(co?'QA-CO':'QA-CU')+suffix,lot=P.batch(product,suffix?702:701),document='QA-PL-'+tag;
 const rows=Array.from({length:29},()=>[]);
 rows[0]=['PACKING LIST'];rows[2]=['','','','Packing List No:',document];rows[3]=['','','','Lot No:',lot];
 rows[6]=['','','','Shipping Date:','2020-03-05'];rows[21]=['Synthetic '+(co?'CO-AUDIT':'CU-AUDIT'),'','','','QA-TRUCK-'+tag];
 rows[28]=['No','Description',co?'Bag No':'Bundle No',co?null:'Sheets Qty','Seal No','Net Weight (KG)','Gross Weight (KG)'];
 rows.push([1,'Synthetic',tag+'-001',co?null:48,tag+'-SEAL1',647,650],
  [2,'Synthetic',tag+'-002',co?null:48,tag+'-SEAL2',653,656],['Total',null,null,null,null,1300,1306]);
 const wb=X.utils.book_new();X.utils.book_append_sheet(wb,X.utils.aoa_to_sheet(rows),'PL');
 const file={file_name:document+'.xlsx',file_base64:X.write(wb,{type:'base64',bookType:'xlsx'}),warehouse_id:f.warehouse};
 const base='/historical-movements/batch',validated=(await api('admin',product,base+'/preview',{files:[file]})).results[0];
 assert(validated.importable,JSON.stringify(validated.issues));
 const loaded=(await api('admin',product,base+'/confirm',{files:[{...file,preview_token:validated.preview_token}]})).results[0];
 assert.equal(loaded.status,'IMPORTED');
 const record=await api('admin',product,'/historical-movements/'+loaded.id);
 return {source:loaded.id,document,idByKind:Object.fromEntries(record.documents.map(doc=>[doc.kind,doc.id])),unitTag:tag};
}

test('copper and cobalt preparation batches and historical navigation on independent TEST',async t=>{
 const {client:c,name}=await E.database();let app,browser;
 try{
  await migrate(c,{apply:true,appPassword:process.env.WMS_TEST_APP_PASSWORD,environment:'test'});
  const f=await E.seed(c,name),port=4397,origin='http://127.0.0.1:'+port;
  app=await require('../../server/app.cjs').build({config:{...f.appCfg,port,origin,trustedProxyIps:'127.0.0.1'}});
  const sessions=new Map();
  async function login(role){
   const account=f.accounts.find(a=>a.role===role),r=await app.inject({method:'POST',url:'/api/v1/auth/login',
    remoteAddress:'127.78.0.'+(f.accounts.indexOf(account)+1),headers:{origin},payload:{username:account.username,password:account.password}});
   assert.equal(r.statusCode,200);
   const headers={origin,cookie:r.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':r.json().csrfToken};
   sessions.set(role,headers);return headers;
  }
  async function request(role,product,url,body,key=crypto.randomUUID(),method=body?'POST':'GET'){
   return app.inject({method,url:'/api/v1'+url,headers:{
    ...(sessions.get(role)||await login(role)),'x-product-code':product,'idempotency-key':key},...(body?{payload:body}:{})});
  }
  async function api(role,product,url,body,expected=200,method){
   const r=await request(role,product,url,body,undefined,method);assert.equal(r.statusCode,expected,url+' '+r.body.slice(0,350));return r.json();
  }
  async function pendingWork(product,query=''){
   const co=cobalt(product),path=co?'/cobalt/sales-workflow/preparations':'/v34/lists/lots';
   const data=await api('admin',product,path+query);
   return (co?data.summary:data).pending_preparation_plan_count;
  }
  const fixtures={};
  for(const product of products)await t.test(product+' scoped lookup, validation, atomic save and replay',async()=>{
   const plan=await P.salesPlan(api,f,product),base=prefix(product)+'/preparation-plans';
   const item=n=>({sales_plan_id:plan,shipment_month:P.localMonth(),batch_no:P.batch(product,n)});
   const occupied=await P.approved(api,product,plan,item(780).batch_no);
   const approval=(await api('export_supervisor',product,base+'/'+occupied.id))._approval;
   assert.equal(approval.kind,'preparation-plan');
   assert.deepEqual(approval.history.items.map(row=>[row.action,row.role_code]),[
    ['APPROVE','logistics_manager'],['SUBMIT','export_supervisor'],['CREATE','export_supervisor']
   ]);
   const searched=await api('export_supervisor',product,base+'/occupied?'+new URLSearchParams({search:item(780).batch_no}));
   assert.equal(searched.items.length,1);assert.equal(searched.items[0].state,'APPROVED');
   const customer=searched.items[0].customer_name;
   assert.match(customer,/Synthetic/);
   assert((await api('export_supervisor',product,base+'/occupied?'+new URLSearchParams({search:customer}))).items.some(row=>row.batch_no===item(780).batch_no));
   await api('production_operator',product,base+'/occupied',null,403);
   await api('production_operator',product,base+'/batch',{items:[item(786)]},403);
   const validation=await api('export_supervisor',product,base+'/batch/preview',{items:[item(780),item(781),item(782),item(782)]});
   assert.deepEqual(validation.items.map(r=>r.error),['备货批次号已占用',null,'录入表内重复','录入表内重复']);
   await api('export_supervisor',product,base+'/batch',{items:[item(781),item(780)]},409);
   assert(!(await api('export_supervisor',product,base+'?search='+item(781).batch_no)).total);
   const body={items:[item(783),item(784)]},key=crypto.randomUUID();
   const first=await request('export_supervisor',product,base+'/batch',body,key);
   assert.equal(first.statusCode,200,first.body);
   assert(first.json().items.every(row=>row.state==='DRAFT'));
   const repeated=await request('export_supervisor',product,base+'/batch',body,key);
   assert.deepEqual(repeated.json(),first.json());
   const receipt=await api('export_supervisor',product,base+'/operations/status?'+new URLSearchParams({method:'POST',path:base+'/batch',key}));
   assert.equal(receipt.committed,true);
   const race=await Promise.all([request('export_supervisor',product,base+'/batch',{items:[item(787),item(788)]}),
    request('export_supervisor',product,base+'/batch',{items:[item(787),item(789)]})]);
   assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409]);
   const failedLot=race[0].statusCode===409?788:789;
   assert.equal((await api('export_supervisor',product,base+'?search='+item(failedLot).batch_no)).total,0);
   fixtures[product]={plan,customer,occupied,item,history:await archive(api,f,product)};
  });
  assert(products.every(product=>fixtures[product]),'Required copper and cobalt fixtures were created');
  for(const product of products)await t.test(product+' reopens the same approved plan after formal work cancellation',async()=>{
   const co=cobalt(product),fx=fixtures[product],base=prefix(product)+'/preparation-plans';
   const item=fx.item(798),work=await P.approved(api,product,fx.plan,item.batch_no);
   const waiting=await pendingWork(product);
   assert.equal(waiting,2,'Only the two approved and unlinked plans are counted');
   assert.equal(waiting,(await api('admin',product,base+'?executable=1')).total);
   if(!co){
    assert.equal(await pendingWork(product,'?search='+item.batch_no),1);
    assert.equal(await pendingWork(product,'?search='+fx.item(783).batch_no),0,'Draft plan is not counted');
   }
   let url,payload;
   if(co){
    url='/cobalt/preparations';
    payload={project_id:f.project,warehouse_id:f.warehouse,total_bags:1};
   }else{
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const draft=await api('production_operator',product,'/receipts',{project_id:f.project,
     lines:[{...E.receiptBundle(day,798),sheets_per_bundle:48,inbound_at:new Date().toISOString()}]});
    const submitted=await api('production_operator',product,'/receipts/'+draft.id+'/submit',{version:draft.version});
    await api('production_manager',product,'/receipts/'+draft.id+'/confirm',{version:submitted.version});
    const {rows:[bundle]}=await c.query('SELECT id FROM bundles WHERE receipt_id=$1',[draft.id]);
    await c.query("UPDATE stock_map_source SET status='VERIFIED',source_sha256=$1,source_name='Synthetic CI geometry',notes='Synthetic test only'",[crypto.createHash('sha256').update('PREPARATION REUSE GEOMETRY').digest('hex')]);
    await c.query("UPDATE stock_map_cells SET x=0,y=0,width=100,height=100 WHERE code='P1-01'");
    const slot=await api('admin',product,'/masters/locations',{project_id:f.project,warehouse_id:f.warehouse,code:'P1-01',active:true});
    await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code='P1-01' WHERE id=$1",[slot.id]);
    url='/v261/lots';
    payload={planned_location_id:slot.id,items:[{bundle_id:bundle.id,sample_required:false}]};
   }
   const create=plan=>api('admin',product,url,{...payload,preparation_plan_id:plan});
   const first=await create(work.id),lookup=base+'/occupied?'+new URLSearchParams({search:item.batch_no});
   assert.equal(await pendingWork(product),waiting-1);
   const created=(await api('admin',product,base+'?search='+item.batch_no)).items[0];
   assert.equal(created.work_state,co?'DRAFT':'WORKING');
   const batch=body=>api('export_supervisor',product,base+'/batch/preview',{items:[body]});
   assert.equal((await batch(item)).items[0].error,'备货批次号已占用');
   assert((await api('export_supervisor',product,lookup)).items.some(row=>row.batch_no===item.batch_no));
   const reason='Synthetic pre-final-approval cancellation';
   if(co){
    const withdrawn=await api('admin',product,url+'/'+first.id+'/withdraw',{version:first.version,reason});
    assert.equal(withdrawn.status,'WITHDRAWN');
   }else{
    const weighed=(await api('admin',product,'/v262/lots/'+first.id+'/weigh',{version:first.version,
     items:(await api('admin',product,url+'/'+first.id)).items.map(row=>({bundle_id:row.id,item_version:row.item_version,gross_weight:'2.0350',seal_no:'REUSE-798'}))})).lot;
    const pending=await api('admin',product,url+'/'+first.id+'/submit',{version:weighed.version});
    assert.equal((await api('admin',product,base+'/'+work.id)).work_state,'PENDING');
    const withdrawn=await api('admin',product,'/v262/lots/'+first.id+'/withdraw',{version:pending.version});
    assert.equal((await batch(item)).items[0].error,'备货批次号已占用');
    const cancelled=await api('admin',product,'/v262/lots/'+first.id+'/revoke',
     {version:withdrawn.version,reason,work_stopped:true,physical_state_verified:true,observation:'Synthetic physical state checked'});
    assert.equal(cancelled.workflow_state,'CANCELLED');
   }
   const old=await api('export_supervisor',product,base+'/'+work.id);
   assert.equal(old.state,'APPROVED');
   assert.equal(old[co?'co_preparation_id':'allocation_id'],null);
   assert.equal(old.work_state,null);
   assert.equal(await pendingWork(product),waiting);
   assert(!old.actions.edit);
   assert.deepEqual(old.events.filter(event=>event.action==='WORK_CANCEL').map(event=>event.reason),[reason]);
   assert(old._approval.history.items.some(row=>row.action==='WORK_CANCEL'&&row.note===reason));
   assert(old._approval.history.items.some(row=>row.action==='APPROVE'));
   assert((await api('export_supervisor',product,lookup)).items.some(row=>row.batch_no===item.batch_no));
   assert.equal((await batch(item)).items[0].error,'备货批次号已占用');
   const available=await api('admin',product,base+'?executable=1&search='+item.batch_no);
   assert.equal(available.items[0].id,work.id);
   const second=await create(work.id);
   assert.notEqual(second.id,first.id);
   assert.equal(await pendingWork(product),waiting-1);
   assert.equal(second[co?'preparation_batch_no':'lot_no'],item.batch_no);
   const legacy=await api('admin',product,url+'/'+first.id);
   assert.equal(co?legacy.status:legacy.workflow_state,co?'WITHDRAWN':'CANCELLED');
   assert.equal((await batch(item)).items[0].error,'备货批次号已占用');
  });
  for(const product of products)await t.test(product+' completes historical dispatch and invoice work from unique source trips',async()=>{
   const co=cobalt(product),plan=fixtures[product].plan,alternate=await P.salesPlan(api,f,product);
   const plate=co?'AUDIT-CO-REPEAT':'AUDIT-CU-REPEAT',month=P.localMonth(),day=month+'-01';
   const dispatchBase=plan=>(co?'/cobalt/sales':'')+'/plans/'+plan+'/dispatch';
   function dispatchFile(trucks,destination='Synthetic Destination',secondSheetTruck,cancelled=[]){
    const workbook=X.utils.book_new();
    const sheet=plates=>X.utils.aoa_to_sheet([['HORSE','TON','TRANSPORTEUR','DESTINATION','STATUS'],
     ...plates.map(truck=>[truck,30,'Synthetic Transport',destination,cancelled.includes(truck)?'Cancelled':''])]);
    X.utils.book_append_sheet(workbook,sheet([trucks].flat()),'Dispatch');
    if(secondSheetTruck)X.utils.book_append_sheet(workbook,sheet([secondSheetTruck]),'Second Dispatch');
    return {file_name:'historical-trips.xlsx',mapping:{sheet:'Dispatch',header_row:1,truck_column:1,capacity_column:2,capacity_kg:false},
     file_base64:X.write(workbook,{type:'base64',bookType:'xlsx'})};
   }
   const dispatchPayload=async (plan,source)=>({...source,...(co?{plan_version:(await api('admin',product,dispatchBase(plan))).plan.version}:{})});
   const dispatch=async (plan,truck=plate,role='admin',source=dispatchFile(truck))=>{
    const base=dispatchBase(plan),file=await dispatchPayload(plan,source);
    const preview=await api(role,product,base+'/import-preview',file);
    assert.equal(preview.items[0].transporter,'Synthetic Transport');
    const saved=await api(role,product,base+(co?'/import':''),{...file,shipment_month:preview.shipment_month,preview_sha256:preview.file_sha256});
    const vehicle=(await api('admin',product,base)).vehicles.find(row=>row.truck_no===truck);
    return {...vehicle,historical:saved.historical};
   };
   const removeVehicle=async (plan,vehicle,expected=200,role='admin')=>{
    const reason='Synthetic duplicate dispatch uploaded to the wrong sales plan';
    if(co){
     const row=(await api('admin',product,dispatchBase(plan))).vehicles.find(row=>row.id===vehicle);
     return api(role,product,'/cobalt/sales/vehicles/'+vehicle+'/cancel',{version:row.version,reason},expected);
    }
    return api(role,product,dispatchBase(plan)+'/vehicles/'+vehicle,{reason},expected,'DELETE');
   };
   // An older release could persist an identical workbook on another sales plan.
   async function seedLegacyDispatch(plan,month,file,plates){
    const actor=f.accounts.find(account=>account.role==='admin').id;
    const hash=crypto.createHash('sha256').update(Buffer.from(file.file_base64,'base64')).digest('hex');
    const {rows:[imported]}=await c.query(co?`INSERT INTO co_dispatch_imports(sales_plan_id,shipment_month,file_name,file_sha256,row_count,created_by,updated_by)
     VALUES($1,$2,$3,$4,$5,$6,$6) RETURNING id`:`INSERT INTO sales_dispatch_imports(sales_plan_id,shipment_month,file_name,file_sha256,row_count,created_by)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[plan,month,file.file_name,hash,plates.length,actor]);
    const vehicles=[];
    for(const [index,truck] of plates.entries()){
     const {rows:[vehicle]}=co?await c.query(`INSERT INTO co_dispatch_vehicles(import_id,sales_plan_id,shipment_month,source_row,source_sheet,truck_no,capacity_tonnes,created_by,updated_by)
      VALUES($1,$2,$3,$4,$5,$6,30,$7,$7) RETURNING id`,[imported.id,plan,month,index+2,file.mapping.sheet,truck,actor]):
      await c.query("INSERT INTO sales_dispatch_vehicles(import_id,source_sheet,source_row,truck_no,trailer_no,capacity_tonnes) VALUES($1,$2,$3,$4,'',30) RETURNING id",
       [imported.id,file.mapping.sheet,index+2,truck]);
     if(!co)await c.query('INSERT INTO sales_dispatch_vehicle_keys(sales_plan_id,shipment_month,truck_key,vehicle_id) VALUES($1,$2,$3,$4)',
      [plan,month,truck.replaceAll('-',''),vehicle.id]);
     vehicles.push(vehicle);
    }
    return vehicles;
   }
   const first=await dispatch(plan),second=await dispatch(alternate,plate,'admin',dispatchFile(plate,'Synthetic Second Destination'));
   assert.equal(first.transporter,'Synthetic Transport');
   assert.equal(second.destination,'Synthetic Second Destination');
   const contractTable=co?'co_sales_contracts':'customer_contracts';
   const {rows:[contract]}=await c.query('SELECT contract_no FROM '+contractTable+' WHERE id=$1',[f.customers[product].contract]);
   function tripFile(suffix,shippingDay=day,truck=plate,invoice=true,loadingDay=null){
    const tag=truck+'-'+suffix,rows=Array.from({length:29},()=>[]);
    rows[0]=['PACKING LIST'];rows[2]=['','','','Packing List No:',tag+'-PL'];rows[3]=['','','','Lot No:',tag+'-LOT'];
    rows[4]=['','','','Contract No:',contract.contract_no];rows[6]=['','','','Shipping Date:',shippingDay];
    if(loadingDay)rows[7]=['','','','Loading Date:',loadingDay];
    rows[21]=['Synthetic '+(co?'CO-AUDIT':'CU-AUDIT'),'','','',truck.replaceAll('-',' ')];
    rows[28]=['No','Description',co?'Bag No':'Bundle No',co?null:'Sheets Qty','Seal No','Net Weight (KG)','Gross Weight (KG)'];
    rows.push([1,'Synthetic',tag+'-UNIT',co?null:48,tag+'-SEAL',647,650],['Total',null,null,null,null,647,650]);
    const workbook=X.utils.book_new();
    X.utils.book_append_sheet(workbook,X.utils.aoa_to_sheet(rows),'PL');
    if(invoice)X.utils.book_append_sheet(workbook,X.utils.aoa_to_sheet([[],[],['','','','Invoice No:',tag+'-INV']]),'INV');
    const file={file_name:tag+'.xlsx',file_base64:X.write(workbook,{type:'base64',bookType:'xlsx'}),warehouse_id:f.warehouse};
    return {tag,file};
   }
   async function importTrips(trips){
    const base='/historical-movements/batch';
    const {results:previews}=await api('admin',product,base+'/preview',{files:trips.map(row=>row.file)});
    assert(previews.every(row=>row.importable||row.already_imported),JSON.stringify(previews.map(row=>row.issues)));
    const {results}=await api('admin',product,base+'/confirm',{files:trips.map(({file},i)=>({...file,preview_token:previews[i].preview_token}))});
    return results.map((result,i)=>({...result,tag:trips[i].tag}));
   }
   async function importTrip(...facts){
    const [result]=await importTrips([tripFile(...facts)]);
    assert.equal(result.status,'IMPORTED');
    return result;
   }
   const groupedPlate=plate+'-SAME-BATCH',groupedDispatch=await dispatch(plan,groupedPlate);
   const groupedTrips=await importTrips([tripFile('ONE',day,groupedPlate),tripFile('TWO',day,groupedPlate)]);
   assert.deepEqual(groupedTrips.map(row=>[row.status,row.dispatch_match]),[['IMPORTED','AMBIGUOUS'],['IMPORTED','AMBIGUOUS']]);
   await removeVehicle(plan,groupedDispatch.id);
   await api('admin',product,'/historical-movements/batch/void',{ids:groupedTrips.map(row=>row.id),reason:'Synthetic competing sources verified'});
   const archiveLoadingDay=new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
   const trip=await importTrip('FIRST',day,plate,true,archiveLoadingDay),other=await importTrip('SECOND'),older=await importTrip('OLDER','2020-03-05');
   assert.deepEqual([trip,other,older].map(row=>row.dispatch_match),['AMBIGUOUS','AMBIGUOUS','AMBIGUOUS']);
   const sales=prefix(product)+'/sales-workflow/plans/';
   const matches=(await api('admin',product,sales+plan+'/historical-matches')).items;
   assert.deepEqual(new Set(matches.map(row=>row.source_id)),new Set([trip.id,other.id,older.id]));
   assert(matches.every(row=>row.dispatch_id===first.id&&row.dispatch_matches===2&&row.source_matches===3));
   const archivedArrival='HISTORICAL_ARRIVED',arrivalBase=co?'/cobalt/sales/arrivals':'/loading-plans/arrivals';
   const arrivals=async (truck,state='',when=month)=>{
    const filters={shipment_month:when,truck_no:truck,...(state?{[co?'arrival_state':'status']:state}:{})};
    return (await api('admin',product,arrivalBase+'?'+new URLSearchParams(filters))).items;
   };
   assert.deepEqual(await api('admin',product,sales+plan+'/historical-matches',{automatic:true}),
    {linked:0,ambiguous:3,invoice_confirmed:0,invoice_missing:0});
   assert.equal((await arrivals(plate,'WAITING_ARRIVAL')).length,2);
   const choice={source_id:trip.id,dispatch_id:first.id};
   await api('admin',product,sales+plan+'/historical-matches',choice,409);
   await api('admin',product,sales+plan+'/historical-matches',{...choice,verified_trip:true});
   const [matchedViaReview]=await arrivals(plate,archivedArrival);
   assert.equal(matchedViaReview.historical_source_id,trip.id);
   assert.equal(matchedViaReview.arrived_at,null);
   assert.equal((await arrivals(plate,'WAITING_ARRIVAL')).length,1);
   await api('admin',product,sales+alternate+'/historical-matches',{source_id:older.id,dispatch_id:second.id},409);
   fixtures[product].historicalTrip={alternate,other,older,invoicePanel:{plan,tag:trip.tag,day:archiveLoadingDay}};
   let detail=await api('admin',product,sales+plan);
   const batch=detail.posted_batches.find(row=>row.historical_source_id===trip.id);
   assert.equal(batch.source_invoice_no,trip.tag+'-INV');
   assert.equal(batch.loading_date,archiveLoadingDay);
   assert.equal(Number(batch.net_mt),0.647);
   assert.equal(batch.confirmed_at,null,'Manually linked records still require a sales confirmation');
   const confirmation={loading_id:trip.id,batch_id:trip.id,invoice_no:trip.tag+'-INV'};
   assert.equal((await api('logistics_office_operator',product,sales+plan)).can_confirm_invoice,false);
   await api('logistics_office_operator',product,sales+plan+'/confirm-invoice',confirmation,403);
   const confirmed=await api('logistics_manager',product,sales+plan+'/confirm-invoice',confirmation);
   assert.equal(confirmed.confirmed_by,f.accounts.find(a=>a.role==='logistics_manager').id);
   await removeVehicle(plan,first.id,409);
   detail=await api('admin',product,sales+plan);
   assert.equal(Number(detail.execution.invoiced),0.647);
   const archived=(await api('admin',product,'/historical-movements?'+new URLSearchParams({batch_no:trip.tag,document_no:trip.tag,business_date:day,from:day,to:day,state:'ACTIVE'}))).items;
   assert.deepEqual(archived.map(row=>row.id),[trip.id]);
   const gate=prefix(product)+'/gate-permits';
   const exited=(await api('admin',product,gate+'?'+new URLSearchParams({state:'EXITED',truck_no:plate.replaceAll('-',' ')}))).items;
   assert.equal(exited.length,3);
   assert(exited.every(row=>row.state==='EXITED'&&row.approved_at===null&&row.actual_exit_at===null&&row.historical_detail_id));
   assert.equal((await api('admin',product,gate+'?state=EXITED&approved_on='+day)).total,0);
   const historyIds=new Set((await api('admin',product,gate+'?state=EXITED')).items.map(row=>row.historical_source_id));
   assert([trip.id,other.id,older.id].every(id=>historyIds.has(id)));
   const numbering=prefix(product)+'/export-permits/invoice-number?'+new URLSearchParams({sales_plan_id:plan});
   assert((await api('admin',product,numbering)).invoice_preview.endsWith('-01'));
   assert.deepEqual(await api('admin',product,numbering+'&'+new URLSearchParams({invoice_no:trip.tag+'-INV'})),{duplicate:true});
   const uniquePlate=plate+'-UNIQUE',uniqueDispatch=await dispatch(plan,uniquePlate);
   const route=(co?'/cobalt/sales':'')+'/plans/'+plan+'/dispatch/vehicles/'+uniqueDispatch.id+'/transport';
   const transport=await api('admin',product,route,{version:uniqueDispatch.transport_version??uniqueDispatch.version,transporter:'Updated Transport',destination:'Updated Destination'});
   assert.equal(transport.destination,'Updated Destination');
   const uniqueArrival=await api('admin',product,arrivalBase+'/'+uniqueDispatch.id,{
    ...(co?{dispatch_version:transport.version??uniqueDispatch.version,transporter:'Updated Transport'}:{}),
    trailer_one:plate+'-TRAILER',driver_name:'Synthetic historical driver',passport_no:plate+'-PASSPORT',arrived_at:new Date(Date.now()-1000).toISOString()
   });
   assert.equal((await api('admin',product,dispatchBase(plan))).vehicles.find(row=>row.id===uniqueDispatch.id)
    [co?'can_cancel':'can_remove'],false);
   const unique=await importTrip('SINGLE',day,uniquePlate);
   assert.equal(unique.dispatch_match,'LINKED',JSON.stringify(unique));
   const [replayed]=await importTrips([tripFile('SINGLE',day,uniquePlate)]);
   assert.equal(replayed.status,'ALREADY_IMPORTED');
   assert.equal(replayed.id,unique.id);
   assert.equal(replayed.dispatch_match,undefined);
   assert.deepEqual(await api('admin',product,sales+plan+'/historical-matches',{automatic:true}),
    {linked:0,ambiguous:0,invoice_confirmed:0,invoice_missing:0});
   const [arrived]=await arrivals(uniquePlate,archivedArrival);
   assert.equal(arrived.arrival_id,uniqueArrival.id,'Retain the existing arrival record and time');
   assert.equal(arrived.arrived_at,uniqueArrival.arrived_at);
   await removeVehicle(plan,uniqueDispatch.id,409);
   const blocked=await api('admin',product,arrivalBase+'/'+uniqueDispatch.id,
    co?{dispatch_version:transport.version??uniqueDispatch.version}:{},409);
   assert.match(blocked.message||blocked.error,/历史出库单|historical shipment/);
   if(co){
    const options=await api('admin',product,'/cobalt/loading/options?sales_plan_id='+plan);
    assert(!options.arrivals.some(row=>row.id===uniqueArrival.id));
   }else await api('admin',product,'/loading-plans/unified',{sales_plan_id:plan,arrival_id:uniqueArrival.id},409);
   const paid=(await api('admin',product,sales+plan)).posted_batches.find(row=>row.historical_source_id===unique.id);
   assert.equal(paid.loading_date,null);
   assert.equal(paid.invoice_no,unique.tag+'-INV');
   assert(paid.confirmed_at);
   assert.equal((await c.query('SELECT automatic FROM historical_sales_dispatch_links WHERE source_id=$1',[unique.id])).rows[0].automatic,true);
   assert.equal((await api('admin',product,gate+'?'+new URLSearchParams({batch_no:unique.tag,state:'EXITED'}))).total,1);

   const oldMonth='2020-03',oldDay=oldMonth+'-06',oldPlan=await P.salesPlan(api,f,product,oldMonth);
   const earlierPlate=plate+'-HIST',earlier=await importTrip('SIGNED',oldDay,earlierPlate);
   const imported=await dispatch(oldPlan,earlierPlate,'logistics_manager');
   assert.deepEqual(imported.historical,{linked:1,ambiguous:0,invoice_confirmed:1,invoice_missing:0});
   assert.equal(imported.historical_source_id,earlier.id);
   assert.equal((await arrivals(earlierPlate,archivedArrival,oldMonth))[0].arrived_at,null);
   assert.equal((await arrivals(earlierPlate,'WAITING_ARRIVAL',oldMonth)).length,0);
   const earlierDetail=await api('admin',product,sales+oldPlan);
   assert.equal(Number(earlierDetail.execution.invoiced),0.647);
   assert.equal(earlierDetail.posted_batches[0].invoice_no,earlier.tag+'-INV');
   const repeatedConfirmation=await api('logistics_manager',product,sales+oldPlan+'/confirm-invoice',
    {loading_id:earlier.id,batch_id:earlier.id,invoice_no:earlier.tag+'-INV'});
   assert.equal(repeatedConfirmation.confirmed_at,earlierDetail.posted_batches[0].confirmed_at);
   const events=await c.query("SELECT count(*)::int n FROM audit_logs WHERE action='sales_historical_invoice_auto_confirmed' AND entity_id=$1",[oldPlan]);
   assert.equal(events.rows[0].n,1);

   const differentPlate=earlierPlate+'-OTHER',missing=await importTrip('NOINV',oldDay,differentPlate,false);
   const unknown=await dispatch(oldPlan,differentPlate);
   assert.deepEqual(unknown.historical,{linked:1,ambiguous:0,invoice_confirmed:0,invoice_missing:1});
   assert.equal((await arrivals(differentPlate,archivedArrival,oldMonth))[0].historical_source_id,missing.id);
   const unpaid=(await api('admin',product,sales+oldPlan)).posted_batches.find(row=>row.historical_source_id===missing.id);
   assert.equal(unpaid.confirmed_at,null);
   assert.equal(unpaid.source_invoice_no,null);
   await api('admin',product,'/historical-movements/batch/void',{ids:[missing.id],reason:'Synthetic source was replaced'});
   assert.equal((await arrivals(differentPlate,archivedArrival,oldMonth)).length,0);
   assert.equal((await arrivals(differentPlate,'WAITING_ARRIVAL',oldMonth)).length,1);
   const repeatPlate=plate+'-HISTER';
   await importTrip('REPEAT1',oldDay,repeatPlate);
   await importTrip('REPEAT2',oldMonth+'-07',repeatPlate);
   const repeated=await dispatch(oldPlan,repeatPlate);
   assert.deepEqual(repeated.historical,{linked:0,ambiguous:2,invoice_confirmed:0,invoice_missing:0});
   assert.equal((await arrivals(repeatPlate,'WAITING_ARRIVAL',oldMonth)).length,1);
   const independentlyConfirmedPlate=plate+'-MANUALINV';
   const independentlyConfirmed=await importTrip('SIGNED',oldMonth+'-01',independentlyConfirmedPlate,false);
   const invoiceDispatch=await dispatch(oldPlan,independentlyConfirmedPlate);
   assert.deepEqual(invoiceDispatch.historical,{linked:1,ambiguous:0,invoice_confirmed:0,invoice_missing:1});
   const manualInvoice=await api('logistics_manager',product,sales+oldPlan+'/confirm-invoice',{
    loading_id:independentlyConfirmed.id,batch_id:independentlyConfirmed.id,invoice_no:independentlyConfirmed.tag+'-MANUAL-INV'
   });
   await removeVehicle(oldPlan,invoiceDispatch.id,409);
   assert.equal((await api('admin',product,sales+oldPlan)).posted_batches
    .find(row=>row.historical_source_id===independentlyConfirmed.id).invoice_no,manualInvoice.invoice_no);

   const october='2019-10',november='2019-11',octoberPlan=await P.salesPlan(api,f,product,october),novemberPlan=await P.salesPlan(api,f,product,november);
   const duplicatePlate=plate+'-DUPLICATE',secondSheetPlate=plate+'-SECOND-SHEET';
   const duplicateWorkbook=dispatchFile(duplicatePlate,'Synthetic Destination',secondSheetPlate);
   const octoberTrip=await importTrip('OCTOBER',october+'-02',duplicatePlate);
   const octoberVehicle=await dispatch(octoberPlan,duplicatePlate,'admin',duplicateWorkbook);
   assert.equal(octoberVehicle.historical_source_id,octoberTrip.id);
   const novemberTrip=await importTrip('NOVEMBER',november+'-02',duplicatePlate);
   const novemberBase=dispatchBase(novemberPlan);
   const renamed=await dispatchPayload(novemberPlan,{...duplicateWorkbook,file_name:'renamed-dispatch.xlsx'});
   const digest=crypto.createHash('sha256').update(Buffer.from(renamed.file_base64,'base64')).digest('hex');
   const deniedPreview=await api('admin',product,novemberBase+'/import-preview',renamed,409);
   const deniedConfirm=await api('admin',product,novemberBase+(co?'/import':''),{...renamed,shipment_month:november,preview_sha256:digest},409);
   for(const denied of [deniedPreview,deniedConfirm])assert.match(denied.message||denied.error,/已导入其他销售计划|already.*another sales plan/i);
   assert.equal((await api('admin',product,novemberBase)).vehicles.length,0);
   assert.equal((await api('admin',product,sales+novemberPlan)).posted_batches.length,0);

   const [legacyVehicle]=await seedLegacyDispatch(novemberPlan,november,renamed,[duplicatePlate]);
   assert.deepEqual(await api('admin',product,sales+novemberPlan+'/historical-matches',{automatic:true}),
    {linked:1,ambiguous:0,invoice_confirmed:1,invoice_missing:0});
   const novemberVehicle=(await api('admin',product,novemberBase)).vehicles.find(row=>row.id===legacyVehicle.id);
   assert.equal(novemberVehicle.historical_source_id,novemberTrip.id);
   assert.equal(novemberVehicle.historical_auto_detach,true);
   assert.equal(novemberVehicle[co?'can_cancel':'can_remove'],true);
   await removeVehicle(novemberPlan,legacyVehicle.id,403,'production_operator');

   const sourceIds=[octoberTrip.id,novemberTrip.id],snapshot=sql=>c.query(sql,[sourceIds]).then(result=>result.rows);
   const archiveDocuments='SELECT * FROM historical_movement_documents WHERE id=ANY($1::uuid[]) ORDER BY id';
   const archiveLines='SELECT * FROM historical_movement_lines WHERE document_id=ANY($1::uuid[]) ORDER BY document_id,source_row';
   const invoiceConfirmations='SELECT * FROM sales_invoice_confirmations WHERE loading_id=ANY($1::uuid[]) ORDER BY loading_id';
   const beforeArchive=await snapshot(archiveDocuments),beforeLines=await snapshot(archiveLines),beforeConfirmations=await snapshot(invoiceConfirmations);
   assert.deepEqual(new Set(beforeConfirmations.map(row=>row.loading_id)),new Set(sourceIds));
   assert.equal(Number((await api('admin',product,sales+novemberPlan)).execution.invoiced),0.647);
   await removeVehicle(novemberPlan,legacyVehicle.id,200,'logistics_manager');
   const afterNovember=(await api('admin',product,novemberBase)).vehicles.find(row=>row.id===legacyVehicle.id);
   if(co)assert(afterNovember.cancelled_at);
   else assert.equal(afterNovember,undefined);
   assert.equal((await arrivals(duplicatePlate,archivedArrival,november)).length,0);
   assert.equal((await api('admin',product,sales+novemberPlan)).posted_batches.length,0);
   assert.equal((await arrivals(duplicatePlate,archivedArrival,october))[0].historical_source_id,octoberTrip.id);
   assert.equal(Number((await api('admin',product,sales+octoberPlan)).execution.invoiced),0.647);
   assert.deepEqual(await snapshot('SELECT source_id FROM historical_sales_dispatch_links WHERE source_id=ANY($1::uuid[])'),[{source_id:octoberTrip.id}]);
   assert.deepEqual(await snapshot(invoiceConfirmations),beforeConfirmations.filter(row=>row.loading_id===octoberTrip.id));
   assert.deepEqual(await snapshot(archiveDocuments),beforeArchive);
   assert.deepEqual(await snapshot(archiveLines),beforeLines);
   const {rows:[unlink]}=await c.query("SELECT actor_id,before_data,after_data FROM audit_logs WHERE action='historical_sales_dispatch_unlinked' AND entity_id=$1",[novemberTrip.id]);
   assert.equal(unlink.actor_id,f.accounts.find(account=>account.role==='logistics_manager').id);
   assert.equal(unlink.before_data.automatic_invoice.invoice_no,novemberTrip.tag+'-INV');
   assert.equal(unlink.after_data.dispatch_id,legacyVehicle.id);
   assert.match(unlink.after_data.reason,/wrong sales plan/);
   const secondSheet={...renamed,mapping:{...renamed.mapping,sheet:'Second Dispatch'}};
   assert.equal((await dispatch(novemberPlan,secondSheetPlate,'admin',secondSheet)).truck_no,secondSheetPlate);

   const rolloverPlate=plate+'-ROLLOVER';
   const rollover=await importTrip('CROSS-MONTH',november+'-04',rolloverPlate);
   const obsoleteVehicle=await dispatch(novemberPlan,rolloverPlate);
   assert.equal(obsoleteVehicle.historical_source_id,rollover.id);
   // Model a deletion by a release that left its automatic association behind.
   if(co)await c.query("UPDATE co_dispatch_vehicles SET cancelled_at=clock_timestamp(),cancellation_reason='Synthetic legacy cancellation',version=version+1,updated_at=clock_timestamp() WHERE id=$1",[obsoleteVehicle.id]);
   else await c.query("UPDATE sales_dispatch_vehicles SET cancelled_at=clock_timestamp(),cancellation_reason='MANUAL_DELETE' WHERE id=$1",[obsoleteVehicle.id]);
   assert(!(await api('admin',product,sales+novemberPlan)).posted_batches.some(row=>row.historical_source_id===rollover.id));
   assert((await c.query('SELECT 1 FROM historical_sales_dispatch_links WHERE source_id=$1',[rollover.id])).rowCount);
   const relinked=await dispatch(octoberPlan,rolloverPlate,'logistics_manager');
   assert.equal(relinked.historical_source_id,rollover.id);
   assert.equal((await arrivals(rolloverPlate,archivedArrival,october))[0].historical_source_id,rollover.id);
   assert.equal((await arrivals(rolloverPlate,archivedArrival,november)).length,0);
   const {rows:[reconciled]}=await c.query("SELECT before_data,after_data FROM audit_logs WHERE action='historical_sales_dispatch_unlinked' AND entity_id=$1",[rollover.id]);
   assert.equal(reconciled.before_data.automatic_invoice.invoice_no,rollover.tag+'-INV');
   assert.equal(reconciled.after_data.dispatch_id,obsoleteVehicle.id);
   assert.equal(reconciled.after_data.reason,'RELINK_CANCELLED_DISPATCH');

   if(!co){
    const obsolete=await dispatch(novemberPlan,plate+'-OBSOLETE-PLAN');
    const protectedLoading=await dispatch(novemberPlan,plate+'-ACTIVE-PLAN');
    const actor=f.accounts.find(account=>account.role==='admin').id;
    const {rows:[group]}=await c.query('INSERT INTO loading_plan_groups(sales_plan_id,name,created_by,updated_by,invoice_no) VALUES($1,$2,$3,$3,$4) RETURNING id',
     [novemberPlan,'Synthetic legacy loading links',actor,'SYN-HIST-DISPATCH-LINKS']);
    for(const [trip,cancelled] of [[obsolete,true],[protectedLoading,false]])await c.query(`INSERT INTO loading_plan_documents
     (group_id,created_by,planned_load_date,vehicle_no,invoice_no,packing_list_no,arrival_required,cancelled_at,cancelled_by,cancel_reason)
     VALUES($1,$2,$3,$4,$5,$5||'PL',false,CASE WHEN $6::boolean THEN clock_timestamp() END,
      CASE WHEN $6 THEN $2::uuid END,CASE WHEN $6 THEN 'Synthetic obsolete loading plan' END)`,
    [group.id,actor,november+'-04',trip.truck_no,trip.truck_no+'-INV',cancelled]);
    const listed=(await api('admin',product,novemberBase)).vehicles;
    const obsoleteRow=listed.find(row=>row.id===obsolete.id),protectedRow=listed.find(row=>row.id===protectedLoading.id);
    assert.equal(obsoleteRow.historical_source_id,null);
    assert.equal(obsoleteRow.can_remove,true,'An obsolete cancelled loading plan must not hide the dispatch delete action');
    assert.equal(protectedRow.can_remove,false);
    assert.equal(protectedRow.removal_blocker,'ONLINE_LOADING');
    await removeVehicle(novemberPlan,protectedLoading.id,409);
    fixtures[product].historicalTrip.browserLegacySaved={plan:novemberPlan,path:novemberBase,vehicle:obsolete,protectedLoading};
   }else{
    const cleared=await dispatch(novemberPlan,plate+'-CLEARED-ARRIVAL');
    const arrivalPath=arrivalBase+'/'+cleared.id;
    const registered=await api('admin',product,arrivalPath,{dispatch_version:cleared.version,trailer_one:plate+'-CO-CLEARED-TR',
     driver_name:'Synthetic cleared arrival',passport_no:'QA-CLEARED-PASS',transporter:'Synthetic Transport',arrived_at:new Date(Date.now()-1000).toISOString()});
    const clearance=await api('admin',product,arrivalPath,{dispatch_version:cleared.version,version:registered.version,action:'CLEAR'});
    assert.equal(clearance.registration_phase,'CLEARED');
    const listed=(await api('admin',product,novemberBase)).vehicles.find(row=>row.id===cleared.id);
    assert.equal(listed.can_cancel,true,'A cleared cobalt arrival must not hide the dispatch delete action');
    await removeVehicle(novemberPlan,cleared.id);
    assert.equal((await c.query('SELECT registration_phase FROM co_vehicle_arrivals WHERE id=$1',[registered.id])).rows[0].registration_phase,'CLEARED');
   }

   const restorePlates=co?['QA8901CO','QA8902CO']:['QA8901CU','QA8902CU'];
   const restoreFile={...dispatchFile(restorePlates),file_name:'original-october-dispatch.xlsx'};
   const octoberBase=dispatchBase(octoberPlan);
   const restorePayload=await dispatchPayload(octoberPlan,restoreFile);
   const previewOctober=()=>api('admin',product,octoberBase+'/import-preview',restorePayload);
   const confirmOctober=preview=>api('admin',product,octoberBase+(co?'/import':''),{
    ...restorePayload,shipment_month:october,preview_sha256:preview.file_sha256
   });
   const activeOctober=async ()=>(await api('admin',product,octoberBase)).vehicles.filter(row=>restorePlates.includes(row.truck_no)&&!row.cancelled_at);
   assert.equal((await confirmOctober(await previewOctober())).added_count,2);
   const octoberOriginals=await activeOctober();
   const originalIds=octoberOriginals.map(row=>row.id).sort();
   const [restoreFirst]=octoberOriginals;
   const duplicateRestoreFile={...restoreFile,file_name:'legacy-november-copy.xlsx'};
   const novemberDuplicates=await seedLegacyDispatch(novemberPlan,november,duplicateRestoreFile,restorePlates);
   const snapshotNovember=async ()=>(await api('admin',product,novemberBase)).vehicles.filter(row=>novemberDuplicates.some(copy=>copy.id===row.id));
   const novemberBeforeRecovery=await snapshotNovember();

   await removeVehicle(octoberPlan,restoreFirst.id,200,'logistics_manager');
   assert.equal((await activeOctober()).length,1);
   const partial=await previewOctober();
   assert.equal(partial.new_count,0);
   assert.equal(partial.restored_count,1);
   assert.deepEqual(partial.items.filter(row=>row.action==='RESTORE').map(row=>row.truck_no),[restoreFirst.truck_no]);
   assert.equal((await confirmOctober(partial)).restored_count,1);
   assert.deepEqual((await activeOctober()).map(row=>row.id).sort(),originalIds);
   assert.deepEqual(await snapshotNovember(),novemberBeforeRecovery);
   const novemberRestorePayload=await dispatchPayload(novemberPlan,duplicateRestoreFile);
   await api('admin',product,novemberBase+'/import-preview',novemberRestorePayload,409);
   await api('admin',product,novemberBase+(co?'/import':''),{
    ...novemberRestorePayload,shipment_month:november,preview_sha256:partial.file_sha256
   },409);

   for(const id of originalIds)await removeVehicle(octoberPlan,id,200,'logistics_manager');
   assert.equal((await activeOctober()).length,0);
   const december='2019-12',decemberPlan=await P.salesPlan(api,f,product,december),decemberBase=dispatchBase(decemberPlan);
   const decemberPayload=await dispatchPayload(decemberPlan,restoreFile);
   await api('admin',product,decemberBase+'/import-preview',decemberPayload,409);
   await api('admin',product,decemberBase+(co?'/import':''),{
    ...decemberPayload,shipment_month:december,preview_sha256:partial.file_sha256
   },409);
   const full=await previewOctober();
   assert.equal(full.restored_count,2);
   assert(full.items.every(row=>row.action==='RESTORE'));
   const recovered=await confirmOctober(full);
   assert.equal(recovered.restored_count,2);
   assert.equal(recovered.added_count,0);
   assert.deepEqual((await activeOctober()).map(row=>row.id).sort(),originalIds);
   assert.deepEqual(await snapshotNovember(),novemberBeforeRecovery);
   assert.equal((await previewOctober()).restored_count,0);
   const {rows:[restoreAudit]}=await c.query("SELECT count(*)::int n FROM audit_logs WHERE action='dispatch_vehicle_restored_from_import' AND entity_id=ANY($1::text[])",[originalIds]);
   assert.equal(restoreAudit.n,3);

   const cancellationFile=await dispatchPayload(octoberPlan,dispatchFile([restoreFirst.truck_no],'Synthetic Destination',undefined,[restoreFirst.truck_no]));
   const cancellationPreview=await api('admin',product,octoberBase+'/import-preview',cancellationFile);
   assert.equal(cancellationPreview.cancelled_count,1);
   await api('admin',product,octoberBase+(co?'/import':''),{
    ...cancellationFile,shipment_month:october,preview_sha256:cancellationPreview.file_sha256
   });
   assert.equal((await activeOctober()).length,1);
   assert.equal((await previewOctober()).restored_count,0,'Excel cancellations are not restored by re-importing the active source workbook');
   const [browserRestoreVehicle]=await activeOctober();
   await removeVehicle(octoberPlan,browserRestoreVehicle.id);
   fixtures[product].historicalTrip.browserRestore={plan:octoberPlan,path:octoberBase,file:restoreFile,vehicle:browserRestoreVehicle};

   const browserPlate=plate+'-BROWSER',browserTrip=await importTrip('BROWSER',november+'-03',browserPlate);
   const browserVehicle=await dispatch(novemberPlan,browserPlate);
   assert.equal(browserVehicle.historical_source_id,browserTrip.id);
   fixtures[product].historicalTrip.browserDispatch={plan:novemberPlan,path:novemberBase,vehicle:browserVehicle,source:browserTrip};
   fixtures[product].historicalTrip.verified={plate:earlierPlate,document:earlier.tag+'-PL',batch:earlier.tag+'-LOT',month:oldMonth,plan:oldPlan,
    backfill:earlier.id,kept:unique.id,voided:missing.id};
  });
  await t.test('migration 207 backfills the original automated links and preserves existing confirmations',async()=>{
   const confirmed=source=>c.query('SELECT * FROM sales_invoice_confirmations WHERE loading_id=$1',[source]).then(result=>result.rows);
   await c.query('BEGIN');
   try{
    const previous=new Map();
    for(const product of products){
     const proof=fixtures[product].historicalTrip.verified;
     previous.set(proof.kept,await confirmed(proof.kept));
     await c.query('DELETE FROM sales_invoice_confirmations WHERE loading_id=$1',[proof.backfill]);
    }
    await c.query('CREATE OR REPLACE VIEW sales_invoice_shipments AS SELECT s.*,NULL::uuid historical_source_id FROM sales_invoice_live_shipments s');
    await c.query('DROP VIEW historical_sales_arrivals');
   const completionMigration=require('../../scripts/migration-chain.cjs').load()
    .find(entry=>entry.version==='207_v488_historical_dispatch_completion.sql');
   assert(completionMigration,'Historical dispatch completion migration is required');
   await c.query(completionMigration.sql);
    for(const product of products){
     const proof=fixtures[product].historicalTrip.verified;
     const [restored]=await confirmed(proof.backfill);
     assert.equal(restored.invoice_no,proof.document.replace(/-PL$/,'-INV'));
     assert.equal(restored.confirmed_by,f.accounts.find(a=>a.role==='logistics_manager').id);
     assert.deepEqual(await confirmed(proof.kept),previous.get(proof.kept));
     assert.deepEqual(await confirmed(proof.voided),[]);
    }
   }finally{await c.query('ROLLBACK');}
  });
  await app.listen({port,host:'127.0.0.1'});
  browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
  await t.test('startup and offline status localize while login language options keep their native names',async()=>{
   const page=await browser.newPage();
   let respond;
   const release=new Promise(resolve=>{respond=resolve;});
   try{
    await page.addInitScript(()=>localStorage.setItem('musonoi-language','en'));
    await page.route('**/api/v1/config',async route=>{await release;await route.continue();});
    await page.goto(origin,{waitUntil:'domcontentloaded'});
    await page.locator('#session-restore').getByText('Opening page…',{exact:true}).waitFor();
    assert.doesNotMatch(await page.locator('#session-restore').innerText(),/\p{Script=Han}/u);
    respond();
    await page.locator('#login-panel').waitFor();
    const languages=page.locator('.login46-languages');
    for(const language of ['en','zh-CN','fr','en']){
     await languages.locator('[data-login-language="'+language+'"]').click();
     await page.waitForFunction(code=>document.documentElement.lang===code,language);
     assert.equal(await languages.locator('.login46-language-label').innerText(),'语言/Language');
     assert.deepEqual(await languages.locator('[data-login-language]').allTextContents(),['中文','English','Français']);
    }
    await page.goto(origin+'/offline.html');
    assert.match(await page.title(),/Product WMS · Offline/);
    await page.getByRole('heading',{name:'Your device is offline'}).waitFor();
    assert.doesNotMatch(await page.locator('main:visible').innerText(),/\p{Script=Han}/u);
   }finally{respond();await page.close();}
  });
  let browserLogin=0;
  async function open(role,product,width){
   const a=f.accounts.find(x=>x.role===role),ctx=await browser.newContext({viewport:{width,height:900},extraHTTPHeaders:{'X-Forwarded-For':'127.78.1.'+(++browserLogin)}});
   const r=await ctx.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:a.username,password:a.password}});
   assert.equal(r.status(),200);
   const page=await ctx.newPage(),errors=[];page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
   await page.addInitScript(code=>localStorage.setItem('musonoi-product',code),product);
   await page.goto(origin+'/overview');
   await page.waitForFunction(()=>window.AppSignedIn&&typeof ProductContext!=='undefined'&&!document.querySelector('#session-restore:not([hidden])'));
   if(await page.evaluate(()=>ProductContext.code)!==product)await page.evaluate(code=>ProductContext.switchTo(code),product);
   await page.waitForFunction(()=>!document.body.classList.contains('boot-pending')&&!Router.rendering);
   await page.addLocatorHandler(page.locator('#task-notice[open]'),()=>page.evaluate(()=>document.querySelector('#task-notice [data-task-dismiss]')?.click()));
   return {ctx,page,errors};
  }
  for(const product of products)await t.test(product+' shows the loading date immediately before invoice status',async()=>{
   const sample=fixtures[product].historicalTrip.invoicePanel;
   const {ctx,page,errors}=await open('admin',product,cobalt(product)?390:1440);
   try{
    await page.goto(origin+'/sales-plans/'+sample.plan);
    const table=page.locator('#sales-invoice-batches table');
    const row=table.locator('tbody tr').filter({hasText:sample.tag+'-LOT'});
    await row.waitFor();
    const [dateLabel,statusLabel,orderLabel]=await page.evaluate(()=>[
     I18n.label('装车日期','Loading Date'),I18n.label('开票状态','Invoice Status'),I18n.label('装车单','Loading Order')
    ]);
    const headings=await table.locator('thead th').allTextContents(),dateIndex=headings.indexOf(dateLabel);
    assert(dateIndex>=0);
    assert.equal(headings[dateIndex+1],statusLabel);
    assert(!headings.includes(orderLabel));
    assert.equal(await row.locator('td').nth(dateIndex).textContent(),sample.day);
    assert.deepEqual(errors,[]);
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' lets an operator remove an automatically matched dispatch from the sales plan',async()=>{
   const co=cobalt(product),{plan,path,vehicle,source}=fixtures[product].historicalTrip.browserDispatch;
   const {ctx,page,errors}=await open('admin',product,1440);
   try{
    await page.goto(origin+'/sales-plans/'+plan+'/dispatch');
    const attribute=co?'data-cancel-vehicle':'data-dispatch-remove';
    const remove=page.locator('['+attribute+'="'+vehicle.id+'"]');
    if(!co)await page.locator('details[data-dispatch-import="'+vehicle.import_id+'"] > summary').click();
    await remove.click();
    const dialog=page.locator('#operation-confirm');
    assert.match(await dialog.locator('h2').innerText(),/确认撤销误导入的车辆|Confirm Removal of Mistakenly Imported Vehicle/i);
    assert.match(await dialog.locator('.operation-confirm-note').innerText(),/原始历史|original historical/i);
    await dialog.locator('#operation-confirm-cancel').click();
    await remove.click();
    if(co)await dialog.locator('#operation-confirm-comment').fill('Synthetic browser removal of incorrectly matched dispatch');
    const endpoint=co?'/cobalt/sales/vehicles/'+vehicle.id+'/cancel':path+'/vehicles/'+vehicle.id;
    const removing=page.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()===(co?'POST':'DELETE'));
    await dialog.locator('#operation-confirm-accept').click();
    const response=await removing;
    assert.equal(response.status(),200,await response.text());
    await remove.waitFor({state:'detached'});
    const archived=await ctx.request.get(origin+'/api/v1/historical-movements/'+source.id,{headers:{origin,'x-product-code':product}});
    assert.equal(archived.status(),200,await archived.text());
    assert.equal((await archived.json()).voided_at,null);
    assert.deepEqual(errors,[]);
   }finally{await ctx.close();}
  });
  await t.test('copper lets an operator remove a saved dispatch when its only same-plate loading plan was cancelled',async()=>{
   const product='CU_CATHODE',{plan,path,vehicle,protectedLoading}=fixtures[product].historicalTrip.browserLegacySaved;
   const {ctx,page,errors}=await open('admin',product,1440);
   try{
    await page.goto(origin+'/sales-plans/'+plan+'/dispatch');
    const group=id=>page.locator('details[data-dispatch-import="'+id+'"]');
    await group(vehicle.import_id).locator(':scope > summary').click();
    const row=group(vehicle.import_id).getByRole('row').filter({hasText:vehicle.truck_no});
    assert.match(await row.innerText(),/待到厂登记|Waiting for Arrival/i);
    const remove=row.locator('[data-dispatch-remove]');
    await remove.click();
    const endpoint=path+'/vehicles/'+vehicle.id;
    const saved=page.waitForResponse(response=>response.url().endsWith(endpoint)&&response.request().method()==='DELETE');
    await page.locator('#operation-confirm-accept').click();
    const response=await saved;
    assert.equal(response.status(),200,await response.text());
    await row.waitFor({state:'detached'});
    await group(protectedLoading.import_id).locator(':scope > summary').click();
    const protectedRow=group(protectedLoading.import_id).getByRole('row').filter({hasText:protectedLoading.truck_no});
    await protectedRow.waitFor();
    assert.equal(await protectedRow.locator('[data-dispatch-remove]').count(),0);
    assert.deepEqual(errors,[]);
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' previews and restores only the manually deleted row in the original workbook',async()=>{
   const co=cobalt(product),{plan,path,file,vehicle}=fixtures[product].historicalTrip.browserRestore;
   const {ctx,page,errors}=await open('admin',product,1440);
   try{
    await page.goto(origin+'/sales-plans/'+plan+'/dispatch');
    const form=page.locator('[data-dispatch-excel-import]');
    const reading=page.waitForResponse(response=>response.url().endsWith(path+'/import-preview')&&response.request().method()==='POST');
    await form.locator('input[name=file]').setInputFiles({name:file.file_name,
     mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(file.file_base64,'base64')});
    const read=await reading;
    assert.equal(read.status(),200,await read.text());
    const parsed=await read.json();
    assert.equal(parsed.restored_count,1,JSON.stringify({errors:parsed.error,mapping:parsed.mapping,warnings:parsed.warnings,items:parsed.items}));
    const preview=form.locator('[data-dispatch-preview-rows]');
    const restoreRow=preview.getByRole('row').filter({hasText:vehicle.truck_no});
    const restoreLabel=/^(恢复已删除车辆|Restore deleted vehicles)$/i;
    await restoreRow.getByText(restoreLabel).waitFor();
    assert.match(await preview.getByRole('status').innerText(),/恢复 1|Restored 1/i);
    assert.equal(await preview.getByText(restoreLabel).count(),1);
    const endpoint=path+(co?'/import':'');
    const confirming=page.waitForResponse(response=>response.url().endsWith(endpoint)&&response.request().method()==='POST');
    await form.locator('button[type=submit]').click();
    if(co)await page.locator('#operation-confirm-accept').click();
    const response=await confirming;
    assert.equal(response.status(),200,await response.text());
    assert.equal((await response.json()).restored_count,1);
    const refreshed=await ctx.request.get(origin+'/api/v1'+path,{headers:{origin,'x-product-code':product}});
    assert.equal(refreshed.status(),200,await refreshed.text());
    const restored=(await refreshed.json()).vehicles.find(row=>row.truck_no===vehicle.truck_no);
    assert.equal(restored.id,vehicle.id);
    assert.equal(restored.cancelled_at,null);
    assert.deepEqual(errors,[]);
   }finally{await ctx.close();}
  });
  await t.test('preparation approval badges honor product, scope and reviewer permissions',async()=>{
   const pending={};
   for(const product of products){
    const co=cobalt(product),path=prefix(product)+'/preparation-plans';
    pending[product]=[];
    for(const n of co?[980]:[980,981]){
     const doc=await P.draft(api,product,fixtures[product].plan,P.batch(product,n));
     pending[product].push(await api('export_supervisor',product,path+'/'+doc.id+'/submit',{version:doc.version}));
    }
    const endpoint=co?'/cobalt/ui461/tasks':'/v34/todos';
    const response=await api('customer_admin',product,endpoint);
    const scoped=(co?response.pending:response.items).filter(row=>row.kind==='PREPARATION_PLAN_REVIEW');
    assert.deepEqual(scoped.map(row=>row.id).sort(),co?[]:pending[product].map(row=>row.id).sort());
   }
   const selector='[data-primary-route="preparation/work-plans"]';
   for(const product of products){
    const co=cobalt(product),{ctx,page}=await open('logistics_manager',product,co?390:1440);
    try{
     const menu=page.locator((co?'.mobile-primary':'.sidebar nav')+' '+selector),badge=menu.locator('.ux-nav-count');
     if(co){
      const shell=page.locator('.mobile-nav-shell');
      if(!await shell.evaluate(node=>node.open))await shell.locator(':scope > summary').click();
     }
     await badge.waitFor();
     assert.equal(await badge.innerText(),String(pending[product].length));
     assert.match(await menu.getAttribute('aria-label'),/项待审批|pending approvals?/);
     if(co){
      await page.goto(origin+'/preparation/work-plans/'+pending[product][0].id);
      await page.locator('[data-plan-action=approve]').click();
      await page.locator('#operation-confirm-accept').click();
      await page.locator('[data-plan-action=approve]').waitFor({state:'detached'});
      await badge.waitFor({state:'detached'});
      assert.doesNotMatch(await menu.getAttribute('aria-label'),/项待审批|pending approvals?/);
     }
    }finally{await ctx.close();}
   }
   const {ctx,page}=await open('export_supervisor','CU_CATHODE',1440);
   try{
    await page.locator('#task-notice-entry').waitFor({state:'attached'});
    const menu=page.locator('.sidebar nav '+selector);
    assert.equal(await menu.count(),1);
    assert.equal(await menu.locator('.ux-nav-count').count(),0);
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' preparation management counts eligible plans and colors live status',async()=>{
   const co=cobalt(product),{ctx,page,errors}=await open('admin',product,co?390:1440);
   try{
    for(const [language,label,allLabel] of [['zh-CN','待创建备货单计划数','全部'],['en','Plans Awaiting Preparation Order','All']]){
     await page.evaluate(code=>I18n.change(code),language);
     await page.goto(origin+(co?'/receipts':'/preparation'));
     const count=page.locator('[data-pending-preparation-plans]');
     await count.getByText(label,{exact:true}).waitFor();
     const expected=await page.evaluate(async co=>{
      const data=await API.request(co?'/cobalt/sales-workflow/preparations':'/v34/lists/lots');
      return (co?data.summary:data).pending_preparation_plan_count;
     },co);
     assert.equal(await count.locator('strong').innerText(),String(expected));
     assert.equal(await count.evaluate(node=>node.nextElementSibling?.querySelector('span')?.textContent),allLabel);
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
    }
    await page.evaluate(()=>I18n.change('zh-CN'));
    await page.goto(origin+'/preparation/work-plans');
    const table=page.locator('#preparation-plans-table');
    await table.getByRole('columnheader',{name:'计划状态'}).waitFor();
    const badge=lot=>table.getByRole('row').filter({has:page.getByRole('link',{name:lot,exact:true})}).locator('[data-state-domain="preparation"]');
    const waiting=badge(fixtures[product].occupied.batch_no),linked=badge(fixtures[product].item(798).batch_no);
    assert.equal(await waiting.innerText(),'待创建备货单');
    assert.equal(await waiting.getAttribute('class'),'status-pill tone-neutral');
    assert.equal(await waiting.evaluate(node=>node.closest('td').querySelectorAll('a').length),0);
    assert.equal(await linked.innerText(),co?'草稿':'作业中');
    assert.equal(await linked.getAttribute('data-state-code'),co?'DRAFT':'WORKING');
    assert.match(await linked.evaluate(node=>node.parentElement.getAttribute('href')),co?/^\/receipts\//:/^\/preparation\//);
    await page.goto(origin+'/preparation/work-plans/'+fixtures[product].occupied.id);
    await page.locator('#page-content a[href="'+(co?'/receipts/new':'/preparation/new')+'?preparation_plan='+fixtures[product].occupied.id+'"]').waitFor();
    assert.deepEqual(errors,[]);
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' actual browser entry, save, document links and returns',async()=>{
   const co=cobalt(product),fx=fixtures[product],width=co?390:1440;
   const {ctx,page,errors}=await open('export_supervisor',product,width);
   try{
    await page.evaluate(()=>I18n.change('en'));
    await page.goto(origin+'/preparation/work-plans/'+fx.occupied.id);
    const approvals=page.locator('.preparation-plan-approval-slot .r10-history');
    const languagePicker=page.locator('.top-actions .system-language');
    const assertPicker=async language=>{
     assert.equal(await languagePicker.locator('span').textContent(),'语言/Language');
     assert.deepEqual(await languagePicker.locator('option').allTextContents(),['中文','English','Français']);
     assert.equal(await languagePicker.locator('select').inputValue(),language);
    };
    await approvals.getByRole('heading',{name:'Approval History'}).waitFor();
    await assertPicker('en');
    assert.deepEqual(await approvals.locator('thead th').allTextContents(),['Time','Step / Action','Name','Role','Result','Review Note']);
    assert.equal(await approvals.locator('tr[data-role-basis="RECORDED"]').count(),3);
    await approvals.getByText('Submitted for Review',{exact:true}).waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Approval history must fit the viewport');
    await page.evaluate(()=>I18n.change('zh-CN'));
    await approvals.getByRole('heading',{name:'审批历史'}).waitFor();
    await assertPicker('zh-CN');
    await page.goto(origin+'/preparation/work-plans');
    await page.locator('#preparation-plan-create').click();
    await page.waitForURL('**/preparation/work-plans/new');
    const body=page.locator('#preparation-batch-table tbody');
    const saveDrafts=page.locator('#preparation-plan-batch').getByRole('button',{name:/^(保存草稿|Save Drafts)$/});
    const sales=body.locator('select').first(),option=sales.locator('option[value="'+fx.plan+'"]');
    await option.waitFor({state:'attached'});
    await page.evaluate(()=>I18n.change('en'));
    await page.waitForFunction(id=>document.querySelector('#preparation-plan-batch option[value="'+id+'"]')?.textContent.includes('Shipment Month'),fx.plan);
    assert((await option.textContent()).includes('Shipment Month '+P.localMonth()));
    await page.evaluate(()=>I18n.change('zh-CN'));
    await page.waitForFunction(id=>document.querySelector('#preparation-plan-batch option[value="'+id+'"]')?.textContent.includes('发运月份'),fx.plan);
    assert((await option.textContent()).includes('发运月份 '+P.localMonth()));
    await sales.selectOption(fx.plan);
    assert.equal(await body.locator('input[name=shipment_month]').first().inputValue(),P.localMonth());
    assert.equal(await body.locator('input[name=customer]').first().inputValue(),fx.customer);
    const lookup=page.locator('#preparation-occupied-filter');await lookup.locator('input').fill(fx.occupied.batch_no);
    await lookup.locator('button[type=submit]').click();
    await page.locator('#preparation-occupied-table').getByText(fx.occupied.batch_no,{exact:true}).waitFor().catch(async e=>{
     throw Error(await page.locator('#preparation-occupied-results').innerText(),{cause:e});});
    assert.match(await page.locator('#preparation-occupied-table').innerText(),new RegExp(fx.customer));
    await page.locator('#preparation-batch-paste').click();
    await page.locator('#preparation-paste-text').fill(fx.occupied.batch_no+'\n'+fx.item(791).batch_no);
    await page.locator('#preparation-paste-insert').click();
    assert.equal(await body.locator('tr').count(),2);
    await saveDrafts.click();
    await body.locator('tr').first().locator('[data-batch-validation]').getByText(/占用|occupied/i).waitFor();
    assert.equal(await body.locator('input[name=batch_no]').nth(1).inputValue(),fx.item(791).batch_no);
    await body.locator('input[name=batch_no]').first().fill(fx.item(790).batch_no);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Batch entry must fit the viewport');
    await page.screenshot({path:path.join(E.runtime,'v483-preparation-'+product+'.png'),fullPage:true});
    await saveDrafts.click();
    await page.waitForURL('**/preparation/work-plans?state=DRAFT');
    await page.locator('#preparation-plans-table').getByText(fx.item(790).batch_no,{exact:true}).waitFor();
    assert.equal(await page.locator('.wms-batch-created').count(),2);
    if(product==='CO_HYDROXIDE'){
     await page.setViewportSize({width:1440,height:900});
     await page.locator('#preparation-plan-create').click();
     await page.locator('#preparation-unassigned').check();
     await page.waitForFunction(()=>!!document.querySelector('#preparation-warehouse')?.value);
     const toggle=page.locator('.preparation-allocation-toggle');
     const warehouseField=page.locator('#preparation-warehouse-field');
     const [modeBox,warehouseBox]=await Promise.all([toggle.boundingBox(),warehouseField.boundingBox()]);
     assert(modeBox&&warehouseBox&&warehouseBox.x>modeBox.x+modeBox.width);
     assert(await page.locator('#preparation-batch-sales-search').isHidden());
     await page.setViewportSize({width:390,height:900});
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
     assert(await body.locator('[name=sales_plan_id]').isDisabled());
     assert(await body.locator('[name=shipment_month]').isDisabled());
     await body.locator('[name=batch_no]').fill(fx.item(792).batch_no);
     await saveDrafts.click();
     const row=page.locator('#preparation-plans-table tr').filter({hasText:fx.item(792).batch_no});
     await row.getByText('待分配',{exact:true}).waitFor();
     for(const width of [1440,390]){
      await page.setViewportSize({width,height:900});
      await page.goto(origin+'/loading-plans');
      const tabs=page.locator('.co-yard-tabs');
      const queryTab=tabs.locator('a[href="/loading-plans/query"]');
      await queryTab.waitFor();
      const before=await queryTab.boundingBox();
      await queryTab.click();
      await tabs.locator('[aria-current=page][href="/loading-plans/query"]').waitFor();
      const after=await queryTab.boundingBox();
      assert(before&&after&&Math.abs(before.x-after.x)<=2);
      assert(after.x>=0&&after.x+after.width<=width+1);
     }
    }
    assert.deepEqual(errors,[]);
   }finally{await ctx.close();}
   const hist=await open('admin',product,width);
   try{
    const h=fx.history,loadPath=routes.LOADING_ORDER+'/historical/'+h.idByKind.LOADING_ORDER,
     outPath=routes.OUTBOUND+'/historical/'+h.idByKind.OUTBOUND,
     receiptPath=routes.RECEIPT+'/historical/'+h.idByKind.RECEIPT,
     planPath=routes.LOADING_PLAN+'/historical/'+h.idByKind.LOADING_PLAN,
     listPath='/outbounds?search='+encodeURIComponent(h.document),sourcePath='/workbench/historical-movements/'+h.source+'?product='+product;
    await hist.page.goto(origin+listPath);
    await hist.page.locator('a[href="'+loadPath+'"]').last().click();
    await hist.page.waitForURL(origin+loadPath);
    const ready=()=>hist.page.waitForFunction(()=>Router.current===location.pathname&&!Router.rendering&&!document.body.classList.contains('wms-navigating'));
    async function link(url){
     await hist.page.locator('.wms-historical-links a[href="'+url+'"]').click();
     await hist.page.waitForURL(origin+url);await ready();
    }
    const back=async()=>{
     await ready();
     await hist.page.locator('[data-historical-back]').click().catch(async e=>{
      throw Error(JSON.stringify(await hist.page.evaluate(()=>({location:location.pathname,state:history.state,title:document.querySelector('#business-title').textContent}))),{cause:e});
     });
    };
    await link(outPath);await link(receiptPath);
    assert.match(await hist.page.locator('.wms-historical-detail').innerText(),/历史补录记账日|Historical Posting Date/);
    await link(planPath);await back();await hist.page.waitForURL(origin+receiptPath);
    await back();await hist.page.waitForURL(origin+outPath);
    const archive=hist.page.locator('.wms-historical-links a[href^="/inventory/historical/"]'),stockPath=await archive.getAttribute('href');
    await archive.click();await hist.page.waitForURL(origin+stockPath);await ready();
    assert.match(await hist.page.locator('.wms-historical-detail').innerText(),co?/0\.46800/:/QA-CU-001/);
    await hist.page.screenshot({path:path.join(E.runtime,'v483-historical-'+product+'.png'),fullPage:true});
    await link(sourcePath);await hist.page.locator('#historical-source').waitFor();
    await back();await hist.page.waitForURL(origin+stockPath);await back();await hist.page.waitForURL(origin+outPath);
    await back();await hist.page.waitForURL(origin+loadPath);await back();await hist.page.waitForURL(origin+listPath);
    assert.deepEqual(hist.errors,[]);
   }finally{await hist.ctx.close();}
  });

  for(const product of products)await t.test(product+' open inbound and outbound lists refresh after void',async()=>{
   await login('admin');
   const removed=fixtures[product].history,kept=await archive(api,f,product,'-KEPT');
   fixtures[product].kept=kept;
   const {ctx,page}=await open('admin',product,1440);
   try{
    const pages=await Promise.all([ctx.newPage(),ctx.newPage()]);
    const locations=[['/receipts?page_size=25','RECEIPT'],['/outbounds?state=OUTBOUND&page_size=25','LOADING_ORDER']];
    const links=(i,record)=>pages[i].locator('a[href="'+routes[locations[i][1]]+'/historical/'+record.idByKind[locations[i][1]]+'"]').first();
    await Promise.all(locations.map(async([url],i)=>{
     await pages[i].goto(origin+url);
     await links(i,removed).waitFor({timeout:12000});
     await links(i,kept).waitFor({timeout:12000});
    }));
    await page.goto(origin+'/workbench/historical-movements/'+removed.source+'?product='+product);
    await page.locator('#historical-void textarea').fill('Void a single synthetic source in another tab');
    await page.locator('#historical-void button').click();
    await page.locator('#operation-confirm-accept').click();
    await page.locator('[data-import-state="voided"]').waitFor();
    await Promise.all(locations.map(async([url],i)=>{
     await links(i,removed).waitFor({state:'detached',timeout:6000});
     await links(i,kept).waitFor({timeout:6000});
     assert.equal(pages[i].url(),origin+url);
    }));
   }finally{await ctx.close();}
  });

  await t.test('filter and bulk void mixed-product historical documents with one audit per source',async()=>{
   const [cu,co]=products,endpoint='/historical-movements/batch/void';
   await login('admin');
   const ids=products.map(product=>fixtures[product].kept.source),reason='Synthetic mixed-product bulk correction';
   await api('production_operator',cu,endpoint,{ids,reason},403);
   await api('admin',cu,endpoint,{ids:[ids[0],ids[0].toUpperCase()],reason},400);
   await api('admin',cu,endpoint,{ids:[ids[0],crypto.randomUUID()],reason},404);
   await api('admin',cu,endpoint,{ids:[ids[0],fixtures[cu].history.source],reason},409);
   const active=(await api('admin',cu,'/historical-movements?all_products=1&state=ACTIVE&document_no=QA-PL-')).items;
   assert.deepEqual(active.map(row=>row.id).sort(),[...ids].sort());
   assert.equal(active.every(row=>!row.voided_at),true);
   await api('admin',cu,'/historical-movements?state=UNKNOWN',null,400);
   const {ctx,page}=await open('admin',co,390);
   try{
    await page.goto(origin+'/workbench/historical-movements');
    await page.waitForFunction(()=>!document.querySelector('.workspace').inert&&!document.body.classList.contains('boot-pending'));
    const filter=page.locator('#historical-filter'),state=filter.locator('[name=state]'),documentNo=filter.locator('[name=document_no]');
    const apply=async value=>{
     await state.selectOption(value);
     await documentNo.click();
     await documentNo.fill('QA-PL-');
     assert.equal(await documentNo.inputValue(),'QA-PL-');
     await filter.locator('button[type="submit"]').click();
     await page.waitForURL(url=>url.searchParams.get('state')===value&&url.searchParams.get('document_no')==='QA-PL-');
    };
    await apply('VOIDED');
    await filter.locator('select[name=state] option[value=VOIDED][selected]').waitFor({state:'attached'});
    await page.locator('#historical-ledger [data-import-state="voided"]').first().waitFor();
    assert.equal(await page.locator('#historical-bulk-void').count(),0);
    await apply('ACTIVE');
    const selected=page.locator('#historical-ledger [data-historical-select]');
    await page.waitForFunction(()=>document.querySelectorAll('#historical-ledger [data-historical-select]').length===2);
    assert.equal(await selected.count(),2);
    const bulk=page.locator('#historical-bulk-void');
    assert(await bulk.isDisabled());
    for(const width of [390,1440]){
     await page.setViewportSize({width,height:900});
     assert(await bulk.evaluate(button=>Math.abs(button.getBoundingClientRect().right-button.closest('.wms-action-bar').getBoundingClientRect().right)<2));
    }
    await page.locator('#historical-void-all').check();
    await bulk.click();
    await page.locator('#operation-confirm-cancel').click();
    assert.equal(await page.locator('#historical-ledger [data-historical-select]:checked').count(),2);
    await bulk.click();
    await page.locator('#operation-confirm-comment').fill(reason);
    const completed=page.waitForResponse(response=>response.url().endsWith(endpoint)&&response.request().method()==='POST');
    await page.locator('#operation-confirm-accept').click();
    const response=await completed;
    assert.equal(response.status(),200,await response.text());
    assert.equal((await response.json()).count,2);
    await page.locator('#historical-void-all').waitFor({state:'detached'});
    assert.equal(new URL(page.url()).searchParams.get('state'),'ACTIVE');
   }finally{await ctx.close();}
   await login('admin');
   assert.equal((await api('admin',co,endpoint,{ids,reason})).count,2);
   const archived=(await api('admin',co,'/historical-movements?all_products=1&state=VOIDED&document_no=QA-PL-')).items;
   assert.equal(archived.length,4);
   assert.equal(archived.filter(row=>row.void_reason===reason).length,2);
   const {rows:[audit]}=await c.query("SELECT count(*)::int n FROM audit_logs WHERE action='historical_movement_voided' AND entity_id=ANY($1::text[])",[ids]);
   assert.equal(audit.n,2);
   const {rows:[stock]}=await c.query('SELECT count(*)::int n FROM historical_outbound_units WHERE source_id=ANY($1::uuid[])',[ids]);
   assert.equal(stock.n,0);
  });

  for(const product of products)await t.test(product+' saves, confirms and clears the same arrival row',async()=>{
   await login('admin');
   const co=cobalt(product),plan=fixtures[product].plan,plate=co?'QA-CO-YARD':'QA-CU-YARD';
   const dispatch=(co?'/cobalt/sales':'')+'/plans/'+plan+'/dispatch',info=await api('admin',product,dispatch);
   const workbook=X.utils.book_new();
   X.utils.book_append_sheet(workbook,X.utils.aoa_to_sheet([['HORSE','TON'],[plate,30],[plate+'-2',30]]),'Dispatch');
   const file={file_name:'arrival.xlsx',mapping:{sheet:'Dispatch',header_row:1,truck_column:1,capacity_column:2,capacity_kg:false},
    file_base64:X.write(workbook,{type:'base64',bookType:'xlsx'}),...(co?{plan_version:info.plan.version}:{})};
   const preview=await api('admin',product,dispatch+'/import-preview',file);
   await api('admin',product,dispatch+(co?'/import':''),{...file,shipment_month:preview.shipment_month,preview_sha256:preview.file_sha256});
   const vehicles=(await api('admin',product,dispatch)).vehicles;
   const vehicle=vehicles.find(row=>row.truck_no===plate),other=vehicles.find(row=>row.truck_no===plate+'-2');
   assert(vehicle&&other);
   const endpoint=(co?'/cobalt/sales':'/loading-plans')+'/arrivals';
   const contact={trailer_one:plate+'-TRL',driver_name:plate+' Driver',passport_no:plate+'-PASS',arrived_at:new Date(Date.now()-120000).toISOString(),
    ...(co?{transporter:'Synthetic Carrier',dispatch_version:vehicle.version}:{})};
   const registration=await api('admin',product,endpoint+'/'+vehicle.id,{...contact,trailer_two:'N/A'});
   assert.equal(registration.trailer_two,'N/A');
   const otherContact={...contact,trailer_one:plate+'-TRL-2',driver_name:plate+' Driver 2',passport_no:plate+'-PASS-2',
    ...(co?{dispatch_version:other.version}:{})};
   const duplicate=await api('admin',product,endpoint+'/'+other.id,{...otherContact,trailer_two:contact.trailer_one},409);
   assert.match(duplicate.error,/挂车2|Trailer 2/);
   const second=await api('admin',product,endpoint+'/'+other.id,{...otherContact,trailer_two:' n / a '});
   assert.equal(second.trailer_two,'N/A');
   await api('production_operator',product,endpoint+'/'+vehicle.id,{action:'CLEAR',version:registration.version},403);
   const preparation=co?await api('admin',product,'/cobalt/preparations',{
    preparation_plan_id:fixtures[product].occupied.id,project_id:f.project,warehouse_id:f.warehouse,total_bags:1}):null;
   const {ctx,page}=await open('admin',product,co?390:1440);
   try{
    const list=origin+'/loading-plans?tab=arrivals&shipment_month='+preview.shipment_month;
    await page.goto(list);
    const row=page.locator((co?'#co-arrivals-table':'#cu-arrivals-table')+' tbody tr').filter({has:page.getByText(plate,{exact:true})});
    const edit=()=>row.locator('a[href*="vehicle_id"]').click();
    const form=page.locator(co?'#co-arrival-form':'#yard-arrival-form');
    const confirmed=()=>row.locator('a[href^="/loading-plans/new"]').waitFor();
    const month=page.locator((co?'#co-arrival-filter':'#yard-filter')+' select[name=shipment_month]');
    await confirmed();
    await month.selectOption('');
    await page.locator((co?'#co-arrival-filter':'#yard-filter')+' button[type=submit], '+(co?'#co-arrival-filter':'#yard-filter')+' button:not([type])').first().click();
    await page.waitForURL(url=>url.searchParams.has('shipment_month')&&!url.searchParams.get('shipment_month'));
    await confirmed();await edit();
    await form.getByRole('link',{name:/返回车辆列表|Back to Vehicles/}).click();
    await confirmed();
    assert.equal(await month.inputValue(),'');
    await month.selectOption(preview.shipment_month);
    await page.locator((co?'#co-arrival-filter':'#yard-filter')+' button[type=submit], '+(co?'#co-arrival-filter':'#yard-filter')+' button:not([type])').first().click();
    await page.waitForURL(url=>url.searchParams.get('shipment_month')===preview.shipment_month);
    await confirmed();await edit();
    assert.equal(await form.locator('[name=trailer_two]').inputValue(),'N/A');
    await form.locator('[name=driver_name]').fill('');
    await form.locator('[data-arrival-save]').click();
    await row.getByText(/待修改确认|Pending Confirmation/).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('shipment_month'),preview.shipment_month);
    assert.equal(await row.count(),1);
    assert.equal(await page.locator('[data-document-draft-row]').count(),0);
    assert.equal(await row.locator('a[href^="/loading-plans/new"]').count(),0);
    const path=co?'/cobalt/loading/plans':'/loading-plans/unified';
    const blocked=await ctx.request.post(origin+'/api/v1'+path,{headers:{origin,'x-product-code':product,
     'x-csrf-token':await page.evaluate(()=>API.csrfToken),'idempotency-key':crypto.randomUUID()},
     data:{sales_plan_id:plan,arrival_id:registration.id,...(co?{preparation_id:preparation.id}:{})}});
    assert.equal(blocked.status(),409,await blocked.text());
    assert.match(await blocked.text(),/CO_LOADING_ARRIVAL_INVALID|尚未确认/);
    await edit();await form.locator('[name=driver_name]').waitFor();
    assert.equal(await form.locator('[name=driver_name]').inputValue(),'');
    assert.equal(await form.locator('[name=trailer_two]').inputValue(),'N/A');
    await form.locator('[name=driver_name]').fill(contact.driver_name);
    await form.locator('[name=trailer_two]').fill('N/A');
    await form.locator('button[type=submit]').click();
    await page.locator('#operation-confirm-accept').click();
    await confirmed();await edit();
    assert.equal(await form.locator('[name=trailer_two]').inputValue(),'N/A');
    await form.locator('[data-arrival-clear]').click();
    await page.locator('#operation-confirm-accept').click();
    await row.getByText(/待到厂登记|Awaiting Arrival/).waitFor();
    assert.equal(await row.locator('a[href^="/loading-plans/new"]').count(),0);
    const table=co?'co_vehicle_arrivals':'vehicle_arrivals';
    const {rows:[saved]}=await c.query('SELECT id,registration_phase,arrived_at,trailer_one,trailer_two,driver_name,passport_no FROM '+table+' WHERE dispatch_vehicle_id=$1',[vehicle.id]);
    assert.deepEqual(saved,{id:registration.id,registration_phase:'CLEARED',arrived_at:null,trailer_one:'',trailer_two:'',driver_name:'',passport_no:''});
   }finally{await ctx.close();}
  });
  await t.test('Cobalt site and production task labels match the live detail workflow',async()=>{
   sessions.clear();
   const product='CO_HYDROXIDE',operator='logistics_field_operator';
   const plan=await P.approved(api,product,fixtures[product].plan,P.batch(product,795));
   const prep=await api(operator,product,'/cobalt/preparations',{preparation_plan_id:plan.id,project_id:f.project,
    warehouse_id:f.warehouse,total_bags:1,planned_location_id:f.location});
   const url='/cobalt/preparations/'+prep.id;
   await api(operator,product,url+'/submit',{version:prep.version});
   let work=await api(operator,product,url+'/work');
   const [bag]=work.bags;
   await api(operator,product,url+'/work/save',{batch_version:work.work.version,bags:[{
    bag_id:bag.bag_id,version:bag.version,actual_gross_kg:'651',seal_no:'UI6-CO-APPROVAL',sampled:true}]});
   work=await api(operator,product,url+'/work');
   const layout=await api('admin',product,'/cobalt/stock/layout');
   const location=layout.locations.find(l=>l.id===f.location);
   const placement={preparation_id:prep.id,batch_version:work.work.version,selection:'ALL',target_location_id:location.id,target_version:location.version,source:'PREPARATION'};
   const preview=await api('site_supervisor',product,'/cobalt/stock/place-preview',placement);
   await api('site_supervisor',product,'/cobalt/stock/place',{...placement,preview_hash:preview.preview_hash});
   work=await api(operator,product,url+'/work');
   await api(operator,product,url+'/work/submit',{batch_version:work.work.version});
   const compare=async(role,path,stage,step)=>{
    const {ctx,page}=await open(role,product,390);
    try{
     await page.evaluate(()=>I18n.set('zh-CN'));
     await page.goto(origin+'/overview?management=todos');
     const row=page.locator('tbody tr').filter({has:page.locator('a[href="'+path+'"]')});
     await row.locator('.c461-state').filter({hasText:stage}).waitFor();
     await row.getByRole('link',{name:'单据详情',exact:true}).click();
     const badge=page.locator('.co469-state');
     await badge.waitFor();
     assert.equal(await badge.innerText(),stage);
     assert.equal(await page.locator('[data-workflow-kind="co-preparation"] [aria-current="step"] strong').innerText(),step);
    }finally{await ctx.close();}
   };
   await compare('site_supervisor','/preparation/'+prep.id+'/work','待物流现场主管审核','现场主管审核');
   sessions.delete('site_supervisor');
   work=await api('site_supervisor',product,url+'/work');
   await api('site_supervisor',product,url+'/work/approve',{batch_version:work.work.version});
   await compare('production_manager','/receipts/'+prep.id,'待生产管理部经理确认入库','确认入库');
  });
  await t.test('Copper receipt Excel drop retains the native picker and validation on a narrow screen',async()=>{
   const {ctx,page}=await open('admin','CU_CATHODE',390);
   try{
    await page.goto(origin+'/receipts/import');
    const zone=page.locator('.wms-excel-drop'),input=zone.locator('input[type="file"]');
    await zone.waitFor();
    await page.evaluate(async()=>{
     const transfer=new DataTransfer();
     transfer.items.add(new File(['example'],'Receipt.XLSX'));
     document.querySelector('.wms-excel-drop').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
    });
    assert.equal(await input.evaluate(el=>el.files[0].name),'Receipt.XLSX');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
    await input.setInputFiles({name:'Selected.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from('placeholder')});
    assert.equal(await input.evaluate(el=>el.files[0].name),'Selected.xlsx');
    await page.evaluate(()=>I18n.change('en'));
    await zone.getByText('Drag Excel files here',{exact:true}).waitFor();
   }finally{await ctx.close();}
  });
  await t.test('Rows per page survive refresh, returning to the route and independent list choices',async()=>{
   const {ctx,page}=await open('admin','CU_CATHODE',1440);
   try{
    const cases=[
     ['/inventory','#page-size',20],
     ['/loading-plans/query','#v34-page-size',50]
    ];
    for(const [path,selector,rows] of cases){
     const select=page.locator(selector);
     await page.goto(origin+path);
     await select.waitFor();
     assert.equal(await select.inputValue(),'10');
     await select.selectOption(String(rows));
     await page.waitForFunction(value=>new URLSearchParams(location.search).get('page_size')===value,String(rows));
     await page.reload();
     await select.waitFor();
     assert.equal(await select.inputValue(),String(rows));
     await page.goto(origin+'/overview');
     await page.goto(origin+path);
     await select.waitFor();
     assert.equal(await select.inputValue(),String(rows));
    }
    // Exercise the shared client table pager with enough rows to expose its size control.
    const attachTable=()=>page.evaluate(()=>{
     const wrap=document.createElement('div');
     wrap.className='business-table';
     wrap.innerHTML='<table id="paging-demo"><thead><tr><th>Name</th><th>Ref</th></tr></thead><tbody>'+
      Array.from({length:32},(_,i)=>'<tr><td>Entry '+i+'</td><td>'+i+'</td></tr>').join('')+'</tbody></table>';
     document.querySelector('#page-content').append(wrap);
    });
    await page.goto(origin+'/workbench');
    await page.locator('#business-title').waitFor();
    await attachTable();
    const client=page.locator('#page-content .v34-pagination select');
    assert.equal(await client.inputValue(),'10');
    await client.selectOption('25');
    assert.equal(await page.locator('#paging-demo tbody tr:visible').count(),25);
    await page.reload();
    await page.locator('#business-title').waitFor();
    await attachTable();
    assert.equal(await client.inputValue(),'25');
    assert.equal(await page.locator('#paging-demo tbody tr:visible').count(),25);
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' chart dates follow the plotted period and the date labels',async()=>{
   const co=cobalt(product),{ctx,page}=await open('admin',product,1440);
   try{
    await page.goto(origin+'/overview');
    const stockPanels=page.locator('.oa-three > section');
    await stockPanels.first().waitFor();
    const headings=()=>stockPanels.locator('h2').allTextContents();
    const initialHeadings=await headings();
    const filter=page.locator(co?'#co-overview-filter':'#dashboard-form');
    await filter.locator('[name="from"]').fill('2020-03-01');
    await filter.locator('[name="to"]').fill('2020-03-20');
    await filter.locator('button.primary').click();
    const plot=page.locator('[data-oa-plot="net"]');
    await plot.locator('.oa-date-tick').filter({hasText:'2020-03-15'}).waitFor();
    assert.deepEqual(await headings(),initialHeadings);
    const canvas=await plot.elementHandle();
    if(co)await page.setViewportSize({width:390,height:844});
    const assertPeriod=async(period,kind)=>{
     await page.mouse.move(0,0);
     const tick=plot.locator('.oa-date-tick').filter({hasText:period});
     if(kind==='label'){
      await tick.hover();
     }else{
      const position=await tick.evaluate(label=>{
       const chart=label.ownerSVGElement,scroller=chart.closest('.oa-plot-scroll');
       scroller.scrollIntoView({block:'center',inline:'nearest'});
       const point=()=>new DOMPoint(Number(label.getAttribute('x')),82).matrixTransform(chart.getScreenCTM());
       scroller.scrollLeft+=point().x-scroller.getBoundingClientRect().left-scroller.clientWidth/2;
       const {x,y}=point();
       return {x,y,visible:chart.contains(document.elementFromPoint(x,y))};
      });
      assert(position.visible,period+' is inside the visible chart viewport');
      await page.mouse.move(position.x,position.y);
     }
     const tooltip=plot.getByRole('tooltip');
     await tooltip.waitFor();
     assert.equal((await tooltip.innerText()).split('\n')[0],period,JSON.stringify({period,kind}));
    };
    for(const mode of ['bar','line']){
     await page.locator('[data-oa-key="net"][data-oa-type="'+mode+'"]').click();
     await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     for(const date of ['2020-03-03','2020-03-15','2020-03-19'])await assertPeriod(date,'plot');
     await assertPeriod('2020-03-15','label');
     const tooltip=plot.getByRole('tooltip'),chart=plot.locator('svg');
     await chart.press('ArrowRight');
     assert.equal((await tooltip.innerText()).split('\n')[0],'2020-03-16');
     await chart.press('Escape');
     await tooltip.waitFor({state:'hidden'});
     await plot.locator('.oa-date-tick').filter({hasText:'2020-03-15'}).dispatchEvent('pointerdown',{pointerType:'touch'});
     await tooltip.waitFor();
     assert.equal((await tooltip.innerText()).split('\n')[0],'2020-03-15');
    }
    assert(await canvas.evaluate(node=>node.isConnected),'Resizing keeps the same chart panel');
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' creation keeps draft by save and offers all eligible licenses',async()=>{
   const co=cobalt(product);
   sessions.delete('export_supervisor');
   sessions.delete('logistics_manager');
   const intake=co?await P.approved(api,product,fixtures[product].plan,P.batch(product,796)):null;
   const {ctx,page}=await open('admin',product,co?390:1440);
   try{
    await page.route(url=>url.pathname.endsWith('/export-permits/options'),route=>{
     const query=new URL(route.request().url()).searchParams;
     const option=i=>({id:'license-'+i,license_no:'QA-PERMIT-'+i,available:'2',unit:'MT',unit_basis:'NET_MT'});
     if(query.has('invoice_preview_id'))return route.fulfill({json:{items:[option(51)],invoice_preview:'QA-INVOICE-051'}});
     const second=query.get('page')==='2';
     return route.fulfill({json:{items:second?[option(51)]:Array.from({length:50},(_,i)=>option(i+1)),has_more:!second}});
    });
    await page.goto(origin+'/loading-plans/new');
    const form=page.locator(co?'#co-loading-form':'#single-plan-form');
    const draft=form.locator('[data-draft-save]');
    await draft.waitFor();
    assert(await draft.evaluate(button=>button.nextElementSibling?.matches('button.primary')&&
     button.nextElementSibling?.type==='submit'&&Boolean(button.closest('.o4-footer'))));
    assert.equal(await form.locator('#loading-permit-picker-search').count(),0);
    const {rows:[unfinished]}=await c.query('SELECT coalesce(allocation_id,co_preparation_id) id FROM preparation_plans WHERE product_code=$1 AND batch_no=$2',
     [product,fixtures[product].item(798).batch_no]);
    assert(unfinished.id,'The normal entry test needs an unfinished preparation');
    const eligibilityResponse=page.waitForResponse(response=>{
     const url=new URL(response.url());
     return url.pathname.endsWith(co?'/cobalt/loading/options':'/loading-plans/unified/lots')&&url.searchParams.get('sales_plan_id')===fixtures[product].plan;
    });
    await form.locator('[name="sales_plan_id"]').selectOption(fixtures[product].plan);
    const eligibility=await eligibilityResponse;
    assert.equal(eligibility.status(),200,await eligibility.text());
    const options=await eligibility.json(),batchChoices=(co?options.batches:options.items).map(row=>row.id);
    assert(!batchChoices.includes(unfinished.id));
    if(batchChoices.length)await page.waitForFunction(({co,count})=>{
     const filter=co?'#co-loading-form select[name="preparation_id"]':'#single-plan-lots';
     return document.querySelectorAll(filter+' option[value]:not([value=""])').length===count;
    },{co,count:batchChoices.length});
    await form.locator('[data-op4-batch]').click();
    const picker=page.locator('#dialog .o4-batch-list');
    await picker.waitFor();
    assert.deepEqual(await picker.locator('[data-op4-pick]').evaluateAll(nodes=>nodes.map(node=>node.dataset.op4Pick)),batchChoices);
    if(!batchChoices.length)await picker.getByText(/当前销售计划暂无已完成的可用备货批次|No completed preparation batches are available/).waitFor();
    await page.keyboard.press('Escape');
    const permits=form.locator('.o4-doc-fields select[name="license_id"]');
    assert.equal(await form.locator('select[name="license_id"]').count(),1);
    assert.equal(await form.locator('input[name="export_license_no"]:visible').count(),0);
    await permits.selectOption('license-51');
    await page.waitForFunction(()=>document.querySelector('[name="invoice_no"]')?.placeholder==='QA-INVOICE-051');
    const invoice=form.locator('[name=invoice_no]');
    assert(await invoice.isEditable());
    assert.equal(await invoice.inputValue(),'');
    const existing=co?'AUDIT-CO-REPEAT-FIRST-INV':'AUDIT-CU-REPEAT-FIRST-INV';
    await invoice.fill(existing);
    await form.locator('#loading-permit-picker-invoice-check').getByText(/已使用|already in use/).waitFor();
    assert.equal(await invoice.evaluate(input=>input.validity.customError),true);
    await invoice.fill('QA-MANUAL-AVAILABLE');
    await page.waitForFunction(()=>document.querySelector('[name=invoice_no]')?.validity.valid);
    const receipt='/receipts/new'+(intake?'?preparation_plan='+intake.id:'');
    for(const path of [receipt,'/sales-plans/new','/stocktaking/new','/export-licenses/new']){
     await page.goto(origin+path);
     const pageForm=page.locator('#page-content form').filter({has:page.locator('[data-draft-feedback]')});
     await pageForm.first().waitFor();
     for(const action of await pageForm.locator('[data-draft-save]').all()){
      assert(await action.evaluate(button=>button.nextElementSibling?.type==='submit'),path);
     }
    }
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' historical sale and departure entry points use aligned filters and open exited records',async()=>{
   const {ctx,page}=await open('admin',product,1440),{alternate,other,older}=fixtures[product].historicalTrip;
   const layout=async(selector,fields)=>{
    const form=page.locator(selector);
    await form.waitFor();
    assert.deepEqual(await form.locator('input,select').evaluateAll(nodes=>nodes.map(node=>node.name)),fields);
    for(const width of [1440,390]){
     await page.setViewportSize({width,height:900});
     const gaps=await form.evaluate(form=>{
      const outer=form.getBoundingClientRect(),first=form.querySelector('input').getBoundingClientRect();
      const actions=form.querySelector('.wms-filter-actions').getBoundingClientRect();
      const style=getComputedStyle(form);
      const left=outer.left+parseFloat(style.paddingLeft)+parseFloat(style.borderLeftWidth);
      const right=outer.right-parseFloat(style.paddingRight)-parseFloat(style.borderRightWidth);
      return [first.left-left,right-actions.right];
     });
     assert(gaps.every(gap=>Math.abs(gap)<3),JSON.stringify({selector,width,gaps}));
     if(selector==='#gate-filter'&&width===1440){
      const tops=await form.locator('input,select,.wms-filter-actions button').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().top));
      assert(Math.max(...tops)-Math.min(...tops)<3,JSON.stringify(tops));
     }
    }
   };
   try{
    await page.goto(origin+'/sales-plans/'+alternate);
    await page.locator('#sales-history-find').click();
    const candidate=page.locator('#sales-history-table tbody tr').filter({hasText:other.tag});
    await candidate.locator('[data-history-match]').click();
    const linked=page.waitForResponse(response=>response.url().endsWith('/historical-matches')&&response.request().method()==='POST');
    await page.locator('#operation-confirm-accept').click();
    const response=await linked;
    assert.equal(response.status(),200,await response.text());
    await page.locator('#sales-invoice-table tbody tr').filter({hasText:other.tag+'-LOT'}).waitFor();
    const {verified}=fixtures[product].historicalTrip,co=cobalt(product);
    await page.goto(origin+'/sales-plans/'+verified.plan);
    const invoice=page.locator('#sales-invoice-table tbody tr').filter({hasText:verified.batch});
    await invoice.waitFor();
    assert.match(await invoice.innerText(),/已确认|Confirmed/);
    const filters=new URLSearchParams({shipment_month:verified.month,truck_no:verified.plate,
     [co?'arrival_state':'status']:'HISTORICAL_ARRIVED'});
    await page.goto(origin+'/loading-plans?'+filters);
    const vehicle=page.locator((co?'#co-arrivals-table':'#cu-arrivals-table')+' tbody tr').filter({hasText:verified.plate});
    for(const width of [1440,1280,390]){
     await page.setViewportSize({width,height:900});
     await vehicle.getByText(/已到场（历史）|Arrived \(Historical\)/).waitFor();
     assert.equal(await vehicle.locator('a[href*="vehicle_id="],a[href^="/loading-plans/new"]').count(),0);
    }
    await page.setViewportSize({width:1440,height:900});
    await page.goto(origin+'/workbench/historical-movements');
    await layout('#historical-filter',['batch_no','document_no','business_date','from','to','state']);
    assert.equal(await page.locator('#historical-ledger .v34-pagination').count(),0);
    assert.equal(await page.locator('#historical-ledger .co-pager').count(),1);
    await page.goto(origin+'/outbounds?view=departures&state=EXITED');
    await layout('#gate-filter',['batch_no','bp_number','truck_no','customer','approved_on','state']);
    const archived=page.locator('#gate-list tbody tr').filter({hasText:older.tag});
    await archived.locator('[data-state=EXITED]').waitFor();
    assert.equal(await page.locator('#gate-confirm-history').count(),0);
    await archived.locator('a[href^="/stock-outbound/historical/"]').click();
    await page.waitForURL('**/stock-outbound/historical/*');
    await page.locator('#page-content').getByText(older.tag+'-PL',{exact:true}).first().waitFor();
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' export license record book actions align on the right',async()=>{
   const contract=f.customers[product].contract,value='Synthetic Destination for Record Book Layout';
   sessions.delete('admin');
   await api('admin',product,prefix(product)+'/export-permits/record-books',{contract_id:contract,kind:'destination',value});
   const {ctx,page}=await open('admin',product,1440);
   try{
    await page.goto(origin+'/export-licenses/new');
    await page.getByRole('heading',{name:/^(新建出口许可证档案|New Export License Record)$/}).waitFor();
    await page.locator('#export-license-application select[name=contract_id]').selectOption(contract);
    await page.locator('[data-book-open=destination]').click();
    const row=page.locator('#permit-book-dialog [data-book-entries] li').filter({hasText:value});
    for(const width of [1440,390]){
     await page.setViewportSize({width,height:900});
     const bounds=await row.evaluate(li=>{
      const label=li.firstElementChild.getBoundingClientRect(),actions=li.lastElementChild.getBoundingClientRect();
      return {label:label.right,left:actions.left,right:actions.right,edge:li.getBoundingClientRect().right};
     });
     assert(bounds.left>=bounds.label-1&&Math.abs(bounds.right-bounds.edge)<2,JSON.stringify(bounds));
    }
    assert.equal(await page.evaluate(()=>ExportLicenses.quantity('12.345678',{unit_basis:'COBALT_MT'},4)),'12.3457');
   }finally{await ctx.close();}
  });
  for(const product of products)await t.test(product+' My Tasks renders document-specific approval stages',async()=>{
   const co=cobalt(product),{ctx,page}=await open('admin',product,co?390:1440);
   const sharedCases=[
    ['PREPARATION_PLAN_REVIEW','PREPARATION_PLAN','PENDING','待备货计划审核','Pending Preparation Plan Review'],
    ['SALES_REVIEW','SALES','PENDING','待销售经理审批','Pending Sales Manager Approval'],
    ['COMMERCE_REVIEW','SALES','COMMERCE_PENDING','待商务部经理审批','Pending Commercial Manager Approval'],
    ['COMMERCE_CLOSE_REVIEW','SALES_CLOSE','CLOSE_COMMERCE_PENDING','关闭申请待商务部经理审批','Closure Pending Commercial Manager Approval'],
    ['REGISTRATION_REQUEST_REVIEW','REGISTRATION_REQUEST','PENDING','待账号注册审批','Pending Account Registration Approval'],
    ['EXPORT_LICENSE_REVIEW','EXPORT_LICENSE','PENDING','待出口许可证审核 · 延期','Pending Export License Review · Extend']
   ];
   const cases=sharedCases.concat(co?[
    ['CO_RECEIPT_PRODUCTION','RECEIPT','PRODUCTION_PENDING','待生产审核入库','Pending Production Stock Entry Review'],
    ['CO_AMEND_REVIEW','LOT','AMENDMENT_PENDING','待备货更正复核','Pending Preparation Correction Review'],
    ['CO_VEHICLE_REVIEW','LOAD','CANCEL_MATCH','待取消装车匹配审核','Pending Loading Match Cancellation Review'],
    ['CO_VEHICLE_REVIEW','LOAD','CHANGE_VEHICLE','待车辆变更复核','Pending Vehicle Change Review'],
    ['CO_EXCEPTION','LOAD','OPEN','待装车异常复核','Pending Loading Exception Review'],
    ['CO_COUNT_REVIEW','COUNT','SUBMITTED','待盘点独立复核','Pending Independent Inventory Count Review']
   ]:[
    ['RECEIPT_REVIEW','RECEIPT','PENDING','待入库审核','Pending Stock Entry Review'],
    ['LOT_REVIEW','LOT','PENDING','待备货审核','Pending Preparation Review'],
    ['LOAD_REVIEW','LOAD','PENDING','待装车审核','Pending Loading Review'],
    ['LOGISTICS_REVIEW','LOAD','DEPARTED_PENDING','待物流出库审核','Pending Logistics Stock Issue Review'],
    ['FORMAL_OUTBOUND','LOAD','DEPARTED_PENDING','待生产终审出库','Pending Final Production Approval'],
    ['COUNT_REVIEW','COUNT','REVIEW','待盘点差异复核','Pending Inventory Count Discrepancy Review'],
    ['COUNT_APPROVE','COUNT','APPROVAL','待盘点审批','Pending Inventory Count Approval'],
    ['ADJUST_APPROVE','ADJUST','SUBMITTED','待库存调整审批','Pending Stock Adjustment Approval']
   ]);
   const pending=cases.map(([kind,doc_type,status],index)=>({kind,doc_type,status,id:crypto.randomUUID(),document_no:'QA-TASK-'+(index+1),href:'/overview',
    ...(['LOT','LOAD'].includes(doc_type)&&kind!=='CO_EXCEPTION'&&kind!=='LOAD_REVIEW'?{business_batch_no:'QA-BATCH-'+(index+1)}:{}),
    ...(kind==='EXPORT_LICENSE_REVIEW'?{review_action:'EXTEND'}:{})}));
   const history={doc_type:'LOT',status:'PENDING',document_no:'QA-INITIATED-LOT',href:'/overview'};
   const taskPath=co?'/api/v1/cobalt/ui461/tasks':'/api/v1/v34/ui461/tasks';
   try{
    await page.route(url=>url.pathname===taskPath,route=>route.fulfill({json:{pending,initiated:[history],completed:[{...history,kind:'HANDLED'}],
     summary:{approval:pending.length,work:0,due:0,today:0},as_of:new Date().toISOString()}}));
    const todo=origin+'/overview?management=todos';
    for(const [language,expectedIndex] of [['zh-CN',3],['en',4]]){
     await page.evaluate(code=>I18n.change(code),language);
     await page.goto(todo);
     await page.locator('.c461-state').first().waitFor();
     for(const [index,expected] of cases.entries()){
      const task=pending[index],link=page.getByRole('link',{name:task.business_batch_no||task.document_no,exact:true});
      const row=page.getByRole('row').filter({has:link});
      assert.equal(await row.locator('.c461-state').innerText(),expected[expectedIndex]);
      assert.equal(await link.getAttribute('href'),task.href);
     }
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'The task list must fit the viewport');
     for(const tab of ['initiated','completed']){
      await page.goto(todo+'&tab='+tab);
      const historyRow=page.getByRole('row').filter({has:page.getByRole('link',{name:history.document_no,exact:true})});
      assert.equal(await historyRow.locator('.c461-state').innerText(),language==='en'?'Pending Preparation Review':'待备货审核');
     }
    }
   }finally{await ctx.close();}
  });
 }finally{await browser?.close();await app?.close();await c.end();}
});
