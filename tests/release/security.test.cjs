'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),E=require('./environment.cjs'),{migrate}=require('../../scripts/production-db.cjs'),{hashPassword}=require('../../server/security.cjs');
test('first batch management security regressions',async t=>{
 const d=await E.database(),c=d.client;let app,failed=false;const checks=[];
 const check=(name,fn)=>t.test(name,async()=>{try{await fn();checks.push({name,status:'PASS'});}catch(e){failed=true;checks.push({name,status:'FAIL'});throw e;}});
 try{
 await migrate(c,{environment:'test',apply:true,backupVerified:true});const f=await E.seed(c,d.name),admin=f.accounts.find(a=>a.role==='admin');
 const other=(await c.query("INSERT INTO projects(code,name) VALUES('SEC-OUTSIDE','Synthetic outside project') RETURNING id")).rows[0].id;
 const account=async(label,role,scopes,password=crypto.randomBytes(20).toString('base64url'))=>{const username='sec_'+label,id=(await c.query('INSERT INTO users(username,display_name,password_hash,role_code) VALUES($1,$2,$3,$4) RETURNING id',[username,'Synthetic '+label,hashPassword(password),role])).rows[0].id;for(const s of scopes)await c.query('INSERT INTO user_scopes(user_id,project_id,warehouse_id,customer_id) VALUES($1,$2,$3,$4)',[id,s.project_id,s.warehouse_id||null,s.customer_id||null]);return {id,username,password,role};};
 const role=async(label,permissions)=>{const code='custom_'+crypto.randomBytes(8).toString('hex');await c.query('INSERT INTO roles(code,name,name_en,built_in,created_by) VALUES($1,$2,$2,false,$3)',[code,'Synthetic '+label,admin.id]);for(const p of require('../../server/role-catalog.cjs').expand(permissions))await c.query('INSERT INTO role_permissions(role_code,permission_code) VALUES($1,$2)',[code,p]);return code;};
 const scope=[{project_id:f.project}],rm=await account('roles',await role('roles',['roles:manage','inventory:read','master:read']),scope),am=await account('accounts',await role('accounts',['users:manage','inventory:read','master:read']),scope),auditor=await account('auditor',await role('audit',['audit:read']),scope),viewerRole=await role('viewer',['inventory:read']),outsideAdmin=await account('outside_admin','admin',[{project_id:other}]),ownViewer=await account('viewer',viewerRole,scope),multiViewer=await account('multi',viewerRole,[...scope,{project_id:other}]);
 const foreignLog=(await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data) VALUES($1,'security_outside','projects',$2,$3) RETURNING id",[outsideAdmin.id,other,{project_id:other,marker:'Synthetic outside event'}])).rows[0].id;
 const ownLog=(await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data) VALUES($1,'security_inside','projects',$2,$3) RETURNING id",[admin.id,f.project,{project_id:f.project}])).rows[0].id;
 app=await require('../../server/app.cjs').build({config:f.appCfg});let ip=10;
 const login=async a=>{const r=await app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'127.40.0.'+(ip++),headers:{origin:f.appCfg.origin},payload:{username:a.username,password:a.password}});assert.equal(r.statusCode,200);return {origin:f.appCfg.origin,cookie:r.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':r.json().csrfToken};};
 const api=(s,method,url,body,remoteAddress)=>app.inject({method,url:'/api/v1'+url,...(remoteAddress?{remoteAddress}:{}),headers:{...s,'x-product-code':'CU_CATHODE','idempotency-key':crypto.randomUUID()},...(body?{payload:body}:{})});
 const {Client}=require('pg'),wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const blocked=async(mode,relation=null)=>{const end=Date.now()+5000;while(Date.now()<end){const q=await c.query("SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.datname=$1 AND NOT l.granted AND (($3::text IS NULL AND l.locktype='advisory' AND l.objid=21002 AND l.mode=$2) OR ($3::text IS NOT NULL AND l.locktype='relation' AND l.relation=to_regclass($3))) LIMIT 1",[d.name,mode,relation]);if(q.rowCount)return;await wait(15);}throw Error('Expected isolated lock waiter was not observed');};
 let root=await login(admin),manager=await login(am),roles=await login(rm),audit=await login(auditor),ordinary=await login(f.accounts.find(a=>a.role==='production_operator'));
 await check('ordinary account changes only its own password and revokes every old session',async()=>{
  const user=await account('self_password',viewerRole,scope,crypto.randomBytes(64).toString('hex')),prior=await login(user),current=await login(user);
  const endpoint='/api/v1/auth/change-password',newPassword='\u{1F512}'.repeat(48);
  const form={current_password:user.password,new_password:newPassword,confirm_password:newPassword};
  const submit=(session,payload,product='CO_HYDROXIDE')=>app.inject({method:'POST',url:endpoint,headers:{...session,'x-product-code':product},payload});
  assert.equal((await submit({},form)).statusCode,401);
  assert.equal((await submit({...current,'x-csrf-token':'invalid'},form)).statusCode,403);
  assert.equal((await submit({...current,origin:'https://invalid.example'},form)).statusCode,403);
  assert.equal((await submit(current,{...form,user_id:admin.id})).statusCode,400);
  for(const length of [9,49]){
   const invalidPassword='\u{1F512}'.repeat(length);
   assert.equal((await submit(current,{...form,new_password:invalidPassword,confirm_password:invalidPassword})).json().code,'NEW_PASSWORD_LENGTH');
  }
  assert.equal((await submit(current,{...form,confirm_password:user.password})).json().code,'PASSWORD_CONFIRMATION_MISMATCH');
  const wrong=await submit(current,{...form,current_password:newPassword});
  assert.equal(wrong.statusCode,400);
  assert.equal(wrong.json().code,'CURRENT_PASSWORD_INCORRECT');
  assert.equal((await api(current,'GET','/me')).statusCode,200);
  assert.equal((await submit(prior,form)).statusCode,401);
  const results=await Promise.all([submit(current,form),submit(current,form)]);
  const changed=results.find(r=>r.statusCode===200);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,401]);
  assert.equal(changed.cookies.find(c=>c.name==='musonoi_session')?.value,'');
  assert.equal((await c.query('SELECT count(*)::int n FROM sessions WHERE user_id=$1',[user.id])).rows[0].n,0);
  for(const session of [prior,current])assert.equal((await api(session,'GET','/me')).statusCode,401);
  const oldLogin=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin:f.appCfg.origin},payload:{username:user.username,password:user.password}});
  assert.equal(oldLogin.statusCode,401);
  const live=await login({...user,password:newPassword});
  assert.equal((await api(live,'GET','/me')).json().role_code,viewerRole);
  const events=(await c.query("SELECT action,outcome,after_data FROM audit_logs WHERE actor_id=$1 AND action IN ('password_changed','password_change_failed') ORDER BY id",[user.id])).rows;
  assert.deepEqual(events.map(e=>[e.action,e.outcome]),[['password_change_failed','FAILED'],['password_changed','COMMITTED']]);
  assert.equal(events[1].after_data.sessions_revoked,true);
  for(const secret of [user.password,newPassword])assert(!JSON.stringify(events).includes(secret));
  const reset=crypto.randomBytes(5).toString('hex');
  assert.equal((await api(root,'POST','/users/'+user.id+'/reset-password',{password:crypto.randomBytes(25).toString('hex')})).statusCode,400);
  assert.equal((await api(root,'POST','/users/'+user.id+'/reset-password',{password:reset})).statusCode,200);
  assert.equal((await api(live,'GET','/me')).statusCode,401);
  assert.equal((await api(await login({...user,password:reset}),'GET','/me')).json().id,user.id);
 });
 await check('per-account throttling blocks repeated failures and disabled sessions cannot change passwords',async()=>{
  const user=await account('password_throttle',viewerRole,scope),session=await login(user);
  const newPassword=crypto.randomBytes(20).toString('base64url');
  const endpoint='/auth/change-password',body={current_password:newPassword,new_password:newPassword,confirm_password:newPassword};
  for(let i=0;i<5;i++)assert.equal((await api(session,'POST',endpoint,body,'127.42.0.'+(i+1))).json().code,'CURRENT_PASSWORD_INCORRECT');
  assert.equal((await api(session,'POST',endpoint,{...body,current_password:user.password})).statusCode,429);
  assert.equal((await api(session,'GET','/me')).statusCode,200);
  assert.equal((await api(root,'PATCH','/users/'+user.id,{active:false})).statusCode,200);
  assert.equal((await api(session,'POST',endpoint,body)).statusCode,401);
 });
 await check('restricted role manager cannot add account management to its own role',async()=>{const v=(await c.query('SELECT version FROM roles WHERE code=$1',[rm.role])).rows[0].version;assert.equal((await api(roles,'PUT','/security/roles/'+rm.role,{version:v,permissions:['roles:manage','users:manage','inventory:read','master:read']})).statusCode,403);});
 await check('restricted account listing excludes outside administrators and multi-project targets',async()=>{const r=await api(manager,'GET','/users');assert.equal(r.statusCode,200);assert(!r.json().items.some(u=>u.id===outsideAdmin.id||u.id===multiViewer.id));assert(r.json().items.some(u=>u.id===ownViewer.id));});
 await check('restricted account manager cannot reset an outside administrator password',async()=>{assert([403,404].includes((await api(manager,'POST','/users/'+outsideAdmin.id+'/reset-password',{password:crypto.randomBytes(20).toString('base64url')})).statusCode));});
 await check('restricted account manager cannot promote itself to administrator',async()=>{assert.equal((await api(manager,'PATCH','/users/'+am.id,{role_code:'admin'})).statusCode,403);});
 await check('scoped audit list and count exclude another project',async()=>{const r=await api(audit,'GET','/v27/audit?action=security_outside');assert.equal(r.statusCode,200);assert.equal(r.json().total,0);assert.deepEqual(r.json().items,[]);});
 await check('scoped audit details deny another project by ID',async()=>{assert.equal((await api(audit,'GET','/v27/audit/'+foreignLog)).statusCode,404);});
 await check('legacy audit endpoint uses the same project isolation',async()=>{const r=await api(audit,'GET','/audit');assert.equal(r.statusCode,200);assert(!r.json().items.some(e=>e.id===foreignLog));assert(r.json().items.some(e=>e.id===ownLog));});
 await check('ordinary operators have no management access; system administrator retains audit access',async()=>{for(const url of ['/users','/security/roles','/v27/audit'])assert.equal((await api(ordinary,'GET',url)).statusCode,403);assert.equal((await api(root,'GET','/v27/audit/'+foreignLog)).statusCode,200);});
 await check('system administrator account options retain every current built-in role',async()=>{const r=await api(root,'GET','/users/options');assert.equal(r.statusCode,200);assert(require('../../server/role-catalog.cjs').builtins.every(code=>r.json().roles.some(role=>role.code===code)));});
 await check('system administrator can grant recommended business permissions to a different role',async()=>{
  const listed=await api(root,'GET','/security/roles');
  assert.equal(listed.statusCode,200,listed.body);
  const {catalog,items}=listed.json(),request='inventory:correct-request',create='preparation-plan:write';
  assert.deepEqual(catalog.workflow[request].roles,['production_operator','logistics_field_operator']);
  for(const code of ['admin','logistics_office_operator'])assert(items.find(row=>row.code===code).caps.includes(request));
  assert(!items.find(row=>row.code==='logistics_office_operator').permissions.includes(request));
  const granted=await api(root,'POST','/security/roles',{name:'Synthetic business grants',permissions:[create]});
  assert.equal(granted.statusCode,200,granted.body);
  assert.deepEqual(granted.json().permissions,['plan:read',create]);
  const role=granted.json();
  const changed=await api(root,'PUT','/security/roles/'+role.code,{version:role.version,permissions:[create,request]});
  assert.equal(changed.statusCode,200,changed.body);
  assert.deepEqual(changed.json().permissions,['inventory:correct-request','inventory:read','plan:read',create]);
  const user=await account('new_business_role',role.code,scope);
  const live=await api(await login(user),'GET','/me');
  assert.equal(live.statusCode,200,live.body);
  assert(live.json().permissions.includes(request));
  assert(!live.json().permissions.includes('inventory:correct-review'));
 });
 await check('restricted role creation and editing succeed only within the live permission ceiling',async()=>{
  const created=await api(roles,'POST','/security/roles',{name:'Synthetic allowed role',permissions:['inventory:read']});assert.equal(created.statusCode,200,created.body);const r=created.json();assert.equal((await api(roles,'PUT','/security/roles/'+r.code,{version:r.version,permissions:['inventory:read','master:read']})).statusCode,200);const current=(await c.query('SELECT version FROM roles WHERE code=$1',[r.code])).rows[0];assert.equal((await api(roles,'PATCH','/security/roles/'+r.code,{version:current.version,name:'Synthetic renamed role'})).statusCode,200);assert.equal((await api(roles,'POST','/security/roles',{name:'Synthetic excessive grant',permissions:['users:manage']})).statusCode,403);
 });
 await check('own role, built-in roles and roles assigned outside the full scope cannot be changed',async()=>{
  for(const [code,method,body] of [[rm.role,'PATCH',{name:'Synthetic forbidden rename'}],['admin','PUT',{permissions:['users:manage','roles:manage']}],[viewerRole,'PUT',{permissions:['inventory:read']}]]){const v=(await c.query('SELECT version FROM roles WHERE code=$1',[code])).rows[0].version;assert.equal((await api(roles,method,'/security/roles/'+code,{...body,version:v})).statusCode,403);}
  const listing=(await api(roles,'GET','/security/roles')).json();assert(!listing.items.some(r=>r.code===rm.role||r.code==='admin'||r.code===viewerRole));
 });
 await check('restricted account creation cannot assign administrator, stronger roles or outside scopes',async()=>{
  for(const [suffix,targetRole,scopes] of [['admin','admin',scope],['strong',rm.role,scope],['outside',viewerRole,[{project_id:other}]]]){const r=await api(manager,'POST','/users',{username:'sec_new_'+suffix,display_name:'Synthetic denied account',password:crypto.randomBytes(20).toString('base64url'),role_code:targetRole,scopes});assert.equal(r.statusCode,403);assert.equal((await c.query('SELECT 1 FROM users WHERE username=$1',['sec_new_'+suffix])).rowCount,0);}
 });
 await check('full target containment protects all account lifecycle endpoints, including multi-project users',async()=>{
  for(const id of [outsideAdmin.id,multiViewer.id])for(const [method,suffix,body]of [['GET','/deletion-check',undefined],['PATCH','',{display_name:'Synthetic forbidden change'}],['DELETE','',{username:id===outsideAdmin.id?outsideAdmin.username:multiViewer.username,reason:'Synthetic rejected deletion'}],['POST','/restore',{password:crypto.randomBytes(20).toString('base64url'),role_code:viewerRole}]])assert([403,404].includes((await api(manager,method,'/users/'+id+suffix,body)).statusCode));
  assert(!(await api(manager,'GET','/users/options')).json().roles.some(r=>r.code==='admin'));
 });
 await check('allowed account create, edit, reset, soft-delete and restore preserve identity and audit history',async()=>{
  const created=await api(manager,'POST','/users',{username:'sec_allowed',display_name:'Synthetic managed viewer',password:crypto.randomBytes(20).toString('base64url'),role_code:viewerRole,scopes:scope});assert.equal(created.statusCode,200,created.body);const u=created.json();assert.equal((await api(manager,'PATCH','/users/'+u.id,{display_name:'Synthetic edited viewer'})).statusCode,200);assert.equal((await api(manager,'POST','/users/'+u.id+'/reset-password',{password:crypto.randomBytes(20).toString('base64url')})).statusCode,200);assert.equal((await api(manager,'DELETE','/users/'+u.id,{username:u.username,reason:'Synthetic lifecycle test'})).statusCode,200);assert.equal((await api(manager,'POST','/users/'+u.id+'/restore',{password:crypto.randomBytes(20).toString('base64url'),role_code:'admin'})).statusCode,403);assert.equal((await api(manager,'POST','/users/'+u.id+'/restore',{password:crypto.randomBytes(20).toString('base64url'),role_code:viewerRole})).statusCode,200);assert.equal((await c.query('SELECT id FROM users WHERE username=$1',[u.username])).rows[0].id,u.id);assert((await c.query("SELECT count(*)::int n FROM audit_logs WHERE entity_id=$1 AND action IN('user_created','user_updated','user_deleted','user_restored','password_reset')",[u.id])).rows[0].n>=5);
 });
 await check('registration queue and review are system-administrator-only; concurrent review commits once',async()=>{
  const password=crypto.randomBytes(20).toString('base64url'),id=(await c.query("INSERT INTO registration_requests(username,display_name,password_hash,contact) VALUES('sec_registration','Synthetic registration',$1,'synthetic@example.invalid') RETURNING id",[hashPassword(password)])).rows[0].id;
  assert.equal((await api(manager,'GET','/users/registration-requests')).statusCode,403);assert.equal((await api(manager,'POST','/users/registration-requests/'+id+'/review',{decision:'APPROVED',role_code:viewerRole,scopes:scope})).statusCode,403);assert.equal((await c.query('SELECT status FROM registration_requests WHERE id=$1',[id])).rows[0].status,'PENDING');const body={decision:'APPROVED',role_code:viewerRole,scopes:scope},r=await Promise.all([api(root,'POST','/users/registration-requests/'+id+'/review',body),api(root,'POST','/users/registration-requests/'+id+'/review',body)]);assert.deepEqual(r.map(x=>x.statusCode).sort(),[200,409]);assert.equal((await c.query("SELECT count(*)::int n FROM users WHERE username='sec_registration'")).rows[0].n,1);
 });
 await check('custom usernames and separate contacts are validated, stored and editable within account scope',async()=>{
  const data={display_name:'Synthetic contact account',password:crypto.randomBytes(20).toString('base64url'),role_code:viewerRole,scopes:scope};
  assert.equal((await api(manager,'POST','/users',data)).statusCode,400);
  assert.equal((await api(manager,'POST','/users',{...data,username:'UpperCase'})).statusCode,400);
  assert.equal((await api(manager,'POST','/users',{...data,username:'contact_custom',contact_phone:'wrong'})).statusCode,400);
  const fields={...data,username:'contact_custom',contact_phone:'+243 810 000 001',contact_email:'account@example.invalid'};
  const created=await api(manager,'POST','/users',fields);assert.equal(created.statusCode,200,created.body);
  const u=created.json();assert.equal(u.username,fields.username);assert.equal(u.contact_phone,fields.contact_phone);assert.equal(u.contact_email,fields.contact_email);
  assert.equal((await api(manager,'POST','/users',fields)).statusCode,409);
  assert.equal((await api(manager,'PATCH','/users/'+u.id,{contact_email:'invalid'})).statusCode,400);
  assert.equal((await api(manager,'PATCH','/users/'+u.id,{contact_phone:''})).statusCode,200);
  const list=(await api(manager,'GET','/users?q=contact_custom')).json().items;
  assert.equal(list.length,1);assert.equal(list[0].contact_phone,null);assert.equal(list[0].contact_email,fields.contact_email);
  const audit=(await c.query("SELECT before_data,after_data FROM audit_logs WHERE entity_type='users' AND entity_id=$1",[u.id])).rows;
  assert(!JSON.stringify(audit).includes(fields.contact_email));
 });
 await check('public registration keeps the chosen account and transfers both contacts at approval',async()=>{
  const base='/api/v1/auth/',remoteAddress='127.88.0.47',origin=f.appCfg.origin;
  const token=await app.inject({url:base+'registration-token',remoteAddress});
  const headers={origin,cookie:token.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':token.json().csrfToken};
  const payload={username:'registration_custom',display_name:'Synthetic applicant',password:crypto.randomBytes(5).toString('hex')};
  const submit=fields=>app.inject({method:'POST',url:base+'registration-requests',headers,remoteAddress,payload:{...payload,...fields}});
  assert.equal((await submit({contact_phone:'',contact_email:''})).statusCode,400);
  assert.equal((await submit({contact_email:'invalid'})).statusCode,400);
  const fields={contact_phone:'+243 810 000 002',contact_email:'registration@example.invalid'};
  const overlong=await submit({...fields,password:'\u{1F512}'.repeat(49)});
  assert.equal(overlong.statusCode,400);
  assert.deepEqual(overlong.json().fields.map(field=>field.code),['PASSWORD_LENGTH']);
  const submitted=await submit(fields);assert.equal(submitted.statusCode,201,submitted.body);
  assert.equal((await submit(fields)).statusCode,409);
  const id=submitted.json().id,requests=(await api(root,'GET','/users/registration-requests')).json().items;
  const item=requests.find(r=>r.id===id);assert.equal(item.username,payload.username);assert.equal(item.contact_phone,fields.contact_phone);assert.equal(item.contact_email,fields.contact_email);
  const pending=async session=>{
   const response=await api(session,'GET','/v34/todos');assert.equal(response.statusCode,200);
   return response.json().items.filter(task=>task.id===id);
  };
  const tasks=await pending(root);assert.equal(tasks.length,1);assert.equal(tasks[0].kind,'REGISTRATION_REQUEST_REVIEW');
  assert.equal(tasks[0].href,'/workbench/accounts?registrations=pending');
  assert.equal((await pending(manager)).length,0);
  assert.equal((await api(root,'POST','/users/registration-requests/'+id+'/review',{decision:'APPROVED',role_code:viewerRole,scopes:scope})).statusCode,200);
  assert.equal((await pending(root)).length,0);
  assert.deepEqual((await c.query('SELECT contact_phone,contact_email FROM users WHERE username=$1',[payload.username])).rows[0],fields);
  const login=await app.inject({method:'POST',url:base+'login',remoteAddress,headers:{origin},payload:{username:payload.username,password:payload.password}});
  assert.equal(login.statusCode,200);
 });
 await check('audit scope snapshots resist forged metadata and later actor/project reassignment',async()=>{
  const id=(await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,scope_context) VALUES($1,'security_forged','projects',$2,$3) RETURNING id",[outsideAdmin.id,other,{kind:'SCOPED',scopes:[{project_id:f.project}]}])).rows[0].id;assert.equal((await api(audit,'GET','/v27/audit/'+id)).statusCode,404);await c.query('UPDATE user_scopes SET project_id=$1 WHERE user_id=$2',[f.project,outsideAdmin.id]);assert.equal((await api(audit,'GET','/v27/audit/'+id)).statusCode,404);assert.equal((await api(root,'GET','/v27/audit/'+id)).statusCode,200);assert.equal((await api(audit,'GET','/v27/audit/'+ownLog)).statusCode,200);
 });
 await check('audit scope attribution treats valid uppercase UUIDs as the same authorized project',async()=>{const id=(await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data) VALUES($1,'security_uppercase_scope','projects',$2,$3) RETURNING id",[admin.id,f.project.toUpperCase(),{project_id:f.project.toUpperCase()}])).rows[0].id;assert.equal((await api(audit,'GET','/v27/audit/'+id)).statusCode,200);});
 await check('unknown and system audit events stay administrator-only; history cannot be rewritten',async()=>{
  const id=(await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data) VALUES($1,'security_unknown','unknown_scope','unproven',$2) RETURNING id",[admin.id,{project_id:f.project}])).rows[0].id;assert.equal((await api(audit,'GET','/v27/audit/'+id)).statusCode,404);assert.equal((await api(root,'GET','/v27/audit/'+id)).statusCode,200);await assert.rejects(()=>c.query("UPDATE audit_logs SET scope_context='{}'::jsonb WHERE id=$1",[id]),e=>e.code==='23514'||e.code==='P0001');
 });
 await check('warehouse audit access requires exact warehouse coverage and project-wide records stay hidden',async()=>{
  const wh2=(await c.query("INSERT INTO warehouses(project_id,code,name) VALUES($1,'SEC-WH-2','Synthetic other warehouse') RETURNING id",[f.project])).rows[0].id,a=await account('warehouse_audit',auditor.role,[{project_id:f.project,warehouse_id:f.warehouse}]),session=await login(a),ids=[];
  for(const wh of [f.warehouse,wh2])ids.push((await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id) VALUES($1,'security_warehouse','warehouses',$2) RETURNING id",[admin.id,wh])).rows[0].id);
  assert.equal((await api(session,'GET','/v27/audit/'+ids[0])).statusCode,200);assert.equal((await api(session,'GET','/v27/audit/'+ids[1])).statusCode,404);assert.equal((await api(session,'GET','/v27/audit/'+ownLog)).statusCode,404);
 });
 await check('customer audit access does not expose another product/customer in the same project',async()=>{
  const a=await account('customer_audit',auditor.role,[{project_id:f.project,customer_id:f.customers.CU_CATHODE.id}]),session=await login(a),ids=[];for(const customer of [f.customers.CU_CATHODE.id,f.customers.CO_HYDROXIDE.id])ids.push((await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id) VALUES($1,'security_customer','customers',$2) RETURNING id",[admin.id,customer])).rows[0].id);assert.equal((await api(session,'GET','/v27/audit/'+ids[0])).statusCode,200);assert.equal((await api(session,'GET','/v27/audit/'+ids[1])).statusCode,404);
 });
 await check('all scope fragments must be authorized; partial coverage of a multi-project event is insufficient',async()=>{
  const id=(await c.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data) VALUES($1,'security_multi_scope','projects',$2,$3,$4) RETURNING id",[admin.id,f.project,{project_id:other},{project_id:f.project}])).rows[0].id;assert.equal((await api(audit,'GET','/v27/audit/'+id)).statusCode,404);assert.equal((await api(root,'GET','/v27/audit/'+id)).statusCode,200);
 });
 await check('permission and scope changes revoke every affected session without logging out unrelated users',async()=>{
  const roleCode=await role('sessions',['inventory:read']),a=await account('sessions',roleCode,scope),one=await login(a),two=await login(a);await c.query("DELETE FROM role_permissions WHERE role_code=$1 AND permission_code='inventory:read'",[roleCode]);assert.equal((await api(one,'GET','/me')).statusCode,401);assert.equal((await api(two,'GET','/me')).statusCode,401);const three=await login(a);await c.query('UPDATE user_scopes SET warehouse_id=$1 WHERE user_id=$2',[f.warehouse,a.id]);assert.equal((await api(three,'GET','/me')).statusCode,401);assert.equal((await api(ordinary,'GET','/me')).statusCode,200);
 });
 await check('a queued management request rechecks its session after password/session revocation',async()=>{
  const blocker=new Client(E.options(d.name));await blocker.connect();try{await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(21002)');const before=(await c.query('SELECT display_name FROM users WHERE id=$1',[ownViewer.id])).rows[0].display_name,pending=api(manager,'PATCH','/users/'+ownViewer.id,{display_name:'Synthetic stale request must fail'});await blocked('ExclusiveLock');await blocker.query('DELETE FROM sessions WHERE user_id=$1',[am.id]);await blocker.query('COMMIT');assert.equal((await pending).statusCode,401);assert.equal((await c.query('SELECT display_name FROM users WHERE id=$1',[ownViewer.id])).rows[0].display_name,before);}finally{await blocker.query('ROLLBACK');await blocker.end();}manager=await login(am);
 });
 await check('an ordinary write waiting for authorization cannot use revoked permission',async()=>{
  const a=await account('waiting_export',await role('waiting_export',['inventory:read','inventory:export','master:read']),scope),session=await login(a),blocker=new Client(E.options(d.name));await blocker.connect();try{await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(21002)');const pending=api(session,'POST','/inventory/exports',{format:'csv',filters:{}});await blocked('ShareLock');await blocker.query("DELETE FROM role_permissions WHERE role_code=$1 AND permission_code='inventory:export'",[a.role]);await blocker.query('COMMIT');assert.equal((await pending).statusCode,401);}finally{await blocker.query('ROLLBACK');await blocker.end();}
 });
 await check('an in-flight write finishes before revocation commits; no old session survives the boundary',async()=>{
  const a=await account('running_export',await role('running_export',['inventory:read','inventory:export','master:read']),scope),session=await login(a),blocker=new Client(E.options(d.name));await blocker.connect();try{await blocker.query('BEGIN');await blocker.query('LOCK TABLE bundles IN ACCESS EXCLUSIVE MODE');const running=api(session,'POST','/inventory/exports',{format:'csv',filters:{}});await blocked('AccessShareLock','public.bundles');const version=(await c.query('SELECT version FROM roles WHERE code=$1',[a.role])).rows[0].version,change=api(root,'PUT','/security/roles/'+a.role,{version,permissions:['inventory:read','master:read']});await blocked('ExclusiveLock');await blocker.query('COMMIT');assert.equal((await running).statusCode,200);assert.equal((await change).statusCode,200);assert.equal((await api(session,'GET','/me')).statusCode,401);}finally{await blocker.query('ROLLBACK');await blocker.end();}
 });
 await check('more concurrent writes than the pool size complete without authorization-pool starvation',async()=>{
  const a=await account('parallel_export',await role('parallel_export',['inventory:read','inventory:export','master:read']),scope),session=await login(a),results=await Promise.all(Array.from({length:24},(_,i)=>api(session,'POST','/inventory/exports',{format:'csv',filters:{}},'127.42.0.'+(i+1))));assert(results.every(r=>r.statusCode===200),JSON.stringify(results.map(r=>r.statusCode)));
 });
 await check('language preference is ordered safely and does not revoke normal sessions',async()=>{const r=await api(ordinary,'POST','/me/language',{language:'en'});assert.equal(r.statusCode,200,r.body);assert.equal((await api(ordinary,'GET','/me')).statusCode,200);});
 await check('restricted account manager cannot assign another built-in role with matching grants',async()=>{
  const permissions=(await c.query("SELECT permission_code FROM role_permissions WHERE role_code='production_manager'")).rows.map(r=>r.permission_code),a=await account('legacy_raw_manager',await role('legacy_raw_manager',[...permissions,'users:manage']),scope),session=await login(a);assert.equal((await api(session,'POST','/users',{username:'sec_builtin_gate',display_name:'Synthetic denied role gate',password:crypto.randomBytes(20).toString('base64url'),role_code:'production_manager',scopes:scope})).statusCode,403);
 });
 await check('case changes in UUID text cannot bypass the own-role change prohibition',async()=>{assert.equal((await api(manager,'PATCH','/users/'+am.id.toUpperCase(),{role_code:viewerRole})).statusCode,403);});
 await check('catalog built-in roles remain protected when historical built_in flags are false',async()=>{
  const ps=(await c.query("SELECT permission_code FROM role_permissions WHERE role_code='commerce_manager'")).rows.map(r=>r.permission_code),a=await account('catalog_gate',await role('catalog_gate',[...ps,'roles:manage','users:manage']),scope),session=await login(a),version=(await c.query("SELECT version FROM roles WHERE code='commerce_manager'")).rows[0].version;
  const created=await api(session,'POST','/users',{username:'sec_catalog_builtin',display_name:'Synthetic blocked catalog role',password:crypto.randomBytes(20).toString('base64url'),role_code:'commerce_manager',scopes:scope}),changed=await api(session,'PUT','/security/roles/commerce_manager',{version,permissions:ps.filter(require('../../server/workflow-permissions.cjs').active)});assert.deepEqual([created.statusCode,changed.statusCode],[403,403]);
 });
 await check('172-to-173 upgrade preserves every historical account, grant, scope, session and audit row',async()=>{
  const old=await E.database();try{const Chain=require('../../scripts/migration-chain.cjs'),prior=Chain.load().filter(e=>e.version<'173_');await old.client.query('CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');for(const e of prior)await Chain.execute(old.client,e);await old.client.query("INSERT INTO system_info VALUES(true,'test')");const fixture=await E.seed(old.client,old.name),who=fixture.accounts.find(a=>a.role==='admin');await old.client.query("INSERT INTO sessions(token_hash,user_id,csrf_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",[crypto.randomBytes(32).toString('hex'),who.id,crypto.randomBytes(32).toString('hex')]);const event=(await old.client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data) VALUES($1,'security_legacy','projects',$2,$3) RETURNING id",[who.id,fixture.project,{project_id:fixture.project}])).rows[0].id;
   const snapshot=async()=>{
    const result={};
    for(const table of ['users','roles','role_permissions','user_scopes','sessions','audit_logs']){
     const migrationAudits="a.action='role_permissions_changed' AND a.entity_type='roles' AND a.after_data->>'migration' IN('220_v490_cobalt_metal_permissions','221_v490_configurable_business_roles')";
     const projection=table==='roles'?`to_jsonb(t)||jsonb_build_object('version',t.version-(SELECT count(*) FROM audit_logs a WHERE ${migrationAudits} AND a.entity_id=t.code))`:"to_jsonb(t)-'scope_context'-'contact_phone'-'contact_email'";
     const filter=table==='roles'?"WHERE code<>'general_manager'":table==='audit_logs'?"WHERE coalesce(after_data->>'migration','') NOT IN('220_v490_cobalt_metal_permissions','221_v490_configurable_business_roles')":'';
     result[table]=(await old.client.query(`SELECT count(*)::int n,md5(coalesce(string_agg(value,'' ORDER BY value),'')) digest
      FROM (SELECT (${projection})::text value FROM ${table} t ${filter}) snapshot`)).rows[0];
    }
    return result;
   };
   await assert.rejects(()=>require('../../server/app.cjs').build({config:fixture.appCfg}),{code:'DB_SECURITY_SCHEMA_REQUIRED'});const before=await snapshot();await old.client.query('BEGIN');try{await Chain.execute(old.client,Chain.load().find(e=>e.version.startsWith('173_')));await old.client.query('COMMIT');}catch(e){await old.client.query('ROLLBACK');throw e;}assert.deepEqual(await snapshot(),before);await assert.rejects(()=>require('../../server/app.cjs').build({config:fixture.appCfg}),{code:'DB_SECURITY_SCHEMA_REQUIRED'});for(const migration of Chain.load().slice(173,181))await Chain.execute(old.client,migration);assert.deepEqual(await snapshot(),before);
   const grantKey="role_code||'/'||permission_code";
   const retained=async(added=[])=>(await old.client.query(`SELECT count(*)::int n,
    md5(coalesce(string_agg(to_jsonb(t)::text,'' ORDER BY to_jsonb(t)::text),'')) digest FROM role_permissions t
    WHERE permission_code NOT LIKE 'export-license:%' AND permission_code<>'printer:manage' AND NOT (${grantKey}=ANY($1::text[]))`,[added])).rows[0];
   const previouslyRetained=await retained();
   const metalRoles=(await old.client.query("SELECT role_code FROM role_permissions WHERE permission_code='outbound:logistics-review' UNION SELECT 'logistics_office_operator'")).rows;
   const metalGrants=metalRoles.flatMap(row=>['co:metal-read','co:metal-submit'].map(code=>row.role_code+'/'+code));
   const preparationGrants=(await old.client.query(`SELECT legacy.role_code||'/'||legacy.code AS grant_key
    FROM (VALUES ('export_supervisor','plan:read','preparation-plan:write'),('admin','plan:read','preparation-plan:write'),
     ('logistics_manager','allocation:review','preparation-plan:review'),('admin','allocation:review','preparation-plan:review')) legacy(role_code,prior,code)
    JOIN role_permissions p ON p.role_code=legacy.role_code AND p.permission_code=legacy.prior`)).rows.map(row=>row.grant_key);
   const retiredPrinters=(await old.client.query("SELECT role_code FROM role_permissions WHERE permission_code='printer:manage' ORDER BY role_code")).rows;
   assert.deepEqual(retiredPrinters.map(row=>row.role_code),['admin','sales_manager']);
   const appliedCount=(await old.client.query('SELECT count(*)::int n FROM schema_migrations')).rows[0].n;
   assert.equal((await migrate(old.client,{environment:'test',apply:true,backupVerified:true})).added,Chain.load().length-appliedCount);
   const after=await snapshot();
   for(const table of ['users','roles','user_scopes','audit_logs'])assert.deepEqual(after[table],before[table],table);
   const dispatchGrants=['admin/dispatch:month','sales_manager/dispatch:month','sales_manager/dispatch:read','sales_operator/dispatch:month','sales_operator/dispatch:read'];
   const laterGrants=[...dispatchGrants,'production_operator/inventory:correct-request','logistics_field_operator/inventory:correct-request',
    'production_manager/inventory:correct-review','production_manager/inventory:correct-number-review','admin/inventory:correct-number-review',
    'site_supervisor/lot:reverse-request','logistics_manager/lot:reverse-review',
    'logistics_office_operator/customs:bp','admin/customs:bp','admin/customs:bp-template',...metalGrants,...preparationGrants].sort();
   const {rows:added}=await old.client.query('SELECT '+grantKey+' AS key FROM role_permissions WHERE '+grantKey+'=ANY($1::text[])',[laterGrants]);
   assert.deepEqual(added.map(row=>row.key).sort(),laterGrants);
   assert.equal((await old.client.query("SELECT 1 FROM role_permissions WHERE permission_code='printer:manage'")).rowCount,0);
   assert.deepEqual(await retained(laterGrants),previouslyRetained);
   assert.equal(after.role_permissions.n,before.role_permissions.n+12+laterGrants.length-retiredPrinters.length);
   assert.equal(after.sessions.n,before.sessions.n-1);assert.equal((await old.client.query('SELECT scope_context FROM audit_logs WHERE id=$1',[event])).rows[0].scope_context,null);
   const oldApp=await require('../../server/app.cjs').build({config:fixture.appCfg});try{const r=await oldApp.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin:fixture.appCfg.origin},payload:{username:who.username,password:who.password}});assert.equal(r.statusCode,200);const cookie=r.cookies.map(x=>x.name+'='+x.value).join('; ');assert.equal((await oldApp.inject({url:'/api/v1/v27/audit/'+event,headers:{cookie,origin:fixture.appCfg.origin}})).statusCode,200);}finally{await oldApp.close();}
  }finally{await old.client.end();}
 });
 E.save('security-results.json',{status:failed?'FAIL':'PASS',checks,database:d.name,workingDatabaseWrites:0,productionDatabaseWrites:0});
 }finally{await app?.close();await c.end();}
});
