'use strict';

const OutboundTransportCorrections={
 t:(zh,en)=>I18n.label(zh,en),
 fields:{
  vehicle_no:['车牌号','Truck Plate',80],trailer_one:['挂车 1','Trailer 1',80],trailer_two:['挂车 2','Trailer 2',80],
  container_no:['集装箱号','Container No.',40],driver_name:['司机姓名','Driver Name',160],passport_no:['护照号','Passport No.',80]
 },
 changes(row){
  return Object.entries(this.fields).filter(([key])=>row.original_transport[key]!==row.corrected_transport[key]).map(([key,[zh,en]])=>
   [this.t(zh,en),(row.original_transport[key]||'—')+' → '+(row.corrected_transport[key]||'—')]);
 },
 error(error){
  const messages={
   INPUT:['请核对运输资料。','Check the transport details.'],
   REASON:['请填写原因。','Enter a reason.'],
   NO_CHANGE:['请至少更正一项运输资料。','Change at least one transport field.'],
   PERMISSION:['当前账号无权办理此申请。','This account cannot perform this action.'],
   POSTED:['仅可更正有效正式出库单。请先办结正在处理的出库更正。','Only active posted stock issues are eligible. Complete any outstanding stock issue correction first.'],
   STALE:['运输资料或审批状态已变化，请刷新后核对。','Transport details or approval status changed. Refresh and check again.'],
   PENDING:['已有待审批的运输资料更正。','A transport correction is already pending.']
  };
  const message=messages[error.message.replace(/^OUTBOUND_TRANSPORT_/,'')];
  return message?this.t(...message):error.message;
 },
 render(section,api,data){
  const t=this.t;
  section.innerHTML='<h3>'+t('车辆与司机资料更正','Vehicle and Driver Corrections')+'</h3>'+
   (data.can_request?'<button type="button" class="button secondary" data-transport-request>'+t('申请更正车辆与司机资料','Request Vehicle and Driver Correction')+'</button>':'')+
   '<p class="error" role="alert"></p>'+data.items.map(row=>{
    const pending=row.state.startsWith('PENDING_'),stage=OutboundDateCorrections.states[row.state];
    const details=this.changes(row).map(([label,value])=>'<dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd>').join('');
    const history=[
     [t('申请','Request'),row.requester_name,row.requested_at,row.reason],
     [t('物流经理审批','Logistics Manager Approval'),row.logistics_name,row.logistics_at,row.logistics_note],
     [t('生产管理部经理审批','Production Manager Approval'),row.production_name,row.production_at,row.production_note]
    ].filter(([,name])=>name).map(([label,name,at,note])=>'<p><strong>'+esc(label)+'</strong> · '+
     esc([name,BusinessTime.display(at),note].filter(Boolean).join(' · '))+'</p>').join('');
    const buttons=row.can_review?'<div class="business-toolbar">'+
     (row.can_approve?'<button type="button" class="button primary" data-transport-review="'+esc(row.id)+'" data-decision="APPROVED">'+t('审批通过','Approve')+'</button>':
      '<p>'+t('资料或业务状态已变化，请驳回后重新核对。','The details or stock issue status changed. Reject this request and verify the data.')+'</p>')+
     '<button type="button" class="button secondary" data-transport-review="'+esc(row.id)+'" data-decision="REJECTED">'+t('驳回申请','Reject Request')+'</button></div>':'';
    return '<details '+(pending?'open':'')+'><summary>'+t(...stage)+' · '+esc(BusinessTime.display(row.requested_at))+
     '</summary><dl class="confirmation-grid">'+details+'</dl>'+history+buttons+'</details>';
   }).join('');
  section.querySelector('[data-transport-request]')?.addEventListener('click',()=>this.request(section,api,data));
  for(const button of section.querySelectorAll('[data-transport-review]'))button.onclick=()=>
   this.review(section,api,data.items.find(row=>row.id===button.dataset.transportReview),button);
 },
 request(section,api,data){
  const t=this.t,formId='outbound-transport-correction-form',formFields=Object.entries(this.fields).map(([key,[zh,en,max]])=>
   '<label class="wms-field">'+t(zh,en)+'<input name="'+key+'" value="'+esc(data.transport[key])+'" maxlength="'+max+'"></label>').join('');
  dialog(t('申请更正车辆与司机资料','Request Vehicle and Driver Correction'),
   '<form id="'+formId+'" class="user-form" data-no-i18n><div class="form-grid wms-field-grid">'+formFields+'</div>'+
   '<p>'+t('物流经理审核后由生产管理部经理终审。','The Logistics Manager reviews first, followed by final approval by the Production Manager.')+'</p>'+
   '<label>'+t('更正原因','Correction Reason')+'<textarea name="reason" required maxlength="1000"></textarea></label>'+
   '<p class="error" role="alert"></p><button type="submit" class="button primary">'+t('提交更正申请','Submit Correction Request')+'</button></form>',
   {protectForm:'#'+formId});
  const form=$(formId);
  form.onsubmit=async event=>{
   event.preventDefault();
   const {reason,...transport}=Object.fromEntries(new FormData(form)),button=event.submitter;
   button.disabled=true;
   try{
    await API.request(api,{method:'POST',body:{token:data.token,transport,reason}});
    $('dialog').close();
    await this.refresh(section,api);
   }catch(error){form.querySelector('[role=alert]').textContent=this.error(error);}
   finally{button.disabled=false;}
  };
 },
 async review(section,api,row,button){
  const t=this.t,decision=button.dataset.decision,approve=decision==='APPROVED';
  button.disabled=true;
  try{
   let note='';
   if(!await OperationConfirm.ask({
    title:approve?t('通过车辆与司机资料更正','Approve Vehicle and Driver Correction'):t('驳回车辆与司机资料更正','Reject Vehicle and Driver Correction'),
    rows:this.changes(row),note:row.reason,comment:true,commentRequired:!approve,onComment:value=>{note=value;}
   }))return;
   const result=await API.request(api+'/'+row.id+'/review',{method:'POST',body:{version:row.version,decision,note}});
   if(result.state==='APPROVED')await Router.show();
   else await this.refresh(section,api);
  }catch(error){section.querySelector('[role=alert]').textContent=this.error(error);}
  finally{button.disabled=false;}
 },
 async refresh(section,api){
  try{
   const data=await API.request(api);
   if(!section.isConnected)return;
   section.hidden=!data.can_request&&!data.items.length;
   this.redraw=()=>{if(section.isConnected)this.render(section,api,data);};
   this.redraw();
  }catch(error){if(section.isConnected)section.textContent=this.error(error);}
 },
 async mount(id,co){
  const panel=$('outbound-date-correction-panel');
  if(!panel)return;
  const section=document.createElement('section');
  section.id='outbound-transport-correction-panel';
  section.className='panel';
  section.dataset.noI18n='';
  panel.after(section);
  await this.refresh(section,(co?'/cobalt/execution/orders/':'/v26/loads/')+id+'/outbound-transport-corrections');
  if(new URLSearchParams(location.search).get('transport_correction')==='1')section.scrollIntoView({block:'start'});
 },
 planFacts(fields){
  if(!Object.keys(fields||{}).length)return '';
  return Object.entries(this.fields).filter(([key])=>key!=='vehicle_no').map(([key,[zh,en]])=>
   '<dt>'+esc(this.t(zh,en))+'</dt><dd data-no-i18n>'+esc(fields[key]||'—')+'</dd>').join('');
 }
};
window.addEventListener('language-changed',()=>OutboundTransportCorrections.redraw?.());

const cuLoadWithTransportCorrection=Flow.load.bind(Flow);
Flow.load=async function(id){
 const data=await cuLoadWithTransportCorrection(id);
 await OutboundTransportCorrections.mount(id,false);
 return data;
};
const coLoadWithTransportCorrection=CobaltExecutionUI.detail.bind(CobaltExecutionUI);
CobaltExecutionUI.detail=async function(id){
 await coLoadWithTransportCorrection(id);
 await OutboundTransportCorrections.mount(id,true);
};
