'use strict';
window.CobaltPreparation469={
 data:null,dirty:new Map(),target:'',busy:false,
 t:(zh,en)=>I18n.label(zh,en),
 can:p=>CurrentUser.permissions.includes(p),
 workLink:id=>'/receipts/'+encodeURIComponent(id)+'#co469-work',
 intakeReviewStages:{SITE_PENDING:['待物流现场主管审核','Pending Site Supervisor Review'],PRODUCTION_PENDING:['待生产管理部经理确认入库','Pending Production Receipt Confirmation']},
 active(){return ProductContext.code==='CO_HYDROXIDE'&&/^\/(?:receipts|preparation)\/[0-9a-f-]{36}(?:\/work)?$/.test(location.pathname);},
 init(){
  if(this.installed)return;this.installed=true;
  CobaltUI.detail=id=>this.load(id);CobaltWorkUI.open=id=>this.load(id);CobaltWorkUI.load=id=>this.load(id);
  const compose=UI46Pages.compose.bind(UI46Pages);UI46Pages.compose=(root,s)=>{const anchor=root.querySelector('.co469-page');if(!anchor)return compose(root,s);s.composition={classes:[],hidden:[],watch:[],family:'cobalt-preparation469',anchor};s.anchor=anchor;root.dataset.pageFamily='cobalt-preparation469';};
  const set=I18n.set.bind(I18n);I18n.set=(...args)=>{const value=set(...args);if(this.active()&&this.data&&!Router.rendering)this.render();return value;};
  if(window.NextSteps467){const next=NextSteps467.render.bind(NextSteps467);NextSteps467.render=root=>root?.querySelector('.co469-page')?undefined:next(root);}
 },
 error(e){return String(e.message).startsWith('CO_STOCK')?CobaltStockUI.error(e):CobaltWorkUI.error(e);},
 async load(id){
  const q=new URLSearchParams(location.search),page=Number(q.get('bag_page')||1);
  const [p,options,layout]=await Promise.all([API.request('/cobalt/preparations/'+id+'?bag_page='+page),API.request('/cobalt/options'),API.request('/cobalt/stock/layout')]);
  const w=p.work?await API.request('/cobalt/preparations/'+id+'/work?'+new URLSearchParams({bag_page:page,history_page:q.get('history_page')||1})):null;
  if(ProductContext.code!=='CO_HYDROXIDE'||!location.pathname.includes(id))return;
  this.sealSequence=(this.sealSequence||0)+1;clearTimeout(this.sealTimer);this.data={id,work:!!w,p,w,options,layout,page};this.dirty.clear();this.target=this.locations().some(l=>l.id===p.planned_location_id)?p.planned_location_id:'';ProductContext.dirty=false;this.render();
 },
 value(b){return this.dirty.get(b.bag_id)||{bag_id:b.bag_id,version:b.version,actual_gross_kg:b.actual_gross_kg,seal_no:b.seal_no||'',sampled:!!b.sampled};},
 net(raw){if(raw==null||raw==='')return null;const m=String(raw).match(/^(\d{1,16})(?:\.(\d{1,12}))?$/);if(!m)return null;const scale=1000000000000n,n=BigInt(m[1])*scale+BigInt((m[2]||'').padEnd(12,'0'))-3n*scale;if(n<=0n)return null;const fraction=String(n%scale).padStart(12,'0').replace(/0+$/,'');return String(n/scale)+(fraction?'.'+fraction:'');},
 display(v){return v==null||v===''?'—':String(v).replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');},
 done(v){return this.net(v.actual_gross_kg)!==null&&!!v.seal_no?.trim()&&v.sampled;},
 occupied(){return !!this.data.w?.fulfillment&&!['CANCELLED'].includes(this.data.w.fulfillment.state);},
 workHistoryHeadings(){return [this.t('办理时间','Time'),this.t('袋号','Bag No.'),this.t('操作','Action'),this.t('办理人员','Name'),this.t('角色','Role'),this.t('变更内容','Changes')];},
 workHistoryRows(w,labels=this.workHistoryHeadings()){
  const items=w.history.filter(e=>e.bag_id||['WORK_SAVE','BULK_WEIGHT','BULK_SAMPLE'].includes(e.action));
  return items.map(e=>'<tr>'+[BusinessTime.display(e.occurred_at),e.bag_no||this.t('整批','Whole Batch'),CobaltWorkUI.actionName(e.action),e.actor_name_snapshot||e.actor_name||this.t('历史人员未记录','Historical Name Not Recorded'),e.actor_role_name_snapshot||e.actor_role_name_en_snapshot?this.t(e.actor_role_name_snapshot||e.actor_role_name_en_snapshot,e.actor_role_name_en_snapshot||e.actor_role_name_snapshot):this.t('历史角色未记录','Historical Role Not Recorded'),CobaltWorkUI.delta(e)].map((v,i)=>'<td data-label="'+labels[i]+'">'+esc(v)+'</td>').join('')+'</tr>').join('');
 },
 workHistory(){const d=this.data;if(!d.work||!d.w)return '';const labels=this.workHistoryHeadings(),page=d.w.history_page,total=d.w.history_total,url='/receipts/'+d.id+'?bag_page='+d.page+'&history_page=';return '<details class="co469-panel co469-change-history"><summary>'+this.t('作业变更明细','Work Change Details')+'</summary><div class="co469-table-wrap"><table data-v34-enhanced="true"><thead><tr>'+labels.map(v=>'<th>'+v+'</th>').join('')+'</tr></thead><tbody>'+this.workHistoryRows(d.w,labels)+'</tbody></table></div><footer class="co469-pager"><span>'+page+' / '+Math.max(1,Math.ceil(total/20))+'</span><div>'+(page>1?'<a class="button secondary" href="'+url+(page-1)+'">'+this.t('较新记录','Newer Records')+'</a>':'')+(page*20<total?'<a class="button secondary" href="'+url+(page+1)+'">'+this.t('较早记录','Older Records')+'</a>':'')+'</div></footer></details>';},
 editable(){const d=this.data;return d.work&&d.w?.work.status==='PREPARING'&&this.can('co:work-edit')&&!['OUTBOUND','LOADING','REVIEW_PENDING','LOADED','DEPARTED','OUTBOUND_PENDING','LOGISTICS_APPROVED','OUTBOUND_CORRECTION'].includes(d.w.fulfillment?.state);},
 button(text,attrs='',primary=false){return '<button type="button" class="button '+(primary?'primary':'secondary')+'" '+attrs+'>'+text+'</button>';},
 panel(title,content,extra=''){return '<section class="co469-panel '+extra+'"><header><h2>'+title+'</h2></header>'+content+'</section>';},
 stats(){const d=this.data,s=d.w?.summary||{},items=d.work?[[this.t('毛重已录入','Gross Weight Recorded'),s.weight_confirmed_bags||0,' / '+d.p.bag_count],[this.t('铅封录入','Seals Recorded'),s.sealed_bags||0,' / '+d.p.bag_count],[this.t('取样完成','Sampling Completed'),s.sampled_bags||0,' / '+d.p.bag_count]]:[[this.t('入库袋数','Receipt Bags'),d.p.bag_count,this.t(' 袋',' bags')],[this.t('正式入库库存','Formally Received Stock'),d.p.inventory.physical_bags,this.t(' 袋',' bags')],[this.t('备货完成','Preparation Completed'),s.completed_bags||0,' / '+d.p.bag_count],[this.t('已知净重','Known Net'),d.w?CobaltMetal.format(s.actual_net_mt,4):'—',' MT']];return '<div class="co469-stats">'+items.map(([label,value,unit])=>'<div><span>'+label+'</span><strong>'+esc(value)+'</strong><small>'+unit+'</small></div>').join('')+'</div>';},
 locations(){const d=this.data;return d.layout.locations.filter(l=>l.active&&l.zone_active&&l.project_id===d.p.project_id&&l.warehouse_id===d.p.warehouse_id&&(!l.occupied_by||l.occupied_by===d.id));},
 placement(){const d=this.data,t=this.t,locations=this.locations(),codes=[...new Set([...d.layout.locations.filter(l=>l.occupied_by===d.id).map(l=>l.code),...(d.w?.bags||[]).map(b=>b.location_code)].filter(Boolean))],
   current=codes.join(' / ')||t('尚未确认实际货位','Actual Location Pending'),planned=d.layout.locations.find(l=>l.id===d.p.planned_location_id)?.code,
   ready=!!d.w&&!this.occupied()&&['RECEIVED','PREPARING'].includes(d.p.status)&&['PREPARING','COMPLETED'].includes(d.w.work.status)&&d.w.work.amendment_status!=='PENDING',
   can=ready&&this.can('co:locate')&&locations.length>0,
   note=!ready?t('当前单据状态下可查看货位，待进入可安排阶段后可办理。','Locations are shown here. Placement becomes available at the eligible stage.'):
    !this.can('co:locate')?t('请由有货位安排权限的人员确认实际货位。','An authorized operator can confirm the actual location.'):
    !locations.length?t('当前仓库暂无可选货位。','No available locations in this warehouse.'):'';

  const content='<div class="co469-placement-current"><span>'+this.t('实际货位','Actual Location')+'</span><strong>'+esc(current)+'</strong></div><div class="co469-placement-current"><span>'+t('计划货位','Planned Location')+'</span><strong>'+esc(planned||'—')+'</strong></div>'+(note?'<p class="co469-placement-note">'+note+'</p>':'')+(can?'<form id="co469-placement"><label>'+this.t('目标货位','Target Location')+'<select id="co469-location" required><option value="">'+this.t('请选择货位','Select Location')+'</option>'+locations.map(l=>'<option value="'+l.id+'" '+(l.id===this.target?'selected':'')+'>'+esc(l.code)+' · '+esc(I18n.usesEnglish?l.zone_name_en||l.zone_name:l.zone_name)+'</option>').join('')+'</select></label><div>'+this.button(this.t('预览整批货位安排','Preview Whole-Batch Placement'),'id="co469-place-preview"')+'</div></form>':'');return this.panel(this.t('货位安排','Stock Location'),content,'co469-location-panel');
 },
 bagHeadings(d){const expected=!d.w;return [this.t('序号','No.'),this.t('袋号','Bag No.'),this.t(expected?'预计毛重（kg）':'实际毛重（kg）',expected?'Expected Gross (kg)':'Actual Gross (kg)'),this.t('包装（kg）','Packaging (kg)'),this.t(expected?'预计净重（MT）':'实际净重（MT）',expected?'Expected Net (MT)':'Actual Net (MT)'),this.t('铅封号','Seal No.'),this.t('货位','Location'),this.t('取样','Sampling'),this.t('状态','Status')];},
 bagRows(d,edit=false,heads=this.bagHeadings(d)){const bags=d.w?.bags||d.p.bags,expected=!d.w;
  return bags.map((b,i)=>{const v=edit?this.value(b):b,net=expected?b.expected_net_kg:this.net(v.actual_gross_kg),cells=[(d.page-1)*200+i+1,'<strong>'+esc(b.bag_no)+'</strong>'+(edit&&d.p.status==='PREPARING'?' '+this.button(this.t('修改袋号','Edit Bag Number'),'data-co469-rename="'+b.bag_id+'"') : ''),edit?'<input data-co469-gross inputmode="decimal" value="'+esc(v.actual_gross_kg??'')+'" aria-label="'+esc(b.bag_no+' '+this.t('实际毛重','Actual Gross'))+'">':esc(this.display(expected?b.expected_gross_kg:v.actual_gross_kg)),esc(this.display(b.packaging_kg||'3')),'<span data-co469-net>'+esc(CobaltMetal.kg(net))+'</span>',edit?'<input data-co469-seal maxlength="80" value="'+esc(v.seal_no||'')+'" aria-label="'+esc(b.bag_no+' '+this.t('铅封号','Seal No.'))+'" aria-describedby="co-seal-'+b.bag_id+'"><small id="co-seal-'+b.bag_id+'" class="co-seal-feedback" aria-live="polite"></small>':esc(v.seal_no||'—'),esc(b.location_code||this.t('未定位','Unlocated')),edit?'<label class="co469-check"><input type="checkbox" data-co469-sampled '+(v.sampled?'checked':'')+' aria-label="'+esc(b.bag_no+' '+this.t('取样完成','Sampling Completed'))+'">'+this.t('完成','Done')+'</label>':this.t(v.sampled?'完成':'未完成',v.sampled?'Done':'Pending'),'<span data-co469-row-state>'+this.t(this.done(v)?'完成':'待完善',this.done(v)?'Done':'Incomplete')+'</span>'];return '<tr data-co469-bag="'+(b.bag_id||b.id)+'">'+cells.map((c,j)=>'<td data-label="'+heads[j]+'">'+c+'</td>').join('')+'</tr>';}).join('');
 },
 bags(){const d=this.data,edit=this.editable(),heads=this.bagHeadings(d);
  const rows=this.bagRows(d,edit,heads);
  const toolbar=edit?'<div class="co469-toolbar"><span>'+this.t('本页','This Page')+' '+((d.page-1)*200+1)+'–'+Math.min(d.page*200,d.p.bag_count)+'</span><div>'+this.button(this.t('导入 Excel','Import Excel'),'id="co469-sheet-import"')+this.button(this.t('确认本页默认毛重','Use Default Gross on This Page'),'data-co469-bulk="confirm_default_weight"')+this.button(this.t('确认本页取样','Confirm Sampling on This Page'),'data-co469-bulk="confirm_sampling"')+'</div></div>':'';
  const pager='<footer class="co469-pager"><span>'+this.t('共 ','Total ')+d.p.bag_count+this.t(' 袋',' bags')+'</span><div>'+this.button(this.t('上一页','Previous'),'data-co469-page="'+(d.page-1)+'" '+(d.page<=1?'disabled':''))+'<span>'+d.page+' / '+Math.max(1,Math.ceil(d.p.bag_count/200))+'</span>'+this.button(this.t('下一页','Next'),'data-co469-page="'+(d.page+1)+'" '+(d.page*200>=d.p.bag_count?'disabled':''))+'</div></footer>';
  return this.panel(this.t(d.work?'袋级作业':'袋级明细',d.work?'Bag Operations':'Bag Details'),toolbar+'<div class="co469-table-wrap"><table class="co469-bags" data-v34-enhanced="true"><thead><tr>'+heads.map(v=>'<th>'+v+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>'+pager);
 },
 actions(){const d=this.data,own=d.p.created_by===CurrentUser.id,out=[];if(!d.work){if(own&&this.can('co:submit')&&['DRAFT','REJECTED'].includes(d.p.status))out.push(this.button(this.t(d.p.intake_flow_version===2?'提交备货':'提交现场审核',d.p.intake_flow_version===2?'Submit for Preparation':'Submit Site Review'),'data-co469-intake="submit"',true));const action=d.p.intake_flow_version!==2&&d.p.status==='SITE_PENDING'&&this.can('co:site-review')?'site-approve':d.p.status==='PRODUCTION_PENDING'&&this.can('co:production-review')?'production-approve':null;if(action){out.push(this.button(this.t('审核通过','Approve'),'data-co469-intake="'+action+'"',true),this.button(this.t('退回修改','Return for Changes'),'data-co469-intake="reject"'));}if(own&&this.can('co:withdraw')&&(d.p.intake_flow_version===2?d.p.status==='DRAFT':['DRAFT','REJECTED','SITE_PENDING'].includes(d.p.status)))out.push(this.button(this.t('撤回','Withdraw'),'data-co469-intake="withdraw"'));}
  else {const w=d.w.work;if(d.p.intake_flow_version===2&&d.p.status==='PRODUCTION_PENDING'&&this.can('co:production-review'))out.push(this.button(this.t('确认入库','Confirm Receipt'),'data-co469-intake="production-approve"',true),this.button(this.t('退回备货','Return to Preparation'),'data-co469-intake="reject"'));if(own&&d.p.status==='PREPARING'&&this.can('co:withdraw'))out.push(this.button(this.t('取消备货作业','Cancel Preparation Work'),'data-co469-intake="withdraw"'));if(this.editable())out.push(this.button(this.t('保存备货资料','Save Work'),'data-co469-action="save"'));if(w.status==='PREPARING'&&this.can('co:work-submit'))out.push(this.button(this.t('完工检查','Completion Checks'),'data-co469-action="checks"'),this.button(this.t('提交完工审核','Submit Completion Review'),'data-co469-action="submit"',true));if(w.status==='PENDING_COMPLETION_REVIEW'&&this.can('co:completion-review'))out.push(this.button(this.t('完工审核通过','Approve Completion'),'data-co469-action="approve"',true),this.button(this.t('退回修改','Return for Changes'),'data-co469-action="return"'));if(w.status==='COMPLETED'&&d.p.status==='RECEIVED'&&!this.occupied()&&w.amendment_status!=='PENDING'&&this.can('co:amend-request'))out.push(this.button(this.t('申请更正','Request Correction'),'data-co469-action="amend-request"'));if(w.amendment_status==='PENDING'&&this.can('co:amend-review'))out.push(this.button(this.t('批准更正','Approve Correction'),'data-co469-action="amend-approve"'),this.button(this.t('退回更正申请','Reject Correction'),'data-co469-action="amend-reject"'));}
  return '<footer class="co469-actions"><a class="button secondary" href="/receipts">'+this.t('返回列表','Back to List')+'</a><div>'+out.join('')+'</div></footer>';
 },
 render(){const d=this.data;if(!d||!this.active())return;const project=d.options.projects.find(p=>p.id===d.p.project_id),warehouse=d.options.warehouses.find(w=>w.id===d.p.warehouse_id),status=d.p.intake_flow_version===2&&d.p.status!=='RECEIVED'?this.t(...({DRAFT:['草稿','Draft'],PREPARING:['备货作业中','Preparation in Progress'],...this.intakeReviewStages}[d.p.status]||[CobaltUI.status(d.p.status),CobaltUI.status(d.p.status)])):d.w?CobaltWorkUI.status(d.w.work.status):CobaltUI.status(d.p.status);CobaltUI.page(this.t('氢氧化钴入库与备货','Cobalt Stock Entry & Lot Preparation'),'<div class="co469-page" data-no-i18n><header class="co469-heading"><div><h2>'+esc(d.p.preparation_batch_no||d.p.document_no)+'</h2><span class="co469-state">'+status+'</span></div></header><div class="co469-meta">'+[[this.t('项目','Project'),project?.name||this.t('未记录','Not Recorded')],[this.t('仓库','Warehouse'),warehouse?.name||this.t('未记录','Not Recorded')],[this.t('计划货位','Planned Location'),d.layout.locations.find(l=>l.id===d.p.planned_location_id)?.code||'—'],[this.t('创建日期','Created'),d.p.business_date]].map(([l,v])=>'<div><span>'+l+'</span><strong>'+esc(v)+'</strong></div>').join('')+'</div><div class="co469-flow-slot"></div>'+this.stats()+(d.w?CobaltMetal.work(d.w):'')+(!d.w||d.w.metal?.measured_bags<d.w.metal?.bags?CobaltMetal.receipt(d.p.metal):'')+this.placement()+'<div id="co469-work">'+(this.editable()?'<form id="co469-work-draft">'+this.bags()+'</form>':this.bags())+'</div>'+this.workHistory()+'<p class="co469-error" role="alert" id="co469-error"></p><p class="co469-message" role="status" aria-live="polite" id="co469-message"></p>'+this.actions()+'<section id="preparation-reversal" class="co469-panel" hidden></section><div class="co469-history-slot"></div></div>');
 const bagKey=d.w?row=>JSON.stringify([row.id,row.prep_status,row.work.version,row.summary.total_bags,row.history_total]):row=>JSON.stringify([row.id,row.version,row.status,row.bag_count]);
 const read=(field,page,work)=>DocumentArchivePrint.request('/cobalt/preparations/'+d.id+(work?'/work':'')+'?'+new URLSearchParams({
  bag_page:field==='bag_page'?page:d.page,history_page:field==='history_page'?page:d.w?.history_page||1}));
 DocumentArchivePrint.paged('.co469-bags',d.w||d.p,{field:'bag_page',size:200,total:d.p.bag_count,key:bagKey,
  read:page=>read('bag_page',page,!!d.w),rows:(row,page)=>this.bagRows({...d,page,...(d.w?{w:row}:{p:row})})});
 if(d.w)DocumentArchivePrint.paged('.co469-change-history table',d.w,{field:'history_page',size:20,total:d.w.history_total,key:bagKey,
  read:page=>read('history_page',page,true),rows:row=>this.workHistoryRows(row)});
 const reversalArea=$('preparation-reversal');PreparationReversal.mount(reversalArea,d.id).then(()=>{reversalArea.hidden=!reversalArea.hasChildNodes();});this.bind();this.bindDraft();window.ApprovalDisplay?.mount();},
 bindDraft(){
  const form=document.getElementById('co469-work-draft');if(!form)return;
  form.onsubmit=e=>e.preventDefault();
  form.documentDraftFields=()=>[['work-version',0,'number',String(this.data.w.work.version)],...([...this.dirty.values()].flatMap(b=>[
   ['bag-version:'+b.bag_id,0,'number',String(b.version)],['bag-gross:'+b.bag_id,0,'number',b.actual_gross_kg||''],
   ['bag-seal:'+b.bag_id,0,'text',b.seal_no||''],['bag-sample:'+b.bag_id,0,'checkbox',b.sampled]
  ]))];
  form.restoreDocumentDraft=entries=>{
   const fields=new Map(entries.map(([key,,,value])=>[key,value]));
   if(fields.get('work-version')!==String(this.data.w.work.version))throw Error(this.t('备货作业版本已变化，请核对草稿','Preparation work has changed. Review the draft.'));
   for(const [key,version] of fields){if(!key.startsWith('bag-version:'))continue;const id=key.slice(12);
    const bag=this.data.w.bags.find(b=>b.bag_id===id),row=[...form.querySelectorAll('[data-co469-bag]')].find(el=>el.dataset.co469Bag===id);
    if(!bag||!row||String(bag.version)!==version)throw Error(this.t('袋级资料已变化，请核对草稿','Bag data has changed. Review the draft.'));
    row.querySelector('[data-co469-gross]').value=fields.get('bag-gross:'+id)||'';
    row.querySelector('[data-co469-seal]').value=fields.get('bag-seal:'+id)||'';
    const sampled=row.querySelector('[data-co469-sampled]');sampled.checked=!!fields.get('bag-sample:'+id);
    sampled.dispatchEvent(new Event('change',{bubbles:true}));
   }
  };
 },
 bind(){const d=this.data;for(const row of document.querySelectorAll('[data-co469-bag]'))for(const n of row.querySelectorAll('input'))n.addEventListener(n.type==='checkbox'?'change':'input',()=>{const b=d.w.bags.find(b=>b.bag_id===row.dataset.co469Bag),v={bag_id:b.bag_id,version:b.version,actual_gross_kg:row.querySelector('[data-co469-gross]').value.trim()||null,seal_no:row.querySelector('[data-co469-seal]').value.trim()||null,sampled:row.querySelector('[data-co469-sampled]').checked};this.dirty.set(b.bag_id,v);ProductContext.dirty=true;if(n.hasAttribute('data-co469-seal'))this.scheduleSeals();row.querySelector('[data-co469-net]').textContent=CobaltMetal.kg(this.net(v.actual_gross_kg));row.querySelector('[data-co469-row-state]').textContent=this.t(this.done(v)?'完成':'待完善',this.done(v)?'Done':'Incomplete');});
  for(const b of document.querySelectorAll('[data-co469-rename]'))b.onclick=()=>this.run(()=>this.renameBag(b.dataset.co469Rename));
  const importButton=document.getElementById('co469-sheet-import');
  if(importButton)importButton.onclick=()=>this.run(()=>this.importSheet());
  for(const b of document.querySelectorAll('[data-co469-page]'))b.onclick=()=>this.run(async()=>{await this.ensureSaved();await Router.go('/receipts/'+d.id+'?bag_page='+b.dataset.co469Page);});
  for(const b of document.querySelectorAll('[data-co469-bulk]'))b.onclick=()=>this.run(()=>this.bulk(b.dataset.co469Bulk));
  for(const b of document.querySelectorAll('[data-co469-action]'))b.onclick=()=>this.run(()=>this.action(b.dataset.co469Action,b.textContent));
  for(const b of document.querySelectorAll('[data-co469-intake]'))b.onclick=()=>this.run(()=>this.intake(b.dataset.co469Intake,b.textContent));
  const target=document.getElementById('co469-location');if(target)target.onchange=()=>this.target=target.value;
  const place=document.getElementById('co469-place-preview');if(place)place.onclick=()=>this.run(()=>this.place());
  const form=document.getElementById('co469-placement');if(form)form.onsubmit=e=>{e.preventDefault();place?.click();};
 },
 async run(fn){if(this.busy)return;this.busy=true;try{await fn();}catch(e){const n=document.getElementById('co469-error');if(n)n.textContent=this.error(e);else notify(this.error(e));}finally{this.busy=false;}},
 showSealConflicts(conflicts){
  const messages=new Map();
  for(const conflict of conflicts){const list=messages.get(conflict.bag_id)||[];list.push(conflict.conflicting_bag_no);messages.set(conflict.bag_id,list);}
  for(const input of document.querySelectorAll('.co469-page [data-co469-seal]')){
   const row=input.closest('tr'),matches=messages.get(row.dataset.co469Bag),note=document.getElementById(input.getAttribute('aria-describedby'));
   if(!note)continue;
   const names=(matches||[]).filter(Boolean);
   const generic=matches?.includes(null)?this.t('铅封号与其他授权范围的吨包重复','Seal already used by a bag outside this account’s scope'):'';
   note.textContent=[names.length?this.t('铅封号与吨包 ', 'Seal already used by bag ')+names.join(' / ')+this.t(' 重复',''):'',generic].filter(Boolean).join(' · ');
   if(matches)input.setAttribute('aria-invalid','true');else input.removeAttribute('aria-invalid');
  }
 },
 scheduleSeals(){
  const d=this.data,sequence=++this.sealSequence;
  clearTimeout(this.sealTimer);
  const draft=new Map(d.w.bags.map(b=>[b.bag_id,this.value(b)])),local=[];
  for(const [id,value] of this.dirty)if(value.seal_no)for(const b of d.w.bags){
   const other=draft.get(b.bag_id);
   if(other.bag_id!==id&&other.seal_no.toLowerCase()===value.seal_no.toLowerCase()){
    local.push({bag_id:id,conflicting_bag_no:b.bag_no});
   }
  }
  this.showSealConflicts(local);
  this.sealTimer=setTimeout(async()=>{
   const bags=[...this.dirty.values()].map(({bag_id,seal_no})=>({bag_id,seal_no}));
   try{
    const r=await API.request('/cobalt/preparations/'+d.id+'/work/seal-check',{method:'POST',body:{bags}});
    if(sequence===this.sealSequence&&d===this.data&&this.active())this.showSealConflicts(r.conflicts);
   }catch{/* Save still validates against the database. */}
  },250);
 },
 async renameBag(id){
  await this.ensureSaved();
  const d=this.data,bag=d.w.bags.find(b=>b.bag_id===id),t=this.t;
  if(!bag)return;
  dialog(t('修改袋号','Edit Bag Number'),'<form id="co469-rename" class="user-form"><label>'+
   t('新袋号','New Bag Number')+'<input name="bag_no" value="'+esc(bag.bag_no)+'" maxlength="48" required></label>'+
   '<p class="error" role="alert"></p><button class="button primary">'+t('保存袋号','Save Bag Number')+'</button></form>');
  $('co469-rename').onsubmit=e=>UI46Pages.submit(e,async()=>{
   await API.request('/cobalt/preparations/'+d.id+'/work/save',{method:'POST',body:{
    batch_version:d.w.work.version,bags:[{bag_id:id,version:bag.version,bag_no:e.target.elements.bag_no.value}]
   }});
   $('dialog').close();await this.load(d.id);
  });
 },
 async importSheet(){
  await this.ensureSaved();
  const d=this.data,t=this.t,path='/cobalt/preparations/'+d.id+'/work';
  dialog(t('导入钴备货装箱单','Import Cobalt Preparation Packing List'),'<form id="co469-sheet" class="user-form"><label>'+
   t('备货装箱单','Preparation Packing List')+'<input name="workbook" type="file" accept=".xlsx,.xls" required></label>'+
   '<p class="error" role="alert"></p><button class="button primary">'+t('读取预览','Preview Import')+'</button></form>');
  const form=$('co469-sheet');
  form.onsubmit=e=>UI46Pages.submit(e,async()=>{
   const file=form.elements.workbook.files[0];
   if(!file||file.size>1000000)throw Error(t('请选择不超过 1 MB 的 Excel 文件','Choose an Excel file up to 1 MB'));
   const file_base64=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(reader.error);
    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
   });
   const body={batch_version:d.w.work.version,file_base64};
   const {items}=await API.request(path+'/sheet-preview',{method:'POST',body});
   const rekeyed=items.filter(row=>row.original_bag_no!==row.bag_no).length;
   if(!await OperationConfirm.ask({title:t('确认导入备货数据','Confirm Preparation Import'),
    rows:[[t('备货批次','Preparation Lot'),d.p.preparation_batch_no],[t('袋数','Bag Count'),items.length],
     [t('替换系统生成的袋号','Generated Bag Numbers to Replace'),rekeyed],
     [t('首袋','First Bag'),items[0].original_bag_no+' → '+items[0].bag_no],
     [t('末袋','Last Bag'),items.at(-1).original_bag_no+' → '+items.at(-1).bag_no]],
    note:t('确认后将保存表中的毛重、铅封和取样结果。','Confirmation saves the gross weights, seals and sampling results from the file.')}))return;
   await API.request(path+'/save',{method:'POST',body});
   $('dialog').close();await this.load(d.id);
  });
 },
 async ensureSaved(){if(this.dirty.size)await this.save();},
 async save(){if(!this.dirty.size){const n=document.getElementById('co469-message');if(n)n.textContent=this.t('没有需要保存的修改','No changes to save');return;}for(const v of this.dirty.values())if(v.actual_gross_kg!==null&&this.net(v.actual_gross_kg)===null)throw Error(this.t('毛重须为大于3 kg的有效数值','Gross weight must be a valid number above 3 kg'));const d=this.data,target=this.target,form=document.getElementById('co469-work-draft');if(form)window.DocumentDrafts?.arm(form);try{await API.request('/cobalt/preparations/'+d.id+'/work/save',{method:'POST',body:{batch_version:d.w.work.version,bags:[...this.dirty.values()]}});
  }catch(e){if(e.details?.conflicts)this.showSealConflicts(e.details.conflicts);throw e;}await this.load(d.id);this.target=target;const n=document.getElementById('co469-location');if(n)n.value=target;document.getElementById('co469-message').textContent=this.t('备货资料已保存','Preparation work saved');},
 async bulk(action){await this.ensureSaved();const d=this.data,body={batch_version:d.w.work.version,selection:d.w.bags.map(b=>b.bag_id),action},preview=await API.request('/cobalt/preparations/'+d.id+'/work/bulk-preview',{method:'POST',body});if(!preview.affected_count){document.getElementById('co469-message').textContent=this.t('本页无需重复确认','No pending items on this page');return;}if(!await OperationConfirm.ask({title:this.t(action==='confirm_sampling'?'确认本页取样':'确认本页默认毛重',action==='confirm_sampling'?'Confirm Sampling on This Page':'Use Default Gross on This Page'),rows:[[this.t('备货批次号','Preparation Lot Number'),d.p.preparation_batch_no],[this.t('涉及袋数','Affected Bags'),preview.affected_count],...(action==='confirm_default_weight'?[[this.t('毛重（kg / 袋）','Gross (kg / bag)'),preview.gross_kg]]:[])]}))return;await API.request('/cobalt/preparations/'+d.id+'/work/bulk-apply',{method:'POST',body:{...body,preview_hash:preview.preview_hash}});await this.load(d.id);},
 async place(){const selected=this.target;if(!selected)throw Error(this.t('请选择目标货位','Select a target location'));await this.ensureSaved();const d=this.data,l=this.locations().find(l=>l.id===selected);if(!l)throw Error(this.t('货位已变化，请重新选择','Location changed; select again'));const body={preparation_id:d.id,batch_version:d.w.work.version,selection:'ALL',target_location_id:l.id,target_version:l.version,source:'PREPARATION'},preview=await API.request('/cobalt/stock/place-preview',{method:'POST',body});if(!preview.affected_count)throw Error(this.t('整批已位于该货位','The whole batch is already at this location'));if(!await OperationConfirm.ask({title:this.t('确认整批货位安排','Confirm Whole-Batch Placement'),rows:[[this.t('备货批次号','Preparation Lot Number'),d.p.preparation_batch_no],[this.t('目标货位','Target Location'),preview.target_code],[this.t('涉及袋数','Affected Bags'),preview.affected_count]]}))return;await API.request('/cobalt/stock/place',{method:'POST',body:{...body,preview_hash:preview.preview_hash}});await this.load(d.id);},
 async action(action,title){if(action==='save')return this.save();await this.ensureSaved();const d=this.data;if(action==='checks'){const r=await API.request('/cobalt/preparations/'+d.id+'/work/issues');await OperationConfirm.ask({title:this.t('完工检查','Completion Checks'),rows:[[this.t('检查结果','Result'),this.t(r.ready?'全部通过':'仍有缺项',r.ready?'All Passed':'Incomplete')],[this.t('未录入毛重','Gross Missing'),r.unconfirmed_weight],[this.t('缺少铅封号','Seals Missing'),r.missing_seal],[this.t('未完成取样','Sampling Pending'),r.unsampled]]});return;}let reason='';const reasonRequired=['return','amend-request','amend-approve','amend-reject'].includes(action);if(!await OperationConfirm.ask({title,rows:[[this.t('备货批次号','Preparation Lot Number'),d.p.preparation_batch_no]],comment:reasonRequired,commentRequired:reasonRequired,onComment:value=>reason=value}))return;await API.request('/cobalt/preparations/'+d.id+'/work/'+action,{method:'POST',body:{batch_version:d.w.work.version,...(reasonRequired?{reason}:{})}});await this.load(d.id);},
 async intake(action,title){const d=this.data;let reason='';const required=['reject','withdraw'].includes(action);if(!await OperationConfirm.ask({title,rows:[[this.t('备货批次号','Preparation Lot Number'),d.p.preparation_batch_no]],comment:required,commentRequired:required,onComment:v=>reason=v}))return;await API.request('/cobalt/preparations/'+d.id+'/'+action,{method:'POST',body:{version:d.p.version,...(required?{reason}:{})}});await this.load(d.id);}
};
