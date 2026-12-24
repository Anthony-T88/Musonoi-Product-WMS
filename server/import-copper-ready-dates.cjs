'use strict';

// Run from the TEST host with a private workbook and a loopback TEST owner connection.
const {readFile}=require('node:fs/promises');
const {createHash}=require('node:crypto');
const Excel=require('exceljs');

function readyDate(value,date1904=false){
 if(typeof value==='number'&&Number.isInteger(value)){
  value=new Date(Date.UTC(date1904?1904:1899,date1904?0:11,date1904?1:30)+value*86400000);
 }
 if(value instanceof Date)value=Number.isNaN(+value)?'':value.toISOString().slice(0,10);
 if(typeof value!=='string')return null;
 value=value.trim();
 const european=/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(value);
 if(european)value=[european[3],european[2].padStart(2,'0'),european[1].padStart(2,'0')].join('-');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<'2000-01-01')return null;
 const parsed=new Date(value+'T00:00:00Z');
 return Number.isNaN(+parsed)||parsed.toISOString().slice(0,10)!==value?null:value;
}

const fields=['ready_on','arrived_on','weekly_price','weight_limit','agency'];
const placeholder=/^(?:N\/A|NA|NONE|UNKNOWN|-|—|待补录)$/i;
const valueOf=cell=>cell.result??cell.value;
const normalized=text=>String(text??'').trim().toUpperCase();
function decimal(value,scale,max){
 const text=String(value??'').trim().replace(/^(?:USD\s*|\$)/i,'').replaceAll(',','');
 if(!/^\d{1,11}(?:\.\d+)?$/.test(text)||Number(text)<=0||Number(text)>max)return null;
 const T=require('../dist/tonnes.js');
 return T.fixed(T.scaled(text,scale),scale);
}

async function extract(bytes){
 const book=new Excel.Workbook();
 await book.xlsx.load(bytes,{ignoreNodes:['drawing','legacyDrawing','extLst','conditionalFormatting']});
 const sheet=book.getWorksheet('Copper General table');
 if(!sheet||!['Ready Date','Musonoi Truck Lot No.','Commercial Invoice No.'].every((title,i)=>sheet.getRow(2).getCell([4,6,8][i]).text.trim()===title)){
  throw Error('Expected the Ready Date, lot and invoice columns in Copper General table');
 }
 const headings=new Map();
 sheet.getRow(2).eachCell(cell=>headings.set(normalized(cell.text),cell.col));
 const records=new Map(),conflicts=new Set();
 let missingDate=0,missingInvoice=0,invalidDate=0;
 const dates1904=book.properties.date1904;
 sheet.eachRow((row,index)=>{
  if(index<3)return;
  const lot=normalized(row.getCell(6).text);
  if(!/^RMM-CU-\d{4}-\d+$/.test(lot))return;
  const cell=row.getCell(4);
  const ready_on=readyDate(valueOf(cell),dates1904);
  if(!ready_on){
   if(cell.value==null||!cell.text.trim())missingDate++;
   else invalidDate++;
  }
  const field=heading=>{
   const index=headings.get(normalized(heading));
   return index?valueOf(row.getCell(index)):null;
  };
  const agency=String(field('Agency')??'').trim();
  const values={
   ready_on,arrived_on:readyDate(field('Arrive Date'),dates1904),weekly_price:decimal(field('Weekly Price'),8,99999999999),
   weight_limit:decimal(field('Weight Limits(MT)'),4,1000),
   agency:agency&&agency.length<=160&&!placeholder.test(agency)?agency:null
  };
  if(!fields.some(name=>values[name]!=null))return;
  const invoice=normalized(row.getCell(8).text);
  if(!invoice||invoice.length>160||placeholder.test(invoice)){missingInvoice++;return;}
  const identityKey=JSON.stringify([lot,invoice]);
  if(!records.has(identityKey))records.set(identityKey,{lot_no:lot,invoice_no:invoice,source_row:index,source_rows:{}});
  const record=records.get(identityKey);
  if(fields.some(name=>record[name]!=null&&values[name]!=null&&record[name]!==values[name])){
   conflicts.add(identityKey);return;
  }
  for(const name of fields)if(record[name]==null&&values[name]!=null){
   record[name]=values[name];
   record.source_rows[name]=index;
  }
 });
 for(const identityKey of conflicts)records.delete(identityKey);
 return {records:[...records.values()],conflicting:conflicts.size,missingDate,missingInvoice,invalidDate,
  hash:createHash('sha256').update(bytes).digest('hex')};
}

async function importTest(client,bytes,project,apply=false){
 const evidence=await extract(bytes);
 await client.query('BEGIN');
 try{
  const {rows:[db]}=await client.query('SELECT environment FROM system_info WHERE singleton');
  if(db?.environment!=='test')throw Error('Ledger source import is restricted to a TEST database');
  const {rows:[target]}=await client.query('SELECT id FROM projects WHERE id=$1',[project]);
  if(!target)throw Error('Project identifier was not found in TEST');
  await client.query('SELECT pg_advisory_xact_lock(21029)');
  const {rows:existing}=await client.query('SELECT lot_no,invoice_no,ready_on::text,arrived_on::text,weekly_price::text,weight_limit::text,agency FROM copper_export_ready_dates WHERE project_id=$1',[project]);
  const key=row=>JSON.stringify([row.lot_no,row.invoice_no]);
  const byKey=new Map(existing.map(row=>[key(row),row]));
  let previouslyMatching=0,conflictingExisting=0,inserted=0,enriched=0;
  const available=Object.fromEntries(fields.map(name=>[name,0]));
  const updates=[];
  for(const row of evidence.records){
   const old=byKey.get(key(row));
   const fieldEvidence={};
   for(const name of fields){
    if(row[name]!=null)available[name]++;
    if(old?.[name]==null&&row[name]!=null)fieldEvidence[name]={sha256:evidence.hash,row:row.source_rows[name]};
   }
   if(old&&fields.some(name=>old[name]!=null&&row[name]!=null&&old[name]!==row[name]))conflictingExisting++;
   else if(old&&!Object.keys(fieldEvidence).length)previouslyMatching++;
   if(!Object.keys(fieldEvidence).length)continue;
   if(old)enriched++;else inserted++;
   updates.push({...row,source_row:row.source_rows.ready_on??row.source_row,field_evidence:fieldEvidence});
  }
  await client.query(`INSERT INTO copper_export_ready_dates AS stored
   (project_id,lot_no,invoice_no,ready_on,arrived_on,weekly_price,weight_limit,agency,source_sha256,source_row,field_evidence)
   SELECT $1,i.lot_no,i.invoice_no,i.ready_on,i.arrived_on,i.weekly_price,i.weight_limit,i.agency,$2,i.source_row,i.field_evidence
   FROM jsonb_to_recordset($3::jsonb) i(lot_no text,invoice_no text,ready_on date,arrived_on date,weekly_price numeric,
    weight_limit numeric,agency text,source_row int,field_evidence jsonb)
   ON CONFLICT(project_id,lot_no,invoice_no) DO UPDATE SET
   ready_on=coalesce(stored.ready_on,excluded.ready_on),arrived_on=coalesce(stored.arrived_on,excluded.arrived_on),
   weekly_price=coalesce(stored.weekly_price,excluded.weekly_price),weight_limit=coalesce(stored.weight_limit,excluded.weight_limit),
   agency=coalesce(stored.agency,excluded.agency),field_evidence=excluded.field_evidence||stored.field_evidence,
   source_row=CASE WHEN stored.ready_on IS NULL AND excluded.ready_on IS NOT NULL THEN excluded.source_row ELSE stored.source_row END,
   source_sha256=CASE WHEN stored.ready_on IS NULL AND excluded.ready_on IS NOT NULL THEN excluded.source_sha256 ELSE stored.source_sha256 END`,
   [project,evidence.hash,JSON.stringify(updates)]);
  await client.query(apply?'COMMIT':'ROLLBACK');
  return {applied:apply,identified:evidence.records.length,inserted,enriched,available,previouslyMatching,
   conflictingExisting,conflictingWorkbook:evidence.conflicting,missingDate:evidence.missingDate,
   invalidDate:evidence.invalidDate,missingInvoice:evidence.missingInvoice};
 }catch(error){await client.query('ROLLBACK');throw error;}
}

module.exports={extract,readyDate,importTest};

if(require.main===module)(async()=>{
 const [file,project,action]=process.argv.slice(2);
 if(!file||!project||action&&action!=='--apply-test')throw Error('Usage: node server/import-copper-ready-dates.cjs workbook.xlsx TEST-project-uuid [--apply-test]');
 const url=new URL(process.env.WMS_READY_DATE_TEST_OWNER_URL||'invalid:');
 if(!['postgres:','postgresql:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||
  url.search||url.hash||!url.password||url.username!=='musonoi_owner'||!/^\/musonoi_[a-z0-9_]+_test$/.test(url.pathname)){
  throw Error('A loopback TEST owner URL is required');
 }
 const client=new(require('pg').Client)({connectionString:url.href});
 await client.connect();
 try{console.log(JSON.stringify(await importTest(client,await readFile(file),project,action==='--apply-test')));}
 finally{await client.end();}
})().catch(error=>{console.error(error.code||error.message);process.exitCode=1;});
