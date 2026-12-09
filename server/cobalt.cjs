'use strict';
const crypto=require('crypto'),B=require('./business-common.cjs');
const canonical=v=>v&&typeof v==='object'?(Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))):v;
async function readTransaction(pool,fn){const c=await pool.connect();try{await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');const result=await fn(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
const prefix='/api/v1/cobalt',uuid='[0-9a-fA-F-]{36}';
const allowed=(path,method)=>method==='GET'&&(new RegExp('^'+prefix+'/(options|production-batches|preparations|operations/status|preparations/'+uuid+')$').test(path))||method==='POST'&&(new RegExp('^'+prefix+'/(preparations|preparations/'+uuid+'/(submit|site-approve|production-approve|reject|withdraw))$').test(path));
const enabled=async pool=>(await pool.query("SELECT to_regclass('public.co_preparations') IS NOT NULL ok")).rows[0].ok;
const fields=(body,keys)=>{if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))throw B.error(400,'CO_INVALID_INPUT');};
const visible=(alias='p')=>`EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=${alias}.project_id AND(s.warehouse_id IS NULL OR s.warehouse_id=${alias}.warehouse_id) AND s.customer_id IS NULL)`;
async function actor(c,req,permission){const u=(await c.query('SELECT u.id FROM users u JOIN role_permissions p ON p.role_code=u.role_code WHERE u.id=$1 AND u.active AND u.deleted_at IS NULL AND p.permission_code=$2',[req.user.id,permission])).rows[0];if(!u)throw B.error(403,'CO_PERMISSION_DENIED');return u;}
async function mutation(pool,req,permission,fn){if(req.productCode!=='CO_HYDROXIDE')throw B.error(409,'CO_PRODUCT_REQUIRED');const key=req.headers['idempotency-key'];if(typeof key!=='string'||!/^[-a-zA-Z0-9_]{8,128}$/.test(key))throw B.error(400,'CO_IDEMPOTENCY_REQUIRED');const route=req.method+' '+req.url.split('?')[0],hash=crypto.createHash('sha256').update(JSON.stringify(canonical(req.body))).digest('hex'),c=await pool.connect();try{await c.query('BEGIN');await require('./authorization-lease.cjs').lockBusiness(c,req);await actor(c,req,permission);await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.user.id+route+key]);const old=(await c.query('SELECT * FROM co_requests WHERE actor_id=$1 AND route=$2 AND key=$3',[req.user.id,route,key])).rows[0];if(old){if(old.request_hash!==hash)throw B.error(409,'CO_KEY_REUSED');await document(c,req,old.response.id);require('./authorization-lease.cjs').healthy(req);await c.query('COMMIT');return old.response;}const result=await fn(c);await c.query('INSERT INTO co_requests(actor_id,route,key,request_hash,response) VALUES($1,$2,$3,$4,$5)',[req.user.id,route,key,hash,result]);require('./authorization-lease.cjs').healthy(req);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');if(e.code==='23514'&&/^(?:CO_(?:LOADING|EXECUTION)|PREPARATION_REVERSAL)_[A-Z_]+$/.test(e.message))throw B.error(409,e.message);if(e.code==='42501'&&e.message==='PREPARATION_REVERSAL_FORBIDDEN')throw B.error(403,e.message);if(['23505','23503','23514','40001','40P01'].includes(e.code))throw B.error(409,'CO_STATE_CONFLICT');throw e;}finally{c.release();}}
const summary=p=>Object.fromEntries(['id','document_no','preparation_batch_no','business_date','bag_count','status','version','created_by','site_reviewed_by','production_reviewed_by','intake_flow_version','planned_location_id'].map(k=>[k,p[k]]));
async function event(c,req,p,action,status,reason){await c.query('INSERT INTO co_events(preparation_id,actor_id,action,from_status,to_status,reason) VALUES($1,$2,$3,$4,$5,$6)',[p.id,req.user.id,action,p.status||null,status,reason||null]);}
async function document(c,req,id,lock=false){const p=(await c.query(`SELECT p.* FROM co_preparations p WHERE p.id=$2 AND ${visible()}${lock?' FOR UPDATE OF p':''}`,[req.user.id,B.uuid(id)])).rows[0];if(!p)throw B.error(404,'CO_NOT_FOUND');return p;}
async function preparationLocations(c,req){
 if(!req.user.permissions.includes('co:create'))return [];
 return (await c.query(`SELECT l.id,l.code,l.project_id,l.warehouse_id,z.name zone_name,z.name_en zone_name_en
  FROM co_locations l JOIN co_zones z ON z.id=l.zone_id
  WHERE l.active AND z.active AND l.occupied_by IS NULL AND EXISTS(
   SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=l.project_id AND (s.warehouse_id IS NULL OR s.warehouse_id=l.warehouse_id) AND s.customer_id IS NULL)
  ORDER BY z.code,l.code`,[req.user.id])).rows;
}
async function register({app,pool,auth,permitted,csrf,workEnabled=false,stockEnabled=false,salesEnabled=false,loadingEnabled=false,executionEnabled=false,packingEnabled=false,metalEnabled=false}){
 const read=permitted('co:read'),writes=[csrf];
 app.get(prefix+'/options',{preHandler:read},async req=>({projects:(await pool.query('SELECT p.id,p.name FROM projects p WHERE EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=p.id AND s.customer_id IS NULL) ORDER BY p.name',[req.user.id])).rows,warehouses:(await pool.query('SELECT w.id,w.name,w.project_id FROM warehouses w WHERE EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=w.project_id AND(s.warehouse_id IS NULL OR s.warehouse_id=w.id) AND s.customer_id IS NULL) ORDER BY w.name',[req.user.id])).rows,locations:await preparationLocations(pool,req),limits:{maxBags:10000,maxLines:100},weightsKg:{gross:650,packaging:3,net:647}}));
 app.get(prefix+'/production-batches',{preHandler:read},async req=>({items:(await pool.query('SELECT b.id,b.code,b.project_id FROM co_production_batches b WHERE EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=b.project_id AND s.customer_id IS NULL) ORDER BY b.created_at DESC LIMIT 500',[req.user.id])).rows}));
 app.get(prefix+'/preparations',{preHandler:read},async req=>{const page=Number(req.query.page||1);if(!Number.isInteger(page)||page<1)throw B.error(400,'CO_INVALID_INPUT');const status=req.query.status||'';if(status&&!['DRAFT','PREPARING','SITE_PENDING','PRODUCTION_PENDING','REJECTED','WITHDRAWN','RECEIVED'].includes(status))throw B.error(400,'CO_INVALID_INPUT');const where=visible()+" AND($2='' OR p.status=$2)";return {summary:(await pool.query(`SELECT count(*) FILTER(WHERE p.status='DRAFT')::int draft,count(*) FILTER(WHERE p.status='SITE_PENDING')::int site_pending,count(*) FILTER(WHERE p.status='PRODUCTION_PENDING')::int production_pending,count(*) FILTER(WHERE p.status='RECEIVED')::int received FROM co_preparations p WHERE ${visible()}`,[req.user.id])).rows[0],items:(await pool.query(`SELECT p.*,p.bag_count*650 AS expected_gross_kg,p.bag_count*647 AS expected_net_kg FROM co_preparations p WHERE ${where} ORDER BY ${B.documentOrder({pending:"p.status IN('SITE_PENDING','PRODUCTION_PENDING','PREPARING')",created:'p.created_at',id:'p.id'})} LIMIT 50 OFFSET $3`,[req.user.id,status,(page-1)*50])).rows,total:Number((await pool.query(`SELECT count(*) FROM co_preparations p WHERE ${where}`,[req.user.id,status])).rows[0].count),page};});
 app.get(prefix+'/preparations/:id',{preHandler:read},async req=>readTransaction(pool,async c=>{const p=await document(c,req,req.params.id),page=Number(req.query.bag_page||1);if(!Number.isInteger(page)||page<1)throw B.error(400,'CO_INVALID_INPUT');return {...p,metal:await require('./cobalt-metal.cjs').enabled(c)?await require('./cobalt-metal.cjs').preparation(c,p.id):null,work:workEnabled&&p.status!=='WITHDRAWN'?(await c.query('SELECT status,version FROM co_work_batches WHERE preparation_id=$1',[p.id])).rows[0]||null:null,lines:(await c.query('SELECT l.*,b.code production_batch_code FROM co_preparation_lines l LEFT JOIN co_production_batches b ON b.id=l.production_batch_id WHERE l.preparation_id=$1 ORDER BY b.code',[p.id])).rows,bags:(await c.query('SELECT b.*,p.code production_batch_code,i.status inventory_status,i.loading_eligible FROM co_bags b JOIN co_preparation_lines l ON l.id=b.line_id LEFT JOIN co_production_batches p ON p.id=l.production_batch_id LEFT JOIN co_inventory i ON i.bag_id=b.id WHERE b.preparation_id=$1 ORDER BY b.daily_number LIMIT 200 OFFSET $2',[p.id,(page-1)*200])).rows,bag_page:page,bag_page_size:200,inventory:{physical_bags:Number((await c.query("SELECT count(*) FROM co_inventory WHERE preparation_id=$1 AND status<>'OUTBOUND'",[p.id])).rows[0].count),loadable_bags:0},events:(await c.query('SELECT e.*,u.display_name actor_name FROM co_events e JOIN users u ON u.id=e.actor_id WHERE preparation_id=$1 ORDER BY e.id',[p.id])).rows.map(e=>({...e,actor_name_en:require('./employee-identity.cjs').englishName(e.actor_name)}))};}));
 app.post(prefix+'/preparations',{preHandler:[permitted('co:create'),...writes]},req=>mutation(pool,req,'co:create',async c=>{
  const b=req.body;fields(b,['preparation_plan_id','project_id','warehouse_id','total_bags','lines','planned_location_id','preparation_plan_version']);
  const plans=require('./preparation-plans.cjs'),plan=await plans.claim(c,req,b.preparation_plan_id);
  if(b.preparation_plan_version!==undefined&&plan.version!==B.version(b.preparation_plan_version))throw B.error(409,'PREPARATION_PLAN_STALE');
  if(plan.reversal_id){
   if(Object.keys(b).some(key=>!['preparation_plan_id','preparation_plan_version'].includes(key)))throw B.error(400,'PREPARATION_REVERSAL_INVALID');
   const {rows:[work]}=await c.query('SELECT cobalt_preparation_restart($1,$2) id',[req.user.id,plan.id]);
   return summary(await document(c,req,work.id));
  }
  const project=plan.project_id,warehouse=plan.warehouse_id;
  if(b.project_id&&B.uuid(b.project_id).toLowerCase()!==project||b.warehouse_id&&B.uuid(b.warehouse_id).toLowerCase()!==warehouse)throw B.error(400,'作业项目或仓库与已审批计划不一致');
  await B.scope(c,req,project,warehouse);if(!(await c.query('SELECT 1 FROM warehouses WHERE id=$1 AND project_id=$2',[warehouse,project])).rowCount)throw B.error(400,'CO_INVALID_WAREHOUSE');
  const planned=b.planned_location_id?B.uuid(b.planned_location_id):null;
  if(planned&&!(await c.query(`SELECT 1 FROM co_locations l JOIN co_zones z ON z.id=l.zone_id
   WHERE l.id=$1 AND l.project_id=$2 AND l.warehouse_id=$3 AND l.active AND z.active AND l.occupied_by IS NULL`,[planned,project,warehouse])).rowCount)throw B.error(409,'CO_STOCK_LOCATION_UNAVAILABLE');
  const preparationOnly=b.lines===undefined,inputLines=preparationOnly?[{bag_count:b.total_bags}]:b.lines;if(!Array.isArray(inputLines)||!inputLines.length||inputLines.length>100||!Number.isInteger(b.total_bags)||b.total_bags<1||b.total_bags>10000)throw B.error(400,'CO_INVALID_COUNTS');let total=0;const lines=[];
  for(const line of inputLines){if(preparationOnly){total+=line.bag_count;lines.push({batch:null,count:line.bag_count});continue;}fields(line,['production_batch_id','production_batch_code','bag_count']);if(!Number.isInteger(line.bag_count)||line.bag_count<1||line.bag_count>10000||!!line.production_batch_id===!!line.production_batch_code)throw B.error(400,'CO_INVALID_COUNTS');total+=line.bag_count;let batch;if(line.production_batch_id)batch=(await c.query('SELECT id FROM co_production_batches WHERE id=$1 AND project_id=$2',[B.uuid(line.production_batch_id),project])).rows[0];else{const code=B.text(line.production_batch_code,'CO_BATCH',80).toUpperCase();batch=(await c.query('INSERT INTO co_production_batches(project_id,code,created_by) VALUES($1,$2,$3) ON CONFLICT(project_id,code) DO NOTHING RETURNING id',[project,code,req.user.id])).rows[0]||(await c.query('SELECT id FROM co_production_batches WHERE project_id=$1 AND code=$2',[project,code])).rows[0];}if(!batch||lines.some(l=>l.batch===batch.id))throw B.error(400,'CO_INVALID_BATCH');lines.push({batch:batch.id,count:line.bag_count});}
  if(total!==b.total_bags)throw B.error(400,'CO_TOTAL_MISMATCH');
  const date=(await c.query("WITH moment AS MATERIALIZED(SELECT clock_timestamp() AT TIME ZONE 'Africa/Lubumbashi' d) SELECT d::date business_date,to_char(d,'YYMMDD') date_code,to_char(d,'YYYY') business_year,nextval('co_preparation_number') n FROM moment")).rows[0],code='CO-PREP-'+date.date_code+'-'+String(date.n).padStart(2,'0');
  const batchNumber=plan.batch_no;
  const p=(await c.query('INSERT INTO co_preparations(document_no,preparation_batch_no,project_id,warehouse_id,business_date,bag_count,created_by,identity_mode,planned_location_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',[code,batchNumber,project,warehouse,date.business_date,total,req.user.id,preparationOnly?'PREPARATION':'LEGACY_BATCH',planned])).rows[0];
  const counter=(await c.query('INSERT INTO co_number_counters VALUES($1,$2) ON CONFLICT(business_date) DO UPDATE SET last_number=co_number_counters.last_number+EXCLUDED.last_number RETURNING last_number',[p.business_date,total])).rows[0];let first=BigInt(counter.last_number)-BigInt(total)+1n;
  for(const line of lines){const l=(await c.query('INSERT INTO co_preparation_lines(preparation_id,project_id,production_batch_id,bag_count) VALUES($1,$2,$3,$4) RETURNING id',[p.id,project,line.batch,line.count])).rows[0];await c.query("INSERT INTO co_bags(preparation_id,line_id,business_date,daily_number,bag_no) SELECT $1,$2,$3,n,'MUS-CO-'||$4||'-'||CASE WHEN n<1000 THEN lpad(n::text,3,'0') ELSE n::text END FROM generate_series($5::bigint,$6::bigint) n",[p.id,l.id,p.business_date,date.date_code,String(first),String(first+BigInt(line.count)-1n)]);first+=BigInt(line.count);}
  await plans.bind(c,req,plan,p.id);
  await event(c,req,{id:p.id},'CREATE','DRAFT');return summary(p);
 }));
 for(const action of ['submit','site-approve','production-approve','reject','withdraw'])app.post(prefix+'/preparations/:id/'+action,{preHandler:[read,csrf]},async req=>{
  const permission={submit:'co:submit','site-approve':'co:site-review','production-approve':'co:production-review',withdraw:'co:withdraw',reject:'co:read'}[action];
  return mutation(pool,req,permission,async c=>{fields(req.body,['version','reason']);const p=await document(c,req,req.params.id,true);if(p.version!==B.version(req.body.version))throw B.error(409,'CO_STALE_VERSION');let target,changes='',reason=null;
   if(action==='submit'){if(req.user.id!==p.created_by||!['DRAFT','REJECTED'].includes(p.status))throw B.error(409,'CO_INVALID_STATE');target=p.intake_flow_version===2?'PREPARING':'SITE_PENDING';changes=',submitted_by=$3,submitted_at=now(),site_reviewed_by=NULL,site_reviewed_at=NULL,production_reviewed_by=NULL,production_reviewed_at=NULL';}
   if(action==='site-approve'){if(p.intake_flow_version===2)throw B.error(409,'CO_SITE_AFTER_WORK_REQUIRED');if(p.status!=='SITE_PENDING')throw B.error(409,'CO_INVALID_STATE');target='PRODUCTION_PENDING';changes=',site_reviewed_by=$3,site_reviewed_at=now()';}
   if(action==='production-approve'){if(p.status!=='PRODUCTION_PENDING')throw B.error(409,'CO_INVALID_STATE');target='RECEIVED';changes=',production_reviewed_by=$3,production_reviewed_at=now()';}
   if(action==='reject'){if(!['SITE_PENDING','PRODUCTION_PENDING'].includes(p.status))throw B.error(409,'CO_INVALID_STATE');await actor(c,req,p.status==='SITE_PENDING'?'co:site-review':'co:production-review');reason=B.text(req.body.reason,'CO_REASON',1000);target='REJECTED';if(p.intake_flow_version===2){if(p.status!=='PRODUCTION_PENDING')throw B.error(409,'CO_SITE_AFTER_WORK_REQUIRED');const w=(await c.query('SELECT * FROM co_work_batches WHERE preparation_id=$1 FOR UPDATE',[p.id])).rows[0];await c.query("UPDATE co_work_batches SET status='PREPARING',version=version+1,updated_by=$2,updated_at=clock_timestamp(),last_action='PRODUCTION_RETURN',last_reason=$3,reviewed_by=NULL,reviewed_at=NULL WHERE preparation_id=$1",[p.id,req.user.id,reason]);target='PREPARING';changes=',site_reviewed_by=NULL,site_reviewed_at=NULL,production_reviewed_by=NULL,production_reviewed_at=NULL';}}
   if(action==='withdraw'){if(req.user.id!==p.created_by||!(p.intake_flow_version===2?['DRAFT','PREPARING']:['DRAFT','REJECTED','SITE_PENDING']).includes(p.status))throw B.error(409,'CO_INVALID_STATE');
    if(p.status==='PREPARING'&&(await c.query('SELECT 1 FROM co_positions WHERE preparation_id=$1 AND location_id IS NOT NULL UNION ALL SELECT 1 FROM co_bag_work WHERE preparation_id=$1 AND (sampled OR seal_no IS NOT NULL OR actual_gross_kg IS NOT NULL) LIMIT 1',[p.id])).rowCount)throw B.error(409,'PREPARATION_REVERSAL_STOCK_CONFLICT');
    reason=B.text(req.body.reason,'CO_REASON',1000);target='WITHDRAWN';}
   const updated=(await c.query('UPDATE co_preparations SET status=$2,version=version+1'+changes+' WHERE id=$1 RETURNING *',changes.includes('$3')?[p.id,target,req.user.id]:[p.id,target])).rows[0];
   if(target==='RECEIVED')await c.query("INSERT INTO co_inventory(bag_id,preparation_id,received_by,status) SELECT id,preparation_id,$2,$3 FROM co_bags WHERE preparation_id=$1",[p.id,req.user.id,p.intake_flow_version===2?'COMPLETED':'PREPARING']);
   await event(c,req,p,action==='reject'?'REJECT':action.toUpperCase().replaceAll('-','_'),target,reason);return summary(updated);
  });
 });
 const Metal=metalEnabled?require('./cobalt-metal.cjs'):null;
 const metalSubmission=Metal?.authorizeSubmission(auth);
 app.get(prefix+'/operations/status',async req=>{
  const {key,path,method}=req.query,route=typeof path==='string'?'/api/v1'+path:'';
  const submission=Metal?.isSubmission(route,method);
  const outboundCorrection=executionEnabled&&(require('./outbound-date-corrections.cjs').allowed(route,method)||
   require('./outbound-transport-corrections.cjs').allowed(route,method));
  await (submission?metalSubmission:outboundCorrection?permitted('load:read'):read)(req);
  if(method!=='POST'||typeof key!=='string'||!/^[-a-zA-Z0-9_]{8,128}$/.test(key)||!route||
   !allowed(route,method)&&!require('./dispatch-transport.cjs').allowed(route,method)&&
   !require('./preparation-reversals.cjs').allowed(route,method)&&
   !(workEnabled&&require('./cobalt-work.cjs').allowed(route,method))&&
   !(stockEnabled&&require('./cobalt-stock.cjs').allowed(route,method))&&
   !(salesEnabled&&require('./cobalt-sales.cjs').allowed(route,method))&&
   !(loadingEnabled&&require('./cobalt-loading.cjs').allowed(route,method))&&
   !(executionEnabled&&require('./cobalt-execution.cjs').allowed(route,method))&&
   !(packingEnabled&&require('./cobalt-packing.cjs').allowed(route,method))&&!Metal?.allowed(route,method))
   throw B.error(400,'CO_INVALID_INPUT');
  const r=(await pool.query('SELECT response FROM co_requests WHERE actor_id=$1 AND route=$2 AND key=$3',[req.user.id,method+' '+route,key])).rows[0];
  if(!r)return {committed:false,state:'UNKNOWN',notice:'结果尚未确认，请保留原幂等键'};
  const result=r.response;
  if(submission||outboundCorrection)await B.scope(pool,req,result.project_id,result.warehouse_id,result.customer_id);
  return {committed:true,state:'CONFIRMED',entity_id:result.id,notice:'已确认钴业务操作结果'};
 });
}
module.exports={allowed,enabled,register,mutation,document,event,readTransaction};
