'use strict';
const B=require('./business-common.cjs'),LP=require('./loading-plans.cjs'),A=require('./allocations.cjs'),Licenses=require('./export-license-plans.cjs');
const Transport=require('./dispatch-transport.cjs');
async function enabled(c){return (await c.query("SELECT to_regclass('public.loading_plan_lots') IS NOT NULL ok")).rows[0].ok;}
async function batches(c,req,plan,document=null,allocationId=null){
 const p=typeof plan==='string'?await A.planAccess(c,req,B.uuid(plan)):plan;
 if(document&&document.sales_plan_id!==p.id)throw B.error(409,'装车计划与销售计划不一致');
 return (await c.query(`SELECT a.id,a.lot_no,a.workflow_state,p.code sales_plan_code,available.bundle_count,
  NOT (copper_loading_preparation_completed(a.workflow_state,a.status,a.reviewed_at,a.origin) AND available.bundle_count>0) previous_selection_only
  FROM allocations a JOIN sales_plans p ON p.id=a.plan_id
  CROSS JOIN LATERAL (SELECT count(*)::int bundle_count FROM reservations r JOIN bundles b ON b.id=r.bundle_id
   JOIN locations l ON l.id=b.location_id LEFT JOIN lot_work_items w ON w.allocation_id=a.id AND w.bundle_id=b.id
   WHERE r.allocation_id=a.id AND r.released_at IS NULL AND ${LP.loadableCopperBundle('$6')}) available
  WHERE p.project_id=$2 AND p.customer_id=$3 AND p.contract_id=$4 AND p.status='OPEN' AND a.lot_no IS NOT NULL
   AND ($7::uuid IS NULL OR a.id=$7)
   AND ((copper_loading_preparation_completed(a.workflow_state,a.status,a.reviewed_at,a.origin) AND available.bundle_count>0)
    OR EXISTS(SELECT 1 FROM loading_plan_lots chosen WHERE chosen.document_id=$5 AND chosen.allocation_id=a.id))
   AND NOT EXISTS(SELECT 1 FROM allocation_items i JOIN bundles b ON b.id=i.bundle_id JOIN locations l ON l.id=b.location_id
    WHERE i.allocation_id=a.id AND NOT EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=p.project_id
     AND(s.customer_id IS NULL OR s.customer_id=p.customer_id) AND(s.warehouse_id IS NULL OR s.warehouse_id=l.warehouse_id)))
   AND NOT EXISTS(SELECT 1 FROM loading_plan_lots q JOIN loading_plan_documents d ON d.id=q.document_id
    JOIN loading_plan_groups g ON g.id=d.group_id WHERE q.allocation_id=a.id AND d.id IS DISTINCT FROM $5::uuid
     AND d.cancelled_at IS NULL AND g.cancelled_at IS NULL) ORDER BY a.lot_no,a.id`,
  [req.user.id,p.project_id,p.customer_id,p.contract_id,document?.id||null,document?.loading_id||null,allocationId])).rows;
}
const pendingPlan=row=>['WAITING','MATCHED','LOADING'].includes(row.status);
async function selected(c,id){return (await c.query('SELECT a.id,a.lot_no,a.workflow_state FROM loading_plan_lots q JOIN allocations a ON a.id=q.allocation_id WHERE q.document_id=$1 ORDER BY a.lot_no,a.id',[id])).rows;}
async function detail(c,req,id){const d=await LP.document(c,req,id);return {...d,arrival_transport:d.arrival_id?require('./vehicle-arrivals.cjs').transport((await c.query('SELECT * FROM vehicle_arrivals WHERE id=$1',[d.arrival_id])).rows[0]):null,entry_type:'DOCUMENT',lots:await selected(c,d.id),export_license:await Licenses.link(c,'CU_CATHODE',d.id)};}
function body(b){for(const k of ['invoice_no','export_license_no','transporter','destination','vehicle_no'])if(typeof b[k]==='string'&&/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(b[k]))throw B.error(400,'计划单文字含无效字符');const invoice=B.text(b.invoice_no,'发票号',77),packing=invoice+'-PL';if(b.packing_list_no!==undefined&&b.packing_list_no!==packing)throw B.error(400,'装箱单号自动生成为发票号-PL，不允许手工修改');return {invoice_no:invoice,packing_list_no:packing,export_license_no:b.export_license_no?B.text(b.export_license_no,'许可证号',160):'',transporter:b.transporter?B.text(b.transporter,'运输商',160):'',destination:b.destination?B.text(b.destination,'目的地',1000):'',vehicle_no:B.text(b.vehicle_no,'车牌号',80),planned_load_date:B.date(b.planned_load_date)};}
async function lotInput(c,req,b,p,old){
 if(!Array.isArray(b.allocation_ids)||b.allocation_ids.length!==1)throw B.error(400,'每张装车计划只能选择一个备货批次');
 const id=B.uuid(b.allocation_ids[0]);
 await c.query('SELECT id FROM allocations WHERE id=$1 FOR SHARE',[id]);
 const lots=await batches(c,req,p,old,id);
 if(!lots.length)throw B.error(409,'请选择同客户、同合同且已审核完成、有可用捆包的备货批次');
 return lots;
}
async function save(c,req,id){await LP.write(c,req);const b=req.body||{},old=id?await detail(c,req,id):null;let g,p;if(old){if(old.cancelled_at||old.version!==B.version(b.version)||old.loading_id&&(await c.query('SELECT v31_load_posted($1) ok',[old.loading_id])).rows[0].ok)throw B.error(409,'计划单已取消、已正式出库或版本已变化');g=await LP.group(c,req,old.group_id);if(b.sales_plan_id&&b.sales_plan_id!==g.sales_plan_id)throw B.error(409,'已创建计划单的销售计划关联不可变更');}
 else if(b.legacy_group_id){g=await LP.group(c,req,B.uuid(b.legacy_group_id));if(g.cancelled_at||g.version!==B.version(b.group_version)||Number(g.document_count)!==0)throw B.error(409,'旧计划已补全、已取消或版本变化，请刷新');}
 p=await A.planAccess(c,req,g?.sales_plan_id||B.uuid(b.sales_plan_id));if(p.status!=='OPEN')throw B.error(409,'销售计划已关闭');await c.query('SELECT ux_valid_contract($1,$2,$3)',[p.contract_id,p.project_id,p.customer_id]);
 const returned=b.return_from&&!old&&!g?await detail(c,req,B.uuid(b.return_from)):null;
 if(b.return_from&&(returned?.status!=='REVERSED'||!returned.cancelled_at||returned.sales_plan_id!==p.id))
  throw B.error(409,'原装车计划尚未完成冲销或与当前销售计划不一致');
 const arrival=await require('./vehicle-arrivals.cjs').resolve(c,req,b,p,old);
 if(!old||arrival&&old.arrival_id!==arrival.id)Transport.requireForLoading(arrival);
 const lots=await lotInput(c,req,b,p,old),ids=lots.map(a=>a.id),date=B.date(b.planned_load_date);
 const reservation=await Licenses.prepare(c,req,p,old,b,ids[0],date);
 const transporter=b.transporter??(old?old.transporter:arrival.dispatch_transporter);
 const destination=b.destination??(old?old.destination:arrival.dispatch_destination);
 const f=body({...b,...(reservation?{invoice_no:reservation.invoice,packing_list_no:undefined,export_license_no:reservation.license.license_no}:{}),vehicle_no:arrival?.truck_no||b.vehicle_no,
  transporter:old?transporter:B.text(transporter,'运输商',160),
  destination:old?destination:B.text(destination,'目的地',1000)});f.arrival_id=arrival?.id||old?.arrival_id||null;f.shipment_batch_no=lots.map(a=>a.lot_no).join(' / ');if(f.shipment_batch_no.length>160)throw B.error(400,'所选批次号总长度超出160字符，请拆分计划单');
 if(old?.loading_id&&(await c.query('SELECT 1 FROM loading_items i JOIN reservations r ON r.id=i.reservation_id WHERE i.loading_id=$1 AND NOT i.plan_removed AND NOT(r.allocation_id=ANY($2::uuid[])) LIMIT 1',[old.loading_id,ids])).rowCount)throw B.error(409,'已匹配装车单含其他批次捆包，请先调整或解除匹配');
 if(!g)g=(await c.query('INSERT INTO loading_plan_groups(sales_plan_id,name,note,created_by,updated_by,invoice_no,export_license_no,transporter,destination) VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8) RETURNING *',[p.id,b.name?B.text(b.name,'计划名称',160):(f.invoice_no+' / '+f.vehicle_no).slice(0,160),b.note?B.text(b.note,'说明',1000):'',req.user.id,f.invoice_no,f.export_license_no,f.transporter,f.destination])).rows[0];
 const keys=Object.keys(f),values=Object.values(f);let d;if(old)d=(await c.query('UPDATE loading_plan_documents SET '+keys.map((k,i)=>k+'=$'+(i+1)).join(',')+',direct_entry=true,version=version+1,updated_at=clock_timestamp() WHERE id=$'+(keys.length+1)+' RETURNING *',[...values,old.id])).rows[0];else d=(await c.query('INSERT INTO loading_plan_documents('+keys.join(',')+',group_id,created_by,direct_entry) VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+',$'+(keys.length+1)+',$'+(keys.length+2)+',true) RETURNING *',[...values,g.id,req.user.id])).rows[0];
 await c.query('DELETE FROM loading_plan_lot_locks WHERE document_id=$1',[d.id]);await c.query('INSERT INTO loading_plan_lot_locks(allocation_id,document_id,actor_id) VALUES($1,$2,$3)',[lots[0].id,d.id,req.user.id]);
 if(old?.lots.length!==1||old.lots[0].id!==lots[0].id){
  await c.query('DELETE FROM loading_plan_lots WHERE document_id=$1',[d.id]);
  await c.query('INSERT INTO loading_plan_lots(document_id,allocation_id) VALUES($1,$2)',[d.id,lots[0].id]);
 }
 await Licenses.bind(c,req,d,reservation);if(old)await c.query('SELECT v31_sync_document($1,$2)',[req.user.id,d.id]);await B.audit(c,req,old?'unified_loading_plan_updated':'unified_loading_plan_created','loading_plan_documents',d.id,old,{...d,allocation_ids:ids,legacy_group_id:b.legacy_group_id||null,...(returned?{replaces_reversed_plan_id:returned.id}:{})});return detail(c,req,d.id);}
async function register({app,pool,permitted,csrf}){
 app.get('/api/v1/loading-plans/unified/available',{preHandler:permitted('loading-plan:read')},async req=>{const q=req.query||{};return {items:(await pool.query(LP.docSQL+` WHERE ${LP.visible} AND d.cancelled_at IS NULL AND g.cancelled_at IS NULL AND m.loading_id IS NULL AND(d.arrival_id IS NULL OR EXISTS(SELECT 1 FROM vehicle_arrivals a JOIN sales_dispatch_vehicles v ON v.id=a.dispatch_vehicle_id WHERE a.id=d.arrival_id AND v.cancelled_at IS NULL)) AND EXISTS(SELECT 1 FROM loading_plan_lots x WHERE x.document_id=d.id) AND($2='' OR p.customer_id::text=$2) AND($3='' OR p.contract_id::text=$3) AND($4='' OR strpos(lower(d.code||' '||d.packing_list_no||' '||d.vehicle_no||' '||d.shipment_batch_no||' '||c.name),lower($4))>0) ORDER BY d.created_at DESC LIMIT 500`,[req.user.id,q.customer_id||'',q.contract_id||'',String(q.search||'').slice(0,160)])).rows};});
 app.get('/api/v1/loading-plans/unified',{preHandler:permitted('loading-plan:read')},async function(req){const q=req.query||{},search=String(q.search||'').trim().toLowerCase().slice(0,160),values=[req.user.id,search,String(q.status||'')];const docsSQL=LP.docSQL.replace('SELECT d.*,','SELECT d.*,(SELECT count(*)::int FROM loading_plan_lots q WHERE q.document_id=d.id) batch_count,');const documents=(await pool.query(`SELECT e.* FROM(${docsSQL} WHERE ${LP.visible}) e WHERE($2='' OR strpos(lower(concat_ws(' ',e.code,e.invoice_no,e.packing_list_no,e.vehicle_no,e.shipment_batch_no,e.customer_name,e.contract_no)),$2)>0) AND($3='' OR CASE WHEN e.status='WAITING' AND e.batch_count=0 THEN 'DRAFT' ELSE e.status END=$3) ORDER BY ${B.documentOrder({pending:"(e.status='WAITING' AND e.batch_count>0) OR e.status IN('MATCHED','LOADING')",created:'e.created_at',id:'e.id'})} LIMIT 500`,values)).rows;const groups=(await pool.query(`SELECT e.* FROM(${LP.groupSQL} WHERE ${LP.visible} AND NOT EXISTS(SELECT 1 FROM loading_plan_documents x WHERE x.group_id=g.id)) e WHERE($2='' OR strpos(lower(concat_ws(' ',e.code,e.name,e.invoice_no,e.packing_list_no,e.invoice_no||'-PL',e.customer_name,e.contract_no)),$2)>0) AND($3='' OR CASE WHEN e.cancelled_at IS NULL THEN 'DRAFT' ELSE 'CANCELLED' END=$3) ORDER BY e.created_at DESC LIMIT 500`,values)).rows;return {items:[...documents.map(d=>({...d,entry_type:'DOCUMENT',status:d.status==='WAITING'&&!d.batch_count?'DRAFT':d.status})),...groups.map(g=>({...g,entry_type:'DRAFT',status:g.cancelled_at?'CANCELLED':'DRAFT',packing_list_no:g.invoice_no?g.invoice_no+'-PL':null,group_id:g.id,group_name:g.name}))].sort((a,b)=>B.documentPriority(a,pendingPlan)-B.documentPriority(b,pendingPlan)||new Date(b.created_at)-new Date(a.created_at)||a.id.localeCompare(b.id)).slice(0,500)};});
 app.get('/api/v1/loading-plans/unified/lots',{preHandler:permitted('loading-plan:read')},async req=>{const d=req.query.document_id?await LP.document(pool,req,req.query.document_id):null;return {items:await batches(pool,req,B.uuid(req.query.sales_plan_id),d)};});
 app.get('/api/v1/loading-plans/unified/documents/:id',{preHandler:permitted('loading-plan:read')},req=>detail(pool,req,B.uuid(req.params.id)));
 app.post('/api/v1/loading-plans/unified',{preHandler:[permitted('loading-plan:write'),csrf]},req=>B.mutate(pool,req,c=>save(c,req,null)));
 app.patch('/api/v1/loading-plans/unified/documents/:id',{preHandler:[permitted('loading-plan:write'),csrf]},req=>B.mutate(pool,req,c=>save(c,req,B.uuid(req.params.id))));
}
module.exports={register,enabled,batches,detail};
