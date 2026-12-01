'use strict';

const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Client}=require('pg');
const E=require('./environment.cjs'),{CO,CU}=require('./uiux-routes.cjs');

async function seed(){
 const f=E.fixture(),c=new Client(E.options(f.database)),sessions=new Map(),prepared=[],blocked=[];
 let app;
 await c.connect();
 try{
  app=await require('../../server/app.cjs').build({config:E.appConfig(f.database)});
  let loginSequence=0;
  const request=async(role,product,url,body,retry=false)=>{
   if(!sessions.has(role)){
    const a=f.accounts.find(x=>x.role===role);
    assert(a,'Missing synthetic role '+role);
    const login=await app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'127.61.0.'+(++loginSequence),
     headers:{origin:f.appCfg.origin},payload:{username:a.username,password:a.password}});
    assert.equal(login.statusCode,200,'Synthetic login '+role);
    sessions.set(role,{origin:f.appCfg.origin,cookie:login.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':login.json().csrfToken});
   }
   const response=await app.inject({url:'/api/v1'+url,method:body?'POST':'GET',
    remoteAddress:'127.62.0.1',headers:{...sessions.get(role),'x-product-code':product,'idempotency-key':randomUUID()},...(body?{payload:body}:{})});
   if(response.statusCode===401&&!retry){sessions.delete(role);return request(role,product,url,body,true);}
   assert.equal(response.statusCode,200,url+' '+response.body.slice(0,210));
   return response.json();
  };
  const check=async(name,fn)=>{try{await fn();prepared.push(name);}catch(e){blocked.push({name,reason:e.message});}};
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const unique=Date.now(),coPlan=(await c.query(
   'SELECT p.* FROM co_sales_plans p JOIN preparation_plans w ON w.sales_plan_id=p.id WHERE w.id=$1 AND w.product_code=$2',
   [f.coUiWorkPlan,CO])).rows[0];
  for(const product of [CU,CO])await check('historical-ledger-'+product,async()=>{
   const existing=await c.query('SELECT 1 FROM historical_movement_documents WHERE product_code=$1 AND voided_at IS NULL LIMIT 1',[product]);
   if(existing.rowCount)return;
   const XLSX=require('xlsx'),co=product===CO,rows=Array.from({length:29},()=>[]),id='UIUX-HISTORY-'+unique;
   rows[0]=['PACKING LIST'];rows[2][3]='Packing List No:';rows[2][4]=id;rows[3][3]='Lot No:';rows[3][4]='UIUX-LOT';
   rows[6][3]='Shipping Date:';rows[6][4]='2020-01-02';
   rows[28]=['No','Description',co?'Bag No':'Bundle No',co?null:'Sheets Qty','Seal No','Net Weight (KG)','Gross Weight (KG)'];
   rows.push([1,'Synthetic',id,co?null:48,'UIUX-SEAL',647,650],['Total',null,null,null,null,647,650]);
   const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),'PL');
   const body={file_name:'synthetic-uiux-history.xlsx',file_base64:XLSX.write(book,{bookType:'xlsx',type:'buffer'}).toString('base64'),warehouse_id:f.warehouse};
   const url='/historical-movements/batch',preview=(await request('admin',product,url+'/preview',{files:[body]})).results[0];
   assert(preview.importable,JSON.stringify(preview.issues));const imported=(await request('admin',product,url+'/confirm',{files:[{...body,preview_token:preview.preview_token}]})).results[0];
   assert.equal(imported.status,'IMPORTED');
  });
  for(const product of [CU,CO])await check('editable-export-license-'+product,async()=>{
   const co=product===CO,found=await c.query("SELECT 1 FROM export_licenses WHERE product_code=$1 AND state='APPLYING' LIMIT 1",[product]);
   if(found.rowCount)return;
   return request('sales_operator',product,(co?'/cobalt':'')+'/export-permits',{
    contract_id:f.customers[product].contract,applied_on:day,proforma_no:'UIUX-EDIT-'+unique+'-'+product,
    quantity:'30',unit_basis:co?'COBALT_MT':'PHYSICAL_MT',unit:co?'Co MT':'MT',currency:'USD'
   });
  });
  await check('co-draft-receipt',async()=>{
   if((await c.query("SELECT 1 FROM co_preparations WHERE status='DRAFT' AND project_id=$1 LIMIT 1",[f.project])).rowCount)return;
   const P=require('./preparation-fixture.cjs'),work=await P.approved(request,CO,coPlan.id,P.batch(CO,220));
   return request('logistics_field_operator',CO,'/cobalt/preparations',{preparation_plan_id:work.id,project_id:f.project,warehouse_id:f.warehouse,total_bags:2});
  });
  await check('cu-draft-receipt',async()=>{
   const project=(await c.query("INSERT INTO projects(code,name) VALUES('UIUX-RECEIPT','Synthetic receipt project') ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name RETURNING id")).rows[0].id;
   await c.query("INSERT INTO warehouses(project_id,code,name) VALUES($1,'UIUX-WH','Synthetic receipt warehouse') ON CONFLICT(project_id,code) DO NOTHING",[project]);
   for(const a of f.accounts.filter(x=>['admin','production_operator','production_manager'].includes(x.role)))
    await c.query('INSERT INTO user_scopes(user_id,project_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[a.id,project]);
   const found=(await c.query("SELECT id FROM receipts WHERE project_id=$1 AND status='DRAFT'",[project])).rowCount;
   if(!found)await request('production_operator',CU,'/receipts',{project_id:project,lines:[
    {...E.receiptBundle(day,unique),sheets_per_bundle:48,inbound_at:new Date().toISOString()}
   ]});
  });
  await check('cu-historical-details',async()=>{
   const actor=f.accounts.find(a=>a.role==='admin').id;
   await c.query('BEGIN');
   try{
    await c.query("INSERT INTO yards(project_id,warehouse_id,code,name) VALUES($1,$2,'UIUX-YARD','Synthetic UIUX yard') ON CONFLICT(project_id,code) DO NOTHING",[f.project,f.warehouse]);
    await c.query(`INSERT INTO sampling_batches(code,project_id,customer_id,sample_date,agency,status,created_by)
     VALUES('UIUX-LEGACY-SAMPLE',$1,$2,$3,'Synthetic sample laboratory','REGISTERED',$4) ON CONFLICT(code) DO NOTHING`,
    [f.project,f.customers[CU].id,day,actor]);
    await c.query(`INSERT INTO loading_orders(code,project_id,customer_id,vehicle_no,carrier,loading_point,loaded_at,status,created_by)
     VALUES('UIUX-LEGACY-LOADING',$1,$2,'SYNTHETIC-UIUX','Synthetic carrier','Synthetic dock',clock_timestamp(),'LOADED',$3)
     ON CONFLICT(code) DO NOTHING`,[f.project,f.customers[CU].id,actor]);
    const load=(await c.query("SELECT id,project_id,customer_id,vehicle_no FROM loading_orders WHERE code='UIUX-LEGACY-LOADING'")).rows[0];
    const vals=[load.project_id,load.customer_id,load.id,actor,load.vehicle_no];
    if(!(await c.query("SELECT id FROM weighings WHERE code='UIUX-LEGACY-WEIGH'")).rowCount)
     await c.query(`INSERT INTO weighings(code,project_id,customer_id,loading_id,created_by,vehicle_no,kind,gross_weight,tare_weight,scale_no,weighed_at,status)
      VALUES('UIUX-LEGACY-WEIGH',$1,$2,$3,$4,$5,'VEHICLE',31.1000,6.0000,'Synthetic scale',clock_timestamp(),'RECORDED')`,vals);
    await c.query(`INSERT INTO outbound_orders(code,project_id,customer_id,loading_id,created_by,weighing_id)
     SELECT 'UIUX-LEGACY-OUTBOUND',$1,$2,$3,$4,id FROM weighings WHERE code='UIUX-LEGACY-WEIGH' ON CONFLICT(code) DO NOTHING`,vals.slice(0,4));
    await c.query(`INSERT INTO outbound_corrections(code,loading_id,kind,status,reason,requested_by,original_snapshot,proposed_data,bundle_snapshot)
     SELECT 'UIUX-LEGACY-CORRECTION-POSTED',l.id,'VEHICLE','REJECTED','Synthetic correction fixture',$2,to_jsonb(l),'{}','[]'
     FROM loading_orders l WHERE project_id=$1 AND workflow_state='OUTBOUND' ORDER BY created_at DESC LIMIT 1
     ON CONFLICT(code) DO NOTHING`,[f.project,actor]);
    const exception=(await c.query(`INSERT INTO inventory_exceptions(project_id,warehouse_id,category,source_key,related_kind,description,responsible_id,created_by)
     SELECT $1,$2,'WEIGHT','UIUX-LEGACY-EXCEPTION','weighing','Synthetic discrepancy',$3,$3
     WHERE NOT EXISTS(SELECT 1 FROM inventory_exceptions WHERE source_key='UIUX-LEGACY-EXCEPTION') RETURNING id`,[f.project,f.warehouse,actor])).rows[0];
    if(exception)await c.query("INSERT INTO stock_adjustments(code,project_id,exception_id,reason,created_by) VALUES('UIUX-LEGACY-ADJUSTMENT',$1,$2,'Synthetic draft adjustment',$3)",[f.project,exception.id,actor]);
    await c.query('COMMIT');
   }catch(error){await c.query('ROLLBACK');throw error;}
  });
  await check('cu-legacy-plan-states',async()=>{
   const actor=f.accounts.find(a=>a.role==='admin').id;
   const plan=(await c.query("SELECT id FROM sales_plans WHERE project_id=$1 AND remark='Synthetic rc2 copper' ORDER BY created_at DESC LIMIT 1",[f.project])).rows[0];
   assert(plan,'Synthetic approved copper sales plan is required');
   const draft=(await c.query(`SELECT d.id FROM loading_plan_documents d JOIN loading_plan_groups g ON g.id=d.group_id
    WHERE g.name='Synthetic UIUX draft' AND g.sales_plan_id=$1 AND d.cancelled_at IS NULL LIMIT 1`,[plan.id])).rows[0];
   const lotOptions='/loading-plans/unified/lots?'+new URLSearchParams({sales_plan_id:plan.id,...(draft?{document_id:draft.id}:{})});
   if(!(await request('admin',CU,lotOptions)).items.length){
    const P=require('./preparation-fixture.cjs'),suggestion=await request('admin',CU,'/v261/lots/suggestion');
    const work=await P.approved(request,CU,plan.id,suggestion.lot_no);
    const slot=(await c.query(`SELECT id FROM locations l WHERE l.project_id=$1 AND l.warehouse_id=$2 AND l.active
     AND l.map_usage='FORMAL' AND NOT EXISTS(SELECT 1 FROM lot_location_claims x WHERE x.location_id=l.id AND x.released_at IS NULL)
     ORDER BY l.code LIMIT 1`,[f.project,f.warehouse])).rows[0];
    assert(slot,'Synthetic prepared lot requires an available formal location');
    const bundle=E.receiptBundle(day,unique+1);
    const username='uiux_receipt_'+unique,password=randomUUID();
    const {id:receiver}=(await c.query(`INSERT INTO users(username,display_name,password_hash,role_code)
     VALUES($1,'Synthetic scoped receipt operator',$2,'production_operator') RETURNING id`,
     [username,require('../../server/security.cjs').hashPassword(password)])).rows[0];
    await c.query('INSERT INTO user_scopes(user_id,project_id,warehouse_id) VALUES($1,$2,$3)',[receiver,f.project,f.warehouse]);
    const origin=E.appConfig(f.database).origin;
    const login=await app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'127.61.0.'+(++loginSequence),
     headers:{origin},payload:{username,password}});
    assert.equal(login.statusCode,200);
    sessions.set('scoped_receiver',{origin,cookie:login.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':login.json().csrfToken});
    let receipt=await request('scoped_receiver',CU,'/receipts',{project_id:f.project,
     lines:[{...bundle,sheets_per_bundle:48,inbound_at:new Date().toISOString()}]});
    const receiptPath='/receipts/'+receipt.id;
    receipt=await request('scoped_receiver',CU,receiptPath+'/submit',{version:receipt.version});
    await request('production_manager',CU,receiptPath+'/confirm',{version:receipt.version});
    const {id:bundleId}=(await c.query('SELECT id FROM bundles WHERE bundle_no=$1',[bundle.bundle_no])).rows[0];
    const created=await request('admin',CU,'/v261/lots',{preparation_plan_id:work.id,planned_location_id:slot.id,
     items:[{bundle_id:bundleId,sample_required:false}]});
    const lotPath='/v261/lots/'+created.id,detail=await request('admin',CU,lotPath);
    const weighed=(await request('admin',CU,'/v262/lots/'+created.id+'/weigh',{version:detail.version,items:detail.items.map(b=>({
     bundle_id:b.id,item_version:b.item_version,gross_weight:'2.0350',seal_no:'UIUX-CU-'+unique
    }))})).lot;
    const submitted=await request('admin',CU,lotPath+'/submit',{version:weighed.version});
    await request('admin',CU,lotPath+'/approve',{version:submitted.version,all_weighed_and_stored:true});
    assert((await request('admin',CU,lotOptions)).items.some(item=>item.id===created.id));
   }
   await c.query('BEGIN');
   try{
    for(const [kind,count] of [['draft',1],['multi',2]]){
     const name='Synthetic UIUX '+kind;
     let group=(await c.query('SELECT id FROM loading_plan_groups WHERE name=$1 AND sales_plan_id=$2',[name,plan.id])).rows[0];
     if(!group)group=(await c.query('INSERT INTO loading_plan_groups(name,sales_plan_id,created_by,updated_by,invoice_no) VALUES($1,$2,$3,$3,$4) RETURNING id',[name,plan.id,actor,'UIUX-'+kind])).rows[0];
     for(let n=1;n<=count;n++){
      const invoice='UIUX-'+kind+'-'+n;
      if(!(await c.query('SELECT id FROM loading_plan_documents WHERE group_id=$1 AND vehicle_no=$2',[group.id,'UIUX-'+kind+'-truck-'+n])).rowCount)
       await c.query(`INSERT INTO loading_plan_documents(group_id,created_by,planned_load_date,invoice_no,packing_list_no,vehicle_no,arrival_required,cancelled_at,cancelled_by,cancel_reason)
        VALUES($1,$2,$3,$4,$5,$6,false,CASE WHEN $7::boolean THEN clock_timestamp() END,
         CASE WHEN $7 THEN $2::uuid END,CASE WHEN $7 THEN 'Synthetic legacy locked child' END)`,[group.id,actor,day,invoice,invoice+'-PL','UIUX-'+kind+'-truck-'+n,n>1]);
     }
    }
    await c.query('COMMIT');
   }catch(error){await c.query('ROLLBACK');throw error;}
  });
  await check('localized-sales-approval',async()=>{
   const copper=(await c.query("SELECT customer_id,contract_id FROM sales_plans WHERE project_id=$1 AND remark='Synthetic rc2 copper' ORDER BY created_at DESC LIMIT 1",[f.project])).rows[0];
   for(const [product,table,endpoint,plan] of [[CU,'sales_plans','/plans',copper],[CO,'co_sales_plans','/cobalt/sales/plans',coPlan]]){
    for(const language of ['zh-CN','en','fr']){
     const remark='Synthetic UIUX approval '+language+' '+unique;
     if((await c.query('SELECT id FROM '+table+' WHERE project_id=$1 AND remark=$2',[f.project,remark])).rowCount)continue;
     await request('sales_operator',product,endpoint,{project_id:f.project,customer_id:plan.customer_id,contract_id:plan.contract_id,
      target_weight:'25',remark,...(product===CU?{quantity_tolerance:'5',preparation_month:day.slice(0,7)}:
       {shipment_month:day.slice(0,7),planned_vehicle_count:1,status:'OPEN'})});
    }
   }
  });
  await check('cu-posted-stock-issue-and-customs',async()=>{
   const {items}=await request('admin',CU,'/customs/packing-list?page_size=100');
   if(items.some(row=>row.posted&&row.loading_plan_id&&row.lot_no))return;
   const pending=(await c.query(`SELECT l.id,l.version FROM loading_orders l JOIN loading_plan_matches m ON m.loading_id=l.id
    WHERE l.project_id=$1 AND l.workflow_state='DEPARTED_PENDING' AND l.logistics_review_at IS NOT NULL
    ORDER BY l.created_at DESC LIMIT 1`,[f.project])).rows[0];
   assert(pending,'Run the copper reliability suite to prepare a verified loading order');
   await request('production_manager',CU,'/v26/loads/'+pending.id+'/manager-approve',{version:pending.version});
   const loading='/shipping/'+pending.id,detail=await request('admin',CU,loading);
   assert.equal(detail.generation_blocker,null);
   await request('admin',CU,loading+'/packing-list',{expected_revision:0,transport_version:detail.transport.version,
    source_signature:detail.source_signature,unit_price_usd:'1234.56'});
  });
  const coDispatch=truck_no=>request('logistics_manager',CO,'/cobalt/sales/plans/'+coPlan.id+'/dispatch/vehicles',{
   plan_version:coPlan.version,truck_no,capacity_tonnes:'30',trailer_no:truck_no+'-TR',driver_name:'Synthetic UI '+truck_no,
   passport_no:truck_no+'-P',transporter:'Synthetic UI Carrier',destination:'Synthetic UI Destination'
  });
  await check('co-awaiting-arrival',()=>coDispatch('UIUX-CO-A-'+unique));
  const coLoadingPlan=async(preparation,suffix)=>{
   const truck='UIUX-CO-P-'+suffix+'-'+unique,v=await coDispatch(truck);
   const a=await request('logistics_field_operator',CO,'/cobalt/sales/arrivals/'+v.id,{dispatch_version:v.version,
    arrived_at:new Date().toISOString(),trailer_one:truck+'-TR',trailer_two:'N/A',driver_name:'Synthetic UI '+truck,passport_no:truck+'-P',
    transporter:'Synthetic UI Carrier',container_no:'',exception_remark:''});
   const q=new URLSearchParams({sales_plan_id:coPlan.id,preparation_id:preparation,arrival_id:a.id});
   const pv=await request('admin',CO,'/cobalt/loading/preview?'+q);
   const options='/cobalt/export-permits/options?'+new URLSearchParams({sales_plan_id:coPlan.id,planned_load_date:day});
   let license=(await request('logistics_manager',CO,options)).items[0];
   if(!license){
    const base='/cobalt/export-permits',number='UIUX-CO-LIC-'+unique;
    const draft=await request('sales_operator',CO,base,{contract_id:coPlan.contract_id,applied_on:day,
     proforma_no:number,quantity:'30',unit_basis:'COBALT_MT',unit:'Co MT',currency:'USD'});
    const action=await request('sales_operator',CO,base+'/'+draft.id+'/actions',{version:draft.version,action:'ISSUE',
     reason:'Synthetic UIUX license',payload:{license_no:number,valid_from:day,valid_until:day}});
    await request('sales_manager',CO,base+'/'+draft.id+'/actions/'+action.id,{decision:'APPROVED',note:'Synthetic UIUX approval'});
    license=(await request('logistics_manager',CO,options)).items.find(item=>item.id===draft.id);
   }
   assert(license,'An issued cobalt permit is required');
   const plan=await request('logistics_manager',CO,'/cobalt/loading/plans',{...Object.fromEntries(q),...pv.versions,
    planned_load_date:day,auto_invoice:true,license_id:license.id});
   return {plan,q};
  };
  await check('co-posted-stock-issue-and-customs',async()=>{
   if((await c.query("SELECT 1 FROM co_load_executions WHERE state='OUTBOUND' LIMIT 1")).rowCount)return;
   const {plan,q}=await coLoadingPlan(f.preparation,'POST');
   const planPath='/cobalt/loading/plans/'+plan.id;
   q.set('plan_id',plan.id);
   const preview=await request('admin',CO,'/cobalt/loading/preview?'+q);
   await request('admin',CO,planPath+'/match',{version:plan.version,preview_hash:preview.preview_hash});
   const {order}=await request('admin',CO,planPath);
   const execution='/cobalt/execution/orders/'+order.id;
   for(const [action,fields] of [
    ['start',{}],['confirm',{confirmation:'ALL_BAGS'}],['approve',{}],
    ['depart',{actual_departure:true,outbound_date:day}],['submit-outbound',{}],['logistics-approve',{}],['production-approve',{}]
   ]){
    const d=await request('admin',CO,execution),version=action==='start'?{order_version:d.order.version}:{version:d.execution.version};
    await request('admin',CO,execution+'/'+action,{...version,...fields,note:'Synthetic UIUX '+action});
   }
   const packing='/cobalt/packing/orders/'+order.id,detail=await request('admin',CO,packing);
   await request('admin',CO,packing+'/generate',{expected_revision:0,source_signature:detail.source_signature,reason:'Synthetic UIUX packing list'});
  });
  await check('co-draft-loading-plan',async()=>{
   if((await c.query("SELECT 1 FROM co_loading_plans WHERE status='DRAFT' LIMIT 1")).rowCount)return;
   const P=require('./preparation-fixture.cjs'),work=await P.approved(request,CO,coPlan.id,P.batch(CO,230));
   const prep=await request('admin',CO,'/cobalt/preparations',{
    preparation_plan_id:work.id,project_id:f.project,warehouse_id:f.warehouse,total_bags:1,planned_location_id:f.location
   });
   const base='/cobalt/preparations/'+prep.id;
   await request('admin',CO,base+'/submit',{version:prep.version});
   let d=await request('admin',CO,base+'/work');
   await request('admin',CO,base+'/work/save',{batch_version:d.work.version,bags:d.bags.map(b=>({
    bag_id:b.bag_id,version:b.version,actual_gross_kg:'650',seal_no:'UIUX-DRAFT-CO-'+unique,sampled:true
   }))});
   d=await request('admin',CO,base+'/work');
   const layout=await request('admin',CO,'/cobalt/stock/layout');
   const location=layout.locations.find(l=>l.id===f.location);
   const place={preparation_id:prep.id,batch_version:d.work.version,selection:'ALL',target_location_id:location.id,
    target_version:location.version,source:'PREPARATION'};
   const preview=await request('admin',CO,'/cobalt/stock/place-preview',place);
   await request('admin',CO,'/cobalt/stock/place',{...place,preview_hash:preview.preview_hash});
   await request('admin',CO,base+'/work/submit',{batch_version:d.work.version});
   d=await request('admin',CO,base+'/work');
   await request('admin',CO,base+'/work/approve',{batch_version:d.work.version});
   await request('admin',CO,base+'/production-approve',{version:(await request('admin',CO,base)).version});
   await coLoadingPlan(prep.id,'DRAFT');
  });
  await check('cu-awaiting-arrival',async()=>{
   const p=(await c.query("SELECT id FROM sales_plans WHERE remark='Synthetic rc2 copper' ORDER BY created_at DESC LIMIT 1")).rows[0];
   const book=new(require('exceljs').Workbook)(),sheet=book.addWorksheet('Dispatch');
   sheet.addRows([['Horse','Trailer','Capacity'],['UIUX-CU-'+unique,'UIUX-CU-TR',30]]);
   const body={file_name:'synthetic-uiux-dispatch.xlsx',file_base64:Buffer.from(await book.xlsx.writeBuffer()).toString('base64')};
   const endpoint='/plans/'+p.id+'/dispatch',preview=await request('admin',CU,endpoint+'/import-preview',body);
   await request('admin',CU,endpoint,{...body,preview_sha256:preview.file_sha256});
  });
  return {prepared,blocked};
 }finally{await app?.close();await c.end();}
}

if(require.main===module)seed().then(result=>{console.log(JSON.stringify(result));if(result.blocked.length)process.exitCode=1;}).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={seed};
