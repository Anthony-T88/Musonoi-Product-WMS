'use strict';

const {parseArgs}=require('node:util');
const {createHash}=require('node:crypto');
const DB=require('../server/database-connection.cjs');
const Maintenance=require('./maintenance-connection.cjs');
const Licenses=require('../server/export-licenses.cjs');
const Shipping=require('../server/export-shipping.cjs');

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function argumentsFor(args,cfg){
 const {values}=parseArgs({args,options:{
  license:{type:'string'},shipment:{type:'string',multiple:true},reason:{type:'string'},
  apply:{type:'boolean'},'confirm-database':{type:'string'}
 }});
 const shipments=(values.shipment||[]).map(entry=>{
  const [plan,load,invoice,net,...extra]=entry.split(',');
  if(extra.length||!uuid.test(plan)||!uuid.test(load)||!invoice||invoice.length>77||
   !/^\d{1,9}\.\d{4}$/.test(net)||Number(net)<=0)DB.fail('LICENSE_REPAIR_INVALID_SHIPMENT');
  return {plan:plan.toLowerCase(),load:load.toLowerCase(),invoice,net};
 });
 const license=values.license?.trim(),reason=values.reason?.trim();
 if(!license||license.length>160||!reason||reason.length>500||!shipments.length||shipments.length>20||
  new Set(shipments.map(s=>s.plan)).size!==shipments.length||
  new Set(shipments.map(s=>s.load)).size!==shipments.length)
  DB.fail('LICENSE_REPAIR_INVALID_INPUT');
 return {apply:Maintenance.authorize(args,cfg),license,reason,shipments};
}

async function reconcileInTransaction(client,{apply=true,license,reason,shipments,auditMetadata={}}){
 await client.query('SELECT pg_advisory_xact_lock(24000)');
 await client.query('SELECT pg_advisory_xact_lock(477189)');
 const results=[];
 for(const shipment of shipments){
  const {plan,load,invoice,net,invoiceAlias=invoice}=shipment;
  const {rows}=await client.query(`
   SELECT d.code plan_code,l.code load_code,k.id license_id,a.id batch_id,d.created_by,
          p.id permit_id,e.confirmed_at,d.invoice_no
   FROM loading_plan_documents d
   JOIN loading_plan_groups g ON g.id=d.group_id
   JOIN sales_plans s ON s.id=g.sales_plan_id
   JOIN loading_plan_matches m ON m.document_id=d.id AND m.loading_id=$2
   JOIN loading_orders l ON l.id=m.loading_id AND l.project_id=s.project_id AND l.customer_id=s.customer_id
   JOIN loading_plan_lots ll ON ll.document_id=d.id
   JOIN allocations a ON a.id=ll.allocation_id AND a.plan_id=s.id
   JOIN gate_permits p ON p.cu_loading_id=l.id AND p.product_code='CU_CATHODE'
     AND p.project_id=l.project_id AND p.customer_id=l.customer_id AND p.state='EXITED'
   JOIN gate_exits e ON e.permit_id=p.id
   JOIN gate_permit_revisions r ON r.permit_id=e.permit_id AND r.revision=e.revision
   JOIN export_licenses k ON k.license_no=$3 AND k.product_code='CU_CATHODE'
     AND k.project_id=s.project_id AND k.customer_id=s.customer_id AND k.contract_id=s.contract_id
   JOIN LATERAL (
     SELECT CASE WHEN sum(unknown_packages)=0 THEN sum(net_mt) END net_mt,
            bool_and(batch_id=a.id AND plan_id=s.id) single_batch
     FROM sales_invoice_shipments WHERE product_code='CU_CATHODE' AND loading_id=l.id
       AND historical_source_id IS NULL
   ) posting ON posting.single_batch AND posting.net_mt=$5::numeric
   WHERE d.id=$1 AND d.cancelled_at IS NULL AND g.cancelled_at IS NULL
     AND (${Shipping.posted})
     AND d.export_license_no=k.license_no AND d.invoice_no=$4
     AND k.state IN ('ISSUED','CLOSED') AND k.unit_basis='PHYSICAL_MT' AND k.unit='MT'
     AND d.planned_load_date BETWEEN k.valid_from AND coalesce(k.extended_until,k.valid_until)
     AND (k.closed_on IS NULL OR d.planned_load_date<=k.closed_on)
     AND CASE WHEN r.snapshot->>'net_kg' ~ '^[0-9]+([.][0-9]+)?$'
       THEN (r.snapshot->>'net_kg')::numeric=$5::numeric*1000 ELSE false END
     AND NOT EXISTS (SELECT 1 FROM loading_plan_lots other WHERE other.document_id=d.id AND other.allocation_id<>a.id)
     AND NOT EXISTS (
       SELECT 1 FROM outbound_corrections q WHERE q.loading_id=l.id
       AND (q.status IN ('REQUESTED','AUTHORIZED','RETURN_VERIFIED')
         OR q.status='APPLIED' AND q.kind IN ('RETURN_OUTBOUND','CANCEL_LOAD')))
   FOR UPDATE OF d,l,k`,[plan,load,license,invoice,net]);
  if(rows.length!==1)DB.fail('LICENSE_REPAIR_SHIPMENT_EVIDENCE_MISMATCH');
  const source=rows[0];
  const {rows:existing}=await client.query(`
   SELECT id,(cu_plan_id=$1 AND license_id=$2 AND batch_id=$3 AND invoice_no=$4
     AND gate_exit_permit_id=$5 AND state='SETTLED' AND used_quantity=$6::numeric) exact
   FROM export_license_allocations
   WHERE cu_plan_id=$1 OR gate_exit_permit_id=$5
     OR (lower(invoice_no) IN (lower($4),lower($7)) AND state IN ('RESERVED','SETTLED'))
   FOR UPDATE`,[plan,source.license_id,source.batch_id,invoice,source.permit_id,net,invoiceAlias]);
  const result={plan:source.plan_code,load:source.load_code,invoice,net};
  if(existing.length){
   if(existing.length!==1||!existing[0].exact)DB.fail('LICENSE_REPAIR_EXISTING_ALLOCATION_CONFLICT');
   results.push({...result,action:'ALREADY_SETTLED'});
   continue;
  }
  if((await client.query(`
   SELECT 1 FROM export_license_historical_usage
   WHERE lower(coalesce(invoice_no,regexp_replace(document_no,'-?PL$','','i'))) IN (lower($1),lower($2)) LIMIT 1
  `,[invoice,invoiceAlias])).rowCount)DB.fail('LICENSE_REPAIR_HISTORICAL_USAGE_CONFLICT');
  try{await Licenses.assertCapacity(client,source.license_id,null,net);}
  catch(error){if(error.statusCode!==409)throw error;DB.fail('LICENSE_REPAIR_INSUFFICIENT_CAPACITY');}
  const {rows:[allocation]}=await client.query(`
   INSERT INTO export_license_allocations
     (license_id,product_code,cu_plan_id,batch_id,invoice_no,reserved_quantity,used_quantity,
      state,created_by,closed_at,gate_exit_permit_id)
   VALUES ($1,'CU_CATHODE',$2,$3,$4,$5,$5,'SETTLED',$6,$7,$8)
   RETURNING id`,[source.license_id,plan,source.batch_id,invoice,net,
   source.created_by,source.confirmed_at,source.permit_id]);
  await client.query(`
   INSERT INTO audit_logs (action,entity_type,entity_id,after_data)
   VALUES ('export_license_gate_usage_reconciled','loading_plan_documents',$1,$2)`,
  [plan,{...result,reason,license_id:source.license_id,allocation_id:allocation.id,
   gate_exit_permit_id:source.permit_id,gate_confirmed_at:source.confirmed_at,...auditMetadata}]);
  results.push({...result,action:apply?'SETTLED':'WOULD_SETTLE'});
 }
 return results;
}

async function reconcile(client,{apply=false,backupVerified=false,license,reason,shipments}){
 if(apply&&!backupVerified)DB.fail('LICENSE_REPAIR_VERIFIED_BACKUP_REQUIRED');
 await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
 try{
  await client.query("SET LOCAL lock_timeout='10s'");
  const results=await reconcileInTransaction(client,{license,reason,shipments,apply});
  await client.query(apply?'COMMIT':'ROLLBACK');
  return {status:apply?'APPLIED':'DRY_RUN_ROLLED_BACK',license,shipments:results};
 }catch(error){await client.query('ROLLBACK');throw error;}
}

function invoiceEvidence267({plan,load,license,invoice,net,evidence_key}){
 if(!plan||!load||!license||!invoice||!net)return null;
 const matches=value=>createHash('sha256').update([plan,load,license,value,net].join('|')).digest('hex')===evidence_key;
 // One affected shipment has a legacy sales-plan prefix in its shipment export.
 const canonical=invoice.replace(/^SP-01-01(?=RMM-)/,'');
 if(matches(invoice))return invoice;
 return canonical!==invoice&&matches(canonical)?canonical:null;
}

async function reconcileMigration267(client){
 const {rows}=await client.query(`
  SELECT t.target_no,d.id plan,l.id load,d.export_license_no license,d.invoice_no invoice,
         round(posted.net,4)::text net,t.evidence_key
  FROM pg_temp.copper_license_repair_267 t
  LEFT JOIN loading_plan_documents d
    ON encode(sha256(convert_to(d.id::text,'UTF8')),'hex')=t.plan_key
  LEFT JOIN loading_orders l
    ON encode(sha256(convert_to(l.id::text,'UTF8')),'hex')=t.load_key
  LEFT JOIN LATERAL (
    SELECT CASE WHEN sum(unknown_packages)=0 THEN sum(net_mt) END net
    FROM sales_invoice_shipments
    WHERE product_code='CU_CATHODE' AND loading_id=l.id AND historical_source_id IS NULL
  ) posted ON l.id IS NOT NULL
  ORDER BY t.target_no`);
 if(rows.every(row=>!row.plan&&!row.load))return;
 for(const row of rows){
  row.invoiceAlias=invoiceEvidence267(row);
  if(!row.invoiceAlias){
   const missing=['plan','load','license','invoice','net'].filter(key=>!row[key]);
   throw Object.assign(Error('LICENSE_REPAIR_267_TARGET_EVIDENCE_MISMATCH'),{
    code:'LICENSE_REPAIR_267_TARGET_EVIDENCE_MISMATCH',
    repair267:{target:row.target_no,reason:missing.length?'missing_evidence':'fingerprint_mismatch',missing}
   });
  }
 }
 await reconcileInTransaction(client,{
  license:rows[0].license,shipments:rows,
  reason:'一次性补记早期阴极铜装车计划缺失的出厂许可证用量',
  auditMetadata:{migration:'267_v495_reconcile_copper_license_usage'}
 });
}

module.exports={argumentsFor,reconcile,reconcileMigration267,invoiceEvidence267};
if(require.main===module)(async()=>{
 const cfg=Maintenance.configuration();
 const operation=argumentsFor(process.argv.slice(2),cfg);
 const client=await Maintenance.open(cfg);
 try{console.log(JSON.stringify(await reconcile(client,{
  ...operation,backupVerified:process.env.PRODUCTION_BACKUP_VERIFIED==='yes'
 })));}
 finally{await client.end();}
})().catch(error=>{console.error(JSON.stringify(DB.safeError(error)));process.exitCode=1;});
