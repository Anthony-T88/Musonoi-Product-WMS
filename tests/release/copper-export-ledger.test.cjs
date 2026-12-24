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
