'use strict';
const B=require('./business-common.cjs'),C=require('./cobalt.cjs'),S=require('./export-shipping.cjs'),R=require('./gate-render.cjs'),PL=require('./packing-list.cjs'),T=require('../dist/tonnes.js');
const uuid='[0-9a-fA-F-]{36}';
function allowed(p,m){const root='/api/v1/(?:cobalt/)?gate-permits';return m==='GET'&&new RegExp('^'+root+'(?:|/tasks|/operations/status|/'+uuid+'|/'+uuid+'/revisions/[1-9][0-9]*/(?:file|view))$').test(p)||m==='POST'&&new RegExp('^'+root+'/(?:from/'+uuid+'|'+uuid+'/(?:revise|print|exit))$').test(p);}
const download=p=>new RegExp('^/api/v1/(?:cobalt/)?gate-permits/'+uuid+'/revisions/[1-9][0-9]*/file$').test(p);
const fields=(b,keys)=>{if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!keys.includes(k)))throw B.error(400,'GATE_INPUT');};
async function source(c,req,id,ready=true){
 if(req.productCode==='CO_HYDROXIDE'){const x=await require('./cobalt-execution.cjs').access(c,req,id),o=(await c.query('SELECT * FROM co_outbounds WHERE order_id=$1',[id])).rows[0];if(ready&&(!o||x.order.status!=='OUTBOUND'||x.execution?.state!=='OUTBOUND'))throw B.error(409,'GATE_FINAL_APPROVAL_REQUIRED');const s=o?.snapshot;return {project_id:x.plan.project_id,customer_id:x.plan.customer_id,order_id:id,product_code:req.productCode,posted_at:o?.posted_at,source_version:x.order.version,truck_no:(s?.order||x.order).transport_snapshot.truck_no,driver_name:(s?.order||x.order).transport_snapshot.driver_name,packing_list_no:s?.plan.packing_list_no||x.plan.packing_list_no,quantity:(s?.order||x.order).bag_count,sheets:null,batch_number:(await c.query('SELECT preparation_batch_no FROM co_preparations WHERE id=$1',[x.order.preparation_id])).rows[0]?.preparation_batch_no,net_kg:String((s?.order||x.order).actual_net_kg),customer_name:s?.customer.name||x.plan.customer_name,source_outbound_id:o?.id,remark:''};}
 const l=await S.load(c,req,id,false);if(ready&&(!l.posted||(await c.query("SELECT 1 FROM outbound_corrections WHERE loading_id=$1 AND kind='RETURN_OUTBOUND' AND status IN('REQUESTED','AUTHORIZED','RETURN_VERIFIED','APPLIED')",[id])).rowCount))throw B.error(409,'GATE_FINAL_APPROVAL_REQUIRED');if(!ready)return {project_id:l.project_id,customer_id:l.customer_id,order_id:id,product_code:req.productCode,posted_at:l.outbound_at};const d=await S.detail(c,req,id),t=d.transport.fields;if(d.total_net_weight==null||d.items.some(i=>!Number.isInteger(i.sheets_per_bundle)||i.sheets_per_bundle<1))throw B.error(409,'GATE_SOURCE_MISSING');return {project_id:l.project_id,customer_id:l.customer_id,order_id:id,product_code:req.productCode,posted_at:d.outbound_at,source_version:l.version,truck_no:t.vehicle_no||l.vehicle_no,driver_name:t.driver_name,packing_list_no:d.loading_plan?.packing_list_no||d.document?.document_no||t.packing_list_no,quantity:d.bundle_count,sheets:d.items.reduce((n,i)=>n+i.sheets_per_bundle,0),batch_number:[...new Set(d.lots||[])].sort().join(' / '),net_kg:(Number(T.scaled(d.total_net_weight,6))/1000).toString(),customer_name:d.customer_name,source_outbound_id:d.outbound_no,remark:''};
}
async function access(c,req,id,lock=false){const p=(await c.query('SELECT * FROM gate_permits WHERE id=$1 AND product_code=$2'+(lock?' FOR UPDATE':''),[B.uuid(id),req.productCode])).rows[0];if(!p)throw B.error(404,'GATE_NOT_FOUND');await source(c,req,p.co_order_id||p.cu_loading_id,false);return p;}
async function event(c,req,id,action,before,after){await c.query('INSERT INTO gate_events(permit_id,actor_id,action,before_data,after_data) VALUES($1,$2,$3,$4,$5)',[id,req.user.id,action,before,after]);await B.audit(c,req,action,'gate_permits',id,before,after);}
async function mutate(pool,req,permission,fn){const key=req.headers['idempotency-key'];if(typeof key!=='string'||!/^[-a-zA-Z0-9_]{8,128}$/.test(key))throw B.error(400,'GATE_KEY_REQUIRED');const c=await pool.connect(),route=req.method+' '+req.url.split('?')[0],hash=PL.digest(Buffer.from(JSON.stringify(require('./cobalt-stock.cjs').canonical(req.body||{}))));try{await c.query('BEGIN');await require('./authorization-lease.cjs').lockBusiness(c,req);if(!(await c.query('SELECT 1 FROM users u JOIN role_permissions r ON r.role_code=u.role_code WHERE u.id=$1 AND u.active AND u.deleted_at IS NULL AND r.permission_code=$2',[req.user.id,permission])).rowCount)throw B.error(403,'GATE_PERMISSION');await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.user.id+req.productCode+route+key]);const old=(await c.query('SELECT * FROM gate_requests WHERE actor_id=$1 AND product_code=$2 AND route=$3 AND key=$4',[req.user.id,req.productCode,route,key])).rows[0];if(old){if(hash!==old.request_hash)throw B.error(409,'GATE_KEY_REUSED');if(old.response.permit_id)await access(c,req,old.response.permit_id);require('./authorization-lease.cjs').healthy(req);await c.query('COMMIT');return old.response;}const result=await fn(c);await c.query('INSERT INTO gate_requests(actor_id,product_code,route,key,request_hash,response) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,req.productCode,route,key,hash,result]);require('./authorization-lease.cjs').healthy(req);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');if(['23505','23514','23503','40001','40P01'].includes(e.code))throw B.error(409,/^GATE_/.test(e.message)?e.message:'GATE_CONFLICT');throw e;}finally{c.release();}}
async function revision(c,req,id,rev){const p=await access(c,req,id),r=(await c.query('SELECT * FROM gate_permit_revisions WHERE permit_id=$1 AND revision=$2',[p.id,Number(rev)])).rows[0];if(!r)throw B.error(404,'GATE_NOT_FOUND');if(PL.digest(r.content)!==r.file_sha256||PL.digest(Buffer.from(r.print_html))!==r.html_sha256)throw B.error(409,'GATE_HASH_MISMATCH');return {p,r};}
const projectDate=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
async function issue(c,req,orderId,p,reason){const s=await source(c,req,orderId);if(!s.batch_number||!s.truck_no||!s.driver_name||!s.packing_list_no||!s.quantity||!s.net_kg)throw B.error(409,'GATE_SOURCE_MISSING');const date=projectDate();let rev=1;if(!p){const seq=(await c.query("SELECT nextval('gate_permit_numbers')::text n")).rows[0].n,document_no='RMM-'+(req.productCode==='CO_HYDROXIDE'?'CO':'CU')+'-'+date.slice(0,4)+'-GP'+seq.padStart(2,'0');p=(await c.query('INSERT INTO gate_permits(product_code,cu_loading_id,co_order_id,project_id,customer_id,document_no,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[req.productCode,req.productCode==='CU_CATHODE'?orderId:null,req.productCode==='CO_HYDROXIDE'?orderId:null,s.project_id,s.customer_id,document_no,req.user.id])).rows[0];}else{if(p.state==='EXITED')throw B.error(409,'GATE_ALREADY_EXITED');rev=p.current_revision+1;}
 const snapshot={...s,document_no:s.batch_number,business_date:date,applicant:req.user.display_name},rendered=await R.render(snapshot),html=R.html(rendered.layout,snapshot.document_no);await c.query('INSERT INTO gate_permit_revisions(permit_id,revision,snapshot,template_sha256,file_sha256,html_sha256,content,print_html,reason,generated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[p.id,rev,snapshot,rendered.template_sha256,rendered.file_sha256,PL.digest(Buffer.from(html)),rendered.buffer,html,reason,req.user.id]);if(rev>1)await c.query('UPDATE gate_permits SET current_revision=$2,version=version+1 WHERE id=$1',[p.id,rev]);await event(c,req,p.id,rev===1?'gate_issued':'gate_revised',null,{revision:rev,source_order:orderId,document_no:p.document_no});return {permit_id:p.id,revision:rev};
}
async function list(c,req,tasks=false){
 const q=req.query||{},page=Number(q.page||1),state=q.state==='HISTORY_PENDING'?'EXITED':q.state||'',size=tasks?300:30;
 if(!Number.isInteger(page)||page<1||page>100000||!['','READY','EXITED','MISSING'].includes(state))throw B.error(400,'GATE_INPUT');
 const filter=key=>q[key]?B.text(q[key],key,160):'';
 const product=req.productCode,co=product==='CO_HYDROXIDE';
 const scope=co?`EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=sp.project_id
  AND(s.warehouse_id IS NULL OR s.warehouse_id=sp.warehouse_id) AND(s.customer_id IS NULL OR s.customer_id=sp.customer_id))`:S.scope;
 const from=co?`FROM co_loading_orders l JOIN co_sales_plans sp ON sp.id=l.sales_plan_id
  JOIN co_outbounds ob ON ob.order_id=l.id JOIN co_load_executions e ON e.order_id=l.id
  LEFT JOIN gate_permits g ON g.co_order_id=l.id WHERE l.status='OUTBOUND' AND e.state='OUTBOUND' AND ${scope}`:
  `FROM loading_orders l JOIN copper_customers cu ON cu.id=l.customer_id
  JOIN copper_loading_vehicle vehicle ON vehicle.loading_id=l.id LEFT JOIN gate_permits g ON g.cu_loading_id=l.id
  WHERE (${S.posted}) AND ${scope} AND NOT EXISTS(SELECT 1 FROM outbound_corrections cr
  WHERE cr.loading_id=l.id AND cr.kind='RETURN_OUTBOUND' AND cr.status IN('REQUESTED','AUTHORIZED','RETURN_VERIFIED','APPLIED'))`;
 const plate=co?"l.transport_snapshot->>'truck_no'":'vehicle.vehicle_no';
 const customer=co?"ob.snapshot->'customer'->>'name'":'cu.name',stamp=co?'ob.posted_at':'l.manager_at';
 const batch=co?"(SELECT preparation_batch_no FROM co_preparations WHERE id=l.preparation_id)":
  "(SELECT string_agg(DISTINCT a.lot_no,' / ' ORDER BY a.lot_no) FROM loading_items i JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id WHERE i.loading_id=l.id AND NOT i.plan_removed)";
 const live=`SELECT ${batch} batch_number,l.id order_id,l.code,${plate} truck_no,${customer} customer_name,${stamp} approved_at,l.created_at,
  g.id permit_id,g.document_no,coalesce(g.state,'MISSING') state,g.version,g.current_revision,
  EXISTS(SELECT 1 FROM gate_print_jobs p WHERE p.permit_id=g.id AND p.revision=g.current_revision) current_print_requested,
  (SELECT actual_exit_at FROM gate_exits WHERE permit_id=g.id) actual_exit_at,NULL::uuid historical_source_id,
  NULL::uuid historical_detail_id,NULL::text shipping_date ${from}`;
 const archive=tasks?" AND $2::text IS NOT NULL":' UNION ALL '+require('./historical-gate.cjs').listSql;
 const candidates='WITH all_rows AS MATERIALIZED ('+live+archive+') ';
 const bpNumber=alias=>`(SELECT string_agg(DISTINCT bp.number,' / ' ORDER BY bp.number)
   FROM customs_bp_documents d LEFT JOIN LATERAL (
    SELECT r.snapshot->>'number' number FROM customs_bp_revisions r WHERE r.document_id=d.id ORDER BY r.revision DESC LIMIT 1
   ) revision ON true CROSS JOIN LATERAL (SELECT coalesce(nullif(revision.number,''),d.document_no) number) bp
   WHERE ${alias}.historical_source_id IS NULL AND d.product_code=$2
    AND coalesce(d.current_source_ids,d.source_ids) @> ARRAY[${alias}.order_id])`;
 const filtered=`FROM all_rows WHERE ($3='' OR strpos(lower(coalesce(batch_number,'')),lower($3))>0 OR ($8<>'' AND strpos(lower(coalesce(document_no,'')),lower($8))>0))
  AND ($4='' OR strpos(lower(coalesce(truck_no,'')),lower($4))>0)
  AND ($5='' OR customer_name=$5)
  AND ($6::date IS NULL OR (approved_at AT TIME ZONE 'Africa/Lubumbashi')::date=$6)
  AND ($7='' OR strpos(lower(concat_ws(' ',code,document_no,batch_number,truck_no,customer_name)),lower($7))>0)`+
  (tasks?" AND state<>'EXITED' AND $12::text=''":` AND ($12='' OR strpos(lower(coalesce(${bpNumber('all_rows')},'')),lower($12))>0)`);
 const values=[req.user.id,product,filter('batch_no')||filter('permit_no'),filter('truck_no'),filter('customer'),q.approved_on?B.date(q.approved_on):null,filter('search'),q.batch_no?'':filter('permit_no')];
 const order=B.documentOrder({pending:"state IN('MISSING','READY')",historical:'historical_source_id IS NOT NULL',id:'order_id'});
 const customers=tasks?"'[]'::jsonb":`(SELECT coalesce(jsonb_agg(DISTINCT customer_name ORDER BY customer_name),'[]')
  FROM all_rows WHERE nullif(customer_name,'') IS NOT NULL)`;
 const bpColumns=tasks?'':`, displayed_rows AS (SELECT p.*,${bpNumber('p')} bp_number FROM page_rows p)`;
 const {rows:[data]}=await c.query(candidates+`, filtered_rows AS MATERIALIZED (SELECT * ${filtered}),
  stats AS (SELECT state,count(*)::int count FROM filtered_rows GROUP BY state),
  page_rows AS (SELECT * FROM filtered_rows WHERE ($9='' OR state=$9)
   ORDER BY ${order} LIMIT $10 OFFSET $11)${bpColumns}
  SELECT coalesce((SELECT jsonb_object_agg(state,count) FROM stats),'{}') counts,
   coalesce((SELECT jsonb_agg(p ORDER BY ${order}) FROM ${tasks?'page_rows':'displayed_rows'} p),'[]') items,${customers} customers`,
  [...values,state,size,(page-1)*size,tasks?'':filter('bp_number')]);
 const total=state?data.counts[state]||0:Object.values(data.counts).reduce((sum,count)=>sum+count,0);
 return {...data,total,page,page_size:size};
}
async function register({app,pool,permitted,csrf}){for(const co of [false,true]){const base=co?'/api/v1/cobalt/gate-permits':'/api/v1/gate-permits';app.get(base,{preHandler:permitted('gate:read')},req=>C.readTransaction(pool,c=>list(c,req)));app.get(base+'/tasks',{preHandler:permitted('gate:read')},req=>C.readTransaction(pool,async c=>{if(!req.user.permissions.includes('gate:exit'))return {items:[],total:0};const d=await list(c,{...req,query:{}},true);return {items:d.items.map(r=>({kind:'GATE_EXIT',id:r.order_id,status:r.state||'MISSING',document_no:r.batch_number||r.document_no||r.code,href:'/outbounds?view=departures'+(r.permit_id?'&permit='+r.permit_id:'')})),total:d.total};}));app.get(base+'/operations/status',{preHandler:permitted('gate:read')},req=>C.readTransaction(pool,async c=>{const r=(await c.query('SELECT response FROM gate_requests WHERE actor_id=$1 AND product_code=$2 AND route=$3 AND key=$4',[req.user.id,req.productCode,(req.query.method||'POST')+' /api/v1'+req.query.path,req.query.key])).rows[0];if(r?.response.permit_id)await access(c,req,r.response.permit_id);return {committed:!!r,response:r?.response,notice:r?'已确认操作结果':'未找到已提交结果，请保留原幂等键'};}));
 app.get(base+'/:id',{preHandler:permitted('gate:read')},req=>C.readTransaction(pool,async c=>{const p=await access(c,req,req.params.id),r=(await c.query('SELECT revision,snapshot,file_sha256,template_sha256,generated_at,reason FROM gate_permit_revisions WHERE permit_id=$1 ORDER BY revision DESC',[p.id])).rows;return {permit:p,revisions:r,exit:(await c.query('SELECT * FROM gate_exits WHERE permit_id=$1',[p.id])).rows[0]||null,history:(await c.query('SELECT e.*,u.display_name actor_name FROM gate_events e JOIN users u ON u.id=e.actor_id WHERE permit_id=$1 ORDER BY e.id',[p.id])).rows};}));
 app.post(base+'/from/:order',{preHandler:[permitted('gate:issue'),csrf]},req=>mutate(pool,req,'gate:issue',async c=>{fields(req.body,[]);await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[req.productCode+req.params.order]);const p=(await c.query('SELECT * FROM gate_permits WHERE product_code=$1 AND coalesce(co_order_id,cu_loading_id)=$2',[req.productCode,B.uuid(req.params.order)])).rows[0];if(p){await access(c,req,p.id);return {permit_id:p.id,revision:p.current_revision};}return issue(c,req,req.params.order,null,'首次生成');}));
 for(const action of ['revise','print','exit'])app.post(base+'/:id/'+action,{preHandler:[permitted({'revise':'gate:issue',print:'gate:print',exit:'gate:exit'}[action]),csrf]},req=>mutate(pool,req,{'revise':'gate:issue',print:'gate:print',exit:'gate:exit'}[action],async c=>{const p=await access(c,req,req.params.id,true),b=req.body;fields(b,action==='revise'?['version','reason']:action==='print'?['version','printer_id','business_date']:['version','actual_exit_at','actual_exit','printed_permit_checked','note']);B.version(b.version);if(p.version!==b.version)throw B.error(409,'GATE_STALE');if(action==='revise'){fields(b,['version','reason']);return issue(c,req,p.co_order_id||p.cu_loading_id,p,B.text(b.reason,'修订原因',1000));}if(action==='print'){if(b.printer_id)throw B.error(400,'GATE_INPUT');const business_date=b.business_date===undefined?projectDate():B.date(b.business_date);const job=(await c.query("INSERT INTO gate_print_jobs(permit_id,revision,actor_id,state) VALUES($1,$2,$3,'DIALOG_REQUESTED') RETURNING id",[p.id,p.current_revision,req.user.id])).rows[0];await event(c,req,p.id,'gate_print_dialog_requested',null,{job_id:job.id,revision:p.current_revision,printer:null,business_date});return {permit_id:p.id,revision:p.current_revision,job_id:job.id,business_date};}
 fields(b,['version','actual_exit_at','actual_exit','printed_permit_checked','note']);if(b.actual_exit!==true||b.printed_permit_checked!==true||!Number.isFinite(Date.parse(b.actual_exit_at)))throw B.error(400,'GATE_ACTUAL_CONFIRM_REQUIRED');await source(c,req,p.co_order_id||p.cu_loading_id);await c.query('INSERT INTO gate_exits(permit_id,revision,actual_exit_at,confirmed_by,note) VALUES($1,$2,$3,$4,$5)',[p.id,p.current_revision,new Date(b.actual_exit_at),req.user.id,typeof b.note==='string'?b.note.slice(0,1000):'']);await c.query("UPDATE gate_permits SET state='EXITED',version=version+1 WHERE id=$1",[p.id]);await event(c,req,p.id,'gate_actual_exit_confirmed',{state:p.state},{actual_exit_at:b.actual_exit_at});return {permit_id:p.id,state:'EXITED'};}));
 for(const kind of ['file','view'])app.get(base+'/:id/revisions/:revision/'+kind,{preHandler:permitted('gate:print'),config:{gatePrint:kind==='view'}},async(req,reply)=>{
  const {p,r}=await C.readTransaction(pool,c=>revision(c,req,req.params.id,req.params.revision));
  if(kind==='file'){
   const print=req.query.layout==='print';
   const bytes=print?await R.printWorkbook(r.content,r.snapshot.packing_list_no):r.content;
   const suffix='-v'+r.revision+(print?'-print':'')+'.xlsx';
   const filename=String(r.snapshot.document_no||p.document_no).replace(/[\/\\]/g,'_')+suffix;
   return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition','attachment; filename="'+p.document_no+suffix+'"; filename*=UTF-8'+String.fromCharCode(39,39)+encodeURIComponent(filename))
    .send(bytes);
  }
  let job;
  if(req.query.job){
   job=await C.readTransaction(pool,async c=>(await c.query("SELECT e.after_data->>'business_date' business_date FROM gate_events e JOIN gate_print_jobs j ON j.id=(e.after_data->>'job_id')::uuid WHERE e.permit_id=$1 AND e.action='gate_print_dialog_requested' AND j.id=$2 AND j.revision=$3 AND j.actor_id=$4",[p.id,B.uuid(req.query.job),r.revision,req.user.id])).rows[0]);
   if(!job)throw B.error(404,'GATE_NOT_FOUND');
  }
  const html=R.html(await R.preview(r.content,undefined,job?.business_date),r.snapshot.document_no);
  return reply.type('text/html; charset=utf-8').send(html);
 });
 }}
module.exports={allowed,download,register,source,access,mutate};
