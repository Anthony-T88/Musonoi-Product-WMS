'use strict';

const CU='CU_CATHODE',CO='CO_HYDROXIDE',BOTH=[CU,CO],missingId='00000000-0000-0000-0000-000000000001';

// Resolve document examples from the same isolated database used by the release tests.
// Missing business states stay in the inventory, with an explicit coverage reason.
async function examples(client,fixture){
 const find=async sql=>(await client.query(sql)).rows[0]?.value??null;
 const specs={
  cuApprovedWork:"SELECT id value FROM preparation_plans WHERE product_code='CU_CATHODE' AND state='APPROVED' AND allocation_id IS NULL ORDER BY created_at DESC LIMIT 1",
  coApprovedWork:"SELECT id value FROM preparation_plans WHERE product_code='CO_HYDROXIDE' AND state='APPROVED' AND co_preparation_id IS NULL ORDER BY created_at DESC LIMIT 1",
  cuCustomer:'SELECT id value FROM copper_customers ORDER BY code LIMIT 1',
  cuContract:'SELECT id value FROM customer_contracts ORDER BY contract_no LIMIT 1',
  cuPlan:"SELECT p.id value FROM sales_plans p LEFT JOIN sales_plan_approvals a ON a.plan_id=p.id AND a.product_code='CU_CATHODE' WHERE coalesce(a.state,'APPROVED')='APPROVED' ORDER BY (p.status='OPEN') DESC,p.created_at DESC LIMIT 1",
  cuArrival:'SELECT dispatch_vehicle_id value FROM vehicle_arrivals ORDER BY registered_at DESC LIMIT 1',
  cuArrivalPending:'SELECT v.id value FROM sales_dispatch_vehicles v LEFT JOIN vehicle_arrivals a ON a.dispatch_vehicle_id=v.id WHERE a.id IS NULL AND v.cancelled_at IS NULL LIMIT 1',
  cuPlanDoc:'SELECT id value FROM loading_plan_documents ORDER BY created_at DESC LIMIT 1',
  cuPlanDocEditable:"SELECT d.id value FROM loading_plan_documents d JOIN loading_plan_groups g ON g.id=d.group_id LEFT JOIN loading_plan_matches m ON m.document_id=d.id WHERE d.cancelled_at IS NULL AND g.cancelled_at IS NULL AND m.document_id IS NULL ORDER BY d.created_at DESC LIMIT 1",
  cuPlanGroup:"SELECT id value FROM loading_plan_groups WHERE name NOT LIKE 'Synthetic UIUX %' ORDER BY created_at DESC LIMIT 1",
  cuLoad:"SELECT id value FROM loading_orders WHERE code NOT LIKE 'UIUX-LEGACY-%' ORDER BY created_at DESC LIMIT 1",
  cuLoadPending:"SELECT id value FROM loading_orders WHERE code NOT LIKE 'UIUX-LEGACY-%' AND status NOT IN('OUTBOUND','CANCELLED') ORDER BY created_at DESC LIMIT 1",
  cuReceipt:'SELECT id value FROM receipts ORDER BY created_at DESC LIMIT 1',
  cuReceiptDraft:"SELECT id value FROM receipts WHERE status='DRAFT' ORDER BY created_at DESC LIMIT 1",
  cuLot:'SELECT id value FROM allocations ORDER BY created_at DESC LIMIT 1',
  cuSample:"SELECT id value FROM sampling_batches WHERE code='UIUX-LEGACY-SAMPLE'",
  cuWeigh:'SELECT id value FROM weighings ORDER BY created_at DESC LIMIT 1',
  cuOutbound:'SELECT id value FROM outbound_orders ORDER BY created_at DESC LIMIT 1',
  cuBundle:'SELECT bundle_no value FROM bundles ORDER BY created_at DESC LIMIT 1',
  cuCount:'SELECT id value FROM stocktakes ORDER BY created_at DESC LIMIT 1',
  cuCorrection:'SELECT id value FROM outbound_corrections ORDER BY requested_at DESC LIMIT 1',
  cuPreparedReturn:"SELECT id value FROM outbound_corrections WHERE kind='RETURN_OUTBOUND' AND status='APPLIED' AND proposed_data->>'return_target'='PREPARED' ORDER BY applied_at DESC LIMIT 1",
  cuAdjustment:'SELECT id value FROM stock_adjustments ORDER BY created_at DESC LIMIT 1',
  cuMasterBatch:'SELECT id value FROM batches LIMIT 1',
  cuMasterYard:'SELECT id value FROM yards LIMIT 1',
  cuMasterLocation:'SELECT id value FROM locations LIMIT 1',
  coPlan:"SELECT p.id value FROM co_sales_plans p LEFT JOIN sales_plan_approvals a ON a.plan_id=p.id AND a.product_code='CO_HYDROXIDE' WHERE coalesce(a.state,'APPROVED')='APPROVED' ORDER BY (p.status='OPEN') DESC,p.created_at DESC LIMIT 1",
  coArrival:'SELECT v.id value FROM co_dispatch_vehicles v LEFT JOIN co_vehicle_arrivals a ON a.dispatch_vehicle_id=v.id WHERE a.id IS NULL AND v.cancelled_at IS NULL LIMIT 1',
  coArrivalDoc:'SELECT id value FROM co_vehicle_arrivals ORDER BY registered_at DESC LIMIT 1',
  cuPermit:"SELECT l.id value FROM export_licenses l WHERE l.product_code='CU_CATHODE' AND EXISTS(SELECT 1 FROM export_license_allocations a WHERE a.license_id=l.id) ORDER BY l.created_at DESC LIMIT 1",
  cuPermitDraft:"SELECT id value FROM export_licenses WHERE product_code='CU_CATHODE' AND state='APPLYING' ORDER BY created_at DESC LIMIT 1",
  coPermit:"SELECT l.id value FROM export_licenses l WHERE l.product_code='CO_HYDROXIDE' AND EXISTS(SELECT 1 FROM export_license_allocations a WHERE a.license_id=l.id) ORDER BY l.created_at DESC LIMIT 1",
  coPermitDraft:"SELECT id value FROM export_licenses WHERE product_code='CO_HYDROXIDE' AND state='APPLYING' ORDER BY created_at DESC LIMIT 1",
  coPlanDoc:'SELECT id value FROM co_loading_plans ORDER BY created_at DESC LIMIT 1',
  coDraftPlan:"SELECT id value FROM co_loading_plans WHERE status='DRAFT' ORDER BY created_at DESC LIMIT 1",
  coLoad:'SELECT id value FROM co_loading_orders ORDER BY created_at DESC LIMIT 1',
  coDraft:'SELECT id value FROM co_preparations WHERE status=\'DRAFT\' ORDER BY created_at DESC LIMIT 1',
  coCount:'SELECT id value FROM co_stocktakes ORDER BY created_at DESC LIMIT 1',
  permit:'SELECT id value FROM gate_permits ORDER BY created_at DESC LIMIT 1',
  cuHistorical:"SELECT id value FROM historical_movement_documents WHERE product_code='CU_CATHODE' AND voided_at IS NULL LIMIT 1",
  coHistorical:"SELECT id value FROM historical_movement_documents WHERE product_code='CO_HYDROXIDE' AND voided_at IS NULL LIMIT 1",
  cuHistoryUnit:"SELECT id value FROM historical_outbound_units WHERE product_code='CU_CATHODE' LIMIT 1",
  coHistoryBatch:"SELECT source_id value FROM historical_outbound_units WHERE product_code='CO_HYDROXIDE' LIMIT 1",
  cuHistoryReceipt:"SELECT d.id value FROM historical_business_documents d JOIN historical_movement_documents m ON m.id=d.source_id WHERE m.product_code='CU_CATHODE' AND d.kind='RECEIPT' AND m.voided_at IS NULL LIMIT 1",
  coHistoryPlan:"SELECT d.id value FROM historical_business_documents d JOIN historical_movement_documents m ON m.id=d.source_id WHERE m.product_code='CO_HYDROXIDE' AND d.kind='LOADING_PLAN' AND m.voided_at IS NULL LIMIT 1",
  coHistoryMetal:"SELECT order_id value FROM co_historical_metal_outbound ORDER BY (shipment_status='PENDING_ARECOMS') DESC,posted_at DESC LIMIT 1"
 };
 const ids={coPrep:fixture.preparation,coPrepEditable:fixture.estimatedPreparation,warehouse:fixture.warehouse,project:fixture.project};
 for(const [key,sql] of Object.entries(specs)){
  try{ids[key]=await find(sql);}
  catch(e){if(!['42P01','42703'].includes(e.code))throw e;ids[key]=null;}
 }
 if(ids.cuPlanGroup){
  const {docSQL}=require('../../server/loading-plans.cjs');
  const {rows}=await client.query(docSQL+' WHERE d.group_id=$1',[ids.cuPlanGroup]);
  if(rows.length===1){ids.cuGroupChild=rows[0].id;ids.cuGroupLocked=['OUTBOUND','CANCELLED'].includes(rows[0].status);}
 }
 for(const key of ['cuCorrection','cuPreparedReturn'])if(ids[key])
  ids[key+'Load']=(await client.query('SELECT loading_id FROM outbound_corrections WHERE id=$1',[ids[key]])).rows[0].loading_id;
 const admin=fixture.accounts.find(a=>a.role==='admin').id;
 ids.coMapDefault=(await client.query(`SELECT w.id,w.project_id FROM warehouses w WHERE EXISTS(SELECT 1 FROM user_scopes s
  WHERE s.user_id=$1 AND s.project_id=w.project_id AND(s.warehouse_id IS NULL OR s.warehouse_id=w.id) AND s.customer_id IS NULL)
  AND EXISTS(SELECT 1 FROM co_locations l JOIN co_zones z ON z.id=l.zone_id WHERE l.warehouse_id=w.id AND l.active AND z.active)
  ORDER BY EXISTS(SELECT 1 FROM co_stock_map_configs c WHERE c.warehouse_id=w.id) DESC,
   (SELECT min(l.code) FROM co_locations l JOIN co_zones z ON z.id=l.zone_id WHERE l.warehouse_id=w.id AND l.active AND z.active),w.id LIMIT 1`,[admin])).rows[0];
 return ids;
}

function pages(ids){
 const cases=[];
 const add=(key,template,products=BOTH,{example,screenshot=false,roles=[],query='',state='standard'}={})=>{
  const value=example?ids[example]:null;
  cases.push({key,template,products,roles,state,screenshot,fixture:example||null,available:!example||!!value,
   url:(template+query).replace(':id',encodeURIComponent(value||missingId))});
 };
 const keyRoles=['sales_operator','logistics_manager','logistics_field_operator','site_supervisor','production_manager','production_operator','customer_admin'];
 add('login','/',[],{screenshot:true,state:'native credential form, tab-scoped sign-in and opt-in preproduction label'});
 add('register-dialog','/',[],{state:'registration dialog with 10–48 character password validation'});
 add('overview','/overview',BOTH,{screenshot:true,roles:keyRoles,state:'current and historical periods, preparation completion approval and shipment month'});
 add('password-dialog','/overview',BOTH,{state:'self-service dialog with 10–48 character new password validation',screenshot:true,roles:['production_operator']});
 add('todo','/overview',BOTH,{query:'?management=todos',roles:['sales_operator','logistics_manager'],state:'document-specific review stages and preparation or stock issue batch identifiers'});
 add('overview-detail','/overview/details',BOTH,{query:'?metric=physical'});
 add('warnings','/overview/warning-settings',[CU]);
 add('inventory','/inventory',BOTH,{screenshot:true,roles:['production_operator','customer_admin']});
 add('cu-bag','/inventory/:id',[CU],{example:'cuBundle',state:'bundle correction, number conflicts, approval blockers, return and former number lookup'});
 add('cu-bag-history','/inventory/:id/history',[CU],{example:'cuBundle'});
 add('co-stock-detail','/inventory/:id',[CO],{example:'coPrep',screenshot:true});
 add('co-stock-archive','/inventory/:id/archive',[CO],{example:'coPrep',screenshot:true});
 add('co-stock-history-alias','/inventory/:id/history',[CO],{example:'coPrep'});
 add('map','/stock-map',BOTH,{screenshot:true,state:'copper customer batch details and PDF totals for prepared lots and per-customer leftover bundles, separate new-production storage and cobalt site map'});
 add('co-map-expired-filter','/stock-map',[CO],{query:'?zone_id=obsolete&unit=old-stock-archive&page=0',state:'recovers expired map filter'});
 add('map-move','/stock-map/relocate',[CU]);
 add('customers','/customers',BOTH,{screenshot:true,roles:['sales_operator','customer_admin']});
 add('co-customer-edit','/customers',[CO],{query:'?editor=customer'});
 add('co-contract-edit','/customers',[CO],{query:'?editor=contract'});
 add('master','/customers/master-data',BOTH);
 add('co-master-locations','/customers/master-data',[CO],{query:'?type=locations',state:'cobalt locations'});
 for(const [name,example] of [['customers','cuCustomer'],['batches','cuMasterBatch'],['warehouses','warehouse'],['yards','cuMasterYard'],['locations','cuMasterLocation']]){
  add('master-'+name+'-new','/customers/master-data/'+name+'/new',[CU]);
  add('master-'+name+'-edit','/customers/master-data/'+name+'/:id',[CU],{example});
 }
 add('cu-contract-new','/customers/contracts/new',[CU]);
 add('cu-contract-detail','/customers/contracts/:id',[CU],{example:'cuContract'});
 add('cu-contract-edit','/customers/contracts/:id/edit',[CU],{example:'cuContract'});
 add('sales','/sales-plans',BOTH,{screenshot:true,roles:['sales_operator','sales_manager','commerce_manager','customer_admin']});
 add('export-licenses','/export-licenses',BOTH,{screenshot:true,roles:['sales_operator','commerce_manager','logistics_field_operator','production_operator']});
 add('export-licenses-filtered','/export-licenses',BOTH,{query:'?status=ACTIVE',state:'status filter',screenshot:true});
 add('export-license-new','/export-licenses/new',BOTH,{state:'new license record and record-book row actions',screenshot:true});
 add('cu-export-license','/export-licenses/:id',[CU],{example:'cuPermit',state:'BP and lot columns, allocatable quota help, cancelled reservations and gate usage',screenshot:true});
 add('co-export-license','/export-licenses/:id',[CO],{example:'coPermit',state:'BP and lot columns, allocatable quota help, cancelled reservations and gate usage',screenshot:true});
 add('cu-export-license-edit','/export-licenses/:id/edit',[CU],{example:'cuPermitDraft',state:'applying'});
 add('co-export-license-edit','/export-licenses/:id/edit',[CO],{example:'coPermitDraft',state:'applying'});
 add('sales-new','/sales-plans/new',BOTH,{roles:['sales_operator']});
 for(const [product,prefix] of [[CU,'cu'],[CO,'co']]){
  add(prefix+'-sales-detail','/sales-plans/:id',[product],{example:prefix+'Plan',screenshot:true,state:'multilingual sales plan details, posted stock issue Excel export, batch month reassignment and review, and invoice confirmation with actual loading dates'});
  add(prefix+'-sales-edit','/sales-plans/:id/edit',[product],{example:prefix+'Plan'});
  add(prefix+'-dispatch','/sales-plans/:id/dispatch',[product],{example:prefix+'Plan',screenshot:true,roles:['logistics_manager','sales_operator','sales_manager'],state:'full-width dispatch import and records, vehicle search, month transfer and removal evidence'});
 }
 add('cu-sales-shipping','/sales-plans/:id/shipping',[CU],{example:'cuPlan'});
 add('legacy-sales-new','/preparation/plans/new',[CU]);
 add('legacy-sales-edit','/preparation/plans/:id/edit',[CU],{example:'cuPlan'});
 add('legacy-sales-shipping','/preparation/plans/:id/shipping',[CU],{example:'cuPlan'});
 add('receipts','/receipts',BOTH,{screenshot:true,roles:['logistics_field_operator','site_supervisor','production_manager']});
 add('receipt-new','/receipts/new',BOTH,{screenshot:true,roles:['logistics_field_operator'],state:'copper production date validation, approved former numbers available for a new receipt, and cobalt plan selection'});
 add('cu-receipt','/receipts/:id',[CU],{example:'cuReceipt',state:'A4 archive with approval steps and no node roles, return and retained receipt cancellation history'});
 add('cu-receipt-edit','/receipts/:id/edit',[CU],{example:'cuReceiptDraft',state:'production date validation and cancellation after removing the last line'});
 add('cu-receipt-import','/receipts/import',[CU],{state:'localized receipt template, Excel upload with letter suffix and production date validation'});
 add('co-prep','/receipts/:id',[CO],{example:'coPrep',screenshot:true,state:'completed or whole-batch reversal, archive across bag pages',roles:['site_supervisor','logistics_manager']});
 add('co-prep-work','/receipts/:id',[CO],{example:'coPrepEditable',screenshot:true,state:'editable',roles:['logistics_field_operator','site_supervisor']});
 add('co-prep-draft','/receipts/:id',[CO],{example:'coDraft',state:'draft'});
 add('co-prep-alias','/receipts/:id/work',[CO],{example:'coPrepEditable'});
 add('preparation','/preparation',BOTH,{screenshot:true,roles:['logistics_field_operator','site_supervisor'],state:'scoped plan counts and stock issue progress, including copper preparation restored after loading release'});
 add('preparation-new','/preparation/new',BOTH,{state:'select approved preparation plan'});
 add('preparation-unassigned','/preparation/work-plans/new',['CO_HYDROXIDE'],{roles:['export_supervisor'],state:'unassigned lot entry with a scoped warehouse and optional sales allocation'});
 add('preparation-plans','/preparation/work-plans',BOTH,{screenshot:true,roles:['export_supervisor','logistics_manager','logistics_field_operator'],state:'scoped customer filtering, approval badge, and monthly progress preserved during Chinese, English and French language changes'});
 add('preparation-batch','/preparation/work-plans/new',BOTH,{screenshot:true,roles:['export_supervisor','production_operator'],state:'batch draft entry'});
 add('cu-work-plan-detail','/preparation/work-plans/:id',[CU],{example:'cuApprovedWork',screenshot:true,state:'approved with approval history, cancellation before work starts, and preparation month change requests'});
 add('co-work-plan-detail','/preparation/work-plans/:id',[CO],{example:'coApprovedWork',screenshot:true,state:'approved with approval history, cancellation before work starts, and preparation month change requests'});
 add('cu-preparation-from-plan','/preparation/new',[CU],{query:'?preparation_plan=:id',example:'cuApprovedWork',screenshot:true,state:'approved plan'});
 add('co-preparation-from-plan','/receipts/new',[CO],{query:'?preparation_plan=:id',example:'coApprovedWork',screenshot:true,state:'approved plan'});
 add('cu-lot','/preparation/:id',[CU],{example:'cuLot',screenshot:true,state:'preparation detail, stacked sample badge, localized work history, clean filing copy, returned batch weight correction and reselection after stock issue reversal, localized whole-batch reversal',roles:['site_supervisor','logistics_manager','logistics_field_operator']});
 add('co-preparation-alias','/preparation/:id',[CO],{example:'coPrep'});
 add('co-work-alias','/preparation/:id/work',[CO],{example:'coPrepEditable'});
 add('cu-sampling','/preparation/history-sampling',[CU],{state:'retired permission'});
 add('cu-sampling-detail','/preparation/history-sampling/:id',[CU],{example:'cuSample',state:'retired permission'});
 add('cu-weighings','/outbounds/weighings',[CU],{state:'retired permission'});
 add('cu-weigh-new','/outbounds/weighings/new',[CU]);
 add('cu-weigh','/outbounds/weighings/:id',[CU],{example:'cuWeigh',state:'retired permission'});
 add('arrivals','/loading-plans',BOTH,{screenshot:true,roles:['logistics_field_operator','logistics_manager'],state:'plate search, all shipment months, scoped historical arrivals and copper plan creation after rejection'});
 add('cu-arrivals-posted','/loading-plans',[CU],{query:'?shipment_month=&status=OUTBOUND',state:'posted arrival state and loading plan link across shipment months'});
 for(const [product,key,example] of [[CU,'cu-arrival','cuArrivalPending'],[CO,'co-arrival','coArrival']]){
  add(key,'/loading-plans',[product],{example,state:'waiting-arrival'});
  const entry=cases.at(-1);
  entry.url='/loading-plans?'+new URLSearchParams({vehicle_id:ids[example]||missingId});
 }
 add('loading-search','/loading-plans/query',BOTH,{screenshot:true,state:'single-row plate filter with full invoice and packing list numbers'});
 add('loading-new','/loading-plans/new',BOTH,{state:'completed preparation, verified vehicle and required scoped export license'});
 add('cu-plan-group','/loading-plans/:id',[CU],{example:'cuPlanGroup'});
 add('cu-plan-group-edit','/loading-plans/:id/edit',[CU],{example:'cuPlanGroup'});
 add('cu-plan-group-cancel','/loading-plans/:id/cancel',[CU],{example:'cuPlanGroup'});
 add('cu-plan-order-new','/loading-plans/:id/orders/new',[CU],{example:'cuPlanGroup'});
 add('cu-loading-plan','/loading-plans/orders/:id',[CU],{example:'cuPlanDoc',screenshot:true,state:'linked shipment month, current loading progress, approved transport corrections and A4 plan archive'});
 add('cu-loading-plan-edit','/loading-plans/orders/:id/edit',[CU],{example:'cuPlanDocEditable'});
 add('cu-loading-plan-cancel','/loading-plans/orders/:id/cancel',[CU],{example:'cuPlanDoc'});
 add('co-loading-plan','/loading-plans/orders/:id',[CO],{example:'coPlanDoc',state:'loading plan details with approved transport corrections, cancellation, history and A4 archive',screenshot:true});
 add('co-loading-edit','/loading-plans/:id/edit',[CO],{example:'coDraftPlan',state:'draft'});
 add('co-loading-execution','/loading-plans/execution/:id',[CO],{example:'coLoad'});
 add('outbounds','/outbounds',BOTH,{screenshot:true,roles:['logistics_manager','production_manager'],state:'separate pending matching count, retained posted count, logistics review and final stock issue approval'});
 add('outbound-vehicles','/outbounds',BOTH,{query:'?view=departures',screenshot:true,roles:['sales_operator','sales_manager'],state:'BP number above each lot, BP search and single-row desktop filters, dated tractor permit and archived Excel'});
 add('customs-entry','/customs',BOTH,{state:'default to commercial invoice and packing list'});
 add('customs','/customs/bp',BOTH,{screenshot:true,roles:['production_operator'],state:'pending lots, default BP template with issuer details and scoped template controls'});
 add('customs-clearance-files','/customs/clearance-files',[CU],{state:'BP date and progress entry with group totals and direct page navigation'});
 add('customs-release-files','/customs/release-files',[CU],{state:'direct pagination for ready lots and archive with BP numbers and landscape print'});
 add('customs-bp-archive','/customs/bp',BOTH,{query:'?view=documents',state:'issued BP numbers, archived output, stock issue and approved transport synchronization'});
 add('customs-bp-filtered','/customs/bp',BOTH,{query:'?document_no=UIUX-NO-MATCH',state:'archive number filter with no match'});
 add('customs-packing','/customs/packing-list',BOTH,{screenshot:true,state:'customs document preview, authorized generation and original copper packing number following verified reload'});
 add('customs-packing-empty','/customs/packing-list',BOTH,{query:'?search=UIUX-NO-PACKING-MATCH',state:'empty filtered packing workspace'});
 add('templates','/customs/templates',BOTH);
 add('templates-former-entry','/outbounds/templates',BOTH,{state:'redirected'});
 add('weight-settings','/outbounds/weight-settings',BOTH);
 add('cu-loads','/outbounds/loads',[CU]);
 add('cu-load-new','/outbounds/loads/new',[CU]);
 add('cu-load-detail','/outbounds/loads/:id',[CU],{example:'cuLoad',screenshot:true,state:'delegated copper logistics review, posted stock issue with vehicle and driver correction, controlled physical return and A4 vehicle archive, product label action after logistics approval'});
 add('cu-load-matching','/outbounds/loads/:id/matching',[CU],{example:'cuLoadPending',state:'pending'});
 add('cu-outbound-detail','/outbounds/:id',[CU],{example:'cuOutbound',state:'stock issue detail and A4 archive'});
 add('co-outbound-detail','/outbounds/:id',[CO],{example:'coLoad',screenshot:true,state:'posted stock issue, date and transport corrections, and archived paged approvals'});
 add('cu-corrections','/outbounds/corrections',[CU]);
 add('cu-correction-detail','/outbounds/corrections/:id',[CU],{example:'cuCorrection',state:'authorized load cancellation and retained correction history'});
 add('cu-prepared-return','/outbounds/corrections/:id',[CU],{example:'cuPreparedReturn',state:'recorded approval and verified return to the original prepared slot'});
 add('cu-packing-legacy','/outbounds/packing-list/:id',[CU],{example:'cuLoad'});
 add('cu-packing-detail-legacy','/outbounds/:id/packing-list',[CU],{example:'cuLoad'});
 add('co-packing-detail-legacy','/outbounds/:id/packing-list',[CO],{example:'coLoad'});
 add('co-packing','/customs/packing-list/:id',[CO],{example:'coLoad',screenshot:true,state:'cobalt document details, preview and archive history'});
 add('shipping','/export-shipments',BOTH,{screenshot:true});
 add('cu-invoice','/export-shipments/:id',[CU],{example:'cuLoad',screenshot:true,state:'copper document details, preview and archive history'});
 add('metal','/cobalt-metal',[CO],{screenshot:true,state:'scoped cobalt metal access and separate entry permission',roles:['logistics_office_operator','logistics_manager','production_manager']});
 add('metal-outbound','/cobalt-metal',[CO],{query:'?view=outbound',screenshot:true,state:'confirmed and pending, full filtered count and quantities'});
 add('metal-confirmations','/cobalt-metal',[CO],{query:'?view=outbound&status=PENDING_ARECOMS',screenshot:true,state:'pending online and historical outbounds',roles:['logistics_office_operator']});
 add('metal-entry','/cobalt-metal',[CO],{example:'coHistoryMetal',query:'?view=outbound&detail=:id',state:'scoped ARECOMS entry and return to the queue',roles:['logistics_office_operator']});
 add('co-historical-metal','/stock-outbound/historical/:id',[CO],{example:'coHistoryMetal',state:'historical ARECOMS direct save, updated totals and preserved revisions'});
 add('historical-movements','/workbench/historical-movements',BOTH,{screenshot:true,roles:['production_operator'],state:'archive filters, packing list alias conflicts and error references'});
 add('historical-former-entry','/historical-movements',BOTH,{state:'redirected'});
 add('historical-former-record','/historical-movements/:id',[CU],{example:'cuHistorical',state:'redirected'});
 add('cu-historical-record','/workbench/historical-movements/:id',[CU],{example:'cuHistorical',state:'imported',query:'?product=CU_CATHODE'});
 add('co-historical-record','/workbench/historical-movements/:id',[CO],{example:'coHistorical',state:'imported',query:'?product=CO_HYDROXIDE'});
 for(const area of ['receipts','loading-plans','outbounds','stock-outbound'])
  add('historical-'+area,'/'+area+'/historical',BOTH,{state:'imported list'});
 add('cu-historical-stock','/inventory/historical/:id',[CU],{example:'cuHistoryUnit',state:'historical outbound'});
 add('co-historical-stock','/inventory/historical/:id',[CO],{example:'coHistoryBatch',state:'historical outbound'});
 add('cu-historical-receipt','/receipts/historical/:id',[CU],{example:'cuHistoryReceipt',state:'historical posted receipt and original details in A4 archive'});
 add('co-historical-plan','/loading-plans/historical/:id',[CO],{example:'coHistoryPlan',state:'historical plan'});
 add('stocktakes','/stocktaking',BOTH,{screenshot:true,roles:['site_supervisor','production_manager']});
 add('stocktake-new','/stocktaking/new',BOTH);
 add('cu-stocktake','/stocktaking/:id',[CU],{example:'cuCount'});
 add('co-stocktake','/stocktaking/:id',[CO],{example:'coCount'});
 add('adjustment','/stocktaking/adjustments/:id',[CU],{example:'cuAdjustment'});
 for(const [key,query] of [['reports',''],['reports-outbound','?section=outbound&view=shipping'],['reports-inventory','?section=inventory'],['reports-monthly','?section=outbound&view=trend']]){
  add(key,'/reports',BOTH,{query,screenshot:key==='reports',roles:key==='reports'?['logistics_manager']:[]});
 }
 for(const kind of ['shipping','movement','balance','stocktake','sales'])
  add('report-center-'+kind,'/reports',BOTH,{query:'?kind='+kind,state:kind});
 add('report-center-copper-export-ledger','/reports',[CU],{query:'?kind=copper-export-ledger',state:'copper export ledger filters, bilingual columns and five-sheet export'});
 add('report-center-preparation-transfer','/reports',[CU],{query:'?kind=movement&kind_filter=PREPARATION_TRANSFER',state:'preparation transfer filter'});
 add('report-center-historical-shipping','/reports',BOTH,{query:'?kind=shipping&tab=detail&source=HISTORICAL',state:'historical documents in shipping detail'});
 add('report-center-historical-movement','/reports',BOTH,{query:'?kind=movement&tab=detail&source=HISTORICAL',state:'historical document numbers in movement detail'});
 add('workbench','/workbench',BOTH);
 add('accounts','/workbench/accounts',BOTH,{screenshot:true});
 add('permissions','/workbench/permissions',BOTH,{screenshot:true,roles:['limited_role_manager','production_operator'],state:'business permissions include copper bundle number review and stock issue and transport corrections'});
 add('diagnostics','/workbench/diagnostics',BOTH);
 add('report-mail','/workbench/report-mail',BOTH,{screenshot:true,roles:['production_operator'],state:'administrator plan and SMTP tabs, authentication and IP relay modes, registered recipients and next planned delivery'});
 add('former-design-entry','/workbench/design',BOTH);
 add('audit','/audit',BOTH,{screenshot:true,roles:['production_operator']});
 return cases;
}

const exceptionScenarios=[
 ['startup','/','missing boot resource'],
 ['unavailable','/','HTTP 503 during session restore'],
 ['offline','/offline.html','cached entry without access to WMS'],
 ['expired','/','expired session can return to sign-in'],
 ['replaced','/','replaced session can return to sign-in'],
 ['forbidden','/workbench/permissions','return to an authorized route'],
 ['notFound','/loading-plans/missing-document','return to vehicle arrivals'],
 ['server','/inventory','HTTP 500 and real reference'],
 ['timeout','/inventory','retry existing filters or focus the filter'],
 ['conflict','/loading-plans','latest record with form values retained'],
 ['unknown','/loading-plans','read-only operation status before resubmitting'],
 ['validation','/loading-plans','required fields complete before arrival confirmation']
];

module.exports={CU,CO,BOTH,examples,pages,missingId,exceptionScenarios};
