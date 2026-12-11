'use strict';
const crypto=require('crypto'),B=require('./business-common.cjs'),C=require('./cobalt.cjs');
const root='/api/v1/cobalt/preparations/',id='[0-9a-fA-F-]{36}';
const allowed=(path,method)=>['GET','POST'].includes(method)&&new RegExp('^'+root+id+'/work(?:'+(method==='GET'?'|/issues':method==='POST'?'/seal-check|/save|/sheet-preview|/bulk-preview|/bulk-apply|/submit|/approve|/return|/amend-request|/amend-approve|/amend-reject':'NEVER')+')$').test(path);
const enabled=async pool=>(await pool.query("SELECT to_regclass('public.co_work_batches') IS NOT NULL ok")).rows[0].ok;
const normalized=v=>String(v).replace(/^0+(?=\d)/,'').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
const fail=(status,code,details)=>Object.assign(B.error(status,code),details?{details}:{});
function decimal(value,label,{clear=false,grade=false}={}){if(clear&&(value===null||value===''))return null;if(typeof value!=='string'||!/^\d{1,16}(\.\d{1,12})?$/.test(value)||!/[1-9]/.test(value))throw fail(400,label);if(grade&&Number(value)>100)throw fail(400,label);if(label==='CO_WORK_WEIGHT_INVALID'&&Number(value)<=3)throw fail(400,label);return value;}
function fields(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw fail(400,'CO_WORK_INPUT_INVALID');}
const workAvailable=p=>p.status==='RECEIVED'||p.intake_flow_version===2&&['PREPARING','SITE_PENDING','PRODUCTION_PENDING'].includes(p.status);
function sealValue(value){
 if(value!==null&&typeof value!=='string')throw fail(400,'CO_WORK_SEAL_INVALID');
 const seal=value?.trim()||null;
 if(seal&&seal.length>80)throw fail(400,'CO_WORK_SEAL_INVALID');
 return seal;
}
async function sealConflicts(c,actor,prep,changes){
 if(!changes.length)return [];
 const {rows}=await c.query(`WITH submitted AS (
  SELECT x.bag_id,lower(trim(x.seal_no)) seal_key,b.bag_no FROM jsonb_to_recordset($3) x(bag_id uuid,seal_no text)
  JOIN co_bags b ON b.id=x.bag_id AND b.preparation_id=$2
 ), conflicts AS (
  SELECT s.bag_id,x.bag_no conflicting_bag_no FROM submitted s JOIN submitted x ON x.seal_key=s.seal_key AND x.bag_id<>s.bag_id
  UNION ALL
  SELECT s.bag_id,CASE WHEN EXISTS(SELECT 1 FROM user_scopes a WHERE a.user_id=$1 AND a.project_id=p.project_id
   AND (a.warehouse_id IS NULL OR a.warehouse_id=p.warehouse_id) AND a.customer_id IS NULL) THEN b.bag_no END
  FROM submitted s JOIN co_bag_work w ON w.seal_key=s.seal_key
  JOIN co_bags b ON b.id=w.bag_id JOIN co_preparations p ON p.id=w.preparation_id
  WHERE NOT EXISTS(SELECT 1 FROM submitted x WHERE x.bag_id=w.bag_id)
 )
 SELECT bag_id,conflicting_bag_no FROM conflicts ORDER BY bag_id,conflicting_bag_no`,[actor,prep,JSON.stringify(changes)]);
 return rows;
}
async function lock(c,req,preparation,version){const p=await C.document(c,req,preparation,true);if(!workAvailable(p))throw fail(409,'CO_WORK_RECEIPT_REQUIRED');await require('./cobalt-loading.cjs').assertUnoccupied(c,p.id);const w=(await c.query('SELECT * FROM co_work_batches WHERE preparation_id=$1 FOR UPDATE',[p.id])).rows[0];if(!w)throw fail(409,'CO_WORK_RECEIPT_REQUIRED');if(w.version!==B.version(version))throw fail(409,'CO_WORK_STALE_VERSION');return {p,w};}
const brief=w=>({id:w.preparation_id,version:w.version,status:w.status,amendment_status:w.amendment_status});
async function summary(c,prep){return (await c.query(`SELECT count(*)::int total_bags,count(*) FILTER(WHERE w.actual_gross_kg IS NOT NULL)::int weight_confirmed_bags,count(*) FILTER(WHERE w.sampled)::int sampled_bags,count(*) FILTER(WHERE w.seal_no IS NOT NULL)::int sealed_bags,count(*) FILTER(WHERE w.actual_gross_kg IS NOT NULL AND w.seal_no IS NOT NULL AND w.sampled)::int completed_bags,count(i.bag_id) FILTER(WHERE i.status<>'OUTBOUND')::int physical_bags,coalesce(sum(w.actual_gross_kg),0)::text actual_gross_kg,coalesce(sum(w.actual_net_kg),0)::text actual_net_kg,round(coalesce(sum(w.actual_gross_kg),0)/1000,4)::text actual_gross_mt,round(coalesce(sum(w.actual_net_kg),0)/1000,4)::text actual_net_mt FROM co_bags b LEFT JOIN co_bag_work w ON w.bag_id=b.id LEFT JOIN co_inventory i ON i.bag_id=b.id WHERE b.preparation_id=$1`,[prep])).rows[0];}
async function readiness(c,p,w,page=1){const counts=(await c.query(`SELECT count(*) FILTER(WHERE (i.bag_id IS NULL AND $2::boolean) OR x.bag_id IS NULL)::int missing_inventory,count(*) FILTER(WHERE x.actual_gross_kg IS NULL)::int unconfirmed_weight,count(*) FILTER(WHERE x.seal_no IS NULL)::int missing_seal,count(*) FILTER(WHERE NOT coalesce(x.sampled,false))::int unsampled,count(*) FILTER(WHERE (i.bag_id IS NULL AND $2::boolean) OR x.bag_id IS NULL OR x.actual_gross_kg IS NULL OR x.seal_no IS NULL OR NOT coalesce(x.sampled,false))::int issue_bags FROM co_bags b LEFT JOIN co_bag_work x ON x.bag_id=b.id LEFT JOIN co_inventory i ON i.bag_id=b.id WHERE b.preparation_id=$1`,[p.id,p.status==='RECEIVED'])).rows[0];const issues=(await c.query(`SELECT b.id bag_id,b.bag_no,((i.bag_id IS NULL AND $3::boolean) OR x.bag_id IS NULL) missing_inventory,(x.actual_gross_kg IS NULL) unconfirmed_weight,(x.seal_no IS NULL) missing_seal,NOT coalesce(x.sampled,false) unsampled FROM co_bags b LEFT JOIN co_bag_work x ON x.bag_id=b.id LEFT JOIN co_inventory i ON i.bag_id=b.id WHERE b.preparation_id=$1 AND((i.bag_id IS NULL AND $3::boolean) OR x.bag_id IS NULL OR x.actual_gross_kg IS NULL OR x.seal_no IS NULL OR NOT coalesce(x.sampled,false)) ORDER BY b.daily_number LIMIT 200 OFFSET $2`,[p.id,(page-1)*200,p.status==='RECEIVED'])).rows;const batch_issues=[];if(!workAvailable(p))batch_issues.push('RECEIPT_REQUIRED');return {...counts,batch_issues,issues,page,page_size:200,ready:workAvailable(p)&&batch_issues.length===0&&counts.issue_bags===0};}
async function bump(c,req,w,action,changes={},reason=null){const keys=Object.keys(changes),values=[w.preparation_id,req.user.id,action,reason,...keys.map(k=>changes[k])],set=keys.map((k,i)=>k+'=$'+(i+5));return (await c.query('UPDATE co_work_batches SET version=version+1,updated_by=$2,updated_at=clock_timestamp(),last_action=$3,last_reason=$4'+(set.length?','+set.join(','):'')+' WHERE preparation_id=$1 RETURNING *',values)).rows[0];}
async function syncInventory(c,p,status){await c.query('UPDATE co_inventory SET status=$2 WHERE preparation_id=$1 AND status<>$2',[p.id,status]);}
async function plan(c,prep,b,locked=false){fields(b,['batch_version','selection','action','gross_kg','preview_hash']);if(!['confirm_default_weight','set_weight','confirm_sampling'].includes(b.action))throw fail(400,'CO_WORK_INPUT_INVALID');const value=b.action==='set_weight'?decimal(b.gross_kg,'CO_WORK_WEIGHT_INVALID'):b.action==='confirm_default_weight'?'650':null;let ids=null;if(b.selection!=='ALL'){if(!Array.isArray(b.selection)||!b.selection.length||b.selection.length>10000)throw fail(400,'CO_WORK_SELECTION_INVALID');ids=[...new Set(b.selection.map(B.uuid))];if(ids.length!==b.selection.length)throw fail(400,'CO_WORK_SELECTION_INVALID');}const rows=(await c.query(`SELECT x.*,b.bag_no FROM co_bag_work x JOIN co_bags b ON b.id=x.bag_id WHERE x.preparation_id=$1 AND($2::uuid[] IS NULL OR x.bag_id=ANY($2)) ORDER BY x.bag_id${locked?' FOR UPDATE OF x':''}`,[prep,ids])).rows;if(!rows.length||ids&&rows.length!==ids.length)throw fail(400,'CO_WORK_SELECTION_INVALID');const changed=rows.filter(r=>b.action==='confirm_sampling'?!r.sampled:b.action==='confirm_default_weight'?r.actual_gross_kg===null:!r.actual_gross_kg||normalized(r.actual_gross_kg)!==normalized(value));const hash=crypto.createHash('sha256').update(JSON.stringify({prep,version:b.batch_version,action:b.action,value,rows:rows.map(r=>[r.bag_id,r.version])})).digest('hex');return {hash,value,rows,changed,action:b.action};}
async function preparationSheet(c,p,encoded){
 const imported=require('./cobalt-preparation-sheet.cjs').parse(encoded,p.preparation_batch_no);
 const {rows:bags}=await c.query(`SELECT b.id,b.bag_no,b.daily_number,w.version,w.sampled,w.seal_no,w.actual_gross_kg
  FROM co_bags b JOIN co_bag_work w ON w.bag_id=b.id WHERE b.preparation_id=$1 ORDER BY b.daily_number`,[p.id]);
 if(bags.length!==imported.length)throw fail(409,'Excel 袋数必须与当前备货单一致');
 const byNumber=new Map(bags.map(b=>[b.bag_no,b])),matches=imported.filter(b=>byNumber.has(b.bag_no)).length;
 if(matches!==bags.length){
  const generatedPrefix='MUS-CO-'+String(p.business_date instanceof Date?p.business_date.toISOString():p.business_date).slice(2,10).replaceAll('-','')+'-';
  if(p.status!=='PREPARING'||matches||bags.some(b=>b.bag_no!==generatedPrefix+String(b.daily_number).padStart(3,'0')||b.sampled||b.seal_no||b.actual_gross_kg!==null))
   throw fail(409,'袋号未完全匹配。只有未录入备货数据的系统自动袋号可按 Excel 顺序替换');
 }
 return imported.map((row,index)=>{
  const bag=matches?byNumber.get(row.bag_no):bags[index];
  return {bag_id:bag.id,version:bag.version,original_bag_no:bag.bag_no,...row};
 });
}
async function register({app,pool,permitted,csrf}){
 const read=permitted('co:read'),route='/api/v1/cobalt/preparations/:id/work';
 app.post(route+'/seal-check',{preHandler:[permitted('co:work-edit'),csrf]},req=>C.readTransaction(pool,async c=>{
  const p=await C.document(c,req,req.params.id);
  fields(req.body,['bags']);const bags=req.body.bags;
  if(!Array.isArray(bags)||bags.length>200)throw fail(400,'CO_WORK_INPUT_INVALID');
  const changes=bags.map(b=>{fields(b,['bag_id','seal_no']);return {bag_id:B.uuid(b.bag_id),seal_no:sealValue(b.seal_no)};});
  if(new Set(changes.map(b=>b.bag_id)).size!==changes.length)throw fail(400,'CO_WORK_SELECTION_INVALID');
  return {conflicts:await sealConflicts(c,req.user.id,p.id,changes)};
 }));
 app.get(route,{preHandler:read},req=>C.readTransaction(pool,async c=>{const p=await C.document(c,req,req.params.id);if(!workAvailable(p))throw fail(409,'CO_WORK_RECEIPT_REQUIRED');const w=(await c.query('SELECT *,round(arecoms_quantity_mt,5)::text arecoms_display_mt FROM co_work_batches WHERE preparation_id=$1',[p.id])).rows[0];if(!w)throw fail(409,'CO_WORK_RECEIPT_REQUIRED');const page=Number(req.query.bag_page||1),historyPage=Number(req.query.history_page||1);if(!Number.isInteger(page)||page<1||!Number.isInteger(historyPage)||historyPage<1)throw fail(400,'CO_WORK_INPUT_INVALID');return {id:p.id,document_no:p.document_no,preparation_batch_no:p.preparation_batch_no,created_by:p.created_by,prep_status:p.status,intake_flow_version:p.intake_flow_version,project_id:p.project_id,warehouse_id:p.warehouse_id,business_date:p.business_date,work:w,fulfillment:await require('./cobalt-execution.cjs').enabled(c)?(await c.query('SELECT order_id,state FROM co_load_executions WHERE preparation_id=$1',[p.id])).rows[0]||null:null,summary:await summary(c,p.id),metal:await require('./cobalt-metal.cjs').enabled(c)?await require('./cobalt-metal.cjs').preparation(c,p.id):null,readiness:await readiness(c,p,w),lines:(await c.query('SELECT l.bag_count,b.code production_batch_code FROM co_preparation_lines l LEFT JOIN co_production_batches b ON b.id=l.production_batch_id WHERE preparation_id=$1 ORDER BY b.code',[p.id])).rows,bags:(await c.query('SELECT x.*,b.bag_no,b.expected_gross_kg,b.expected_net_kg,b.packaging_kg,pos.location_id,loc.code location_code,pb.code production_batch_code FROM co_bag_work x JOIN co_bags b ON b.id=x.bag_id JOIN co_preparation_lines l ON l.id=b.line_id LEFT JOIN co_production_batches pb ON pb.id=l.production_batch_id LEFT JOIN co_positions pos ON pos.bag_id=b.id LEFT JOIN co_locations loc ON loc.id=pos.location_id WHERE x.preparation_id=$1 ORDER BY b.daily_number LIMIT 200 OFFSET $2',[p.id,(page-1)*200])).rows,bag_page:page,bag_page_size:200,history:(await c.query('SELECT e.*,b.bag_no,u.display_name actor_name FROM co_work_events e LEFT JOIN co_bags b ON b.id=e.bag_id JOIN users u ON u.id=e.actor_id WHERE e.preparation_id=$1 ORDER BY e.id DESC LIMIT 20 OFFSET $2',[p.id,(historyPage-1)*20])).rows.map(e=>({...e,actor_name_en:require('./employee-identity.cjs').englishName(e.actor_name)})),history_page:historyPage,history_total:Number((await c.query('SELECT count(*) FROM co_work_events WHERE preparation_id=$1',[p.id])).rows[0].count)};}));
 app.get(route+'/issues',{preHandler:read},req=>C.readTransaction(pool,async c=>{const p=await C.document(c,req,req.params.id),w=(await c.query('SELECT * FROM co_work_batches WHERE preparation_id=$1',[p.id])).rows[0],page=Number(req.query.page||1);if(!w)throw fail(409,'CO_WORK_RECEIPT_REQUIRED');if(!Number.isInteger(page)||page<1)throw fail(400,'CO_WORK_INPUT_INVALID');return readiness(c,p,w,page);}));
 app.post(route+'/sheet-preview',{bodyLimit:1510000,preHandler:[permitted('co:work-edit'),csrf]},req=>C.readTransaction(pool,async c=>{
  fields(req.body,['batch_version','file_base64']);
  const p=await C.document(c,req,req.params.id),w=(await c.query('SELECT status,version FROM co_work_batches WHERE preparation_id=$1',[p.id])).rows[0];
  if(w?.status!=='PREPARING'||w.version!==B.version(req.body.batch_version))throw fail(409,'CO_WORK_STALE_VERSION');
  return {items:await preparationSheet(c,p,req.body.file_base64)};
 }));
 app.post(route+'/save',{bodyLimit:1510000,preHandler:[read,csrf]},req=>C.mutation(pool,req,'co:work-edit',async c=>{
  const b=req.body;fields(b,['batch_version','bags','file_base64','cobalt_grade_pct','arecoms_quantity_mt']);const {p,w}=await lock(c,req,req.params.id,b.batch_version);if(w.status!=='PREPARING')throw fail(409,'CO_WORK_LOCKED');const changes={};if(b.file_base64!==undefined&&b.bags!==undefined)throw fail(400,'CO_WORK_INPUT_INVALID');
  const rows=b.file_base64===undefined?b.bags:(await preparationSheet(c,p,b.file_base64)).map(({original_bag_no,...row})=>row);
  if(Object.hasOwn(b,'cobalt_grade_pct'))changes.cobalt_grade_pct=decimal(b.cobalt_grade_pct,'CO_WORK_GRADE_INVALID',{clear:true,grade:true});if(Object.hasOwn(b,'arecoms_quantity_mt')){changes.arecoms_quantity_mt=decimal(b.arecoms_quantity_mt,'CO_WORK_ARECOMS_INVALID',{clear:true});changes.arecoms_input=changes.arecoms_quantity_mt;}
  if(rows!==undefined&&(!Array.isArray(rows)||rows.length>200))throw fail(400,'CO_WORK_INPUT_INVALID');if(!Object.keys(changes).length&&!rows?.length)throw fail(400,'CO_WORK_INPUT_INVALID');const seen=new Set(),proposedSeals=[];await c.query('SET CONSTRAINTS co_work_seal_unique DEFERRED');
  for(const line of rows||[]){fields(line,['bag_id','version','bag_no','actual_gross_kg','seal_no','sampled']);const bagId=B.uuid(line.bag_id);if(seen.has(bagId))throw fail(400,'CO_WORK_SELECTION_INVALID');seen.add(bagId);const old=(await c.query('SELECT * FROM co_bag_work WHERE bag_id=$1 AND preparation_id=$2 FOR UPDATE',[bagId,w.preparation_id])).rows[0];if(!old)throw fail(404,'CO_NOT_FOUND');if(old.version!==B.version(line.version))throw fail(409,'CO_WORK_BAG_STALE');const values=[bagId,req.user.id],sets=['version=version+1','updated_by=$2','updated_at=clock_timestamp()'],add=(field,value)=>{values.push(value);sets.push(field+'=$'+values.length);};
   if(Object.hasOwn(line,'actual_gross_kg')){const gross=line.actual_gross_kg===null?null:decimal(line.actual_gross_kg,'CO_WORK_WEIGHT_INVALID');add('actual_gross_kg',gross);sets.push("weight_confirmed_by=CASE WHEN actual_gross_kg IS NOT DISTINCT FROM $"+values.length+"::numeric THEN weight_confirmed_by WHEN $"+values.length+"::numeric IS NULL THEN NULL ELSE $2 END","weight_confirmed_at=CASE WHEN actual_gross_kg IS NOT DISTINCT FROM $"+values.length+"::numeric THEN weight_confirmed_at WHEN $"+values.length+"::numeric IS NULL THEN NULL ELSE clock_timestamp() END");}
   if(Object.hasOwn(line,'seal_no')){const seal=sealValue(line.seal_no);add('seal_no',seal);proposedSeals.push({bag_id:bagId,seal_no:seal});}
   if(Object.hasOwn(line,'sampled')){if(typeof line.sampled!=='boolean')throw fail(400,'CO_WORK_INPUT_INVALID');add('sampled',line.sampled);sets.push('sampled_by=CASE WHEN sampled=$'+values.length+' THEN sampled_by WHEN $'+values.length+' THEN $2 ELSE NULL END','sampled_at=CASE WHEN sampled=$'+values.length+' THEN sampled_at WHEN $'+values.length+' THEN clock_timestamp() ELSE NULL END');}
   let renamed=false;
   if(Object.hasOwn(line,'bag_no')){
    const next=B.text(line.bag_no,'袋号',48).toUpperCase();
    const before=(await c.query('SELECT bag_no FROM co_bags WHERE id=$1',[bagId])).rows[0].bag_no;
    if(before!==next){
     await c.query('SELECT correct_cobalt_preparation_bag($1,$2,$3,$4,$5)',[p.id,bagId,req.user.id,before,next]).catch(err=>{
      if(['23505','23514'].includes(err.code))throw fail(409,'袋号格式无效、已占用或当前状态不允许修改');
      throw err;
     });
     await B.audit(c,req,'cobalt_preparation_bag_number_changed','co_preparations',p.id,{bag_id:bagId,bag_no:before},{bag_id:bagId,bag_no:next});
     renamed=true;
    }
   }
   if(sets.length===3&&!renamed)throw fail(400,'CO_WORK_INPUT_INVALID');await c.query('UPDATE co_bag_work SET '+sets.join(',')+' WHERE bag_id=$1',values);
  }
  const conflicts=await sealConflicts(c,req.user.id,w.preparation_id,proposedSeals);
  if(conflicts.length)throw fail(409,'CO_WORK_SEAL_DUPLICATE',{conflicts});
  const updated=await bump(c,req,w,'WORK_SAVE',changes);return brief(updated);
 }));
 app.post(route+'/bulk-preview',{preHandler:[permitted('co:work-edit'),csrf]},req=>C.readTransaction(pool,async c=>{const p=await C.document(c,req,req.params.id),w=(await c.query('SELECT * FROM co_work_batches WHERE preparation_id=$1',[p.id])).rows[0];if(!w||w.status!=='PREPARING')throw fail(409,'CO_WORK_LOCKED');if(w.version!==B.version(req.body?.batch_version))throw fail(409,'CO_WORK_STALE_VERSION');const x=await plan(c,p.id,req.body);return {id:p.id,preview_hash:x.hash,batch_version:w.version,target_count:x.rows.length,affected_count:x.changed.length,action:x.action,gross_kg:x.value,examples:x.changed.slice(0,10).map(r=>({bag_no:r.bag_no,before_gross_kg:r.actual_gross_kg,after_gross_kg:x.action==='confirm_sampling'?r.actual_gross_kg:x.value,before_sampled:r.sampled,after_sampled:x.action==='confirm_sampling'?true:r.sampled}))};}));
 app.post(route+'/bulk-apply',{preHandler:[read,csrf]},req=>C.mutation(pool,req,'co:work-edit',async c=>{const b=req.body,{w}=await lock(c,req,req.params.id,b?.batch_version);if(w.status!=='PREPARING')throw fail(409,'CO_WORK_LOCKED');const x=await plan(c,w.preparation_id,b,true);if(b.preview_hash!==x.hash)throw fail(409,'CO_WORK_PREVIEW_STALE');if(x.changed.length){const ids=x.changed.map(r=>r.bag_id);if(x.action==='confirm_sampling')await c.query('UPDATE co_bag_work SET sampled=true,sampled_by=$2,sampled_at=clock_timestamp(),version=version+1,updated_by=$2,updated_at=clock_timestamp() WHERE bag_id=ANY($1)',[ids,req.user.id]);else await c.query('UPDATE co_bag_work SET actual_gross_kg=$3,weight_confirmed_by=$2,weight_confirmed_at=clock_timestamp(),version=version+1,updated_by=$2,updated_at=clock_timestamp() WHERE bag_id=ANY($1)',[ids,req.user.id,x.value]);}return {...brief(await bump(c,req,w,x.action==='confirm_sampling'?'BULK_SAMPLE':'BULK_WEIGHT')),affected_count:x.changed.length};}));
 for(const action of ['submit','approve','return','amend-request','amend-approve','amend-reject'])app.post(route+'/'+action,{preHandler:[read,csrf]},req=>{
  const permission={submit:'co:work-submit',approve:'co:completion-review',return:'co:completion-review','amend-request':'co:amend-request','amend-approve':'co:amend-review','amend-reject':'co:amend-review'}[action];
  return C.mutation(pool,req,permission,async c=>{fields(req.body,['batch_version','reason']);const {p,w}=await lock(c,req,req.params.id,req.body.batch_version),changes={},reason=['return','amend-request','amend-approve','amend-reject'].includes(action)?B.text(req.body.reason,'CO_REASON',1000):null;let event;
   if(action==='submit'){if(w.status!=='PREPARING')throw fail(409,'CO_WORK_LOCKED');const ready=await readiness(c,p,w);if(!ready.ready)throw fail(409,'CO_WORK_INCOMPLETE',ready);Object.assign(changes,{status:'PENDING_COMPLETION_REVIEW',submitted_by:req.user.id,submitted_at:new Date(),reviewed_by:null,reviewed_at:null,amendment_status:w.amendment_status==='PENDING'?'NONE':w.amendment_status});event='COMPLETION_SUBMIT';}
   if(action==='approve'||action==='return'){if(w.status!=='PENDING_COMPLETION_REVIEW')throw fail(409,'CO_WORK_LOCKED');Object.assign(changes,{status:action==='approve'?'COMPLETED':'PREPARING'});if(action==='approve')Object.assign(changes,{reviewed_by:req.user.id,reviewed_at:new Date()});event=action==='approve'?'COMPLETION_APPROVE':'COMPLETION_RETURN';}
   if(action==='amend-request'){if(w.status!=='COMPLETED'||w.amendment_status==='PENDING')throw fail(409,'CO_WORK_LOCKED');Object.assign(changes,{amendment_status:'PENDING',amendment_requested_by:req.user.id,amendment_requested_at:new Date(),amendment_reason:reason,amendment_reviewed_by:null,amendment_reviewed_at:null});event='AMENDMENT_REQUEST';}
   if(action==='amend-approve'||action==='amend-reject'){if(w.status!=='COMPLETED'||w.amendment_status!=='PENDING')throw fail(409,'CO_WORK_LOCKED');Object.assign(changes,{status:action==='amend-approve'?'PREPARING':'COMPLETED',amendment_status:action==='amend-approve'?'APPROVED':'REJECTED',amendment_reviewed_by:req.user.id,amendment_reviewed_at:new Date()});event=action==='amend-approve'?'AMENDMENT_APPROVE':'AMENDMENT_REJECT';}
   const updated=await bump(c,req,w,event,changes,reason);if(p.intake_flow_version===2&&p.status!=='RECEIVED'&&['submit','approve','return'].includes(action)){await c.query('UPDATE co_preparations SET status=$2,version=version+1'+(action==='approve'?',site_reviewed_by=$3,site_reviewed_at=now()':'')+' WHERE id=$1',action==='approve'?[p.id,'PRODUCTION_PENDING',req.user.id]:[p.id,action==='submit'?'SITE_PENDING':'PREPARING']);}if(updated.status!==w.status)await syncInventory(c,p,updated.status);await C.event(c,req,{id:p.id,status:w.status},event,updated.status,reason);return brief(updated);
  });
 });
}
module.exports={allowed,enabled,register,readiness,summary};
