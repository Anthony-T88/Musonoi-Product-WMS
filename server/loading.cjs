const W=require('./workflow-common.cjs');
async function access(c,req,id){
 const d=await W.document(c,req,'loading_orders',id,'loading_items','loading_id');
 const v31=await require('./loading-plans.cjs').enabled(c),selected=v31?' AND NOT z.plan_removed':'';
 const contracts=(await c.query("SELECT z.bundle_id,z.original_weight AS loading_weight,z.seal_no_snapshot,z.sheets_snapshot,to_jsonb(ai)->>$key$gross_weight$key$ AS loading_gross_weight,k.contract_no FROM loading_items z JOIN reservations r ON r.id=z.reservation_id JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id JOIN allocation_items ai ON ai.allocation_id=a.id AND ai.bundle_id=z.bundle_id LEFT JOIN customer_contracts k ON k.id=p.contract_id WHERE z.loading_id=$1"+selected,[id])).rows;
 const byBundle=new Map(contracts.map(row=>[row.bundle_id,row]));
 const people=(await c.query('SELECT id,display_name FROM users WHERE id=ANY($1::uuid[])',
  [[d.created_by,d.completed_by,d.submitted_by,d.reviewed_by,d.departure_by,d.manager_by,d.logistics_review_by].filter(Boolean)])).rows;
 const name=id=>people.find(u=>u.id===id)?.display_name;
 const items=d.items.filter(item=>byBundle.has(item.id)).map(item=>{
  const match=byBundle.get(item.id);
  return {...item,seal_no:match.seal_no_snapshot??null,sheets_per_bundle:match.sheets_snapshot??null,
   gross_weight:d.allocation_id?match.loading_gross_weight:item.gross_weight,
   net_weight:match.loading_weight||item.net_weight,contract_no:match.contract_no||null};
 });
 const weight_summary=await require('./inventory-control.cjs').loadSummary(c,id);
 return {...d,corrected_transport:await require('./outbound-transport-corrections.cjs').effective(c,id,false),
  shipping_vehicle_no:weight_summary?.vehicle_no||d.vehicle_no,
  creator_name:name(d.created_by),operator_name:name(d.completed_by),submitter_name:name(d.submitted_by),
  outbound_date:await require('./outbound-date-corrections.cjs').effectiveDate(c,id,false),
  weight_summary,
  loading_plan:await require('./loading-plans.cjs').matched(c,id),
  lot_nos:[...new Set((await c.query('SELECT DISTINCT a.lot_no FROM loading_items z JOIN reservations r ON r.id=z.reservation_id JOIN allocations a ON a.id=r.allocation_id WHERE z.loading_id=$1'+selected,[id])).rows.map(a=>a.lot_no))],
  logistics_reviewer_name:name(d.logistics_review_by),reviewer_name:name(d.reviewed_by),departure_operator_name:name(d.departure_by),manager_name:name(d.manager_by),
  lot_no:d.allocation_id?(await c.query('SELECT lot_no FROM allocations WHERE id=$1',[d.allocation_id])).rows[0]?.lot_no:null,
  customer_name:(await c.query('SELECT name FROM copper_customers WHERE id=$1',[d.customer_id])).rows[0].name,
  contract_nos:[...new Set(contracts.map(k=>k.contract_no).filter(Boolean))],contract_notice:contracts.some(k=>!k.contract_no)?'含历史未关联合同捆包':'',items,
  total_weight:(await c.query('SELECT coalesce(sum(original_weight),0)::text AS w FROM loading_items WHERE loading_id=$1'+(v31?' AND NOT plan_removed':''),[id])).rows[0].w};
}
async function read(c,req,id){
 const d=await access(c,req,id);
 const {rows:[returned]}=await c.query(`SELECT id,code,applied_at FROM outbound_corrections
  WHERE loading_id=$1 AND kind='RETURN_OUTBOUND' AND status='APPLIED'`,[d.id]);
 return returned?{...d,workflow_state:'REVERSED',status:'REVERSED',return_correction:returned}:d;
}
module.exports={access,register:async({app,pool,permitted,csrf})=>{
 app.get('/api/v1/loads',{preHandler:permitted('load:read')},req=>W.recent(pool,req,'loading_orders',read));
 app.get('/api/v1/loads/:id',{preHandler:permitted('load:read')},async req=>{
  const load=await read(pool,req,req.params.id);
  const labels=require('./copper-product-labels.cjs');
  return {...load,can_print_product_labels:labels.permittedToPrint(req)&&await labels.eligible(pool,load.id)};
 });
 app.post('/api/v1/loads',{preHandler:[permitted('load:write'),csrf]},req=>W.mutate(pool,req,async c=>{const b=req.body||{},p=W.uuid(b.project_id),customer=W.uuid(b.customer_id),rows=await W.bundles(c,req,b.bundle_ids,p,customer);if(rows.some(x=>x.allocated_customer_id!==customer))throw W.error(409,'装车只能选择该客户的有效锁定捆包');const d=(await c.query('INSERT INTO loading_orders(project_id,customer_id,vehicle_no,carrier,loading_point,loaded_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[p,customer,W.text(b.vehicle_no,'车牌',80).toUpperCase(),W.text(b.carrier,'运输商',160),W.text(b.loading_point,'装车点',160),W.time(b.loaded_at),req.user.id])).rows[0];for(const row of rows){const r=(await c.query('SELECT id FROM reservations WHERE bundle_id=$1 AND released_at IS NULL',[row.uuid])).rows[0];if(!r)throw W.error(409,'客户锁定已变化');await c.query('INSERT INTO loading_items(loading_id,bundle_id,reservation_id,original_weight,original_location_id) VALUES($1,$2,$3,$4,$5)',[d.id,row.uuid,r.id,row.weight,(await c.query('SELECT location_id FROM bundles WHERE id=$1',[row.uuid])).rows[0].location_id]);}await W.audit(c,req,'loading_created','loading_orders',d.id,null,{...d,bundle_ids:b.bundle_ids});return d;}));
 for(const action of ['complete','cancel','unload'])app.post('/api/v1/loads/:id/'+action,{preHandler:[permitted('load:write'),csrf]},req=>W.mutate(pool,req,async c=>{await access(c,req,req.params.id);return(await c.query('SELECT * FROM loading_action($1,$2,$3,$4,$5)',[req.user.id,req.params.id,W.version(req.body?.version),action,action==='complete'?'':W.text(req.body?.reason,'取消或退装原因',500)])).rows[0];}));
 app.get('/api/v1/loads/:id/packing-list',{preHandler:permitted('load:read')},(req,reply)=>require('./export-shipping.cjs').download({pool,req,reply}));
}};
