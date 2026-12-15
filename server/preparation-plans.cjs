'use strict';

const B=require('./business-common.cjs'),C=require('./cobalt.cjs');
const cobalt=req=>req.productCode==='CO_HYDROXIDE';
const stateLabels=['DRAFT','PENDING','APPROVED','REJECTED','CANCELLED'];
const canCreate=req=>req.user.permissions.includes('preparation-plan:write');
const canReview=req=>req.user.permissions.includes('preparation-plan:review');
const canStart=req=>req.user.permissions.includes(cobalt(req)?'co:create':'allocation:write');
function assertRead(user,product){
 const startPermission=product==='CO_HYDROXIDE'?'co:create':'allocation:write';
 if(!user.permissions.includes('plan:read')&&!user.permissions.includes(startPermission)&&!canReview({user}))throw B.error(403,'备货计划超出授权');
}
const read=async req=>assertRead(req.user,req.productCode);
function assertCreate(user){if(!canCreate({user}))throw B.error(403,'当前账号无权创建备货计划');}
const cobaltBase='/api/v1/cobalt/preparation-plans';
const allowed=(path,method)=>method==='GET'&&['/operations/status','/occupied','/progress','/warehouses'].some(s=>path===cobaltBase+s)||
 method==='POST'&&['/batch','/batch/preview','/batch/submit','/batch/approve'].some(s=>path===cobaltBase+s)||
 /^\/api\/v1\/cobalt\/preparation-plans(?:\/[0-9a-f-]{36}(?:\/(?:submit|approve|reject|cancel|month-change\/(?:request|approve|reject)))?)?$/i.test(path)&&['GET','POST','PATCH'].includes(method);

const visibility="p.product_code=$2 AND EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=p.project_id AND (s.customer_id IS NULL OR s.customer_id=p.customer_id) AND (p.warehouse_id IS NULL OR s.warehouse_id IS NULL OR s.warehouse_id=p.warehouse_id))";
const CoBatch=require('./cobalt-batch-number.cjs');
const planSales='FROM preparation_plans p LEFT JOIN sales_plans cu ON cu.id=p.cu_sales_plan_id LEFT JOIN co_sales_plans co ON co.id=p.co_sales_plan_id';
const ready=`p.state='APPROVED' AND p.allocation_id IS NULL AND p.co_preparation_id IS NULL
 AND (p.allocate_at_loading AND p.sales_plan_id IS NULL OR coalesce(cu.status,co.status)='OPEN') AND NOT EXISTS(SELECT 1 FROM sales_plan_approvals a
 WHERE a.plan_id=p.sales_plan_id AND a.product_code=p.product_code AND a.state<>'APPROVED')`;
const projection=`SELECT p.*,coalesce(cu.code,co.code) sales_plan_no,coalesce(ck.contract_no,ok.contract_no) contract_no,
 coalesce(cu.preparation_month,co.shipment_month) sales_shipment_month,customer.name customer_name,r.batch_no reversal_batch_no,
 coalesce(allocation.workflow_state,allocation.status,CASE WHEN receipt.status='RECEIVED' THEN coalesce(work.status,receipt.status) ELSE receipt.status END) work_state
 ${planSales} LEFT JOIN preparation_reversals r ON r.id=p.reversal_id LEFT JOIN customers customer ON customer.id=p.customer_id
 LEFT JOIN customer_contracts ck ON ck.id=cu.contract_id LEFT JOIN co_sales_contracts ok ON ok.id=co.contract_id
 LEFT JOIN allocations allocation ON allocation.id=p.allocation_id LEFT JOIN co_preparations receipt ON receipt.id=p.co_preparation_id
 LEFT JOIN co_work_batches work ON work.preparation_id=receipt.id`;
const params=req=>[req.user.id,req.productCode];
async function pendingWorkCount(c,req,{project_id=null,warehouse_id=null,customer_id=null,created_date=null,search=''}={}){
 const {rows:[count]}=await c.query(`SELECT count(*)::int n ${planSales} WHERE ${visibility} AND ${ready}
  AND ($3::uuid IS NULL OR p.project_id=$3) AND ($4::uuid IS NULL OR p.warehouse_id IS NULL OR p.warehouse_id=$4)
  AND ($5::uuid IS NULL OR p.customer_id=$5) AND ($6::date IS NULL OR (p.created_at AT TIME ZONE 'Africa/Lubumbashi')::date=$6)
  AND ($7='' OR strpos(lower(p.batch_no),lower($7))>0)`,[...params(req),project_id,warehouse_id,customer_id,created_date,search]);
 return count.n;
}
async function access(c,req,id,lock=false){
 const {rows:[plan]}=await c.query(projection+' WHERE '+visibility+' AND p.id=$3'+(lock?' FOR UPDATE OF p':''),[...params(req),B.uuid(id)]);
 if(!plan)throw B.error(404,'备货计划不存在或超出授权范围');
 return plan;
}
async function sales(c,req,id,lock=false){
 const plan=cobalt(req)?await require('./cobalt-sales.cjs').access(c,req,'plan',id,lock):await require('./allocations.cjs').planAccess(c,req,id,lock);
 const {rows:[approval]}=await c.query('SELECT state FROM sales_plan_approvals WHERE product_code=$1 AND plan_id=$2',[req.productCode,plan.id]);
 if(plan.status!=='OPEN'||approval&&approval.state!=='APPROVED')throw B.error(409,'请选择已获批且执行中的销售计划');
 return plan;
}
function fields(body,keys){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!keys.includes(key)))throw B.error(400,'备货计划参数无效');
}
function actions(req,plan){
 const editable=canCreate(req)&&req.user.id===plan.created_by&&['DRAFT','REJECTED'].includes(plan.state);
 const awaitingWork=plan.state==='APPROVED'&&!plan.allocation_id&&!plan.co_preparation_id;
 return {edit:editable,submit:editable,review:canReview(req)&&plan.state==='PENDING',
  cancel:canReview(req)&&(awaitingWork||plan.state==='PENDING')||canCreate(req)&&req.user.id===plan.created_by&&['DRAFT','REJECTED','PENDING'].includes(plan.state),start:canStart(req)&&awaitingWork};
}
async function event(c,req,plan,action,reason='',before=null){
 await c.query('INSERT INTO preparation_plan_events(plan_id,action,actor_id,reason,allocation_id,co_preparation_id) VALUES($1,$2,$3,$4,$5,$6)',[plan.id,action,req.user.id,reason,plan.allocation_id,plan.co_preparation_id]);
 await B.audit(c,req,'preparation_plan_'+action.toLowerCase(),'preparation_plans',plan.id,before,
  {product_code:plan.product_code,project_id:plan.project_id,customer_id:plan.customer_id,state:plan.state,version:plan.version,reason});
}
async function monthChangeBlock(c,req,plan){
 if(plan.allocate_at_loading)return 'LOADING_ASSIGNMENT';
 if(plan.state!=='APPROVED')return 'PLAN_NOT_APPROVED';
 if(['CANCELLED','WITHDRAWN','REVERSED','PARTIAL','FULFILLED'].includes(plan.work_state))return 'WORK_UNAVAILABLE';
 const co=cobalt(req),workId=co?plan.co_preparation_id:plan.allocation_id;
 if(!workId)return null;
 const sql=co?"SELECT 1 FROM co_loading_plans WHERE preparation_id=$1 AND status<>'CANCELLED' UNION ALL SELECT 1 FROM co_loading_orders WHERE preparation_id=$1 AND status<>'CANCELLED' LIMIT 1":
  "SELECT 1 FROM loading_plan_lots pl JOIN loading_plan_documents d ON d.id=pl.document_id WHERE pl.allocation_id=$1 AND d.cancelled_at IS NULL UNION ALL SELECT 1 FROM loading_orders l WHERE l.status NOT IN ('CANCELLED','REVERSED') AND coalesce(l.workflow_state,'') NOT IN ('REJECTED','CANCELLED') AND (l.allocation_id=$1 OR EXISTS(SELECT 1 FROM loading_order_lots ll WHERE ll.loading_id=l.id AND ll.allocation_id=$1)) LIMIT 1";
 return (await c.query(sql,[workId])).rowCount?'OUTBOUND_ACTIVE':null;
}
async function monthTarget(c,req,plan,month,lock=false){
 const co=cobalt(req),table=co?'co_sales_plans':'sales_plans',monthField=co?'shipment_month':'preparation_month';
 const {rows}=await c.query(`SELECT target.id FROM ${table} target JOIN ${table} current_plan ON current_plan.id=$1
  WHERE target.project_id=current_plan.project_id AND target.customer_id=current_plan.customer_id
   AND target.contract_id IS NOT DISTINCT FROM current_plan.contract_id
   AND target.${monthField}=$2 AND target.status='OPEN' AND ux10_sales_ready($3,target.id)
   ${co?'AND target.warehouse_id=current_plan.warehouse_id':''}
  ORDER BY target.id LIMIT 2${lock?' FOR UPDATE OF target':''}`,[plan.sales_plan_id,month,req.productCode]);
 if(rows.length!==1)throw B.error(409,rows.length?'目标月份有多个符合条件的销售计划':'目标月份没有同客户、合同及仓库且已获批的销售计划');
 return sales(c,req,rows[0].id);
}
async function changeMonth(c,req,id,operation){
 const body=req.body,request=operation==='request',approve=operation==='approve';
 fields(body,request?['version','month','reason']:['request_id','reason']);
 // Copper uses the inventory transaction lock. Cobalt loading plans also lock their preparation row.
 const initial=cobalt(req)?await access(c,req,id):null;
 if(initial?.co_preparation_id)await c.query('SELECT id FROM co_preparations WHERE id=$1 FOR UPDATE',[initial.co_preparation_id]);
 const plan=await access(c,req,id,true);
 if(initial&&initial.co_preparation_id!==plan.co_preparation_id)throw B.error(409,'备货计划状态或版本已变化');
 if((request||approve)&&await monthChangeBlock(c,req,plan))throw B.error(409,'当前批次状态不允许变更备货月份');
 if(request){
  if(plan.version!==B.version(body.version))throw B.error(409,'备货计划状态或版本已变化');
  const month=body.month,reason=B.text(body.reason,'变更原因',1000);
  if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month===plan.shipment_month&&month===plan.sales_shipment_month)throw B.error(400,'请选择需要调整备货或销售归属的有效月份');
  const target=await monthTarget(c,req,plan,month);
  const {rows:[change]}=await c.query("INSERT INTO preparation_plan_month_changes(plan_id,old_month,new_month,reason,requested_by,source_sales_plan_id,target_sales_plan_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(plan_id) WHERE state='PENDING' DO NOTHING RETURNING *",[id,plan.shipment_month,month,reason,req.user.id,plan.sales_plan_id,target.id]);
  if(!change)throw B.error(409,'已有待审批的备货月份变更申请');
  await B.audit(c,req,'preparation_plan_month_change_requested','preparation_plans',id,{shipment_month:change.old_month},
   {product_code:plan.product_code,shipment_month:change.new_month,sales_plan_id:target.id,reason:change.reason});
 }else{
  const {rows:[change]}=await c.query("SELECT * FROM preparation_plan_month_changes WHERE id=$1 AND plan_id=$2 AND state='PENDING' FOR UPDATE",[B.uuid(body.request_id),id]);
  if(!change||approve&&change.old_month!==plan.shipment_month)throw B.error(409,'备货月份变更申请或原月份已变化');
  const reason=!approve||body.reason?B.text(body.reason,'审批意见',1000):'';
  const target=approve?await monthTarget(c,req,plan,change.new_month,true):null;
  if(approve){
   if((change.source_sales_plan_id&&change.source_sales_plan_id!==plan.sales_plan_id)||(change.target_sales_plan_id&&change.target_sales_plan_id!==target.id))throw B.error(409,'关联销售计划已变化，请重新申请');
   if(cobalt(req)){
    await c.query('UPDATE preparation_plans SET shipment_month=$2,co_sales_plan_id=$3,version=version+1 WHERE id=$1',[id,change.new_month,target.id]);
   }else{
    await c.query('SELECT reassign_copper_preparation_month($1,$2,$3,$4)',[id,target.id,change.id,req.user.id]).catch(err=>{
     if(err.message==='PREPARATION_MONTH_TARGET_CAPACITY')throw B.error(409,'目标销售计划的批次数或净重额度不足');
     if(err.code==='23514')throw B.error(409,'备货批次或目标销售计划已变化，请刷新后核对');
     throw err;
    });
   }
  }
  await c.query('UPDATE preparation_plan_month_changes SET state=$2,reviewed_by=$3,reviewed_at=clock_timestamp(),review_note=$4 WHERE id=$1',
   [change.id,approve?'APPROVED':'REJECTED',req.user.id,reason]);
  await B.audit(c,req,'preparation_plan_month_change_'+(approve?'approved':'rejected'),'preparation_plans',id,
   {shipment_month:change.old_month,sales_plan_id:plan.sales_plan_id},{product_code:plan.product_code,shipment_month:approve?change.new_month:change.old_month,sales_plan_id:target?.id||plan.sales_plan_id,reason});
 }
 return detail(c,req,id);
}
async function detail(c,req,id){
 const plan=await access(c,req,id);
 const {rows:events}=await c.query('SELECT e.action,e.reason,e.occurred_at,e.allocation_id,e.co_preparation_id,e.loading_plan_id,r.id reversal_id,u.display_name actor FROM preparation_plan_events e JOIN users u ON u.id=e.actor_id LEFT JOIN preparation_reversals r ON r.original_plan_id=e.plan_id AND r.state=\'APPROVED\' AND e.action=\'FINAL_REVERSE\' WHERE e.plan_id=$1 ORDER BY e.occurred_at DESC,e.id',[id]);
 const {rows:monthChanges}=await c.query('SELECT m.id,m.old_month,m.new_month,m.state,m.reason,m.requested_at,m.reviewed_at,m.review_note, requester.display_name requester,reviewer.display_name reviewer FROM preparation_plan_month_changes m JOIN users requester ON requester.id=m.requested_by LEFT JOIN users reviewer ON reviewer.id=m.reviewed_by WHERE m.plan_id=$1 ORDER BY m.requested_at DESC,m.id',[id]);
 const block=await monthChangeBlock(c,req,plan),pendingMonthChange=monthChanges.some(change=>change.state==='PENDING');
 return {...plan,actions:{...actions(req,plan),request_month:canCreate(req)&&!block&&!pendingMonthChange,
  approve_month:canReview(req)&&!block&&pendingMonthChange,reject_month:canReview(req)&&pendingMonthChange},events,monthChanges,monthChangeBlock:block};
}
async function monthlyProgress(c,req){
 const month=req.query?.month;
 if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw B.error(400,'备货月份无效');
 const co=cobalt(req),plans=co?'co_sales_plans':'sales_plans',monthField=co?'shipment_month':'preparation_month';
 const work=co?`
  SELECT w.co_sales_plan_id plan_id,coalesce(sum(bw.actual_net_kg),0)/1000 assigned,
   count(*) FILTER(WHERE bw.actual_net_kg IS NULL) unknown FROM preparation_plans w
  JOIN co_preparations p ON p.id=w.co_preparation_id AND p.status<>'WITHDRAWN'
  LEFT JOIN co_bags b ON b.preparation_id=p.id LEFT JOIN co_bag_work bw ON bw.bag_id=b.id
  WHERE w.co_sales_plan_id IN (SELECT id FROM sales) AND w.state IN('PENDING','APPROVED')
    AND NOT EXISTS(SELECT 1 FROM co_loading_orders o WHERE o.preparation_id=p.id AND o.status='OUTBOUND')
  GROUP BY w.co_sales_plan_id`:`SELECT NULL::uuid plan_id,0::numeric assigned,0::bigint unknown WHERE false`;
 const historicalShipmentScope=`EXISTS(SELECT 1 FROM historical_backfills h JOIN user_scopes u ON u.project_id=h.project_id WHERE h.source_id=sales_invoice_shipments.historical_source_id AND u.user_id=$1 AND (u.warehouse_id IS NULL OR u.warehouse_id=h.warehouse_id) AND (u.customer_id IS NULL OR u.customer_id=coalesce(h.customer_id,s.customer_id)))`;
 const weights=co?`SELECT s.id,s.customer_id,s.status,s.target_weight planned,s.target_weight maximum,
  coalesce(sh.posted,0) posted,coalesce(w.assigned,0) assigned,coalesce(w.unknown,0)>0 OR coalesce(sh.unknown,0)>0 unknown
  FROM sales s LEFT JOIN cobalt_work w ON w.plan_id=s.id LEFT JOIN LATERAL (
    SELECT sum(net_mt) posted,sum(unknown_packages) unknown FROM sales_invoice_shipments
    WHERE product_code=$2 AND plan_id=s.id AND (historical_source_id IS NULL OR ${historicalShipmentScope})
  ) sh ON true`:`SELECT s.id,s.customer_id,s.status,s.target_weight planned,(p.value->>'maximum_weight')::numeric maximum,
  (p.value->>'outbound_net_weight')::numeric+coalesce(sh.posted,0) posted,(p.value->>'assigned_net_weight')::numeric assigned,
  (p.value->>'unknown_bundles')::integer>0 OR coalesce(sh.unknown,0)>0 unknown
  FROM sales s CROSS JOIN LATERAL (SELECT v265_plan_progress(s.id) value) p LEFT JOIN LATERAL (
    SELECT sum(net_mt) posted,sum(unknown_packages) unknown FROM sales_invoice_shipments
    WHERE product_code=$2 AND plan_id=s.id AND historical_source_id IS NOT NULL AND ${historicalShipmentScope}
  ) sh ON true`;
 const done=co?"receipt.status='RECEIVED' AND work.status='COMPLETED'":"allocation.workflow_state IN('PREPARED','PARTIAL','FULFILLED')";
 const {rows}=await c.query(`WITH sales AS MATERIALIZED (
  SELECT s.id,s.customer_id,s.status,s.target_weight FROM ${plans} s
  WHERE s.${monthField}=$3 AND EXISTS(SELECT 1 FROM user_scopes u WHERE u.user_id=$1 AND u.project_id=s.project_id
    AND (u.customer_id IS NULL OR u.customer_id=s.customer_id)${co?' AND (u.warehouse_id IS NULL OR u.warehouse_id=s.warehouse_id)':''})
    AND NOT EXISTS(SELECT 1 FROM sales_plan_approvals a WHERE a.plan_id=s.id AND a.product_code=$2 AND a.state<>'APPROVED')
 ), cobalt_work AS (${work}), weights AS MATERIALIZED (${weights}),
 unstarted AS (SELECT DISTINCT p.sales_plan_id FROM preparation_plans p WHERE ${visibility}
  AND p.sales_plan_id IN(SELECT id FROM sales) AND p.state IN('PENDING','APPROVED')
  AND p.allocation_id IS NULL AND p.co_preparation_id IS NULL),
 quota AS (SELECT w.customer_id,sum(w.planned) planned,sum(w.maximum) maximum,sum(w.posted) posted,sum(w.assigned) assigned,
  count(*) FILTER(WHERE w.status='OPEN' AND (w.unknown OR u.sales_plan_id IS NOT NULL OR w.maximum IS NULL))::int awaiting,
  sum(greatest(w.maximum-w.posted-w.assigned,0)) FILTER(WHERE w.status='OPEN' AND w.maximum IS NOT NULL) available,
  sum(greatest(w.posted+w.assigned-w.maximum,0)) overage
  FROM weights w LEFT JOIN unstarted u ON u.sales_plan_id=w.id GROUP BY w.customer_id),
 counts AS (SELECT p.customer_id,count(*)::int valid,count(*) FILTER(WHERE ${done})::int complete
  FROM preparation_plans p LEFT JOIN allocations allocation ON allocation.id=p.allocation_id
  LEFT JOIN co_preparations receipt ON receipt.id=p.co_preparation_id
  LEFT JOIN co_work_batches work ON work.preparation_id=receipt.id
  WHERE ${visibility} AND p.shipment_month=$3 AND p.state IN('PENDING','APPROVED') GROUP BY p.customer_id)
 SELECT t.customer_id,c.name customer_name,coalesce(valid,0) valid,coalesce(complete,0) complete,
   planned::text,maximum::text,posted::text,assigned::text,coalesce(awaiting,0) awaiting,available::text,overage::text
 FROM (SELECT * FROM quota FULL JOIN counts USING(customer_id)) t JOIN customers c ON c.id=t.customer_id ORDER BY c.name,c.id`,[...params(req),month]);
 return {month,items:rows};
}
async function list(c,req){
 const query=req.query||{},state=query.state||'',search=query.search?B.text(query.search,'查找计划',160):'',page=Number(query.page||1);
 if((state&&!stateLabels.includes(state))||!Number.isInteger(page)||page<1||page>100000)throw B.error(400,'备货计划筛选条件无效');
 const executable=query.executable==='1';
 if(executable&&!canStart(req))throw B.error(403,'当前岗位无权创建备货单');
 const batch=query.batch_no?B.text(query.batch_no,'批次号',160):'',salesNo=query.sales_plan_no?B.text(query.sales_plan_no,'销售计划号',160):'';
 const month=query.shipment_month||'',customer=query.customer_id?B.uuid(query.customer_id):null;
 if(month&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw B.error(400,'发运月无效');
 const where=' WHERE '+visibility+
  " AND ($3::text='' OR p.state=$3) AND ($4::text='' OR strpos(lower(concat_ws(' ',p.batch_no,cu.code,co.code,customer.name)),lower($4))>0 OR p.batch_no ~* $9)"+
  " AND ($5='' OR strpos(lower(p.batch_no),lower($5))>0 OR p.batch_no ~* $10) AND ($6='' OR strpos(lower(coalesce(cu.code,co.code)),lower($6))>0)"+
  " AND ($7='' OR p.shipment_month=$7) AND ($8::uuid IS NULL OR p.customer_id=$8)"+(executable?' AND '+ready:'');
 const values=[...params(req),state,search,batch,salesNo,month,customer];
 const aliases=cobalt(req)?[CoBatch.aliasPattern(search),CoBatch.aliasPattern(batch)]:[null,null];
 const {rows}=await c.query(projection+where+' ORDER BY '+B.documentOrder({pending:"p.state='PENDING' OR (p.state='APPROVED' AND p.allocation_id IS NULL AND p.co_preparation_id IS NULL)",created:'p.created_at',id:'p.id'})+' LIMIT 50 OFFSET $11',[...values,...aliases,(page-1)*50]);
 const {rows:[total]}=await c.query('SELECT count(*)::int n FROM ('+projection+where+') results',[...values,...aliases]);
 const customers=executable?[]:(await c.query('SELECT DISTINCT customer.id,customer.name FROM preparation_plans p JOIN customers customer ON customer.id=p.customer_id WHERE '+visibility+' ORDER BY customer.name,customer.id',params(req))).rows;
 return {items:rows.map(plan=>({...plan,actions:actions(req,plan)})),customers,can_create:canCreate(req),page,total:total.n,page_size:50};
}
const batchLimit=100;
async function occupied(c,req){
 const query=req.query||{},search=query.search?B.text(query.search,'查找批次或客户',160):'',page=Number(query.page||1);
 if(!Number.isSafeInteger(page)||page<1||page>100000)throw B.error(400,'备货计划筛选条件无效');
 const work=cobalt(req)?`
  SELECT w.preparation_batch_no batch_no,coalesce(p.customer_id,sale.customer_id) customer_id,
   w.project_id,w.warehouse_id,coalesce(p.shipment_month,sale.shipment_month) shipment_month,
   coalesce(work.status,w.status) state,CASE WHEN p.id IS NULL THEN 'HISTORICAL_WORK' ELSE 'WORK' END source
  FROM co_preparations w LEFT JOIN preparation_plans p ON p.co_preparation_id=w.id
  LEFT JOIN co_work_batches work ON work.preparation_id=w.id
  LEFT JOIN LATERAL (SELECT s.customer_id,s.shipment_month FROM co_loading_orders l
   JOIN co_sales_plans s ON s.id=l.sales_plan_id WHERE l.preparation_id=w.id AND l.status<>'CANCELLED'
   ORDER BY l.created_at DESC,l.id LIMIT 1) sale ON true WHERE w.status<>'WITHDRAWN'`:`
  SELECT w.lot_no batch_no,sale.customer_id,sale.project_id,location.warehouse_id,
   coalesce(p.shipment_month,sale.preparation_month) shipment_month,
   coalesce(w.workflow_state,w.status) state,CASE WHEN p.id IS NULL THEN 'HISTORICAL_WORK' ELSE 'WORK' END source
  FROM allocations w JOIN sales_plans sale ON sale.id=w.plan_id
  LEFT JOIN preparation_plans p ON p.allocation_id=w.id LEFT JOIN locations location ON location.id=w.planned_location_id
  WHERE w.lot_no IS NOT NULL AND NOT copper_preparation_batch_reusable(w.workflow_state,w.status,w.cancellation_observation)
   AND copper_reusable_cancelled_correction(w.id) IS NULL`;
 const {rows}=await c.query(`WITH lots AS (
   SELECT batch_no,customer_id,project_id,warehouse_id,shipment_month,state,'PLAN' source
   FROM preparation_plans WHERE product_code=$2 AND state<>'CANCELLED' AND allocation_id IS NULL AND co_preparation_id IS NULL
   UNION ALL ${work}
  ), visible AS (
   SELECT DISTINCT ON (x.batch_no) x.batch_no,x.shipment_month,x.state,x.source,customer.name customer_name
   FROM lots x LEFT JOIN customers customer ON customer.id=x.customer_id
   WHERE EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=x.project_id
    AND (s.customer_id IS NULL OR s.customer_id=x.customer_id)
    AND (s.warehouse_id IS NULL OR s.warehouse_id=x.warehouse_id OR ($2='CU_CATHODE' AND x.source='PLAN')))
   ORDER BY x.batch_no,(x.source='PLAN'),x.customer_id
  ) SELECT * FROM visible WHERE $3='' OR strpos(lower(concat_ws(' ',batch_no,customer_name)),lower($3))>0 OR batch_no ~* $5
  ORDER BY batch_no LIMIT 26 OFFSET $4`,[...params(req),search,(page-1)*25,cobalt(req)?CoBatch.aliasPattern(search):null]);
 return {items:rows.slice(0,25),page,has_next:rows.length>25};
}
function batchItems(req){
 fields(req.body,['items','submit']);
 if(req.body.submit!==undefined&&typeof req.body.submit!=='boolean')throw B.error(400,'提交审核参数无效');
 if(!Array.isArray(req.body.items)||!req.body.items.length||req.body.items.length>batchLimit)throw B.error(400,'每批须有 1 至 100 行备货计划');
 return req.body.items;
}
async function evaluateBatch(c,req){
 const items=batchItems(req),counts=new Map(),batchKey=value=>typeof value==='string'?
  (cobalt(req)&&CoBatch.canonical(value)||value.trim().toUpperCase()):'';
 for(const item of items){
  const lot=batchKey(item?.batch_no);
  if(lot)counts.set(lot,(counts.get(lot)||0)+1);
 }
 const results=[];
 for(const [index,item] of items.entries()){
  try{
   if(typeof item?.batch_no==='string'&&counts.get(batchKey(item.batch_no))>1)
    throw B.error(400,'录入表内重复');
   await save(c,req,null,item,{preview:true});
   results.push({index,error:null});
  }catch(e){
   if(!e.statusCode||e.statusCode>=500)throw e;
   results.push({index,error:e.message,status:e.statusCode});
  }
 }
 return results;
}
async function saveBatch(c,req){
 const items=batchItems(req),blocked=(await evaluateBatch(c,req)).find(row=>row.error);
 if(blocked)throw B.error(blocked.status,'第 '+(blocked.index+1)+' 行：'+blocked.error);
 for(const id of [...new Set(items.filter(item=>item.sales_plan_id).map(item=>item.sales_plan_id.toLowerCase()))].sort())await sales(c,req,id,true);
 const ordered=items.map((item,index)=>({item,index})).sort((a,b)=>
  a.item.batch_no.trim().toUpperCase().localeCompare(b.item.batch_no.trim().toUpperCase()));
 const saved=[];
 for(const {item,index} of ordered){
  try{
   const draft=await save(c,req,null,item,{bulk:true});
   const result=req.body.submit?await transition(c,req,draft.id,'submit',{version:draft.version}):draft;
   saved[index]={id:result.id,batch_no:result.batch_no,state:result.state};
  }catch(e){if(e.statusCode&&e.statusCode<500)throw B.error(e.statusCode,'第 '+(index+1)+' 行：'+e.message);throw e;}
 }
 return {items:saved};
}
async function save(c,req,id=null,body=req.body,{preview=false,bulk=false}={}){
 if(!canCreate(req))throw B.error(403,'当前账号无权创建和修改备货计划');
 fields(body,id?['sales_plan_id','customer_id','batch_no','shipment_month','warehouse_id','allocate_at_loading','version']:['sales_plan_id','customer_id','batch_no','shipment_month','warehouse_id','allocate_at_loading','reversal_id']);
 const prior=id?await access(c,req,id,true):null;
 if(prior&&(!actions(req,prior).edit||prior.version!==B.version(body.version)))throw B.error(409,'备货计划状态或版本已变化');
 const co=cobalt(req),unassigned=body.allocate_at_loading===true;
 if(body.allocate_at_loading!==undefined&&typeof body.allocate_at_loading!=='boolean')throw B.error(400,'待分配参数无效');
 if(unassigned&&(!co||body.sales_plan_id||body.customer_id||body.shipment_month||prior?.reversal_id||body.reversal_id))
  throw B.error(400,'待分配备货仅适用于氢氧化钴，客户和发运月须留空');
 let plan,month=body.shipment_month||null;
 if(unassigned){
  const warehouse=B.uuid(body.warehouse_id);
  plan=(await c.query(`SELECT w.id warehouse_id,w.project_id
   FROM warehouses w WHERE w.id=$2 AND EXISTS(SELECT 1 FROM user_scopes s
    WHERE s.user_id=$1 AND s.project_id=w.project_id AND s.customer_id IS NULL
    AND (s.warehouse_id IS NULL OR s.warehouse_id=w.id))`,[req.user.id,warehouse])).rows[0];
  if(!plan)throw B.error(403,'请选择有权办理的备货仓库');
 }else plan=await sales(c,req,B.uuid(body.sales_plan_id),!preview);
 if(body.customer_id&&B.uuid(body.customer_id).toLowerCase()!==plan.customer_id)throw B.error(400,'客户与销售计划不一致');
 if(!unassigned&&(typeof month!=='string'||!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)))throw B.error(400,'发运月无效');
 const input=B.text(body.batch_no,'备货批次号',48).toUpperCase();
 const batch=co?CoBatch.canonical(input):input;
 const pattern=/^RMM-CU-[0-9]{4}-(0[1-9]|[1-9][0-9]{1,35})$/;
 if(!batch||batch.length>48||!co&&(!pattern.test(batch)||!/[1-9]/.test(batch.split('-').at(-1))))throw B.error(400,'备货批次号格式无效');
 const reversalId=prior?.reversal_id||(body.reversal_id?B.uuid(body.reversal_id):null);
 if(reversalId){
  const source=(await c.query(`SELECT r.* FROM preparation_reversals r WHERE r.id=$1 AND r.state='APPROVED'
   AND r.product_code=$2 AND r.project_id=$3 AND (r.customer_id IS NULL OR r.customer_id=$4)
   AND ($2='CU_CATHODE' OR r.warehouse_id=$5) AND EXISTS(SELECT 1 FROM user_scopes x
    WHERE x.user_id=$6 AND x.project_id=r.project_id AND (x.customer_id IS NULL OR x.customer_id=r.customer_id)
    AND (x.warehouse_id IS NULL OR x.warehouse_id=r.warehouse_id))`,[reversalId,req.productCode,plan.project_id,plan.customer_id,co?plan.warehouse_id:null,req.user.id])).rows[0];
  if(!source||(co&&CoBatch.canonical(source.batch_no)===batch))throw B.error(409,'PREPARATION_REVERSAL_SOURCE_INVALID');
 }
 const match=co?CoBatch.aliasPattern(input):batch;
 if(!co&&!preview)await c.query('SELECT copper_claim_cancelled_preparation_number($1,$2)',[req.user.id,match]);
 const used=await c.query(co?"SELECT 1 FROM co_preparations WHERE preparation_batch_no ~* $1 AND status<>'WITHDRAWN'":
  'SELECT 1 FROM allocations WHERE lot_no=$1 AND NOT copper_preparation_batch_reusable(workflow_state,status,cancellation_observation)'+(preview?' AND copper_reusable_cancelled_correction(id) IS NULL':''),[match]);
 if(used.rowCount||(await c.query(`SELECT 1 FROM preparation_plans WHERE product_code=$1 AND (${co?'batch_no ~* $2':'batch_no=$2'}) AND state<>'CANCELLED' AND id IS DISTINCT FROM $3
    ${preview?"AND (product_code<>'CU_CATHODE' OR allocation_id IS NULL OR copper_reusable_cancelled_correction(allocation_id) IS NULL)":''}
  UNION ALL SELECT 1 FROM preparation_reversals WHERE product_code=$1 AND product_code='CO_HYDROXIDE'
    AND batch_no ~* $2 AND state='APPROVED'`,[req.productCode,match,id])).rowCount)
  throw B.error(409,'备货批次号已占用');
 if(preview)return;
 const values=[req.productCode,plan.project_id,plan.customer_id??null,co?plan.warehouse_id:null,co?null:plan.id,co?(plan.id??null):null,batch,month,unassigned];
 const result=prior?await c.query('UPDATE preparation_plans SET product_code=$1,project_id=$2,customer_id=$3,warehouse_id=$4,cu_sales_plan_id=$5,co_sales_plan_id=$6,batch_no=$7,shipment_month=$8,allocate_at_loading=$9,version=version+1 WHERE id=$10 RETURNING *',[...values,id]):
  await c.query(`INSERT INTO preparation_plans(product_code,project_id,customer_id,warehouse_id,cu_sales_plan_id,co_sales_plan_id,batch_no,shipment_month,allocate_at_loading,created_by,reversal_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(product_code,batch_no) WHERE state<>'CANCELLED' DO NOTHING RETURNING *`,[...values,req.user.id,reversalId]).catch(err=>{if(err.constraint==='preparation_plans_reversal_id_key')throw B.error(409,'PREPARATION_REVERSAL_ALREADY_LINKED');throw err;});
 const saved=result.rows[0];
 if(!saved)throw B.error(409,'备货批次号已占用');
 await event(c,req,saved,prior?'EDIT':'CREATE');
 return bulk?saved:detail(c,req,saved.id);
}
async function transition(c,req,id,operation,body=req.body){
 fields(body,['version','reason']);
 const old=await access(c,req,id,true),action=actions(req,old);
 const submit=operation==='submit',cancel=operation==='cancel';
 if(submit&&!canCreate(req)||cancel&&!canCreate(req)&&!canReview(req)||!submit&&!cancel&&!canReview(req))throw B.error(403,'当前账号无权办理该备货计划');
 if(old.version!==B.version(body.version)||!(submit?action.submit:cancel?action.cancel:action.review))throw B.error(409,'备货计划状态、办理人或版本已变化');
 const reason=operation==='reject'||cancel||body.reason?B.text(body.reason,cancel?'取消原因':'审批意见',1000):'';
 if(old.sales_plan_id&&(submit||operation==='approve'))await sales(c,req,old.sales_plan_id,true);
 const state=({submit:'PENDING',approve:'APPROVED',reject:'REJECTED',cancel:'CANCELLED'})[operation];
 const {rows:[plan]}=await c.query('UPDATE preparation_plans SET state=$2,version=version+1 WHERE id=$1 RETURNING *',[id,state]);
 await event(c,req,plan,operation.toUpperCase(),reason,cancel?{state:old.state}:null);
 return detail(c,req,id);
}
async function transitionBatch(c,req,operation){
 fields(req.body,['items']);
 const items=req.body.items;
 if(!Array.isArray(items)||items.length<1||items.length>batchLimit)throw B.error(400,'请选择 1 至 100 张备货计划');
 const ordered=items.map(item=>{
  fields(item,['id','version']);
  return {id:B.uuid(item.id).toLowerCase(),version:B.version(item.version)};
 }).sort((a,b)=>a.id.localeCompare(b.id));
 if(new Set(ordered.map(item=>item.id)).size!==ordered.length)throw B.error(400,'选中的备货计划重复');
 const plans=[];
 for(const item of ordered)plans.push(await access(c,req,item.id,true));
 for(const id of [...new Set(plans.map(plan=>plan.sales_plan_id).filter(Boolean))].sort())await sales(c,req,id,true);
 const result=[];
 for(const item of ordered){
  const plan=await transition(c,req,item.id,operation,{version:item.version});
  result.push({id:plan.id,batch_no:plan.batch_no,state:plan.state});
 }
 return {items:result};
}
async function claim(c,req,id){
 if(!id)throw B.error(409,'新建备货作业须从已审批备货计划发起');
 if(!canStart(req))throw B.error(403,'当前账号无权创建备货作业');
 const plan=await access(c,req,id,true);
 if(!actions(req,plan).start)throw B.error(409,'备货计划未获批准或已生成作业');
 if(plan.allocate_at_loading&&!plan.sales_plan_id)return plan;
 const current=await sales(c,req,plan.sales_plan_id,true);
 if(current.project_id!==plan.project_id||current.customer_id!==plan.customer_id||cobalt(req)&&current.warehouse_id!==plan.warehouse_id)
  throw B.error(409,'销售计划与备货计划的项目、客户或仓库不一致');
 return plan;
}
async function bind(c,req,plan,workId){
 const field=cobalt(req)?'co_preparation_id':'allocation_id';
 const {rows:[row]}=await c.query('UPDATE preparation_plans SET '+field+'=$2,version=version+1 WHERE id=$1 AND '+field+' IS NULL RETURNING *',[plan.id,workId]);
 if(!row)throw B.error(409,'备货计划已生成作业');
 await event(c,req,row,'START');
}
function register({app,pool,auth,csrf}){
 for(const prefix of ['/api/v1/preparation-plans','/api/v1/cobalt/preparation-plans']){
  const create=async req=>assertCreate(req.user);
  app.get(prefix,{preHandler:[auth,read]},req=>C.readTransaction(pool,c=>list(c,req)));
  if(prefix===cobaltBase)app.get(prefix+'/warehouses',{preHandler:[auth,create]},async req=>({
   warehouses:(await pool.query(`SELECT w.id,w.name FROM warehouses w WHERE EXISTS(
     SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=w.project_id
      AND s.customer_id IS NULL AND (s.warehouse_id IS NULL OR s.warehouse_id=w.id))
    ORDER BY w.name,w.id`,[req.user.id])).rows
  }));
  app.get(prefix+'/occupied',{preHandler:[auth,create]},req=>C.readTransaction(pool,c=>occupied(c,req)));
  app.get(prefix+'/progress',{preHandler:[auth,read,async req=>{
   if(!req.user.permissions.includes('plan:read'))throw B.error(403,'当前账号无权查看销售计划进度');
  }]},req=>C.readTransaction(pool,c=>monthlyProgress(c,req)));
  app.post(prefix+'/batch/preview',{preHandler:[auth,create,csrf]},req=>C.readTransaction(pool,async c=>({items:await evaluateBatch(c,req)})));
  app.get(prefix+'/operations/status',{preHandler:[auth,read]},req=>C.readTransaction(pool,async c=>{
   const {method,path,key}=req.query,base=prefix.slice('/api/v1'.length);
   const target=typeof path==='string'&&path.startsWith(base)?path.slice(base.length):null;
   const match=target!==null&&/^\/([0-9a-f-]{36})(?:\/(submit|approve|reject|cancel|month-change\/(?:request|approve|reject)))?$/i.exec(target);
   const batch=['/batch','/batch/submit','/batch/approve'].includes(target);
   const valid=method==='POST'&&(target===''||batch||match?.[2])||method==='PATCH'&&match&&!match[2];
   if(!valid||typeof key!=='string'||!/^[-a-zA-Z0-9_]{8,128}$/.test(key))throw B.error(400,'操作查询参数无效');
   const {rows:[receipt]}=await c.query('SELECT response FROM idempotency_requests WHERE actor_id=$1 AND route=$2 AND key=$3',[req.user.id,method+' /api/v1'+path,key]);
   const id=match?.[1]||receipt?.response.id;
   if(id)await access(c,req,id);
   if(batch&&receipt)for(const row of receipt.response.items)await access(c,req,row.id);
   return {committed:!!receipt};
  }));
  app.get(prefix+'/:id',{preHandler:[auth,read]},req=>C.readTransaction(pool,c=>detail(c,req,req.params.id)));
  const mutate=(method,url,authorize,handler)=>app.route({method,url,preHandler:[auth,read,csrf,async req=>{
   if(!authorize(req))throw B.error(403,'当前账号无权办理该备货计划');
   if(req.params?.id)await access(pool,req,req.params.id);
  }],handler:req=>B.mutate(pool,req,c=>handler(c,req))});
  mutate('POST',prefix,canCreate,(c,req)=>save(c,req));
  mutate('POST',prefix+'/batch',canCreate,saveBatch);
  for(const operation of ['submit','approve'])mutate('POST',prefix+'/batch/'+operation,operation==='submit'?canCreate:canReview,(c,req)=>transitionBatch(c,req,operation));
  mutate('PATCH',prefix+'/:id',canCreate,(c,req)=>save(c,req,req.params.id));
  for(const operation of ['submit','approve','reject','cancel'])mutate('POST',prefix+'/:id/'+operation,operation==='submit'?canCreate:operation==='cancel'?req=>canCreate(req)||canReview(req):canReview,(c,req)=>transition(c,req,req.params.id,operation));
  for(const operation of ['request','approve','reject'])mutate('POST',prefix+'/:id/month-change/'+operation,operation==='request'?canCreate:canReview,(c,req)=>changeMonth(c,req,req.params.id,operation));
 }
}

async function pending(c,req){
 if(!canReview(req))return [];
 const sql="SELECT p.id,p.project_id,p.warehouse_id,p.customer_id,customer.name customer_name,p.batch_no document_no,p.state status,p.created_by,"+
  " u.display_name initiator_name,latest.occurred_at created_at,'PREPARATION_PLAN' doc_type,'preparation_plans' entity_type,"+
  " 'PREPARATION_PLAN_REVIEW' kind,'/preparation/work-plans/'||p.id::text href FROM preparation_plans p JOIN customers customer ON customer.id=p.customer_id"+
  " JOIN users u ON u.id=p.created_by LEFT JOIN LATERAL(SELECT occurred_at FROM preparation_plan_events e WHERE e.plan_id=p.id AND e.action='SUBMIT' ORDER BY occurred_at DESC LIMIT 1) latest ON true"+
  " WHERE "+visibility+" AND p.state='PENDING' ORDER BY latest.occurred_at,p.id";
 const original=(await c.query(sql,params(req))).rows;
 const {rows:changes}=await c.query("SELECT m.id,p.project_id,p.warehouse_id,p.customer_id,customer.name customer_name,"+
  "p.batch_no document_no,m.state status,m.requested_by created_by,u.display_name initiator_name,m.requested_at created_at,"+
  "'PREPARATION_PLAN_MONTH' doc_type,'preparation_plans' entity_type,'PREPARATION_PLAN_MONTH_REVIEW' kind,"+
  "'/preparation/work-plans/'||p.id::text||'#preparation-month-changes' href "+
  'FROM preparation_plan_month_changes m JOIN preparation_plans p ON p.id=m.plan_id JOIN customers customer ON customer.id=p.customer_id '+
  'JOIN users u ON u.id=m.requested_by WHERE '+visibility+" AND m.state='PENDING' ORDER BY m.requested_at,m.id",params(req));
 return [...original,...changes];
}

module.exports={allowed,register,claim,bind,pending,pendingWorkCount,assertRead,assertCreate};
