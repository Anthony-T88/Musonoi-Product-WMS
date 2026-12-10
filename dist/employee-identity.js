'use strict';
const EmployeeIdentity={
 name(user){return I18n.usesEnglish?(user.display_name_en||I18n.translate(user.display_name,true)):user.display_name;},
 role(user){
  const role=user.role_name||Accounts.names[user.role_code]||'历史角色';
  return user.role_name_en?I18n.label(role,user.role_name_en):I18n.translate(role,true);
 },
 refresh(){if(!window.CurrentUser)return;const full=this.name(CurrentUser)+' / '+this.role(CurrentUser);const signed=document.getElementById('signed-user');if(signed){signed.setAttribute('data-no-i18n','');signed.textContent=full;}const footer=document.querySelector('.sidebar-bottom');if(footer){footer.setAttribute('data-no-i18n','');footer.replaceChildren();const version=document.createElement('div');version.className='system-version';version.textContent=I18n.systemFooter();footer.append(version);}const avatar=document.querySelector('.avatar');if(avatar){avatar.setAttribute('data-no-i18n','');avatar.textContent=this.name(CurrentUser).slice(0,1);}for(const el of document.querySelectorAll('[data-employee-id]')){const user=Accounts.users?.find(u=>u.id===el.dataset.employeeId);if(user)el.textContent=this.name(user);}}
};
const identityLanguage=I18n.set.bind(I18n);I18n.set=function(language){identityLanguage(language);EmployeeIdentity.refresh();};EmployeeIdentity.refresh();
