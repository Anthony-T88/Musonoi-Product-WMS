'use strict';
const B=require('./business-common.cjs'),I=require('./inventory.cjs'),A=require('./allocations.cjs'),L=require('./loading.cjs');
const OperationAudit=require('./operation-audit.cjs');
const BundleNumber=require('../dist/bundle-number.js');
async function enabled(c){return !!(await c.query("SELECT to_regprocedure('v26_submit(uuid,uuid,text,jsonb)') IS NOT NULL AS enabled")).rows[0].enabled;}
async function context(c,req,pid){return (await c.query('SELECT v26_production_context($1,$2) AS data',[req.user.id,B.uuid(pid)])).rows[0].data;}
async function productionLines(c,req,pid,lines,legacyNumbers=false,requireSheets=false,sourceRows=null){
 if(!Array.isArray(lines)||!lines.length||lines.length>500)throw B.error(400,'每单必须包含1–500捆');
 const newNumbers=!legacyNumbers&&await require('./v261.cjs').enabled(c);
 lines=lines.map(input=>({...input,bundle_no:BundleNumber.normalize(input?.bundle_no,newNumbers)}));
 const ctx=await context(c,req,pid),out=[],seen=new Set();
 await require('./v265.cjs').bundleLines(c,req,lines);
 for(const [index,input] of lines.entries()){if(input.location_id!==undefined&&input.location_id!==ctx.location_id||input.customer_id!==undefined&&input.customer_id!==ctx.customer_id)throw B.error(400,'生产入库客户及P5新生产捆包堆存区由服务端固定，不可修改');
 const no=B.text(input.bundle_no,'捆包编号',newNumbers?512:80),batch=BundleNumber.batch(no,newNumbers);
 if(!batch)throw B.error(400,'捆包编号须以非零数字序号结尾，序号后可加字母，例如 MUS-2026-370-28A');
 const production=B.date(String(input.production_date).slice(0,10)),expected=BundleNumber.productionDate(no,newNumbers);
 if(!expected||production!==expected){
  const language=req.user.language_code,row=sourceRows?.[index]??index+1;
  const label=language==='en'?(sourceRows?'Excel row ':'Row ')+row:language==='fr'?(sourceRows?'Ligne Excel ':'Ligne ')+row:(sourceRows?'Excel 第 ':'第 ')+row+' 行';
  throw B.error(400,label+' · '+no+' · '+BundleNumber.productionDateMessage(expected,production,language));
 }
 if(seen.has(no)||(await c.query('SELECT 1 FROM bundles WHERE bundle_no=$1',[no])).rowCount)throw B.error(409,'捆包编号重复');seen.add(no);
 if([input.gross_weight,input.net_weight,input.packaging_weight].some(x=>x!==undefined&&x!==null&&x!==''))throw B.error(400,'生产入库不录重量，请在备货检斤环节填写');
 let t=(await c.query('SELECT * FROM batches WHERE project_id=$1 AND code=$2 FOR SHARE',[pid,batch])).rows[0];if(!t)t=(await c.query('INSERT INTO batches(project_id,code) VALUES($1,$2) ON CONFLICT(project_id,code) DO UPDATE SET code=excluded.code RETURNING *',[pid,batch])).rows[0];if(!t.active)throw B.error(409,'生产批次已停用');
 const inbound=input.inbound_at instanceof Date?input.inbound_at.toISOString():input.inbound_at;
 if(typeof inbound!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(inbound)||Number.isNaN(Date.parse(inbound))||production>new Date(inbound).toLocaleDateString('en-CA',{timeZone:'Africa/Lubumbashi'}))throw B.error(400,'入库时间需有效时区且不早于生产日期');
 out.push({sheets_per_bundle:requireSheets||input.sheets_per_bundle!=null?require('./v262.cjs').sheets(input.sheets_per_bundle,requireSheets):null,bundle_no:no,batch_id:t.id,production_date:production,inbound_at:new Date(inbound).toISOString(),location_id:ctx.location_id,gross_weight:null,net_weight:null,packaging_weight:null,weight_rule_version:null,remark:input.remark?B.text(input.remark,'备注',500):''});
 }return {customer:ctx.customer_id,lines:out};
}
const call=async(c,req,name,args)=>{const row=(await c.query(`SELECT * FROM ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args)).rows[0];await B.audit(c,req,'v26_'+name,name,row.id,null,row);return row;};
async function stats(c,req){const w=I.where(req.user.id);return (await c.query(`SELECT count(*) FILTER(WHERE status IN('在库','已预留'))::int AS total_bundles,count(*) FILTER(WHERE status IN('在库','已预留') AND weight IS NULL)::int AS unweighed_bundles,count(*) FILTER(WHERE status IN('在库','已预留') AND weight IS NOT NULL)::int AS weighed_bundles,count(*) FILTER(WHERE business_status='可备货')::int AS available_bundles,count(*) FILTER(WHERE status='已预留')::int AS locked_bundles,count(*) FILTER(WHERE business_status='已备货')::int AS prepared_bundles,count(*) FILTER(WHERE business_status='已审核/待离场')::int AS loaded_bundles,count(*) FILTER(WHERE business_status IN('已离场/待出库审批','已离场/待纠正'))::int AS departed_pending_bundles,count(*) FILTER(WHERE status='已出库')::int AS outbound_bundles,count(*) FILTER(WHERE on_site)::int AS onsite_bundles,sum(sheets_per_bundle) FILTER(WHERE status IN('在库','已预留'))::text AS total_sheets,count(*) FILTER(WHERE status IN('在库','已预留') AND sheets_per_bundle IS NULL)::int AS missing_sheets_count,coalesce(sum(weight) FILTER(WHERE on_site),0)::text AS onsite_known_weight,coalesce(sum(weight) FILTER(WHERE status IN('在库','已预留')),0)::text AS ledger_known_weight FROM inventory_view v WHERE ${w.text}`,w.values)).rows[0];}
module.exports={enabled,context,productionLines,stats,register:async function({app,pool,permitted,csrf}){
 const ExcelJS=require('exceljs'),headers=['捆包编号','捆包片数','生产日期','入库时间（含时区）','备注'];
 app.get('/api/v1/v26/receipts/template',{preHandler:permitted('receipt:write')},async(req,reply)=>reply.header('Content-Disposition','attachment; filename="production-receipt.xlsx"').type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await require('./warehouse-templates.cjs').receipt(req.user.language_code)));
 app.post('/api/v1/v26/receipts/import-preview',{preHandler:[permitted('receipt:write'),csrf]},async req=>{const b=req.body||{};if(typeof b.file_base64!=='string'||b.file_base64.length>710000||!/^[-A-Za-z0-9+/=\r\n]+$/.test(b.file_base64))throw B.error(400,'文件无效或过大');const {sourceRows,...parsed}=await require('./production-receipt-reader.cjs').parse(Buffer.from(b.file_base64,'base64'));const c=await pool.connect();try{await c.query('BEGIN');await productionLines(c,req,B.uuid(b.project_id),parsed.lines,false,true,sourceRows);await c.query('ROLLBACK');return {valid:true,...parsed,notice:'预览未写入，提交时将重新校验全部捆包。'};}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}});
 app.get('/api/v1/v26/summary',{preHandler:permitted('inventory:read')},req=>I.transaction(pool,c=>stats(c,req)));
 app.get('/api/v1/v26/legacy-number-exceptions',{preHandler:permitted('inventory:read')},async req=>{const w=I.where(req.user.id);return {notice:'只报告历史编号，不修改编号、批次或历史数据。',items:(await pool.query(`SELECT v.id,v.batch,v.customer,v.location FROM inventory_view v WHERE ${w.text} AND v.id !~ '^MUS-[0-9]{4}-[0-9]{3}-([1-9][0-9]*|0*[1-9][0-9]*[A-Z]+)$' ORDER BY v.id LIMIT 10000`,w.values)).rows};});
 app.post('/api/v1/v26/production-context',{preHandler:[permitted('receipt:write'),csrf]},req=>B.mutate(pool,req,c=>context(c,req,req.body.project_id)));
 app.get('/api/v1/v26/candidates',{preHandler:permitted('allocation:read')},req=>I.transaction(pool,async c=>{const p=await A.planAccess(c,req,B.uuid(req.query.plan_id));if(p.status!=='OPEN')throw B.error(409,'销售计划已关闭');await c.query('SELECT ux_valid_contract($1,$2,$3)',[p.contract_id,p.project_id,p.customer_id]);const w=I.where(req.user.id,{search:req.query.search||''}),page=Number(req.query.page||1);if(!Number.isInteger(page)||page<1||page>1000000)throw B.error(400,'页码无效');const pred=`${w.text} AND v.project_id=$${w.values.length+1} AND v.status='在库' AND v.on_site AND v.sample<>'取样中' AND NOT EXISTS(SELECT 1 FROM loading_items WHERE bundle_id=v.uuid AND active) AND NOT EXISTS(SELECT 1 FROM stock_adjustments a JOIN adjustment_lines i ON i.adjustment_id=a.id WHERE i.bundle_no=v.id AND a.status IN('DRAFT','PENDING')) AND EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=v.project_id AND(s.warehouse_id IS NULL OR s.warehouse_id=v.warehouse_id) AND(s.customer_id IS NULL OR s.customer_id=$${w.values.length+2}))`,values=[...w.values,p.project_id,p.customer_id];return {plan:p,total:Number((await c.query(`SELECT count(*) FROM inventory_view v WHERE ${pred}`,values)).rows[0].count),page,page_size:20,items:(await c.query(`SELECT v.* FROM inventory_view v WHERE ${pred} ORDER BY v.id LIMIT 20 OFFSET $${values.length+1}`,[...values,(page-1)*20])).rows};}));
 app.post('/api/v1/v26/allocations',{preHandler:[permitted('allocation:write'),csrf]},req=>B.mutate(pool,req,async c=>{if(await require('./v261.cjs').enabled(c))throw B.error(410,'新备货请使用V2.6.1创建Lot及分阶段作业接口');return call(c,req,'v26_submit',[req.user.id,B.uuid(req.body.plan_id),req.body.lot_no,JSON.stringify(req.body.items)]);}));
 for(const action of ['approve','reject'])app.post('/api/v1/v26/allocations/:id/'+action,{preHandler:[permitted('allocation:review'),csrf]},req=>B.mutate(pool,req,c=>call(c,req,'v26_allocation_action',[req.user.id,B.uuid(req.params.id),B.version(req.body.version),action,req.body.note||''])));
 app.post('/api/v1/v26/allocations/:id/positions',{preHandler:[permitted('allocation:write'),csrf]},req=>B.mutate(pool,req,c=>call(c,req,'v26_register_positions',[req.user.id,B.uuid(req.params.id),B.version(req.body.version),JSON.stringify(req.body.items)])));
 app.get('/api/v1/v26/lots',{preHandler:permitted('load:read')},async req=>{const all=(await pool.query("SELECT id FROM allocations WHERE workflow_state IN('PREPARED','PARTIAL') ORDER BY created_at DESC")).rows,items=[];for(const row of all){try{const a=await A.orderAccess(pool,req,row.id);if(a.plan.status!=='OPEN')continue;const available=(await pool.query('SELECT b.id,b.bundle_no,b.gross_weight,b.net_weight,b.sheets_per_bundle,b.seal_no,b.location_id,l.code AS location FROM reservations r JOIN bundles b ON b.id=r.bundle_id JOIN locations l ON l.id=b.location_id WHERE r.allocation_id=$1 AND r.released_at IS NULL AND NOT EXISTS(SELECT 1 FROM loading_items WHERE bundle_id=b.id AND active) ORDER BY b.bundle_no',[a.id])).rows;if(available.length)items.push({...a,available,original_count:a.items.length,remaining_count:available.length,loaded_count:a.items.length-available.length,outbound_count:a.items.filter(b=>b.physical_status==='OUTBOUND').length});}catch(e){if(e.statusCode!==403)throw e;}}return {items};});
 app.patch('/api/v1/v26/loads/:id',{preHandler:[permitted('load:write'),csrf]},req=>B.mutate(pool,req,async c=>{const b=req.body||{};if(Object.keys(b).some(k=>!['version','vehicle_no','load_date'].includes(k)))throw B.error(400,'只允许修改车牌和装车日期，不允许直接修改状态或重量');return call(c,req,'fixed_edit_load',[req.user.id,B.uuid(req.params.id),B.version(b.version),B.text(b.vehicle_no,'车牌',80),B.date(b.load_date)]);}));
 app.post('/api/v1/v26/loads',{preHandler:[permitted('load:write'),csrf]},req=>B.mutate(pool,req,async c=>{if(!Array.isArray(req.body.bundle_ids)||!req.body.bundle_ids.length)throw B.error(400,'请选择本车捆包');return call(c,req,req.body.replaces_id?'v26_resubmit_load':'v26_create_load',[req.user.id,B.uuid(req.body.replaces_id||req.body.allocation_id),B.text(req.body.vehicle_no,'车牌',80),B.date(req.body.load_date),req.body.bundle_ids.map(B.uuid)]);}));
 const Dates=require('./outbound-date-corrections.cjs');
 for(const action of ['approve','reject','depart','correct','logistics-approve','logistics-reject','manager-approve','manager-reject']){
  const permission=action.startsWith('logistics-')?'outbound:logistics-review':action.startsWith('manager-')?'outbound:production-approve':
   ['approve','reject'].includes(action)?'load:review':action==='depart'?'load:execute':'load:write';
  app.post('/api/v1/v26/loads/:id/'+action,{preHandler:[permitted(permission),csrf]},req=>B.mutate(pool,req,async c=>{
   const body=req.body,id=B.uuid(req.params.id);
   if(action.startsWith('manager-')||action.startsWith('logistics-')){
    const stage=action.startsWith('manager-')?'FINAL_STOCK_ISSUE':'LOGISTICS_REVIEW';
    await OperationAudit.copperLoading(c,req,id,stage);
   }
   const day=action==='depart'&&Object.hasOwn(body,'outbound_date')?Dates.businessDate(req,body.outbound_date):null;
   const payload=day?{...body,departed_at:(await c.query('SELECT clock_timestamp() AS stamp')).rows[0].stamp}:body;
   const row=await call(c,req,'v26_load_action',[req.user.id,id,B.version(body.version),action,JSON.stringify(payload)]);
   if(day)await Dates.declare(c,req,{orderId:id,day});
   if(action==='manager-approve'&&row.workflow_state==='OUTBOUND')
    await require('./customs-bp.cjs').syncAfterCopperIssue(c,req,id);
   return {...row,outbound_date:await Dates.effectiveDate(c,id,false)};
  }));
 }
 app.get('/api/v1/v26/reviews/:type/:id',{preHandler:async req=>permitted(req.params.type==='loads'?'load:read':'allocation:read')(req)},async req=>{const id=B.uuid(req.params.id),type=req.params.type;if(!['allocations','loads'].includes(type))throw B.error(400,'单据类型无效');await(type==='allocations'?A.orderAccess:L.access)(pool,req,id);return {items:(await pool.query('SELECT r.*,u.display_name AS actor_name FROM workflow_reviews r JOIN users u ON u.id=r.actor_id WHERE '+(type==='allocations'?'allocation_id':'loading_id')+'=$1 ORDER BY id',[id])).rows};});
}};
