'use strict';

const B=require('./business-common.cjs'),C=require('./cobalt.cjs'),Books=require('./export-license-books.cjs');
const CU='CU_CATHODE',CO='CO_HYDROXIDE',today="(statement_timestamp() AT TIME ZONE 'Africa/Lubumbashi')::date";
const read='export-license:read',write='export-license:write',approve='export-license:approve';
const actions=['ISSUE','AMEND','EXTEND','CANCEL','CLOSE','CLOSE_EXCEPTION'];
const allowed=(path,method)=>{
 if(/^\/api\/v1\/cobalt\/export-permits\/record-books\/[0-9a-f-]{36}$/i.test(path))return ['PATCH','DELETE'].includes(method);
 const m=/^\/api\/v1\/cobalt\/export-permits(?:\/operations\/status|\/(options|invoice-number|contracts|preferences|record-books|[0-9a-f-]{36})(?:\/actions(?:\/[0-9a-f-]{36})?)?)?$/i.exec(path);
 return !!m&&['GET','POST','PATCH'].includes(method);
};
const fail=(status,message)=>B.error(status,message);
const scope=(alias='l',warehouse=null)=>"EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id="+alias+
 ".project_id AND ("+(warehouse?"s.warehouse_id IS NULL OR s.warehouse_id="+warehouse:"s.warehouse_id IS NULL")+
 ") AND(s.customer_id IS NULL OR s.customer_id="+alias+".customer_id))";
const contracts="(SELECT 'CU_CATHODE'::text product_code,k.id,k.project_id,k.customer_id,k.contract_no,k.active,c.name buyer FROM customer_contracts k JOIN copper_customers c ON c.id=k.customer_id UNION ALL SELECT 'CO_HYDROXIDE',k.id,k.project_id,k.customer_id,k.contract_no,k.active,c.name FROM co_sales_contracts k JOIN co_customer_profiles c ON c.id=k.customer_id)";
const effective="coalesce(l.extended_until,l.valid_until)";
const status="CASE WHEN l.state<>'ISSUED' THEN l.state WHEN "+effective+"<"+today+" THEN 'EXPIRED' WHEN l.valid_from>"+today+" THEN 'SCHEDULED' ELSE 'ACTIVE' END";
const displayStatus="CASE WHEN EXISTS(SELECT 1 FROM export_license_actions pending WHERE pending.license_id=l.id AND pending.decision='PENDING') THEN 'PENDING' ELSE "+status+" END";
// Once stock issue supplies a verified physical net, only that shipment needs quota until gate exit.
const held="CASE WHEN p.net_mt>0 THEN p.net_mt ELSE a.reserved_quantity END";
const historicalUsed="coalesce((SELECT sum(h.used_quantity) FROM export_license_historical_usage h WHERE h.license_id=l.id),0)";
const totalsSQL="SELECT coalesce(sum(a.used_quantity),0)+"+historicalUsed+" used,coalesce(sum("+held+") FILTER(WHERE a.state='RESERVED'),0) reserved,count(*) FILTER(WHERE a.state='RESERVED')::int open_allocations FROM export_license_allocations a LEFT JOIN export_license_postings p ON p.allocation_id=a.id WHERE a.license_id=l.id";
const projection="SELECT l.id,l.product_code,l.project_id,l.customer_id,l.contract_id,l.applied_on,l.proforma_no,l.license_no,l.quantity::text,l.unit_basis,l.unit,l.clearing_agent,l.issuing_bank,l.unit_price::text,l.price_unit,l.amount::text,l.currency,l.destination,l.valid_from,l.valid_until,l.extension_on,l.extended_until,"+effective+" effective_until,"+displayStatus+" status,l.state,l.standard_amount,l.closed_on,l.note,l.version,k.contract_no,k.buyer,t.used::text,t.reserved::text,t.open_allocations,(l.quantity-t.used)::text remaining,(l.quantity-t.used-t.reserved)::text available,round(t.used/l.quantity*100,2)::text utilization,CASE WHEN lower(l.price_unit)=lower(l.currency||'/'||l.unit) THEN (l.quantity*l.unit_price)::text END reference_amount FROM export_licenses l JOIN "+contracts+" k ON k.id=l.contract_id AND k.product_code=l.product_code CROSS JOIN LATERAL("+totalsSQL+") t";

function decimal(value,label,zero=false){
 if(typeof value!=='string'||!/^\d{1,18}(\.\d{1,12})?$/.test(value)||!zero&&!/[1-9]/.test(value))throw fail(400,label+'须为有效十进制数量');
 return value;
}
function fields(value,keys){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw fail(400,'许可证参数无效');
}
function optional(value,label,max){return value==null||value===''?'':B.text(value,label,max);}
async function form(c,body,legacy){
 fields(body,['contract_id','applied_on','proforma_no','quantity','unit_basis','unit','clearing_agent','issuing_bank','unit_price','price_unit','amount','currency','destination','note','processing_records','version']);
 const common={applied_on:B.date(body.applied_on),proforma_no:B.text(body.proforma_no,'形式发票号',64)};
 if(legacy)return common;
 const quantity=decimal(body.quantity,'批准数量'),unit_price=body.unit_price?decimal(body.unit_price,'单价',true):null;
 return {...common,quantity,unit_price,standard_amount:true,unit_basis:'PHYSICAL_MT',unit:'MT',currency:'USD',price_unit:'USD/MT',amount:await amount(c,quantity,unit_price)};
}
async function amount(c,quantity,price){
 const {rows:[row]}=await c.query('SELECT round($1::numeric*$2::numeric,2)::text amount',[quantity,price]);
 return row.amount;
}
async function contract(c,req,id){
 const row=(await c.query('SELECT * FROM '+contracts+' l WHERE l.product_code=$2 AND l.id=$3 AND '+scope(),[req.user.id,req.productCode,B.uuid(id)])).rows[0];
 if(!row)throw fail(404,'销售合同不存在或超出授权范围');
 return row;
}
async function record(c,req,id,lock=false,plan=null){
 const values=[req.user.id,req.productCode,B.uuid(id)];
 if(plan)values.push(plan.warehouse_id??null,plan.project_id,plan.customer_id,plan.contract_id);
 const constraints=scope('l',plan?'$4::uuid':null)+(plan?' AND l.project_id=$5 AND l.customer_id=$6 AND l.contract_id=$7':'');
 const row=(await c.query('SELECT l.*,l.applied_on::text,l.valid_from::text,l.valid_until::text,l.extension_on::text,('+effective+
  ')::text effective_until,'+status+' status FROM export_licenses l WHERE l.product_code=$2 AND l.id=$3 AND '+constraints+
  (lock?' FOR UPDATE OF l':''),values)).rows[0];
 if(!row)throw plan?fail(409,'许可证与装车计划产品、买家或合同不一致'):fail(404,'许可证不存在或超出授权范围');
 return row;
}
async function loadingPlan(c,req,id){
 if(req.productCode===CO)return require('./cobalt-sales.cjs').access(c,req,'plan',B.uuid(id));
 return require('./allocations.cjs').planAccess(c,req,B.uuid(id));
}

async function unavailableReason(c,req,plan,plannedDate){
 if(!plan.contract_id)return 'PLAN_CONTRACT_MISSING';
 const {rows:[counts]}=await c.query("SELECT count(*)::int active, count(*) FILTER(WHERE l.contract_id=$5)::int same_contract,"+
  "count(*) FILTER(WHERE l.contract_id=$5 AND ($7::date IS NULL OR $7::date BETWEEN l.valid_from AND "+effective+"))::int matching_date "+
  "FROM export_licenses l WHERE l.product_code=$2 AND l.project_id=$3 AND l.customer_id=$4 AND "+scope('l','$6::uuid')+" AND "+status+"='ACTIVE'",
  [req.user.id,req.productCode,plan.project_id,plan.customer_id,plan.contract_id,plan.warehouse_id??null,plannedDate]);
 if(!counts.active)return 'NO_ACTIVE_LICENSE';
 if(!counts.same_contract)return 'CONTRACT_MISMATCH';
 if(!counts.matching_date)return 'DATE_MISMATCH';
 return 'NO_ALLOCATABLE_QUOTA';
}
async function patch(c,table,id,values){
 const keys=Object.keys(values);
 await c.query('UPDATE '+table+' SET '+keys.map((key,i)=>key+'=$'+(i+2)).join(',')+' WHERE id=$1',[id,...Object.values(values)]);
}
async function detail(c,req,id){
 const license=await record(c,req,id);
 const data=(await c.query(projection+' WHERE l.id=$1',[id])).rows[0];
 const history=(await c.query(`SELECT a.*,u.display_name requester,v.display_name reviewer,coalesce(a.processing_snapshot - 'processing_records',a.result - 'processing_records',(SELECT jsonb_object_agg(s.key,b.value) FROM jsonb_each_text(coalesce(a.payload->'processing_records','{}')) s LEFT JOIN export_license_record_books b ON b.id::text=s.value AND b.project_id=$3 AND b.kind=s.key AND (b.product_code=$2 OR (b.product_code IN ('CU_CATHODE','CO_HYDROXIDE') AND b.kind IN ('clearing_agent','issuing_bank','issuing_bank_account','offshore_bank','offshore_bank_account'))))) processing_changes FROM export_license_actions a JOIN users u ON u.id=a.requested_by LEFT JOIN users v ON v.id=a.reviewed_by WHERE a.license_id=$1 ORDER BY a.requested_at DESC,a.id`,[id,license.product_code,license.project_id])).rows;
 const order='coalesce(cm.loading_id,cp.current_load_id)';
 const bp=require('./customs-bp.cjs').numberForLoading(order,'a.product_code',order+' IS NOT NULL');
 const allocations=(await c.query(`SELECT a.id,a.plan_id,a.batch_id,a.invoice_no,a.reserved_quantity::text,
  (CASE WHEN a.state='RESERVED' THEN ${held} ELSE 0 END)::text active_reserved_quantity,
  a.used_quantity::text,a.state,a.closed_at,p.loading_id,p.posted_at,p.net_mt::text,
  gate.actual_exit_at,gate.confirmed_at gate_confirmed_at,coalesce(d.code,cp.code) plan_no,
  coalesce(cu.lot_no,co.preparation_batch_no) batch_no,${bp} bp_number
  FROM export_license_allocations a
  LEFT JOIN export_license_postings p ON p.allocation_id=a.id
  LEFT JOIN gate_exits gate ON gate.permit_id=a.gate_exit_permit_id
  LEFT JOIN loading_plan_documents d ON d.id=a.cu_plan_id
  LEFT JOIN loading_plan_matches cm ON cm.document_id=d.id
  LEFT JOIN allocations cu ON a.product_code='CU_CATHODE' AND cu.id=a.batch_id
  LEFT JOIN co_loading_plans cp ON cp.id=a.co_plan_id
  LEFT JOIN co_preparations co ON a.product_code='CO_HYDROXIDE' AND co.id=a.batch_id
  WHERE a.license_id=$1 ORDER BY a.created_at,a.id`,[id])).rows;
 const {issuing_bank_account,issuing_bank_account_name,issuing_bank_swift,offshore_bank,offshore_bank_account,offshore_bank_account_name,offshore_bank_swift,processing_records}=license;
 const {rows:historical_usage}=await c.query('SELECT source_id,document_no,invoice_no,business_date::text,used_quantity::text FROM export_license_historical_usage WHERE license_id=$1 ORDER BY business_date DESC,document_no',[id]);
 const {local_day}=(await c.query('SELECT '+today+'::text local_day')).rows[0];
 return {...data,license_status:license.status,issuing_bank_account,issuing_bank_account_name,issuing_bank_swift,
  offshore_bank,offshore_bank_account,offshore_bank_account_name,offshore_bank_swift,processing_records,history,allocations,historical_usage,local_day};
}
async function list(c,req,eligible){
 const q=req.query||{},page=Number(q.page||1),filter=String(q.search||'').trim().slice(0,160);
 if(!Number.isInteger(page)||page<1||page>100000)throw fail(400,'页码无效');
 // The picker is scoped to the selected plan, including its warehouse for cobalt.
 const plan=eligible?await loadingPlan(c,req,q.sales_plan_id):null;
 const v=[req.user.id,req.productCode],warehouse=plan?.warehouse_id?'$'+v.push(plan.warehouse_id)+'::uuid':null;
 const conditions=['l.product_code=$2',scope('l',warehouse)],add=(sql,value)=>{v.push(value);conditions.push(sql.replace('?', '$'+v.length));};
 const plannedDate=eligible&&q.planned_load_date?B.date(q.planned_load_date):null;
 if(filter)add("strpos(lower(concat_ws(' ',l.proforma_no,l.license_no,k.contract_no,k.buyer)),lower(?))>0",filter);
 for(const [key,expression] of Object.entries({buyer_contract:"concat_ws(' ',k.buyer,k.contract_no)"})){
  if(q[key])add('strpos(lower('+expression+'),lower(?))>0',B.text(q[key],key,160));
 }
 for(const [key,column] of Object.entries({proforma_no:'l.proforma_no',license_no:'l.license_no',contract_no:'k.contract_no'})){
  if(q[key])add('strpos(lower('+column+'),lower(?))>0',B.text(q[key],key,160));
 }
 if(q.customer_id)add('l.customer_id=?::uuid',B.uuid(q.customer_id));
 for(const key of ['clearing_agent','issuing_bank']){
  if(q[key])add('l.'+key+'=?',B.text(q[key],key,160));
 }
 if(q.valid_from)add(effective+'>=?::date',B.date(q.valid_from));
 if(q.valid_until)add('l.valid_from<=?::date',B.date(q.valid_until));
 if(q.valid_from&&q.valid_until&&q.valid_from>q.valid_until)throw fail(400,'有效日期范围无效');
 if(q.status==='EXPIRING')conditions.push(status+"='ACTIVE' AND "+effective+"<="+today+"+(SELECT expiry_days FROM export_license_preferences WHERE product_code=$2)");
 else if(q.status){if(!['APPLYING','PENDING','ACTIVE','SCHEDULED','EXPIRED','CLOSED','CANCELLED'].includes(q.status))throw fail(400,'许可证状态无效');add((q.status==='ACTIVE'?status:displayStatus)+'=?',q.status);}
 if(plan){
  conditions.push(status+"='ACTIVE' AND (l.quantity-t.used-t.reserved)>0");
  add('l.contract_id=?',plan.contract_id);add('l.project_id=?',plan.project_id);add('l.customer_id=?',plan.customer_id);
  if(q.invoice_preview_id)add('l.id=?',B.uuid(q.invoice_preview_id));
  if(plannedDate)add('?::date BETWEEN l.valid_from AND '+effective,plannedDate);
 }
 const where=' WHERE '+conditions.join(' AND ');
 const pageSize=50,checkMore=eligible&&!q.invoice_preview_id;
 const result=await c.query(projection+where+' ORDER BY '+B.documentOrder({pending:displayStatus+" IN('PENDING','APPLYING')",created:'l.created_at',id:'l.id'})+' LIMIT '+(checkMore?pageSize+1:pageSize)+' OFFSET '+((page-1)*pageSize),v);
 if(eligible){
  const license=result.rows[0];
  if(q.invoice_preview_id&&license){
   const {rows:[serial]}=await c.query('SELECT next_serial FROM export_licenses WHERE id=$1',[license.id]);
   const {invoice}=await require('./export-license-plans.cjs').invoiceCandidate(c,{...license,...serial});
   return {items:result.rows,invoice_preview:invoice};
  }
  const options={items:result.rows.slice(0,pageSize),has_more:result.rows.length>pageSize};
  if(!license&&page===1&&Object.keys(q).every(key=>['sales_plan_id','planned_load_date','page'].includes(key)))
   options.unavailable_reason=await unavailableReason(c,req,plan,plannedDate);
  return options;
 }
 // One aggregate pass produces the filtered count and the unfiltered indicators
 // and per-unit totals. The page and summary share the same read transaction.
 const pref='(SELECT expiry_days FROM export_license_preferences WHERE product_code=$2)';
 const summarySql="SELECT GROUPING(unit_basis)=1 AS all_units,unit_basis,unit,"+
  "count(*)::int licenses_total,count(*) FILTER(WHERE matched)::int total,count(*) FILTER(WHERE status='CLOSED')::int closed,"+
  "count(*) FILTER(WHERE status='ACTIVE')::int active,"+
  "count(*) FILTER(WHERE status='ACTIVE' AND effective_until<="+today+"+expiry_days)::int expiring,"+
  "count(*) FILTER(WHERE status='EXPIRED' AND open_allocations=0)::int pending_close,"+
  "sum(quantity) FILTER(WHERE status='ACTIVE')::text quantity,sum(used) FILTER(WHERE status='ACTIVE')::text used,"+
  "sum(quantity-used) FILTER(WHERE status='ACTIVE')::text remaining,sum(quantity-used-reserved) FILTER(WHERE status='ACTIVE')::text available,"+
  pref+" expiry_days FROM (SELECT l.unit_basis,l.unit,l.quantity,"+effective+" effective_until,"+status+" status,"+
  "("+(conditions.slice(2).join(' AND ')||'true')+") matched,"+pref+" expiry_days,t.used,t.reserved,t.open_allocations FROM export_licenses l JOIN "+contracts+
  " k ON k.id=l.contract_id AND k.product_code=l.product_code CROSS JOIN LATERAL("+totalsSQL+") t WHERE l.product_code=$2 AND "+scope()+") q "+
  "GROUP BY GROUPING SETS((),(unit_basis,unit)) ORDER BY unit_basis,unit";
 const summary=(await c.query(summarySql,v)).rows;
 const {total,licenses_total,closed,expiry_days,active,expiring,pending_close}=summary.find(r=>r.all_units);
 const units=summary.filter(r=>!r.all_units&&r.active).map(({unit_basis,unit,active:licenses,quantity,used,remaining,available})=>({unit_basis,unit,licenses,quantity,used,remaining,available}));
 const {rows:facets}=await c.query('SELECT DISTINCT l.customer_id,k.buyer,l.clearing_agent,l.issuing_bank FROM export_licenses l JOIN '+contracts+' k ON k.id=l.contract_id AND k.product_code=l.product_code WHERE l.product_code=$2 AND '+scope(),v.slice(0,2));
 return {items:result.rows,total,page,page_size:50,units,facets,indicators:{total:licenses_total,active,expiring,closed,pending_close},expiry_days};
}
async function save(c,req,id=null){
 const b=req.body,p=await contract(c,req,b?.contract_id);
 if(id){
  const l=await record(c,req,id,true);
  if(l.state!=='APPLYING'||l.version!==B.version(b.version)||l.contract_id!==p.id)throw fail(409,'许可证申请已变更，或须通过审核修改');
  if((await c.query("SELECT 1 FROM export_license_actions WHERE license_id=$1 AND decision='PENDING'",[id])).rowCount)throw fail(409,'请先完成在途审核');
  const legacy=l.unit_basis!=='PHYSICAL_MT'||l.unit!=='MT'||l.currency!=='USD';
  const values={...await form(c,b,legacy),...await Books.selections(c,req,p,b,l)};
  await patch(c,'export_licenses',id,{...values,version:l.version+1});
  await B.audit(c,req,'export_license_application_edited','export_licenses',id,Books.auditSnapshot(l),Books.auditSnapshot(values));
 }else{
  if(!p.active)throw fail(409,'销售合同已停用');
  const values={...await form(c,b),...await Books.selections(c,req,p,b),product_code:req.productCode,project_id:p.project_id,customer_id:p.customer_id,[req.productCode===CO?'co_contract_id':'cu_contract_id']:p.id,created_by:req.user.id};
  const keys=Object.keys(values);
  id=(await c.query('INSERT INTO export_licenses('+keys.join(',')+') VALUES('+keys.map((_,i)=>'$'+(i+1)).join(',')+') RETURNING id',Object.values(values))).rows[0].id;
  await B.audit(c,req,'export_license_application_created','export_licenses',id,null,Books.auditSnapshot(values));
 }
 return detail(c,req,id);
}
async function approvedChange(c,req,l,a,reviewing=false){
 const p=a.payload;
 if(a.action==='ISSUE'){
  fields(p,['license_no','valid_from','valid_until']);
  if(l.state!=='APPLYING')throw fail(409,'仅申请中的许可证可签发');
  const from=B.date(p.valid_from),until=B.date(p.valid_until);
  if(until<from||from<l.applied_on)throw fail(400,'许可证生效与失效日期无效');
  return {license_no:B.text(p.license_no,'许可证号',160),valid_from:from,valid_until:until,state:'ISSUED'};
 }
 if(a.action==='EXTEND'){
  fields(p,['extension_on','extended_until','reference']);
  if(l.state!=='ISSUED')throw fail(409,'仅已签发许可证可延期');
  const on=B.date(p.extension_on),until=B.date(p.extended_until),current=l.effective_until;
  B.text(p.reference,'延期依据',200);
  if(until<=current||on>until||on<l.valid_from||l.extension_on&&on<l.extension_on)throw fail(400,'延期日期无效');
  return {extension_on:on,extended_until:until};
 }
 if(a.action==='AMEND'){
  fields(p,['quantity','clearing_agent','issuing_bank','unit_price','price_unit','amount','currency','destination','note','processing_records']);
  if(l.state!=='ISSUED')throw fail(409,'仅已签发许可证可审核修改');
  const result=reviewing&&a.processing_snapshot?{...a.processing_snapshot}:await Books.selections(c,req,l,p,l,reviewing);
  if(l.standard_amount){
   if(p.quantity){result.quantity=decimal(p.quantity,'批准数量');await assertCapacity(c,l.id,null,'0',result.quantity);}
   if(Object.hasOwn(p,'unit_price'))result.unit_price=p.unit_price?decimal(p.unit_price,'单价',true):null;
   if(Object.hasOwn(result,'quantity')||Object.hasOwn(result,'unit_price'))
    result.amount=await amount(c,result.quantity??l.quantity,Object.hasOwn(result,'unit_price')?result.unit_price:l.unit_price);
   if(!Object.keys(result).length)throw fail(400,'没有待审核的修改');
   return result;
  }
  if(Object.hasOwn(p,'price_unit'))result.price_unit=optional(p.price_unit,'计价单位',64);
  for(const key of ['unit_price','amount'])if(Object.hasOwn(p,key))result[key]=p[key]?decimal(p[key],key,true):null;
  if(p.currency){const value=String(p.currency).toUpperCase();if(!/^[A-Z]{3}$/.test(value))throw fail(400,'币种无效');result.currency=value;}
  if(p.quantity){result.quantity=decimal(p.quantity,'批准数量');await assertCapacity(c,l.id,null,'0',result.quantity);}
  if(!Object.keys(result).length)throw fail(400,'没有待审核的修改');
  return result;
 }
 if(a.action==='CANCEL'||a.action==='CLOSE'||a.action==='CLOSE_EXCEPTION'){
  fields(p,a.action==='CANCEL'?['reference']:['closed_on','reference']);
  B.text(p.reference,'处置依据',200);
  if(!['ISSUED','APPLYING'].includes(l.state)||a.action!=='CANCEL'&&l.state!=='ISSUED')throw fail(409,'许可证状态不允许该操作');
  const state=(await c.query(projection+' WHERE l.id=$1',[l.id])).rows[0];
  if(a.action!=='CLOSE_EXCEPTION'&&(state.open_allocations||state.remaining.startsWith('-')))throw fail(409,'存在未出厂的预占或超额业务');
  if(a.action==='CANCEL')return {state:'CANCELLED'};
  const closed=B.date(p.closed_on),day=(await c.query('SELECT '+today+'::text AS local_day')).rows[0].local_day;
  if(closed>day||closed<l.valid_from)throw fail(400,'关证日期无效');
  return {state:'CLOSED',closed_on:closed};
 }
 return {};
}
async function assertCapacity(c,id,excluded,quantity,limit=null){
 const {rows:[result]}=await c.query("SELECT coalesce($4::numeric,l.quantity)>=t.used+t.reserved+$3::numeric ok FROM export_licenses l CROSS JOIN LATERAL("+totalsSQL+" AND a.id IS DISTINCT FROM $2::uuid) t WHERE l.id=$1",[id,excluded,quantity,limit]);
 if(!result?.ok)throw fail(409,'许可证可分配额度不足');
}
async function requestAction(c,req,id){
 const l=await record(c,req,id,true),b=req.body;
 fields(b,['action','payload','reason','version']);
 if(!actions.includes(b.action)||!b.payload||Array.isArray(b.payload)||typeof b.payload!=='object'||l.version!==B.version(b.version))throw fail(409,'审核申请状态或版本无效');
 if((await c.query("SELECT 1 FROM export_license_actions WHERE license_id=$1 AND decision='PENDING'",[id])).rowCount)throw fail(409,'已有申请待审批，请先完成审核');
 let snapshot=null;
 {
  const validated=await approvedChange(c,req,l,{action:b.action,payload:b.payload});
  if(b.action==='AMEND'&&validated.processing_records){
   const financial=new Set(['quantity','unit_price','price_unit','currency','amount']);
   snapshot=Object.fromEntries(Object.entries(validated).filter(([key])=>!financial.has(key)));
  }
 }
 const a=(await c.query('INSERT INTO export_license_actions(license_id,action,payload,reason,requested_by,processing_snapshot) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[id,b.action,b.payload,B.text(b.reason,'申请原因',1000),req.user.id,snapshot])).rows[0];
 const {processing_snapshot,...receipt}=a;
 await B.audit(c,req,'export_license_action_requested','export_licenses',id,null,receipt);
 return receipt;
}
async function review(c,req,id,actionId){
 const l=await record(c,req,id,true),b=req.body;
 fields(b,['decision','note']);
 const a=(await c.query('SELECT * FROM export_license_actions WHERE id=$1 AND license_id=$2 FOR UPDATE',[B.uuid(actionId),id])).rows[0];
 if(!a||!actions.includes(a.action)||a.decision!=='PENDING'||!['APPROVED','REJECTED'].includes(b.decision))throw fail(409,'审核状态或结果无效');
 let result=null;
 if(b.decision==='APPROVED'){
  result=await approvedChange(c,req,l,a,true);
  await patch(c,'export_licenses',id,{...result,version:l.version+1});
  if(a.action==='EXTEND')result={...result,previous_effective_until:l.effective_until};
 }
 await patch(c,'export_license_actions',a.id,{decision:b.decision,reviewed_by:req.user.id,reviewed_at:new Date(),review_note:B.text(b.note,'审核意见',1000),result});
 await B.audit(c,req,'export_license_action_reviewed','export_licenses',id,{id:a.id,state:l.state},{action:a.action,decision:b.decision,result:Books.auditSnapshot(result)});
 return detail(c,req,id);
}
function register({app,pool,permitted,csrf}){
 for(const prefix of ['/api/v1/export-permits','/api/v1/cobalt/export-permits']){
  const mutation=(permission,fn,check)=>({preHandler:[permitted(read),permitted(permission),csrf,async req=>{
   if(req.params.id)await record(pool,req,req.params.id);
   if(check)await check(req);
  }],handler:req=>B.mutate(pool,req,c=>fn(c,req))});
  app.get(prefix,{preHandler:permitted(read)},req=>C.readTransaction(pool,c=>list(c,req,false)));
  app.get(prefix+'/options',{preHandler:permitted('loading-plan:read')},req=>C.readTransaction(pool,c=>list(c,req,true)));
  app.get(prefix+'/invoice-number',{preHandler:permitted('loading-plan:write')},req=>C.readTransaction(pool,async c=>{
   const plan=await loadingPlan(c,req,req.query.sales_plan_id);
   const invoice=require('./export-license-plans.cjs');
   if(req.query.invoice_no)return {duplicate:await invoice.hasInvoice(c,B.text(req.query.invoice_no,'发票号',77))};
   const {invoice:invoice_preview}=await invoice.invoiceCandidate(c,{proforma_no:plan.code,next_serial:1});
   return {invoice_preview};
  }));
  app.get(prefix+'/operations/status',{preHandler:permitted(read)},req=>C.readTransaction(pool,async c=>{
   const {method,path,key}=req.query,base=prefix.slice('/api/v1'.length),target=typeof path==='string'&&path.startsWith(base)?path.slice(base.length):null;
   const matched=target!==null&&/^\/([0-9a-f-]{36})(?:\/actions(?:\/[0-9a-f-]{36})?)?$/i.exec(target);
   const book=target==='/record-books'||/^\/record-books\/[0-9a-f-]{36}$/i.test(target||'');
   const accepted=book&&['POST','PATCH','DELETE'].includes(method)||method==='POST'&&(target===''||target==='/preferences'||matched&&target.includes('/',1))||method==='PATCH'&&matched&&!target.includes('/',1);
   if(!accepted||typeof key!=='string'||!/^[-a-zA-Z0-9_]{8,128}$/.test(key))throw fail(400,'操作查询参数无效');
   const {rows:[receipt]}=await c.query('SELECT response FROM idempotency_requests WHERE actor_id=$1 AND route=$2 AND key=$3',[req.user.id,method+' /api/v1'+path,key]);
   const license=matched?.[1]||target===''&&receipt?.response.id;
   if(license)await record(c,req,license);
   if(book&&!req.user.permissions.includes(write))throw fail(403,'办证资料需要许可证办理权限');
   return {committed:!!receipt};
  }));
  app.get(prefix+'/contracts',{preHandler:permitted(read)},async req=>({items:(await pool.query('SELECT id,project_id,customer_id,contract_no,buyer FROM '+contracts+' l WHERE product_code=$2 AND active AND '+scope()+' ORDER BY buyer,contract_no LIMIT 500',[req.user.id,req.productCode])).rows}));
  const bookContext=(c,req,input)=>input?.contract_id?contract(c,req,input.contract_id):Books.project(c,req,input?.project_id);
  const bookPermissions=[permitted(read),permitted(write)];
  app.get(prefix+'/record-books',{preHandler:bookPermissions},req=>C.readTransaction(pool,async c=>Books.list(c,req,await bookContext(c,req,req.query))));
  for(const method of ['POST','PATCH','DELETE']){
   app.route({method,url:prefix+'/record-books'+(method==='POST'?'':'/:bookId'),preHandler:[...bookPermissions,csrf],
    handler:req=>B.mutate(pool,req,async c=>Books.change(c,req,await bookContext(c,req,req.body),req.params.bookId))});
  }
  app.get(prefix+'/:id',{preHandler:permitted(read)},req=>C.readTransaction(pool,c=>detail(c,req,req.params.id)));
  app.route({method:'POST',url:prefix,...mutation(write,(c,req)=>save(c,req),req=>contract(pool,req,req.body?.contract_id))});
  app.route({method:'PATCH',url:prefix+'/:id',...mutation(write,(c,req)=>save(c,req,req.params.id))});
  app.route({method:'POST',url:prefix+'/:id/actions',...mutation(write,(c,req)=>requestAction(c,req,req.params.id))});
  app.route({method:'POST',url:prefix+'/:id/actions/:action',...mutation(approve,(c,req)=>review(c,req,req.params.id,req.params.action))});
  app.route({method:'POST',url:prefix+'/preferences',...mutation('system:manage',async(c,req)=>{
   const n=req.body?.expiry_days;if(!Number.isInteger(n)||n<1||n>365)throw fail(400,'到期提醒范围为1至365天');
   await c.query('UPDATE export_license_preferences SET expiry_days=$2,updated_by=$3 WHERE product_code=$1',[req.productCode,n,req.user.id]);return {expiry_days:n};
  })});
 }
}

async function pending(c,req){
 if(!req.user.permissions.includes(read)||!req.user.permissions.includes(approve))return [];
 const {rows}=await c.query("SELECT a.id,l.project_id,l.customer_id,a.requested_at created_at,u.display_name initiator_name,l.proforma_no document_no, "+
  "'PENDING' status,'EXPORT_LICENSE_REVIEW' kind,'EXPORT_LICENSE' doc_type,a.action review_action,'/export-licenses/'||l.id||'#permit-review-'||a.id href "+
  "FROM export_license_actions a JOIN export_licenses l ON l.id=a.license_id JOIN users u ON u.id=a.requested_by "+
  "WHERE a.decision='PENDING' AND l.product_code=$2 AND "+scope()+" ORDER BY a.requested_at,a.id",[req.user.id,req.productCode]);
 return rows;
}

async function forCopperLedger(c,req,numbers){
 if(!numbers.length||!req.user.permissions.includes(read))return [];
 const {rows:records}=await c.query('SELECT to_jsonb(license) data FROM ('+projection+` WHERE l.product_code='CU_CATHODE'
  AND upper(btrim(l.license_no))=ANY($2::text[]) AND ${scope()} ORDER BY l.license_no,l.id) license`,[req.user.id,numbers]);
 const rows=records.map(record=>record.data);
 if(!rows.length)return rows;
 const extensions=(await c.query(`SELECT license_id,array_agg(result->>'extension_on' ORDER BY
  (result->>'extension_on')::date,reviewed_at) extension_dates FROM export_license_actions
  WHERE license_id=ANY($1::uuid[]) AND action='EXTEND' AND decision='APPROVED'
    AND coalesce(result->>'extension_on','') ~ '^\\d{4}-\\d{2}-\\d{2}$' GROUP BY license_id`,[rows.map(row=>row.id)])).rows;
 const byId=new Map(extensions.map(row=>[row.license_id,row.extension_dates]));
 return rows.map(row=>({...row,extension_dates:byId.get(row.id)||[row.extension_on].filter(Boolean)}));
}
module.exports={register,allowed,record,assertCapacity,decimal,detail,pending,forCopperLedger};
