'use strict';

const clearancePrint=document.getElementById('clearance-print');
if(clearancePrint){
 const direction=document.getElementById('clearance-print-direction');
 const update=()=>{document.body.dataset.printDirection=direction.value;};
 direction.addEventListener('change',update);
 clearancePrint.addEventListener('click',()=>{update();window.print();});
 update();
}

window.CustomsClearance={
 steps:[
  ['loaded','装车','Loaded'],['printed','BP 申报','BP Declaration'],['cgw','CGW 证书','CGW Certificate'],
  ['royalty','资源税申报','Royalty Tax Declaration'],['gu','GU','GU'],['ex1','EX1','EX1'],
  ['lg','LG / BAE / BS','LG / BAE / BS'],['eSeal','电子铅封','E-Seal']
 ],
 dates:[
  ['declared','申报发送日期','Declaration Sent Date'],['labDate','实验室证书接收日期','Lab Certificate Date'],
  ['ready','清关文件备妥日期','Clearance Documents Ready Date']
 ],
 t:(zh,en)=>I18n.label(zh,en),
 path(tab){return '/customs/'+(tab==='clearance'?'clearance-files':'release-files');},
 async render(tab){
  const view=location.href,q=new URLSearchParams(location.search),endpoint=(tab==='release'?'/customs/release-files/candidates':'/customs/clearance-files')+'?'+q;
  const [data,archive]=await Promise.all([API.request(endpoint),tab==='release'?API.request('/customs/release-files?'+new URLSearchParams({page:q.get('release_page')||1})):null]);
  if(location.href!==view||!ProductContext.isCopper())return;
  const t=this.t,path=this.path(tab),title=tab==='release'?t('放车文件管理','Vehicle Release Documents'):t('清关文件管理','Clearance Document Management');
  const controls='<form class="filters wms-filter-row" data-clearance-filter>'+
   '<label>'+t('BP 号','BP No.')+'<input name="bp" type="search" maxlength="80" value="'+esc(q.get('bp')||'')+'"></label>'+
   '<label>'+t('批次号','Lot No.')+'<input name="lot" type="search" maxlength="160" value="'+esc(q.get('lot')||'')+'"></label>'+
   '<label>'+t('买方','Buyer')+'<select name="customer_id"><option value="">'+t('全部','All')+'</option>'+
   data.customers.map(row=>'<option value="'+esc(row.id)+'"'+(q.get('customer_id')===row.id?' selected':'')+'>'+esc(row.name)+'</option>').join('')+'</select></label>'+
   '<div class="wms-filter-actions"><a class="button secondary" href="'+path+'">'+t('重置','Reset')+'</a><button class="button primary" type="submit">'+t('查询','Search')+'</button></div></form>';
  const action=tab==='release'?t('预览放车单','Preview Release Document'):t('批量录入日期与进度','Enter Dates and Progress');
  const marks='<div class="business-toolbar"><span data-clearance-selection aria-live="polite"></span>'+
   '<button type="button" class="button primary" data-clearance-action disabled>'+action+'</button></div>';
  const pager=this.pager(data,q,path,'page',t('BP 批次分页','BP Lots Pagination'));
  const archiveSection=archive?this.archive(archive,q):'';
  Router.page(title,'<div class="wms-page clearance-workspace" data-no-i18n>'+CustomsWorkspace.nav(tab)+
   '<section class="wms-section">'+controls+'</section><section class="wms-section">'+marks+
   '<div data-clearance-groups>'+this.groups(tab,data.groups)+'</div>'+pager+
   '<p class="wms-feedback error" role="alert" data-clearance-error></p></section>'+archiveSection+'<dialog id="clearance-editor"></dialog></div>');
  const root=document.querySelector('.clearance-workspace'),selected=new Map();
  const items=new Map(data.groups.flatMap(group=>group.items.map(row=>[row.id,{group,row}])));
  const eligible=({group,row})=>!group.source_pending&&(tab==='clearance'||row.dates.ready&&!row.release_id&&!row.exited);
  const refresh=()=>{
   const anchor=[...selected.values()][0];
   for(const box of root.querySelectorAll('[data-clearance-lot]')){
    const entry=items.get(box.dataset.clearanceLot);
    const compatible=!anchor||(tab==='clearance'?anchor.group.id===entry.group.id:
     anchor.group.project_id===entry.group.project_id&&anchor.group.customer_id===entry.group.customer_id);
    box.checked=selected.has(entry.row.id);box.disabled=!eligible(entry)||!compatible;
   }
   root.querySelector('[data-clearance-action]').disabled=!selected.size;
   root.querySelector('[data-clearance-selection]').textContent=t('已选 ','Selected ')+selected.size+t(' 个批次',' lots');
  };
  root.querySelector('[data-clearance-filter]').onsubmit=event=>{
   event.preventDefault();
   const params=new URLSearchParams([...new FormData(event.target)].filter(([,value])=>value.trim()));
   Router.go(path+(params.size?'?'+params:''));
  };
  for(const form of root.querySelectorAll('[data-clearance-page-jump]')){
   form.onsubmit=event=>{
    event.preventDefault();
    Router.go(path+'?'+new URLSearchParams(new FormData(form)));
   };
  }
  root.querySelector('[data-clearance-groups]').addEventListener('change',event=>{
   const id=event.target.dataset.clearanceLot;
   if(!id)return;
   if(event.target.checked)selected.set(id,items.get(id));else selected.delete(id);
   refresh();
  });
  root.querySelector('[data-clearance-groups]').addEventListener('click',event=>{
   const single=event.target.closest('[data-clearance-edit]'),group=event.target.closest('[data-clearance-all]');
   if(single)this.edit(root,[items.get(single.dataset.clearanceEdit)],false,false);
   if(group){
    const entries=[...items.values()].filter(item=>item.group.id===group.dataset.clearanceAll);
    if(entries.length)this.edit(root,entries,true,true);
   }
  });
  root.querySelector('[data-clearance-action]').onclick=()=>{
   const entries=[...selected.values()];
   if(entries.length){if(tab==='release')this.preview(root,entries);else this.edit(root,entries,true,false);}
  };
  refresh();
  if(tab==='clearance'&&data.groups.length)this.refreshTimingAtDayChange(root,view,endpoint);
 },
 refreshTimingAtDayChange(root,view,endpoint){
  let date=BusinessTime.today();
  const tick=async()=>{
   if(!root.isConnected||location.href!==view)return;
   const now=BusinessTime.today();
   if(now!==date){
    try{
     const {groups}=await API.request(endpoint);
     if(!root.isConnected||location.href!==view)return;
     const timings=new Map(groups.map(group=>[group.id,group.timing]));
     for(const slot of root.querySelectorAll('[data-clearance-timing]')){
      if(timings.has(slot.dataset.clearanceTiming))slot.innerHTML=this.timing(timings.get(slot.dataset.clearanceTiming));
     }
     date=now;
    }catch{
     // Keep the values visible and retry on the next tick if the connection drops.
    }
   }
   setTimeout(tick,60000);
  };
  setTimeout(tick,60000);
 },
 timing(timing){
  const t=this.t;
  const metric=(label,value,unit)=>'<div class="clearance-duration-metric"><div>'+esc(label)+'</div>'+
   '<div class="clearance-duration-value"><strong>'+esc(value??'—')+'</strong> '+esc(unit)+'</div></div>';
  const metrics=metric(t('客户清关时间','Customer Clearance Time'),timing?.calendar_days,t('自然日','calendar days'))+
   metric(t('清关代理清关时间','Agency Clearance Time'),timing?.working_days,t('工作日','working days'));
  const caption=timing?esc(t('装车 ','Loaded ')+timing.start+' → '+
   (timing.finished?t('备妥 ','Ready '):t('截至今日 ','Through Today '))+timing.end)+
   ' <span class="clearance-duration-status '+(timing.finished?'finished':'running')+'">'+
   esc(timing.finished?t('已结算','Final') :t('计时中','Counting'))+'</span>':
   esc(t('装车记录不完整','Loading Records Incomplete'));
  return '<div class="clearance-duration-metrics">'+metrics+'</div><div class="clearance-duration-caption">'+caption+'</div>';
 },
 groups(tab,groups){
  const t=this.t,clearance=tab==='clearance',names=clearance?this.dates.map(([,zh,en])=>t(zh,en)):[t('清关文件备妥日期','Clearance Documents Ready Date')];
  if(!groups.length)return '<p class="wms-feedback">'+t('当前条件下没有 BP 批次','No BP lots match the filters')+'</p>';
  const columns=['',t('批次号','Lot No.'),t('车牌号','Truck Plate'),...names,t('状态','Status'),...(clearance?[t('操作','Actions')]:[])];
  return groups.map(group=>{
   const card=clearance?'<div class="clearance-steps">'+this.steps.map(([key,zh,en])=>{
    const total=group.items.length,done=group.items.filter(row=>row.steps[key]===true).length;
    const state=total&&done===total?'done':done?'partial':'';
    return '<div class="clearance-step '+state+'"><strong>'+esc(t(zh,en))+'</strong><small>'+done+'/'+total+' '+
     esc(state==='done'?t('完成','Complete'):state==='partial'?t('部分完成','Partial'):t('待处理','Pending'))+'</small></div>';
   }).join('')+'</div>':'';
   const button=clearance&&!group.source_pending&&group.items.length?'<button type="button" class="button secondary" data-clearance-all="'+esc(group.id)+'">'+
    t('整组录入（','Enter all (')+group.items.length+t(' 批）',' lots)')+'</button>':'';
   const rows=group.items.map(row=>{
    const done=this.steps.filter(([key])=>row.steps[key]===true).length;
    const next=this.steps.find(([key])=>row.steps[key]!==true);
    const status=group.source_pending?t('BP 待同步','BP Sync Required'):
     clearance?(next?t('待 ','Pending ')+t(...next.slice(1)):t('全部完成','Complete')):
     row.exited?t('已出厂','Exited'):row.release_id?t('已生成','Issued'):row.dates.ready?t('已备妥','Ready'):t('待备妥','Pending');
    const selection='<input type="checkbox" data-clearance-lot="'+esc(row.id)+'" aria-label="'+esc(t('选择 ','Select ')+row.lot)+'">';
    const dates=(clearance?this.dates.map(([key])=>row.dates[key]):[row.dates.ready]).map(value=>esc(value||t('待补录','Pending entry')));
    const progress=clearance?'<progress aria-label="'+esc(row.lot)+'" value="'+done+'" max="'+this.steps.length+'"></progress><br>'+done+'/'+this.steps.length+' ':'';
    const actions=clearance?['<button type="button" class="button secondary compact" data-clearance-edit="'+esc(row.id)+'"'+
     (group.source_pending?' disabled':'')+'>'+t('录入 / 跟踪','Enter / Track')+'</button>']:[];
    return '<tr>'+[selection,esc(row.lot),esc(row.truck),...dates,progress+esc(status),...actions].map(value=>'<td>'+value+'</td>').join('')+'</tr>';
   }).join('');
   const title='<div class="business-toolbar"><h2>'+esc(group.bp)+' · '+esc(group.customer)+'</h2>'+button+'</div>';
   const duration=clearance?'<div class="clearance-duration" data-clearance-timing="'+esc(group.id)+'">'+this.timing(group.timing)+'</div>':'';
   return '<section class="clearance-group"><header class="clearance-group-header">'+title+duration+'</header>'+card+
    '<div class="table-scroll" tabindex="0" role="region" aria-label="'+esc(group.bp)+'"><table><thead><tr>'+
    columns.map(label=>'<th scope="col">'+esc(label)+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div></section>';
  }).join('');
 },
 pager({page,page_size,total},q,path,param,label){
  const t=this.t,last=Math.max(1,Math.ceil(total/page_size));
  if(last===1&&page===1)return '';
  const params=new URLSearchParams(q);
  params.delete(param);
  const url=number=>{const query=new URLSearchParams(params);query.set(param,number);return path+'?'+query;};
  const link=(number,caption,name)=>'<a class="clearance-page-item" href="'+esc(url(number))+'" aria-label="'+esc(name)+'">'+esc(caption)+'</a>';
  const arrow=(number,caption,name,enabled)=>enabled?link(number,caption,name):
   '<span class="clearance-page-item" aria-hidden="true">'+caption+'</span>';
  const current=Math.min(page,last),first=Math.max(1,Math.min(current-2,last-4));
  const numbers=last<=7?Array.from({length:last},(_,i)=>i+1):
   [...new Set([1,...Array.from({length:5},(_,i)=>first+i),last])];
  const links=numbers.map((number,i)=>(i&&number-numbers[i-1]>1?'<span class="clearance-page-gap" aria-hidden="true">…</span>':'')+
   (number===page?'<span class="clearance-page-item" aria-current="page">'+number+'</span>':
    link(number,number,t('第 '+number+' 页','Page '+number))));
  const jump=last>7?'<form class="clearance-page-jump" action="'+esc(path)+'" data-clearance-page-jump>'+
   [...params].map(([name,value])=>'<input type="hidden" name="'+esc(name)+'" value="'+esc(value)+'">').join('')+
   '<label>'+t('页码','Page')+' <input type="number" name="'+param+'" min="1" max="'+last+'" required></label>'+
   '<button class="button secondary compact" type="submit">'+t('跳转','Go')+'</button></form>':'';
  return '<nav class="clearance-pager" aria-label="'+esc(label)+'"><div class="clearance-page-links">'+
   arrow(Math.min(page-1,last),'«',t('上一页','Previous'),page>1)+links.join('')+
   arrow(page+1,'»',t('下一页','Next'),page<last)+'</div>'+jump+'</nav>';
 },
 archive(archive,q){
  const t=this.t,{items}=archive;
  const pages=this.pager(archive,q,this.path('release'),'release_page',t('放车单档案分页','Release Archive Pagination'));
  const rows=items.map(row=>'<tr><td>'+esc(row.document_no)+'</td><td>'+esc(row.bp_numbers.join(' / ')||'—')+'</td><td>'+esc(row.customer)+'</td><td>'+row.count+'</td><td>'+
   esc(BusinessTime.display(row.created_at))+'</td><td><a class="button secondary" target="_blank" rel="noopener" href="'+
   esc(API.link('/api/v1/customs/release-files/'+row.id+'/print'))+'">'+t('预览 / 打印','Preview / Print')+'</a></td></tr>').join('');
  return '<section class="wms-section"><h2>'+t('放车单档案','Release Document Archive')+'</h2>'+
   (items.length?'<div class="table-scroll"><table><thead><tr>'+[t('放车单号','Release No.'),t('BP 号','BP No.'),t('买方','Buyer'),t('批次数','Lots'),
    t('生成时间','Issued At'),t('操作','Actions')].map(label=>'<th scope="col">'+esc(label)+'</th>').join('')+
    '</tr></thead><tbody>'+rows+'</tbody></table></div>':'<p>'+t('暂无放车单','No release documents')+'</p>')+pages+'</section>';
 },
 dialog(root,title,body,action,submit){
  const t=this.t,dialog=root.querySelector('#clearance-editor');
  dialog.innerHTML='<form><h2>'+esc(title)+'</h2>'+body+
   '<p class="wms-feedback error" role="alert"></p><div class="business-toolbar">'+
   '<button type="button" class="button secondary" data-cancel>'+t('取消','Cancel')+'</button>'+
   '<button type="submit" class="button primary">'+esc(action)+'</button></div></form>';
  const form=dialog.querySelector('form');
  form.querySelector('[data-cancel]').onclick=()=>dialog.close();
  form.onsubmit=async event=>{
   event.preventDefault();
   const button=form.querySelector('[type=submit]');
   button.disabled=true;
   try{await submit(new FormData(form));dialog.close();await Router.show();}
   catch(error){form.querySelector('[role=alert]').textContent=error.message;}
   finally{button.disabled=false;}
  };
  dialog.showModal();
 },
 edit(root,entries,batch,all){
  const t=this.t,{group,row}=entries[0];
  const fields=this.dates.map(([key,zh,en])=>'<label>'+esc(t(zh,en))+'<input type="date" name="'+key+
   '" value="'+esc(batch?'':row.dates[key]||'')+'"></label>').join('');
  const controls=this.steps.map(([key,zh,en])=>{
   const count=entries.filter(({row})=>row.steps[key]===true).length;
   return '<label>'+esc(t(zh,en))+' · '+count+'/'+entries.length+'<select name="step-'+key+'">'+
    [['',t('保持现状','Keep existing')],['true',t('标记完成','Complete')],['false',t('标记待处理','Pending')]]
     .map(([value,label])=>'<option value="'+value+'">'+esc(label)+'</option>').join('')+'</select></label>';
  }).join('');
  const text=t('日期留空时保留原值。清除单笔日期可勾选对应的清除选项。','Blank dates retain their values. Use Clear to remove a date on a single lot.');
  const clear=batch?'':this.dates.map(([key,zh,en])=>'<label><input type="checkbox" name="clear-'+key+'"> '+esc(t('清除 ','Clear ')+t(zh,en))+'</label>').join('');
  this.dialog(root,batch?t('批量录入清关日期与进度','Enter Clearance Dates and Progress'):t('录入清关日期与进度','Enter Clearance Dates and Progress'),
   '<p>'+esc(group.bp)+' · '+esc(entries.map(item=>item.row.lot).join('、'))+'</p><p>'+esc(text)+'</p>'+
   '<div class="clearance-fields">'+fields+'</div>'+(clear?'<div class="clearance-fields">'+clear+'</div>':'')+
   '<h3>'+t('清关步骤','Clearance Steps')+'</h3><div class="clearance-fields">'+controls+'</div>',t('保存','Save'),async form=>{
    const dates=Object.fromEntries(this.dates.flatMap(([key])=>form.has('clear-'+key)?[[key,null]]:form.get(key)?[[key,form.get(key)]]:[]));
    const steps=Object.fromEntries(this.steps.filter(([key])=>form.get('step-'+key)).map(([key])=>[key,form.get('step-'+key)==='true']));
    await API.request('/customs/clearance-files/'+group.id,{method:'POST',body:{revision:group.revision,all,
     items:entries.map(({row})=>({id:row.id,version:row.version})),dates,steps}});
   });
 },
 preview(root,entries){
  const t=this.t,byBP=new Map();
  for(const {group,row} of entries){
   if(!byBP.has(group.id))byBP.set(group.id,{id:group.id,revision:group.revision,items:[]});
   byBP.get(group.id).items.push({id:row.id,version:row.version});
  }
  const rows=entries.map(({row})=>'<tr>'+[row.lot,row.bp,row.truck,row.driver,row.passport,row.net_mt,row.gross_mt].map(value=>'<td>'+esc(value||'—')+'</td>').join('')+'</tr>').join('');
  const headings=[t('批次号','Lot No.'),t('BP 号','BP No.'),t('车牌号','Truck Plate'),
   t('司机姓名','Driver Name'),t('司机护照号','Driver Passport No.'),t('净重（吨）','Net Weight (MT)'),t('毛重（吨）','Gross Weight (MT)')];
  const table='<div class="table-scroll"><table><thead><tr>'+headings.map(value=>'<th scope="col">'+esc(value)+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>';
  this.dialog(root,t('放车单预览','Release Document Preview'),'<p>'+esc(entries[0].group.customer)+'</p>'+table+
   '<p>'+t('放车单用于文件交接签字，由买方押车人确认。','The buyer’s escort signs the clearance document handover.')+'</p>',
   t('确认生成','Confirm Issue'),async()=>{
    await API.request('/customs/release-files',{method:'POST',body:{groups:[...byBP.values()]}});
   });
 }
};
