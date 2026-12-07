const {bundleArchiveWhere}=require('./inventory.cjs'),B=require('./business-common.cjs');
module.exports=async({app,pool,permitted})=>{app.get('/api/v1/bundles/:id/history',{preHandler:permitted('inventory:read')},async req=>{const w=bundleArchiveWhere(req.user.id,req.params.id);const bundle=(await pool.query(`SELECT v.*,source.inbound_at archive_inbound_at,source.physical_status archive_physical_status FROM inventory_view v JOIN bundles source ON source.id=v.uuid WHERE ${w.text} ORDER BY ${w.order} LIMIT 1`,w.values)).rows[0];if(!bundle)throw B.error(404,'捆包不存在或无权访问');const events=(await pool.query('SELECT e.*,u.display_name AS actor_name FROM inventory_events e JOIN users u ON u.id=e.actor_id WHERE bundle_id=$1 ORDER BY e.id',[bundle.uuid])).rows;const reservations=(await pool.query('SELECT r.*,a.code AS allocation_code,p.code AS plan_code,k.contract_no,c.name AS assigned_customer,u.display_name AS locked_by_name,x.display_name AS released_by_name FROM reservations r JOIN allocations a ON a.id=r.allocation_id JOIN sales_plans p ON p.id=a.plan_id JOIN copper_customers c ON c.id=p.customer_id LEFT JOIN customer_contracts k ON k.id=p.contract_id LEFT JOIN users u ON u.id=r.locked_by LEFT JOIN users x ON x.id=r.released_by WHERE r.bundle_id=$1 ORDER BY r.locked_at',[bundle.uuid])).rows;
 // Return only operation metadata, never an entire multi-bundle document outside the user's scope.
 const audits=(await pool.query("SELECT a.id,a.action,a.entity_type,a.entity_id,a.occurred_at,u.display_name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE (a.entity_type='receipts' AND a.entity_id=$1) OR (a.entity_type='allocations' AND a.entity_id IN(SELECT allocation_id::text FROM reservations WHERE bundle_id=$2)) ORDER BY a.id",[bundle.receipt_id?.toString()||'',bundle.uuid])).rows;const lifecycle=[];
 for(const [kind,sql] of [
 ['取样检验',"SELECT d.id,d.code,d.sample_date::text AS at,d.status,d.agency AS detail FROM sampling_batches d JOIN sampling_items i ON i.sample_id=d.id WHERE i.bundle_id=$1 AND coalesce(to_jsonb(i)->>'plan_removed','false')='false'"],
 ['检斤',"SELECT d.id,d.code,d.weighed_at::text AS at,d.status,d.scale_no AS detail FROM weighings d JOIN weighing_items i ON i.weighing_id=d.id WHERE i.bundle_id=$1 AND coalesce(to_jsonb(i)->>'plan_removed','false')='false'"],
 ['装车',"SELECT d.id,d.code,d.loaded_at::text AS at,d.status,d.vehicle_no AS detail FROM loading_orders d JOIN loading_items i ON i.loading_id=d.id WHERE i.bundle_id=$1 AND coalesce(to_jsonb(i)->>'plan_removed','false')='false'"],
 ['出库 / 离场',"SELECT d.id,d.code,d.created_at::text AS at,d.status,d.reversal_status AS detail FROM outbound_orders d JOIN loading_items i ON i.loading_id=d.loading_id WHERE i.bundle_id=$1 AND coalesce(to_jsonb(i)->>'plan_removed','false')='false'"],
 ['审批 / 离场核验',"SELECT s.id::text,d.code,s.occurred_at::text AS at,s.action AS status,u.display_name AS detail FROM outbound_steps s JOIN outbound_orders d ON d.id=s.outbound_id JOIN loading_items i ON i.loading_id=d.loading_id JOIN users u ON u.id=s.actor_id WHERE i.bundle_id=$1 AND coalesce(to_jsonb(i)->>'plan_removed','false')='false'"],
 ['库存调整',`SELECT d.id,d.code,d.approved_at::text AS at,d.status,substring(e.event_type FROM 8) AS detail
  FROM inventory_events e JOIN stock_adjustments d ON d.id::text=e.after_data->>'adjustment_id'
  WHERE e.bundle_id=$1 AND left(e.event_type,7)='ADJUST_'
  UNION ALL
  SELECT d.id,d.code,d.created_at::text AS at,d.status,l.kind AS detail
  FROM bundles b JOIN stock_adjustments d ON d.project_id=b.project_id AND d.created_at>=b.created_at
  JOIN adjustment_lines l ON l.adjustment_id=d.id AND l.bundle_no=coalesce((
   SELECT q.original->>'bundle_no' FROM bundle_corrections q
   WHERE q.bundle_id=b.id AND q.state='APPROVED' AND q.changes?'bundle_no' AND q.reviewed_at>d.created_at
   ORDER BY q.reviewed_at,q.id LIMIT 1
  ),b.bundle_no)
  WHERE b.id=$1 AND d.status<>'APPLIED'`],
 ['盘点',"SELECT d.id,d.code,d.snapshot_at::text AS at,d.status,'独立快照盘点' AS detail FROM stocktakes d JOIN stocktake_snapshot s ON s.stocktake_id=d.id WHERE s.bundle_id=$1"],
 ['移库',"SELECT d.id,d.code,d.confirmed_at::text AS at,d.status,(a.code||' → '||z.code) AS detail FROM stock_moves d JOIN stock_move_items i ON i.move_id=d.id JOIN locations a ON a.id=i.from_location_id JOIN locations z ON z.id=d.target_location_id WHERE i.bundle_id=$1 AND coalesce(to_jsonb(i)->>'plan_removed','false')='false'"]])for(const row of(await pool.query(sql,[bundle.uuid])).rows)lifecycle.push({...row,kind});
 // Vehicle-level totals can include other owners: retain per-bundle event identity only.
 for(const e of events)if(e.event_type==='WEIGH')e.after_data=Object.fromEntries(Object.entries(e.after_data||{}).filter(([k])=>!['net_weight','difference'].includes(k)));
 lifecycle.sort((a,b)=>new Date(a.at)-new Date(b.at));
 const [timeline,documents]=await Promise.all([require('./bundle-timeline.cjs')(pool,bundle),require('./bundle-archive-documents.cjs')(pool,bundle.uuid)]);
 return {bundle,events,reservations,audits,lifecycle,timeline,documents};});};
