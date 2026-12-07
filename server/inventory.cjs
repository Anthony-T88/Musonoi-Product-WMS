'use strict';
const fields=['search','location','batch','customer','status','sample','start','end','allocated_customer','contract_no','weight_basis','business_status','lifecycle','lot_no','packing_list_no'];
const samplingSql="CASE WHEN v.sample_required IS TRUE THEN CASE WHEN v.lot_sample_stage IN('RETURNED','WEIGHED') THEN '完成取样' ELSE '取样/待取样' END WHEN v.sample_required IS FALSE THEN '无需取样' WHEN v.sample='已取样' THEN '完成取样' WHEN v.sample='取样中' THEN '取样/待取样' ELSE '未取样' END";
const physicalStatusSql='(SELECT physical_status FROM bundles b WHERE b.id=v.uuid)';
const preparingLabel='备货作业中';
const unfinishedPreparation=['WORKING','PENDING','RECTIFY'];
const isPreparing=row=>row.inventory_state_code==='PREPARATION_LOCKED'&&unfinishedPreparation.includes(row.lot_workflow_state);
const isPrepared=row=>['PREPARED','PARTIAL','FULFILLED'].includes(row.lot_workflow_state);
const businessStatus=row=>isPreparing(row)&&row.lot_workflow_state==='WORKING'?preparingLabel:row.business_status||row.status;
const preparingSql="(v.inventory_state_code='PREPARATION_LOCKED' AND v.lot_workflow_state IS NOT DISTINCT FROM 'WORKING')";
// Loading takes precedence, then active sampling, then preparation.
const stockCategorySql=`CASE
 WHEN v.inventory_state_code='LOADED_PENDING' THEN 'loaded'
 WHEN v.inventory_state_code='LOADING_ASSIGNED' THEN 'assigned'
 WHEN v.lot_sample_stage='IN_PROGRESS' OR v.sample='取样中' THEN 'sampling'
 WHEN v.inventory_state_code='PREPARATION_LOCKED' AND v.lot_workflow_state IN ('WORKING','RECTIFY','PENDING') THEN 'preparing'
 WHEN v.inventory_state_code='AVAILABLE' THEN 'available'
 WHEN v.inventory_state_code='PREPARATION_LOCKED' AND v.effective_reservation_id IS NOT NULL THEN 'prepared'
 ELSE 'other'
 END`;
const currentBundleNumber=param=>`v.uuid IN (
 SELECT b.id FROM bundles b WHERE v265_bundle_key(b.bundle_no)=v265_bundle_key(${param}))`;
const formerBundleNumber=param=>`v.uuid IN (
 SELECT q.bundle_id FROM bundle_corrections q WHERE q.state='APPROVED' AND q.changes?'bundle_no'
 AND v265_bundle_key(q.original->>'bundle_no')=v265_bundle_key(${param}))`;
const sorts={production_date:'v.production_date',business_status:"CASE WHEN "+preparingSql+" THEN '"+preparingLabel+"' ELSE v.business_status END",id:'v.id',batch:'v.batch',location:'v.location',customer:"coalesce(v.current_customer,v.customer)",weight:'v.weight',gross_weight:'v.gross_weight',packaging_weight:'v.packaging_weight',contract_no:'v.contract_no',status:'v.status',sample:samplingSql,date:'v.date',allocated_customer:"coalesce(v.current_customer,v.customer)",lot_no:'v.lot_no',receipt_code:'v.receipt_code',confirmed_at:'v.confirmed_at'};
const legacySelection=`SELECT v.*,false AS historical_import,NULL::date AS shipping_date,NULL::text AS historical_packing_no,NULL::date AS original_receipt_date,
 (SELECT physical_status FROM bundles b WHERE b.id=v.uuid) AS physical_status FROM inventory_view v`;
const outboundSelection=legacySelection+`
 UNION ALL
 SELECT v.*,true,h.shipping_date,h.packing_list_no,h.original_receipt_date,'OUTBOUND'
 FROM historical_outbound_units h
 CROSS JOIN LATERAL jsonb_populate_record(NULL::inventory_view,jsonb_build_object(
  'uuid',h.id,'id',h.unit_id,'project_id',h.project_id,'warehouse_id',h.warehouse_id,'customer_id',h.customer_id,
  'customer',h.source_facts->>'customer','location','','weight',h.net_kg/1000,
  'original_weight',h.net_kg/1000,'gross_weight',h.gross_kg/1000,'status','已出库','sample','',
  'date',h.original_receipt_date::text,'contract_no',h.source_facts->>'contract_no','lot_no',coalesce(nullif(h.source_facts->>'batch_no',''),nullif(h.source_facts->>'lot_no','')),
  'business_status','已出库','workflow_detail','已出库','inventory_state_code','OUTBOUND',
  'current_customer',h.source_facts->>'customer','sheets_per_bundle',h.sheets_count,'seal_no',h.seal_no,'data_kind','HISTORICAL',
  'vehicle_no',h.source_facts->>'truck',
  'outbound_code',(SELECT d.document_no FROM historical_business_documents d WHERE d.source_id=h.source_id AND d.kind='LOADING_ORDER'),
  'receipt_code',(SELECT d.document_no FROM historical_business_documents d WHERE d.source_id=h.source_id AND d.kind='RECEIPT'),
  'on_site',false,'final_weighed',true,'p3_area',false,'p5_area',false
 )) v WHERE h.product_code='CU_CATHODE'`;
function inventorySource(input){
 const lifecycle=['CURRENT','OUTBOUND','ALL'].includes(input.status)?input.status:input.lifecycle;
 return '('+(lifecycle==='OUTBOUND'||lifecycle==='ALL'||input.status==='已出库'?outboundSelection:legacySelection)+')';
}
function invalid(message){const e=Error(message);e.statusCode=400;throw e;}
function filters(input={}){
 if(!input||typeof input!=='object'||Array.isArray(input))invalid('筛选结构无效');
 const f={};for(const k of fields){if(input[k]!==undefined){if(typeof input[k]!=='string'||input[k].length>(k==='search'?512:160))invalid('筛选字段无效');f[k]=input[k].trim();}}
 for(const k of ['start','end'])if(f[k]&&(!/^\d{4}-\d{2}-\d{2}$/.test(f[k])||Number.isNaN(Date.parse(f[k]))||new Date(f[k]).toISOString().slice(0,10)!==f[k]))invalid('日期格式无效');
 if(f.start&&f.end&&f.start>f.end)invalid('开始日期不能晚于结束日期');
 if(f.status&&!['在库','已预留','已出库','已调整移出','CURRENT','OUTBOUND','ALL'].includes(f.status))invalid('库存状态无效');
 if(f.lifecycle&&!['CURRENT','OUTBOUND','ALL'].includes(f.lifecycle))invalid('库存视图无效');
 if(f.sample&&!['未取样','取样中','已取样','无需取样','取样/待取样','完成取样'].includes(f.sample))invalid('取样状态无效');
 return f;
}
function order(input={}){const key=input.sort||'date',dir=input.direction||'desc';if(!Object.hasOwn(sorts,key)||!['asc','desc'].includes(dir))invalid('排序参数无效');return `${sorts[key]} ${dir}, v.id ${dir}`;}
function where(userId,input={},selectedIds,{history=false}={}){const f=filters(input),values=[userId],parts=[`EXISTS(SELECT 1 FROM user_scopes s WHERE s.user_id=$1 AND s.project_id=v.project_id AND (s.customer_id IS NULL OR CASE WHEN v.p3_area THEN s.customer_id=coalesce(v.p3_customer_id,v.customer_id) ELSE s.customer_id IN(v.customer_id,v.allocated_customer_id,v.dispatched_customer_id) END) AND (s.warehouse_id IS NULL OR s.warehouse_id=v.warehouse_id))`];
 const bind=v=>{values.push(v);return '$'+values.length;};
 const lifecycle=['CURRENT','OUTBOUND','ALL'].includes(f.status)?f.status:f.lifecycle;
 // A scalar lookup by the bundle primary key avoids flattening this filter into a repeated table scan.
 const physical=history?'v.physical_status':physicalStatusSql;
 if(lifecycle==='CURRENT')parts.push(physical+"='IN_STOCK'");
 if(lifecycle==='OUTBOUND')parts.push(physical+"='OUTBOUND'");
 if(f.lot_no){const p=bind(f.lot_no);parts.push(`(strpos(lower(coalesce(v.lot_no,'')),lower(${p}))>0${lifecycle==='ALL'?` OR EXISTS(SELECT 1 FROM reservations hr JOIN allocations ha ON ha.id=hr.allocation_id WHERE hr.bundle_id=v.uuid AND strpos(lower(coalesce(ha.lot_no,'')),lower(${p}))>0)`:''})`);}
 if(f.packing_list_no){const n=bind(f.packing_list_no);parts.push(`(${history?`upper(v.historical_packing_no)=upper(${n}) OR `:''}EXISTS(SELECT 1 FROM loading_items pi LEFT JOIN loading_plan_matches pm ON pm.loading_id=pi.loading_id LEFT JOIN loading_plan_documents pd ON pd.id=pm.document_id LEFT JOIN packing_list_documents pl ON pl.loading_id=pi.loading_id WHERE pi.bundle_id=v.uuid AND NOT pi.plan_removed AND(upper(pd.packing_list_no)=upper(${n}) OR upper(pl.document_no)=upper(${n}) OR EXISTS(SELECT 1 FROM packing_list_revisions pr WHERE pr.loading_id=pi.loading_id AND upper(pr.snapshot->>'document_no')=upper(${n})))))`);}
 if(f.search){const p=bind(f.search);parts.push(`(strpos(lower(v.id),lower(${p}))>0 OR ${currentBundleNumber(p)} OR ${formerBundleNumber(p)} OR strpos(lower(v.batch),lower(${p}))>0 OR strpos(lower(v.customer),lower(${p}))>0 OR strpos(lower(v.location),lower(${p}))>0 OR strpos(lower(coalesce(v.lot_no,'')),lower(${p}))>0 ${history?`OR strpos(lower(v.historical_packing_no),lower(${p}))>0`:''} OR strpos(lower(coalesce(v.seal_no,'')),lower(${p}))>0 OR v.sheets_per_bundle::text=${p})`);}
 for(const k of ['location','batch','customer','status','allocated_customer','contract_no','weight_basis','business_status'])if(k==='location'&&['P3-LEFTOVER','剩余捆包堆存区','Left Over Bundles Stock Area'].includes(f[k]))parts.push('v.p3_area');else if(k==='location'&&['临时堆存区','新生产捆包堆存区','New Production Bundles Stock Area'].includes(f[k]))parts.push('v.p5_area');else if(k==='contract_no'&&f[k]&&lifecycle==='ALL'){const p=bind(f[k]);parts.push(`(v.contract_no=${p} OR EXISTS(SELECT 1 FROM reservations hr JOIN allocations ha ON ha.id=hr.allocation_id JOIN sales_plans hp ON hp.id=ha.plan_id JOIN customer_contracts hc ON hc.id=hp.contract_id WHERE hr.bundle_id=v.uuid AND upper(hc.contract_no)=upper(${p})))`);}else if(k==='business_status'&&f[k]){if(f[k]===preparingLabel)parts.push(preparingSql);else{const value=bind(f[k]);parts.push(`(v.business_status=${value} OR v.workflow_detail=${value})`);if(f[k]==='备货锁定')parts.push('NOT '+preparingSql);}}else if(f[k]&&!(k==='status'&&['CURRENT','OUTBOUND','ALL'].includes(f[k])))parts.push(`${k==='customer'?"coalesce(v.current_customer,v.customer)":'v.'+k}=${bind(f[k])}`);
 if(f.start)parts.push(`v.date>=${bind(f.start)}`);if(f.end)parts.push(`v.date<=${bind(f.end)}`);
 if(selectedIds!==undefined){if(!Array.isArray(selectedIds)||selectedIds.length>10000||selectedIds.some(id=>typeof id!=='string'||id.length>512))invalid('选中捆包参数无效');parts.push(`v.id=ANY(${bind(selectedIds)}::text[])`);}
 if(f.sample){const state={'已取样':'完成取样','取样中':'取样/待取样'}[f.sample]||f.sample;parts.push('('+samplingSql+')='+bind(state));}
 return {text:parts.join(' AND '),values};
}
function bundleArchiveWhere(userId,number){
 if(typeof number!=='string'||number.length>512)invalid('捆包号无效');
 const scope=where(userId);
 const param='$'+scope.values.push(number);
 return {text:`${scope.text} AND (${currentBundleNumber(param)} OR ${formerBundleNumber(param)})`,
  order:`(v265_bundle_key(v.id)=v265_bundle_key(${param})) DESC, (SELECT max(q.reviewed_at) FROM bundle_corrections q
   WHERE q.bundle_id=v.uuid AND q.state='APPROVED' AND q.changes?'bundle_no'
    AND v265_bundle_key(q.original->>'bundle_no')=v265_bundle_key(${param})) DESC NULLS LAST, v.uuid`,values:scope.values};
}
async function transaction(pool,fn){const c=await pool.connect();try{await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');const result=await fn(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
function inventoryInput(input={}){if(!input||typeof input!=='object'||Array.isArray(input))invalid('筛选结构无效');return {...input,lifecycle:input.lifecycle||(Object.hasOwn(input,'status')?'ALL':'CURRENT')};}
async function listing(c,uid,input){const filters=inventoryInput(input),w=where(uid,filters,undefined,{history:true}),source=inventorySource(filters),metricsWhere=where(uid,{...input,status:'CURRENT',lifecycle:'CURRENT'}),sort=order(input),page=Number(input.page||1),size=Number(input.page_size||10);if(!Number.isInteger(page)||page<1||page>1000000||![10,20,50].includes(size))invalid('分页参数无效');
 const count=(await c.query(`SELECT count(*)::int n FROM ${source} v WHERE ${w.text}`,w.values)).rows[0].n;
 const {rows:[totals,...stock]}=await c.query(`SELECT category AS state,count(*)::int AS stock_count,
  sum(sheets_per_bundle) FILTER(WHERE status IN('在库','已预留'))::text AS total_sheets,
  count(*) FILTER(WHERE status IN('在库','已预留') AND sheets_per_bundle IS NULL)::int AS missing_sheets_count,
  coalesce(sum(weight) FILTER(WHERE status IN('在库','已预留')),0)::text AS weight,
  coalesce(sum(weight) FILTER(WHERE status IN('在库','已预留') AND coalesce(v.on_site,true)),0)::text AS physical_weight,
  coalesce(sum(weight) FILTER(WHERE status='已预留'),0)::text AS locked_weight,
  coalesce(sum(weight) FILTER(WHERE status='在库'),0)::text AS available_weight,
  count(*) FILTER(WHERE status='在库')::int AS available,count(*) FILTER(WHERE status='已预留')::int AS reserved,
  count(*) FILTER(WHERE status='已出库')::int AS outbound,
  count(*) FILTER(WHERE status IN('在库','已预留') AND (${samplingSql}) IN('未取样','取样/待取样'))::int AS pending,
  count(*) FILTER(WHERE status IN('在库','已预留') AND weight IS NULL)::int AS unweighed_count,
  sum(v.weight) FILTER(WHERE v.final_weighed IS DISTINCT FROM false)::text AS known_net_weight,
  count(*) FILTER(WHERE v.weight IS NULL OR v.final_weighed IS FALSE)::int AS unknown_weights
  FROM inventory_view v CROSS JOIN LATERAL (VALUES(${stockCategorySql})) stock_category(category)
  WHERE ${metricsWhere.text}
  GROUP BY GROUPING SETS ((),(category)) ORDER BY GROUPING(category) DESC`,metricsWhere.values);
 const {state,known_net_weight,unknown_weights,...summary}=totals;
 summary.count=count;
 summary.stock_categories=Object.fromEntries(stock.map(({state,stock_count,known_net_weight,unknown_weights})=>
  [state,{bundles:stock_count,known_net_weight,unknown_weights}]));
 const effectivePage=Math.min(page,Math.max(1,Math.ceil(summary.count/size)));
 const items=(await c.query(`SELECT v.*,CASE WHEN v.p3_area THEN 'P3-LEFTOVER' WHEN v.p5_area THEN '临时堆存区' ELSE v.location END AS location,coalesce(CASE WHEN v.p3_area THEN v.p3_customer_name END,v.current_customer,v.customer) current_customer FROM ${source} v WHERE ${w.text} ORDER BY ${sort} LIMIT $${w.values.length+1} OFFSET $${w.values.length+2}`,[...w.values,size,(effectivePage-1)*size])).rows;
 return {items:items.map(row=>({...row,business_status:businessStatus(row)})),total:summary.count,page:effectivePage,page_size:size,summary,snapshot_at:(await c.query('SELECT transaction_timestamp() AS at')).rows[0].at};
}
module.exports={businessStatus,isPreparing,isPrepared,samplingSql,inventoryInput,inventorySource,where,bundleArchiveWhere,order,filters,listing,transaction,invalid};
