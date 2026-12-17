'use strict';

const {createHash}=require('node:crypto');
const QR=require('qrcode');
const C=require('./control-common.cjs');
const Shipping=require('./export-shipping.cjs');
const T=require('../dist/tonnes.js');
const release=require('./release.cjs');

const characters='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';
// Code 39 element masks in alphabet order. A set bit marks a wide element.
const patterns=[
 0x034,0x121,0x061,0x160,0x031,0x130,0x070,0x025,0x124,0x064,
 0x109,0x049,0x148,0x019,0x118,0x058,0x00d,0x10c,0x04c,0x01c,
 0x103,0x043,0x142,0x013,0x112,0x052,0x007,0x106,0x046,0x016,
 0x181,0x0c1,0x1c0,0x091,0x190,0x0d0,0x085,0x184,0x0c4,0x0a8,0x0a2,0x08a,0x02a
];
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const producer='RUASHI MINING SAS';
const producerLine=producer+'(MUSONOI PROJECT)';
const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const endpoint='/api/v1/loads/:id/product-labels/print';
const previewPath='/labels/copper-loads/:id';

function permittedToPrint(req){
 const permissions=req.user.permissions;
 return permissions.includes('load:read')&&['load:label-print','document:generate','label:print'].some(code=>permissions.includes(code));
}

async function eligible(c,id){
 const {rowCount}=await c.query(`SELECT 1 FROM loading_orders l WHERE l.id=$1 AND ${Shipping.packingEligible}
  AND NOT EXISTS (SELECT 1 FROM outbound_corrections WHERE loading_id=l.id
   AND (status IN ('REQUESTED','AUTHORIZED','RETURN_VERIFIED') OR kind='RETURN_OUTBOUND' AND status='APPLIED'))`,[id]);
 return rowCount>0;
}

function code39(value){
 const indexes=Array.from(value,char=>characters.indexOf(char));
 if(!indexes.length||indexes.includes(-1))throw Error('Invalid Code 39 payload');
 const checksum=indexes.reduce((sum,index)=>sum+index,0)%43;
 const elements=[0x094,...indexes.map(index=>patterns[index]),patterns[checksum],0x094];
 // Half-module coordinates preserve the GoLabel template's 2.5:1 ratio.
 const quiet=20;
 let x=quiet;
 const bars=[];
 for(const pattern of elements){
  for(let i=0;i<9;i++){
   const width=(pattern&(1<<(8-i)))?5:2;
   if(i%2===0)bars.push('<rect x="'+x+'" width="'+width+'" height="40"/>');
   x+=width;
  }
  x+=2;
 }
 return '<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="'+escape(value)+'" viewBox="0 0 '+(x-2+quiet)+' 40" preserveAspectRatio="none">'+bars.join('')+'</svg>';
}

function format(rows){
 if(!rows.length)throw C.error(409,'装车单没有可打印的捆包。');
 const seen=new Set();
 return rows.map(row=>{
  const {bundle_no,lot_no,production_date,operator,sheets_per_bundle,gross_weight,net_weight}=row;
  const match=/^MUS-(\d{4})-(\d{1,3})-(\d+[A-Z]*)$/.exec(bundle_no);
  if(!match)throw C.error(409,'捆包编号无法按产品标签模板编码：'+bundle_no);
  if(!lot_no?.trim()||!production_date||!operator?.trim()||!Number.isInteger(sheets_per_bundle)||sheets_per_bundle<=0||gross_weight==null||net_weight==null)
   throw C.error(409,'捆包 '+bundle_no+' 缺少备货批次、片数、生产日期、称重操作员或装车重量，请核对原始记录。');
  const [year,month,day]=C.date(production_date).split('-');
  const compact=match.slice(1).join('');
  if(seen.has(compact))throw C.error(409,'装车单包含重复的标签编码：'+bundle_no);
  seen.add(compact);
  const kilograms=value=>(Number(T.scaled(value,5))/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  if(T.scaled(net_weight,6)<=0n||T.scaled(gross_weight,6)<T.scaled(net_weight,6))
   throw C.error(409,'捆包 '+bundle_no+' 的装车重量异常，请核对原始记录。');
  return {bundle_no,lot_no,production_date:day+' '+months[Number(month)-1]+' '+year,
   operator:operator.trim().replace(/\s+/g,' '),
   sheets_per_bundle,gross_kg:kilograms(gross_weight),net_kg:kilograms(net_weight),
   barcode:'MUS-'+compact,qr:compact};
 });
}

async function source(c,req){
 const load=await Shipping.load(c,req,req.params.id,false);
 if(!await eligible(c,load.id))
  throw C.error(409,'只有已通过物流审批或已正式出库且业务有效的阴极铜装车单可打印产品标签。');
 const {rows}=await c.query(`SELECT b.bundle_no,b.production_date::text,a.lot_no,
  CASE WHEN $2 THEN coalesce(i.sheets_snapshot,b.sheets_per_bundle) ELSE i.sheets_snapshot END sheets_per_bundle,
  coalesce(ai.gross_weight,b.gross_weight)::text gross_weight,i.original_weight::text net_weight,u.display_name operator
  FROM loading_items i JOIN bundles b ON b.id=i.bundle_id
  JOIN reservations r ON r.id=i.reservation_id JOIN allocations a ON a.id=r.allocation_id
  LEFT JOIN allocation_items ai ON ai.allocation_id=a.id AND ai.bundle_id=b.id
  LEFT JOIN lot_work_items w ON w.allocation_id=a.id AND w.bundle_id=b.id
  LEFT JOIN users u ON u.id=w.weighed_by
  WHERE i.loading_id=$1 AND NOT i.plan_removed ORDER BY b.bundle_no`,[load.id,load.workflow_state===null]);
 const items=format(rows);
 const signature=createHash('sha256').update(JSON.stringify(items)).digest('hex');
 return {id:load.id,code:load.code,items,signature};
}

async function label(item){
 const qr=await QR.toDataURL(item.qr,{errorCorrectionLevel:'M',margin:4,width:240});
 return `<article class="product-label" aria-label="${escape(item.bundle_no)}">
  <header class="label-header"><img src="/assets/metorex-ruashi-logo.png" alt="METOREX · RUASHI MINING">
   <div><div class="producer">${producer}</div>
    <p>Musonoi Project Site, Kolwezi, Lualaba Province, Democratic Republic of Congo</p>
    <div class="product">COPPER CATHODE<br>(LME STANDARD GRADE A)</div></div>
  </header>
  <table aria-label="Product details"><colgroup><col><col><col><col></colgroup><tbody>
   <tr><th scope="row">PRODUCER</th><td colspan="3" class="producer-line">${producerLine}</td></tr>
   <tr><th scope="row">LOT NO.</th><td colspan="3">${escape(item.lot_no)}</td></tr>
   <tr><th scope="row">BUNDLE NO.</th><td colspan="3">${escape(item.bundle_no)}</td></tr>
   <tr><th>PIECE</th><td>${item.sheets_per_bundle}</td><th>PRODUCTION<br>DATE</th><td class="production-date">${escape(item.production_date)}</td></tr>
   <tr><th>GROSS<br>WEIGHT(KG)</th><td>${item.gross_kg}</td><th>NET<br>WEIGHT(KG)</th><td>${item.net_kg}</td></tr>
   <tr><th scope="row">OPERATOR</th><td colspan="3" class="operator"><span>${escape(item.operator)}</span></td></tr>
  </tbody></table>
  <div class="label-codes"><div class="barcode">${code39(item.barcode)}<span>${escape(item.barcode)}</span></div>
   <img class="qr" src="${qr}" alt="QR ${escape(item.qr)}"></div>
 </article>`;
}

function page(req,d,content,environment,status=200){
 const english=req.user.language_code==='en',french=req.user.language_code==='fr';
 const text=(zh,en,fr)=>french?fr:english?en:zh;
 const title=text('阴极铜产品标签','Copper Cathode Product Labels','Étiquettes de cathodes de cuivre');
 const rev='?rev='+release.frontendRevision;
 const button=d?`<button type="button" id="print-product-labels" disabled class="button primary" data-order="${d.id}" data-signature="${d.signature}">${text('打开打印窗口','Open Print Dialog','Ouvrir la boîte d’impression')}</button>`:'';
 const info=d?`<p>${escape(d.code)} · ${d.items.length} ${text('张','labels','étiquettes')} · 100 × 100 mm ${environment==='test'?'· TEST':''}</p>
  <p>${text('套印数据（含称重操作员姓名）、条码和二维码。','Prints field values, including the weighing operator, and both barcodes.','Imprime les données, dont le nom de l’opérateur de pesée, et les deux codes.')}</p>
  <p>${text('选择 GoDEX ZX430 的 100 × 100 mm 纸型，缩放设为 100%，关闭页眉和页脚。','On the GoDEX ZX430, select 100 × 100 mm stock, use 100% scale and disable headers and footers.','Sur la GoDEX ZX430, sélectionnez le format 100 × 100 mm, une échelle de 100 % et désactivez les en-têtes et pieds de page.')}</p>`:'';
 return `<!doctype html><html lang="${french?'fr':english?'en':'zh-CN'}"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><link rel="stylesheet" href="/copper-product-label.css${rev}">
  ${d?`<script defer src="/api.js${rev}"></script><script defer src="/copper-product-label.js${rev}"></script>`:''}
  </head><body><header class="label-toolbar"><h1>${title}</h1>${info}${button}
  <p id="label-print-status" role="${status>=400?'alert':'status'}">${status>=400?escape(content):''}</p></header>
  <main>${status<400?content:''}</main></body></html>`;
}

module.exports={
 format,label,code39,eligible,permittedToPrint,
 register({app,pool,cfg,permitted,csrf}){
  const readLoad=permitted('load:read');
  const access=async req=>{
   await readLoad(req);
   if(!permittedToPrint(req))throw C.error(403,'当前账号没有打印阴极铜产品标签的权限。');
  };
  app.get(previewPath,{preHandler:access},async(req,reply)=>{
   try{
    const d=await C.read(pool,c=>source(c,req));
    const labels=await Promise.all(d.items.map(label));
    return reply.type('text/html').send(page(req,d,labels.join(''),cfg.environment));
   }catch(error){
    if(error.statusCode!==409)throw error;
    return reply.code(409).type('text/html').send(page(req,null,error.message,cfg.environment,409));
   }
  });
  app.post(endpoint,{preHandler:[access,csrf]},req=>C.mutate(pool,req,async c=>{
   const d=await source(c,req);
   if(req.body?.signature!==d.signature)throw C.error(409,'标签资料已变化，请重新打开预览。');
   await C.audit(c,req,'copper_product_label_print_requested','loading_orders',d.id,null,{count:d.items.length,signature:d.signature});
   return {count:d.items.length};
  }));
 }
};
