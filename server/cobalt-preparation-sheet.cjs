'use strict';
const X=require('xlsx'),B=require('./business-common.cjs'),Batch=require('./cobalt-batch-number.cjs');

function parse(encoded,expectedLot){
 if(typeof encoded!=='string'||encoded.length>1500000||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
  throw B.error(400,'请选择有效的 Excel 装箱单');
 let workbook;
 try{workbook=X.read(Buffer.from(encoded,'base64'),{type:'buffer',sheetRows:260});}
 catch{throw B.error(400,'无法读取 Excel 装箱单');}
 for(const name of workbook.SheetNames){
  const sheet=workbook.Sheets[name];
  const rows=X.utils.sheet_to_json(sheet,{header:1,raw:true,blankrows:true});
  const header=rows.findIndex(row=>row.some(value=>/^bags?\s*(?:no\.?|number)$/i.test(String(value).trim())));
  if(header<0)continue;
  const lot=rows.slice(0,header).flat().map(value=>/lot\s*no\.?\s*:\s*(\S+)/i.exec(String(value))?.[1]).find(Boolean);
  const normalized=Batch.canonical(lot);
  if(!normalized||normalized!==Batch.canonical(expectedLot))throw B.error(409,'Excel 批次号与当前备货单不一致');
  const cols=rows[header].map(value=>String(value).trim().toLowerCase().replace(/\s+/g,' '));
  const col=pattern=>cols.findIndex(value=>pattern.test(value));
  const [bag,seal,net,gross,sampled,sealed]=[/^bags? (no\.?|number)$/,/^seal (no\.?|number)$/,/^net weight \(kg\)$/,/^gross weight \(kg\)$/,/^sample check$/,/^seal check$/].map(col);
  if([bag,seal,net,gross,sampled,sealed].some(i=>i<0))throw B.error(400,'Excel 缺少袋号、铅封、重量或检查列');
  const bags=[];
  for(let i=header+1;i<rows.length;i++){
   const row=rows[i],value=row[bag];
   if(value===undefined||value===null||value===''){
    if(Number.isInteger(row[0]))throw B.error(400,'Excel 第 '+(i+1)+' 行缺少袋号');
    continue;
   }
   if(!Number.isInteger(row[0]))continue;
   const name=String(value).trim().toUpperCase(),netKg=Number(row[net]),grossKg=Number(row[gross]);
   const sealNo=String(sheet[X.utils.encode_cell({r:i,c:seal})]?.w??row[seal]??'').trim();
   if(!/^MUS-CO-[0-9]{6}-[0-9]{3,}$/.test(name)||name.length>48||
    !Number.isFinite(netKg)||!Number.isFinite(grossKg)||netKg<=0||grossKg<=3||Math.abs(grossKg-netKg-3)>0.0000001||
    typeof row[sampled]!=='boolean'||typeof row[sealed]!=='boolean'||row[sealed]&&!sealNo)
    throw B.error(400,'Excel 第 '+(i+1)+' 行的袋号、重量或检查结果无效');
   bags.push({bag_no:name,actual_gross_kg:String(grossKg),seal_no:row[sealed]?sealNo:null,sampled:row[sampled]});
  }
  if(!bags.length||bags.length>200||new Set(bags.map(row=>row.bag_no)).size!==bags.length)
   throw B.error(400,'Excel 须包含 1 至 200 个不重复的袋号');
  return bags;
 }
 throw B.error(400,'未找到钴备货装箱单的袋级表头');
}
module.exports={parse};
