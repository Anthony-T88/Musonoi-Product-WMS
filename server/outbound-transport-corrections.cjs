'use strict';

const {createHash}=require('node:crypto');
const B=require('./business-common.cjs'),Dates=require('./outbound-date-corrections.cjs');
const path='outbound-transport-corrections',coBase='/api/v1/cobalt/execution/orders/';
const uuid='[0-9a-f-]{36}',route=new RegExp('^'+coBase+uuid+'/'+path+'(?:/'+uuid+'/review)?$','i');
const allowed=(url,method)=>route.test(url)&&(method==='POST'||method==='GET'&&url.endsWith('/'+path));
const cobalt=req=>req.productCode==='CO_HYDROXIDE';
const key=req=>cobalt(req)?'cobalt_order_id':'copper_order_id';
const pendingStates="('PENDING_LOGISTICS','PENDING_PRODUCTION')";
const limits={vehicle_no:80,trailer_one:80,trailer_two:80,container_no:40,driver_name:160,passport_no:80};
const required=new Set(['vehicle_no','driver_name','passport_no']);
const invalid=(status,code)=>B.error(status,'OUTBOUND_TRANSPORT_'+code);
const normalize=source=>Object.fromEntries(Object.keys(limits).map(field=>[field,String(source[field]??'').trim()]));
const stamp=(transport,planId)=>createHash('sha256').update(JSON.stringify([planId,normalize(transport)])).digest('hex');

async function effective(c,id,co){
 return (await c.query('SELECT wms_outbound_transport($1,$2) fields',[id,co])).rows[0].fields;
}
function cobaltFields(fields){
 const {vehicle_no,...rest}=fields;
 return vehicle_no===undefined?rest:{...rest,truck_no:vehicle_no};
}
async function snapshot(c,req,id,lock=false){
 const co=cobalt(req),scope=await Dates.access(c,req,id,lock);
 let source,planId;
 if(co){
  const {rows:[order]}=await c.query('SELECT plan_id,transport_snapshot FROM co_loading_orders WHERE id=$1',[id]);
  planId=order.plan_id;
  source={...order.transport_snapshot,vehicle_no:order.transport_snapshot.truck_no};
 }else{
  const plan=await require('./loading-plans.cjs').matched(c,id);
  const {rows:[row]}=await c.query(`SELECT v.vehicle_no,t.fields FROM copper_loading_vehicle v
   LEFT JOIN export_transport t USING(loading_id) WHERE v.loading_id=$1`,[id]);
  planId=plan?.id??null;
  source={...row.fields,...plan?.arrival_transport,vehicle_no:row.vehicle_no};
  if(lock&&await hasOpenCopperCorrection(c,id))scope.posted=false;
 }
 const transport=normalize({...source,...await effective(c,id,co)});
 return {scope,planId,transport,token:stamp(transport,planId)};
}
async function hasOpenCopperCorrection(c,id){
 return (await c.query(`SELECT 1 FROM outbound_corrections WHERE loading_id=$1
  AND status IN ('REQUESTED','AUTHORIZED','RETURN_VERIFIED') LIMIT 1`,[id])).rowCount>0;
}
function fields(value,allowedFields){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(field=>!allowedFields.includes(field)))
  throw invalid(400,'INPUT');
 return value;
}
function note(value,must=false){
 if(value===undefined&&!must)return '';
 if(typeof value!=='string'||value.trim().length>1000||must&&!value.trim())throw invalid(400,'REASON');
 return value.trim();
}
function changed(before,patch){
 fields(patch,Object.keys(limits));
 const result={...before};
 for(const [field,value] of Object.entries(patch)){
  if(typeof value!=='string'||value.trim().length>limits[field]||/[\x00-\x1f\x7f]/.test(value))throw invalid(400,'INPUT');
  const clean=value.trim();
  if(clean===before[field])continue;
  if(!clean&&required.has(field))throw invalid(400,'INPUT');
  result[field]=clean;
 }
 if(stamp(result,null)===stamp(before,null))throw invalid(400,'NO_CHANGE');
 return result;
}
const audit=(c,req,action,row,before,scope)=>B.audit(c,req,'outbound_transport_correction_'+action,
 'outbound_transport_correction',row.id,before,{...row,...scope,product_code:req.productCode});
const result=(row,scope)=>({id:row.id,state:row.state,version:row.version,
 project_id:scope.project_id,warehouse_id:scope.warehouse_id,customer_id:scope.customer_id});
function register({app,pool,permitted,csrf,cobaltExecutionEnabled}){
 const read=permitted('load:read'),bases=['/api/v1/v26/loads/:id/'+path];
 if(cobaltExecutionEnabled)bases.push(coBase+':id/'+path);
 for(const base of bases){
  const mutate=(req,fn)=>cobalt(req)?require('./cobalt-sales.cjs').mutation(pool,req,'load:read',fn):B.mutate(pool,req,fn);
  app.get(base,{preHandler:read},req=>require('./cobalt.cjs').readTransaction(pool,async c=>{
   const id=B.uuid(req.params.id),x=await snapshot(c,req,id);
   const {rows}=await c.query(`SELECT q.*,u.display_name requester_name,l.display_name logistics_name,p.display_name production_name
    FROM outbound_transport_corrections q JOIN users u ON u.id=q.requested_by
    LEFT JOIN users l ON l.id=q.logistics_by LEFT JOIN users p ON p.id=q.production_by
    WHERE q.${key(req)}=$1 ORDER BY (q.state IN ${pendingStates}) DESC,q.requested_at DESC,q.id DESC LIMIT 50`,[id]);
   const available=x.scope.posted&&(cobalt(req)||!await hasOpenCopperCorrection(c,id));
   return {transport:x.transport,token:x.token,plan_id:x.planId,
    can_request:available&&!!Dates.requestPermission(req)&&!rows.some(row=>Dates.stages[row.state]),
    items:rows.map(row=>({...row,can_review:Dates.canReview(req,row),can_approve:available&&
     stamp(row.original_transport,row.plan_id)===x.token}))};
  }));
  app.post(base,{preHandler:[read,csrf]},req=>mutate(req,async c=>{
   if(!Dates.requestPermission(req))throw invalid(403,'PERMISSION');
   const id=B.uuid(req.params.id),x=await snapshot(c,req,id,true);
   if(!x.scope.posted)throw invalid(409,'POSTED');
   const body=fields(req.body,['token','transport','reason']);
   if(body.token!==x.token)throw invalid(409,'STALE');
   const column=key(req);
   if((await c.query(`SELECT 1 FROM outbound_transport_corrections WHERE ${column}=$1 AND state IN ${pendingStates}`,[id])).rowCount)
    throw invalid(409,'PENDING');
   const {rows:[row]}=await c.query(`INSERT INTO outbound_transport_corrections
    (${column},plan_id,original_transport,corrected_transport,reason,requested_by)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[id,x.planId,x.transport,changed(x.transport,body.transport),note(body.reason,true),req.user.id]);
   await audit(c,req,'requested',row,null,x.scope);
   return result(row,x.scope);
  }));
  app.post(base+'/:correction/review',{preHandler:[read,csrf]},req=>mutate(req,async c=>{
   // BP mutations take the inventory lock before locking a document or loading order.
   if(cobalt(req))await c.query('SELECT pg_advisory_xact_lock(24000)');
   const id=B.uuid(req.params.id),x=await snapshot(c,req,id,true),correction=B.uuid(req.params.correction);
   const body=fields(req.body,['version','decision','note']);
   if(!['APPROVED','REJECTED'].includes(body.decision))throw invalid(400,'INPUT');
   const {rows:[prior]}=await c.query(`SELECT * FROM outbound_transport_corrections WHERE id=$1 AND ${key(req)}=$2 FOR UPDATE`,[correction,id]);
   if(!prior)throw invalid(404,'MISSING');
   if(!Dates.stages[prior.state]||prior.version!==B.version(body.version))throw invalid(409,'STALE');
   if(!Dates.canReview(req,prior))throw invalid(403,'PERMISSION');
   const rejected=body.decision==='REJECTED';
   if(!rejected&&(!x.scope.posted||stamp(prior.original_transport,prior.plan_id)!==x.token))throw invalid(409,'STALE');
   const stage=prior.state==='PENDING_LOGISTICS'?'logistics':'production';
   const state=rejected?'REJECTED':stage==='logistics'?'PENDING_PRODUCTION':'APPROVED';
   const {rows:[row]}=await c.query(`UPDATE outbound_transport_corrections SET state=$2,version=version+1,
    ${stage}_by=$3,${stage}_at=clock_timestamp(),${stage}_note=$4 WHERE id=$1 RETURNING *`,
    [correction,state,req.user.id,note(body.note,rejected)]);
   await audit(c,req,stage+(rejected?'_rejected':'_approved'),row,prior,x.scope);
   if(state==='APPROVED')await require('./customs-bp.cjs').syncAfterTransportApproval(c,req,id);
   return result(row,x.scope);
  }));
 }
}

async function pending(c,req){
 if(!req.user.permissions.includes('load:read')||!Object.values(Dates.stages).some(p=>req.user.permissions.includes(p)))return [];
 const co=cobalt(req),table=co?'co_loading_orders':'loading_orders';
 const {rows}=await c.query(`SELECT q.id,q.state,q.requested_by,q.logistics_by,q.${key(req)} order_id,
  coalesce(q.logistics_at,q.requested_at) created_at,l.code document_no,u.display_name initiator_name
  FROM outbound_transport_corrections q JOIN ${table} l ON l.id=q.${key(req)}
  JOIN users u ON u.id=q.requested_by WHERE q.state IN ${pendingStates} ORDER BY q.requested_at,q.id`);
 const items=[];
 for(const row of rows){
  if(!Dates.canReview(req,row))continue;
  let scope;
  try{scope=await Dates.access(c,req,row.order_id);}catch(error){if([403,404].includes(error.statusCode))continue;throw error;}
  if(!scope.posted)continue;
  const kind=row.state==='PENDING_LOGISTICS'?'OUTBOUND_TRANSPORT_LOGISTICS_REVIEW':'OUTBOUND_TRANSPORT_PRODUCTION_REVIEW';
  const href=(co?'/outbounds/':'/outbounds/loads/')+row.order_id+'?transport_correction=1#outbound-transport-correction-panel';
  items.push({...scope,...row,kind,doc_type:'OUTBOUND_TRANSPORT_CORRECTION',status:row.state,href});
 }
 return items;
}

module.exports={allowed,register,pending,effective,cobaltFields};
