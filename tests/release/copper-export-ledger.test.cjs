'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Excel=require('exceljs');
const {extract,readyDate}=require('../../server/import-copper-ready-dates.cjs');

test('Ready Date import requires the source columns, exact lot and invoice, and an unambiguous date',async()=>{
 const workbook=new Excel.Workbook(),sheet=workbook.addWorksheet('Copper General table');
 for(const [cell,label] of [['D2','Ready Date'],['F2','Musonoi Truck Lot No.'],['H2','Commercial Invoice No.'],['B2','Arrive Date'],
  ['S2','Weekly Price'],['AA2','Weight Limits(MT)'],['AD2','Agency']])sheet.getCell(cell).value=label;
 for(const [row,lot,invoice,date] of [
  [3,'rmm-cu-2026-21','inv-21',new Date('2026-11-05T00:00:00Z')],
  [4,'RMM-CU-2026-21','INV-21','05/11/2026'],
  [5,'RMM-CU-2026-22','INV-22','2026-11-06'],
  [6,'RMM-CU-2026-22','INV-22','2026-11-07'],
  [7,'RMM-CU-2026-23','INV-23',null],
  [8,'RMM-CU-2026-24','INV-24',new Date('1900-01-01T00:00:00Z')],
  [9,'RMM-CU-2026-25','N/A','2026-11-06'],
  [10,'RMM-CO-2026-002','INV-26','2026-11-06']
 ]){
  sheet.getCell('D'+row).value=date;
  sheet.getCell('F'+row).value=lot;
  sheet.getCell('H'+row).value=invoice;
 }
 sheet.getCell('B3').value='03/11/2026';
 sheet.getCell('S3').value={formula:'10000+20.5',result:10020.5};
 sheet.getCell('AA3').value=32.5;
 sheet.getCell('AD3').value='Clearance Agency A';
 const data=await extract(Buffer.from(await workbook.xlsx.writeBuffer()));
 assert.deepEqual(data.records,[{lot_no:'RMM-CU-2026-21',invoice_no:'INV-21',ready_on:'2026-11-05',source_row:3,
  arrived_on:'2026-11-03',weekly_price:'10020.50000000',weight_limit:'32.5000',agency:'Clearance Agency A',
  source_rows:{ready_on:3,arrived_on:3,weekly_price:3,weight_limit:3,agency:3}}]);
 assert.deepEqual([data.conflicting,data.missingDate,data.invalidDate,data.missingInvoice],[1,1,1,1]);
 assert.equal(readyDate('31/11/2026'),null);
 sheet.getCell('D2').value='Different column';
 await assert.rejects(extract(Buffer.from(await workbook.xlsx.writeBuffer())),/Expected the Ready Date/);
});

test('Every export ledger worksheet has bilingual column headers',async()=>{
 const {workbook}=require('../../server/copper-export-ledger.cjs');
 const file=await workbook({from:'2025-12-01',to:'2026-01-31',
  ledger:{shipments:[],allocations:[],plans:[],licenseBook:[],bpTracking:[],en:true}});
 const book=new Excel.Workbook();
 await book.xlsx.load(file);
 const names=['Export License','Lot Preparation','Allocation','Copper General table','BP Tracking'];
 assert.deepEqual(book.worksheets.map(sheet=>sheet.name),names);
 for(const sheet of book.worksheets){
  const heading=sheet.getRow(sheet.name==='Copper General table'?3:2);
  assert.equal(heading.cellCount,sheet.columnCount);
  for(let i=1;i<=sheet.columnCount;i++){
   const value=String(heading.getCell(i).value??'');
   assert.match(value,/^[^\n]*\p{Script=Han}[^\n]*\n[^\n]*[A-Za-z0-9][^\n]*$/u,sheet.name+' '+i);
  }
 }
 assert.equal(book.getWorksheet('Copper General table').getCell('B3').value,'到厂日期'+String.fromCharCode(10)+'Arrive Date');
 assert.equal(book.getWorksheet('Lot Preparation').getCell('D2').value,'2025年12月'+String.fromCharCode(10)+'2025-12');
});

test('BP Tracking uses shared readiness and starts agency working days at the lab certificate',async()=>{
 const {workbook}=require('../../server/copper-export-ledger.cjs');
 const {calculate}=require('../../server/copper-export-bp-periods.cjs');
 const finished={bp:'BP-TEST',loadDate:'2026-12-01',declared:'2026-12-02',labDate:'2026-12-04',ready:'2026-12-22',trips:2};
 const open={bp:'BP-OPEN',loadDate:'2026-12-20',labDate:null,ready:null,trips:1};
 assert.deepEqual(calculate(finished,'2026-12-25'),{buyerPeriod:22,agencyPeriod:13,demurrage:5000,agencyDemurrage:3500});
 assert.deepEqual(calculate(open,'2026-12-25'),{buyerPeriod:6,agencyPeriod:null,demurrage:0,agencyDemurrage:null});
 assert.equal(calculate({labDate:'2026-12-24',ready:'2026-12-28'},'2026-12-31').agencyPeriod,2);
 assert.equal(calculate({labDate:'2027-01-04',ready:'2027-01-08'},'2027-01-08').agencyPeriod,null);
 const bytes=await workbook({from:'2026-12-01',to:'2026-12-31',
  ledger:{shipments:[],allocations:[],plans:[],licenseBook:[],bpTracking:[finished,open],today:'2026-12-25',en:false}});
 const excel=new Excel.Workbook();
 await excel.xlsx.load(bytes);
 const main=excel.getWorksheet('Copper General table');
 assert(!main.getRow(3).values.some(v=>/Tax Stage|Tax Base|Monthly Price|Compensation Fund/.test(v)));
 const sheet=excel.getWorksheet('BP Tracking'),head=sheet.getRow(2).values;
 assert(!head.includes('批次号\nLot No.'));
 const declared=head.indexOf('申报发送日期\nDeclaration Sent Date');
 assert.equal(head[declared+1],'实验室证书接收日期\nLab Certificate Date');
 assert(head.includes('清关文件备妥日期\nClearance Documents Ready Date'));
 const byTitle=(keyword,row)=>sheet.getRow(row).getCell(head.findIndex(label=>label?.includes(keyword)));
 assert.match(byTitle("Agency's Clearance Period",3).formula,/NETWORKDAYS\(G3,P3,/);
 assert.equal(byTitle("Agency's Clearance Period",3).result,13);
 assert.equal(byTitle('Agency Demurrage Fee',3).result,3500);
 assert.equal(byTitle('Agency Demurrage Fee',4).result,'待补录');
});

test('clearance card accumulates from the earliest actual loading and stops at the last ready date',()=>{
 const {workspaceTiming}=require('../../server/copper-export-bp-periods.cjs');
 const lot=(loaded_on,ready=null)=>({loaded_on,dates:{ready}});
 const active=[lot('2026-12-22','2026-12-28'),lot('2026-12-21')];
 assert.deepEqual(workspaceTiming(active,'2026-12-25'),
  {start:'2026-12-21',end:'2026-12-25',finished:false,calendar_days:5,working_days:4});
 assert.equal(workspaceTiming(active,'2026-12-26').working_days,4);
 assert.deepEqual(workspaceTiming(active,'2026-12-29'),
  {start:'2026-12-21',end:'2026-12-29',finished:false,calendar_days:9,working_days:6});
 const settled=[active[0],lot('2026-12-21','2026-12-24')];
 const frozen={start:'2026-12-21',end:'2026-12-28',finished:true,calendar_days:8,working_days:5};
 assert.deepEqual(workspaceTiming(settled,'2026-12-28'),frozen);
 assert.deepEqual(workspaceTiming(settled,'2027-01-04'),frozen);
 assert.equal(workspaceTiming([lot(null)],'2026-12-29'),null);
 assert.equal(workspaceTiming([lot('2026-12-22','2026-12-21')],'2026-12-29').finished,false);
});

test('clearance workdays use statutory recurring dates and announced observed dates across years',()=>{
 const {workspaceTiming}=require('../../server/copper-export-bp-periods.cjs');
 const span=(loaded_on,end)=>workspaceTiming([{loaded_on,dates:{ready:null}}],end);
 assert.equal(span('2026-01-16','2026-01-19').working_days,0);
 assert.equal(span('2026-01-05','2026-01-05').working_days,0);
 assert.equal(span('2026-05-18','2026-05-18').working_days,0);
 assert.equal(span('2026-08-03','2026-08-03').working_days,0);
 assert.equal(span('2026-12-31','2027-01-05').working_days,2);
 assert.equal(span('2027-04-06','2027-04-06').working_days,0);
});
