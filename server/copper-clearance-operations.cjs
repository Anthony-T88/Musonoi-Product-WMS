'use strict';

const B=require('./business-common.cjs');
const C=require('./cobalt.cjs');
const BP=require('./customs-bp.cjs');
const T=require('../dist/tonnes.js');
const {BusinessTime}=require('../dist/business-time.js');
const {workspaceTiming}=require('./copper-export-bp-periods.cjs');
const path='/api/v1/customs';
const {frontendRevision}=require('./release.cjs');
const dateKeys=['declared','labDate','ready'];
const steps=['loaded','printed','cgw','royalty','gu','ex1','lg','eSeal'];
const key=value=>String(value??'').trim().toUpperCase();
const has=(object,name)=>Object.hasOwn(object,name);
const present=(value)=>typeof value==='string'&&value.trim();
const identity=(order,lot)=>order+'/'+key(lot);
const bpLots=row=>String(row.batch).split(' / ').map(key);
const weight=value=>present(value)?T.fixed(T.scaled(value,4),4):null;
function releaseFields(vehicle,lotWeights){
 return {driver:present(vehicle.driver)||null,passport:present(vehicle.passport)||null,
  net_mt:weight(lotWeights.net_mt),gross_mt:weight(lotWeights.gross_mt)};
}
const changed=()=>B.error(409,'备货批次、BP 版本或清关记录已变化，请重新查询');
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function object(value,allowed,label){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(name=>!allowed.includes(name)))throw B.error(400,label);
 return value;
}

async function details(c,req,doc){
 const {rows}=await c.query(`SELECT l.id loading_id,upper(btrim(a.lot_no)) lot_key,a.lot_no lot,
  (l.loaded_at AT TIME ZONE 'Africa/Lubumbashi')::date::text loaded_on,
  coalesce(max(si.invoice_no),max(si.source_invoice_no),max(plan.invoice_no)) invoice,
  gate.state gate_state,claim.document_id claimed_bp,
  CASE WHEN bool_and(i.original_weight IS NOT NULL) THEN sum(i.original_weight)::text END net_mt,
  CASE WHEN bool_and(coalesce(ai.gross_weight,b.gross_weight) IS NOT NULL)
   THEN sum(coalesce(ai.gross_weight,b.gross_weight))::text END gross_mt
 FROM loading_orders l JOIN loading_items i ON i.loading_id=l.id AND NOT i.plan_removed
 JOIN reservations res ON res.id=i.reservation_id JOIN allocations a ON a.id=res.allocation_id
 JOIN bundles b ON b.id=i.bundle_id LEFT JOIN allocation_items ai ON ai.allocation_id=a.id AND ai.bundle_id=b.id
 LEFT JOIN sales_invoice_shipments si ON si.product_code='CU_CATHODE' AND si.loading_id=l.id AND si.batch_id=a.id
 LEFT JOIN loading_plan_matches m ON m.loading_id=l.id LEFT JOIN loading_plan_documents plan ON plan.id=m.document_id
 LEFT JOIN gate_permits gate ON gate.cu_loading_id=l.id
 LEFT JOIN customs_bp_batch_claims claim ON claim.product_code='CU_CATHODE'
  AND claim.project_id=l.project_id AND claim.batch_no=upper(btrim(a.lot_no))
 WHERE l.id=ANY($1::uuid[]) AND a.lot_no IS NOT NULL
 GROUP BY l.id,a.id,gate.state,claim.document_id`,[doc.source_ids]);
 const {rows:stored}=await c.query('SELECT * FROM copper_clearance_progress WHERE loading_id=ANY($1::uuid[])',[doc.source_ids]);
 const {rows:issued}=await c.query('SELECT loading_id,lot_key,document_id FROM copper_release_document_lots WHERE loading_id=ANY($1::uuid[])',[doc.source_ids]);
 const {rows:imported}=await c.query(`SELECT lot_no,invoice_no,ready_on::text FROM copper_export_ready_dates
 WHERE project_id=$1 AND lot_no=ANY($2::text[]) AND ready_on IS NOT NULL`,[doc.project_id,rows.map(row=>row.lot_key)]);
 const byId=new Map(stored.map(row=>[identity(row.loading_id,row.lot_key),row]));
 const releases=new Map(issued.map(row=>[identity(row.loading_id,row.lot_key),row.document_id]));
 const originals=new Map(imported.map(row=>[JSON.stringify([row.lot_no,row.invoice_no]),row.ready_on]));
 const snapshot=new Map(doc.snapshot.rows.map(row=>[row.order_id,row]));
 const result=[];
 for(const source of rows){
  const old=snapshot.get(source.loading_id);
  if(!old||!bpLots(old).includes(source.lot_key))continue;
  const id=identity(source.loading_id,source.lot_key),record=byId.get(id);
  const fields=record?.dates||{};
  const defaultReady=originals.get(JSON.stringify([source.lot_key,key(source.invoice)]))||null;
  result.push({id,loading_id:source.loading_id,lot_key:source.lot_key,lot:source.lot,invoice:source.invoice,loaded_on:source.loaded_on,
   truck:old.truck,packing:old.packing_list_no,bp:doc.document_no,version:record?.version||0,
   release_fields:releaseFields(old,bpLots(old).length===1?old:source),
   dates:{declared:fields.declared||null,labDate:fields.labDate||null,ready:has(fields,'ready')?fields.ready:defaultReady},
   steps:{loaded:true,...record?.steps},release_id:releases.get(id)||null,exited:source.gate_state==='EXITED',
   canonical:source.claimed_bp===doc.id,
   updated_at:record?.updated_at||null,stored_dates:fields});
 }
 return result.sort((a,b)=>a.lot.localeCompare(b.lot,undefined,{numeric:true})||a.id.localeCompare(b.id));
}

async function workspace(c,req,includeReleaseFields=false){
 const data=await BP.list(c,{...req,query:{batch_no:req.query.lot,document_no:req.query.bp,
  customer_id:req.query.customer_id,document_page:req.query.page}});
 const groups=[],today=BusinessTime.today();
 for(const entry of data.documents){
  const doc=await BP.archived(c,req,null,entry.id);
  const items=await details(c,req,doc);
  const expectedLots=doc.snapshot.rows.reduce((sum,row)=>sum+bpLots(row).length,0);
  groups.push({id:doc.id,bp:doc.document_no,customer:entry.customer,customer_id:doc.customer_id,project_id:doc.project_id,
   revision:doc.revision,source_pending:entry.source_pending||items.some(item=>!item.canonical),
   ...(!includeReleaseFields?{timing:items.length===expectedLots?workspaceTiming(items,today):null}:{}),
   items:items.map(({stored_dates,release_fields,loaded_on,...item})=>includeReleaseFields?{...item,...release_fields}:item)});
 }
 return {groups,customers:data.customer_options,total:data.document_total,page:data.document_page,page_size:data.document_page_size};
}

function selections(value){
 if(!Array.isArray(value)||!value.length||value.length>200)throw B.error(400,'请选择批次');
 const seen=new Set();
 return value.map(item=>{
  object(item,['id','version'],'批次资料无效');
  if(typeof item.id!=='string'||item.id.length>200||seen.has(item.id)||!Number.isSafeInteger(item.version)||item.version<0)throw B.error(400,'批次资料无效');
  seen.add(item.id);
  return item;
 });
}

async function loadSelection(c,req,id,revision,items){
 const doc=await BP.archived(c,req,null,id);
 if(doc.revision!==B.version(revision))throw changed();
 await BP.lockSources(c,req,doc.source_ids,doc);
 if(await BP.sourcePending(c,req,doc))throw changed();
 if(!await BP.clearanceEligible(c,req,doc.source_ids))throw changed();
 const available=new Map((await details(c,req,doc)).map(item=>[item.id,item]));
 const selected=selections(items).map(item=>{
  const row=available.get(item.id);
  if(!row||!row.canonical||row.version!==item.version)throw changed();
  return row;
 });
 return {doc,selected};
}

async function update(c,req){
 const body=object(req.body,['revision','items','all','dates','steps'],'录入资料无效');
 const dates=object(body.dates||{},dateKeys,'日期字段无效');
 const progress=object(body.steps||{},steps,'清关步骤无效');
 if(body.all!==undefined&&typeof body.all!=='boolean')throw B.error(400,'录入范围无效');
 if(!Object.keys(dates).length&&!Object.keys(progress).length)throw B.error(400,'请填写日期或选择清关步骤');
 for(const value of Object.values(dates))if(value!==null)B.date(value);
 if(Object.values(progress).some(value=>typeof value!=='boolean'))throw B.error(400,'清关步骤无效');
 const id=B.uuid(req.params.id);
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['customs-bp-edit/'+id]);
 const {doc,selected}=await loadSelection(c,req,id,body.revision,body.items);
 if(body.all&&(await details(c,req,doc)).length!==selected.length)throw changed();
 for(const row of selected){
  const result=await c.query(`INSERT INTO copper_clearance_progress AS p(loading_id,lot_key,dates,steps,updated_by)
   VALUES($1,$2,$3,$4,$5) ON CONFLICT(loading_id,lot_key) DO UPDATE SET
   dates=p.dates||excluded.dates,steps=p.steps||excluded.steps,version=p.version+1,updated_by=excluded.updated_by,updated_at=clock_timestamp()
   WHERE p.version=$6 RETURNING version`,[row.loading_id,row.lot_key,dates,progress,req.user.id,row.version]);
  if(!result.rowCount)throw changed();
 }
 await B.audit(c,req,'copper_clearance_progress_updated','customs_bp_documents',doc.id,
  {lots:selected.map(row=>({lot:row.lot,dates:row.dates,steps:row.steps,version:row.version}))},
  {bp:doc.document_no,dates,steps:progress,lots:selected.map(row=>row.lot)});
 return {updated:selected.length};
}

async function release(c,req){
 const body=object(req.body,['groups'],'放车单资料无效');
 if(!Array.isArray(body.groups)||!body.groups.length||body.groups.length>20)throw B.error(400,'请选择放车批次');
 const groups=body.groups.map(group=>{
  object(group,['id','revision','items'],'BP 资料无效');
  return {...group,id:B.uuid(group.id),items:selections(group.items)};
 }).sort((a,b)=>a.id.localeCompare(b.id));
 if(new Set(groups.map(group=>group.id)).size!==groups.length||groups.reduce((n,g)=>n+g.items.length,0)>200)throw B.error(400,'批次选择无效');
 for(const group of groups)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['customs-bp-edit/'+group.id]);
 const batches=[];
 for(const group of groups)batches.push(await loadSelection(c,req,group.id,group.revision,group.items));
 const {project_id,customer_id,snapshot:bp}=batches[0].doc;
 if(batches.some(({doc})=>doc.project_id!==project_id||doc.customer_id!==customer_id))throw B.error(409,'请选择同一项目和买方的批次');
 const selected=batches.flatMap(entry=>entry.selected);
 if(new Set(selected.map(row=>row.id)).size!==selected.length||selected.some(row=>!row.dates.ready||row.release_id||row.exited))
  throw B.error(409,'只能选择文件已备妥、尚未生成放车单且未出厂的批次');
 // Serialize with actual gate confirmation for any existing gate permit.
 const ids=[...new Set(selected.map(row=>row.loading_id))].sort();
 await c.query('SELECT id FROM gate_permits WHERE cu_loading_id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[ids]);
 if((await c.query("SELECT 1 FROM gate_permits WHERE cu_loading_id=ANY($1::uuid[]) AND state='EXITED'",[ids])).rowCount)throw changed();
 const source_context=[...new Map(batches.flatMap(({doc})=>doc.source_context.map(value=>[JSON.stringify(value),value]))).values()];
 const snapshot={customer:bp.header.customer,rows:selected.map(row=>({
  lot:row.lot,bp:row.bp,truck:row.truck,packing:row.packing,invoice:row.invoice,ready:row.dates.ready,...row.release_fields
 }))};
 const {rows:[document]}=await c.query(`INSERT INTO copper_release_documents(project_id,customer_id,source_context,snapshot,created_by)
  VALUES($1,$2,$3,$4,$5) RETURNING id,document_no,created_at`,[project_id,customer_id,JSON.stringify(source_context),snapshot,req.user.id]);
 for(const row of selected)await c.query('INSERT INTO copper_release_document_lots(document_id,loading_id,lot_key) VALUES($1,$2,$3)',[document.id,row.loading_id,row.lot_key]);
 for(const {doc,selected} of batches)await B.audit(c,req,'copper_release_document_issued','customs_bp_documents',doc.id,null,
  {release_id:document.id,document_no:document.document_no,lots:selected.map(row=>row.lot)});
 return document;
}

async function archive(c,req,id){
 const page=id?1:Number(req.query.page||1),size=25;
 if(!Number.isSafeInteger(page)||page<1||page>100000)throw B.error(400,'分页无效');
 const scope=BP.clearanceScope('d.source_context');
 const {rows}=await c.query(`SELECT d.id,d.document_no,d.created_at,d.snapshot
 FROM copper_release_documents d WHERE ${scope} AND ($2::uuid IS NULL OR d.id=$2)
 ORDER BY d.created_at DESC,d.id LIMIT $3 OFFSET $4`,[req.user.id,id||null,size,(page-1)*size]);
 if(id){
  if(!rows.length)throw B.error(404,'放车单不存在或不在授权范围');
  return rows[0];
 }
 const {rows:[{total}]}=await c.query('SELECT count(*)::int total FROM copper_release_documents d WHERE '+scope,[req.user.id]);
 return {rows,page,page_size:size,total};
}

async function releasePrintDocument(c,req,id){
 const doc=await archive(c,req,id);
 const missing=doc.snapshot.rows.filter(row=>!has(row,'driver'));
 if(!missing.length)return doc;

 // Old releases contain the exact load/lot association and the printed BP reference.
 // Use the newest BP snapshot that existed when the release was issued, within the reader's scope.
 const {rows}=await c.query(`SELECT d.document_no,as_of.snapshot
  FROM copper_release_documents issued
  JOIN customs_bp_documents d ON d.product_code='CU_CATHODE' AND d.created_at<=issued.created_at
   AND d.source_context->0->>'project_id'=issued.project_id::text
   AND d.source_context->0->>'customer_id'=issued.customer_id::text
  LEFT JOIN LATERAL (
   SELECT v.snapshot FROM customs_bp_revisions v
   WHERE v.document_id=d.id AND v.created_at<=issued.created_at
   ORDER BY v.revision DESC LIMIT 1
  ) revision ON true
  CROSS JOIN LATERAL (SELECT coalesce(revision.snapshot,d.snapshot) snapshot) as_of
  WHERE issued.id=$2 AND coalesce(nullif(as_of.snapshot->>'number',''),d.document_no)=ANY($3::text[])
   AND ${BP.clearanceScope("coalesce(as_of.snapshot->'source_context',d.source_context)")}`,
 [req.user.id,id,missing.map(row=>row.bp)]);
 const {rows:issuedLots}=await c.query('SELECT loading_id,lot_key FROM copper_release_document_lots WHERE document_id=$1',[id]);
 const identities=new Set(issuedLots.map(row=>identity(row.loading_id,row.lot_key)));
 const archivedRows=rows.flatMap(({snapshot,document_no})=>snapshot.rows.map(row=>({bp:snapshot.number||document_no,row})));
 return {...doc,snapshot:{...doc.snapshot,rows:doc.snapshot.rows.map(item=>{
  if(has(item,'driver'))return item;
  const lot=key(item.lot);
  const matches=archivedRows.filter(({bp,row})=>bp===item.bp&&key(row.truck)===key(item.truck)&&
   key(row.packing_list_no)===key(item.packing)&&identities.has(identity(row.order_id,lot))&&bpLots(row).includes(lot));
  if(matches.length!==1)return item;
  const vehicle=matches[0].row;
  return {...item,...releaseFields(vehicle,bpLots(vehicle).length===1?vehicle:{})};
 })}};
}

function print(doc){
 const columns=[['lot','批次号','Lot No.'],['bp','BP 号','BP No.'],['truck','车牌号','Truck Plate'],
  ['driver','司机姓名','Driver Name'],['passport','司机护照号','Driver Passport No.'],
  ['net_mt','净重（吨）','Net Weight (MT)'],['gross_mt','毛重（吨）','Gross Weight (MT)'],['invoice','商业发票号','Commercial Invoice No.']];
 const header=columns.map(([,zh,en])=>'<th scope="col">'+zh+'<br>'+en+'</th>').join('');
 const rows=doc.snapshot.rows.map(item=>'<tr>'+columns.map(([name])=>'<td>'+esc(present(item[name])||'—')+'</td>').join('')+'</tr>').join('');
 const signature=(zh,en)=>'<section><strong>'+zh+' / '+en+'</strong><p>姓名 / Name ____________________</p>'+
  '<p>签字 / Signature ____________________</p><p>日期时间 / Date &amp; Time ____________________</p></section>';
 return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>'+esc(doc.document_no)+' · 放车单</title><link rel="stylesheet" href="/customs-clearance.css?rev='+frontendRevision+'"></head><body class="clearance-print">'+
  '<div class="clearance-print-controls"><label for="clearance-print-direction">打印方向 / Orientation</label>'+
  '<select id="clearance-print-direction"><option value="landscape">横向 / Landscape</option>'+
  '<option value="portrait">纵向 / Portrait</option></select><button type="button" id="clearance-print">打印 / Print</button></div>'+
  '<main><header><img src="/assets/metorex-ruashi-logo.png" alt="Metorex · Ruashi Mining" width="265" height="244"><div>穆松尼项目 / Musonoi Project'+
  '<h1>放车单 · 清关文件交接确认</h1><strong>Vehicle Release &amp; Clearance Document Handover</strong></div></header>'+
  '<p><strong>放车单号 / Reference</strong> '+esc(doc.document_no)+'　 <strong>买方 / Buyer</strong> '+esc(doc.snapshot.customer)+'</p>'+
  '<table><colgroup>'+columns.map(()=>'<col>').join('')+'</colgroup><thead><tr>'+header+'</tr></thead><tbody>'+rows+'</tbody></table>'+
  '<div class="clearance-handover-confirmation"><p>本人确认已接收上述批次的清关文件，供所列车辆押运使用。</p>'+
  '<p lang="en">I acknowledge receipt of the clearance documents for the lots and vehicles listed above.</p>'+
  '<div class="clearance-signatures">'+signature('文件移交人','Handed over by')+signature('买方押车人','Buyer’s Escort')+'</div>'+
  '</div></main><script src="/customs-clearance.js?rev='+frontendRevision+'" defer></script></body></html>';
}

function register({app,pool,permitted,csrf}){
 const clearance=permitted('customs:clearance-files');
 const releaseFiles=permitted('customs:release-files');
 const read=(req,work)=>C.readTransaction(pool,work);
 app.get(path+'/clearance-files',{preHandler:clearance},req=>read(req,c=>workspace(c,req)));
 app.get(path+'/release-files/candidates',{preHandler:releaseFiles},req=>read(req,c=>workspace(c,req,true)));
 app.post(path+'/clearance-files/:id',{preHandler:[clearance,csrf]},req=>B.mutate(pool,req,c=>update(c,req)));
 app.get(path+'/release-files',{preHandler:releaseFiles},req=>read(req,async c=>{
  const {rows,...paging}=await archive(c,req);
  return {...paging,items:rows.map(row=>({
   id:row.id,document_no:row.document_no,customer:row.snapshot.customer,
   bp_numbers:[...new Set(row.snapshot.rows.map(item=>present(item.bp)).filter(Boolean))],count:row.snapshot.rows.length,created_at:row.created_at
  }))};
 }));
 app.post(path+'/release-files',{preHandler:[releaseFiles,csrf]},req=>B.mutate(pool,req,c=>release(c,req)));
 app.get(path+'/release-files/:id/print',{preHandler:releaseFiles},async(req,reply)=>{
  const document=await read(req,c=>releasePrintDocument(c,req,B.uuid(req.params.id)));
  return reply.type('text/html; charset=utf-8').send(print(document));
 });
 app.get(path+'/clearance-files/operations/status',async req=>{
  const {key,method,path:route}=req.query;
  if(method!=='POST'||typeof route!=='string'||!/^\/customs\/(?:clearance-files\/[0-9a-f-]{36}|release-files)$/i.test(route)||
   typeof key!=='string'||!/^[-a-zA-Z0-9_]{8,128}$/.test(key))throw B.error(400,'操作查询参数无效');
  await (route==='/customs/release-files'?releaseFiles:clearance)(req);
  const result=await read(req,c=>c.query('SELECT 1 FROM idempotency_requests WHERE actor_id=$1 AND route=$2 AND key=$3',
   [req.user.id,method+' /api/v1'+route,key]));
  return {committed:!!result.rowCount};
 });
}

module.exports={register,steps};
