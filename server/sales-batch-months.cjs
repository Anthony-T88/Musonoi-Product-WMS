'use strict';

const B=require('./business-common.cjs'),C=require('./cobalt.cjs');
const co=req=>req.productCode==='CO_HYDROXIDE';
const table=req=>co(req)?'co_sales_plans':'sales_plans';
const month=req=>co(req)?'shipment_month':'preparation_month';
const access=(c,req,id)=>require('./sales-approval.cjs').access(c,req,id);
const canRequest=req=>req.user.permissions.includes('plan:write');
const canReview=req=>req.user.permissions.includes('plan:approve');
const eligible=plan=>['APPROVED','LEGACY'].includes(plan.approval_state)&&!!plan.shipment_month&&!!plan.contract_id;

function targetMatches(req,source,target){
 return eligible(source)&&eligible(target)&&source.id!==target.id&&source.shipment_month!==target.shipment_month&&
  source.project_id===target.project_id&&source.customer_id===target.customer_id&&source.contract_id===target.contract_id&&
  (!co(req)||source.warehouse_id===target.warehouse_id);
}

async function posted(c,req,plan,batch){
 const visible=(await require('./sales-invoices.cjs').shipments(c,req,plan.id,null,batch)).filter(row=>!row.historical_source_id);
 const {rows:[{total}]}=await c.query('SELECT count(*)::int total FROM sales_invoice_shipments WHERE product_code=$1 AND batch_id=$2 AND historical_source_id IS NULL',[req.productCode,batch]);
 if(!visible.length||visible.length!==total)throw B.error(409,'该批次的正式出库记录已变化或超出授权范围');
 return {batch_no:visible[0].batch_no,loading_ids:visible.map(row=>row.loading_id).sort()};
}

async function options(c,req){
 const source=await access(c,req,req.params.id);
 await posted(c,req,source,B.uuid(req.query.batch_id));
 if(!eligible(source))return {items:[]};
 const matchWarehouse=co(req)?' AND p.warehouse_id=$7':'';
 const {rows:items}=await c.query('SELECT p.id,p.code,p.'+month(req)+' shipment_month,p.status FROM '+table(req)+' p '+
  'LEFT JOIN sales_plan_approvals a ON a.plan_id=p.id AND a.product_code=$1 '+
  'WHERE p.project_id=$2 AND p.customer_id=$3 AND p.contract_id=$4 AND p.id<>$5 AND p.'+month(req)+'<>$6 '+
  "AND (a.state IS NULL OR a.state='APPROVED')"+matchWarehouse+' ORDER BY shipment_month DESC,p.code,p.id',
  [req.productCode,source.project_id,source.customer_id,source.contract_id,source.id,source.shipment_month,...(co(req)?[source.warehouse_id]:[])]);
 return {items};
}

async function detail(c,req,plan){
 const {rows:history}=await c.query('SELECT t.*,source.code source_code,target.code target_code,applicant.display_name requester,reviewer.display_name reviewer '+
  'FROM sales_posted_batch_transfers t JOIN '+table(req)+' source ON source.id=t.source_plan_id JOIN '+table(req)+' target ON target.id=t.target_plan_id '+
  'JOIN users applicant ON applicant.id=t.requested_by LEFT JOIN users reviewer ON reviewer.id=t.reviewed_by '+
  'WHERE t.product_code=$1 AND (t.source_plan_id=$2 OR t.target_plan_id=$2) ORDER BY t.requested_at DESC,t.id DESC',
  [req.productCode,plan.id]);
 return {can_request:canRequest(req)&&eligible(plan),history:history.map(row=>({...row,can_review:canReview(req)&&row.state==='PENDING'}))};
}

async function request(c,req,body=req.body||{}){
 const source=await access(c,req,req.params.id),batch=B.uuid(body.batch_id),target=await access(c,req,B.uuid(body.target_plan_id));
 if(!targetMatches(req,source,target))throw B.error(409,'目标必须是相同客户和合同下不同月份的销售计划');
 const facts=await posted(c,req,source,batch),reason=B.text(body.reason,'调整原因',1000);
 const {rows:[row]}=await c.query("INSERT INTO sales_posted_batch_transfers(product_code,batch_id,batch_no,source_plan_id,target_plan_id,source_month,target_month,loading_ids,reason,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(product_code,batch_id) WHERE state='PENDING' DO NOTHING RETURNING *",
  [req.productCode,batch,facts.batch_no,source.id,target.id,source.shipment_month,target.shipment_month,facts.loading_ids,reason,req.user.id]);
 if(!row)throw B.error(409,'该批次已有待审批的月份归属申请');
 await B.audit(c,req,'sales_batch_month_transfer_requested','sales_posted_batch_transfers',row.id,null,row);
 return row;
}

async function review(c,req,body=req.body||{}){
 const page=await access(c,req,req.params.id),approve=body.decision==='APPROVED';
 if(!approve&&body.decision!=='REJECTED')throw B.error(400,'审批结果无效');
 const {rows:[change]}=await c.query("SELECT * FROM sales_posted_batch_transfers WHERE id=$1 AND product_code=$2 AND (source_plan_id=$3 OR target_plan_id=$3) AND state='PENDING' FOR UPDATE",[B.uuid(body.request_id),req.productCode,page.id]);
 if(!change)throw B.error(409,'月份归属申请已处理或超出当前计划');
 const note=!approve||body.reason?B.text(body.reason,'审批意见',1000):'';
 const source=await access(c,req,change.source_plan_id),target=await access(c,req,change.target_plan_id);
 if(approve){
  await c.query('SELECT id FROM '+table(req)+' WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE',[[source.id,target.id]]);
  const freshSource=await access(c,req,source.id),freshTarget=await access(c,req,target.id);
  if(!targetMatches(req,freshSource,freshTarget)||freshSource.shipment_month!==change.source_month||freshTarget.shipment_month!==change.target_month)
   throw B.error(409,'销售计划或发运月份已变化，请重新申请');
  if(co(req))await c.query('SELECT id FROM co_loading_orders WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[change.loading_ids]);
  const facts=await posted(c,req,freshSource,change.batch_id);
  if(facts.batch_no!==change.batch_no||facts.loading_ids.join(',')!==change.loading_ids.join(','))
   throw B.error(409,'该批次的正式出库记录已变化，请重新申请');
 }
 const {rows:[row]}=await c.query('UPDATE sales_posted_batch_transfers SET state=$2,reviewed_by=$3,reviewed_at=clock_timestamp(),review_note=$4 WHERE id=$1 RETURNING *',
  [change.id,body.decision,req.user.id,note]);
 await B.audit(c,req,'sales_batch_month_transfer_'+(approve?'approved':'rejected'),'sales_posted_batch_transfers',row.id,change,row);
 return row;
}

async function pending(c,req){
 if(!canReview(req))return [];
 const warehouse=co(req)?' AND (s.warehouse_id IS NULL OR s.warehouse_id=p.warehouse_id)':'';
 const customerTable=co(req)?'co_customer_profiles':'copper_customers';
 const {rows}=await c.query("SELECT t.id,p.project_id,p.customer_id,customer.name customer_name,t.batch_no document_no,t.state status,t.requested_by created_by,"+
  "u.display_name initiator_name,t.requested_at created_at,'SALES_BATCH_MONTH' doc_type,'sales_posted_batch_transfers' entity_type,"+
  "'SALES_BATCH_MONTH_REVIEW' kind,'/sales-plans/'||p.id::text||'#sales-batch-month-transfers' href FROM sales_posted_batch_transfers t "+
  'JOIN '+table(req)+' p ON p.id=t.source_plan_id JOIN '+customerTable+' customer ON customer.id=p.customer_id '+
  'JOIN users u ON u.id=t.requested_by '+
  "WHERE t.product_code=$2 AND t.state='PENDING' AND EXISTS(SELECT 1 FROM user_scopes s "+
  'WHERE s.user_id=$1 AND s.project_id=p.project_id AND (s.customer_id IS NULL OR s.customer_id=p.customer_id)'+warehouse+') ORDER BY t.requested_at,t.id',
  [req.user.id,req.productCode]);
 return rows;
}

async function applySelection(c,req,mutate,idKey,listKey){
 const body=req.body||{};
 if(!Object.hasOwn(body,listKey))return mutate(c,req);
 const selected=body[listKey];
 if(Object.hasOwn(body,idKey)||!Array.isArray(selected)||!selected.length||selected.length>100)
  throw B.error(400,'每次请选择 1 至 100 个不同批次');
 const ids=selected.map(id=>B.uuid(id).toLowerCase()).sort();
 if(new Set(ids).size!==ids.length)throw B.error(400,'每次请选择 1 至 100 个不同批次');
 const items=[];
 for(const id of ids)items.push(await mutate(c,req,{...body,[idKey]:id}));
 if(mutate===review&&items.some(item=>item.source_plan_id!==items[0].source_plan_id||item.target_plan_id!==items[0].target_plan_id))
  throw B.error(409,'请选择原计划与目标计划相同的申请一起审批');
 return {items};
}

function register({app,pool,permitted,csrf,prefix}){
 const path=prefix+'/plans/:id/batch-month';
 app.get(path+'/options',{preHandler:[permitted('plan:read'),permitted('plan:write')]},req=>C.readTransaction(pool,c=>options(c,req)));
 for(const [name,permission,mutate,idKey,listKey] of [['request','plan:write',request,'batch_id','batch_ids'],['review','plan:approve',review,'request_id','request_ids']])
  app.post(path+'/'+name,{preHandler:[permitted('plan:read'),permitted(permission),csrf,req=>access(pool,req,req.params.id)]},req=>B.mutate(pool,req,c=>applySelection(c,req,mutate,idKey,listKey)));
}

module.exports={detail,pending,register};
