'use strict';
Object.assign(ManagementLabels.names,{SALES_BATCH_MONTH_REVIEW:'批次月份归属审批'});
Object.assign(ManagementLabels.en,{'批次月份归属审批':'Batch Month Reassignment Review'});
window.SalesReviewUI={
 t:(z,e)=>I18n.label(z,e),co:()=>ProductContext.code==='CO_HYDROXIDE',base(){return (this.co()?'/cobalt':'')+'/sales-workflow';},
 state(p){
  if(p.status==='CLOSED'&&p.approval_state==='APPROVED')return this.t('已关闭（已审批）','Closed (Approved)');
  const labels={
   PENDING:['待销售经理审批','Awaiting Sales Manager Approval'],
   COMMERCE_PENDING:['待商务部经理审批','Awaiting Commercial Department Manager Approval'],
   REJECTED:['已驳回待修改','Returned for Changes'],
   APPROVED:['已审批通过','Approved'],
   CANCELLED:['已取消','Cancelled'],
   LEGACY:p.status==='CLOSED'?['历史计划 · 已关闭','Legacy Plan · Closed']:['历史计划 · 执行中','Legacy Plan · Open']
  };
  return this.t(...(labels[p.approval_state]||[p.status,p.status]));
 },
 error(e){const messages={SALES_OPERATOR_REQUIRED:['由销售业务员发起销售计划','Sales Operators submit sales plans'],SALES_MANAGER_REQUIRED:['当前节点由销售经理审批','The Sales Manager reviews this step'],COMMERCE_MANAGER_REQUIRED:['当前节点由商务部经理终审','The Commercial Department Manager reviews this step'],SALES_PLAN_SUBMITTER_REQUIRED:['仅原销售业务员可以修改待审批计划','Only the submitting Sales Operator can edit'],SALES_APPROVED_PLAN_LOCKED:['已审批计划的内容不可直接修改','Approved plan content cannot be edited directly'],SALES_PLAN_APPROVAL_REQUIRED:['销售计划须经销售经理和商务部经理审批后才能进入后续业务','Sales and Commercial Manager approval is required before downstream operations'],SALES_REVIEW_STALE:['审批状态已变化，请刷新后核对','Review changed. Refresh and verify'],SALES_REVIEW_INPUT:['请核对审批信息，驳回时必须填写原因','Check review inputs; a rejection reason is required']};const key=Object.keys(messages).find(k=>e.message.includes(k));return key?this.t(...messages[key]):I18n.translate(e.message,true);},
 canReview(p){return p.approval_state==='PENDING'&&CurrentUser.permissions.includes('plan:approve')||p.approval_state==='COMMERCE_PENDING'&&CurrentUser.permissions.includes('plan:commerce-approve');},
 reviewPanel(p){if(!this.canReview(p))return '';const t=this.t,commerce=p.approval_state==='COMMERCE_PENDING';return '<section class="panel ux10-review"><h3>'+t(commerce?'商务部经理终审':'销售经理审批',commerce?'Commercial Department Manager Review':'Sales Manager Review')+'</h3><label>'+t('审批说明（驳回必填）','Review Note (required when rejecting)')+'<textarea id="ux10-review-reason" maxlength="1000"></textarea></label><div class="business-toolbar"><button class="button primary" data-sales-review="APPROVED">'+t(commerce?'终审通过，完成创建':'通过并送商务部经理审批',commerce?'Approve and Create':'Approve and Send to Commercial Manager')+'</button><button class="button danger-outline" data-sales-review="REJECTED">'+t('驳回业务员修改','Return to Sales Operator')+'</button></div><p id="ux10-review-error" class="error" role="alert"></p></section>';},
 approvalAudit(p){const t=this.t,old=p.flow_version===1&&p.approval_state==='APPROVED';return '<dl class="ux10-plan-audit">'+[[p.approval_state==='LEGACY'?t('创建人','Created By'):t('提交人','Submitted By'),p.submitter_name||p.creator_name],[t('销售经理','Sales Manager'),p.sales_reviewer_name||(p.flow_version===1?p.reviewer_name:null)],[t('销售审批说明','Sales Review Note'),p.sales_reason||(p.flow_version===1?p.review_reason:null)],[t('商务部经理','Commercial Department Manager'),old?t('原流程未设置此节点','This step was not part of the original workflow'):p.commerce_reviewer_name],[t('商务审批说明','Commercial Review Note'),p.commerce_reason]].map(([k,v])=>'<dt>'+k+'</dt><dd data-no-i18n>'+esc(v||'—')+'</dd>').join('')+'</dl>';},
 canCreate(){return CurrentUser.permissions.includes('plan:write');},
 canEdit(p){return CurrentUser.permissions.includes('plan:write')&&(p.approval_state==='LEGACY'||['PENDING','REJECTED'].includes(p.approval_state)&&p.created_by===CurrentUser.id);},
 page(title,html,composed=false){Router.page(title,'<div class="ux10-sales"'+(composed?' data-page-composed':'')+'>'+html+'</div>');},
 planIdentity(p,actions){
  const t=this.t;
  const facts=[['客户','Customer',p.customer_name],['合同','Contract',p.contract_no],
   ['产品','Product',this.co()?t('氢氧化钴','Cobalt Hydroxide'):t('阴极铜','Copper Cathodes')],
   ['发运月份','Shipment Month',p.shipment_month]];
  if(p.cancelled_at)facts.push(['取消原因','Cancellation Reason',p.cancel_reason]);
  if(p.submitted_by===CurrentUser.id&&p.status==='OPEN'&&CurrentUser.permissions.includes('plan:write')&&['PENDING','COMMERCE_PENDING','REJECTED'].includes(p.approval_state))
   actions+='<button type="button" class="button danger-outline" id="sales-plan-cancel">'+t('取消销售计划','Cancel Sales Plan')+'</button>';
  const summary=UI46Pages.factList(facts.map(([z,e,v])=>[t(z,e),esc(v||'—')]));
  const code=p.status==='CLOSED'||p.approval_state==='LEGACY'?p.status:p.approval_state;
  return UI46Pages.identity(p.code,UI.status(code,'plan',this.state(p)),actions,summary,'sales-identity')+Sales468.metrics(p.execution);
 },
 related(p){
  const t=this.t,r=p.related||{},has=permission=>CurrentUser.permissions.includes(permission);
  const links=(items,link,label)=>items?.length?'<ul class="sales-related-links">'+items.map(row=>'<li><a href="'+link(row)+'">'+esc(label(row))+'</a></li>').join('')+'</ul>':'<p>'+t('暂无关联单据','No linked documents')+'</p>';
  const loadingState=state=>t(...({
   OUTBOUND:['已正式出库','Formally Posted'],DRAFT:['草稿','Draft'],CANCELLED:['已取消','Cancelled'],
   LOADING:['装车中','Loading'],WAITING:['待匹配','Awaiting Match'],MATCHED:['已匹配','Matched']
  }[state]||[state,state]));
  const sections=[];
  if(has(this.co()?'co:read':'allocation:read')){
   const route=this.co()?'/receipts/':'/preparation/';
   const rows=(r.preparations||[]).map(row=>'<tr><td><a href="'+route+row.id+'">'+esc(row.batch_no)+'</a></td><td>'+
    esc(this.co()?CobaltUI.status(row.status):I18n.translate(V261.states[row.status]||row.status))+'</td></tr>');
   sections.push(['preparations','备货批次','Preparation Batches',rows.length?ExportLicenses.table([['备货批次号','Preparation Lot Number'],['状态','Status']],rows,'sales-related-preparations',true):'<p>'+t('暂无备货批次','No preparation batches')+'</p>']);
  }
  if(has('loading-plan:read')){
   const rows=(r.loading||[]).map(row=>'<tr><td><a href="/loading-plans/orders/'+row.id+'">'+esc(row.invoice_no||row.code)+'</a></td><td>'+esc(row.batch_no||'—')+'</td><td>'+esc(loadingState(row.status))+'</td></tr>');
   sections.push(['plans','装车计划','Loading Plans',rows.length?ExportLicenses.table([['计划号 / 发票号','Plan / Invoice No.'],['备货批次','Preparation Batch'],['状态','Status']],rows,'sales-related-loads',true):'<p>'+t('暂无关联单据','No linked documents')+'</p>']);
  }
  if(has('export-license:read'))sections.push(['licenses','出口许可证','Export Licenses',links(r.licenses,row=>'/export-licenses/'+row.id,row=>row.license_no||row.proforma_no)]);
  if(has('load:read'))sections.push(['packing','装箱单','Packing Lists',links(r.packing,row=>'/customs/packing-list/'+row.order_id,row=>row.document_no)]);
  sections.push(['approvals','审批记录','Approval History','<div class="business-toolbar"><a class="button secondary compact" href="/sales-plans/'+p.id+'?view=approval">'+t('查看完整审批记录','View Approval History')+'</a></div>']);
  return '<section class="panel sales-related" data-no-i18n><h2>'+t('关联单据与审批记录','Related Documents and Approvals')+'</h2>'+
   '<div class="sales-inline-actions" role="group" aria-label="'+t('关联单据与审批记录','Related Documents and Approvals')+'">'+
   sections.map(([id,z,e])=>'<a class="button secondary compact" href="#sales-related-'+id+'">'+t(z,e)+'</a>').join('')+'</div>'+
   sections.map(([id,z,e,html])=>id==='approvals'?'<div id="sales-related-approvals">'+html+'</div>':'<h3 id="sales-related-'+id+'">'+t(z,e)+'</h3>'+html).join('')+'</section>';
 },
 invoicePanel(plan){
  if(!Array.isArray(plan.posted_batches))return '';
  const t=this.t,rows=plan.posted_batches,title=t('正式出库与开票确认','Stock Issue and Invoice Confirmation');
  const search=plan.can_confirm_invoice?'<button type="button" class="button secondary" id="sales-history-find">'+
   t('核对历史装箱单','Review Historical Packing Lists')+'</button><button type="button" class="button secondary" id="sales-history-auto">'+
   t('自动关联历史装箱单','Auto-Link Historical Packing Lists')+'</button>':'';
  const seen=new Set(),workflow=plan.batch_month_transfers||{},pending=new Set((workflow.history||[]).filter(change=>change.state==='PENDING').map(change=>change.batch_id));
  const exportButton=plan.can_export_invoice_batches&&rows.length?'<button type="button" class="button secondary" id="sales-invoice-export">'+t('导出 Excel','Export Excel')+'</button>':'';
  const bulk=workflow.can_request&&rows.some(row=>!row.historical_source_id&&!pending.has(row.batch_id))
   ?'<button type="button" class="button secondary" id="sales-month-bulk" disabled>'+t('批量调整月份归属','Reassign Selected Batches')+'</button>':'';
  const headings=[['备货批次','Preparation Batch'],['车辆','Truck'],['出库净重','Stock Issue Net Weight'],['装车发票号','Shipment Invoice No.'],['装车日期','Loading Date'],['开票状态','Invoice Status'],['操作','Actions']];
  const cells=rows.map((row,index)=>{
   const invoice=row.invoice_no||row.source_invoice_no||'',edit=plan.can_confirm_invoice&&!row.confirmed_at&&!invoice;
   const number=edit?'<input id="sales-invoice-'+index+'" maxlength="160" aria-label="'+esc(t('发票号','Invoice Number')+' · '+row.batch_no)+'">':esc(invoice||'—');
   const state=row.confirmed_at?t('已确认','Confirmed'):t('待确认','Pending Confirmation');
   const actor=[row.confirmed_by_name,row.confirmed_at?BusinessTime.display(row.confirmed_at):null].filter(Boolean).join(' · ');
   const action=row.confirmed_at?esc(actor):
    plan.can_confirm_invoice?'<button type="button" class="button secondary compact" data-confirm-invoice="'+index+'">'+t('确认开票','Confirm Invoice')+'</button>':'—';
   const selectable=workflow.can_request&&!row.historical_source_id&&!pending.has(row.batch_id)&&!seen.has(row.batch_id);
   const batch=(selectable?'<input type="checkbox" data-sales-month-select="'+index+'" aria-label="'+esc(t('选择批次','Select Batch')+' '+row.batch_no)+'"> ':'')+esc(row.batch_no)+(row.historical_source_id?'<small>'+t('历史装箱单','Historical Packing List')+'</small>':'');
   const transfer=selectable
    ?'<button type="button" class="button secondary compact" data-sales-month-request="'+index+'">'+t('申请调整归属','Request Month Reassignment')+'</button>':'';
   if(!row.historical_source_id)seen.add(row.batch_id);
   const values=[batch,esc(row.truck_no||'—'),row.unknown_packages?'—':Sales468.weight(row.net_mt),number,esc(row.loading_date||'—'),state,action+transfer];
   return '<tr>'+values.map((value,i)=>'<td data-label="'+esc(t(...headings[i]))+'">'+value+'</td>').join('')+'</tr>';
  });
  const table=rows.length?ExportLicenses.table(headings,cells,'sales-invoice-table',true,{numeric:[2],actions:[6]}):
   '<p>'+t('暂无正式出库或已关联历史批次。','No posted or linked historical batches.')+'</p>';
  return '<section class="panel user-form" id="sales-invoice-batches" data-no-i18n><h2>'+title+'</h2><div class="business-toolbar">'+search+exportButton+bulk+'</div>'+
   '<p>'+t('销售确认开票后，该批次净重计入履约。','Net weight counts toward fulfilment after Sales confirms the invoice.')+'</p>'+table+this.batchMonthPanel(workflow.history||[])+'<p class="wms-feedback" id="sales-history-result" role="status"></p><p class="error" id="sales-invoice-error" role="alert"></p></section>';
 },
 batchMonthPanel(history){
  if(!history.length)return '';
  const t=this.t,headings=[['备货批次','Preparation Batch'],['原销售计划','Original Sales Plan'],['目标销售计划','Target Sales Plan'],['申请','Request'],['审批','Review']];
  const planLink=(id,code,month)=>'<a href="/sales-plans/'+esc(id)+'">'+esc(code)+' · '+esc(month)+'</a>';
  const rows=history.map((row,index)=>{
   const badge=({PENDING:t('待审批','Pending Review'),APPROVED:t('已通过','Approved'),REJECTED:t('已驳回','Rejected')})[row.state];
   const buttons=row.can_review?'<div class="business-toolbar"><button type="button" class="button primary compact" data-sales-month-review="'+index+'" data-decision="APPROVED">'+t('批准','Approve')+'</button><button type="button" class="button danger-outline compact" data-sales-month-review="'+index+'" data-decision="REJECTED">'+t('驳回','Reject')+'</button></div>':'';
   const review=esc(badge)+(row.reviewer?'<small>'+esc(row.reviewer)+' · '+esc(BusinessTime.display(row.reviewed_at))+'</small>':'')+(row.review_note?'<div>'+esc(row.review_note)+'</div>':'')+buttons;
   const requested=esc(row.reason)+'<small>'+esc(row.requester)+' · '+esc(BusinessTime.display(row.requested_at))+'</small>';
   const selection=row.can_review?'<input type="checkbox" data-sales-review-select="'+index+'" aria-label="'+esc(t('选择申请','Select Request')+' '+row.batch_no)+'"> ':'';
   return '<tr>'+[selection+esc(row.batch_no),planLink(row.source_plan_id,row.source_code,row.source_month),planLink(row.target_plan_id,row.target_code,row.target_month),requested,review]
    .map((value,i)=>'<td data-label="'+esc(t(...headings[i]))+'">'+value+'</td>').join('')+'</tr>';
  });
  return '<section id="sales-batch-month-transfers"><h3>'+t('批次月份归属调整','Batch Month Reassignment')+'</h3>'+
   (history.some(row=>row.can_review)?'<div class="business-toolbar"><button type="button" class="button primary" id="sales-month-bulk-review" data-decision="APPROVED" disabled>'+t('批准所选申请','Approve Selected Requests')+'</button></div>':'')+
   ExportLicenses.table(headings,rows,'sales-batch-month-table',true,{actions:[4]})+'</section>';
 },
 async requestBatchMonth(plan,rows,button){
  const [row]=rows;
  const t=this.t,path=this.base()+'/plans/'+plan.id+'/batch-month',error=$('sales-invoice-error');
  button.disabled=true;error.textContent='';
  try{
   const {items}=await API.request(path+'/options?'+new URLSearchParams({batch_id:row.batch_id}));
   if(!button.isConnected)return;
   if(!items.length){error.textContent=t('同一客户和合同下没有可选的其他月份销售计划。','No sales plan in another month is available for this customer and contract.');return;}
   dialog(t('申请调整批次月份归属','Request Batch Month Reassignment'),
    '<form id="sales-batch-month-form" class="user-form" data-no-i18n data-wms-validation><p>'+esc(rows.map(item=>item.batch_no).join(t('、',', ')))+' · '+esc(plan.code)+' · '+esc(plan.shipment_month)+'</p>'+
    '<label class="wms-field">'+t('目标月份及销售计划','Target Month and Sales Plan')+'<select name="target_plan_id" required><option value="">'+t('请选择','Select')+'</option>'+
    items.map(item=>'<option value="'+esc(item.id)+'">'+esc(item.shipment_month+' · '+item.code)+'</option>').join('')+'</select></label>'+
    '<label class="wms-field">'+t('调整原因','Reason for Reassignment')+'<textarea name="reason" maxlength="1000" required></textarea></label>'+
    '<p class="error wms-feedback" role="alert"></p><div class="business-toolbar wms-form-actions"><button class="button primary">'+t('提交审批','Submit for Review')+'</button></div></form>');
   const form=$('sales-batch-month-form');
   form.onsubmit=e=>UI46Pages.submit(e,async()=>{
    const {target_plan_id,reason}=Object.fromEntries(new FormData(form));
    await API.request(path+'/request',{method:'POST',body:{...(rows.length===1?{batch_id:row.batch_id}:{batch_ids:rows.map(item=>item.batch_id)}),target_plan_id,reason}});
    $('dialog').close();await this.form(plan.id);window.dispatchEvent(new Event('inventory-changed'));
   });
  }catch(err){if(error.isConnected)error.textContent=this.error(err);}finally{if(button.isConnected)button.disabled=false;}
 },
 async reviewBatchMonth(plan,changes,button){
  const [row]=changes;
  const t=this.t,decision=button.dataset.decision,reject=decision==='REJECTED',error=$('sales-invoice-error');
  let reason='';
  const rows=[[t('备货批次','Preparation Batch'),changes.map(item=>item.batch_no).join(t('、',', '))],[t('原销售计划','Original Sales Plan'),row.source_month+' · '+row.source_code],
   [t('目标销售计划','Target Sales Plan'),row.target_month+' · '+row.target_code]];
  if(!await OperationConfirm.ask({title:button.textContent,rows,comment:true,commentRequired:reject,
   commentLabel:t('审批说明','Review Note'),onComment:value=>{reason=value||'';}}))return;
  button.disabled=true;error.textContent='';
  try{
   await API.request(this.base()+'/plans/'+plan.id+'/batch-month/review',{method:'POST',body:{...(changes.length===1?{request_id:row.id}:{request_ids:changes.map(item=>item.id)}),decision,reason}});
   await this.form(plan.id);window.dispatchEvent(new Event('inventory-changed'));
  }catch(err){if(error.isConnected)error.textContent=this.error(err);}finally{if(button.isConnected)button.disabled=false;}
 },
 async historicalMatches(plan,button){
  const t=this.t,path=this.base()+'/plans/'+plan.id+'/historical-matches',error=$('sales-invoice-error');
  button.disabled=true;error.textContent='';
  try{
   const {items}=await API.request(path);
   if(!button.isConnected)return;
   const headings=[['装箱单号／批次','Packing List / Lot'],['发运日期','Shipping Date'],['车头／挂车','Truck / Trailer'],['派车月份／挂车','Dispatch Month / Trailer'],['操作','Actions']];
   const rows=items.map((item,index)=>{
    const ambiguous=item.dispatch_matches>1||item.source_matches>1;
    return '<tr><td>'+esc(item.document_no)+'<small>'+esc(item.batch_no||'—')+'</small></td><td>'+esc(item.shipping_date)+
     '</td><td>'+esc(item.source_truck)+' / '+esc([item.source_trailer,item.source_trailer_two].filter(Boolean).join(' / ')||'—')+'</td><td>'+esc(item.shipment_month)+' / '+esc(item.trailer_no||'—')+
     '</td><td><button type="button" class="button secondary" data-history-match="'+index+'">'+
     t(ambiguous?'核对趟次并关联':'确认关联',ambiguous?'Verify and Link Trip':'Confirm Link')+'</button></td></tr>';
   });
   dialog(t('历史装箱单匹配结果','Historical Packing List Matches'),'<div data-no-i18n>'+
    (rows.length?ExportLicenses.table(headings,rows,'sales-history-table',true,{actions:[4]}):
     '<p>'+t('没有找到与车头、挂车及客户或合同相符、可关联的历史装箱单。','No available historical packing list matches the vehicle and customer or contract.')+'</p>')+
    '<p class="error" id="sales-history-error" role="alert"></p></div>');
   for(const action of document.querySelectorAll('[data-history-match]'))action.onclick=async()=>{
    const row=items[Number(action.dataset.historyMatch)],error=$('sales-history-error');
    if(!await OperationConfirm.ask({title:t('已核对原始装箱单，本次派车与这张单据属于同一趟？','Does the original packing list confirm that this dispatch is the same trip?'),
     rows:[[t('装箱单号','Packing List No.'),row.document_no],[t('发运日期','Shipping Date'),row.shipping_date],
      [t('派车月份','Dispatch Month'),row.shipment_month],[t('车牌号','Truck Plate'),row.truck_no]]}))return;
    action.disabled=true;error.textContent='';
    try{await API.request(path,{method:'POST',body:{source_id:row.source_id,dispatch_id:row.dispatch_id,verified_trip:true}});$('dialog').close();await this.form(plan.id);}
    catch(e){error.textContent=e.message;action.disabled=false;}
   };
  }catch(e){error.textContent=e.message;}
  finally{button.disabled=false;}
 },
 bindInvoices(plan){
  for(const button of document.querySelectorAll('[data-sales-month-request]'))button.onclick=()=>this.requestBatchMonth(plan,[plan.posted_batches[Number(button.dataset.salesMonthRequest)]],button);
  for(const button of document.querySelectorAll('[data-sales-month-review]'))button.onclick=()=>this.reviewBatchMonth(plan,[plan.batch_month_transfers.history[Number(button.dataset.salesMonthReview)]],button);
  const t=this.t;
  const bindSelection=(id,attr,items,run)=>{
   const button=$(id);
   if(!button)return;
   const inputs=[...document.querySelectorAll('['+attr+']')];
   const selected=()=>inputs.filter(input=>input.checked).map(input=>items[Number(input.getAttribute(attr))]);
   for(const input of inputs)input.onchange=()=>{button.disabled=!selected().length;};
   button.onclick=()=>{
    const rows=selected(),error=$('sales-invoice-error');
    if(rows.length>100){error.textContent=t('每次请选择 1 至 100 个不同批次','Select 1 to 100 different batches at a time');return;}
    if(attr==='data-sales-review-select'&&rows.some(row=>row.source_plan_id!==rows[0].source_plan_id||row.target_plan_id!==rows[0].target_plan_id)){
     error.textContent=t('请选择原计划与目标计划相同的申请一起审批','Select requests with the same original and target plans');return;
    }
    if(rows.length)run.call(this,plan,rows,button);
   };
  };
  bindSelection('sales-month-bulk','data-sales-month-select',plan.posted_batches,this.requestBatchMonth);
  bindSelection('sales-month-bulk-review','data-sales-review-select',plan.batch_month_transfers?.history,this.reviewBatchMonth);
  const exportButton=$('sales-invoice-export');
  if(exportButton)exportButton.onclick=async()=>{
   const error=$('sales-invoice-error');
   exportButton.disabled=true;error.textContent='';
   try{await Control.download(this.base()+'/plans/'+plan.id+'/posted-batches/export',plan.code+'-stock-issues.xlsx');}
   catch(e){if(error.isConnected)error.textContent=this.error(e);}
   finally{exportButton.disabled=false;}
  };
  const history=$('sales-history-find');
  if(history)history.onclick=()=>this.historicalMatches(plan,history);
  const automatic=$('sales-history-auto');
  if(automatic)automatic.onclick=async()=>{
   const error=$('sales-invoice-error');automatic.disabled=true;error.textContent='';
   try{
    const result=await API.request(this.base()+'/plans/'+plan.id+'/historical-matches',{method:'POST',body:{automatic:true},idempotencyKey:crypto.randomUUID()});
    if(!automatic.isConnected)return;
    if(result.linked)await this.form(plan.id);
    const message=$('sales-history-result');
    if(message)message.textContent=DispatchTransport.historicalSummary(result);
   }catch(e){if(error.isConnected)error.textContent=e.message;}
   finally{automatic.disabled=false;}
  };
  for(const button of document.querySelectorAll('[data-confirm-invoice]'))button.onclick=async()=>{
   const index=Number(button.dataset.confirmInvoice),row=plan.posted_batches[index],error=$('sales-invoice-error'),input=$('sales-invoice-'+index);
   const invoice_no=row.source_invoice_no||input?.value.trim();error.textContent='';
   if(!invoice_no){error.textContent=t('请填写发票号。','Enter the invoice number.');input?.focus();return;}
   if(!await OperationConfirm.ask({title:button.textContent,rows:[[t('备货批次','Preparation Batch'),row.batch_no],[t('发票号','Invoice Number'),invoice_no]]}))return;
   button.disabled=true;
   try{await API.request(this.base()+'/plans/'+plan.id+'/confirm-invoice',{method:'POST',body:{loading_id:row.loading_id,batch_id:row.batch_id,invoice_no}});await this.form(plan.id);}
   catch(e){error.textContent=e.message;button.disabled=false;}
  };
 },
 async list(){const q=new URLSearchParams(location.search),[d,o]=await Promise.all([API.request(this.base()+'/plans?'+q),API.request(this.base()+'/options')]),t=this.t;
  this.page(t('销售管理','Sales Plans'),`<div class="business-toolbar">${this.canCreate()?'<a class="button primary" href="/sales-plans/new">'+t('新建销售计划','New Sales Plan')+'</a>':''}</div><form id="ux10-sales-filter" class="filters"><div class="form-grid ux10-four-filters"><label>${t('计划号搜索','Plan Number')}<input name="search" maxlength="160" value="${esc(q.get('search')||'')}"></label><label>${t('发运月份','Shipment Month')}<input name="shipment_month" type="month" value="${esc(q.get('shipment_month')||'')}"></label><label>${t('客户','Customer')}<select name="customer_id"><option value="">${t('全部','All')}</option>${o.customers.map(c=>'<option value="'+c.id+'" '+(q.get('customer_id')===c.id?'selected':'')+'>'+esc(c.name)+'</option>').join('')}</select></label><label>${t('计划状态','Plan Status')}<select name="status"><option value="">${t('全部','All')}</option>${[['PENDING','待销售经理审批','Pending Sales Review'],['COMMERCE_PENDING','待商务部经理审批','Pending Commercial Review'],['REJECTED','已驳回','Rejected'],['CANCELLED','已取消','Cancelled'],['OPEN','执行中','Open'],['CLOSED','已关闭','Closed']].map(([s,z,e])=>'<option value="'+s+'" '+(q.get('status')===s?'selected':'')+'>'+t(z,e)+'</option>').join('')}</select></label></div><div class="business-toolbar"><button class="button secondary">${t('查询','Search')}</button><a class="button secondary" href="/sales-plans">${t('重置筛选','Reset Filters')}</a></div></form>${CobaltSalesUI.table([['销售计划号','Plan No.'],['客户','Customer'],['合同号','Contract No.'],['发运月份','Shipment Month'],['计划发运数量（吨）','Planned MT'],['计划状态','Plan Status'],['操作','Actions']],d.items.map(p=>'<tr><td><a data-no-i18n href="/sales-plans/'+p.id+'">'+esc(p.code)+'</a></td><td data-no-i18n>'+esc(p.customer_name)+'</td><td data-no-i18n>'+esc(p.contract_no||'—')+'</td><td>'+esc(p.shipment_month||'—')+'</td><td>'+PlanDisplay.format(p.target_weight)+'</td><td>'+this.state(p)+'</td><td><a class="button secondary compact" href="/sales-plans/'+p.id+'">'+t('查看详情','Details')+'</a> '+(this.canEdit(p)?'<a class="button secondary compact" href="/sales-plans/'+p.id+'/edit">'+t('编辑','Edit')+'</a> ':'')+(['APPROVED','LEGACY'].includes(p.approval_state)&&CurrentUser.permissions.includes('dispatch:read')?'<a class="button secondary compact" href="/sales-plans/'+p.id+'/dispatch">'+t('派车管理','Dispatch')+'</a>':'')+'</td></tr>'),'ux10-sales-table')}${CobaltStockUI.pager(d.page,d.total,d.page_size)}`);
  $('ux10-sales-filter').onsubmit=e=>{e.preventDefault();Router.go('/sales-plans?'+new URLSearchParams(new FormData(e.target)));};CobaltStockUI.bindPager(d);ProductContext.dirty=false;
 },
 async form(id,editing=false){const t=this.t,co=this.co(),o=await API.request(this.base()+'/options'),p=id?await API.request(this.base()+'/plans/'+id):{},write=id?editing&&this.canEdit(p):this.canCreate();this.record=p;if(p.contract_id&&!o.contracts.some(k=>k.id===p.contract_id))o.contracts.push({id:p.contract_id,project_id:p.project_id,customer_id:p.customer_id,contract_no:p.contract_no});
  const field=(name,z,en,value='',type='text',required=true)=>`<label>${t(z,en)}<input name="${name}" type="${type}" value="${esc(value??'')}" ${required?'required':''} maxlength="1000" ${type==='number'?'min="1" step="1"':''}></label>`;
  this.page(id?t('销售计划详情','Sales Plan Details'):t('新建销售计划','New Sales Plan'),`${id?this.planIdentity(p,`<a class="button secondary" data-wms-back href="/sales-plans">${t('返回计划查询','Back to Sales Plans')}</a>${id&&p.status==='OPEN'&&['APPROVED','LEGACY'].includes(p.approval_state)&&CurrentUser.permissions.includes('plan:write')&&(p.approval_state==='LEGACY'||p.created_by===CurrentUser.id)?'<button id="ux10-plan-close" class="button secondary">'+t('关闭计划','Close Plan')+'</button>':''}${id&&this.canEdit(p)&&!editing?'<a class="button secondary" href="/sales-plans/'+id+'/edit">'+t('编辑','Edit')+'</a>':''}`):''}${id&&!write?'<details class="panel sales-plan-fields"><summary>'+t('更多计划资料','Additional Plan Information')+'</summary>':'<section class="panel sales-plan-fields">'}<form id="ux10-plan-form" class="user-form"><fieldset ${write?'':'disabled'}><div class="form-grid"><label>${t('项目','Project')}<select name="project_id" required ${id?'disabled':''}>${o.projects.map(x=>'<option value="'+x.id+'" '+(x.id===p.project_id?'selected':'')+'>'+esc(I18n.translate(x.name,true))+'</option>').join('')}</select></label>${co&&id?'<label>'+t('仓库','Warehouse')+'<select name="warehouse_id" disabled></select></label>':''}<label>${t('客户','Customer')}<select name="customer_id" required ${id?'disabled':''}></select></label><label>${t('合同号','Contract No.')}<select name="contract_id" required ${id?'disabled':''}></select></label>${field(co?'shipment_month':'preparation_month','发运月份','Shipment Month',p.shipment_month,'month')}${field('target_weight','计划发运数量（吨）','Planned Shipment Quantity (MT)',p.target_weight)}${co?field('planned_metal_mt','预计ARECOMS金属吨','Planned ARECOMS MT',p.planned_metal_mt,'text',false)+field('planned_vehicle_count','计划车辆数量','Planned Vehicles',p.planned_vehicle_count,'number')+(id?field('destination','目的地','Destination',p.destination,'text',false):''):field('quantity_tolerance','溢短装（%）','Quantity Tolerance (%)',p.quantity_tolerance)}${write&&p.approval_state==='LEGACY'?'<label>'+t('计划状态','Plan Status')+'<select name="status"><option value="OPEN" '+(p.status==='OPEN'?'selected':'')+'>'+t('执行中','Open')+'</option><option value="CLOSED" '+(p.status==='CLOSED'?'selected':'')+'>'+t('已关闭','Closed')+'</option></select></label>':''}</div><label>${t('备注','Remarks')}<textarea name="remark" maxlength="${co?1000:500}">${esc(p.remark||'')}</textarea></label><p id="ux10-plan-error" class="error" role="alert"></p>${write?'<button class="button primary">'+t(p.id?'保存并重新提交审批':'提交销售经理审批','Submit for Sales Approval')+'</button>':''}</fieldset></form>${id&&!write?'</details>':'</section>'}${id&&!editing?this.invoicePanel(p):''}${id?this.reviewPanel(p)+this.related(p):`<div class="business-toolbar"><a class="button secondary" href="/sales-plans">${t('返回销售管理','Back to Sales Plans')}</a>${id&&p.status==='OPEN'&&['APPROVED','LEGACY'].includes(p.approval_state)&&CurrentUser.permissions.includes('plan:write')&&(p.approval_state==='LEGACY'||p.created_by===CurrentUser.id)?'<button id="ux10-plan-close" class="button secondary">'+t('关闭计划','Close Plan')+'</button>':''}${id&&this.canEdit(p)&&!editing?'<a class="button secondary" href="/sales-plans/'+id+'/edit">'+t('编辑','Edit')+'</a>':''}</div>`}`,true);
  const f=$('ux10-plan-form'),setContracts=()=>{f.elements.contract_id.innerHTML='<option value="">'+t('请选择','Select')+'</option>'+o.contracts.filter(k=>k.project_id===f.elements.project_id.value&&k.customer_id===f.elements.customer_id.value).map(k=>'<option value="'+k.id+'" '+(k.id===p.contract_id?'selected':'')+'>'+esc(k.contract_no)+'</option>').join('');},setProject=()=>{const project=f.elements.project_id.value;f.elements.customer_id.innerHTML='<option value="">'+t('请选择','Select')+'</option>'+o.customers.filter(c=>c.project_id===project&&(c.active||c.id===p.customer_id)).map(c=>'<option value="'+c.id+'" '+(c.id===p.customer_id?'selected':'')+'>'+esc(c.name)+'</option>').join('');if(co&&f.elements.warehouse_id)f.elements.warehouse_id.innerHTML=o.warehouses.filter(w=>w.project_id===project).map(w=>'<option value="'+w.id+'" '+(w.id===p.warehouse_id?'selected':'')+'>'+esc(I18n.translate(w.name,true))+'</option>').join('');setContracts();};setProject();f.elements.project_id.onchange=setProject;f.elements.customer_id.onchange=setContracts;
  const draftKey=ProductContext.code+location.pathname;if(write&&this.draft?.key===draftKey){for(const [k,v]of Object.entries(this.draft.values))if(f.elements[k])f.elements[k].value=v;setProject();for(const [k,v]of Object.entries(this.draft.values))if(f.elements[k])f.elements[k].value=v;setContracts();if(f.elements.contract_id)f.elements.contract_id.value=this.draft.values.contract_id;}
  PlanDisplay.bind(f.elements.target_weight);f.addEventListener('input',()=>{ProductContext.dirty=true;this.draft={key:draftKey,values:Object.fromEntries([...f.elements].filter(e=>e.name).map(e=>[e.name,e.name==='target_weight'?PlanDisplay.raw(e):e.value])),version:this.draft?.key===draftKey?this.draft.version:p.version};});
  f.onsubmit=async e=>{e.preventDefault();if(!write)return;e.submitter.disabled=true;try{const b=Object.fromEntries([...f.elements].filter(e=>e.name).map(e=>[e.name,e.name==='target_weight'?PlanDisplay.raw(e):e.value]));b.target_weight=PlanDisplay.raw(f.elements.target_weight);if(co){b.planned_vehicle_count=Number(b.planned_vehicle_count);b.status=b.status||p.status||'OPEN';}if(id)b.version=this.draft?.key===draftKey?this.draft.version:p.version;const r=await API.request((co?'/cobalt/sales/plans':'/plans')+(id?'/'+id:''),{method:id&&!co?'PATCH':'POST',body:b});this.draft=null;ProductContext.dirty=false;await Router.go('/sales-plans/'+r.id);}catch(err){$('ux10-plan-error').textContent=this.error(err);}finally{if(e.submitter.isConnected)e.submitter.disabled=false;}};
  for(const b of document.querySelectorAll('[data-sales-review]'))b.onclick=async()=>{const reason=$('ux10-review-reason').value;if(b.dataset.salesReview==='REJECTED'&&!reason.trim()){$('ux10-review-error').textContent=t('驳回必须填写原因','A rejection reason is required');return;}if(!await OperationConfirm.ask({title:b.textContent,rows:[[t('销售计划号','Plan No.'),p.code],[t('客户','Customer'),p.customer_name]]}))return;b.disabled=true;try{await API.request(this.base()+'/plans/'+id+'/review',{method:'POST',body:{version:p.approval_version,decision:b.dataset.salesReview,reason}});ProductContext.dirty=false;await this.form(id);}catch(e){$('ux10-review-error').textContent=this.error(e);b.disabled=false;}};
  if($('ux10-plan-close'))$('ux10-plan-close').onclick=async()=>{if(!await OperationConfirm.ask({title:t('关闭计划','Close Plan'),rows:[[t('销售计划号','Plan No.'),p.code]],note:t('关闭后不再新增派车或备货，历史记录保留。','No new dispatch or preparation after closing. History is retained.')}))return;try{await API.request(this.base()+'/plans/'+id+'/close',{method:'POST',body:{version:p.version}});await this.form(id);}catch(e){notify(this.error(e));}};
  if($('sales-plan-cancel'))$('sales-plan-cancel').onclick=()=>{
   dialog(t('取消销售计划','Cancel Sales Plan'),'<form class="user-form" id="sales-cancel-form"><label>'+
    t('取消原因','Cancellation Reason')+'<textarea name="reason" required maxlength="1000"></textarea></label>'+
    '<p class="error" role="alert"></p><div class="business-toolbar"><button class="button danger-outline">'+t('确认取消','Confirm Cancellation')+'</button></div></form>');
   $('sales-cancel-form').onsubmit=e=>UI46Pages.submit(e,async()=>{
    await API.request(this.base()+'/plans/'+id+'/cancel',{method:'POST',
     body:{version:p.approval_version,reason:e.target.elements.reason.value}});
    $('dialog').close();this.draft=null;ProductContext.dirty=false;await this.form(id);
   });
  };
  this.bindInvoices(p);ProductContext.dirty=false;window.BusinessWorkflow?.mountSales(p);const workflow=$('page-content').querySelector('.ux10-workflow');if(workflow&&$('sales-related-approvals'))$('sales-related-approvals').prepend(workflow);
 },
 async preparations(){const q=new URLSearchParams(location.search),d=await API.request('/cobalt/sales-workflow/preparations?'+q),t=this.t,s=d.summary,cards=[['草稿','Draft',s.draft,'status=DRAFT'],['待现场审核','Site Review',s.site_pending,'status=SITE_PENDING'],['待生产审核','Production Review',s.production_pending,'status=PRODUCTION_PENDING'],['备货作业中','Preparing',s.preparing,'status=RECEIVED&work_status=PREPARING'],['待完工审核','Completion Review',s.review,'status=RECEIVED&work_status=PENDING_COMPLETION_REVIEW'],['已完成备货','Prepared',s.completed,'status=RECEIVED&work_status=COMPLETED']];
  CobaltUI.page(t('备货管理','Preparation'),`<section class="v34-kpi-grid ux10-preparation-stats" aria-label="${t('授权范围内备货统计','Preparation Totals in Your Scope')}">${cards.map(([z,e,v,href])=>'<a class="v34-kpi" href="/preparation?'+href+'"><span>'+t(z,e)+'</span><strong>'+v+'</strong></a>').join('')}</section><div class="business-toolbar">${CobaltUI.can('co:create')?'<a class="button primary" href="/preparation/new">'+t('新建备货单','New Preparation')+'</a>':''}<a class="button secondary" href="/preparation">${t('全部备货','All Preparations')}</a></div><form id="ux10-co-prep-filter" class="filters"><label>${t('单据状态','Status')}<select name="status"><option value="">${t('全部','All')}</option>${Object.keys(CobaltUI.states).map(x=>'<option value="'+x+'" '+(q.get('status')===x?'selected':'')+'>'+CobaltUI.status(x)+'</option>').join('')}</select></label><label>${t('作业状态','Work Status')}<select name="work_status"><option value="">${t('全部','All')}</option>${['PREPARING','PENDING_COMPLETION_REVIEW','COMPLETED'].map(x=>'<option value="'+x+'" '+(q.get('work_status')===x?'selected':'')+'>'+CobaltWorkUI.status(x)+'</option>').join('')}</select></label><button class="button secondary">${t('查询','Search')}</button></form>${CobaltSalesUI.table([['备货单号','Order No.'],['备货批次','Preparation Batch'],['业务日期','Business Date'],['袋数','Bags'],['预计净重（kg）','Expected Net (kg)'],['单据状态','Status'],['作业状态','Work Status']],d.items.map(p=>'<tr><td><a href="/preparation/'+p.id+'">'+esc(p.document_no)+'</a></td><td data-no-i18n>'+esc(p.preparation_batch_no)+'</td><td>'+esc(p.business_date)+'</td><td>'+p.bag_count+'</td><td>'+Number(p.expected_net_kg).toLocaleString()+'</td><td>'+CobaltUI.status(p.status)+'</td><td>'+(p.work_status?CobaltWorkUI.status(p.work_status):'—')+'</td></tr>'),'ux10-preparation-list')}${CobaltStockUI.pager(d.page,d.total,d.page_size)}`);$('ux10-co-prep-filter').onsubmit=e=>{e.preventDefault();Router.go('/preparation?'+new URLSearchParams(new FormData(e.target)));};CobaltStockUI.bindPager(d);ProductContext.dirty=false;
 }
};
const ux10SalesShow=Router.performShow.bind(Router);
Router.performShow=async function(...args){const p=location.pathname;if((/^\/sales-plans(?:\/(?:new|[0-9a-f-]{36}(?:\/edit)?))?$/.test(p)||p==='/preparation'&&SalesReviewUI.co())&&!new URLSearchParams(location.search).has('management')){this.current=p;this.rendering=true;try{if(p==='/preparation')await SalesReviewUI.preparations();else if(p==='/sales-plans')await SalesReviewUI.list();else await SalesReviewUI.form(p.endsWith('/new')?null:p.split('/')[2],p.endsWith('/edit'));I18n.apply();}finally{this.rendering=false;}return;}return ux10SalesShow(...args);};
Object.assign(Accounts.permissionLabels,{'plan:approve':'销售经理审批销售计划','plan:commerce-approve':'商务部经理终审销售计划'});
Object.assign(TRANSLATIONS.en,{'商务部经理终审销售计划':'Final Sales Plan Review as Commercial Department Manager','销售经理审批销售计划':'Review Sales Plans as Sales Manager','客户地址':'Customer Address','客户邮箱':'Customer Email','客户联系方式':'Contact Details'});
CobaltSalesUI.list=()=>SalesReviewUI.list();CobaltSalesUI.planForm=id=>SalesReviewUI.form(id,location.pathname.endsWith('/edit'));CobaltUI.list=()=>SalesReviewUI.preparations();
