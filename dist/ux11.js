'use strict';
// One current page and navigation model for every authorized account.
// Product navigation is owned by navigation.js.
window.UnifiedOutbound={
 t:(z,e)=>I18n.label(z,e),co:()=>!ProductContext.isCopper(),can:p=>CurrentUser.permissions.includes(p),base(){return (this.co()?'/cobalt':'')+'/outbound-workspace';},
 copperState(code,row){
  if(code!=='DEPARTED_PENDING')return I18n.translate(V26.states[code]||Flow.names[code]||code,true);
  if(!row)return this.t('待出库审批','Awaiting Stock Issue Approval');
  return row.logistics_review_by?this.t('待出库终审','Awaiting Final Stock Issue Approval'):
   this.t('待物流经理审核','Pending Logistics Manager Review');
 },
 toolbar(back=false){const t=this.t,create=this.co()?this.can('load:write')&&this.can('loading-plan:write')&&this.can('loading-plan:match'):this.can('load:write')&&this.can('loading-plan:read')&&this.can('loading-plan:match');return '<div class="business-toolbar ux11-outbound-tools">'+(back?'<a class="button secondary" href="/outbounds">'+t('返回出库管理','Back to Stock Issue')+'</a>':'')+(create?'<a class="button primary" id="ux11-new-load" href="'+(this.co()?'/loading-plans/new?create_order=1':'/outbounds/loads/new')+'">'+t('新建装车单','New Loading Order')+'</a>':'')+(this.can('system:manage')?'<a class="button secondary" id="ux11-weight-settings" href="/outbounds/weight-settings">'+t('车辆净重预警设置','Truck Net Weight Settings')+'</a>':'')+'</div>';},
 query(q,co){
  return new URLSearchParams({page:q.get('page')||1,search:q.get('search')||'',customer_id:q.get('customer_id')||'',
   [co?'state':'status']:q.get('state')||q.get('status')||'',document_status:q.get('document_status')||'',created_date:q.get('created_date')||''});
 },
 filter(q,d,states,id='ux11-outbound-filter'){
  const t=this.t,all=t('全部','All');
  const options=(rows,selected)=>'<option value="">'+all+'</option>'+rows.map(([value,label])=>
   '<option value="'+esc(value)+'"'+(value===selected?' selected':'')+'>'+esc(label)+'</option>').join('');
  return `<form id="${id}" class="filters wms-filter-row wms-compact-filters outbound-list-filter${id==='op-filter'?' op-filter':''}" data-v34-reset="true">
   <label class="outbound-search">${t('批次 / 车牌 / 装箱单号','Lot / Truck / Packing List No.')}<input name="search" maxlength="160" value="${esc(q.get('search')||'')}"></label>
   <label>${t('客户','Customer')}<select name="customer_id">${options((d.customer_options||[]).map(c=>[c.id,c.name]),q.get('customer_id'))}</select></label>
   <label>${t('业务状态','Workflow Status')}<select name="state">${options(states,q.get('state')||q.get('status'))}</select></label>
   <label>${t('单据状态','Document Status')}<select name="document_status">${options([['MISSING',t('未生成','Not Generated')],['GENERATED',t('已生成','Generated')]],q.get('document_status'))}</select></label>
   <label class="outbound-date">${t('创建日期','Created Date')}<input type="date" name="created_date" value="${esc(q.get('created_date')||'')}"></label>
   <div class="wms-filter-actions"><button class="button primary">${t('查询','Search')}</button><a class="button secondary" data-wms-reset href="/outbounds">${t('重置','Reset')}</a></div></form>`;
 },
 pendingMatch(count){return '<div data-pending-loading-matches><span>'+this.t('待匹配装车计划数','Loading Plans Awaiting Match')+'</span><strong>'+count+'</strong></div>';},
 async list(){const co=this.co(),t=this.t,q=new URLSearchParams(location.search);if(q.get('view')==='shipments'){q.delete('view');q.set('state','OUTBOUND');history.replaceState({},'','/outbounds?'+q);}const query=this.query(q,co),d=await API.request(this.base()+'?'+query),states=co?['WAITING','LOADING','REVIEW_PENDING','LOADED','DEPARTED','OUTBOUND_PENDING','LOGISTICS_APPROVED','OUTBOUND_CORRECTION','OUTBOUND','CANCELLED']:['PENDING','REJECTED','READY','DEPARTED_PENDING','DEPARTED_CORRECTION','OUTBOUND','REVERSED','CANCELLED'],state=(code,row)=>co?CobaltExecutionUI.state(code):this.copperState(code,row);
 Router.page(t('出库管理','Stock Issue'),'<div class="ux11-outbound">'+this.toolbar()+(Number.isInteger(d.pending_loading_match_count)?'<div class="op-stats op-stats-loading-match is-standalone">'+this.pendingMatch(d.pending_loading_match_count)+'</div>':'')+this.filter(q,d,states.map(s=>[s,state(s)]))+CobaltSalesUI.table([['装车单号','Loading Order'],['装箱单号','Packing List No.'],['Lot / 备货批次','Lot / Preparation Batch'],['客户','Customer'],['合同号','Contract'],['车牌','Truck'],[co?'袋数':'捆包数',co?'Bags':'Bundles'],['净重（MT）','Net (MT)'],['业务状态','Workflow Status'],['操作','Actions']],d.items.map(r=>{const id=co?r.order_id:r.id,s=co?r.state:r.workflow_state||r.status,detail=r.historical_import?r.href:co?'/outbounds/'+id:'/outbounds/loads/'+id,label=state(s,r);return '<tr><td><a data-no-i18n href="'+detail+'">'+esc(r.code)+'</a></td><td data-no-i18n>'+esc(r.packing_list_no||r.document_no||'—')+'</td><td data-no-i18n>'+esc(co?r.preparation_batch_no:r.lot_no||'—')+'</td><td data-no-i18n>'+esc(r.customer_name)+'</td><td data-no-i18n>'+esc(r.contract_no||'—')+'</td><td data-no-i18n>'+esc(co?r.transport_snapshot.truck_no:r.shipping_vehicle_no||r.vehicle_no)+'</td><td>'+(co?r.bag_count:r.bundle_count)+'</td><td>'+(co?CobaltLoadingUI.mt(r.actual_net_kg):r.total_net_weight===null?'—':Tonnes.format(r.total_net_weight))+'</td><td>'+(s==='REVERSED'?'<span class="op-badge reversed">'+esc(label)+'</span>':esc(label))+'</td><td class="ux11-row-actions"><a class="button secondary compact" href="'+detail+'">'+(r.historical_import?t('查看详情','View Details'):t('详情 / 审批 / 更正','Details / Review / Correct'))+'</a>'+'</td></tr>';}),'ux11-outbound-table')+CobaltStockUI.pager(d.page,d.total,d.page_size||50)+'</div>');
 $('ux11-outbound-table').dataset.v34Server='true';$('ux11-outbound-filter').onsubmit=e=>{e.preventDefault();Router.go('/outbounds?'+new URLSearchParams(new FormData(e.target)));};CobaltStockUI.bindPager({...d,page_size:d.page_size||50});ProductContext.dirty=false;
 },
 async templates(){if(!this.co())return OutboundCenter.templates();const t=this.t,d=await API.request(this.base()+'/templates');this.templateData=d;Router.page(t('装箱单模板修改','Packing List Template'),CustomsWorkspace.nav('templates')+`<p>${t('当前模板版本','Current Template Revision')}：r${d.revision}</p><form id="ux11-template-form" class="user-form"><div class="form-grid">${d.fields.map(f=>'<label>'+esc(I18n.translate(f.label,true))+'<small data-no-i18n>'+f.address+'</small><textarea name="cell_'+f.address+'" maxlength="2000">'+esc(f.value)+'</textarea></label>').join('')}</div><label>${t('修改原因','Reason')}<textarea name="reason" required minlength="5" maxlength="1000"></textarea></label><p class="error" id="ux11-settings-error" role="alert"></p><div class="business-toolbar"><button type="button" id="ux11-template-preview" class="button secondary">${t('预览模板','Preview Template')}</button><button class="button primary">${t('保存并启用','Save and Activate')}</button><button type="button" id="ux11-template-reset" class="button secondary">${t('恢复原始模板','Restore Original Template')}</button></div></form><details><summary>${t('模板修改历史','Template History')}</summary>${d.history.map(h=>'<p data-no-i18n>r'+h.revision+' · '+esc(h.created_by_name)+' · '+esc(h.reason)+' <button class="button secondary" data-ux11-restore="'+h.id+'">'+t('恢复此版本','Restore This Revision')+'</button></p>').join('')||t('暂无修改','No Changes')}</details><div id="packing-list-preview" class="packing-list-preview"></div>`);const form=$('ux11-template-form'),values=()=>Object.fromEntries(d.fields.map(f=>[f.address,form.elements['cell_'+f.address].value])),save=async(extra,b)=>{b.disabled=true;try{const reason=form.elements.reason.value;if(reason.trim().length<5)throw Error(t('修改原因至少5个字','Enter at least 5 characters for the reason'));if(!await OperationConfirm.ask({title:t('启用本产品模板','Activate Product Template'),note:reason}))return;await API.request(this.base()+'/templates',{method:'POST',body:{version:this.templateData.version,reason,...extra}});ProductContext.dirty=false;await this.templates();}catch(e){$('ux11-settings-error').textContent=e.message;}finally{if(b.isConnected)b.disabled=false;}};form.onsubmit=e=>{e.preventDefault();save({fields:values()},e.submitter);};$('ux11-template-reset').onclick=e=>save({restore_original:true},e.target);for(const b of document.querySelectorAll('[data-ux11-restore]'))b.onclick=()=>save({restore_id:b.dataset.ux11Restore},b);$('ux11-template-preview').onclick=async()=>{try{const r=await API.request(this.base()+'/templates/preview',{method:'POST',body:{version:this.templateData.version,fields:values()}});Shipping.drawPreview(r.layout);}catch(e){$('ux11-settings-error').textContent=e.message;}};ProductContext.dirty=false;
 },
 async weightSettings(){if(!this.co())return InventoryControl.settings();const t=this.t,d=await API.request(this.base()+'/weight-settings');this.weightData=d;Router.page(t('车辆净重预警设置','Truck Net Weight Settings'),this.toolbar(true)+`<p>${t('优先采用本车派车记录的预计装载实物吨数；未填写时采用本产品后备阈值。超限仅提示，不阻断审批；留空表示不设后备阈值。','Use the vehicle’s dispatch capacity first, then this product’s fallback limit. Warnings do not block approval. Leave blank for no fallback limit.')}</p><form id="ux11-weight-form" class="user-form"><label>${t('后备净重预警阈值（吨）','Fallback Net Limit (MT)')}<input name="fallback_net_tonnes" type="number" min="0.0001" max="1000" step="0.0001" value="${esc(d.fallback_net_tonnes||'')}"></label><label>${t('修改原因','Reason')}<textarea name="reason" required maxlength="1000"></textarea></label><p id="ux11-settings-error" class="error" role="alert"></p><button class="button primary">${t('保存设置','Save Settings')}</button></form>`);$('ux11-weight-form').onsubmit=async e=>{e.preventDefault();e.submitter.disabled=true;try{const b=Object.fromEntries(new FormData(e.target));await API.request(this.base()+'/weight-settings',{method:'PATCH',body:{...b,fallback_net_tonnes:b.fallback_net_tonnes||null,version:this.weightData.version}});ProductContext.dirty=false;await this.weightSettings();}catch(err){$('ux11-settings-error').textContent=err.message;e.submitter.disabled=false;}};ProductContext.dirty=false;
 },
 async language(){const path=location.pathname,f=$('ux11-template-form')||$('ux11-weight-form'),values=f?Object.fromEntries([...f.elements].filter(e=>e.name).map(e=>[e.name,e.value])):null,dirty=ProductContext.dirty,version=$('ux11-template-form')?this.templateData?.version:this.weightData?.version;if(path==='/outbounds/templates')await this.templates();else if(path==='/outbounds/weight-settings')await this.weightSettings();else return this.list();if(values){const next=$(f.id);for(const [k,v]of Object.entries(values))if(next?.elements[k])next.elements[k].value=v;if(dirty){if(path.endsWith('/templates'))this.templateData.version=version;else this.weightData.version=version;}}ProductContext.dirty=dirty;}
};
window.LoadCorrections={
 t:UnifiedOutbound.t,
 async mount(id,load){
  const path=location.pathname;
  const {items:records,prepared_locations:locations,loading_plan_id:plan,can_correct_rejected_load:canCorrectRejectedLoad}=await API.request('/outbound-workspace/orders/'+id+'/corrections');
  if(path!==location.pathname)return;
  const t=this.t,active=records.find(r=>['REQUESTED','AUTHORIZED','RETURN_VERIFIED'].includes(r.status));
  const returned=records.some(r=>r.kind!=='VEHICLE'&&r.status==='APPLIED');
  const ended=returned||load.status==='REVERSED'||load.status==='CANCELLED'&&!canCorrectRejectedLoad;
  const kind=load.workflow_state==='OUTBOUND'?'RETURN_OUTBOUND':
   ['PENDING','READY','REJECTED','DEPARTED_PENDING','DEPARTED_CORRECTION'].includes(load.workflow_state)?'CANCEL_LOAD':null;
  const section=document.createElement('section');
  section.id='ux11-load-corrections';
  section.className='ux11-corrections panel';
  section.innerHTML='<h2>'+t('更正与处理记录','Corrections and Resolution')+'</h2>'+
   (active?'<p class="dialog-notice">'+(active.kind==='VEHICLE'?
    t('车辆信息关联更正已停用。请由有权人员驳回这条旧申请后再提交新申请。',
     'Linked vehicle information correction has been discontinued. An authorized reviewer must reject this legacy request before a new request can be submitted.'):
    t('本单已有处理中更正，请先完成该申请。','This order already has an open correction. Complete it first.'))+'</p>':'')+
   (!ended&&!active&&kind&&Business.can('load:write')?'<button type="button" class="button secondary" id="ux11-correction-new">'+
    t('申请本单更正','Request Correction')+'</button>':'')+
   (plan&&returned&&Business.can('loading-plan:read')?'<a class="button secondary" href="/loading-plans/orders/'+esc(plan)+'">'+
    t('查看原装车计划','View Original Loading Plan')+'</a>':'')+
   '<div id="ux11-correction-records">'+records.map(c=>'<details data-correction-record="'+esc(c.id)+'"><summary><span data-no-i18n>'+
    esc(c.code)+'</span> · '+I18n.translate(V27Reliability.kind(c.kind),true)+' · '+this.status(c)+
    '</summary><div data-correction-body="'+esc(c.id)+'"></div></details>').join('')+'</div>';
  $('page-content').append(section);
  const cancel=$('v32-cancel'),create=$('ux11-correction-new');
  if(cancel)section.prepend(cancel.closest('details')||cancel);
  if(create)create.onclick=()=>this.create(load,kind,locations);
  for(const el of section.querySelectorAll('[data-correction-record]')){
   el.ontoggle=()=>{
    if(el.open&&!el.dataset.loaded)this.show(el.dataset.correctionRecord).then(()=>el.dataset.loaded='1').catch(e=>notify(e.message));
   };
  }
  const selected=new URLSearchParams(location.search).get('correction');
  const record=selected&&section.querySelector('[data-correction-record="'+CSS.escape(selected)+'"]');
  if(record){record.dataset.loaded='1';record.open=true;await this.show(selected);}
 },
 locationNames(rows){
  return rows.map(row=>row.code+' ('+row.bundle_count+' '+this.t('捆','bundles')+')').join(' / ');
 },
 async create(load,kind,locations){
  const t=this.t,path=location.pathname,m=await Business.load();
  if(path!==location.pathname)return;
  const temporary=m.locations.filter(l=>l.active&&l.project_id===load.project_id&&l.map_usage==='TEMPORARY');
  const option=(value,zh,en)=>'<option value="'+value+'">'+t(zh,en)+'</option>';
  dialog(t('申请本单更正','Request Correction'),'<form id="ux11-correction-create" class="user-form" data-wms-validation>'+
   '<p data-no-i18n>'+esc(load.loading_plan?.packing_list_no||load.code)+' · '+esc(load.vehicle_no)+'</p>'+
   '<p data-correction-kind="'+kind+'">'+t('处理类型','Correction Type')+' · '+I18n.translate(V27Reliability.kind(kind),true)+'</p>'+
   '<div><label class="wms-field">'+t('退回方式','Return To')+'<select name="return_target" required>'+option('','请选择','Select')+
   (locations.length?option('PREPARED','已备货待装车','Prepared Stock Awaiting Loading'):'')+
   option('TEMPORARY','新生产捆包堆存区','New Production Bundles Stock Area')+'</select></label>'+
   '<p class="wms-feedback" data-prepared-location hidden>'+t('原备货货位','Original Preparation Locations')+' · <strong data-no-i18n>'+
    esc(this.locationNames(locations))+'</strong><br>'+t('请将实物退回对应原货位，并核对净重和铅封。','Return each bundle to its original location and check the net weight and seal.')+'</p>'+
   '<label class="wms-field" data-temporary-location hidden>'+t('退回货位','Return Location')+
    '<select name="return_location_id">'+option('','请选择','Select')+Business.options(temporary,null,'code')+'</select></label>'+
   '<label class="check-label"><input name="physical_return_verified" type="checkbox" required>'+
    t('已核查实物退回，仍须复核','Physical Return Checked; Verification Required')+'</label>'+
   '<label class="wms-field">'+t('实物核查依据','Physical Evidence')+'<textarea name="physical_evidence" required minlength="5" maxlength="1000"></textarea></label></div>'+
   '<label class="wms-field">'+t('更正原因及依据','Correction Reason and Evidence')+
    '<textarea name="reason" required minlength="5" maxlength="2000"></textarea></label>'+
   '<p id="ux11-correction-error" class="wms-feedback error" role="alert"></p><button class="button primary">'+
   t('提交更正申请','Submit Correction Request')+'</button></form>');
  const form=$('ux11-correction-create');
  const toggle=()=>{
   const fields=form.elements,target=fields.return_target.value;
   form.querySelector('[data-prepared-location]').hidden=target!=='PREPARED';
   form.querySelector('[data-temporary-location]').hidden=target!=='TEMPORARY';
   fields.return_location_id.required=target==='TEMPORARY';
  };
  form.elements.return_target.onchange=toggle;
  toggle();
  form.onsubmit=event=>UI46Pages.submit(event,async()=>{
   const data=Object.fromEntries(new FormData(form));
   const details={
    return_target:data.return_target,physical_return_verified:data.physical_return_verified==='on',
    physical_evidence:data.physical_evidence,...(data.return_target==='TEMPORARY'?{return_location_id:data.return_location_id}:{})
   };
   const result=await API.request('/v27/corrections',{method:'POST',body:{
    loading_id:load.id,version:load.version,kind,reason:data.reason,details
   }});
   $('dialog').close();
   ProductContext.dirty=false;
   await Router.go('/outbounds/loads/'+load.id+'?correction='+result.id);
  });
 },
 status(c){
  if(c.kind==='RETURN_OUTBOUND'){
   const stage={AUTHORIZED:['已授权 · 待实物核验','Authorized · Awaiting Physical Verification'],
    RETURN_VERIFIED:['已核验 · 待执行冲销','Verified · Awaiting Reversal'],APPLIED:['已冲销','Reversed']};
   if(stage[c.status])return this.t(...stage[c.status]);
  }
  return I18n.translate(V27Reliability.status(c.status),true);
 },
 recoveryMessage(blocker){
  const messages={ORIGINAL_PREPARATION_UNAVAILABLE:['原备货单状态或来源记录无法核对。','The original preparation could not be verified.'],
   SALES_PLAN_UNAVAILABLE:['请核对原销售计划是否可继续办理。','Check whether the original sales plan is open.'],
   RETURNED_STOCK_CHANGED:['返厂捆包已有后续流转或库存状态变化。','Returned bundles have subsequent movement or inventory changes.'],
   OTHER_LOADING:['原批次还有其他有效装车业务。','The original lot has another active loading operation.'],
   ORIGINAL_BATCH_PARTIAL:['原批次有未核实去向的捆包，须先核对。','Some bundles in the original lot require verification.'],
   LOCATION_CONFLICT:['原备货货位不可用或已被其他货物占用。','The original preparation location is unavailable or occupied.'],
   RETURN_EVIDENCE_MISSING:['缺少本次冲销的库存退回凭证，请核对冲销记录。','The stock return record is missing. Check the reversal history.'],
   STOCK_NOT_ON_SITE:['捆包当前不在库，请核对实物及库存状态。','The bundle is out of stock. Check its physical location and stock status.'],
   RETURN_LOCATION_CHANGED:['捆包当前货位与冲销登记不符，请核对移库记录。','The bundle is away from its recorded return location. Check its transfer history.'],
   ACTIVE_RESERVATION:['捆包已有有效库存占用，请核对当前占用。','The bundle has an active reservation. Check its current allocation.'],
   ACTIVE_LOADING:['捆包已分配给其他装车作业，请核对装车记录。','The bundle is assigned to an active loading operation. Check its loading record.'],
   STOCK_ADJUSTMENT_PENDING:['捆包有待处理的库存调整，请先办理。','The bundle has a pending stock adjustment. Resolve it first.'],
   SUBSEQUENT_STOCK_ACTIVITY:['冲销后已有库存流转，请核对后续库存记录。','Stock movements were recorded after the reversal. Check the movement history.'],
   BUNDLE_DATA_CHANGED:['捆包资料或重量与退回记录不一致，请核对捆包档案。','The bundle details or weight differ from the return record. Check its inventory record.']};
  return this.t(...(messages[blocker]||['请核对返厂捆包和原备货单后再试。','Verify the returned bundles and original preparation, then try again.']));
 },
 blockedRecovery(recovery,cancelled=false){
  const t=this.t,items=(recovery.stock_blockers||[]).filter(item=>item?.bundle_no&&item.reason);
  const detailed=recovery.return_area_unavailable||items.length>0;
  const summary=cancelled?t('装车已取消，暂不能恢复原备货单。','Loading was cancelled. The original preparation cannot be restored yet.'):
   t('出库已冲销，暂不能恢复原备货单。','Stock issue was reversed. The original preparation cannot be restored yet.');
  const reason=recovery.blocker==='RETURNED_STOCK_CHANGED'&&detailed?'':' '+this.recoveryMessage(recovery.blocker);
  const area=recovery.return_area_unavailable?'<p data-return-area-unavailable>'+esc(t('登记的退回临时堆存区不可用，请核对货位及仓库是否启用。',
   'The recorded temporary return location is unavailable. Check whether the location and warehouse are active.'))+'</p>':'';
  const stock=items.length?'<details data-return-stock-blockers open><summary>'+esc(t('需核对的原单捆包','Original Bundles to Check'))+
   '</summary><ul>'+items.map(item=>'<li><strong data-no-i18n>'+esc(item.bundle_no)+'</strong> · '+
    esc(this.recoveryMessage(item.reason))+'</li>').join('')+'</ul></details>':'';
  return '<p class="dialog-notice" data-return-preparation-notice tabindex="-1">'+esc(summary+reason)+'</p>'+area+stock;
 },
 recheckRecords(recheck){
  const t=this.t;
  return (recheck?.requests||[]).map(r=>{
   const readings=new Map(r.measurements.map(row=>[row.bundle_id,row]));
   const columns=[t('捆包编号','Bundle Number'),t('已撤销备货单','Revoked Preparation'),
    t('核验货位','Verified Location'),t('核验净重（吨）','Verified Net Weight (MT)')];
   const rows=r.evidence.bundles.map(b=>{
    const m=readings.get(b.bundle_id);
    return '<tr data-no-i18n><td>'+esc(b.bundle_no)+'</td><td>'+esc(b.cycles.map(c=>c.lot_no).join(' / '))+
     '</td><td>'+esc(m.location_code)+'</td><td>'+esc(m.net_weight)+'</td></tr>';
   }).join('');
   const table=UI46Pages.table('<div class="business-table"><table><thead><tr>'+columns.map(name=>'<th>'+esc(name)+'</th>').join('')+
    '</tr></thead><tbody>'+rows+'</tbody></table></div>',{responsive:true,numeric:[3]});
   const status=t(...({PENDING:['重新核验待审批','Reverification Awaiting Approval'],
    APPROVED:['重新核验已批准','Reverification Approved'],REJECTED:['重新核验已驳回','Reverification Rejected']}[r.state]));
   return '<details '+(r.state==='PENDING'?'open ':'')+'data-return-recheck-record="'+esc(r.id)+'"><summary>'+esc(status)+
    ' · <span data-no-i18n>'+esc(BusinessTime.display(r.requested_at))+'</span></summary>'+
    '<p>'+t('原备货单','Original Preparation')+' <strong data-no-i18n>'+esc(r.evidence.originals.map(l=>l.lot_no).join(' / '))+'</strong></p>'+
    table+'<p data-no-i18n>'+esc(r.requester+' · '+r.reason)+'</p>'+
    (r.reviewer?'<p data-no-i18n>'+esc(BusinessTime.display(r.reviewed_at)+' · '+r.reviewer+' · '+r.review_reason)+'</p>':'')+
    (r.state==='PENDING'&&!recheck.evidence_current?'<p class="wms-feedback" role="status">'+
     t('送审后库存或原单已变化，请驳回后重新核验。','Inventory or the original preparation changed after submission. Reject and reverify.')+'</p>':'')+
    '</details>';
  }).join('');
 },
 recheckForm(c,decision){
  const t=this.t,offer=c.preparation_recheck.offer,pending=c.preparation_recheck.requests.find(r=>r.state==='PENDING');
  const title=decision==='APPROVED'?t('批准并恢复原备货单','Approve and Restore Original Preparation'):
   decision==='REJECTED'?t('驳回重新核验','Reject Reverification'):
    t('重新核验后恢复原备货单','Reverify to Restore Original Preparation');
  const originals=(offer?.evidence||pending.evidence).originals.map(l=>l.lot_no).join(' / ');
  const bundleFields=decision?'':offer.evidence.bundles.map(b=>`<fieldset class="wms-return-bundle" data-return-bundle="${esc(b.bundle_id)}">
   <legend data-no-i18n>${esc(b.bundle_no)}</legend>
   <p>${t('已撤销备货单','Revoked Preparation')} <strong data-no-i18n>${esc(b.cycles.map(c=>c.lot_no).join(' / '))}</strong></p>
   <p>${t('系统退回记录','Recorded Return')} <span data-no-i18n>${esc(b.location_code)} · ${esc(b.net_weight)} MT</span></p>
   <div class="form-grid wms-field-grid">
    <label class="wms-field">${t('实物货位编号','Physical Location Code')}<input data-return-location required maxlength="160" autocomplete="off"></label>
    <label class="wms-field">${t('实物净重（吨）','Physical Net Weight (MT)')}<input data-return-weight required inputmode="decimal" pattern="[0-9]{1,8}([.][0-9]{1,6})?" maxlength="15" autocomplete="off"></label>
   </div></fieldset>`).join('');
  const check=decision==='REJECTED'?'':'<label class="check-label"><input name="confirmed" type="checkbox" required> '+
   t('已核实后续备货单已撤销、未再次装车或出库，并核对实物货位和净重。',
    'I checked the later preparation was revoked, the bundles were never loaded or issued again, and their physical locations and net weights match.')+'</label>';
  dialog(title,`<form id="ux11-recheck-form" class="user-form" data-no-i18n data-wms-validation>
   <p>${t('原备货单','Original Preparation')} <strong>${esc(originals)}</strong></p>
   ${bundleFields}${check}
   <label class="wms-field">${t('核验或审批依据','Verification or Review Evidence')}<textarea name="reason" required minlength="5" maxlength="2000"></textarea></label>
   <p class="error" role="alert"></p>
   <button class="button primary">${decision?esc(title):t('提交审批','Submit for Approval')}</button>
  </form>`,{protectForm:'#ux11-recheck-form'});
  const form=$('ux11-recheck-form');
  form.onsubmit=event=>UI46Pages.submit(event,async()=>{
   const body={version:c.version,reason:form.elements.reason.value.trim(),confirmed:form.elements.confirmed?.checked===true};
   let path='/v27/corrections/'+c.id+'/preparation-rechecks';
   if(decision){
    path+='/'+pending.id+'/review';
    body.decision=decision;
   }else{
    body.token=offer.token;
    body.measurements=Object.fromEntries([...form.querySelectorAll('[data-return-bundle]')].map(el=>[el.dataset.returnBundle,
     {location_code:el.querySelector('[data-return-location]').value.trim(),net_weight:el.querySelector('[data-return-weight]').value.trim()}]));
   }
   try{await API.request(path,{method:'POST',body});}
   catch(err){err.message=I18n.translate(err.message,true);throw err;}
   $('dialog').close();
   ProductContext.dirty=false;
   await Router.go('/outbounds/loads/'+c.loading_id+'?correction='+c.id);
  });
 },
 async show(id,correction){
  const c=correction||await API.request('/v27/corrections/'+id),root=document.querySelector('[data-correction-body="'+CSS.escape(id)+'"]');
  if(!root)return;
  const t=this.t,actions=[],recovery=c.preparation_recovery,recheck=c.preparation_recheck,cancelled=c.kind==='CANCEL_LOAD';
  const prepared=c.proposed_data.return_target==='PREPARED'||cancelled&&recovery?.state==='RESTORED';
  if(Business.can('outbound:approve')){
   if(c.status==='REQUESTED'&&c.kind!=='VEHICLE')actions.push(['authorize','授权更正','Authorize']);
   if(c.status==='RETURN_VERIFIED'&&c.kind!=='VEHICLE')
    actions.push(c.kind==='RETURN_OUTBOUND'?['apply','执行返厂冲销','Apply Return Reversal']:['apply','执行授权更正','Apply Correction']);
   if(['REQUESTED','AUTHORIZED','RETURN_VERIFIED'].includes(c.status))actions.push(['reject','驳回更正','Reject']);
   if(recovery?.state==='READY')actions.push(cancelled?
    ['restore-preparation','核验并恢复备货待装车','Verify and Restore to Prepared Stock']:['restore-preparation','恢复备货单','Restore Preparation']);
  }
  if(Business.can('load:review')&&(CurrentUser.role_code==='admin'||c.requested_by!==CurrentUser.id)&&c.status==='AUTHORIZED'&&c.kind!=='VEHICLE')
   actions.push(['verify-return','核验实物退回','Verify Physical Return']);
  let notice='';
  if(['RESTORED','PRESERVED'].includes(recovery?.state))notice='<p class="dialog-notice">'+(prepared?
   t('已退回原货位，保留已备货待装车状态。','The goods returned to their original locations and remain prepared for loading.'):
   t('已恢复原备货单。','The original preparation was restored.'))+' '+
   (Business.can('allocation:read')?recovery.allocation_ids.map(id=>'<a href="/preparation/'+esc(id)+'">'+
    t('查看备货单','View Preparation')+'</a>').join(' · '):'')+'</p>';
  if(recovery?.state==='READY')notice='<p class="dialog-notice">'+(cancelled?
   t('实物归回原货位并核对净重与铅封后，可恢复备货待装车。','Return the goods to their original locations and verify weights and seals before restoration.'):
   t('出库已冲销，原备货单待恢复。','Stock issue was reversed. The original preparation awaits restoration.'))+'</p>';
  if(recovery?.state==='BLOCKED')notice=this.blockedRecovery(recovery,cancelled);
  if(recheck?.offer)notice='<p class="dialog-notice">'+t('后续备货锁定已撤销，现场重新核验并审批后可恢复原备货单。',
   'The later preparation locks were revoked. Reverify the stock and obtain approval to restore the original preparation.')+'</p>';
  const recheckActions=(recheck?.offer?'<button type="button" class="button secondary" data-return-recheck-action="REQUEST">'+
   t('重新核验后恢复原备货单','Reverify to Restore Original Preparation')+'</button>':'')+
   (recheck?.can_review?(recheck.evidence_current?'<button type="button" class="button primary" data-return-recheck-action="APPROVED">'+
    t('批准并恢复原备货单','Approve and Restore Original Preparation')+'</button>':'')+
    '<button type="button" class="button secondary" data-return-recheck-action="REJECTED">'+t('驳回重新核验','Reject Reverification')+'</button>':'');
  const steps={REQUEST:['提出申请','Request Submitted'],authorize:['批准更正','Correction Authorized'],
   'verify-return':['核验实物退回','Physical Return Verified'],apply:['更正生效','Correction Applied'],reject:['驳回更正','Correction Rejected'],
   'return-prepared':['退回已备货待装车','Returned to Prepared Stock'],
   'restore-prepared':['核验并恢复备货待装车','Verified and Restored to Prepared Stock'],
   'restore-planned-vehicle':['核验后恢复原计划车号','Restored Planned Truck Plate After Verification'],
   'request-preparation-recheck':['提交重新核验','Submit Reverification'],
   'approve-preparation-recheck':['批准重新核验','Approve Reverification'],
   'reject-preparation-recheck':['驳回重新核验','Reject Reverification'],
   'restore-preparation':['恢复备货单','Restore Preparation']};
  const locations=this.locationNames(c.prepared_locations||[]);
  const destination=locations&&(prepared||cancelled&&recovery?.state==='READY')?
   '<p>'+t('原备货货位','Original Preparation Locations')+' · <strong data-no-i18n>'+esc(locations)+'</strong></p>':'';
  root.innerHTML='<p data-no-i18n>'+esc(c.reason)+'</p>'+notice+destination+'<div class="business-toolbar">'+actions.map(([a,z,e])=>
   '<button type="button" class="button secondary" data-ux11-correction-action="'+a+'">'+t(z,e)+'</button>').join('')+recheckActions+'</div>'+
   this.recheckRecords(recheck)+
   '<h3>'+t('审批与执行历史','Review and Execution History')+'</h3>'+c.steps.map(s=>'<p data-no-i18n>'+
    esc(BusinessTime.display(s.occurred_at)+' · '+s.actor_name+' · '+(steps[s.action]?t(...steps[s.action]):s.action)+' · '+s.reason)+'</p>').join('')+
   '<details><summary>'+t('原单据及更正依据','Original Record and Evidence')+'</summary><pre data-no-i18n>'+
    esc(JSON.stringify({original:c.original_snapshot,proposed:c.proposed_data,bundles:c.bundle_snapshot},null,2))+'</pre></details>';
  for(const b of root.querySelectorAll('[data-return-recheck-action]'))b.onclick=()=>this.recheckForm(c,
   b.dataset.returnRecheckAction==='REQUEST'?null:b.dataset.returnRecheckAction);
  for(const button of root.querySelectorAll('[data-ux11-correction-action]'))button.onclick=async()=>{
   const action=button.dataset.ux11CorrectionAction,confirm=cancelled&&action==='restore-preparation';
   if(confirm&&!await OperationConfirm.ask({title:button.textContent,
    note:t('请确认实物已退回原备货货位，且净重及铅封与原单一致。','Confirm that the goods are back in their original preparation locations with matching net weights and seals.')+' '+locations}))return;
   V27Counts.reasonForm(button.textContent,async reason=>{
    const result=await API.request('/v27/corrections/'+id+'/'+action,{method:'POST',
     body:{version:c.version,reason,...(confirm?{confirm_prepared_return:true}:{})}});
    if(result.state==='BLOCKED'){
     await this.show(id,{...c,preparation_recovery:result});
     requestAnimationFrame(()=>root.querySelector('[data-return-preparation-notice]')?.focus());
     return;
    }
    ProductContext.dirty=false;
    await Router.go('/outbounds/loads/'+c.loading_id+'?correction='+c.id);
   });
  };
 }
};
// Retire the standalone correction entry, preserving old deep links and all APIs.
OutboundCenter.tabs=()=>UnifiedOutbound.toolbar(true);
const ux11Load=Flow.load.bind(Flow);Flow.load=async function(id){const d=await ux11Load(id);await LoadCorrections.mount(id,d);return d;};
const ux11CoDetail=CobaltExecutionUI.detail.bind(CobaltExecutionUI);CobaltExecutionUI.detail=async function(id){await ux11CoDetail(id);const t=UnifiedOutbound.t,d=this.data,section=document.createElement('section');section.id='ux11-co-corrections';section.className='ux11-corrections panel';section.innerHTML='<h2>'+t('更正与异常处理','Corrections and Exceptions')+'</h2>';const ex=$('co-execution-exceptions');if(ex)section.append(ex);const form=$('co-execution-departure');if(form&&d.execution?.state!=='LOADED'){const h=form.previousElementSibling;if(h?.tagName==='H3')section.append(h);section.append(form);}if(!d.execution&&UnifiedOutbound.can('loading-plan:read'))section.insertAdjacentHTML('beforeend','<a class="button secondary" href="/loading-plans/orders/'+d.order.plan_id+'">'+t('申请车辆调整 / 解除匹配','Request Vehicle Change / Unmatch')+'</a>');$('page-content').append(section);const w=await API.request('/cobalt/outbound-workspace/orders/'+id+'/weight');document.querySelector('.co-execution-page h2')?.insertAdjacentHTML('afterend',InventoryControl.warning(w).replace(' 捆 ·',' 袋 ·'));};
ShippingOverview.outbounds=()=>UnifiedOutbound.list();CobaltExecutionUI.list=()=>UnifiedOutbound.list();
const ux11CoRoute=CobaltUI.route.bind(CobaltUI);CobaltUI.route=p=>p==='/outbounds/templates'?UnifiedOutbound.templates():p==='/outbounds/weight-settings'?UnifiedOutbound.weightSettings():ux11CoRoute(p);
const ux11CoLanguage=CobaltUI.languageChanged.bind(CobaltUI);CobaltUI.languageChanged=()=>['/outbounds/templates','/outbounds/weight-settings'].includes(location.pathname)?UnifiedOutbound.language():ux11CoLanguage();
const ux11CoPage=ProductContext.cobaltPage.bind(ProductContext);ProductContext.cobaltPage=p=>!ProductContext.isCopper()&&['/outbounds/templates','/outbounds/weight-settings'].includes(p)||ux11CoPage(p);
ProductPolish.nav=()=>UnifiedNavigation.refresh();
const ux11Permission=Router.permission.bind(Router);Router.permission=p=>p==='/outbounds'?'load:read':ux11Permission(p);
const ux11Show=Router.performShow.bind(Router);Router.performShow=async function(...args){const path=location.pathname,q=new URLSearchParams(location.search),handled=path==='/outbounds'&&!['departures','printers'].includes(q.get('view'))||['/outbounds/templates','/outbounds/weight-settings','/outbounds/corrections'].includes(path)||/^\/outbounds\/corrections\/[0-9a-f-]{36}$/.test(path);if(!handled){const r=await ux11Show(...args);UnifiedNavigation.refresh();return r;}this.current=path;this.rendering=true;try{const permission=this.permission(path);if(permission&&!CurrentUser.permissions.includes(permission))throw Error(UnifiedOutbound.t('当前账号没有此页面权限','This account has no permission for this page'));if(path==='/outbounds/templates')await UnifiedOutbound.templates();else if(path==='/outbounds/weight-settings')await UnifiedOutbound.weightSettings();else if(path.startsWith('/outbounds/corrections/')){const c=await API.request('/v27/corrections/'+path.split('/').pop());history.replaceState({},'','/outbounds/loads/'+c.loading_id+'?correction='+c.id);await Flow.load(c.loading_id);}else {if(path==='/outbounds/corrections')history.replaceState({},'','/outbounds');await UnifiedOutbound.list();}I18n.apply();BusinessWorkflow.mount();UnifiedNavigation.refresh();}catch(e){this.page(UnifiedOutbound.t('页面暂不可用','Page Unavailable'),'<p class="error" role="alert">'+esc(e.message)+'</p>');}finally{this.rendering=false;AdaptiveLayout.queue();}};
const ux11Init=Router.init.bind(Router);Router.init=async function(...args){const r=await ux11Init(...args);UnifiedNavigation.refresh();if(location.pathname==='/overview'&&!CurrentUser.permissions.includes('dashboard:read')&&CurrentUser.permissions.includes('plan:read'))await this.go('/sales-plans',true);return r;};
const ux11Mount=ProductContext.mount.bind(ProductContext);ProductContext.mount=function(){ux11Mount();const set=I18n.set.bind(I18n);I18n.set=language=>{const r=set(language);UnifiedNavigation.refresh();return r;};UnifiedNavigation.refresh();};
