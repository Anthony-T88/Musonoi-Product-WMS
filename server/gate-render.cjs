'use strict';
const fs=require('fs'),path=require('path'),Zip=require('jszip'),PL=require('./packing-list.cjs'),Excel=require('exceljs');
const escape=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const coord=a=>{const m=a.match(/([A-Z]+)(\d+)/);return {row:Number(m[2]),col:[...m[1]].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)};};
// The site tractor printer can print at most 208.3 mm across the 241.3 mm form.
const gatePaper={widthMm:241.3,heightMm:139.7,sideMm:20,topMm:8.5,bottomMm:18};
const pxPerMm=96/25.4;
const spacerHeights=new Map([[7,10],[8,8],[10,14],[12,4],[13,4]]);
const sheetFile='xl/worksheets/sheet1.xml';

function printRowHeight(row,height,packingListNo){
 const length=String(packingListNo??'').length;
 if(row===5&&length>34){
  // Excel does not auto-fit the approved row. Allow extra lines for long, hyphenated references.
  const lines=Math.ceil(length/12)+1;
  return Math.max(height,lines*19);
 }
 return Math.min(height,spacerHeights.get(row)??height);
}

function printSheet(xml,packingListNo){
 const {widthMm,heightMm,sideMm,topMm,bottomMm}=gatePaper;
 const inches=mm=>Number((mm/25.4).toFixed(4));
 return xml
  .replace(/<printOptions\b[^>]*\/>/,'<printOptions horizontalCentered="1"/>')
  .replace(/<pageMargins\b[^>]*\/>/,
   `<pageMargins left="${inches(sideMm)}" right="${inches(sideMm)}" top="${inches(topMm)}" bottom="${inches(bottomMm)}" header="0" footer="0"/>`)
  // Use the selected printer form in Office, which ignores custom dimensions in SpreadsheetML.
  .replace(/<pageSetup\b[^>]*\/>/,
   `<pageSetup paperWidth="${widthMm}mm" paperHeight="${heightMm}mm" fitToWidth="1" fitToHeight="1" usePrinterDefaults="1"/>`)
  .replace(/<row\b[^>]*>/g,tag=>{
   const row=Number(tag.match(/\sr="(\d+)"/)?.[1]);
   return tag.replace(/\sht="([^"]+)"/,(_,height)=>' ht="'+printRowHeight(row,Number(height),packingListNo)+'"');
  });
}

async function printWorkbook(buffer,packingListNo){
 const zip=await Zip.loadAsync(buffer);
 const xml=await zip.file(sheetFile).async('string');
 const updated=printSheet(xml,packingListNo);
 if(updated===xml)return buffer;
 zip.file(sheetFile,updated);
 return zip.generateAsync({type:'nodebuffer'});
}

// Read the archived values and apply the current paper layout without changing the archive.
async function preview(buffer,sheetName='Sheet1 (2)',businessDate){
 const book=new Excel.Workbook();await book.xlsx.load(buffer);
 const sheet=book.getWorksheet(sheetName);if(!sheet)throw Object.assign(Error('GATE_TEMPLATE_SHEET_MISSING'),{statusCode:404});
 if(businessDate)sheet.getCell('D2').value=new Date(businessDate+'T00:00:00Z');
 const color=c=>c?.argb?'#'+c.argb.slice(-6):null,mergedBorders=new Map();
 const lastRow=Number(sheet.pageSetup.printArea?.match(/:\$?G\$?(\d+)/)?.[1]||14);
 for(const merge of sheet.model.merges){
  const [first,last]=merge.split(':'),a=coord(first),b=coord(last),edges={};
  for(const side of ['left','right'])for(let r=a.row;r<=b.row;r++){const edge=sheet.getCell(r,side==='left'?a.col:b.col)?.border?.[side];if(edge?.style)edges[side]=edge;}
  for(const side of ['top','bottom'])for(let c=a.col;c<=b.col;c++){const edge=sheet.getCell(side==='top'?a.row:b.row,c)?.border?.[side];if(edge?.style)edges[side]=edge;}
  mergedBorders.set(first,edges);
 }
 const rows=[],packingListNo=sheet.getCell('C5').text;
 for(let n=1;n<=lastRow;n++){
  const row=sheet.getRow(n),cells=[];
  for(let i=1;i<=7;i++){
   const c=row.getCell(i),v=c.type===Excel.ValueType.Formula?c.result:c.value,borders={...c.border,...mergedBorders.get(c.address)};
   const plain=v&&typeof v==='object'&&!(v instanceof Date)?v.richText?.map(r=>r.text).join('')??v.text??v.result??'':v;
   let text=plain instanceof Date?plain.toLocaleDateString('en-GB',{day:'2-digit',month:/mmmm/i.test(c.numFmt||'')?'long':'short',year:'numeric',timeZone:'UTC'}):plain??'';
   if(typeof v==='number'){
    const fmt=c.numFmt||'',fraction=fmt.match(/\.([0#]+)/)?.[1]||'';
    text=v.toLocaleString('en-US',{minimumFractionDigits:(fraction.match(/0/g)||[]).length,maximumFractionDigits:fraction.length||(/0/.test(fmt)?0:4)})+(fmt.includes('" kg"')?' kg':'');
   }
   cells.push({address:c.address,text,font:{name:c.font?.name||'Times New Roman',size:c.font?.size||11,bold:c.font?.bold,italic:c.font?.italic,color:color(c.font?.color)},fill:c.fill?.type==='pattern'&&c.fill.pattern==='solid'?color(c.fill.fgColor):null,runs:v?.richText?.map(run=>({text:run.text,font:run.font||{}})),alignment:c.alignment,border:Object.fromEntries(['top','bottom','left','right'].map(k=>[k,{style:borders[k]?.style,color:color(borders[k]?.color)}]))});
  }
  rows.push({number:n,height:printRowHeight(n,row.height||sheet.properties.defaultRowHeight||15,packingListNo),cells});
 }
 return {columns:Array.from({length:7},(_,i)=>sheet.getColumn(i+1).width||8.43),rows,merges:sheet.model.merges,paper_size:gatePaper.widthMm+' × '+gatePaper.heightMm+' mm',orientation:'landscape',
  images:sheet.getImages().map(x=>{const i=book.getImage(x.imageId),anchor=a=>({row:a.nativeRow,col:a.nativeCol,x:(a.nativeColOff||0)/9525,y:(a.nativeRowOff||0)/9525});return {extension:i.extension,base64:i.buffer.toString('base64'),tl:anchor(x.range.tl),br:x.range.br?anchor(x.range.br):null,ext:x.range.ext?{width:x.range.ext.width,height:x.range.ext.height}:null};})};
}

async function render(snapshot){
 const info=JSON.parse(fs.readFileSync(path.join(__dirname,'../templates/gate-permits/SOURCE.json'),'utf8')).templates.find(t=>t.product_code===snapshot.product_code);
 if(!info?.fields)throw Error('GATE_TEMPLATE_MAPPING_MISSING');
 const original=fs.readFileSync(path.join(__dirname,'../templates/gate-permits',info.file));
 if(PL.digest(original)!==info.template_sha256)throw Object.assign(Error('GATE_TEMPLATE_CHANGED'),{statusCode:409});
 const z=await Zip.loadAsync(original);let sheet=await z.file(sheetFile).async('string');
 const values={business_date:(Date.parse(snapshot.business_date+'T00:00:00Z')-Date.UTC(1899,11,30))/86400000,document_no:snapshot.document_no,truck_no:snapshot.truck_no,driver_name:snapshot.driver_name,packing_list_no:snapshot.packing_list_no,quantity:snapshot.quantity,sheets:snapshot.sheets,net_kg:snapshot.net_kg+' KG',remark:snapshot.remark||'',total_quantity:snapshot.quantity,total_sheets:snapshot.sheets,total_net_kg:snapshot.net_kg+' KG',applicant:snapshot.applicant};
 for(const [field,address]of Object.entries(info.fields))if(address)sheet=PL.cell(sheet,address,values[field]);
 z.file(sheetFile,printSheet(sheet,values.packing_list_no));
 const buffer=await z.generateAsync({type:'nodebuffer'}),layout=await preview(buffer);
 return {buffer,layout,template_sha256:info.template_sha256,file_sha256:PL.digest(buffer)};
}

function html(layout,title){
 const {widthMm,heightMm,sideMm,topMm,bottomMm}=gatePaper;
 const widths=layout.columns.map(w=>w*7.1),width=widths.reduce((a,b)=>a+b,0),rows=layout.rows,height=rows.reduce((n,r)=>n+r.height*4/3,0);
 const fitWidth=(widthMm-2*sideMm)*pxPerMm-2;
 const fitHeight=(heightMm-topMm-bottomMm)*pxPerMm-2;
 const scale=Math.min(fitWidth/width,fitHeight/height),merges=new Map(),skip=new Set();
 for(const m of layout.merges){const [aa,bb]=m.split(':'),a=coord(aa),b=coord(bb);merges.set(aa,{rows:b.row-a.row+1,cols:b.col-a.col+1});for(let r=a.row;r<=b.row;r++)for(let c=a.col;c<=b.col;c++)if(r!==a.row||c!==a.col)skip.add(r+':'+c);}
 const border=b=>!b?.style?'none':(['medium','thick','double'].includes(b.style)?'2px':'1px')+' '+(b.style==='double'?'double':b.style==='dashed'?'dashed':'solid')+' '+(b.color||'#000000');
 const table='<table><colgroup>'+widths.map(w=>'<col style="width:'+w+'px">').join('')+'</colgroup><tbody>'+rows.map(r=>'<tr style="height:'+r.height+'pt">'+r.cells.map((c,i)=>{
  if(skip.has(r.number+':'+(i+1)))return '';
  const m=merges.get(c.address),f=c.font,a=c.alignment||{},style=`font-family:${escape(f.name)},Microsoft YaHei,Arial,sans-serif;font-size:${f.size}pt;font-weight:${f.bold?'bold':'normal'};font-style:${f.italic?'italic':'normal'};text-align:${a.horizontal||'left'};vertical-align:${a.vertical==='middle'||a.vertical==='center'?'middle':a.vertical||'bottom'};white-space:pre-wrap;overflow-wrap:anywhere;background:${c.fill||'#fff'};color:${f.color||'#000000'};border-top:${border(c.border.top)};border-bottom:${border(c.border.bottom)};border-left:${border(c.border.left)};border-right:${border(c.border.right)};`;
  return '<td data-cell="'+c.address+'" '+(m?'rowspan="'+m.rows+'" colspan="'+m.cols+'"':'')+' style="'+style+'">'+(c.runs?c.runs.map(run=>{const rf=run.font,fc=rf.color?.argb?'#'+rf.color.argb.slice(-6):(f.color||'#000000');return '<span style="font-family:'+escape(rf.name||f.name)+',Microsoft YaHei,serif;font-size:'+(rf.size||f.size)+'pt;font-weight:'+(rf.bold?'bold':'normal')+';text-decoration:'+(rf.underline?'underline':'none')+';color:'+fc+'">'+escape(run.text)+'</span>';}).join(''):escape(c.text))+'</td>';
 }).join('')+'</tr>').join('')+'</tbody></table>';
 const position=(v,arr)=>arr.slice(0,Math.floor(v)).reduce((a,b)=>a+b,0)+(arr[Math.floor(v)]||0)*(v%1),rh=rows.map(r=>r.height*4/3);
 const images=(layout.images||[]).map(i=>{const x=position(i.tl.col,widths)+(i.tl.x||0),y=position(i.tl.row,rh)+(i.tl.y||0),w=i.br?position(i.br.col,widths)+(i.br.x||0)-x:i.ext?.width||80,h=i.br?position(i.br.row,rh)+(i.br.y||0)-y:i.ext?.height||70;return '<img alt="Company logo" src="data:image/'+escape(i.extension)+';base64,'+i.base64+'" style="position:absolute;left:'+x+'px;top:'+y+'px;width:'+w+'px;height:'+h+'px;object-fit:contain">';}).join('');
 return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
/* The printer's selected form controls paper dimensions and feed orientation. */
@page{size:auto;margin:0}
*{box-sizing:border-box}
body{margin:0;background:#edf2ef}
.print-tools{font:14px Arial,"Microsoft YaHei",sans-serif;color:#203e35;padding:14px 20px;background:#f8faf9;border-bottom:1px solid #d6e2da;display:grid;grid-template-columns:max-content minmax(0,56rem);align-items:start;gap:8px 16px}
.print-tools button{background:#276c60;color:white;padding:10px 22px;border:0;border-radius:5px;cursor:pointer;white-space:nowrap}
.print-tools button:disabled{opacity:.55;cursor:wait}
.print-setup summary{color:#20584c;cursor:pointer;font-weight:600;padding:8px 0;line-height:1.4}
.print-setup ol{margin:4px 0 12px;padding-inline-start:22px;line-height:1.5}
.print-setup li+li{margin-top:8px}
.print-setup a{color:#20584c;font-weight:600}
.print-setup small{display:block;font-size:13px;color:#425a4e}
.print-tools .print-setup-done{background:white;color:#20584c;border:1px solid #97b6ab;white-space:normal;text-align:start}
@media screen and (max-width:550px){
 .print-tools{grid-template-columns:minmax(0,1fr);padding:12px}
 #gate-print{justify-self:start}
}
.print-viewport{overflow-x:auto;padding:24px}
.print-page{width:${widthMm}mm;height:${heightMm}mm;padding:${topMm}mm ${sideMm}mm ${bottomMm}mm;background:white;margin:0 auto;box-shadow:0 2px 12px #0002}
.print-area{position:relative;width:100%;height:100%}
.sheet{position:absolute;top:0;left:50%;width:${width}px;min-height:${height}px;transform-origin:top center;transform:translateX(-50%) scale(var(--gate-print-scale,${scale}))}
table{border-collapse:collapse;table-layout:fixed;width:${width}px}
td{padding:2px;line-height:normal}
@media print{
 body{background:white}
 .print-tools{display:none}
 .print-viewport{overflow:visible;padding:0}
 .print-page{width:100%;max-width:${widthMm}mm;height:calc(${heightMm}mm - ${bottomMm}mm);padding-bottom:0;margin:0;box-shadow:none;break-inside:avoid;overflow:hidden}
 .print-area{container-type:inline-size}
 @supports (width:calc(10px * (10px / 10px))){
  .sheet{transform:translateX(-50%) scale(min(var(--gate-print-scale,${scale}),calc((100cqw - 2px) / var(--gate-sheet-width,${width}px))))}
 }
 td{print-color-adjust:exact;-webkit-print-color-adjust:exact}
}
</style>
</head>
<body>
<div class="print-tools">
 <button id="gate-print" type="button" disabled>打印 / Print</button>
 <details id="gate-print-setup" class="print-setup" open>
  <summary>连续纸设置 / <span lang="en">Tractor paper setup</span></summary>
  <ol>
   <li><a href="ms-settings:printers">打开 Windows 打印机设置</a>，选 EPSON LQ-610KII → 打印首选项。在「布局」选<strong>「纵向」</strong>，到「高级」选<strong>「复写 9.5 × 5.5 英寸」</strong>（宽 ${widthMm} 毫米、走纸 ${heightMm} 毫米），点「确定」保存。也可从 Windows「设置 → 蓝牙和设备 → 打印机和扫描仪」进入。
    <small lang="en">Windows Settings → Printers &amp; scanners → Epson → Printing preferences. Save Portrait and the 9.5 × 5.5 in tractor form under Advanced.</small>
   </li>
   <li>回到此页点「打印」。首次在 Edge 里选同一台 Epson、同一纸型和方向，缩放用「实际大小」。确认预览为 1 页后试打 1 份。
    <small lang="en">Print one copy from Edge with the same printer, paper and orientation, at Actual size. Check the one-page preview.</small>
   </li>
   <li>随后在同一个 Edge 配置中直接打印。若 Edge 又显示 A4 或缺少纸型，按 <kbd>Ctrl+Shift+P</kbd> 打开系统打印对话框，使用保存的 Epson 首选项。
    <small lang="en">Keep using the same Edge profile. If it returns to A4 or the form is missing, open the system print dialog with Ctrl+Shift+P and use the saved Epson preferences.</small>
   </li>
  </ol>
  <button class="print-setup-done" id="gate-print-setup-done" type="button">试打正常，完成设置 / <span lang="en">Tested, close guide</span></button>
 </details>
</div>
<div class="print-viewport"><div class="print-page"><div class="print-area" data-fit-width="${fitWidth}" data-fit-height="${fitHeight}"><main class="sheet">${table}${images}</main></div></div></div>
<script src="/gate-print.js?rev=${require('./release.cjs').frontendRevision}"></script>
</body>
</html>`;
}
module.exports={render,html,escape,preview,printWorkbook};
