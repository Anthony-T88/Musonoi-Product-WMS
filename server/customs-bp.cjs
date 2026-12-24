'use strict';

const B=require('./business-common.cjs'),C=require('./cobalt.cjs'),S=require('./export-shipping.cjs');
const crypto=require('node:crypto'),T=require('../dist/tonnes.js');
const E=require('./customs-bp-print.cjs'),Agencies=require('./customs-bp-agencies.cjs'),Templates=require('./customs-bp-templates.cjs');
const Excel=require('./customs-bp-excel.cjs');
const CO='CO_HYDROXIDE';
const cuUrl='/api/v1/customs/bp',coUrl='/api/v1/cobalt/customs/bp';
const allowed=(path,method)=>method==='GET'&&(/^\/api\/v1\/cobalt\/customs\/packing-list(?:\/[0-9a-f-]{36}\/revisions)?$/i.test(path)||
 /^\/api\/v1\/cobalt\/customs\/bp(?:\/operations\/status|\/agencies|\/template|\/[0-9a-f-]{36}(?:\/(?:print|batches|excel))?)?$/i.test(path))||
 method==='POST'&&/^\/api\/v1\/cobalt\/customs\/bp(?:\/(?:agencies|template|preview|print\/preview|[0-9a-f-]{36}\/(?:print\/preview|sync)))?$/i.test(path)||
 method==='PATCH'&&/^\/api\/v1\/cobalt\/customs\/bp\/(?:agencies\/)?[0-9a-f-]{36}$/i.test(path)||
 method==='DELETE'&&/^\/api\/v1\/cobalt\/customs\/bp\/agencies\/[0-9a-f-]{36}$/i.test(path);
const clearanceScope=context=>`NOT EXISTS(SELECT 1 FROM jsonb_array_elements(${context}) f WHERE NOT EXISTS(
 SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=(f->>'project_id')::uuid
 AND(s.customer_id IS NULL OR s.customer_id=(f->>'customer_id')::uuid)
 AND(s.warehouse_id IS NULL OR s.warehouse_id=(f->>'warehouse_id')::uuid)))`;
const contractScope=alias=>`EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=${alias}.project_id
 AND (s.customer_id IS NULL OR s.customer_id=${alias}.customer_id) AND (s.warehouse_id IS NULL OR s.warehouse_id=${alias}.warehouse_id))`;
const coBatch="COALESCE(NULLIF(l.plan_snapshot->>'preparation_batch_no',''),p.preparation_batch_no)";
const approvedTransport=co=>`wms_outbound_transport(l.id,${co})`;
const coTransport=(field,original=field)=>`coalesce(${approvedTransport(true)}->>'${field}',l.transport_snapshot->>'${original}')`;
const cuTransport=field=>`coalesce(${approvedTransport(false)}->>'${field}',nullif(a.${field},''),t.fields->>'${field}')`;
const coFrom=`FROM co_loading_orders l JOIN co_loading_plans d ON d.id=l.plan_id
 JOIN co_sales_plans sp ON sp.id=l.sales_plan_id JOIN co_customer_profiles c ON c.id=sp.customer_id
 JOIN co_preparations p ON p.id=l.preparation_id JOIN co_load_executions e ON e.order_id=l.id
 WHERE l.status<>'CANCELLED' AND e.logistics_by IS NOT NULL AND e.logistics_at IS NOT NULL
 AND e.state IN('LOGISTICS_APPROVED','OUTBOUND') AND ${contractScope('sp')}`;
const coSql=`SELECT l.id,l.code,l.version,d.version plan_version,e.version execution_version,sp.project_id,sp.warehouse_id,
 sp.customer_id,c.name customer,${coBatch} batch,ARRAY[upper(btrim(${coBatch}))] batch_nos,
 coalesce((e.confirmed_at AT TIME ZONE 'Africa/Lubumbashi')::date,d.planned_load_date)::text loading_date,e.logistics_at approved_at,e.state,
 COALESCE(NULLIF(d.transporter,''),l.transport_snapshot->>'transporter') transporter,
 ${coTransport('vehicle_no','truck_no')} truck,${coTransport('trailer_one')} trailer_one,${coTransport('trailer_two')} trailer_two,
 ${coTransport('container_no')} container,${coTransport('driver_name')} driver,${coTransport('passport_no')} passport,
 d.export_license_no license,l.bag_count quantity,
 coalesce((SELECT k.document_no FROM co_packing_documents k WHERE k.order_id=l.id),d.packing_list_no) packing_list_no,
 round(l.actual_net_kg/1000,6)::text net_mt,round(l.actual_gross_kg/1000,6)::text gross_mt,
 to_jsonb(ARRAY[sp.warehouse_id]) warehouses ${coFrom}`;
const cuTruck='vehicle.vehicle_no';
const cuFrom=(withDetails,scoped=true)=>`FROM loading_orders l JOIN copper_customers c ON c.id=l.customer_id
 JOIN copper_loading_vehicle vehicle ON vehicle.loading_id=l.id
 LEFT JOIN loading_plan_matches m ON m.loading_id=l.id LEFT JOIN loading_plan_documents d ON d.id=m.document_id
 LEFT JOIN export_transport t ON t.loading_id=l.id
 ${withDetails?'LEFT JOIN vehicle_arrivals a ON a.id=d.arrival_id':''}
 CROSS JOIN LATERAL (
  SELECT string_agg(DISTINCT lot.lot_no,' / ' ORDER BY lot.lot_no) batch,count(*)::int quantity,
   array_agg(DISTINCT upper(btrim(lot.lot_no)) ORDER BY upper(btrim(lot.lot_no))) batch_nos,
   CASE WHEN bool_and(i.original_weight IS NOT NULL) THEN sum(i.original_weight)::text END net_mt
   ${withDetails?`,CASE WHEN bool_and(coalesce(ai.gross_weight,b.gross_weight) IS NOT NULL) THEN sum(coalesce(ai.gross_weight,b.gross_weight))::text END gross_mt,
   array_agg(DISTINCT loc.warehouse_id ORDER BY loc.warehouse_id) warehouses`:''}
  FROM loading_items i JOIN reservations r ON r.id=i.reservation_id JOIN allocations lot ON lot.id=r.allocation_id
  ${withDetails?`JOIN bundles b ON b.id=i.bundle_id JOIN locations loc ON loc.id=i.original_location_id
  LEFT JOIN allocation_items ai ON ai.allocation_id=lot.id AND ai.bundle_id=b.id`:''}
  WHERE i.loading_id=l.id AND NOT i.plan_removed
 ) x
 WHERE l.logistics_review_by IS NOT NULL AND l.logistics_review_at IS NOT NULL
 AND x.quantity>0 AND (l.workflow_state='OUTBOUND' AND (${S.posted}) OR l.workflow_state='DEPARTED_PENDING' AND l.status NOT IN('CANCELLED','REVERSED'))
 AND NOT EXISTS(SELECT 1 FROM outbound_corrections cr WHERE cr.loading_id=l.id
  AND (cr.status IN('REQUESTED','AUTHORIZED','RETURN_VERIFIED') OR cr.kind='RETURN_OUTBOUND' AND cr.status='APPLIED'))${scoped?' AND '+S.scope:''}`;
const cuSql=(scoped=true)=>`SELECT l.id,l.code,l.version,d.version plan_version,NULL::integer execution_version,l.project_id,l.customer_id,
 c.name customer,x.batch,x.batch_nos,coalesce((l.loaded_at AT TIME ZONE 'Africa/Lubumbashi')::date,d.planned_load_date)::text loading_date,
 l.logistics_review_at approved_at,l.workflow_state state,
 coalesce(nullif(d.transporter,''),nullif(t.fields->>'forwarder',''),l.carrier) transporter,
 ${cuTruck} truck,
 ${cuTransport('trailer_one')} trailer_one,${cuTransport('trailer_two')} trailer_two,
 ${cuTransport('container_no')} container,${cuTransport('driver_name')} driver,${cuTransport('passport_no')} passport,
 coalesce((SELECT k.document_no FROM packing_list_documents k WHERE k.loading_id=l.id),d.packing_list_no) packing_list_no,
 coalesce(nullif(d.export_license_no,''),t.fields->>'eb_license') license,
 x.quantity,x.net_mt,x.gross_mt,to_jsonb(x.warehouses) warehouses ${cuFrom(true,scoped)}`;
const coList=`SELECT l.id,l.code,sp.project_id,sp.customer_id,c.name customer,${coBatch} batch,ARRAY[upper(btrim(${coBatch}))] batch_nos,
 ${coTransport('vehicle_no','truck_no')} truck,e.logistics_at approved_at,round(l.actual_net_kg/1000,6)::text net_mt ${coFrom}`;
const cuList=`SELECT l.id,l.code,l.project_id,l.customer_id,c.name customer,x.batch,x.batch_nos,${cuTruck} truck,l.logistics_review_at approved_at,x.net_mt ${cuFrom(false)}`;
const claimed=(alias,product,except='NULL')=>`(EXISTS(SELECT 1 FROM customs_bp_batch_claims c WHERE c.product_code=${product}
 AND c.project_id=${alias}.project_id AND c.batch_no=ANY(${alias}.batch_nos) AND c.document_id IS DISTINCT FROM ${except}::uuid)
 OR EXISTS(SELECT 1 FROM customs_bp_documents b WHERE b.product_code=${product} AND b.id IS DISTINCT FROM ${except}::uuid
 AND coalesce(b.current_source_ids,b.source_ids) @> ARRAY[${alias}.id]))`;
const rowFields={batch:160,truck:80,trailer_one:80,trailer_two:80,container:80,transporter:160,driver:160,passport:80,quantity:8,net_mt:32,gross_mt:32,packing_list_no:160,loading_date:10};
const editableHeader={mode:60,border:120,signature_date:10};
const choices={modes:['ROAD','RAILWAY'],borders:['Kasumbalesa','Sakania','Mokambo']};
const hash=rows=>crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const scopeFor=rows=>[...new Map(rows.flatMap(row=>row.warehouses.map(warehouse_id=>{
 const scope={project_id:row.project_id,customer_id:row.customer_id,warehouse_id};
 return [JSON.stringify(scope),scope];
}))).values()];
const coords=co=>co?coSql:cuSql();
const join=(rows,key)=>[...new Set(rows.map(row=>row[key]).filter(Boolean))].sort().join(' / ');
const date=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const retiredCopperSource=alias=>`(${alias}.status IN('CANCELLED','REVERSED') OR ${require('./copper-returns.cjs').applied(alias+'.id')})`;
const pendingCopperSources=ids=>`EXISTS(SELECT 1 FROM loading_orders retired WHERE retired.id=ANY(${ids}) AND ${retiredCopperSource('retired')})`;
// Only fields changed by an approved request may supersede a BP snapshot.
const transportEdits=(snapshot,co)=>`SELECT row_no,field,value FROM (
 SELECT DISTINCT ON (rows.row_no,keys.field) rows.row_no,rows.row,keys.bp_field field,
  q.corrected_transport->>keys.field value
 FROM jsonb_array_elements(${snapshot}->'rows') WITH ORDINALITY AS rows(row,row_no)
 JOIN outbound_transport_corrections q
  ON q.${co?'cobalt_order_id':'copper_order_id'}=nullif(rows.row->>'order_id','')::uuid AND q.state='APPROVED'
 CROSS JOIN (VALUES('vehicle_no','truck'),('trailer_one','trailer_one'),('trailer_two','trailer_two'),
  ('container_no','container'),('driver_name','driver'),('passport_no','passport')) keys(field,bp_field)
 WHERE q.corrected_transport->>keys.field IS DISTINCT FROM q.original_transport->>keys.field
 ORDER BY rows.row_no,keys.field,q.production_at DESC,q.id DESC
) edits WHERE coalesce(edits.row->>field,'') IS DISTINCT FROM value`;
const pendingTransport=(snapshot,co)=>`EXISTS(${transportEdits(snapshot,co)})`;

function text(value,max){
 if(typeof value!=='string'||value.length>max||/[\x00-\x1f]/.test(value))throw B.error(400,'BP_INVALID_FIELD');
 return value.trim();
}
function keys(obj,shape){
 if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!Object.hasOwn(shape,k)))throw B.error(400,'BP_INVALID_FIELD');
}
function fieldMap(data,shape){
 keys(data,shape);
 return Object.fromEntries(Object.entries(shape).map(([k,max])=>[k,text(String(data[k]??''),max)]));
}
function totals(rows,required=false){
 const weight=(row,field)=>{
  const v=row[field];if(!v&&!required)return null;
  if(!/^\d{1,9}(?:\.\d{1,6})?$/.test(v)||T.scaled(v,6)<=0n)throw B.error(400,'BP_INVALID_WEIGHT');
  return T.scaled(v,6);
 };
 let quantity=0,gross=0n,net=0n,complete=true;
 for(const row of rows){
  if(!/^[1-9]\d{0,7}$/.test(row.quantity))throw B.error(400,'BP_INVALID_QUANTITY');
  quantity+=Number(row.quantity);
  const w=weight(row,'gross_mt'),n=weight(row,'net_mt');
  if(w==null||n==null){complete=false;continue;}
  if(n>w)throw B.error(400,'BP_INVALID_WEIGHT');
  gross+=w;net+=n;
 }
 return {quantity,gross_mt:complete?T.fixed(gross,6):null,net_mt:complete?T.fixed(net,6):null};
}
function sourceHeader(header,co){
 return {customer:header.customer||'',license:header.license||'',
  product:co?'HYDROXYDE DE COBALT':'CATHODE DE CUIVRE',
  loading_date:String(header.loading_date||'').split(' / ').filter(value=>/^\d{4}-\d{2}-\d{2}$/.test(value)).sort().at(-1)||''};
}
async function list(c,req){
 const co=req.productCode===CO,q=req.query||{};
 const page=Number(q.page||1),documentPage=Number(q.document_page||1);
 const size=Number(q.page_size||10),documentSize=Number(q.document_page_size||10);
 if(![page,documentPage].every(n=>Number.isInteger(n)&&n>=1&&n<=100000)||
  ![size,documentSize].every(n=>[10,25,50,100].includes(n)))throw B.error(400,'BP_INVALID_FIELD');
 const doc=q.document_id?await archived(c,req,null,q.document_id):null;
 const customer=doc?.customer_id||(q.customer_id?B.uuid(q.customer_id):null),generatedDate=q.generated_date?B.date(q.generated_date):null;
 const batch=text(q.batch_no||'',160),documentNo=text(q.document_no||'',80),legacy=text(q.search||'',160);
 const {rows:[result]}=await c.query(`WITH eligible AS MATERIALIZED (
  ${co?coList:cuList}
 ), grouped AS MATERIALIZED (
  SELECT COALESCE(NULLIF(batch,''),id::text) batch_key,customer_id,max(batch) batch,max(customer) customer,
   string_agg(DISTINCT truck,' / ' ORDER BY truck) truck,max(approved_at) approved_at,array_agg(id ORDER BY id) source_ids,
   CASE WHEN count(*)=count(net_mt) THEN sum(net_mt::numeric)::text END net_mt
  FROM eligible WHERE NOT ${claimed('eligible','$2','$12')} AND ($3::uuid IS NULL OR customer_id=$3)
    AND ($13::uuid IS NULL OR project_id=$13) AND ($4='' OR strpos(lower(batch),lower($4))>0)
  GROUP BY batch_key,customer_id HAVING bool_or($7='' OR strpos(lower(concat_ws(' ',batch,code,customer,truck)),lower($7))>0)
 ), visible AS MATERIALIZED (
  SELECT d.id,coalesce(nullif(r.snapshot->>'number',''),d.document_no) document_no,d.created_at,
   coalesce(r.snapshot->'source_context',d.source_context) source_context,coalesce(r.snapshot,d.snapshot) snapshot,
   coalesce(d.current_source_ids,d.source_ids) source_ids,
   cardinality(coalesce(d.current_source_ids,d.source_ids)) vehicle_count,coalesce(r.revision,1) revision
  FROM customs_bp_documents d LEFT JOIN LATERAL (SELECT revision,snapshot FROM customs_bp_revisions
   WHERE document_id=d.id ORDER BY revision DESC LIMIT 1) r ON true
  WHERE d.product_code=$2 AND ${clearanceScope("coalesce(r.snapshot->'source_context',d.source_context)")}
 ), matching AS MATERIALIZED (
  SELECT d.* FROM visible d
  WHERE ($3 IS NULL OR d.source_context @> jsonb_build_array(jsonb_build_object('customer_id',$3::text)))
   AND ($5='' OR strpos(lower(d.document_no),lower($5))>0)
   AND ($6::date IS NULL OR (d.created_at AT TIME ZONE 'Africa/Lubumbashi')::date=$6)
   AND ($4='' OR EXISTS(SELECT 1 FROM jsonb_array_elements(d.snapshot->'rows'||coalesce(d.snapshot->'original'->'rows','[]')) r
    WHERE strpos(lower(r->>'batch'),lower($4))>0))
 ), bp_page AS (
  SELECT * FROM matching ORDER BY created_at DESC,id LIMIT $10 OFFSET $11
 ), customers AS (
  SELECT customer_id id,customer name FROM eligible
  UNION
  SELECT p.id,p.name FROM visible d CROSS JOIN LATERAL jsonb_array_elements(d.source_context) s
  JOIN ${co?'co_customer_profiles':'copper_customers'} p ON p.id=(s->>'customer_id')::uuid
 ) SELECT (SELECT count(*)::int FROM grouped) total,
  (SELECT count(*)::int FROM matching) document_total,
  coalesce((SELECT jsonb_agg(f ORDER BY approved_at DESC,batch_key,customer_id)
   FROM (SELECT * FROM grouped ORDER BY approved_at DESC,batch_key,customer_id LIMIT $8 OFFSET $9) f),'[]') items,
  coalesce((SELECT jsonb_agg(f ORDER BY created_at DESC,id) FROM (
   SELECT id,document_no,created_at,vehicle_count,revision,
    (${co?'false':pendingCopperSources('source_ids')} OR ${pendingTransport('snapshot',co)}) source_pending,snapshot->'header'->>'customer' customer,
    snapshot->'total'->>'net_mt' net_mt,snapshot->'total'->>'gross_mt' gross_mt FROM bp_page) f),'[]') documents,
  coalesce((SELECT jsonb_agg(customers ORDER BY name,id) FROM customers),'[]') customer_options`,
 [req.user.id,req.productCode,customer,batch,documentNo,generatedDate,legacy,size,(page-1)*size,documentSize,(documentPage-1)*documentSize,
  doc?.id||null,doc?.project_id||null]);
 return {...result,page,page_size:size,document_page:documentPage,document_page_size:documentSize};
}
function selection(body){
 if(!Array.isArray(body?.ids)||body.ids.length<1||body.ids.length>200)throw B.error(400,'BP_SELECTION_REQUIRED');
 const ids=body.ids.map(v=>B.uuid(v).toLowerCase()).sort();
 if(new Set(ids).size!==ids.length)throw B.error(400,'BP_SELECTION_REQUIRED');
 return ids;
}
async function clearanceEligible(c,req,ids){
 const {rows}=await c.query(`SELECT id FROM (${cuSql()}) eligible WHERE id=ANY($2::uuid[])`,[req.user.id,ids]);
 return rows.length===ids.length;
}
async function chosen(c,req,ids,doc=null){
 const co=req.productCode===CO;
 const {rows}=await c.query(`SELECT eligible.*,${claimed('eligible','$3','$4')} claimed FROM (${coords(co)}) eligible WHERE id=ANY($2::uuid[]) ORDER BY id`,
  [req.user.id,ids,req.productCode,doc?.id||null]);
 if(rows.length!==ids.length)throw B.error(409,'BP_SOURCE_CHANGED');
 const {customer_id,project_id}=doc||rows[0];
 if(rows.some(row=>row.customer_id!==customer_id||row.project_id!==project_id))throw B.error(409,'BP_CUSTOMER_MISMATCH');
 if(rows.some(row=>row.claimed))throw B.error(409,'BP_BATCH_LOCKED');
 if(rows.some(row=>!row.batch||!row.batch_nos?.length))throw B.error(409,'BP_SOURCE_CHANGED');
 const basis=doc?await archiveBasis(c,req,doc):await templateBasis(c,req.productCode);
 const header={...basis.header,...sourceHeader({customer:rows[0].customer,license:join(rows,'license'),loading_date:join(rows,'loading_date')},co)};
 // Source signatures include every business field and the latest approval version.
 return {...basis,token:hash([doc?.id,doc?.revision,basis.template_revision,basis.template_title,header,rows]),rows,
  project_id,header,data:rows.map(row=>fieldMap(rowFieldsFrom(row),rowFields))};
}
const rowFieldsFrom=row=>Object.fromEntries(Object.keys(rowFields).map(k=>[k,row[k]??'']));
const draftFields={ids:0,token:0,number:0,header:0,agency_id:0,agency_version:0};
const editFields={revision:0,number:0,header:0,agency_id:0,agency_version:0,ids:0,token:0,reason:0};

async function declaration(c,req,body,project,{prior,lock=false}={}){
 const edited=fieldMap(body.header,editableHeader);
 const {mode,border,signature_date}=edited;
 if(!choices.modes.includes(mode)||!choices.borders.includes(border)||!signature_date)throw B.error(400,'BP_DECLARATION_REQUIRED');
 const agency=body.agency_id?await Agencies.resolve(c,req,project,body.agency_id,body.agency_version,lock):
  {agency:prior?.header.agency||'',agency_id:prior?.agency_id||null};
 if(!agency.agency)throw B.error(400,'BP_DECLARATION_REQUIRED');
 return {...agency,...edited,signature_date:B.date(signature_date)};
}

async function draft(c,req,source,{prior,lock=false}={}){
 const body=req.body;
 if(body.token!==source.token)throw B.error(409,'BP_SOURCE_CHANGED');
 const {agency_id,...fields}=await declaration(c,req,body,source.project_id,{prior,lock});
 const original={header:source.header,rows:source.data};
 if(!source.header.customer||source.data.some(row=>!row.batch||!row.truck||!row.quantity||!row.net_mt||!row.gross_mt))
  throw B.error(409,'BP_REQUIRED_DETAILS');
 const rows=source.rows.map(({id,code},i)=>({...source.data[i],order_id:id,code}));
 return {header:{...source.header,...fields},total:totals(rows,true),rows,original,agency_id,
  template_revision:source.template_revision,template_title:source.template_title};
}

const issuedNumbers=`SELECT d.id document_id,d.document_no FROM customs_bp_documents d WHERE d.product_code=$1
 UNION ALL
 SELECT r.document_id,r.snapshot->>'number' document_no FROM customs_bp_revisions r
 JOIN customs_bp_documents d ON d.id=r.document_id WHERE d.product_code=$1`;

async function documentNumber(c,product,value='',{reserve=false,documentId=null,allowManual=false}={}){
 const requested=text(value,80);
 if(documentId&&!requested)throw B.error(400,'BP_NUMBER_REQUIRED');
 if(reserve)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['customs-bp-number/'+product]);
 if(requested){
  const used=await c.query(`SELECT 1 FROM (${issuedNumbers}) issued
   WHERE upper(document_no)=upper($2) AND document_id IS DISTINCT FROM $3::uuid LIMIT 1`,[product,requested,documentId]);
  if(used.rowCount)throw B.error(409,'BP_NUMBER_IN_USE');
  return requested;
 }
 const year=Number(date().slice(0,4)),suffix='/'+year+'/'+(product===CO?'CO':'CU');
 const {rows:[counter]}=await c.query(`SELECT coalesce((SELECT last_number FROM customs_bp_counters WHERE product_code=$1 AND business_year=$2),0) last_number,
  coalesce((SELECT max(substring(upper(document_no),$3)::numeric) FROM (${issuedNumbers}) issued),0)::text max_issued`,
  [product,year,'^([0-9]+)'+suffix+'$']);
 const recorded=BigInt(counter.last_number),issued=BigInt(counter.max_issued);
 const serial=(recorded>issued?recorded:issued)+1n;
 const number=serial.toString().padStart(3,'0')+suffix;
 if(number.length>80){
  if(allowManual)return '';
  throw B.error(409,'BP_NUMBER_SERIAL_EXHAUSTED');
 }
 // Above the counter's integer range, the issued document itself stores the next sequence baseline.
 if(reserve&&serial<=2147483647n)await c.query(`INSERT INTO customs_bp_counters(product_code,business_year,last_number) VALUES($1,$2,$3)
  ON CONFLICT(product_code,business_year) DO UPDATE SET last_number=EXCLUDED.last_number`,[product,year,serial.toString()]);
 return number;
}

async function lockSources(c,req,ids,doc){
 if(req.productCode===CO){
  await chosen(c,req,ids,doc);
  await c.query('SELECT id FROM co_loading_orders WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[ids]);
  await c.query('SELECT order_id FROM co_load_executions WHERE order_id=ANY($1::uuid[]) ORDER BY order_id FOR UPDATE',[ids]);
 }else await c.query('SELECT customs_bp_lock_cu($1,$2)',[req.user.id,ids]);
}

async function claimBatches(c,product,id,rows,replace=false){
 if(replace)await c.query('DELETE FROM customs_bp_batch_claims WHERE document_id=$1 AND product_code=$2',[id,product]);
 const batches=rows.flatMap(row=>row.batch_nos.filter(Boolean).map(batch_no=>[row.project_id,batch_no]));
 const unique=[...new Map(batches.map(pair=>[pair.join('/'),pair])).values()];
 const claims=await c.query(`INSERT INTO customs_bp_batch_claims(product_code,project_id,batch_no,document_id)
  SELECT $1,project_id,batch_no,$2 FROM unnest($3::uuid[],$4::text[]) AS lot(project_id,batch_no)
  ORDER BY project_id,batch_no ON CONFLICT DO NOTHING`,[product,id,unique.map(row=>row[0]),unique.map(row=>row[1])]);
 if(claims.rowCount!==unique.length)throw B.error(409,'BP_BATCH_LOCKED');
}

async function save(c,req){
 const body=req.body;keys(body,draftFields);
 const ids=selection(body);
 await lockSources(c,req,ids);
 const source=await chosen(c,req,ids);
 const snapshot=await draft(c,req,source,{lock:true});
 const number=await documentNumber(c,req.productCode,body.number??'',{reserve:true});
 snapshot.number=number;
 const context=scopeFor(source.rows);
 let doc;
 try{doc=(await c.query(`INSERT INTO customs_bp_documents(product_code,document_no,source_ids,source_context,snapshot,created_by)
  VALUES($1,$2,$3,$4,$5,$6) RETURNING id,document_no`,[req.productCode,number,ids,JSON.stringify(context),snapshot,req.user.id])).rows[0];}
 catch(err){if(err.code==='23505')throw B.error(409,'BP_NUMBER_IN_USE');throw err;}
 await claimBatches(c,req.productCode,doc.id,source.rows);
 for(const row of source.rows)await B.audit(c,req,'customs_bp_generated',req.productCode===CO?'co_loading_orders':'loading_orders',row.id,null,{
  bp_id:doc.id,document_no:number,product_code:req.productCode,project_id:row.project_id,customer_id:row.customer_id,
  warehouse_id:row.warehouses.length===1?row.warehouses[0]:null
 });
 return {...doc,revision:1};
}

async function archived(c,req,revision=null,id=req.params.id,internal=false){
 const context="coalesce(r.snapshot->'source_context',d.source_context)";
 const doc=(await c.query(`SELECT d.id,d.document_no original_number,d.created_at,d.source_context->0->>'project_id' project_id,
  d.source_context->0->>'customer_id' customer_id,${context} source_context,coalesce(d.current_source_ids,d.source_ids) source_ids,
  coalesce(r.snapshot,d.snapshot) snapshot,
  CASE WHEN $4::integer=1 THEN 1 ELSE coalesce(r.revision,1) END revision,
  coalesce((SELECT max(v.revision) FROM customs_bp_revisions v WHERE v.document_id=d.id),1) latest_revision
  FROM customs_bp_documents d LEFT JOIN LATERAL (
   SELECT snapshot,revision FROM customs_bp_revisions WHERE document_id=d.id AND ($4::integer IS NULL OR revision=$4::integer)
   ORDER BY revision DESC LIMIT 1) r ON true
  WHERE d.product_code=$2 AND d.id=$3 AND ${internal?'$1::uuid IS NOT NULL':clearanceScope(context)}`,
 [req.user.id,req.productCode,B.uuid(id),revision])).rows[0];
 if(!doc||revision!==null&&doc.revision!==revision)throw B.error(404,'BP_NOT_FOUND');
 const number=doc.revision===1?doc.original_number:doc.snapshot.number||doc.original_number;
 return {...doc,document_no:number,snapshot:{...doc.snapshot,number}};
}

async function templateBasis(c,product){
 const template=await Templates.active(c,product),{title,...header}=template.fields;
 return {header,template_revision:template.revision,template_title:title};
}

async function archiveBasis(c,req,doc){
 const {snapshot}=doc;
 if(Number.isInteger(snapshot.template_revision)){
  const {header}=await withPrintIdentification(c,req.productCode,snapshot);
  return {header,template_revision:snapshot.template_revision,template_title:snapshot.template_title};
 }
 const basis=await templateBasis(c,req.productCode);
 return {...basis,header:{...basis.header,...sourceHeader(snapshot.original?.header||snapshot.header,req.productCode===CO)}};
}

async function withPrintIdentification(c,product,snapshot){
 const missing=['rccm','id_nat','nif','contact'].filter(field=>!snapshot.header[field]?.trim());
 if(!missing.length)return snapshot;
 // Earlier BP revisions predate the approved template. Use its first version for missing print fields.
 const template=await Templates.fieldsAt(c,product,snapshot.template_revision??1),header={...snapshot.header};
 for(const field of missing)header[field]=snapshot.original?.header?.[field]?.trim()||template[field];
 return {...snapshot,header};
}
function archiveForOutput(pool,req){
 const revision=req.query.revision===undefined?null:B.version(Number(req.query.revision));
 return C.readTransaction(pool,async c=>{
  const doc=await archived(c,req,revision);
  if(doc.revision===doc.latest_revision&&await sourcePending(c,req,doc))throw B.error(409,'BP_SOURCE_PENDING');
  return {...doc,snapshot:await withPrintIdentification(c,req.productCode,doc.snapshot)};
 });
}

function editorData(doc,basis){
 const {snapshot}=doc;
 const findChoice=(key,options)=>options.find(option=>option.toUpperCase()===String(snapshot.header[key]||'').toUpperCase())||'';
 return {id:doc.id,number:doc.document_no,revision:doc.revision,template_revision:basis.template_revision,header:{...basis.header,
  mode:findChoice('mode',choices.modes),border:findChoice('border',choices.borders),
  signature_date:/^\d{4}-\d{2}-\d{2}$/.test(snapshot.header.signature_date)?snapshot.header.signature_date:'',agency:snapshot.header.agency||''},
 rows:snapshot.rows.map(({order_id,code,...row})=>({...row,id:order_id,code}))};
}

async function revised(c,req,doc,lock=false){
 keys(req.body,editFields);
 if(B.version(req.body.revision)!==doc.revision)throw B.error(409,'BP_REVISION_CHANGED');
 const body=req.body,requested=Object.hasOwn(body,'number')?body.number:doc.document_no;
 let snapshot,changed=null;
 if(Object.hasOwn(body,'ids')){
  const ids=selection(body),reason=typeof body.reason==='string'?body.reason.trim():'';
  if(reason.length<5||reason.length>1000||reason.includes('\0'))throw B.error(400,'BP_BATCH_REASON_REQUIRED');
  if(ids.length===doc.source_ids.length&&ids.every(id=>doc.source_ids.includes(id)))throw B.error(400,'BP_BATCH_UNCHANGED');
  if(lock)await lockSources(c,req,ids,doc);
  const source=await chosen(c,req,ids,doc);
  if(await sourcePending(c,req,doc)&&source.rows.some(row=>!doc.source_ids.includes(row.id)&&row.state!=='OUTBOUND'))
   throw B.error(409,'BP_SOURCE_PENDING');
  snapshot=await draft(c,req,source,{prior:doc.snapshot,lock});
  snapshot.source_context=scopeFor(source.rows);
  changed={ids,rows:source.rows,reason};
 }else{
  const basis=await archiveBasis(c,req,doc);
  if(await sourcePending(c,req,doc))throw B.error(409,'BP_SOURCE_PENDING');
  const {agency_id,...fields}=await declaration(c,req,body,doc.project_id,{prior:doc.snapshot,lock});
  snapshot={...doc.snapshot,...basis,header:{...basis.header,...fields},agency_id};
 }
 snapshot.number=requested===doc.document_no?requested:
  await documentNumber(c,req.productCode,requested,{reserve:lock,documentId:doc.id});
 return {snapshot,changed};
}

async function sourcePending(c,req,doc){
 const co=req.productCode===CO;
 return (await c.query(`SELECT (${co?'false':pendingCopperSources('$1::uuid[]')}
  OR ${pendingTransport('$2::jsonb',co)}) pending WHERE $1::uuid[] IS NOT NULL`,[doc.source_ids,doc.snapshot])).rows[0].pending;
}

async function updateTransportRows(c,req,snapshot){
 const {rows:edits}=await c.query(transportEdits('$1::jsonb',req.productCode===CO),[snapshot]);
 if(!edits.length)return null;
 const patches=new Map();
 for(const edit of edits){
  const index=Number(edit.row_no)-1;
  if(!patches.has(index))patches.set(index,{});
  patches.get(index)[edit.field]=edit.value;
 }
 const apply=(row,index)=>patches.has(index)?{...row,...patches.get(index)}:row;
 return {...snapshot,rows:snapshot.rows.map(apply),
  ...(snapshot.original?.rows?{original:{...snapshot.original,rows:snapshot.original.rows.map(apply)}}:{})};
}

async function synchronizeTransport(c,req,doc){
 const snapshot=await updateTransportRows(c,req,doc.snapshot);
 if(!snapshot)return null;
 const revision=doc.revision+1,reason='出库运输资料更正获批后同步 BP';
 await c.query('INSERT INTO customs_bp_revisions(document_id,revision,snapshot,created_by,batch_change_reason) VALUES($1,$2,$3,$4,$5)',
  [doc.id,revision,snapshot,req.user.id,reason]);
 const evidence=version=>({document_no:doc.document_no,project_id:doc.project_id,product_code:req.productCode,revision:version});
 await B.audit(c,req,'customs_bp_transport_synchronized','customs_bp_documents',doc.id,evidence(doc.revision),{...evidence(revision),reason});
 return {id:doc.id,document_no:doc.document_no,revision};
}

async function syncAfterTransportApproval(c,req,loadId){
 const {rows}=await c.query(`SELECT id FROM customs_bp_documents WHERE product_code=$1
  AND coalesce(current_source_ids,source_ids) @> ARRAY[$2::uuid] ORDER BY id`,[req.productCode,loadId]);
 for(const {id} of rows){
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['customs-bp-edit/'+id]);
  await synchronizeTransport(c,req,await archived(c,req,null,id,true));
 }
}

// A correction can replace an archived row only with the same lot and bundle identities.
const assignments=loading=>`SELECT array_agg(i.bundle_id::text||'/'||r.allocation_id::text ORDER BY i.bundle_id) items
 FROM loading_items i JOIN reservations r ON r.id=i.reservation_id WHERE i.loading_id=${loading} AND NOT i.plan_removed`;
async function replacementOrders(c,ids){
 const {rows}=await c.query(`SELECT old.id,candidates.ids
  FROM loading_orders old
  CROSS JOIN LATERAL (${assignments('old.id')}) original
  CROSS JOIN LATERAL (
   SELECT max(q.applied_at) returned_at FROM outbound_corrections q WHERE q.loading_id=old.id
    AND q.kind IN('CANCEL_LOAD','RETURN_OUTBOUND') AND q.status='APPLIED' AND q.verified_at IS NOT NULL
  ) evidence
  CROSS JOIN LATERAL (
   SELECT array_agg(next.id) ids FROM (
    SELECT l.id FROM loading_orders l CROSS JOIN LATERAL (${assignments('l.id')}) actual
    WHERE l.id<>old.id AND l.project_id=old.project_id AND l.customer_id=old.customer_id
     AND l.workflow_state='OUTBOUND' AND ${S.posted} AND l.manager_at>evidence.returned_at
     AND actual.items=original.items
    LIMIT 2
   ) next
  ) candidates WHERE old.id=ANY($1::uuid[]) AND ${retiredCopperSource('old')}`,[ids]);
 if(!rows.length||rows.some(row=>row.ids?.length!==1))return null;
 return new Map(rows.map(row=>[row.id,row.ids[0]]));
}

async function synchronizeArchive(c,req,id,{internal=false,expected}={}){
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['customs-bp-edit/'+id]);
 const doc=await archived(c,req,null,id,internal);
 if(expected!==undefined&&expected!==doc.revision)throw B.error(409,'BP_REVISION_CHANGED');
 if(req.productCode===CO||(await c.query(`SELECT NOT ${pendingCopperSources('$1::uuid[]')} active`,[doc.source_ids])).rows[0].active)
  return synchronizeTransport(c,req,doc);
 const replacements=await replacementOrders(c,doc.source_ids);
 if(!replacements)return null;
 const ids=doc.source_ids.map(source=>replacements.get(source)||source);
 if(new Set(ids).size!==ids.length)return null;
 const {rows:sources}=await c.query(`SELECT eligible.*,${claimed('eligible','$3','$4')} claimed FROM (${cuSql(!internal)}) eligible
  WHERE eligible.id=ANY($2::uuid[]) AND $1::uuid IS NOT NULL`,[req.user.id,ids,req.productCode,doc.id]);
 const archivedScope=new Set(doc.source_context.map(s=>[s.project_id,s.customer_id,s.warehouse_id].join('/')));
 if(sources.length!==ids.length||sources.some(source=>source.claimed||source.project_id!==doc.project_id||source.customer_id!==doc.customer_id
  || !source.batch_nos?.length||!source.warehouses.length||source.warehouses.some(warehouse=>!archivedScope.has([source.project_id,source.customer_id,warehouse].join('/')))))return null;

 const byId=new Map(sources.map(source=>[source.id,source]));
 const prior=doc.snapshot;
 let rows,total;
 try{
  rows=prior.rows.map(row=>{
   const next=byId.get(replacements.get(row.order_id));
   return next?{...fieldMap(rowFieldsFrom(next),rowFields),order_id:next.id,code:next.code}:row;
  });
  if(rows.length!==ids.length||ids.some(source=>!rows.some(row=>row.order_id===source))||
   rows.some(row=>!row.batch||!row.truck||!row.net_mt||!row.gross_mt))return null;
  total=totals(rows,true);
 }catch(error){
  if(error.statusCode===400)return null;
  throw error;
 }
 const heading=sourceHeader({customer:sources[0].customer,license:join(sources,'license'),loading_date:join(rows,'loading_date')},false);
 const updated={...prior,source_context:doc.source_context,rows,total,header:{...prior.header,...heading},
  original:{...prior.original,header:{...prior.original?.header,...heading},rows:rows.map(rowFieldsFrom)}};
 const snapshot=await updateTransportRows(c,req,updated)||updated;
 const revision=doc.revision+1,reason='重新正式出库后同步 BP 明细及重量';
 await claimBatches(c,req.productCode,id,sources,true);
 await c.query('UPDATE customs_bp_documents SET current_source_ids=$2 WHERE id=$1',[id,ids]);
 await c.query('INSERT INTO customs_bp_revisions(document_id,revision,snapshot,created_by,batch_change_reason) VALUES($1,$2,$3,$4,$5)',
  [id,revision,snapshot,req.user.id,reason]);
 await B.audit(c,req,'customs_bp_batches_revised','customs_bp_documents',id,
  {document_no:doc.document_no,project_id:doc.project_id,product_code:req.productCode,revision:doc.revision,total:prior.total},
  {document_no:doc.document_no,project_id:doc.project_id,product_code:req.productCode,revision,total,reason,
   replacements:[...replacements].map(([old_id,new_id])=>({old_id,new_id}))});
 return {id,document_no:doc.document_no,revision};
}

async function syncAfterCopperIssue(c,req,loadId){
 if(req.productCode===CO)return;
 const {rows}=await c.query(`SELECT DISTINCT d.id FROM loading_items next
  JOIN loading_items previous ON previous.bundle_id=next.bundle_id AND NOT previous.plan_removed
  JOIN loading_orders old ON old.id=previous.loading_id
  JOIN customs_bp_documents d ON d.product_code=$2 AND coalesce(d.current_source_ids,d.source_ids) @> ARRAY[old.id]
  WHERE next.loading_id=$1 AND NOT next.plan_removed AND ${retiredCopperSource('old')} ORDER BY d.id`,[loadId,req.productCode]);
 for(const row of rows)await synchronizeArchive(c,req,row.id,{internal:true});
}

async function archiveBatches(c,req,rows){
 const ids=rows.filter(row=>(!row.packing_list_no||!row.loading_date)&&row.order_id).map(row=>row.order_id);
 let source=new Map();
 if(ids.length){
  const sql=req.productCode===CO?`SELECT l.id,coalesce(k.document_no,p.packing_list_no) packing_list_no,
   coalesce((e.confirmed_at AT TIME ZONE 'Africa/Lubumbashi')::date,p.planned_load_date)::text loading_date
   FROM co_loading_orders l JOIN co_loading_plans p ON p.id=l.plan_id
   LEFT JOIN co_load_executions e ON e.order_id=l.id LEFT JOIN co_packing_documents k ON k.order_id=l.id`:
   `SELECT l.id,coalesce(k.document_no,p.packing_list_no) packing_list_no,
   coalesce((l.loaded_at AT TIME ZONE 'Africa/Lubumbashi')::date,p.planned_load_date)::text loading_date
   FROM loading_orders l LEFT JOIN loading_plan_matches m ON m.loading_id=l.id
   LEFT JOIN loading_plan_documents p ON p.id=m.document_id LEFT JOIN packing_list_documents k ON k.loading_id=l.id`;
  source=new Map((await c.query(sql+' WHERE l.id=ANY($1::uuid[])',[ids])).rows.map(row=>[row.id,row]));
 }
 return {items:rows.map(({batch,truck,code,packing_list_no,order_id,net_mt,gross_mt,loading_date})=>{
  const row=source.get(order_id);
  return {batch,truck,code,packing_list_no:packing_list_no||row?.packing_list_no||'',net_mt,gross_mt,
   loading_date:loading_date||row?.loading_date||''};
 })};
}

async function editArchive(c,req){
 const id=B.uuid(req.params.id).toLowerCase();
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['customs-bp-edit/'+id]);
 const doc=await archived(c,req);
 const {snapshot,changed}=await revised(c,req,doc,true),revision=doc.revision+1;
 if(changed){
  await claimBatches(c,req.productCode,id,changed.rows,true);
  await c.query('UPDATE customs_bp_documents SET current_source_ids=$2 WHERE id=$1',[id,changed.ids]);
 }
 await c.query('INSERT INTO customs_bp_revisions(document_id,revision,snapshot,created_by,batch_change_reason) VALUES($1,$2,$3,$4,$5)',
  [id,revision,snapshot,req.user.id,changed?.reason||null]);
 const evidence=(data,number,version)=>({document_no:number,project_id:doc.project_id,product_code:req.productCode,revision:version,
  ...(changed?{lots:data.rows.map(({batch,order_id})=>({batch,order_id})),total:data.total,reason:changed.reason}:{})});
 await B.audit(c,req,changed?'customs_bp_batches_revised':'customs_bp_revised','customs_bp_documents',id,
  evidence(doc.snapshot,doc.document_no,doc.revision),evidence(snapshot,snapshot.number,revision));
 return {id,document_no:snapshot.number,revision};
}

async function status(c,req,url){
 const {method,path,key}=req.query,base=url.slice('/api/v1'.length);
 const relative=typeof path==='string'&&path.startsWith(base)?path.slice(base.length):null;
 const template=method==='POST'&&relative==='/template';
 const agency=method==='POST'&&relative==='/agencies'||['PATCH','DELETE'].includes(method)&&/^\/agencies\/[0-9a-f-]{36}$/i.test(relative);
 const document=method==='POST'&&(relative===''||/^\/[0-9a-f-]{36}\/sync$/i.test(relative))||method==='PATCH'&&/^\/[0-9a-f-]{36}$/i.test(relative);
 if(!agency&&!document&&!template||typeof key!=='string'||!/^[-a-zA-Z0-9_]{8,128}$/.test(key))throw B.error(400,'BP_INVALID_FIELD');
 const query=agency?`JOIN customs_bp_agencies a ON a.id=(r.response->>'id')::uuid
  WHERE EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=a.project_id)`:
  template?`JOIN customs_bp_templates t ON t.id=(r.response->>'id')::uuid WHERE t.product_code=$4`:
  `JOIN customs_bp_documents d ON d.id=(r.response->>'id')::uuid LEFT JOIN customs_bp_revisions v
    ON v.document_id=d.id AND v.revision=(r.response->>'revision')::int
   WHERE d.product_code=$4 AND ${clearanceScope("coalesce(v.snapshot->'source_context',d.source_context)")}`;
 const {rowCount}=await c.query(`SELECT 1 FROM idempotency_requests r ${query}
  AND r.actor_id=$1 AND r.route=$2 AND r.key=$3`,[req.user.id,method+' /api/v1'+path,key,...(agency?[]:[req.productCode])]);
 return {committed:rowCount===1};
}

async function packingRevisions(c,req,co){
 const id=B.uuid(req.params.id);
 if(co){
  const {order,execution}=await require('./cobalt-execution.cjs').access(c,req,id);
  if(order.status!=='OUTBOUND'||execution?.state!=='OUTBOUND')throw B.error(409,'CO_PACKING_OUTBOUND_REQUIRED');
 }else await S.load(c,req,id);
 const [table,lookup]=co?['co_packing_revisions','order_id']:['packing_list_revisions','loading_id'];
 const {rows}=await c.query(`SELECT revision,generated_at,reason FROM ${table}
  WHERE ${lookup}=$1 ORDER BY revision DESC LIMIT 10`,[id]);
 return {items:rows};
}

function register({app,pool,permitted,csrf}){
 for(const url of [cuUrl,coUrl]){
  const permission=permitted('customs:bp'),templatePermission=permitted('customs:bp-template');
  const co=url===coUrl;
  const packing=url.replace(/bp$/,'packing-list'),options={packingWorkspace:true};
  app.get(packing,{preHandler:permitted('load:read')},req=>C.readTransaction(pool,c=>co?
   require('./cobalt-overview.cjs').operations(c,{...req,query:{...req.query,state:'OUTBOUND'}},false,false,options):
   S.list(c,req,true,true,false,options)));
  app.get(packing+'/:id/revisions',{preHandler:permitted('load:read')},req=>C.readTransaction(pool,c=>packingRevisions(c,req,co)));
  app.get(url,{preHandler:permission},req=>C.readTransaction(pool,c=>list(c,req)));
  app.get(url+'/template',{preHandler:templatePermission},req=>Templates.active(pool,req.productCode));
  app.post(url+'/template',{preHandler:[templatePermission,csrf]},req=>B.mutate(pool,req,c=>Templates.save(c,req)));
  app.get(url+'/agencies',{preHandler:permission},req=>C.readTransaction(pool,c=>Agencies.book(c,req)));
  app.post(url+'/agencies',{preHandler:[permission,csrf]},req=>B.mutate(pool,req,c=>Agencies.change(c,req)));
  for(const method of ['PATCH','DELETE'])app.route({method,url:url+'/agencies/:id',preHandler:[permission,csrf],
   handler:req=>B.mutate(pool,req,c=>Agencies.change(c,req))});
  app.post(url+'/preview',{preHandler:[permission,csrf]},req=>C.readTransaction(pool,async c=>{
   keys(req.body,{ids:0,document_id:0,revision:0});
   const doc=req.body.document_id?await archived(c,req,null,req.body.document_id):null;
   if(doc&&B.version(req.body.revision)!==doc.revision)throw B.error(409,'BP_REVISION_CHANGED');
   const source=await chosen(c,req,selection(req.body),doc);
   return {header:{...source.header,mode:doc?.snapshot.header.mode||'',border:doc?.snapshot.header.border||'',
     agency:doc?.snapshot.header.agency||'',signature_date:doc?.snapshot.header.signature_date||date()},
    rows:source.data.map((row,i)=>({...row,id:source.rows[i].id,code:source.rows[i].code})),
    token:source.token,number:doc?.document_no||await documentNumber(c,req.productCode,'',{allowManual:true}),options:choices,template_revision:source.template_revision,
    project_id:source.project_id,agencies:await Agencies.list(c,req,source.project_id)};
  }));
  app.post(url+'/print/preview',{preHandler:[permission,csrf]},req=>C.readTransaction(pool,async c=>{
   const body=req.body;keys(body,draftFields);
   const snapshot=await draft(c,req,await chosen(c,req,selection(body)));
   snapshot.number=await documentNumber(c,req.productCode,body.number??'');
   return {number:snapshot.number,content:E.content(snapshot)};
  }));
  app.post(url,{preHandler:[permission,csrf]},req=>B.mutate(pool,req,c=>save(c,req)));
  app.get(url+'/operations/status',{preHandler:req=>(req.query.path===url.slice('/api/v1'.length)+'/template'?templatePermission:permission)(req)},
   req=>status(pool,req,url));
  app.get(url+'/:id',{preHandler:permission},req=>C.readTransaction(pool,async c=>{
   const doc=await archived(c,req),view=editorData(doc,await archiveBasis(c,req,doc));
   const {rows}=await c.query(`SELECT v.revision,v.created_at,v.batch_change_reason,u.display_name actor_name,
     coalesce(nullif(v.snapshot->>'number',''),d.document_no) document_no
    FROM customs_bp_documents d CROSS JOIN LATERAL (
     SELECT 1 revision,d.created_at,d.created_by,NULL::text batch_change_reason,NULL::jsonb snapshot
     UNION ALL SELECT revision,created_at,created_by,batch_change_reason,snapshot FROM customs_bp_revisions WHERE document_id=d.id
    ) v LEFT JOIN users u ON u.id=v.created_by
    WHERE d.id=$2 AND ${clearanceScope("coalesce(v.snapshot->'source_context',d.source_context)")} ORDER BY v.revision DESC`,
    [req.user.id,doc.id]);
   return {...view,options:choices,project_id:doc.project_id,customer_id:doc.customer_id,source_ids:doc.source_ids,
    agencies:await Agencies.list(c,req,doc.project_id),versions:rows,source_pending:await sourcePending(c,req,doc)};
  }));
  app.post(url+'/:id/print/preview',{preHandler:[permission,csrf]},req=>C.readTransaction(pool,async c=>{
   const {snapshot:prepared}=await revised(c,req,await archived(c,req));
   const snapshot=await withPrintIdentification(c,req.productCode,prepared);
   return {number:snapshot.number,content:E.content(snapshot)};
  }));
  app.patch(url+'/:id',{preHandler:[permission,csrf]},req=>B.mutate(pool,req,c=>editArchive(c,req)));
  app.post(url+'/:id/sync',{preHandler:[permission,csrf]},req=>B.mutate(pool,req,async c=>{
   keys(req.body,{revision:0});
   const result=await synchronizeArchive(c,req,B.uuid(req.params.id),{expected:B.version(req.body.revision)});
   if(!result)throw B.error(409,'BP_SOURCE_PENDING');
   return result;
  }));
  app.get(url+'/:id/batches',{preHandler:permission},req=>C.readTransaction(pool,async c=>archiveBatches(c,req,(await archived(c,req)).snapshot.rows)));
  app.get(url+'/:id/print',{preHandler:permission},async(req,reply)=>{
   const doc=await archiveForOutput(pool,req);
   return reply.type('text/html; charset=utf-8').send(E.html(doc.snapshot,req.query.print==='1'));
  });
  app.get(url+'/:id/excel',{preHandler:permission,config:{dateDownload:false}},async(req,reply)=>{
   const doc=await archiveForOutput(pool,req);
   return Excel.send(reply,doc,await Excel.workbook(doc.snapshot));
  });
 }
}

function numberForLoading(order,product,condition='true'){
 return `(SELECT string_agg(DISTINCT bp.number,' / ' ORDER BY bp.number)
   FROM customs_bp_documents d LEFT JOIN LATERAL (
    SELECT r.snapshot->>'number' number FROM customs_bp_revisions r WHERE r.document_id=d.id ORDER BY r.revision DESC LIMIT 1
   ) revision ON true CROSS JOIN LATERAL (SELECT coalesce(nullif(revision.number,''),d.document_no) number) bp
   WHERE ${condition} AND d.product_code=${product} AND coalesce(d.current_source_ids,d.source_ids) @> ARRAY[${order}])`;
}
module.exports={register,allowed,totals,syncAfterCopperIssue,syncAfterTransportApproval,numberForLoading,archived,list,sourcePending,clearanceScope,clearanceEligible,lockSources};
