'use strict';
const C=require('./control-common.cjs'),A=require('./allocations.cjs'),PL=require('./packing-list.cjs'),T=require('../dist/tonnes.js');
const OperationAudit=require('./operation-audit.cjs');
const returned=require('./copper-returns.cjs').applied('l.id');
const posted=`NOT ${returned} AND l.status='DEPARTED' AND (l.workflow_state='OUTBOUND' AND l.manager_at IS NOT NULL OR l.workflow_state IS NULL AND EXISTS(SELECT 1 FROM outbound_orders oo WHERE oo.loading_id=l.id AND oo.status='DEPARTED' AND oo.reversal_status<>'CONFIRMED'))`;
const logisticsReady="l.workflow_state='DEPARTED_PENDING' AND l.status NOT IN('CANCELLED','REVERSED') AND l.logistics_review_by IS NOT NULL AND l.logistics_review_at IS NOT NULL AND l.actual_departed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM outbound_corrections cr WHERE cr.loading_id=l.id AND cr.status IN('REQUESTED','AUTHORIZED','RETURN_VERIFIED'))";
const packingEligible='(('+posted+') OR ('+logisticsReady+'))';
const scope=`EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=l.project_id AND(s.customer_id IS NULL OR s.customer_id=l.customer_id)) AND NOT EXISTS(SELECT 1 FROM loading_items ix JOIN bundles bx ON bx.id=ix.bundle_id JOIN locations lx ON lx.id=ix.original_location_id WHERE ix.loading_id=l.id AND NOT EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=l.project_id AND(s.customer_id IS NULL OR s.customer_id=l.customer_id) AND(s.warehouse_id IS NULL OR s.warehouse_id=lx.warehouse_id)))`;
const LP=require('./loading-plans.cjs');
const requiredTransport={packing_list_no:'装箱单号',eb_license:'出口许可证号',forwarder:'运输商',destination:'目的地',vehicle_no:'车牌号',shipment_batch_no:'发运批次号'};
function generationError(code,message,details){
 return Object.assign(C.error(409,message),{code,details});
}
function blockedGeneration({code,details}){
 const messages={
  SHIPPING_TRANSPORT_REQUIRED:()=> '装车计划单缺少必需信息：'+details.fields.map(key=>requiredTransport[key]).join('、')+
   (details.posted?'。请通过出库单的更正流程补齐。':'。请补齐装车计划单并重新提交物流审核。'),
  SHIPPING_DATE_REQUIRED:()=> '缺少出库日期申报，请在出库单中核对。',
  SHIPPING_WEIGHT_REQUIRED:()=> '装车明细或原始重量缺失，请核查原装车记录。',
  SHIPPING_WEIGHT_INVALID:()=> '原装车净重与每捆扣重 2.5 kg 的规则不符，请核查原记录：'+details.bundle_no
 };
 return generationError(code,messages[code](),details);
}
function generationBlocker({loading_plan,transport,authorized_correction,posted,document_date,items,weights}){
 const fields=loading_plan?Object.keys(requiredTransport).filter(key=>{
  const value=key==='vehicle_no'&&!authorized_correction?loading_plan.vehicle_no:transport.fields[key];
  return !value?.trim();
 }):[];
 if(fields.length)return {code:'SHIPPING_TRANSPORT_REQUIRED',details:{fields,posted}};
 if(!document_date)return {code:'SHIPPING_DATE_REQUIRED'};
 if(!items.length||weights.length)return {code:'SHIPPING_WEIGHT_REQUIRED',details:{weights:weights.slice(0,5)}};
 const invalid=items.find(item=>{
  const gross=T.scaled(item.gross_weight,6),net=T.scaled(item.net_weight,6);
  return gross<=2500n||net<=0n||gross-net!==2500n;
 });
 return invalid?{code:'SHIPPING_WEIGHT_INVALID',details:{bundle_no:invalid.bundle_no}}:null;
}
const transportFields={packing_list_no:80,shipment_batch_no:160,vehicle_no:80,trailer_one:80,trailer_two:80,driver_name:160,passport_no:80,container_no:40,container_seal_no:40,forwarder:160,destination:1000,buyer_information:1600,eb_license:160};
const contact=l=>[l.customer_address||'',l.customer_email?'Email: '+l.customer_email:'',l.customer_phone?'Tel: '+l.customer_phone:''].filter(Boolean).join('\n');
const format=n=>(n/1000000n)+'.'+String(n%1000000n).padStart(6,'0');
async function load(c,req,id,formal=true,stage){
 const l=(await c.query(`SELECT l.*,vehicle.vehicle_no shipping_vehicle_no,vehicle.authorized_correction,
 (${posted}) posted,(${packingEligible}) packing_eligible,cu.name customer_name,cu.code customer_code,cu.address customer_address,cu.email customer_email,cu.phone customer_phone,
 coalesce((SELECT o.code FROM outbound_orders o WHERE o.loading_id=l.id AND o.status='DEPARTED' ORDER BY o.created_at DESC LIMIT 1),l.code) outbound_no,
 coalesce(l.manager_at,(SELECT max(o.departed_at) FROM outbound_orders o WHERE o.loading_id=l.id AND o.status='DEPARTED')) outbound_at,
 wms_copper_outbound_date(l.id)::text outbound_date
 FROM loading_orders l JOIN copper_customers cu ON cu.id=l.customer_id
 JOIN copper_loading_vehicle vehicle ON vehicle.loading_id=l.id WHERE l.id=$2 AND ${scope}`,[req.user.id,C.uuid(id)])).rows[0];
 if(!l)throw C.error(403,'装车记录不存在或超出授权范围');
 if(stage)await OperationAudit.copperLoading(c,req,l.id,stage,l);
 if(formal&&!l.packing_eligible)throw generationError('SHIPPING_NOT_ELIGIBLE','只有通过物流经理审批且业务有效的装车单可以生成、预览或下载装箱单。');return l;
}
async function detail(c,req,id){
 const v31=await LP.enabled(c),selected=v31?' AND NOT i.plan_removed':'';const l=await load(c,req,id),items=(await c.query(`SELECT i.bundle_id,b.bundle_no,
 CASE WHEN l.workflow_state IS NULL THEN coalesce(i.sheets_snapshot,b.sheets_per_bundle) ELSE i.sheets_snapshot END sheets_per_bundle,
 CASE WHEN l.workflow_state IS NULL THEN coalesce(i.seal_no_snapshot,b.seal_no) ELSE i.seal_no_snapshot END seal_no,
 coalesce(ai.gross_weight,b.gross_weight)::text gross_weight,i.original_weight::text net_weight,
 a.id allocation_id,a.lot_no,p.id plan_id,p.code plan_code,k.contract_no
 FROM loading_items i JOIN loading_orders l ON l.id=i.loading_id JOIN bundles b ON b.id=i.bundle_id
 JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id
 LEFT JOIN allocation_items ai ON ai.allocation_id=a.id AND ai.bundle_id=i.bundle_id LEFT JOIN customer_contracts k ON k.id=p.contract_id
 WHERE i.loading_id=$1 ${selected} ORDER BY b.bundle_no`,[l.id])).rows;
 if(items.length!==Number((await c.query('SELECT count(*) n FROM loading_items i WHERE loading_id=$1'+selected,[l.id])).rows[0].n))throw C.error(409,'出库明细关联不完整，请核查原始记录');
 const transport=(await c.query('SELECT fields,version,updated_at FROM export_transport WHERE loading_id=$1',[l.id])).rows[0]||{fields:{},version:0};
 const originalCorrection=l.authorized_correction;
 // Keep the same key order and types for the existing document signatures.
 const authorized_correction=originalCorrection?{id:originalCorrection.id,code:originalCorrection.code,
  vehicle_no:originalCorrection.vehicle_no,applied_revision:originalCorrection.applied_revision}:null;
 const loading_plan=await LP.matched(c,l.id);
 const corrected_transport=await require('./outbound-transport-corrections.cjs').effective(c,l.id,false);
 transport.fields={forwarder:l.carrier||'',...transport.fields,...(loading_plan?LP.transport(loading_plan):{}),
  ...corrected_transport,vehicle_no:l.shipping_vehicle_no,buyer_information:contact(l)};
 const customer_contact={name:l.customer_name,address:l.customer_address,email:l.customer_email,phone:l.customer_phone},customer_contact_signature=PL.digest(Buffer.from(JSON.stringify(customer_contact)));
 const document=(await c.query(`SELECT d.*,r.file_name,r.file_sha256,r.template_sha256,r.snapshot->>'customer_contact_signature' customer_contact_signature,r.snapshot->>'source_signature' source_signature,r.snapshot->>'generation_basis' generation_basis,coalesce(r.snapshot->>'document_date',r.snapshot->>'outbound_date',left(r.snapshot->>'outbound_at',10)) shipping_date,coalesce((r.snapshot->'included_sheets') ? 'INV',false) includes_invoice,r.snapshot->'commercial_invoice'->>'unit_price_usd' unit_price_usd,
  ${archivedVehicleChanged('$2')} vehicle_stale
  FROM packing_list_documents d JOIN packing_list_revisions r ON r.loading_id=d.loading_id AND r.revision=d.revision WHERE d.loading_id=$1`,[l.id,l.shipping_vehicle_no])).rows[0]||null;
 const totals={gross:0n,net:0n},weights=[];
 for(const item of items)for(const kind of ['gross','net']){
  const value=item[kind+'_weight'];
  if(value==null)weights.push({bundle_no:item.bundle_no,kind});
  else totals[kind]+=T.scaled(value,6);
 }
 const missing=weights.map(({bundle_no,kind})=>bundle_no+' '+(kind==='gross'?'毛重':'净重'));
 const document_date=l.outbound_date,document_date_stale=!!document&&document.shipping_date!==document_date;
 const document_vehicle_stale=!!document?.vehicle_stale;
 const blocker=generationBlocker({loading_plan,transport,authorized_correction,posted:l.posted,document_date,items,weights});
 const source_signature=PL.digest(Buffer.from(JSON.stringify({loading_id:l.id,customer:l.customer_name,document_date,...(authorized_correction?{authorized_correction}:{}),actual_departed_at:l.actual_departed_at,logistics_review_at:l.logistics_review_at,plan:loading_plan?{id:loading_plan.id,version:loading_plan.version,fields:LP.transport(loading_plan)}:null,...(Object.keys(corrected_transport).length?{corrected_transport}:{}),items})));
 const document_stale=!!document&&(document_date_stale||document_vehicle_stale||document.transport_version!==transport.version||!!authorized_correction&&!document.source_signature||!!document.source_signature&&document.source_signature!==source_signature||(document.customer_contact_signature?document.customer_contact_signature!==customer_contact_signature:!!contact(l)));
 return {authorized_correction,customer_contact,customer_contact_signature,posted:l.posted,packing_eligible:l.packing_eligible,document_date,document_date_stale,document_vehicle_stale,source_signature,document_stale,generation_blocker:blocker,generation_basis:l.posted?'POSTED':'LOGISTICS_APPROVED',loading_plan,packing_list_no:loading_plan?.packing_list_no||null,loading_id:l.id,loading_code:l.code,outbound_no:loading_plan?.packing_list_no||document?.document_no||l.outbound_no,outbound_at:l.outbound_at?.toISOString(),outbound_date:l.outbound_date,vehicle_no:l.vehicle_no,customer_name:l.customer_name,customer_code:l.customer_code,
 items,bundle_count:items.length,total_net_weight:missing.some(x=>x.endsWith('净重'))?null:format(totals.net),total_gross_weight:missing.some(x=>x.endsWith('毛重'))?null:format(totals.gross),
 contracts:[...new Set(items.map(i=>i.contract_no).filter(Boolean))],lots:[...new Set(items.map(i=>i.lot_no).filter(Boolean))],plans:[...new Map(items.map(i=>[i.plan_id,{id:i.plan_id,code:i.plan_code}])).values()],
 transport,document,missing_weights:missing,transport_changes:(await c.query("SELECT a.occurred_at,a.before_data->'fields' before_fields,a.after_data->'fields' after_fields,a.after_data->>'reason' reason,u.display_name actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE a.entity_id=$1 AND a.action='export_transport_updated' ORDER BY a.id DESC",[l.id])).rows,revisions:(await c.query("SELECT revision,file_name,file_sha256,template_sha256,generated_at,generated_by,reason,coalesce((snapshot->'included_sheets') ? 'INV',false) includes_invoice FROM packing_list_revisions WHERE loading_id=$1 ORDER BY revision DESC",[l.id])).rows};
}
function archivedVehicleChanged(effective){
 const archived="coalesce(nullif(btrim(r.snapshot->'transport'->>'vehicle_no'),''),nullif(btrim(r.snapshot->>'vehicle_no'),''))";
 return `(${archived} IS NOT NULL AND copper_vehicle_key(${archived}) IS DISTINCT FROM copper_vehicle_key(${effective}))`;
}
async function list(c,req,formal,includeApproved=false,includeHistory=false,{packingWorkspace=false}={}){
 const v31=await LP.enabled(c),selected=v31?' AND NOT i.plan_removed':'';const q=req.query||{},page=Number(q.page||1);if(!Number.isInteger(page)||page<1||page>100000)throw C.error(400,'页码无效');
 const size=packingWorkspace&&q.page_size!==undefined?Number(q.page_size):30;
 if(size!==30&&![10,25,50,100].includes(size))throw C.error(400,'每页行数无效');
 const values=[req.user.id],parts=[scope];if(formal)parts.push(includeApproved?packingEligible:posted);
 const day='wms_copper_outbound_date(l.id)',dateStale=packingWorkspace?
  "(d.revision IS NOT NULL AND coalesce(r.snapshot->>'document_date',r.snapshot->>'outbound_date',left(r.snapshot->>'outbound_at',10)) IS DISTINCT FROM "+day+"::text)":'false';
 const vehicleStale=packingWorkspace?archivedVehicleChanged('vehicle.vehicle_no'):'false';
 const transportStale=packingWorkspace?`(r.snapshot IS NOT NULL AND EXISTS(SELECT 1
  FROM jsonb_each_text(wms_outbound_transport(l.id,false)) f WHERE coalesce(r.snapshot->'transport'->>f.key,'')<>f.value))`:'false';
 const stale=`(${dateStale} OR ${vehicleStale} OR ${transportStale})`;
 const bind=v=>{values.push(v);return '$'+values.length;};
 for(const key of ['search','document_status','contract_no','customer','outbound_no','vehicle_no','status','plan_id','start','end','customer_id','created_date'])if(q[key]!==undefined&&(typeof q[key]!=='string'||q[key].length>160))throw C.error(400,'筛选参数无效');
 if(q.search){const p=bind('%'+q.search.trim()+'%');parts.push(`(l.code ILIKE ${p} OR vehicle.vehicle_no ILIKE ${p} OR cu.name ILIKE ${p} OR d.document_no ILIKE ${p} OR EXISTS(SELECT 1 FROM loading_plan_matches m JOIN loading_plan_documents x ON x.id=m.document_id WHERE m.loading_id=l.id AND (x.packing_list_no ILIKE ${p} OR x.invoice_no ILIKE ${p} OR x.shipment_batch_no ILIKE ${p})) OR EXISTS(SELECT 1 FROM loading_items z JOIN reservations rr ON rr.id=z.reservation_id JOIN allocations aa ON aa.id=rr.allocation_id JOIN sales_plans pp ON pp.id=aa.plan_id LEFT JOIN customer_contracts kk ON kk.id=pp.contract_id WHERE z.loading_id=l.id AND(aa.lot_no ILIKE ${p} OR kk.contract_no ILIKE ${p})))`);}
 if(q.document_status){if(!['GENERATED','MISSING'].includes(q.document_status))throw C.error(400,'单证筛选无效');parts.push(q.document_status==='GENERATED'?'d.loading_id IS NOT NULL AND NOT '+stale:'(d.loading_id IS NULL OR '+stale+')');}
 if(q.customer_id)parts.push('l.customer_id='+bind(C.uuid(q.customer_id)));
 if(q.created_date)parts.push("(l.created_at AT TIME ZONE 'Africa/Lubumbashi')::date="+bind(C.date(q.created_date)));
 if(q.customer)parts.push('cu.name ILIKE '+bind('%'+q.customer.trim()+'%'));
 if(q.vehicle_no)parts.push('vehicle.vehicle_no ILIKE '+bind('%'+q.vehicle_no.trim()+'%'));
 if(q.outbound_no){const p=bind('%'+q.outbound_no.trim()+'%');parts.push(`(l.code ILIKE ${p} OR EXISTS(SELECT 1 FROM outbound_orders oo WHERE oo.loading_id=l.id AND oo.code ILIKE ${p}) ${v31?`OR EXISTS(SELECT 1 FROM loading_plan_matches m JOIN loading_plan_documents x ON x.id=m.document_id WHERE m.loading_id=l.id AND x.packing_list_no ILIKE ${p})`:""})`);}
 const effectiveState=`CASE WHEN ${returned} THEN 'REVERSED' ELSE l.workflow_state END`;
 const statusParam=q.status?bind(q.status):null,statusPredicate=statusParam?`(${effectiveState})=${statusParam}`:null;
 if(statusPredicate)parts.push(statusPredicate);
 if(q.contract_no)parts.push(`EXISTS(SELECT 1 FROM loading_items i JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id JOIN customer_contracts k ON k.id=p.contract_id WHERE i.loading_id=l.id ${selected} AND k.contract_no ILIKE ${bind('%'+q.contract_no.trim()+'%')})`);
 if(q.plan_id)parts.push(`EXISTS(SELECT 1 FROM loading_items i JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id WHERE i.loading_id=l.id ${selected} AND a.plan_id=${bind(C.uuid(q.plan_id))})`);
 const at=includeApproved?"coalesce(l.manager_at,l.actual_departed_at,l.logistics_review_at,(SELECT max(o.departed_at) FROM outbound_orders o WHERE o.loading_id=l.id AND o.status='DEPARTED'))":"coalesce(l.manager_at,(SELECT max(o.departed_at) FROM outbound_orders o WHERE o.loading_id=l.id AND o.status='DEPARTED'))";
 if(q.start)parts.push(`${day}>=${bind(C.date(q.start))}::date`);
 if(q.start&&q.end&&q.start>q.end)throw C.error(400,'开始日期不能晚于结束日期');
 if(q.end)parts.push(`${day}<=${bind(C.date(q.end))}::date`);
 const planJoin=packingWorkspace?`LEFT JOIN loading_plan_matches m ON m.loading_id=l.id
  LEFT JOIN loading_plan_documents lp ON lp.id=m.document_id
  LEFT JOIN packing_list_revisions r ON r.loading_id=d.loading_id AND r.revision=d.revision`:'';
 const from=`FROM loading_orders l JOIN copper_customers cu ON cu.id=l.customer_id
 JOIN copper_loading_vehicle vehicle ON vehicle.loading_id=l.id LEFT JOIN export_transport t ON t.loading_id=l.id
 LEFT JOIN packing_list_documents d ON d.loading_id=l.id ${planJoin} WHERE ${parts.join(' AND ')}`;
 // Counts share all original authorization and business filters, while the
 // selected workflow state narrows only the list. Keep parameter positions.
 const scopeFrom=statusParam?from.replace(statusPredicate,'('+statusParam+'::text IS NOT NULL)'):from;
 const stateCounts=(await c.query(`SELECT ${effectiveState} state,count(*)::int count ${scopeFrom} GROUP BY 1`,values)).rows;
 const state_counts=Object.fromEntries(stateCounts.map(r=>[r.state||'UNKNOWN',r.count])),scope_total=stateCounts.reduce((n,r)=>n+r.count,0);
 let total=statusPredicate?(stateCounts.find(row=>row.state===q.status)?.count||0):scope_total,visibleTotal=scope_total;
 const planFields=packingWorkspace?`lp.packing_list_no,lp.id loading_plan_id,lp.code loading_plan_code,
 coalesce((l.loaded_at AT TIME ZONE 'Africa/Lubumbashi')::date,lp.planned_load_date)::text loading_date,
 coalesce(nullif(lp.transporter,''),nullif(t.fields->>'forwarder',''),l.carrier) transporter,
 coalesce(nullif(lp.destination,''),t.fields->>'destination') destination,`:
  v31?"(SELECT x.packing_list_no FROM loading_plan_matches m JOIN loading_plan_documents x ON x.id=m.document_id WHERE m.loading_id=l.id) packing_list_no,":'';
 const live=`SELECT ${planFields} l.id,l.created_at,l.code,${effectiveState} workflow_state,l.logistics_review_by,
 CASE WHEN ${returned} THEN 'REVERSED' ELSE l.status END status,l.vehicle_no,vehicle.vehicle_no shipping_vehicle_no,cu.name customer_name,
 coalesce((SELECT o.code FROM outbound_orders o WHERE o.loading_id=l.id AND o.status='DEPARTED' ORDER BY o.created_at DESC LIMIT 1),l.code) outbound_no,
 ${at} outbound_at,${day}::text outbound_date,${dateStale} document_date_stale,${vehicleStale} document_vehicle_stale,
 (${posted}) posted,(${packingEligible}) packing_eligible,d.document_no,d.revision,d.generated_at,
 (SELECT count(*)::int FROM loading_items i WHERE i.loading_id=l.id ${selected}) bundle_count,
 (SELECT ${packingWorkspace?'CASE WHEN count(*)=count(i.original_weight) THEN sum(i.original_weight)::text END':'sum(i.original_weight)::text'}
  FROM loading_items i WHERE i.loading_id=l.id ${selected}) total_net_weight,
 (SELECT string_agg(DISTINCT a.lot_no,' / ') FROM loading_items i JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id WHERE i.loading_id=l.id ${selected}) lot_no,
 (SELECT string_agg(DISTINCT k.contract_no,' / ') FROM loading_items i JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id LEFT JOIN customer_contracts k ON k.id=p.contract_id WHERE i.loading_id=l.id ${selected}) contract_no
 ${from}`;
 let archive='';
 if(includeHistory){
  const scopeValues=[req.user.id],scopeSql=require('./historical-backfill.cjs').outboundListSql('CU_CATHODE',q,value=>'$'+scopeValues.push(value));
  const historyCount=(await c.query(`SELECT count(*)::int n FROM (${scopeSql}) h`,scopeValues)).rows[0].n;
  if(historyCount){state_counts.OUTBOUND=(state_counts.OUTBOUND||0)+historyCount;visibleTotal+=historyCount;}
  if(historyCount&&(!q.status||q.status==='OUTBOUND')){
   total+=historyCount;
   const history=require('./historical-backfill.cjs').outboundListSql('CU_CATHODE',q,bind);
   archive=` UNION ALL SELECT h.id,h.created_at,to_jsonb(h)||jsonb_build_object('workflow_state','OUTBOUND','status','OUTBOUND',
    'bundle_count',h.quantity,'total_net_weight',h.net_weight,'lot_no',h.preparation_batch_no,'outbound_no',h.outbound_code,
    'outbound_date',h.planned_load_day,'packing_eligible',false) FROM (${history}) h`;
  }
 }
 const pending=packingWorkspace?"data->>'revision' IS NULL OR data->>'document_date_stale'='true' OR data->>'document_vehicle_stale'='true'":
  "data->>'workflow_state' IN('WAITING','LOADING','READY','DEPARTED_PENDING','DEPARTED_CORRECTION') OR data->>'posted'='false' AND data->>'status' NOT IN('CANCELLED','REVERSED') OR data->>'packing_eligible'='true' AND data->>'revision' IS NULL";
 const {rows}=await c.query(`SELECT data FROM (SELECT live.id,live.created_at,to_jsonb(live) data FROM (${live}) live${archive}) records
  ORDER BY ${require('./business-common.cjs').documentOrder({historical:"data->>'historical_import'='true'",pending})} LIMIT ${size} OFFSET ${bind((page-1)*size)}`,values);
 const customer_options=packingWorkspace?(await c.query(`SELECT DISTINCT cu.id,cu.name
  FROM loading_orders l JOIN copper_customers cu ON cu.id=l.customer_id WHERE ${packingEligible} AND ${scope} ORDER BY cu.name,cu.id`,
  [req.user.id])).rows:includeHistory?(await c.query(`SELECT DISTINCT cu.id,cu.name FROM copper_customers cu WHERE EXISTS(
  SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=cu.project_id AND(s.customer_id IS NULL OR s.customer_id=cu.id))
  ORDER BY cu.name,cu.id`,[req.user.id])).rows:undefined;
 return {customer_options,items:rows.map(({data:r})=>({...r,internal_loading_no:r.code,outbound_no:r.historical_import?r.outbound_no:r.packing_list_no||r.document_no||r.outbound_no})),total,page,page_size:size,state_counts,scope_total:visibleTotal};
}
async function progress(c,req,id){
 const p=await A.planAccess(c,req,id),values=[req.user.id,p.id];
 const valid=`EXISTS(SELECT 1 FROM user_scopes s JOIN locations lc ON lc.warehouse_id=coalesce(s.warehouse_id,lc.warehouse_id) WHERE lc.id=b.location_id AND s.user_id=$1 AND s.project_id=p.project_id AND(s.customer_id IS NULL OR s.customer_id=p.customer_id))`;
 const selected=await LP.enabled(c)?' AND NOT i.plan_removed':'';const rows=(await c.query(`WITH current_assigned AS(SELECT DISTINCT ON(b.id) b.id bundle_id,CASE WHEN wi.final_weighed IS DISTINCT FROM false THEN b.net_weight END net_weight, false shipped,NULL::uuid loading_id FROM reservations r JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id JOIN bundles b ON b.id=r.bundle_id LEFT JOIN lot_work_items wi ON wi.allocation_id=a.id AND wi.bundle_id=b.id WHERE a.plan_id=$2 AND r.released_at IS NULL AND a.workflow_state IS DISTINCT FROM 'CANCELLED' AND b.physical_status='IN_STOCK' AND ${valid}),
 shipped AS(SELECT DISTINCT ON(l.id,i.bundle_id) i.bundle_id,i.original_weight net_weight,true shipped,l.id loading_id FROM loading_items i JOIN loading_orders l ON l.id=i.loading_id JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id JOIN bundles b ON b.id=i.bundle_id WHERE a.plan_id=$2 ${selected} AND (${posted}) AND ${valid}) SELECT * FROM current_assigned UNION ALL SELECT * FROM shipped`,values)).rows;
 const sum=rs=>format(rs.reduce((n,r)=>n+(r.net_weight==null?0n:T.scaled(r.net_weight,6)),0n)),out=rows.filter(r=>r.shipped),unknown=rows.filter(r=>r.net_weight==null).length,outUnknown=out.filter(r=>r.net_weight==null).length,shippedNet=sum(out),remaining=outUnknown?null:T.scaled(p.target_weight,6)-T.scaled(shippedNet,6);
 const related=(await c.query(`SELECT a.id,a.code,a.lot_no,a.workflow_state FROM allocations a WHERE a.plan_id=$1 AND NOT EXISTS(SELECT 1 FROM allocation_items ai JOIN bundles b ON b.id=ai.bundle_id WHERE ai.allocation_id=a.id AND NOT EXISTS(SELECT 1 FROM user_scopes s JOIN locations lc ON lc.id=b.location_id WHERE s.user_id=$2 AND s.project_id=$3 AND(s.customer_id IS NULL OR s.customer_id=$4) AND(s.warehouse_id IS NULL OR s.warehouse_id=lc.warehouse_id))) ORDER BY a.created_at`,[p.id,req.user.id,p.project_id,p.customer_id])).rows;
 const shipmentList=await list(c,{...req,query:{plan_id:p.id}},true);for(const shipment of shipmentList.items){const selected=out.filter(r=>r.loading_id===shipment.id);shipment.plan_net_weight=selected.some(r=>r.net_weight==null)?null:sum(selected);shipment.plan_bundles=selected.length;}
 return {plan_id:p.id,plan_code:p.code,customer_name:p.customer_name,contract_no:p.contract_no,planned_net_weight:p.target_weight,
 prepared_net_weight:unknown?null:sum(rows),prepared_known_net_weight:sum(rows),prepared_bundles:rows.length,unknown_bundles:unknown,
 shipped_net_weight:outUnknown?null:shippedNet,shipped_bundles:out.length,remaining_net_weight:remaining==null?null:(remaining<0n?'-'+format(-remaining):format(remaining)),over_shipped:remaining!=null&&remaining<0n,
 allocations:related,shipments:shipmentList,unit:'MT'};
}
async function revision(c,req,id,archived){
 let version,transport_version;
 if(archived===undefined){
  const d=await detail(c,req,id);
  if(!d.document)throw C.error(409,'请先生成Packing List');
  if(d.document_stale)throw C.error(409,d.document_date_stale?'出库日期已变更，请重新生成单据。旧修订保留。':'计划或运输资料已变更，请重新生成Packing List。旧修订保留。');
  version=d.document.revision;
  transport_version=d.document.transport_version;
 }else{
  if(typeof archived!=='string'||!/^[1-9]\d{0,8}$/.test(archived))throw C.error(400,'单证版本无效');
  const l=await load(c,req,id,false);
  const {rows:[document]}=await c.query(
   'SELECT transport_version,released_for_plan_id FROM packing_list_documents WHERE loading_id=$1',[l.id]);
  if(!l.packing_eligible&&!document?.released_for_plan_id)
   throw generationError('SHIPPING_NOT_ELIGIBLE','只有通过物流经理审批且业务有效的装车单可以生成、预览或下载装箱单。');
  version=Number(archived);
  transport_version=document?.transport_version;
 }
 const r=(await c.query('SELECT * FROM packing_list_revisions WHERE loading_id=$1 AND revision=$2',[id,version])).rows[0];
 if(!r)throw C.error(404,'单证版本不存在');
 if(PL.digest(r.content)!==r.file_sha256)throw C.error(409,'单证文件校验失败');
 return {...r,transport_version};
}
async function download({pool,req,reply}){
 if(!req.user.permissions.includes('inventory:export'))throw C.error(403,'当前账号没有单证下载权限');
 const file=await C.read(pool,c=>revision(c,req,req.params.id,req.query.revision));
 const name=documentFilename(file.snapshot);
 return reply.header('Content-Disposition','attachment; filename="'+name.replace(/[^\x20-\x7e]/g,'_')+'"; filename*=UTF-8\'\''+encodeURIComponent(name)).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(file.content);
}
function documentFilename(snapshot){const batch=snapshot.transport?.shipment_batch_no||snapshot.loading_plan?.shipment_batch_no||(snapshot.lots||[]).join(' + ')||'Batch-not-recorded';return 'Commercial INV+PL '+String(batch).normalize('NFKC').replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g,'_').trim().slice(0,160)+'.xlsx';}
async function register({app,pool,permitted,csrf}){
 app.get('/api/v1/shipping',{preHandler:permitted('load:read')},req=>C.read(pool,c=>list(c,req,true,true)));
 app.get('/api/v1/shipping/loads',{preHandler:permitted('load:read')},req=>C.read(pool,c=>list(c,req,false)));
 app.get('/api/v1/shipping/plans',{preHandler:permitted('plan:read')},req=>C.read(pool,async c=>{const ids=(await c.query('SELECT p.id FROM sales_plans p WHERE EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=p.project_id AND(s.customer_id IS NULL OR s.customer_id=p.customer_id)) ORDER BY p.created_at DESC LIMIT 300',[req.user.id])).rows;return {items:await Promise.all(ids.map(p=>progress(c,req,p.id)))};}));
 app.get('/api/v1/shipping/plans/:id',{preHandler:permitted('plan:read')},req=>C.read(pool,c=>progress(c,req,req.params.id)));
 app.get('/api/v1/shipping/:id/eligibility',{preHandler:permitted('load:read')},req=>C.read(pool,async c=>{const l=await load(c,req,req.params.id,false);return {posted:l.posted,packing_eligible:l.packing_eligible};}));
 app.get('/api/v1/shipping/:id',{preHandler:permitted('load:read')},req=>C.read(pool,c=>detail(c,req,req.params.id)));
 app.get('/api/v1/shipping/:id/packing-list/preview',{preHandler:permitted('load:read')},req=>C.read(pool,async c=>{
   const d=await revision(c,req,req.params.id,req.query.revision);return {revision:d.revision,transport_version:d.transport_version,snapshot:d.snapshot,layout:await PL.preview(d.content)};
 }));
 app.get('/api/v1/shipping/:id/invoice/preview',{preHandler:permitted('load:read')},req=>C.read(pool,async c=>{const d=await revision(c,req,req.params.id,req.query.revision);return {revision:d.revision,layout:await PL.preview(d.content,'INV')};}));
 app.patch('/api/v1/shipping/:id/transport',{preHandler:[permitted('load:write'),permitted('load:read'),csrf]},req=>C.mutate(pool,req,async c=>{
  const l=await load(c,req,req.params.id);await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['packing-list:'+l.id]);
  const old=(await c.query('SELECT * FROM export_transport WHERE loading_id=$1 FOR UPDATE',[l.id])).rows[0],b=req.body||{};if(b.version!==(old?.version||0))throw C.error(409,'运输资料版本已变化，请刷新');
  const linked=await LP.matched(c,l.id),controlled={...(linked?LP.transport(linked):{}),
   ...(linked||l.authorized_correction?{vehicle_no:l.shipping_vehicle_no}:{}),buyer_information:contact(l)};const fields={...old?.fields};if(!b.fields||Array.isArray(b.fields)||typeof b.fields!=='object'||Object.keys(b.fields).some(k=>!transportFields[k]))throw C.error(400,'运输资料字段无效');
  for(const [key,v] of Object.entries(b.fields)){if(typeof v!=='string'||v.length>transportFields[key]||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))throw C.error(400,'运输资料内容无效');if(key==='buyer_information'&&v.trim()!==controlled[key])throw C.error(409,'客户联系信息请在客户档案中维护');if(Object.hasOwn(controlled,key)&&v.trim()!==controlled[key])throw C.error(409,'此信息由装车计划单统一维护，不能单独修改：'+key);fields[key]=v.trim();}
  const reason=C.text(b.reason,'修改原因',1000);if(reason.length<5)throw C.error(400,'修改原因至少5个字');
  const row=(await c.query('INSERT INTO export_transport(loading_id,fields,updated_by) VALUES($1,$2,$3) ON CONFLICT(loading_id) DO UPDATE SET fields=excluded.fields,version=export_transport.version+1,updated_by=excluded.updated_by,updated_at=clock_timestamp() RETURNING loading_id,fields,version,updated_at',[l.id,fields,req.user.id])).rows[0];await C.audit(c,req,'export_transport_updated','loading_orders',l.id,old?{fields:old.fields,version:old.version}:null,{...row,reason});return row;
 }));
 app.post('/api/v1/shipping/:id/packing-list',{preHandler:[permitted('document:generate'),permitted('load:read'),permitted('inventory:export'),csrf]},req=>C.mutate(pool,req,async c=>{
  const l=await load(c,req,req.params.id,true,'GENERATE_SHIPPING_DOCUMENTS');await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['packing-list:'+l.id]);const b=req.body||{},d=await detail(c,req,l.id);
  if(b.expected_revision!==(d.document?.revision||0)||b.transport_version!==d.transport.version)
   throw generationError('SHIPPING_REVISION_CHANGED','单证或运输资料版本已变化，请刷新后重新生成。');
  if(d.generation_blocker?.code==='SHIPPING_TRANSPORT_REQUIRED')throw blockedGeneration(d.generation_blocker);
  if(b.source_signature!==undefined&&b.source_signature!==d.source_signature)
   throw generationError('SHIPPING_SOURCE_CHANGED','计划或装车资料已变化，请刷新核对后重新生成。');
  if(d.generation_blocker)throw blockedGeneration(d.generation_blocker);
  const reason=b.reason===undefined?'根据已审核装车明细生成商业发票与装箱单':C.text(b.reason,'生成原因',1000);if(reason.length<5)throw C.error(400,'生成原因至少5个字');
  const invoice=require('./commercial-invoice.cjs'),commercial_invoice={unit_price_usd:invoice.unitPrice(b.unit_price_usd),freight_price_usd:invoice.freightPrice};
  const revision=(d.document?.revision||0)+1,document_no=d.loading_plan?d.loading_plan.packing_list_no:d.document?.document_no||d.outbound_no+'-PL',snapshot={...d,transport:{...d.transport.fields},document_no,commercial_invoice,include_invoice:true,included_sheets:['INV','PL']};delete snapshot.document;delete snapshot.revisions;delete snapshot.document_stale;delete snapshot.document_date_stale;delete snapshot.document_vehicle_stale;delete snapshot.generation_blocker;
  snapshot.invoice_bank_details=await invoice.bankDetails(c,d.loading_plan);
  const activeTemplate=await require('./packing-templates.cjs').source(c,true);snapshot.template_revision=activeTemplate.revision||0;const rendered=await PL.render(snapshot,activeTemplate.content),file_name=documentFilename(snapshot);
  await c.query('INSERT INTO packing_list_documents(loading_id,document_no,revision,transport_version,generated_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(loading_id) DO UPDATE SET document_no=excluded.document_no,revision=excluded.revision,transport_version=excluded.transport_version,generated_by=excluded.generated_by,generated_at=clock_timestamp()',[l.id,document_no,revision,d.transport.version,req.user.id]);
  await c.query('INSERT INTO packing_list_revisions(loading_id,revision,snapshot,template_sha256,file_sha256,file_name,content,generated_by,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[l.id,revision,snapshot,rendered.template_sha256,rendered.file_sha256,file_name,rendered.buffer,req.user.id,reason]);
  const result={loading_id:l.id,document_no,revision,file_name,file_sha256:rendered.file_sha256,transport_version:d.transport.version,generation_basis:d.generation_basis,source_signature:d.source_signature,commercial_invoice};await C.audit(c,req,'packing_list_generated','loading_orders',l.id,d.document,result);return result;
 }));
 app.get('/api/v1/shipping/:id/packing-list.xlsx',{preHandler:[permitted('load:read'),permitted('inventory:export')]},(req,reply)=>download({pool,req,reply}));
}
module.exports={scope,requiredTransport,register,download,load,detail,progress,list,posted,packingEligible,documentFilename};
