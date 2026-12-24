'use strict';

const D=require('./report-center-data.cjs');
const C=require('./control-common.cjs');
const T=require('../dist/tonnes.js');
const {DownloadNames}=require('../dist/business-time.js');
const licenses=require('./export-licenses.cjs');
const {steps:clearanceSteps}=require('./copper-clearance-operations.cjs');
const Excel=require('exceljs');

const product='CU_CATHODE',kind='copper-export-ledger';
const title=['阴极铜出口总台账','Copper Cathode Export General Table'];
const bilingualTitle=title.join(' / ');
const missing=['待补录','Pending entry'];
const key=value=>String(value??'').trim().toUpperCase();
const matches=(value,term)=>!term||key(value).includes(key(term));
const date=value=>value==null?null:D.day(value);
const unique=values=>[...new Set(values.filter(Boolean))];
const empty=value=>value==null||value==='';
const allWeight=(rows,name)=>D.total(rows,name);
const column=(name,zh,en,type='text')=>({key:name,label:zh,en,type});

const main=[
 column('serial','序号','No.','number'),column('arrival','到厂日期','Arrive Date','date'),
 column('loadDate','装车日期','Loaded Date','date'),column('ready','清关文件备妥日期','Ready Date','date'),
 column('bp','BP号','BP'),column('lot','批次号','Musonoi Truck Lot No.'),
 column('month','合同月份','Contractual Month'),column('invoice','商业发票号','Commercial Invoice No.'),
 column('license','出口许可证号','Export License No.'),
 column('customer','客户','Buyer'),column('transporter','运输商','Transporter'),
 column('driver','司机','Driver Name'),column('passport','司机护照号','Driver Passport No.'),
 column('vehicle','车牌号','Truck No.'),column('trailerOne','挂车1','Tailer 1'),column('trailerTwo','挂车2','Tailer 2'),
 column('container','集装箱号','Container No.'),column('unitPrice','周价','Weekly Price','price'),
 column('freight','运费','Freight Fee','money'),column('goods','FCA货值','FCA Value($)','money'),
 column('amount','商业发票总值','Total Value','money'),column('qty','捆数','Bundle Qty','number'),
 column('sheets','片数','Sheets Qty','number'),column('net','净重（MT）','Net Weight (MT)','weight'),
 column('gross','毛重（MT）','Gross Weight (MT)','weight'),column('capacity','车辆载重（MT）','Weight Limits(MT)','weight'),
 column('road','道路货运清单','Road Manifest'),column('cvee','CVEE 单证','CVEE'),column('agency','清关代理','Agency'),
 column('exportLab','出口实验室','Lab'),
 column('settlementLab','结算实验室','Lab'),column('certificate','证书号','Certificate No.'),
 column('provisional','暂定发票号','Provisional Invoice number'),column('provisionalPrice','暂定单价','Unit Price (M-1)','money'),
 column('provisionalAmount','暂定金额','Total Amount of Provisional Invoice','money'),column('payment','付款日期','Payment Date','date'),
 column('finalInvoice','最终发票/贷项号','Final Invoice Number/Credit Note Number'),
 column('finalPrice','最终单价','Unit Price (M+1)','money'),column('finalAmount','最终金额','Amount of Final Invoice/Credit Note','money'),
 column('finalPayment','最终付款日期','Payment Date','date'),column('settlement','结算总额','Total Amount','money')
];
const screenKeys=['date','arrival','loadDate','ready','bp','lot','month','customer','invoice','license','vehicle','qty','net','gross','unitPrice','freight','goods','amount','capacity','container','agency','exit'];
const screen=[...main,column('date','正式出库日期','Stock Issue Date','date'),column('exit','实际出厂日期','Actual Gate Exit','date')];
const licenseCols=[
 ['serial','序号','No.','number'],['submission','提交编号','Sub. No.'],['applied_on','申请日期','Apply Date','date'],
 ['proforma_no','形式发票号','Proforma Invoice No.'],['buyer','买方','Buyer'],['contract_no','合同号','Contract Number'],
 ['quantity','许可证核准重量','Weight In the License','weight'],['clearing_agent','清关代理','Clearance Agency'],
 ['issuing_bank','签发银行','Issuing Bank'],['license_no','出口许可证号','Export License No.'],['unit_price','单价','Unit Price','money'],
 ['amount','FOB 金额','FOB Value ($)','money'],['destination','目的地','Destination'],['valid_from','生效日期','Validation Date','date'],
 ['extension1','首次延期日期','First Extension Date','date'],['extension2','第二次延期日期','Second Extension Date','date'],
 ['effective_until','到期日期','Expiry Date','date'],['used','已使用净重','Weight Already Used (Net)','weight'],
 ['utilization','使用率（%）','Utilization (%)','decimal'],['remaining','余额（MT）','Balance (MT)','weight'],
 ['status','许可证状态','License Status'],['closed_on','关证日期','Close Date','date'],
 ['reserved','有效预占（MT）','Active Reserved (MT)','weight'],['available','可分配（MT）','Available (MT)','weight'],
 ['extraExtensions','后续延期日期','Additional Extension Dates']
].map(args=>column(...args));
const allocationCols=[
 ['lot','批次号','Musonoi Truck Lot No.'],['month','合同月份','Contractual Month'],['customer','买方','Buyer'],
 ['sampled','取样','Sampling'],['stored','备货完成','Storage']
].map(args=>column(...args));
const bpCols=[
 ['bp','BP号','BP No.'],['agency','清关代理','Agency'],['customer','买方','Buyer'],['trips','车次','Truck Qty','number'],
 ['loadDate','装车日期','Loaded Date','date'],['declared','申报发送日期','Declaration Sent Date','date'],
 ['labDate','实验室证书接收日期','Lab Certificate Date','date'],
 ['loaded','装车情况','Loaded'],['printed','BP 申报','BP Declaration'],['cgw','CGW 证书','CGW Certificate'],
 ['royalty','资源税申报','Royalty Tax Declaration'],['gu','GU 单证','GU'],['ex1','EX1 单证','EX1'],
 ['lg','LG/BAE/BS 单证','LG/BAE/BS'],['eSeal','电子铅封','E-Seal'],
 ['ready','清关文件备妥日期','Clearance Documents Ready Date','date'],['exit','车辆出厂日期','Truck Departure Date','date'],
 ['received','电子铅封签收','E-Seal Receipt'],['buyerPeriod','买方清关时长（天）',"Buyer's Clearance Period (Day)",'number'],
 ['agencyPeriod','代理清关时长（工作日）',"Agency's Clearance Period (Working Day)",'number'],
 ['demurrage','滞期费','Demurrage Fee','money'],['agencyDemurrage','代理滞期费','Agency Demurrage Fee','money']
].map(args=>column(...args));

async function online(c,ids){
 if(!ids.length)return new Map();
 const {rows}=await c.query(`SELECT l.id,l.customer_id,a_customer.project_id,a.arrived_at,dispatch.capacity_tonnes::text capacity,
  nullif(btrim(a.container_no),'') container,
  bp.documents,gate.actual_exit_at,rev.snapshot,details.sheets,details.lots
 FROM loading_orders l
 JOIN copper_customers a_customer ON a_customer.id=l.customer_id
 LEFT JOIN loading_plan_matches match ON match.loading_id=l.id
 LEFT JOIN loading_plan_documents plan ON plan.id=match.document_id
 LEFT JOIN vehicle_arrivals a ON a.id=plan.arrival_id AND a.registration_phase='CONFIRMED'
 LEFT JOIN sales_dispatch_vehicles dispatch ON dispatch.id=a.dispatch_vehicle_id AND dispatch.cancelled_at IS NULL
 LEFT JOIN gate_permits permit ON permit.cu_loading_id=l.id AND permit.state='EXITED'
 LEFT JOIN gate_exits gate ON gate.permit_id=permit.id
 LEFT JOIN packing_list_documents packing ON packing.loading_id=l.id
 LEFT JOIN packing_list_revisions rev ON rev.loading_id=l.id AND rev.revision=packing.revision
 LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('number',coalesce(nullif(snapshot.value->>'number',''),d.document_no),
   'agency',nullif(btrim(snapshot.value->'header'->>'agency'),'')) ORDER BY d.document_no) documents
  FROM customs_bp_documents d
  LEFT JOIN LATERAL (SELECT r.snapshot FROM customs_bp_revisions r WHERE r.document_id=d.id ORDER BY revision DESC LIMIT 1) latest ON true
  CROSS JOIN LATERAL (SELECT coalesce(latest.snapshot,d.snapshot) value) snapshot
  WHERE d.product_code='CU_CATHODE' AND coalesce(d.current_source_ids,d.source_ids) @> ARRAY[l.id]
 ) bp ON true
 LEFT JOIN LATERAL (SELECT count(DISTINCT coalesce(r.allocation_id,l.allocation_id))::int lots,
  CASE WHEN count(*)=count(i.sheets_snapshot) THEN sum(i.sheets_snapshot)::int END sheets
  FROM loading_items i LEFT JOIN reservations r ON r.id=i.reservation_id
  WHERE i.loading_id=l.id AND NOT i.plan_removed) details ON true
 WHERE l.id=ANY($1::uuid[])`,[ids]);
 return new Map(rows.map(row=>[row.id,row]));
}

async function history(c,ids){
 if(!ids.length)return new Map();
 const {rows}=await c.query(`SELECT d.id,b.project_id,d.source_facts,weights.sheets,dispatch.capacity_tonnes::text capacity,arrival.arrived_at,
  nullif(btrim(arrival.container_no),'') container
 FROM historical_movement_documents d JOIN historical_backfills b ON b.source_id=d.id
 LEFT JOIN historical_sales_dispatch_links link ON link.source_id=d.id
 LEFT JOIN sales_dispatch_vehicles dispatch ON dispatch.id=link.cu_dispatch_id AND dispatch.cancelled_at IS NULL
 LEFT JOIN vehicle_arrivals arrival ON arrival.dispatch_vehicle_id=dispatch.id AND arrival.registration_phase='CONFIRMED'
 LEFT JOIN LATERAL (SELECT CASE WHEN count(*)=count(h.sheets_count) THEN sum(h.sheets_count)::int END sheets
  FROM historical_outbound_units h WHERE h.source_id=d.id) weights ON true
 WHERE d.product_code='CU_CATHODE' AND d.id=ANY($1::uuid[]) AND d.voided_at IS NULL`,[ids]);
 return new Map(rows.map(row=>[row.id,row]));
}

async function sourceInputs(c,projects,lots){
 if(!projects.length||!lots.length)return new Map();
 const {rows}=await c.query(`SELECT project_id,lot_no,invoice_no,ready_on::text,arrived_on::text,weekly_price::text,weight_limit::text,agency
  FROM copper_export_ready_dates
  WHERE project_id=ANY($1::uuid[]) AND lot_no=ANY($2::text[])`,[projects,lots]);
 return new Map(rows.map(row=>[JSON.stringify([row.project_id,row.lot_no,row.invoice_no]),row]));
}

const freightRate=50;
function invoicePrice(row,info){
 const price=info.snapshot?.commercial_invoice?.unit_price_usd;
 const printedInvoice=info.snapshot?.loading_plan?.invoice_no;
 return price&&printedInvoice&&key(printedInvoice)===key(row.invoice)?price:null;
}
function amounts(row,unitPrice){
 // Use the ledger's unrounded tonne values and calculate the total before formatting cents.
 const net=empty(row.net)?null:T.scaled(row.net,8);
 const gross=empty(row.gross)?null:T.scaled(row.gross,8);
 const price=empty(unitPrice)?null:T.scaled(unitPrice,8);
 const goods=net==null||price==null?null:net*price;
 const freight=gross==null?null:gross*BigInt(freightRate)*100000000n;
 return {unitPrice,goods:goods==null?null:T.fixed(goods,16),freight:freight==null?null:T.fixed(freight,16),
  amount:goods==null||freight==null?null:T.fixed(goods+freight,16)};
}

async function shipmentRows(c,req,q){
 const source=await D.shipping(c,req,{...q,contract_no:q.contract});
 const selected=source.filter(row=>['customer','lot','vehicle','invoice','license'].every(field=>matches(row[field],q[field])));
 const live=await online(c,unique(selected.filter(row=>row.source==='ONLINE').map(row=>row.trip)));
 const archived=await history(c,unique(selected.map(row=>row.sourceId)));
 const {rows:progress}=live.size?await c.query('SELECT loading_id,lot_key,dates,steps FROM copper_clearance_progress WHERE loading_id=ANY($1::uuid[])',
  [[...live.keys()]]):{rows:[]};
 const byLot=new Map(progress.map(row=>[JSON.stringify([row.loading_id,row.lot_key]),row]));
 const supplement=await sourceInputs(c,unique([...live.values(),...archived.values()].map(row=>row.project_id)),unique(selected.map(row=>key(row.lot))));
 return selected.map(row=>{
  const current=row.source==='ONLINE',info=(current?live.get(row.trip):archived.get(row.sourceId))||{};
  const proof=info.source_facts||{},project=info.project_id;
  const imported=supplement.get(JSON.stringify([project,key(row.lot),key(row.invoice)]))||{};
  const clearance=current?byLot.get(JSON.stringify([row.trip,key(row.lot)])):null;
  const dates=clearance?.dates||{};
  const bpDocuments=info.documents||[];
  const bp=unique(bpDocuments.map(item=>item.number)).join(' / ')||proof.bp_number||null;
  const agency=imported.agency||unique(bpDocuments.map(item=>item.agency)).join(' / ')||null;
  return {...row,project,bp,bpDocuments,agency,importedAgency:imported.agency,ready:Object.hasOwn(dates,'ready')?dates.ready:imported.ready_on,
   declared:dates.declared,labDate:dates.labDate,clearanceSteps:clearance?.steps||{},
   arrival:imported.arrived_on||date(info.arrived_at),container:info.container,
   capacity:imported.weight_limit??info.capacity,exit:date(info.actual_exit_at),
   sheets:!current||info.lots===1?info.sheets:null,...amounts(row,imported.weekly_price??invoicePrice(row,info))};
 }).filter(row=>matches(row.bp,q.bp));
}

async function preparation(c,req,q){
 const permissions=req.user.permissions;
 if(!['plan:read','allocation:write','preparation-plan:review'].some(code=>permissions.includes(code)))return {allocations:[],plans:[]};
 const {rows}=await c.query(`SELECT p.batch_no lot,p.shipment_month AS month,p.customer_id,cu.name customer,
  coalesce(a.workflow_state IN('PREPARED','PARTIAL','FULFILLED'),false) stored,
  CASE WHEN samples.required>0 THEN samples.complete=samples.required END sampled
 FROM preparation_plans p JOIN copper_customers cu ON cu.id=p.customer_id
 LEFT JOIN allocations a ON a.id=p.allocation_id
 LEFT JOIN LATERAL (SELECT count(*) FILTER(WHERE w.sample_required) required,
   count(*) FILTER(WHERE w.sample_required AND w.sample_stage IN('RETURNED','WEIGHED')) complete
  FROM lot_work_items w WHERE w.allocation_id=a.id) samples ON true
 WHERE p.product_code='CU_CATHODE' AND p.state='APPROVED' AND p.shipment_month BETWEEN $2 AND $3
  AND EXISTS(SELECT 1 FROM user_scopes u WHERE u.user_id=$1 AND u.project_id=p.project_id
   AND (u.customer_id IS NULL OR u.customer_id=p.customer_id) AND u.warehouse_id IS NULL)
 ORDER BY p.shipment_month,cu.name,p.batch_no`,[req.user.id,q.from.slice(0,7),q.to.slice(0,7)]);
 const plans=permissions.includes('plan:read')?(await c.query(`SELECT p.customer_id,cu.name customer,p.preparation_month AS month,sum(p.target_weight)::text planned
 FROM sales_plans p JOIN copper_customers cu ON cu.id=p.customer_id
 WHERE p.preparation_month BETWEEN $2 AND $3 AND ux10_sales_ready('CU_CATHODE',p.id)
  AND EXISTS(SELECT 1 FROM user_scopes u WHERE u.user_id=$1 AND u.project_id=p.project_id
   AND (u.customer_id IS NULL OR u.customer_id=p.customer_id) AND u.warehouse_id IS NULL)
 GROUP BY p.customer_id,cu.name,p.preparation_month`,[req.user.id,q.from.slice(0,7),q.to.slice(0,7)])).rows:[];
 return {allocations:rows.filter(row=>matches(row.customer,q.customer)&&matches(row.lot,q.lot)),
  plans:plans.filter(row=>matches(row.customer,q.customer))};
}

function tracking(rows){
 const groups=new Map();
 for(const row of rows)for(const bp of String(row.bp||'').split(' / ').filter(Boolean)){
  const groupKey=JSON.stringify([row.project,bp]);
  if(!groups.has(groupKey))groups.set(groupKey,{bp,rows:[]});
  groups.get(groupKey).rows.push(row);
 }
 const dates=(items,name,pick)=>items.every(row=>row[name])?items.map(row=>row[name]).sort().at(pick):null;
 return [...groups.values()].map(({bp,rows})=>({bp,agency:unique(rows.map(row=>row.importedAgency||row.bpDocuments.find(doc=>doc.number===bp)?.agency)).join(' / '),
  customer:unique(rows.map(row=>row.customer)).join(' / '),trips:rows.every(row=>row.trip)?unique(rows.map(row=>row.trip)).length:null,
  loadDate:dates(rows,'loadDate',0),declared:dates(rows,'declared',-1),labDate:dates(rows,'labDate',-1),
  ready:dates(rows,'ready',-1),exit:dates(rows,'exit',-1),
  ...Object.fromEntries(clearanceSteps.map(step=>{
   const completed=rows.filter(row=>step==='loaded'&&!Object.hasOwn(row.clearanceSteps,step)?!!row.loadDate:row.clearanceSteps[step]===true).length;
   return [step,completed===rows.length?'Yes':completed?completed+'/'+rows.length:null];
  }))}));
}

async function report(c,req,q,en,{forExport=false}={}){
 if(req.productCode!==product)throw C.error(403,'阴极铜出口总台账仅适用于阴极铜');
 const shipments=await shipmentRows(c,req,q);
 const {allocations,plans}=forExport?await preparation(c,req,q):{allocations:[],plans:[]};
 const book=forExport?await licenses.forCopperLedger(c,req,unique(shipments.map(row=>key(row.license)))):[];
 const rows=shipments.map((row,i)=>({...row,serial:i+1}));
 const columns=screenKeys.map(key=>screen.find(col=>col.key===key))
  .map(col=>({...col,zh:col.label,label:col.label+' / '+col.en}));
 const detail=rows.map(row=>{
  const output=Object.fromEntries(columns.map(({key})=>[key,row[key]]));
  return {...output,href:row.href,source:row.source,
   pending_fields:Object.fromEntries(columns.filter(({key})=>empty(row[key])).map(({key})=>[key,'PENDING_ENTRY']))};
 });
 const result={kind,title:bilingualTitle,product,from:q.from,to:q.to,summary:{columns:[],rows:[]},detail:{columns,rows:detail},
  metrics:[{label:en?'Lots':'明细批次',value:rows.length,type:'number'},
   {label:en?'Net (MT)':'净重（MT）',value:allWeight(rows,'net'),type:'weight'},
   {label:en?'Gross (MT)':'毛重（MT）',value:allWeight(rows,'gross'),type:'weight'}],
  labels:{},pendingLabels:{PENDING_ENTRY:missing[+en]},canExport:req.user.permissions.includes('inventory:export')};
 if(forExport)result.ledger={shipments:rows,allocations,plans,licenseBook:book.filter(row=>rows.some(s=>s.project===row.project_id&&key(s.license)===key(row.license_no))),
  bpTracking:tracking(rows),today:q.today,en};
 return result;
}

function sheet(book,name,columns,rows,pending,{headerRow=2,blank=[]}={}){
 const ws=book.addWorksheet(name,{views:[{state:'frozen',ySplit:headerRow}]});
 ws.columns=columns.map(({key,label,en})=>({key,width:Math.min(42,Math.max(14,label.length*2+2,en.length+3))}));
 ws.mergeCells(1,1,1,columns.length);
 const titleCell=ws.getCell('A1');
 titleCell.value=bilingualTitle;
 titleCell.font={bold:true,size:14,color:{argb:'FF256447'}};
 titleCell.alignment={vertical:'middle',horizontal:'left'};
 ws.getRow(1).height=26;
 const heading=ws.getRow(headerRow);
 heading.values=columns.map(({label,en})=>label+'\n'+en);
 heading.height=45;
 heading.eachCell(cell=>{
  cell.font={bold:true,color:{argb:'FFFFFFFF'}};
  cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF256447'}};
  cell.alignment={vertical:'middle',wrapText:true};
 });
 for(const item of rows){
  const row=ws.addRow(columns.map(({key:name,type})=>{
   const value=item[name];
   if(empty(value))return blank.includes(name)?null:pending;
   if(type==='date')return new Date(date(value)+'T00:00:00Z');
   return ['number','weight','price','money','decimal'].includes(type)?Number(value):value;
  }));
  columns.forEach(({type},i)=>{
   const cell=row.getCell(i+1);
   if(type==='date'&&cell.value instanceof Date)cell.numFmt='dd/mm/yyyy';
   if(type==='weight')cell.numFmt='#,##0.0000';
   if(type==='price')cell.numFmt='#,##0.00######';
   if(type==='money'||type==='decimal')cell.numFmt='#,##0.00';
  });
 }
 if(columns.length)ws.autoFilter={from:{row:headerRow,column:1},to:{row:headerRow,column:columns.length}};
 return ws;
}

function monthColumns(from,to){
 const months=[];
 const cursor=new Date(from.slice(0,7)+'-01T00:00:00Z');
 while(cursor.toISOString().slice(0,7)<=to.slice(0,7)){
  months.push(cursor.toISOString().slice(0,7));
  cursor.setUTCMonth(cursor.getUTCMonth()+1);
 }
 return months;
}

function lotSummary(allocations,plans,months){
 const customers=new Map();
 for(const row of [...allocations,...plans])customers.set(row.customer_id,row.customer);
 const stats=[['Plan','MT','planned'],['Plan','Lots','lots'],['Sampled','Lots','sampled'],['Storage','Lots','stored']];
 const display=[...customers].sort((a,b)=>a[1].localeCompare(b[1]));
 const values=(ids,customer)=>stats.map(([stat,unit,name])=>{
  const result={customer,stat,unit};
  for(const month of months){
   const a=allocations.filter(row=>ids.includes(row.customer_id)&&row.month===month);
   const p=plans.filter(row=>ids.includes(row.customer_id)&&row.month===month);
   result[month]=name==='planned'?allWeight(p,'planned'):name==='lots'?a.length:a.filter(row=>row[name]===true).length;
  }
  for(const year of unique(months.map(month=>month.slice(0,4)))){
   const values=months.filter(month=>month.startsWith(year)).map(month=>({value:result[month]}));
   result[year]=allWeight(values,'value');
  }
  return result;
 });
 return [...display.flatMap(([id,customer])=>values([id],customer)),...values(display.map(([id])=>id),'Total')];
}

async function workbook(data){
 const {shipments,allocations,plans,licenseBook,bpTracking,today,en}=data.ledger,pending=missing[+en];
 const book=new Excel.Workbook();
 const licenses=licenseBook.map((row,i)=>({...row,serial:i+1,extension1:row.extension_dates[0],extension2:row.extension_dates[1],
  extraExtensions:row.extension_dates.slice(2).join(', ')||null}));
 sheet(book,'Export License',licenseCols,licenses,pending);
 const months=monthColumns(data.from,data.to),calendar=[];
 for(const [i,month] of months.entries()){
  const year=month.slice(0,4);
  calendar.push(column(month,year+'年'+Number(month.slice(5))+'月',month,'decimal'));
  if(!months[i+1]?.startsWith(year))calendar.push(column(year,year+'年合计',year+' Total','decimal'));
 }
 sheet(book,'Lot Preparation',[column('customer','客户','Client'),column('stat','指标','Metric'),column('unit','单位','Unit'),...calendar],lotSummary(allocations,plans,months),pending,{blank:['stat','unit']});
 const yesNo=value=>value==null?null:value?'Yes':'No';
 sheet(book,'Allocation',allocationCols,allocations.map(row=>({...row,sampled:yesNo(row.sampled),stored:yesNo(row.stored)})),pending);
 const ws=sheet(book,'Copper General table',[...main, ...screen.slice(main.length),
  column('packing','装箱单号','Packing List No.'),column('source','来源','Source')],shipments,pending,
  {headerRow:3});
 const position=key=>main.findIndex(col=>col.key===key)+1;
 const sections=[['serial','capacity','装车 / Loading'],['road','cvee','CVEE 与道路货运清单 / CVEE & Road Manifest'],
  ['agency','exportLab','清关代理与出口实验室 / Agency & Export Lab'],
  ['settlementLab','certificate','结算实验室 / Settlement Lab Stage'],
  ['provisional','settlement','收款 / Receiving Payments']];
 for(const [from,to,label] of sections){
  ws.mergeCells(2,position(from),2,position(to));
  const cell=ws.getCell(2,position(from));
  cell.value=label;cell.font={bold:true};
 }
 for(const [index,record] of shipments.entries()){
  const row=ws.getRow(index+4);
  const cell=key=>row.getCell(position(key));
  const references=keys=>keys.map(key=>cell(key).address);
  const formula=(field,inputs,expression)=>{
   const refs=references(inputs);
   const [left,right]=refs;
   const pendingText=pending.replaceAll('"','""');
   cell(field).value={formula:'IF(COUNT('+refs.join(',')+')='+refs.length+','+expression(left,right)+',"'+pendingText+'")',
    result:empty(record[field])?pending:Number(record[field])};
  };
  formula('freight',['gross'],gross=>gross+'*'+freightRate);
  formula('goods',['net','unitPrice'],(net,price)=>net+'*'+price);
  formula('amount',['goods','freight'],(goods,freight)=>goods+'+'+freight);
 }
 const bpSheet=sheet(book,'BP Tracking',bpCols,bpTracking,pending);
 require('./copper-export-bp-periods.cjs').write(bpSheet,bpCols,bpTracking,today||data.to,pending);
 return Buffer.from(await book.xlsx.writeBuffer());
}

module.exports={kind,title,report,workbook,shipmentRows,amounts,download:()=>DownloadNames.disposition('Copper Cathode Export General Table.xlsx')};
