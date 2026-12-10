'use strict';
// Read-only projections of the existing cobalt ledgers. No new workflow or write path.
const B=require('./business-common.cjs'),C=require('./cobalt.cjs'),Reports=require('./cobalt-reports.cjs');
const base='/api/v1/cobalt',allowed=(path,method)=>method==='GET'&&['/overview','/todos','/operations','/departures'].some(s=>path===base+s);
const scope=(customer='p.customer_id')=>`EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=p.project_id AND(s.warehouse_id IS NULL OR s.warehouse_id=p.warehouse_id) AND ${customer==='NULL'?'s.customer_id IS NULL':`(s.customer_id IS NULL OR s.customer_id=${customer})`})`;
const states=['WAITING','LOADING','REVIEW_PENDING','LOADED','DEPARTED','OUTBOUND_PENDING','LOGISTICS_APPROVED','OUTBOUND_CORRECTION','OUTBOUND','CANCELLED'];
async function operations(c,req,departure=false,includeHistory=false,{packingWorkspace=false}={}){
 const q=req.query||{},state=q.state||'',page=Number(q.page||1),search=q.search||'',size=packingWorkspace?Number(q.page_size??50):50;
 const fields=['state','page','search','document_status','customer_id','created_date',...(packingWorkspace?['page_size']:[])];
 if(Object.keys(q).some(k=>!fields.includes(k))||!Number.isInteger(page)||page<1||page>100000||![10,25,50,100].includes(size)||typeof search!=='string'||search.length>160||state&&!states.includes(state))throw B.error(400,'CO_OVERVIEW_FILTER');
 const day='wms_cobalt_outbound_date(l.id)',dateStale=packingWorkspace?
  "(doc.revision IS NOT NULL AND rev.snapshot->>'shipping_date' IS DISTINCT FROM "+day+"::text)":'false';
 if(q.document_status&&!['GENERATED','MISSING'].includes(q.document_status))throw B.error(400,'CO_OVERVIEW_FILTER');
 const transportStale=packingWorkspace?`(rev.snapshot IS NOT NULL AND EXISTS(SELECT 1
  FROM jsonb_each_text(wms_outbound_transport(l.id,true)) f WHERE
  coalesce(rev.snapshot->'transport'->>CASE f.key WHEN 'vehicle_no' THEN 'truck_no' ELSE f.key END,'')<>f.value))`:'false';
 const documentStale='('+dateStale+' OR '+transportStale+')';
 const docFilter=q.document_status?(q.document_status==='GENERATED'?' AND doc.order_id IS NOT NULL AND NOT '+documentStale:' AND (doc.order_id IS NULL OR '+documentStale+')'):'';
 const metalEnabled=await require('./cobalt-metal.cjs').enabled(c),valid=departure?['LOADED','DEPARTED','OUTBOUND_PENDING','LOGISTICS_APPROVED','OUTBOUND_CORRECTION','OUTBOUND']:states,values=[req.user.id,valid,state,search];
 const filters=(q.customer_id?' AND p.customer_id=$'+values.push(B.uuid(q.customer_id)):'')+
  (q.created_date?" AND (l.created_at AT TIME ZONE 'Africa/Lubumbashi')::date=$"+values.push(B.date(q.created_date)):'');
 const revisionJoin=packingWorkspace?'LEFT JOIN co_packing_revisions rev ON rev.order_id=l.id AND rev.revision=doc.revision':'';
 const lifecycle=`CASE WHEN l.status='CANCELLED' THEN 'CANCELLED' ELSE coalesce(e.state,'WAITING') END`,from=`FROM co_loading_orders l JOIN co_loading_plans lp ON lp.id=l.plan_id JOIN co_sales_plans p ON p.id=l.sales_plan_id AND p.product_code=l.product_code JOIN co_preparations b ON b.id=l.preparation_id AND b.product_code=l.product_code JOIN co_customer_profiles customer ON customer.id=p.customer_id LEFT JOIN co_load_executions e ON e.order_id=l.id LEFT JOIN co_departures dep ON dep.id=e.departure_id LEFT JOIN co_outbounds ob ON ob.order_id=l.id ${metalEnabled?'LEFT JOIN co_metal_outbound metal ON metal.outbound_id=ob.id':''} LEFT JOIN co_packing_documents doc ON doc.order_id=l.id ${revisionJoin} LEFT JOIN co_sales_contracts contract ON contract.id=p.contract_id WHERE l.product_code='CO_HYDROXIDE' AND ${scope()} AND ${lifecycle}=ANY($2::text[]) AND($3='' OR ${lifecycle}=$3) AND($4='' OR strpos(lower(l.code||' '||b.preparation_batch_no||' '||customer.name||' '||coalesce(l.transport_snapshot->>'truck_no','')||' '||coalesce(lp.packing_list_no,'')||' '||coalesce(doc.document_no,'')||' '||coalesce(contract.contract_no,'')),lower($4))>0)${docFilter}${filters}`;
 const planFields=packingWorkspace?`lp.code loading_plan_code,
  coalesce((e.confirmed_at AT TIME ZONE 'Africa/Lubumbashi')::date,lp.planned_load_date)::text loading_date,
  coalesce(nullif(ob.snapshot->'order'->'transport_snapshot'->>'transporter',''),nullif(lp.transporter,''),l.transport_snapshot->>'transporter') transporter,
  coalesce(nullif(ob.snapshot->'plan'->>'destination',''),lp.destination) destination,${day}::text outbound_date,${dateStale} document_date_stale,${transportStale} document_transport_stale,`:'';
 const select=`SELECT ${planFields} l.id order_id,l.created_at,l.plan_id,l.code,l.bag_count,l.actual_gross_kg,l.actual_net_kg,l.arecoms_input,l.transport_snapshot,lp.packing_list_no,contract.contract_no,doc.revision packing_revision,doc.document_no,doc.updated_at document_generated_at,p.code sales_plan_code,coalesce(ob.snapshot->'customer'->>'name',customer.name) customer_name,b.preparation_batch_no,${lifecycle} state,dep.departed_at,dep.revision departure_revision,dep.actor_id departure_actor_id,(SELECT display_name FROM users WHERE id=dep.actor_id) departure_actor_name,ob.code outbound_code,ob.posted_at,${metalEnabled?'metal.shipment_status':'NULL::text shipment_status'}`;
 const scopeFrom=from.replace("($3='' OR "+lifecycle+"=$3)",'($3::text IS NOT NULL)');
 const counts=(await c.query('SELECT '+lifecycle+' state,count(*)::int count,count(dep.id)::int departed '+scopeFrom+' GROUP BY '+lifecycle,values)).rows;
 const state_counts=Object.fromEntries(counts.map(r=>[r.state,r.count])),scope_total=counts.reduce((n,r)=>n+r.count,0);
 const matching=state?counts.filter(row=>row.state===state):counts;
 const countFor=key=>matching.find(row=>row.state===key)?.count||0;
 const summary={waiting:countFor('WAITING'),review_pending:countFor('REVIEW_PENDING'),awaiting_departure:countFor('LOADED'),
  departed:matching.reduce((n,r)=>n+r.departed,0),outbound:countFor('OUTBOUND')};
 let total=matching.reduce((n,r)=>n+r.count,0),visibleTotal=scope_total,archive='';
 if(includeHistory){
  const scopeValues=[req.user.id],historySql=require('./historical-backfill.cjs').outboundListSql('CO_HYDROXIDE',q,value=>'$'+scopeValues.push(value));
  const {rows:[{count}]}=await c.query(`SELECT count(*)::int count FROM (${historySql}) h`,scopeValues);
  if(count){state_counts.OUTBOUND=(state_counts.OUTBOUND||0)+count;visibleTotal+=count;}
  if(count&&(!state||state==='OUTBOUND')){
   total+=count;summary.outbound+=count;
   const history=require('./historical-backfill.cjs').outboundListSql('CO_HYDROXIDE',q,value=>'$'+values.push(value));
   archive=` UNION ALL SELECT h.id,h.created_at,to_jsonb(h)||jsonb_build_object('order_id',h.id,'state','OUTBOUND',
    'bag_count',h.quantity,'actual_net_kg',h.net_kg,'transport_snapshot',jsonb_build_object('truck_no',h.vehicle_no)) FROM (${history}) h`;
  }
 }
 const pending=packingWorkspace?"data->>'packing_revision' IS NULL OR data->>'document_date_stale'='true' OR data->>'document_transport_stale'='true'":"data->>'state' NOT IN('OUTBOUND','CANCELLED')";
 const {rows}=await c.query(`SELECT data FROM (SELECT live.order_id id,live.created_at,to_jsonb(live) data FROM (${select} ${from}) live${archive}) records
  ORDER BY ${B.documentOrder({historical:"data->>'historical_import'='true'",pending})} LIMIT ${size} OFFSET ${(page-1)*size}`,values);
 const customer_options=packingWorkspace?(await c.query(`SELECT DISTINCT customer.id,customer.name
  FROM co_loading_orders l JOIN co_sales_plans p ON p.id=l.sales_plan_id
  JOIN co_load_executions e ON e.order_id=l.id JOIN co_customer_profiles customer ON customer.id=p.customer_id
  WHERE l.status<>'CANCELLED' AND e.state='OUTBOUND' AND ${scope()} ORDER BY customer.name,customer.id`,
  [req.user.id])).rows:includeHistory?(await c.query(`SELECT DISTINCT customer.id,customer.name FROM co_sales_plans p
  JOIN co_customer_profiles customer ON customer.id=p.customer_id WHERE ${scope()}
  UNION SELECT DISTINCT customer.id,customer.name FROM co_customer_profiles customer
  JOIN (${require('./historical-backfill.cjs').outboundListSql('CO_HYDROXIDE',{},()=>'$2')}) h ON h.customer_id=customer.id
  ORDER BY name,id`,[req.user.id,'CO_HYDROXIDE'])).rows:undefined;
 return {items:rows.map(row=>row.data),page,total,page_size:size,state_counts,scope_total:visibleTotal,summary,customer_options};
}
async function pendingLoadingMatches(c,req){
 if(!['loading-plan:read','loading-plan:match'].every(permission=>req.user.permissions.includes(permission)))return [];
 const {rows}=await c.query(`SELECT lp.id,lp.code FROM co_loading_plans lp JOIN co_sales_plans p ON p.id=lp.sales_plan_id
  WHERE lp.product_code='CO_HYDROXIDE' AND lp.status='DRAFT' AND NOT EXISTS(
   SELECT 1 FROM export_license_allocations x WHERE x.co_plan_id=lp.id AND x.state='RELEASED')
  AND p.status='OPEN' AND ${scope()} ORDER BY lp.id`,[req.user.id]);
 return rows;
}
async function todos(c,req){
 const items=[],actor=req.user.id,can=p=>req.user.permissions.includes(p),add=(kind,id,document_no,status,href)=>items.push({kind,id,document_no,status,href});
 if(can('co:read')){
  const preps=(await c.query(`SELECT p.*,w.status work_status,w.submitted_by work_submitted_by,w.amendment_status,w.amendment_requested_by,EXISTS(SELECT 1 FROM co_loading_orders l WHERE l.preparation_id=p.id AND l.status IN('WAITING','OUTBOUND')) occupied FROM co_preparations p LEFT JOIN co_work_batches w ON w.preparation_id=p.id WHERE p.product_code='CO_HYDROXIDE' AND ${scope('NULL')} ORDER BY p.created_at,p.id`,[actor])).rows;
  for(const p of preps){const href='/receipts/'+p.id,work='/preparation/'+p.id+'/work';if(['DRAFT','REJECTED'].includes(p.status)&&can('co:submit')&&p.created_by===actor)add('CO_RECEIPT_EDIT',p.id,p.document_no,p.status,href);if(p.intake_flow_version===1&&p.status==='SITE_PENDING'&&can('co:site-review'))add('CO_RECEIPT_SITE',p.id,p.document_no,p.status,href);if(p.status==='PRODUCTION_PENDING'&&can('co:production-review'))add('CO_RECEIPT_PRODUCTION',p.id,p.document_no,p.status,href);if(!(p.status==='RECEIVED'||p.intake_flow_version===2&&['PREPARING','SITE_PENDING','PRODUCTION_PENDING'].includes(p.status))||p.occupied)continue;if(p.work_status==='PREPARING'&&can('co:work-edit'))add('CO_WORK',p.id,p.preparation_batch_no,p.work_status,work);if(p.work_status==='PENDING_COMPLETION_REVIEW'&&can('co:completion-review'))add('CO_COMPLETION_REVIEW',p.id,p.preparation_batch_no,p.work_status,work);if(p.amendment_status==='PENDING'&&can('co:amend-review'))add('CO_AMEND_REVIEW',p.id,p.preparation_batch_no,'AMENDMENT_PENDING',work);}
 }
 for(const p of await pendingLoadingMatches(c,req))add('CO_MATCH',p.id,p.code,'DRAFT','/loading-plans/orders/'+p.id);
 if(can('load:read')){
  const orders=(await c.query(`SELECT l.*,lp.created_by plan_creator,e.state,e.started_by,e.confirmed_by,e.submitted_by,e.logistics_by,dep.actor_id departure_actor_id,EXISTS(SELECT 1 FROM co_load_exceptions x WHERE x.order_id=l.id AND x.state='OPEN') open_exception,EXISTS(SELECT 1 FROM co_loading_reviews r WHERE r.order_id=l.id AND r.status='PENDING') pending_change FROM co_loading_orders l JOIN co_loading_plans lp ON lp.id=l.plan_id JOIN co_sales_plans p ON p.id=l.sales_plan_id LEFT JOIN co_load_executions e ON e.order_id=l.id LEFT JOIN co_departures dep ON dep.id=e.departure_id WHERE l.product_code='CO_HYDROXIDE' AND l.status='WAITING' AND ${scope()} ORDER BY l.id`,[actor])).rows;
  for(const o of orders){const href='/outbounds/'+o.id,s=o.state||'WAITING';if(s==='WAITING'&&!o.pending_change&&can('load:write'))add('CO_LOAD_START',o.id,o.code,s,href);if(s==='LOADING'&&!o.open_exception&&can('load:write'))add('CO_LOAD_CONFIRM',o.id,o.code,s,href);if(s==='REVIEW_PENDING'&&!o.open_exception&&can('load:review'))add('CO_LOAD_REVIEW',o.id,o.code,s,href);if(s==='LOADED'&&can('load:execute'))add('CO_DEPART',o.id,o.code,s,href+'?from=departures');if(['DEPARTED','OUTBOUND_CORRECTION'].includes(s)&&can('load:write'))add('CO_OUTBOUND_SUBMIT',o.id,o.code,s,href);if(s==='OUTBOUND_PENDING'&&can('outbound:logistics-review'))add('CO_LOGISTICS_REVIEW',o.id,o.code,s,href);if(s==='LOGISTICS_APPROVED'&&can('outbound:production-approve'))add('CO_FORMAL_OUTBOUND',o.id,o.code,s,href);}
 }
 if(can('co:loading-review')&&can('loading-plan:read'))for(const r of(await c.query(`SELECT r.id,r.kind,r.requested_by,l.id order_id,l.created_by,lp.id plan_id,lp.created_by plan_creator,l.code FROM co_loading_reviews r JOIN co_loading_orders l ON l.id=r.order_id JOIN co_loading_plans lp ON lp.id=l.plan_id JOIN co_sales_plans p ON p.id=l.sales_plan_id WHERE r.status='PENDING' AND l.status='WAITING' AND l.product_code='CO_HYDROXIDE' AND ${scope()}`,[actor])).rows)add('CO_VEHICLE_REVIEW',r.id,r.code,r.kind,'/loading-plans/orders/'+r.plan_id);
 if(can('load:read')&&can('load:review'))for(const x of(await c.query(`SELECT x.id,x.opened_by,l.id order_id,l.code FROM co_load_exceptions x JOIN co_loading_orders l ON l.id=x.order_id JOIN co_sales_plans p ON p.id=l.sales_plan_id WHERE x.state='OPEN' AND l.status='WAITING' AND l.product_code='CO_HYDROXIDE' AND ${scope()}`,[actor])).rows)add('CO_EXCEPTION',x.id,x.code,'OPEN','/outbounds/'+x.order_id);
 if(can('vehicle-arrival:read')){const vehicles=(await c.query(`SELECT v.id,v.truck_no,v.sales_plan_id,a.id arrival_id FROM co_dispatch_vehicles v JOIN co_sales_plans p ON p.id=v.sales_plan_id LEFT JOIN co_vehicle_arrivals a ON a.dispatch_vehicle_id=v.id AND a.registration_phase='CONFIRMED' AND NOT arrival_legacy_draft(a.product_code,v.id,a.updated_at) WHERE v.product_code='CO_HYDROXIDE' AND v.cancelled_at IS NULL AND p.status='OPEN' AND NOT EXISTS(SELECT 1 FROM historical_sales_arrivals h WHERE h.co_dispatch_id=v.id AND h.plan_id=p.id) AND ${scope()} AND NOT EXISTS(SELECT 1 FROM co_loading_plans lp WHERE lp.arrival_id=a.id AND lp.status IN('DRAFT','MATCHED') AND NOT EXISTS(SELECT 1 FROM export_license_allocations x WHERE x.co_plan_id=lp.id AND x.state='RELEASED'))`,[actor])).rows;for(const v of vehicles){if(!v.arrival_id&&can('vehicle-arrival:write'))add('CO_ARRIVAL',v.id,v.truck_no,'WAITING_ARRIVAL','/loading-plans?vehicle_id='+v.id);if(v.arrival_id&&can('loading-plan:write'))add('CO_ARRIVAL_PLAN',v.arrival_id,v.truck_no,'WAITING_PLAN','/loading-plans/new?sales_plan_id='+v.sales_plan_id+'&arrival_id='+v.arrival_id);}}
 if(items.length>10000)throw B.error(413,'CO_REPORT_LIMIT');return {items};
}
async function register({app,pool,permitted,auth}){
 app.get(base+'/todos',{preHandler:auth},req=>C.readTransaction(pool,async c=>({items:(await require('./cobalt461.cjs').tasks(c,req)).pending})));
 for(const [path,departure]of [['operations',false],['departures',true]])app.get(base+'/'+path,{preHandler:permitted('outbound:read')},req=>C.readTransaction(pool,c=>operations(c,req,departure)));
 app.get(base+'/overview',{preHandler:permitted('dashboard:read')},req=>C.readTransaction(pool,async c=>{const d=await Reports.build(c,req,req.query),taskData=await require('./cobalt461.cjs').tasks(c,req),tasks={items:taskData.pending};const analysis=await require('./overview-analysis.cjs').cobalt(c,req,d),Charts=require('./overview-charts.cjs');
 const chart=Charts.trend(d.outbound,d.window,{dateKey:'posted_at',weightKey:'actual_net_kg',kilograms:true,asOf:d.generated_at,inbound:await require('./overview-inbound.cjs').cobalt(c,req,d.filters,d.window,d.generated_at)});
 const customer_options=(await c.query(`SELECT p.id,p.name FROM co_customer_profiles p WHERE EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=p.project_id AND(s.customer_id IS NULL OR s.customer_id=p.id)) ORDER BY p.name,p.id`,[req.user.id])).rows;
 const historical_imports=await require('./historical-backfill.cjs').overview(c,req,chart,d.filters);return {analysis,customer_options,historical_imports,window:d.window,generated_at:d.generated_at,inventory:d.inventorySummary,shipping:d.shippingSummary,customers:d.customers,trend:d.trend,chart_trend:await Charts.stock(c,req,Charts.addHistory(chart,historical_imports),d.filters,d.generated_at,{co:true}),metal:await require('./cobalt-metal.cjs').enabled(c)?await require('./cobalt-metal.cjs').summary(c,req,d.filters,d.window):null,documents:d.documentSummary,plans:{count:d.execution.length,planned_vehicles:d.execution.reduce((n,p)=>n+p.planned_vehicles,0),dispatched_vehicles:d.execution.reduce((n,p)=>n+p.dispatched_vehicles,0)},todos:tasks.items,alerts:await require('./cobalt461.cjs').alerts(c,req,taskData),historical_inventory_supported:false};}));
}
module.exports={allowed,register,operations,todos,pendingLoadingMatches};
