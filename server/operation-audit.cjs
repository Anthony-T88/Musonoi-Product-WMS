'use strict';

const Scope=require('./workflow-common.cjs');

function remember(req,entityType,id,stage,...references){
 req.operationAudit={entityType,id,stage,references:[...new Set(references.filter(value=>
  typeof value==='string'&&value.length>0&&value.length<=160))]};
}

async function copperLoading(c,req,id,stage,authorized){
 const order=authorized??await Scope.document(c,req,'loading_orders',id,'loading_items','loading_id');
 const {rows}=await c.query(`SELECT DISTINCT d.code plan_no,d.packing_list_no,a.lot_no
  FROM loading_items i JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id
  LEFT JOIN loading_plan_matches m ON m.loading_id=i.loading_id
  LEFT JOIN loading_plan_documents d ON d.id=m.document_id
  WHERE i.loading_id=$1 AND NOT i.plan_removed ORDER BY a.lot_no`,[order.id]);
 remember(req,'loading_orders',order.id,stage,order.code,order.outbound_no,
  ...rows.flatMap(row=>[row.lot_no,row.plan_no,row.packing_list_no]));
}

function cobaltLoading(req,scope,stage){
 const {order,plan}=scope;
 remember(req,'co_loading_orders',order.id,stage,order.code,plan.preparation_batch_no,plan.code,plan.packing_list_no);
}

function failure(req,error,status,code){
 const context=req.operationAudit;
 const cause=error.cause??error;
 const sqlstate=cause.severity&&/^[A-Z0-9]{5}$/.test(cause.code||'')?cause.code:null;
 const constraint=sqlstate&&/^[a-zA-Z0-9_]{1,63}$/.test(cause.constraint||'')?cause.constraint:null;
 const workflowCode=context&&/^CO_[A-Z0-9_]{2,55}$/.test(error.message||'')?error.message:null;
 return {
  entityType:context?.entityType??req.routeOptions?.url?.split('/')[3]??'business',
  id:context?.id??req.params?.id??null,
  data:{status,code:code||workflowCode||sqlstate||'BUSINESS_VALIDATION_FAILED',
   ...(context?{stage:context.stage,business_references:context.references}:{}),
   ...(sqlstate?{sqlstate}:{}),...(constraint?{constraint}:{})}
 };
}

module.exports={remember,copperLoading,cobaltLoading,failure};
