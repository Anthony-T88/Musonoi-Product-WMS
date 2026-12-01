'use strict';
const B=require('./business-common.cjs'),A=require('./allocations.cjs'),History=require('./historical-sales.cjs');
const {planState}=require('./loading-plans.cjs');
const driverFields={trailer_one:80,trailer_two:80,driver_name:160,passport_no:80,container_no:40};
const noSecondTrailer=(value,field)=>field==='trailer_two'&&/^N\/A$/i.test(String(value??'').normalize('NFKC').replace(/\s+/gu,''));
const enabled=async c=>(await c.query("SELECT to_regclass('vehicle_arrivals') IS NOT NULL ok")).rows[0].ok;
const transport=a=>Object.fromEntries(Object.keys(driverFields).map(k=>[k,a[k]||'']));
const arrivalScope=`v.cancellation_reason IS DISTINCT FROM 'MANUAL_DELETE' AND EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=p.project_id AND s.warehouse_id IS NULL AND(s.customer_id IS NULL OR s.customer_id=p.customer_id))`;
const registrationStates=['WAITING_ARRIVAL','PENDING_CONFIRMATION','WAITING_PLAN','PLANNED','HISTORICAL_ARRIVED','CANCELLED'];
const loadStates=['MATCHED','LOADING','PENDING_OUTBOUND','OUTBOUND'];
const sql=`SELECT v.id dispatch_vehicle_id,
 coalesce(a.registered_at,(SELECT i.created_at FROM sales_dispatch_imports i WHERE i.id=v.import_id)) created_at,
 v.truck_no,v.trailer_no,v.capacity_tonnes,v.transporter dispatch_transporter,v.destination dispatch_destination,
 v.cancelled_at,vk.shipment_month,p.id sales_plan_id,p.code sales_plan_code,p.project_id,p.customer_id,p.contract_id,
 c.name customer_name,k.contract_no,a.id arrival_id,a.version,a.registration_phase,a.updated_at arrival_updated_at,
 a.arrived_at,a.registered_at,a.trailer_one,a.trailer_two,a.driver_name,a.passport_no,a.container_no,
 CASE WHEN g.id IS NOT NULL THEN d.id END plan_document_id,
 coalesce(CASE WHEN g.id IS NOT NULL THEN d.packing_list_no END,h.packing_list_no) packing_list_no,h.source_id historical_source_id,
 registration.state registration_state,CASE WHEN registration.state<>'PLANNED' THEN registration.state
  WHEN progress.state='COMPLETED' THEN 'OUTBOUND'
  WHEN progress.state IN('MATCHED','LOADING','PENDING_OUTBOUND') THEN progress.state
  ELSE 'PLANNED' END arrival_state
 FROM sales_dispatch_vehicle_keys vk JOIN sales_dispatch_vehicles v ON v.id=vk.vehicle_id
 JOIN sales_plans p ON p.id=vk.sales_plan_id JOIN copper_customers c ON c.id=p.customer_id
 LEFT JOIN customer_contracts k ON k.id=p.contract_id
 LEFT JOIN vehicle_arrivals a ON a.dispatch_vehicle_id=v.id AND a.sales_plan_id=p.id
 LEFT JOIN historical_sales_arrivals h ON h.cu_dispatch_id=v.id
 LEFT JOIN loading_plan_documents d ON d.arrival_id=a.id AND d.cancelled_at IS NULL
 LEFT JOIN loading_plan_groups g ON g.id=d.group_id AND g.sales_plan_id=p.id AND g.cancelled_at IS NULL
 LEFT JOIN loading_plan_matches m ON m.document_id=d.id AND g.id IS NOT NULL
 LEFT JOIN loading_orders l ON l.id=m.loading_id
 CROSS JOIN LATERAL (SELECT CASE WHEN v.cancelled_at IS NOT NULL THEN 'CANCELLED'
  WHEN g.id IS NOT NULL THEN 'PLANNED' WHEN h.source_id IS NOT NULL THEN 'HISTORICAL_ARRIVED'
  WHEN a.registration_phase='DRAFT' OR arrival_legacy_draft('CU_CATHODE',v.id,a.updated_at) THEN 'PENDING_CONFIRMATION'
  WHEN a.registration_phase='CONFIRMED' THEN 'WAITING_PLAN' ELSE 'WAITING_ARRIVAL' END state) registration
 CROSS JOIN LATERAL (SELECT ${planState()} state) progress WHERE ${arrivalScope}`;
const arrivalOrder=B.documentOrder({pending:"arrival_state IN('WAITING_ARRIVAL','PENDING_CONFIRMATION','WAITING_PLAN')",id:'dispatch_vehicle_id'});
function arrivalQuery(req,q){
 const month=q.shipment_month||'',status=q.status==='ALL'?'':q.status||'',arrivalDay=q.arrival_date?B.date(q.arrival_date):null;
 if(month&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw B.error(400,'发运月份无效');
 if(status&&![...registrationStates,...loadStates].includes(status))throw B.error(400,'车辆到厂状态无效');
 const stateField=registrationStates.includes(status)?'registration_state':'arrival_state';
 const id=q.vehicle_id?B.uuid(q.vehicle_id):null;
 return {values:[req.user.id,month,q.customer_id||'',q.sales_plan_id||'',status,arrivalDay,B.plateKey(q.truck_no),id],
  sql:'SELECT * FROM ('+sql+" AND($2='' OR vk.shipment_month=$2) AND($3='' OR p.customer_id::text=$3) AND($4='' OR p.id::text=$4)"+
   " AND($8::uuid IS NULL OR v.id=$8)) filtered WHERE ($5='' OR "+stateField+"=$5) AND($6::date IS NULL OR (arrived_at AT TIME ZONE 'Africa/Lubumbashi')::date=$6)"+
   " AND ($7='' OR "+B.plateContains('truck_no','$7')+")"};
}
async function list(c,req,q={}){
 const data=arrivalQuery(req,q);
 return (await c.query(data.sql+' ORDER BY '+arrivalOrder,data.values)).rows;
}
async function listing(c,req){
 const q=req.query||{},data=arrivalQuery(req,q);
 if(q.vehicle_id)return {items:await list(c,req,q)};
 const {rows:months}=await c.query(`SELECT DISTINCT vk.shipment_month
  FROM sales_dispatch_vehicle_keys vk JOIN sales_dispatch_vehicles v ON v.id=vk.vehicle_id
  JOIN sales_plans p ON p.id=vk.sales_plan_id WHERE ${arrivalScope} ORDER BY vk.shipment_month DESC`,[req.user.id]);
 const month_options=months.map(row=>row.shipment_month);
 if(q.page===undefined)return {items:await list(c,req,q),month_options};
 const page=Number(q.page),size=50;
 if(!Number.isInteger(page)||page<1||page>100000)throw B.error(400,'页码无效');
 const {rows:[result]}=await c.query(`WITH matched AS MATERIALIZED (${data.sql}), stats AS (
   SELECT registration_state,count(*)::int n FROM matched GROUP BY registration_state
  ), shown AS (SELECT * FROM matched ORDER BY ${arrivalOrder} LIMIT 50 OFFSET $9)
  SELECT coalesce((SELECT jsonb_agg(shown) FROM shown),'[]'::jsonb) items,
   coalesce((SELECT sum(n)::int FROM stats),0) total,
   coalesce((SELECT jsonb_object_agg(registration_state,n) FROM stats),'{}'::jsonb) state_counts`,[...data.values,(page-1)*size]);
 return {...result,page,page_size:size,month_options};
}
async function resolve(c,req,b,p,old){const id=b.arrival_id||old?.arrival_id;if(!id){if(old&&!old.arrival_required)return null;throw B.error(409,'请先选择已登记到厂、等待创建装车计划的车辆');}const a=(await c.query(`SELECT a.*,v.truck_no,v.cancelled_at,v.transporter dispatch_transporter,v.destination dispatch_destination,arrival_legacy_draft('CU_CATHODE',v.id,a.updated_at) legacy_draft FROM vehicle_arrivals a JOIN sales_dispatch_vehicles v ON v.id=a.dispatch_vehicle_id WHERE a.id=$1 FOR UPDATE OF a,v`,[B.uuid(id)])).rows[0];if(!a||a.sales_plan_id!==p.id||a.cancelled_at)throw B.error(409,'到厂车辆已取消或不属于当前销售计划');if(a.registration_phase!=='CONFIRMED'||a.legacy_draft)throw B.error(409,'车辆到场登记尚未确认，不能创建装车计划');await B.scope(c,req,p.project_id,null,p.customer_id);await History.assertNotArrived(c,req,a.dispatch_vehicle_id);if(b.vehicle_no&&b.vehicle_no.toUpperCase().replace(/[\s-]/g,'')!==a.truck_no.toUpperCase().replace(/[\s-]/g,''))throw B.error(409,'计划车号必须与到厂登记车辆一致');if((await c.query('SELECT 1 FROM loading_plan_documents WHERE arrival_id=$1 AND id IS DISTINCT FROM $2 AND cancelled_at IS NULL',[a.id,old?.id||null])).rowCount)throw B.error(409,'该到厂车辆已创建装车计划');return a;}
async function customer(c,req,id){const x=(await c.query('SELECT * FROM copper_customers WHERE id=$1',[B.uuid(id)])).rows[0];if(!x)throw B.error(404,'客户不存在');await B.scope(c,req,x.project_id,null,x.id);return x;}
function validateArrival(body,draft=false){const f={};for(const [k,n] of Object.entries(driverFields)){const value=body[k]??'';if(typeof value!=='string'||value.length>n||/[\x00-\x1f]/.test(value))throw B.error(400,'车辆登记信息无效');f[k]=noSecondTrailer(value,k)?'N/A':value.trim();if(['trailer_one','driver_name','passport_no'].includes(k)&&!f[k]&&!draft)throw B.error(400,'请填写挂车1、司机全名及司机护照号');}const at=body.arrived_at;if(draft&&!at)return {...f,arrived_at:null};if(typeof at!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(at)||!Number.isFinite(Date.parse(at))||Date.parse(at)>Date.now()+60000)throw B.error(400,'请选择有效的实际到达时间，不得晚于当前时间');f.arrived_at=new Date(at).toISOString();return f;}
function arrivalFields(body,old,cobalt=false){
 const action=body?.action??'CONFIRM';
 if(!['CONFIRM','DRAFT','CLEAR'].includes(action))throw B.error(400,'到场登记操作无效');
 if(old?old.version!==B.version(body.version):body.version!==undefined)throw B.error(409,'到场登记版本已变化，请刷新');
 if(action==='CLEAR'&&(!old||old.registration_phase==='CLEARED'))throw B.error(409,'当前车辆没有可取消的到场登记');
 const values=action==='CLEAR'?{}:body,draft=action!=='CONFIRM';
 const fields=validateArrival(values,draft);
 if(cobalt){
  for(const [key,max] of Object.entries({transporter:160,exception_remark:1000})){
   const value=values[key]??'';
   if(typeof value!=='string'||value.length>max||/[\x00-\x1f]/.test(value))throw B.error(400,'车辆登记信息无效');
   fields[key]=value.trim();
  }
  if(!draft&&!fields.transporter)throw B.error(400,'请填写运输商');
 }
 return {...fields,registration_phase:action==='CLEAR'?'CLEARED':action==='DRAFT'?'DRAFT':'CONFIRMED'};
}
async function assertUniqueArrival(c,req,project,dispatchId,product,fields){
 const normalize=(v,kind)=>noSecondTrailer(v,kind)?'':String(v||'').normalize('NFKC').trim().toLocaleUpperCase('en').replace(kind==='driver_name'?/\s+/gu:/[\s-]+/gu,kind==='driver_name'?' ':'');
 const keys=['trailer_one','trailer_two','driver_name','passport_no'],values=Object.fromEntries(keys.map(k=>[k,normalize(fields[k],k)]));
 const active=(await c.query(`SELECT a.trailer_one,a.trailer_two,a.driver_name,a.passport_no,v.truck_no,cu.name customer_name,
   EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$4 AND s.project_id=p.project_id
    AND s.warehouse_id IS NULL AND (s.customer_id IS NULL OR s.customer_id=p.customer_id)) can_view
  FROM vehicle_arrivals a JOIN sales_plans p ON p.id=a.sales_plan_id
  JOIN sales_dispatch_vehicles v ON v.id=a.dispatch_vehicle_id JOIN copper_customers cu ON cu.id=p.customer_id
  WHERE a.registration_phase='CONFIRMED' AND p.project_id=$1 AND ($3<>'CU_CATHODE' OR a.dispatch_vehicle_id<>$2)
   AND NOT ${History.arrivalExists(false,'v.id')}
   AND NOT EXISTS(SELECT 1 FROM loading_plan_documents d JOIN loading_plan_matches m ON m.document_id=d.id
    JOIN gate_permits g ON g.cu_loading_id=m.loading_id JOIN gate_exits e ON e.permit_id=g.id WHERE d.arrival_id=a.id)
  UNION ALL
  SELECT a.trailer_one,a.trailer_two,a.driver_name,a.passport_no,v.truck_no,cu.name customer_name,
   EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$4 AND s.project_id=p.project_id
    AND(s.warehouse_id IS NULL OR s.warehouse_id=p.warehouse_id) AND(s.customer_id IS NULL OR s.customer_id=p.customer_id)) can_view
  FROM co_vehicle_arrivals a JOIN co_sales_plans p ON p.id=a.sales_plan_id
  JOIN co_dispatch_vehicles v ON v.id=a.dispatch_vehicle_id JOIN co_customer_profiles cu ON cu.id=p.customer_id
  WHERE a.registration_phase='CONFIRMED' AND p.project_id=$1 AND ($3<>'CO_HYDROXIDE' OR a.dispatch_vehicle_id<>$2)
   AND NOT ${History.arrivalExists(true,'v.id')}
   AND NOT EXISTS(SELECT 1 FROM co_loading_orders o JOIN gate_permits g ON g.co_order_id=o.id
    JOIN gate_exits e ON e.permit_id=g.id WHERE o.arrival_id=a.id)`,[project,dispatchId,product,req.user.id])).rows;
 const en=req.user.language_code==='en',labels=en?['Trailer 1','Trailer 2','Driver Full Name','Passport No.']:['挂车1','挂车2','司机全名','护照号'];
 const sameTrailer=values.trailer_one&&values.trailer_one===values.trailer_two;
 const groups=new Map();
 for(const row of active){
  const matches=keys.filter(k=>values[k]&&(k.startsWith('trailer')?
   ['trailer_one','trailer_two'].some(field=>values[k]===normalize(row[field],field)):
   values[k]===normalize(row[k],k)));
  if(!matches.length)continue;
  const pair=row.can_view?JSON.stringify([row.customer_name,row.truck_no]):'';
  if(!groups.has(pair))groups.set(pair,new Set());
  for(const k of matches)groups.get(pair).add(labels[keys.indexOf(k)]);
 }
 const reasons=[...groups].map(([pair,names])=>{
  const fields=[...names].join(en?', ':'、');
  if(!pair)return en?fields+' match another vehicle still on site':fields+'与另一辆尚未出厂的车辆重复';
  const [customer,truck]=JSON.parse(pair);
  return en?fields+' match customer '+customer+', truck '+truck:fields+'与客户「'+customer+'」、车牌「'+truck+'」的到厂记录重复';
 });
 if(sameTrailer)reasons.unshift(en?'Trailer 1 and Trailer 2 have the same plate on this form':'本单挂车1和挂车2车牌相同');
 if(reasons.length)throw B.error(409,reasons.join(en?'. ':'。'));

}
async function register({app,pool,permitted,csrf}){
 app.get('/api/v1/loading-plans/arrivals',{preHandler:permitted('vehicle-arrival:read')},req=>require('./cobalt.cjs').readTransaction(pool,c=>listing(c,req)));
 app.post('/api/v1/loading-plans/arrivals/export',{preHandler:[permitted('vehicle-arrival:read'),permitted('inventory:export'),csrf]},async(req,reply)=>{const q=req.body||{};if(Object.keys(q).some(k=>!['shipment_month','customer_id','status','sales_plan_id','arrival_date','truck_no'].includes(k)))throw B.error(400,'到厂导出筛选无效');return require('./vehicle-arrival-export.cjs').send({pool,req,reply,product:'CU_CATHODE',items:await list(pool,req,q)});});
 app.post('/api/v1/loading-plans/arrivals/:vehicle',{preHandler:[permitted('vehicle-arrival:write'),csrf]},req=>B.mutate(pool,req,async c=>{await c.query('SELECT pg_advisory_xact_lock(21004)');const v=(await c.query('SELECT v.*,k.sales_plan_id,k.shipment_month FROM sales_dispatch_vehicles v JOIN sales_dispatch_vehicle_keys k ON k.vehicle_id=v.id WHERE v.id=$1 FOR UPDATE OF v',[B.uuid(req.params.vehicle)])).rows[0];if(!v||v.cancelled_at)throw B.error(409,'派车车辆不存在或已取消');const p=await A.planAccess(c,req,v.sales_plan_id);if(p.status!=='OPEN')throw B.error(409,'销售计划已关闭');await History.assertNotArrived(c,req,v.id);const old=(await c.query('SELECT * FROM vehicle_arrivals WHERE dispatch_vehicle_id=$1 FOR UPDATE',[v.id])).rows[0];if(old&&(await c.query('SELECT 1 FROM loading_plan_documents WHERE arrival_id=$1 AND cancelled_at IS NULL',[old.id])).rowCount)throw B.error(409,'已创建计划的到厂资料已锁定');const f=arrivalFields(req.body,old);if(f.registration_phase==='CONFIRMED')await assertUniqueArrival(c,req,p.project_id,v.id,'CU_CATHODE',f);const keys=Object.keys(f);const row=old?(await c.query('UPDATE vehicle_arrivals SET '+keys.map((k,i)=>k+'=$'+(i+1)).join(',')+',version=version+1,updated_at=clock_timestamp() WHERE id=$'+(keys.length+1)+' RETURNING *',[...Object.values(f),old.id])).rows[0]:(await c.query('INSERT INTO vehicle_arrivals(dispatch_vehicle_id,sales_plan_id,shipment_month,registered_by,'+keys.join(',')+') VALUES($1,$2,$3,$4,'+keys.map((_,i)=>'$'+(i+5)).join(',')+') RETURNING *',[v.id,p.id,v.shipment_month,req.user.id,...Object.values(f)])).rows[0];await B.audit(c,req,f.registration_phase==='CLEARED'?'vehicle_arrival_cleared':f.registration_phase==='DRAFT'?'vehicle_arrival_draft_saved':old?'vehicle_arrival_updated':'vehicle_arrival_registered','vehicle_arrivals',row.id,old,row);return row;}));
 app.get('/api/v1/customers/:id/transport-book',{preHandler:permitted('loading-plan:read')},async req=>{await customer(pool,req,req.params.id);return {items:(await pool.query('SELECT * FROM customer_transport_book WHERE customer_id=$1 AND active AND field=$2 ORDER BY created_at DESC',[req.params.id,'export_license_no'])).rows};});
 app.post('/api/v1/customers/:id/transport-book',{preHandler:[permitted('loading-plan:write'),csrf]},req=>B.mutate(pool,req,async c=>{await customer(c,req,req.params.id);const b=req.body||{};if(b.field!=='export_license_no')throw B.error(400,'记录簿字段无效');const value=B.text(b.value,'记录内容',160);if(/[\x00-\x1f]/.test(value))throw B.error(400,'记录内容包含无效字符');const row=(await c.query('INSERT INTO customer_transport_book(customer_id,field,value,created_by) VALUES($1,$2,$3,$4) ON CONFLICT(customer_id,field,value) DO UPDATE SET active=true,version=customer_transport_book.version+1,updated_at=now(),updated_by=EXCLUDED.created_by RETURNING *',[req.params.id,b.field,value,req.user.id])).rows[0];await B.audit(c,req,'customer_transport_book_saved','customer_transport_book',row.id,null,row);return row;}));
 for(const method of ['patch','delete'])app[method]('/api/v1/customers/:id/transport-book/:entry',{preHandler:[permitted('loading-plan:write'),csrf]},req=>B.mutate(pool,req,async c=>{await customer(c,req,req.params.id);const old=(await c.query('SELECT * FROM customer_transport_book WHERE id=$1 AND customer_id=$2 AND active AND field=$3 FOR UPDATE',[B.uuid(req.params.entry),req.params.id,'export_license_no'])).rows[0];if(!old)throw B.error(404,'记录不存在');if(old.version!==B.version(req.body?.version))throw B.error(409,'记录已变化，请刷新');const value=method==='patch'?B.text(req.body.value,'记录内容',160):old.value;if(/[\x00-\x1f]/.test(value))throw B.error(400,'记录内容包含无效字符');if(method==='patch'&&(await c.query('SELECT 1 FROM customer_transport_book WHERE customer_id=$1 AND field=$2 AND value=$3 AND id<>$4',[old.customer_id,old.field,value,old.id])).rowCount)throw B.error(409,'记录内容重复，请选择已有记录');const row=(await c.query('UPDATE customer_transport_book SET value=$1,active=$2,version=version+1,updated_at=now(),updated_by=$3 WHERE id=$4 RETURNING *',[value,method!=='delete',req.user.id,old.id])).rows[0];await B.audit(c,req,method==='delete'?'customer_transport_book_deleted':'customer_transport_book_edited','customer_transport_book',old.id,old,row);return row;}));

}
module.exports={enabled,register,list,resolve,transport,validateArrival,arrivalFields,assertUniqueArrival};
