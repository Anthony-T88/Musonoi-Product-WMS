'use strict';
window.DocumentArchivePrint=(()=>{
 const id='[0-9a-f-]{36}',detailRoute=new RegExp(
  '^/(?:receipts|preparation|preparation/work-plans|outbounds|outbounds/loads|loading-plans/orders|loading-plans/execution|(?:receipts|loading-plans|outbounds|stock-outbound)/historical)/'+id+'(?:/work)?$');
 const paperId='wms-archive-print',buttonId='wms-archive-print-button';
 const pagedTables=new WeakMap(),localRows=new WeakMap();
 // Use the common authenticated client without the screen-specific response observers.
 const request=API.request.bind(API);
 const omitted=[
  '[aria-hidden="true"]','nav','dialog','footer','script','style','svg','iframe','embed','object',
  '.wms-help','[data-preparation-work-history]','.r10-work-details','#v262-history',
  '.r10-step-roles','.ux10-flow-person','.op-flow-person','.v34-table-tools','.v34-pagination','.co-pager','.co469-toolbar','.co-work-table-guide',
  '.p46-related-nav','.back-link','[data-task-notice]','[role="tablist"]','.r10-native-hidden','.r10-history-pager',
  'label:has(> #v261-filter)','label:has(> [data-v261-mark])','[data-sys-code="SYS-13"]'
 ].join(',');
 const groups='.p46-facts,.wms-facts,.loading-plan-facts,.co469-meta,.co469-stats,.shipping-kpis,.v34-kpi-grid,.r5-document-metrics,.co-stock-metrics,.co-work-metrics,.wms-summary-grid,.lot-context-grid,.lot-metric-grid,.p46-stat-strip';
 const actionColumn=/^(?:操作|作业|actions?|operations?)$/i,selectionColumn=/^(?:选择|select(?:ion)?|sélection)$/i;
 const message={
  button:['打印归档','Print for Filing','Imprimer pour archivage'],
  loading:['正在整理归档明细…','Preparing the filing copy…','Préparation du document…'],
  changed:['单据或明细已变化，请刷新后再打印归档。','The document changed. Refresh it before printing.','Le document a changé. Actualisez-le avant de l’imprimer.'],
  failed:['归档明细未能完整加载，请重试。','The full document could not be loaded. Try again.','Le chargement complet a échoué. Réessayez.'],
  dirty:['请先保存或撤销当前修改，再打印归档。','Save or discard your changes before printing.','Enregistrez ou annulez vos modifications avant d’imprimer.'],
  partial:['此预览仅包含已加载的明细页，不能作为完整归档。请使用页面上的「打印归档」。','This preview contains only the loaded detail pages. Use Print for Filing for the complete document.','Cet aperçu contient uniquement les pages chargées. Utilisez « Imprimer pour archivage » pour le document complet.'],
  yes:['是','Yes','Oui'],no:['否','No','Non']
 };
 function t(key){
  const language=document.documentElement.lang;
  return message[key][language==='fr'?2:language==='en'?1:0];
 }
 function element(tag,className,text){
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(text)node.textContent=text;
  return node;
 }
 function current(){
  const root=document.getElementById('page-content');
  if(!window.AppSignedIn||!detailRoute.test(location.pathname)||!root?.childElementCount||
     root.closest('[hidden]')||root.querySelector('.wms-route-error')||
     !root.querySelector('table,dl,.p46-document-banner,.wms-identity,.loading-plan-facts,.co469-page'))return null;
  return root;
 }
 function paged(target,data,{field,size,total,read,rows,key}){
  const table=typeof target==='string'?document.querySelector('#page-content '+target):target;
  if(table)pagedTables.set(table,{page:data[field],totalPages:Math.ceil(total/size),read,rows,key,version:key(data)});
 }
 function fullRows(table,render){localRows.set(table,render);}
 function plan(root){
  return [...root.querySelectorAll('table')].filter(table=>!table.closest('[hidden]:not(tr,td,th),.r10-native-hidden')&&pagedTables.get(table)?.totalPages>1);
 }
 function hasUnsavedRows(root){
  const id=location.pathname.match(/[0-9a-f-]{36}/)?.[0];
  return root.querySelector('#co469-work-draft')&&window.CobaltPreparation469?.dirty.size||
   root.querySelector('#v261-detail-items')&&typeof V262!=='undefined'&&[...V262.drafts.keys()].some(key=>key.startsWith(id+':'));
 }
 function rowsFromHTML(html){
  const table=document.createElement('table');
  table.innerHTML='<tbody>'+html+'</tbody>';
  return [...table.tBodies[0].rows];
 }
 function changed(){return Object.assign(Error('Document changed'),{printMessage:'changed'});}
 async function loadPages(tables,stillCurrent){
  const result=new Map();
  for(const table of tables){
   const part=pagedTables.get(table),rows=[],rendered=[...table.tBodies[0].rows];
   for(let page=1;page<=part.totalPages;page++){
    if(!stillCurrent())throw changed();
    if(page===part.page){rows.push(...rendered);continue;}
    const data=await part.read(page);
    if(part.key(data)!==part.version)throw changed();
    rows.push(...rowsFromHTML(part.rows(data,page)));
   }
   result.set(table,rows);
  }
  return result;
 }
 function sizeColumns(table,columns){
  const heading=table.tHead?.rows[0];
  if(!heading||heading.cells.length!==columns||[...heading.cells].some(cell=>cell.colSpan>1))return;
  const rows=[...(table.tBodies[0]?.rows||[])].filter(row=>row.cells.length===columns);
  const sample=rows.filter((_,i)=>i%Math.max(1,Math.ceil(rows.length/24))===0||i===rows.length-1);
  const estimate=text=>text.trim().replace(/[^\x00-\xff]/g,'aa').length;
  const weights=[...heading.cells].map((cell,i)=>{
   const data=sample.map(row=>estimate(row.cells[i].textContent)).sort((a,b)=>a-b);
   return Math.min(26,Math.max(7,estimate(cell.textContent)*.8,data[Math.floor(data.length*.8)]||0));
  });
  const total=weights.reduce((sum,weight)=>sum+weight,0),group=element('colgroup');
  for(const weight of weights){
   const col=element('col');col.style.width=weight/total*100+'%';group.append(col);
  }
  if(table.caption)table.caption.after(group);
  else table.prepend(group);
 }
 function tableCopy(source,context){
  const table=element('table'),heads=source.tHead?.rows[0];
  const simple=source.tHead?.rows.length===1&&[...heads.cells].every(cell=>cell.colSpan===1);
  const liveRows=[...(source.tBodies[0]?.rows||[])];
  const controls=new Set(simple?[...heads.cells].filter(cell=>{
   const label=cell.textContent.trim();
   if(selectionColumn.test(label)||(!label&&cell.querySelector('button,input')))return true;
   if(!actionColumn.test(label))return false;
   return liveRows.every(row=>{
    const bodyCell=row.cells[cell.cellIndex];
    if(!bodyCell||bodyCell.colSpan>1||!bodyCell.textContent.trim())return true;
    const value=bodyCell.cloneNode(true);
    for(const control of value.querySelectorAll('a.button,button,input'))control.remove();
    return !value.textContent.trim();
   });
  }).map(cell=>cell.cellIndex):[]);
  const caption=source.caption&&copy(source.caption,context);
  if(caption)table.append(caption);
  for(const group of [source.tHead,...source.tBodies,source.tFoot].filter(Boolean)){
   const section=element(group.localName);
    const replacement=group===source.tBodies[0]&&(context.rows.get(source)||(localRows.has(source)&&rowsFromHTML(localRows.get(source)())));
    const rows=replacement||[...group.rows];
   for(const row of rows){
    if(row.hidden&&!source.hasAttribute('data-table-print-rows'))continue;
    const printed=element('tr');
    for(const cell of row.cells){
     if(cell.colSpan===1&&controls.has(cell.cellIndex))continue;
     const text=copy(cell,context,true);
     if(!text)continue;
     if(cell.colSpan>1)text.colSpan=cell.colSpan-[...controls].filter(i=>i>=cell.cellIndex&&i<cell.cellIndex+cell.colSpan).length;
     if(cell.rowSpan!==1)text.rowSpan=cell.rowSpan;
     printed.append(text);
    }
    if(printed.children.length)section.append(printed);
   }
   if(section.children.length)table.append(section);
  }
  if(!table.tBodies.length&&!table.tHead)return null;
  const columns=Math.max(0,...[...table.rows].map(row=>[...row.cells].reduce((count,cell)=>count+cell.colSpan,0)));
  sizeColumns(table,columns);
  context.columns=Math.max(context.columns,columns);
  return table;
 }
 function copy(source,context,inCell=false){
  if(source.nodeType===Node.TEXT_NODE)return document.createTextNode(source.nodeValue);
  if(source.nodeType!==Node.ELEMENT_NODE||source.matches(omitted))return null;
  if(source.hidden&&!(inCell&&source.matches('th,td')&&source.closest('table[data-table-print-columns]')))return null;
  if(source.matches('table'))return tableCopy(source,context);
  if(source.matches('img,select,textarea,option,progress,hr'))return null;
  if(inCell&&source.matches('label.co469-check'))
   return document.createTextNode(t(source.querySelector('input')?.defaultChecked?'yes':'no'));
  if(source.matches('input')){
   if(!inCell||!['text','number','checkbox'].includes(source.type))return null;
   return document.createTextNode(source.type==='checkbox'?t(source.defaultChecked?'yes':'no'):source.defaultValue||'—');
  }
  if(source.matches('form')&&!source.querySelector('table'))return null;
  if(source.matches('a.button,button')&&!source.closest('th'))return null;
  if(inCell&&source.matches('details')&&!source.open&&source.querySelector('pre')){
   const summary=source.querySelector(':scope > summary');
   return summary&&copy(summary,context,true);
  }
  const tag=source.localName,output=element(({details:'section',summary:inCell?'span':'h3',a:'span',button:'span',form:'div'})[tag]||tag);
  if(source.matches('dl')||(source.matches(groups)&&!source.querySelector(':scope > :is('+groups+')'))){
   const labels=[...source.children];
   output.className=labels.some(node=>node.matches('dt,dd'))?'paper-pairs':'paper-facts';
  }
  if(source.matches('.ux10-workflow,.r10-flow,.op-flow,.p46-progress'))output.className='paper-workflow';
  if(source.matches('.ux10-flow-label,.r5-document-kicker,.loading465-reference'))output.className='paper-line';
  if(source.matches('.loading465-banner,.wms-identity,.co469-heading'))output.className='paper-identity';
  if(source.matches('.receipt-bundle-total'))output.className='paper-total';
  if(source.matches('.co469-placement-current'))output.className='paper-field';
  if(source.matches('li.done,li.current,li.rejected,li.returned,li.waiting')){
   output.classList.add('paper-step');
   if(source.matches('.done')&&!source.closest('.r10-flow,.op-flow'))output.prepend(document.createTextNode('✓ '));
  }
  if(source.matches('.r5-document-kicker')&&source.textContent.trim()===context.title)return null;
  if(source.matches('h2')&&/^[A-Z]+-[\w-]+$/.test(source.textContent.trim())&&context.title.endsWith(source.textContent.trim()))return null;
  if(source.matches('pre'))output.textContent=source.textContent;
  else for(const child of source.childNodes){
   const printed=copy(child,context,inCell);
   if(printed)output.append(printed);
  }
  if(inCell||source.matches('br')||output.textContent.trim()&&
     (!output.matches('section,article,details,div')||[...output.childNodes].some(n=>
      n.nodeType===Node.TEXT_NODE?n.textContent.trim():!n.matches('h2,h3,h4,h5,h6'))))return output;
  return null;
 }
 function build(root,{rows=new Map(),notice=null,blocked=false}={}){
  document.getElementById(paperId)?.remove();
  const title=document.getElementById('business-title').textContent.trim(),context={title,rows,columns:0};
  const paper=element('article'),head=element('header','paper-header'),logo=element('img');
  paper.id=paperId;
  paper.dataset.noI18n='';
  logo.src='/assets/metorex-ruashi-logo.png';logo.alt='Metorex · Ruashi Mining';logo.width=265;logo.height=244;
  head.append(logo,element('h1','',title));paper.append(head);
  if(notice)paper.append(element('p','paper-notice',t(notice)));
  if(!blocked)for(const source of root.children){
   const printed=copy(source,context);
   if(printed)paper.append(printed);
  }
  paper.classList.toggle('paper-wide',context.columns>=8);
  document.body.append(paper);
  return paper;
 }
 let busy=false;
 async function print(){
  const root=current(),button=document.getElementById(buttonId);
  if(!root||busy)return;
  if(hasUnsavedRows(root)){notify(t('dirty'));return;}
  const path=location.href,product=ProductContext.code,language=document.documentElement.lang,
   content=[...root.children],stillCurrent=()=>path===location.href&&language===document.documentElement.lang&&
     product===ProductContext.code&&current()===root&&content.every(node=>node.parentNode===root);
  busy=true;
  if(button){button.disabled=true;button.textContent=t('loading');}
  try{
   const rows=await loadPages(plan(root),stillCurrent);
   if(!stillCurrent())throw changed();
   if(hasUnsavedRows(root)){notify(t('dirty'));return;}
   build(root,{rows});
   window.print();
  }catch(error){
   if(window.AppSignedIn)notify(t(error.printMessage||'failed'));
  }finally{
   busy=false;
   if(button){button.disabled=false;button.textContent=t('button');}
  }
 }
 function syncButton(){
  const old=document.getElementById(buttonId),root=current();
  if(!root){old?.remove();return;}
  if(old){if(!busy&&old.textContent!==t('button'))old.textContent=t('button');return;}
  const button=element('button','button secondary',t('button'));
  button.type='button';button.id=buttonId;button.dataset.noI18n='';
  button.addEventListener('click',print);
  document.getElementById('business-title').after(button);
 }
 let frame=0;
 function schedule(){
  if(frame)return;
  frame=requestAnimationFrame(()=>{frame=0;syncButton();});
 }
 const observer=new MutationObserver(schedule);
 observer.observe(document.querySelector('.workspace'),{childList:true,subtree:true});
 observer.observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
 window.addEventListener('keydown',event=>{
  if(event.defaultPrevented||!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey||
     event.key.toLowerCase()!=='p'||document.querySelector('dialog[open]')||!current())return;
  event.preventDefault();
  print();
 });
 window.addEventListener('beforeprint',()=>{
  if(document.getElementById(paperId))return;
  const root=current();
  if(!root)return;
  const dirty=hasUnsavedRows(root);
  build(root,{notice:dirty?'dirty':plan(root).length?'partial':null,blocked:dirty});
 });
 window.addEventListener('afterprint',()=>document.getElementById(paperId)?.remove());
 window.addEventListener('session-expired',()=>document.getElementById(paperId)?.remove());
 return {paged,fullRows,request};
})();
