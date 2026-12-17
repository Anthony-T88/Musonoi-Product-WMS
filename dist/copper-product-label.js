'use strict';

(async()=>{
 const button=document.getElementById('print-product-labels');
 const status=document.getElementById('label-print-status');
 try{
  await Promise.all(Array.from(document.images,image=>image.decode()));
  await document.fonts.ready;
  for(const name of document.querySelectorAll('.operator > span')){
   const cell=name.parentElement,style=getComputedStyle(cell);
   const available=cell.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-1;
   const width=name.getBoundingClientRect().width;
   if(width>available)name.style.fontSize=(parseFloat(getComputedStyle(name).fontSize)*available/width)+'px';
  }
  button.disabled=false;
 }catch{
  status.textContent={en:'A label image could not load. Reopen the preview.',fr:'Une image n’a pas pu être chargée. Rouvrez l’aperçu.'}[document.documentElement.lang]||'标签图片加载失败，请重新打开预览。';
  return;
 }
 button.onclick=async()=>{
  button.disabled=true;
  status.textContent='';
  try{
   API.csrfToken=(await API.request('/auth/csrf',{method:'POST',body:{}})).csrfToken;
   await API.request('/loads/'+button.dataset.order+'/product-labels/print',{
    method:'POST',body:{signature:button.dataset.signature},idempotencyKey:crypto.randomUUID()
   });
   window.print();
  }catch(error){status.textContent=error.message;}
  finally{button.disabled=false;}
 };
})();
