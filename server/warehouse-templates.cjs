'use strict';
const E=require('exceljs'),path=require('path'),T=require('../dist/tonnes.js');
async function base(type){const wb=new E.Workbook();await wb.xlsx.readFile(path.join(__dirname,'../templates',type,'template.xlsx'));return wb;}
function dataTable(ws,rows){const columns=ws.getRow(1).values.slice(1).map(name=>({name})),even=columns.map((_,i)=>structuredClone(ws.getCell(2,i+1).style)),odd=columns.map((_,i)=>structuredClone(ws.getCell(3,i+1).style));for(const t of ws.getTables())ws.removeTable(t.name);ws.spliceRows(2,ws.rowCount-1);const data=rows.length?rows:[columns.map(()=>null)];ws.addTable({name:'WarehouseDetails',ref:'A1',headerRow:true,columns,rows:data,style:{theme:'TableStyleMedium2',showRowStripes:true}});for(let n=2;n<=data.length+1;n++){ws.getRow(n).height=25;for(let j=1;j<=columns.length;j++)ws.getCell(n,j).style=structuredClone((n%2===0?even:odd)[j-1]||{});}const last=ws.getColumn(columns.length).letter;ws.pageSetup.printArea=`A1:${last}${data.length+1}`;}
const date=value=>value?new Date(String(value).replaceAll('/','-').replace(' ','T')+(String(value).includes('T')||String(value).includes(' ')?'Z':'T00:00:00Z')):null;
const at=value=>value?date(require('./business-time.cjs').display(value)):null;
const weight=value=>value==null?'未检斤':Number(T.format(value));
function printLanguage(wb,language,title){for(const ws of wb.worksheets){const en=language==='en';ws.headerFooter={oddHeader:en?'&LMusonoi Project&C'+(ws===wb.worksheets[0]?title:'Instructions'):'&L穆松尼项目&C'+(ws===wb.worksheets[0]?(title==='Inventory Details'?'库存明细':'生产入库单'):'入库填写说明'),oddFooter:en?'&LSystem Version V'+require('./release.cjs').version+'&RPage &P of &N':'&L系统版本V'+require('./release.cjs').version+'&R第 &P 页 / 共 &N 页'};}}
async function receipt(language){
 const wb=await base('receipts'),[ws,notes]=wb.worksheets;
 dataTable(ws,Array.from({length:30},()=>Array(5).fill(null)));
 // Printed ranges are unnecessary in the entry template and can retain names of untranslated tabs.
 for(const sheet of wb.worksheets){
  delete sheet.pageSetup.printArea;
  delete sheet.pageSetup.printTitlesRow;
  delete sheet.pageSetup.printTitlesColumn;
 }
 const lines=[
 '生产入库不录重量；客户和新生产捆包堆存区由系统指定。 / Production receipts do not record weight. The system assigns the customer and the New Production Bundles Stock Area.',
 '捆包号如 MUS-2026-370-28 或 MUS-2026-370-28A。重号可在数字序号后加字母，生产批次由捆包号自动识别。 / Example bundles: MUS-2026-370-28 and MUS-2026-370-28A. Add a letter suffix to distinguish repeated numbers. The system detects the production batch.',
 language==='fr'?'La date de production doit correspondre au numéro du paquet. Ajoutez le numéro du jour de production à trois chiffres au 1er janvier de l’année indiquée. MUS-2026-325-34 correspond au 2026-11-22.':
 '生产日期须与捆包号一致，从年份的1月1日起加上三位生产日序号。例如 MUS-2026-325-34 对应 2026-11-22。 / The production date must match the bundle number. Add the three-digit production day to January 1 of the stated year. MUS-2026-325-34 corresponds to 2026-11-22.',
 '日期可填Excel日期或YYYY/MM/DD。入库时间未注明时区时按卢本巴希UTC+2解释。 / Use Excel dates or YYYY/MM/DD. Inbound times without a zone use Lubumbashi UTC+2.',
 '最多500捆；支持中英文表头及调整列顺序。禁止公式和链接。预览不写库存，保存草稿后按权限审核。 / Maximum 500 bundles. Chinese/English headings and reordered columns are supported. No formulas or links. Preview does not post stock; save a draft for authorized approval.',
 language==='fr'?'Depuis un autre classeur, collez uniquement les valeurs des cellules de détail, conservez les en-têtes du modèle et enregistrez au format .xlsx.':
 '从其他工作簿填入时，将明细选择性粘贴为值，保留模板表头，再保存为 .xlsx。 / To copy data from another workbook, paste the detail cells as values, keep the template headings and save as .xlsx.'
 ];
 lines.forEach((v,i)=>notes.getCell(i+1,1).value=v);
 notes.getColumn(1).width=105;
 notes.eachRow(r=>{r.height=60;r.alignment={wrapText:true,vertical:'middle'};});
 printLanguage(wb,language,'Production Receipt');
 return Buffer.from(await wb.xlsx.writeBuffer());
}
async function inventory(rows,language){const wb=await base('inventory'),ws=wb.worksheets[0],values=rows.map(r=>[r.id,r.historical_import?'':r.batch,require('./copper-storage-label.cjs')(r.location,language),r.sheets_per_bundle??'未录入',weight(r.weight),weight(r.gross_weight),weight(r.packaging_weight),r.seal_no??'未录入',r.inventory_state_code?({AVAILABLE:'可用库存',PREPARATION_LOCKED:'备货锁定',LOADING_ASSIGNED:'已分配装车',LOADED_PENDING:'已装车待正式出库',OUTBOUND:'已正式出库'})[r.inventory_state_code]||r.business_status:r.business_status||r.status,require('../dist/core.js').samplingState(r),date(r.production_date),date(r.date),r.current_customer||r.customer,r.allocation_code||'',r.sales_plan_code||'',r.receipt_code||'',at(r.confirmed_at),r.historical_import?'':r.inbound_operator||'期初未知',r.historical_import?(language==='en'?'Imported Historical Data':'历史数据导入'):r.remark||'',r.export_loading_no||r.outbound_code||'',at(r.export_outbound_at),r.export_outbound_operator||'',require('./export-language.cjs').inventorySourceLabel(r,language)]);ws.getCell('W1').value=language==='en'?'Data Type':'数据性质';ws.getColumn('W').width=22;dataTable(ws,values);for(const col of [1,2,3,8,13,14,15,16,18,19,20,22]){const c=ws.getColumn(col),width=Math.max(c.width||20,...values.map(r=>String(r[col-1]??'').replace(/[^\x00-\x7F]/g,'xx').length*0.95+3));c.width=Math.min(60,width);c.eachCell({includeEmpty:false},(cell,row)=>{if(row>1)cell.alignment={...cell.alignment,shrinkToFit:true,indent:1};});}printLanguage(wb,language,'Inventory Details');return Buffer.from(await wb.xlsx.writeBuffer());}
module.exports={receipt,inventory};
