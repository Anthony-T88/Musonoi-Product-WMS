'use strict';
// Presentation-only labels for native controls moved inside language-owned views.
window.Audit468R6={
 refresh(){
  const clearLabels=['清除条件','Clear Filters',I18n.french('Clear Filters')];
  for(const b of document.querySelectorAll('form[data-v34-reset] > button[type=button]'))if(clearLabels.includes(b.textContent)){const label=I18n.label('清除条件','Clear Filters');if(b.textContent!==label)b.textContent=label;}
  const b=document.getElementById('account-registration-requests');if(b){const count=b.textContent.match(/ · \d+$/)?.[0]||'',label=I18n.label('注册申请审批','Account Requests')+count;if(b.textContent!==label)b.textContent=label;}
 },
 init(){const chrome=UI463.chrome.bind(UI463);UI463.chrome=(...a)=>{const r=chrome(...a);this.refresh();return r;};const set=I18n.set.bind(I18n);I18n.set=(...a)=>{const r=set(...a);requestAnimationFrame(()=>this.refresh());return r;};this.refresh();}
};
Audit468R6.init();
