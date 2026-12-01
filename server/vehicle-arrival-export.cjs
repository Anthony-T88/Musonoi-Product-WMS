'use strict';
const W=require('./professional-workbook.cjs'),B=require('./business-common.cjs');
const states={WAITING_ARRIVAL:['待到厂登记','Awaiting Arrival'],PENDING_CONFIRMATION:['待修改确认','Pending Confirmation'],WAITING_PLAN:['待创建装车计划','Awaiting Loading Plan'],PLANNED:['已创建装车计划','Plan Created'],HISTORICAL_ARRIVED:['已到场（历史）','Arrived (Historical)'],CANCELLED:['已取消','Cancelled'],LOADING:['装车中','Loading'],REVIEW_PENDING:['待装车审核','Awaiting Loading Review'],LOADED:['已装车','Loaded'],DEPARTED:['已离场待申报','Departed / Awaiting Declaration'],OUTBOUND_PENDING:['待出库审核','Awaiting Stock Issue Review'],LOGISTICS_APPROVED:['物流审核通过','Logistics Approved'],OUTBOUND_CORRECTION:['出库退回更正','Stock Issue Correction'],OUTBOUND:['正式出库','Stock Issue Posted']};
const Labels=require('../dist/management-labels.js');
async function send({pool,req,reply,items,product}){if(items.length>10000)throw B.error(413,'到厂登记超过10000行，请缩小筛选范围');const ctx=W.make(req),ws=W.sheet(ctx,'车辆到厂登记','Vehicle Arrivals',ctx.t(product==='CU_CATHODE'?'阴极铜车辆到厂登记':'氢氧化钴车辆到厂登记',product==='CU_CATHODE'?'Copper Vehicle Arrivals':'Cobalt Vehicle Arrivals'),ctx.t('实际筛选范围内全部记录；时间为卢本巴希；未知值留空。','All rows in the selected scope; Lubumbashi time; unknown values are blank.'));
 const rows=items.map(r=>{
  const status=product==='CU_CATHODE'?r.arrival_state:r.registration_state||r.arrival_state;
  const labels=product==='CU_CATHODE'&&['MATCHED','PENDING_OUTBOUND','OUTBOUND'].includes(status)?
   [Labels.text(status,false),Labels.text(status,true)]:states[status];
  return {...r,driver:r.actual_driver_name??r.driver_name,passport:r.actual_passport_no??r.passport_no,
   transporter:r.actual_transporter??r.transporter,registered_at:r.registration_phase==='CLEARED'?null:r.registered_at,
   arrival_state:ctx.t(...(labels||[r.arrival_state,r.arrival_state]))};
 });
 W.table(ctx,ws,6,[W.col('customer_name','客户','Customer'),W.col('sales_plan_code','销售计划','Sales Plan'),W.col('shipment_month','发运月份','Shipment Month'),W.col('truck_no','车头号','Truck'),W.col('capacity_tonnes','载重（吨）','Capacity (MT)','weight'),W.col('arrival_state','状态','State'),W.col('arrived_at','实际到达时间（卢本巴希）','Actual Arrival (Lubumbashi)','time',27),W.col('trailer_one','挂车1','Trailer 1'),W.col('trailer_two','挂车2','Trailer 2'),W.col('driver','司机全名','Driver'),W.col('passport','司机护照号','Driver Passport'),W.col('transporter','运输商','Transporter'),W.col('container_no','集装箱号','Container'),W.col('packing_list_no','关联装箱单号','Related Packing List No.'),W.col('registered_at','登记时间（卢本巴希）','Registered (Lubumbashi)','time',27)],rows,{filter:true});
 W.definitions(ctx,[[ctx.t('产品','Product'),product],[ctx.t('筛选范围','Filters'),JSON.stringify(Object.fromEntries(Object.entries(req.body||{}).filter(([k])=>!['page','page_size'].includes(k))))],[ctx.t('记录数','Rows'),String(rows.length)],[ctx.t('导出时间','Exported At'),new Date().toISOString()]]);
 const bytes=Buffer.from(await ctx.wb.xlsx.writeBuffer());await B.audit(pool,req,'vehicle_arrivals_export','vehicle_arrivals',null,null,{product_code:product,rows:rows.length,filters:req.body||{}});
 return reply.header('Content-Disposition','attachment; filename="Vehicle_Arrivals_'+product+'.xlsx"').header('X-Export-Count',rows.length).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(bytes);
}
module.exports={send};
