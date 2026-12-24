'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {register}=require('../../server/customs-bp.cjs');

for(const [productCode,base] of [['CU_CATHODE','/api/v1/customs/bp'],['CO_HYDROXIDE','/api/v1/cobalt/customs/bp']]){
 test(productCode+' rejects separate customer IDs at BP selection, print preview and save',async()=>{
  const paths=new Map(),app={get(){},patch(){},route(){},post(url,opts,run){paths.set(url,run);}};
  const ids=[randomUUID(),randomUUID()].sort(),customers=[randomUUID(),randomUUID()],audit=[];
  // Identical rendered names do not make these two source customers interchangeable.
  const project_id=randomUUID();
  const rows=ids.map((id,i)=>({id,code:'LOAD-'+i,project_id,customer_id:customers[i],customer:'Synthetic Customer',
   batch:'LOT-'+i,batch_nos:['LOT-'+i],loading_date:'2026-07-0'+(i+1),truck:'TRUCK-'+i,quantity:1,net_mt:'1.1',gross_mt:'1.2'}));
  const pool={connect:async()=>({release(){},async query(sql){
   audit.push(sql);
   if(sql.includes('eligible WHERE id=ANY'))return {rows};
   if(sql.includes('FROM customs_bp_templates'))return {rows:[]};
   if(sql.includes('FROM customs_bp_agencies'))return {rows:[]};
   if(sql.includes('last_number FROM customs_bp_counters'))return {rows:[{last_number:0,max_issued:'0'}]};
   if(/^(BEGIN|COMMIT|ROLLBACK|SELECT (v24_revision|pg_advisory_xact_lock|customs_bp_lock_cu)|SELECT \* FROM idempotency_requests)/.test(sql))return {rows:[]};
   throw Error('Unexpected query in customer guard test');
  }})};
  register({app,pool,permitted:()=>()=>{},csrf:()=>{}});
  const user={id:randomUUID()};
  for(const suffix of ['/preview','/print/preview','']){
   const url=base+suffix;
   await assert.rejects(paths.get(url)({url,user,productCode,method:'POST',headers:{'idempotency-key':randomUUID()},body:{ids}}),
    {message:'BP_CUSTOMER_MISMATCH',statusCode:409});
  }
  assert.equal(audit.filter(sql=>sql==='ROLLBACK').length,3);
  rows[1].customer_id=customers[0];
  const draft=await paths.get(base+'/preview')({user,productCode,body:{ids}});
  assert.equal(draft.header.customer,'Synthetic Customer');
  assert.equal(draft.header.loading_date,'2026-07-02');
  assert.equal(draft.header.destination,'CHINA');
  assert.deepEqual(draft.rows.map(row=>row.id),ids);

  rows[0].claimed=true;
  await assert.rejects(paths.get(base+'/preview')({user,productCode,body:{ids}}),{message:'BP_BATCH_LOCKED',statusCode:409});
 });
}

test('BP print and Excel total the individually rounded batch weights',async()=>{
 const BP=require('../../server/customs-bp.cjs'),Print=require('../../server/customs-bp-print.cjs');
 const Excel=require('exceljs'),Export=require('../../server/customs-bp-excel.cjs');
 const rows=[
  {batch:'LOT-1',quantity:'15',net_mt:'30.5425',gross_mt:'31.00049'},
  {batch:'LOT-2',quantity:'16',net_mt:'30.5325',gross_mt:'31.00049'}
 ];
 const total=BP.totals(rows,true);
 assert.deepEqual(total,{quantity:31,net_mt:'61.075000',gross_mt:'62.000980'});
 const snapshot={number:'001/2026/CU',header:{loading_date:'2026-12-19',signature_date:'2026-12-19'},rows,total};
 const before=structuredClone(snapshot);
 const html=Print.html(snapshot);
 const displayed=[...html.matchAll(/<tr class="bp-(?:vehicle|total)">(.*?)<\/tr>/g)]
  .map(([,row])=>[...row.matchAll(/<td><span class="bp-line">([^<]*)<\/span><\/td>/g)].slice(-3).map(([,value])=>value));
 assert.deepEqual(displayed,[['15','30.543','31.000'],['16','30.533','31.000'],['31','61.076','62.000']]);
 const book=new Excel.Workbook();
 await book.xlsx.load(await Export.workbook(snapshot));
 const sheet=book.worksheets[0],columns=[];
 sheet.getRow(15).eachCell(cell=>{
  if(cell.type!==Excel.ValueType.Merge&&['PACKAGE N°','Net Weight (MT)','Gross Weight (MT)'].includes(cell.value))columns.push(cell.col);
 });
 assert.deepEqual([16,17,18].map(row=>columns.map(column=>sheet.getCell(row,column).value)),
  [[15,30.543,31],[16,30.533,31],[31,61.076,62]]);
 assert.deepEqual(snapshot,before);
});
