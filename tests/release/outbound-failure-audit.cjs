'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const test=require('node:test');
const {Client}=require('pg');
const E=require('./environment.cjs');

test('final copper posting rolls back on a deferred conflict and can be found and retried',async()=>{
 const f=E.fixture(),owner=new Client(E.options(f.database)),appRole=new Client({connectionString:f.appCfg.databaseUrl});
 const origin='http://127.0.0.1:4417';
 let app,browser;
 await owner.connect();
 try{
  const {rows:[load,concurrentLoad]}=await owner.query(`SELECT l.id,l.code,l.version,d.id plan_id,d.packing_list_no,a.lot_no,b.id bundle_id
   FROM loading_orders l JOIN loading_plan_matches m ON m.loading_id=l.id JOIN loading_plan_documents d ON d.id=m.document_id
   JOIN loading_items i ON i.loading_id=l.id AND i.active JOIN reservations r ON r.id=i.reservation_id
   JOIN allocations a ON a.id=r.allocation_id JOIN bundles b ON b.id=i.bundle_id
   WHERE l.project_id=$1 AND l.workflow_state='DEPARTED_PENDING' AND l.logistics_review_by IS NOT NULL
   AND (SELECT count(*) FROM loading_items li WHERE li.loading_id=l.id AND li.active)=1
   ORDER BY l.created_at DESC LIMIT 2`,[f.project]);
  assert(load,'Run the native copper reliability suite using a fresh TEST fixture first');
  const route='/api/v1/v26/loads/'+load.id+'/manager-approve';
  await appRole.connect();
  const {rows:[role]}=await appRole.query(`SELECT current_user::text runtime_role,pg_get_userbyid(proowner) function_owner,
   prosecdef security_definer,has_function_privilege(oid,'EXECUTE') callable,
   has_table_privilege('inventory_history','UPDATE') can_rewrite_history
   FROM pg_proc WHERE oid='public.v26_load_action(uuid,uuid,integer,text,jsonb)'::regprocedure`);
  assert.deepEqual(role,{runtime_role:'musonoi_app',function_owner:'musonoi_owner',security_definer:true,callable:true,can_rewrite_history:false});
  const snapshot=async()=>(await owner.query(`SELECT
   (SELECT to_jsonb(l) FROM loading_orders l WHERE l.id=$1) loading,
   (SELECT to_jsonb(b) FROM bundles b WHERE b.id=$2) bundle,
   (SELECT to_jsonb(i) FROM loading_items i WHERE i.loading_id=$1 AND i.bundle_id=$2) item,
   (SELECT to_jsonb(r) FROM reservations r JOIN loading_items i ON i.reservation_id=r.id WHERE i.loading_id=$1 AND i.bundle_id=$2) reservation,
   (SELECT to_jsonb(p) FROM loading_plan_documents p WHERE p.id=$3) plan,
   (SELECT to_jsonb(a) FROM export_license_allocations a WHERE a.cu_plan_id=$3 AND a.state='RESERVED') license,
   (SELECT count(*)::int FROM inventory_events e WHERE e.bundle_id=$2 AND e.event_type='OUTBOUND') issue_count,
   (SELECT count(*)::int FROM workflow_reviews r WHERE r.loading_id=$1 AND r.action='MANAGER-APPROVE') approval_count`,
  [load.id,load.bundle_id,load.plan_id])).rows[0];
  const before=await snapshot();
  assert.equal(before.bundle.physical_status,'IN_STOCK');
  assert.equal(before.approval_count,0);
  assert.equal(before.reservation.released_at,null);
  app=await require('../../server/app.cjs').build({config:{...f.appCfg,origin,port:4417}});
  const account=role=>f.accounts.find(user=>user.role===role);
 const signIn=async({username,password})=>{
   const reply=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{username,password}});
   assert.equal(reply.statusCode,200);
   return {origin,cookie:reply.cookies.map(c=>c.name+'='+c.value).join('; '),'x-csrf-token':reply.json().csrfToken};
  };
  const admin=await signIn(account('admin')),approver=await signIn(account('production_manager'));
  const query='/api/v1/v27/audit?'+new URLSearchParams({category:'FAILURE',search:load.lot_no});
  const body={version:load.version},key=randomUUID();
  const post=headers=>app.inject({method:'POST',url:route,headers:{...headers,'idempotency-key':key},payload:body});
  const guard='qa_final_conflict_'+randomUUID().replaceAll('-','');
  // The test-only constraint fails at COMMIT, after stock and review writes were attempted.
  await owner.query(`CREATE FUNCTION ${guard}() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN RAISE unique_violation USING CONSTRAINT = 'qa_synthetic_posting_conflict'; END $$`);
  try{
   await owner.query(`CREATE CONSTRAINT TRIGGER ${guard} AFTER UPDATE ON loading_orders
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.id=${owner.escapeLiteral(load.id)}::uuid AND NEW.workflow_state='OUTBOUND')
    EXECUTE FUNCTION ${guard}()`);
   const rejected=await post(approver);
   assert.equal(rejected.statusCode,409,rejected.body);
   assert.doesNotMatch(rejected.body,/qa_synthetic_posting_conflict/);
   assert.deepEqual(await snapshot(),before);
   assert.equal((await owner.query('SELECT count(*)::int n FROM idempotency_requests WHERE key=$1',[key])).rows[0].n,0);
  }finally{
   await owner.query('DROP TRIGGER IF EXISTS '+guard+' ON loading_orders');
   await owner.query('DROP FUNCTION '+guard+'()');
  }

  const audited=await app.inject({url:query,headers:admin});
  assert.equal(audited.statusCode,200);
  const failure=audited.json().items.find(row=>row.entity_id===load.id);
  assert(failure,'Final approval failure must be searchable by the verified preparation batch number');
  assert.equal(failure.entity_type,'loading_orders');
  assert.equal(failure.after_data.stage,'FINAL_STOCK_ISSUE');
  assert.equal(failure.after_data.sqlstate,'23505');
  assert.equal(failure.after_data.constraint,'qa_synthetic_posting_conflict');
  assert(failure.after_data.business_references.includes(load.code));
  const exported=await app.inject({method:'POST',url:'/api/v1/v27/audit/export',
   headers:admin,payload:{category:'FAILURE',search:load.lot_no}});
  assert.equal(exported.statusCode,200);
  const evidence=exported.json().records.find(item=>item.id===failure.id);
  assert.equal(evidence.failure_detail.constraint,'qa_synthetic_posting_conflict');

  const scopeRole='custom_'+randomUUID().replaceAll('-','');
  await owner.query('INSERT INTO roles(code,name,name_en,built_in,created_by) VALUES($1,$1,$1,false,$2)',[scopeRole,account('admin').id]);
  await owner.query("INSERT INTO role_permissions VALUES($1,'audit:read')",[scopeRole]);
  const scopedSession=async customer=>{
   const username='scope_'+randomUUID().replaceAll('-','').slice(0,20),password=randomUUID();
   const {rows:[user]}=await owner.query('INSERT INTO users(username,display_name,password_hash,role_code) VALUES($1,$1,$2,$3) RETURNING id',
    [username,require('../../server/security.cjs').hashPassword(password),scopeRole]);
   await owner.query('INSERT INTO user_scopes(user_id,project_id,warehouse_id,customer_id) VALUES($1,$2,$3,$4)',
    [user.id,f.project,f.warehouse,customer]);
   return signIn({username,password});
  };
  const allowed=await scopedSession(f.customers.CU_CATHODE.id),denied=await scopedSession(f.customers.CO_HYDROXIDE.id);
  for(const [headers,visible] of [[allowed,true],[denied,false]]){
   const listed=await app.inject({url:query,headers});
   assert.equal(listed.statusCode,200);
   assert.equal(listed.json().items.some(row=>row.id===failure.id),visible);
   assert.equal((await app.inject({url:'/api/v1/v27/audit/'+failure.id,headers})).statusCode,visible?200:404);
  }

  if(process.env.WMS_AUDIT_API_ONLY==='1')return;
  assert(concurrentLoad,'Two pending loads are required. Seed a fresh TEST fixture with the native copper suite');
  const competingRoute='/api/v1/v26/loads/'+concurrentLoad.id+'/manager-approve';
  const competing=await Promise.all([admin,approver].map(headers=>app.inject({method:'POST',url:competingRoute,
   headers:{...headers,'idempotency-key':randomUUID()},payload:{version:concurrentLoad.version}})));
  assert.deepEqual(competing.map(r=>r.statusCode).sort(),[200,409]);
  const {rows:[onePosting]}=await owner.query(`SELECT
   (SELECT count(*)::int FROM inventory_events WHERE event_type='OUTBOUND' AND after_data->>'loading_id'=$1) issues,
   (SELECT count(*)::int FROM workflow_reviews WHERE loading_id=$1::uuid AND action='MANAGER-APPROVE') approvals`,[concurrentLoad.id]);
  assert.deepEqual(onePosting,{issues:1,approvals:1});
  await app.listen({host:'127.0.0.1',port:4417});
  browser=await require('playwright').chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||undefined});
  const signInPage=async(role,path)=>{
   const page=await browser.newPage({viewport:{width:1440,height:900}});
   await page.addLocatorHandler(page.locator('#task-notice[open]'),()=>page.evaluate(()=>document.querySelector('#task-notice [data-task-dismiss]')?.click()));
   await page.goto(origin+path);
   await page.locator('#login-username').fill(account(role).username);
   await page.locator('#login-password').fill(account(role).password);
   await page.locator('#login-form button[type=submit]').click();
   return page;
  };
  const auditPage=await signInPage('admin','/audit');
  await auditPage.locator('input[name=search]').fill(load.lot_no);
  await auditPage.locator('select[name=category]').selectOption('FAILURE');
  await auditPage.locator('#v27-audit-filter button.primary').click();
  const row=auditPage.locator('#s46-audit-table tr').filter({has:auditPage.locator('a[href$="record='+failure.id+'"]')});
  await row.waitFor();
  assert((await row.innerText()).includes(load.code));
  assert((await row.innerText()).includes(load.lot_no));
  await row.locator('a').click();
  await auditPage.locator('.s46-diff-table').getByText('qa_synthetic_posting_conflict',{exact:true}).waitFor();

  const page=await signInPage('production_manager','/outbounds/loads/'+load.id);
  await page.waitForFunction(()=>window.AppSignedIn&&window.V469R2?.installed&&!Router.rendering&&document.getElementById('session-restore').hidden);
  const trace=[];
  page.on('pageerror',error=>trace.push(error.message));
  page.on('request',request=>{if(request.method()==='POST')trace.push(new URL(request.url()).pathname);});
  await page.locator('[data-v26-action=manager-approve]').click();
  await page.locator('#operation-confirm-comment').fill('Synthetic verified recovery after rollback');
  const response=page.waitForResponse(r=>new URL(r.url()).pathname===route&&r.request().method()==='POST');
  await page.locator('#operation-confirm-accept').click();
  const approved=await response.catch(async error=>{
   E.save('v491-copper-browser-diagnostic.json',{trace,state:await page.evaluate(()=>({
    dialog:document.querySelector('dialog[open]')?.id,alert:document.querySelector('[role="alert"]:not([hidden])')?.textContent?.slice(0,250)
   }))});
   throw error;
  });
  assert.equal(approved.status(),200);
  const headers=await approved.request().allHeaders(),payload=approved.request().postDataJSON();
  const replays=await Promise.all(Array.from({length:2},()=>app.inject({method:'POST',url:route,headers,payload})));
  for(const replay of replays)assert.deepEqual(replay.json(),await approved.json());
  const after=await snapshot();
  assert.equal(after.loading.workflow_state,'OUTBOUND');
  assert.equal(after.bundle.physical_status,'OUTBOUND');
  assert.equal(after.issue_count,before.issue_count+1);
  assert.equal(after.approval_count,1);
  assert.equal(after.reservation.released_by,account('production_manager').id);
  E.save('v491-outbound-failure-results.json',{status:'PASS',syntheticOnly:true,role,
   lot:load.lot_no,loading:load.code,packingList:load.packing_list_no,rollbackHttp:409,successHttp:approved.status(),
   sqlstate:failure.after_data.sqlstate,unchangedAfterFailure:true,browserApproval:true,replays:replays.map(r=>r.statusCode),
   simultaneousApprovals:{roles:['admin','production_manager'],http:competing.map(r=>r.statusCode),...onePosting},
   physicalDeltaMt:after.item.original_weight,stockIssueEvents:after.issue_count-before.issue_count,approvals:after.approval_count});
 }finally{
  await browser?.close();
  await app?.close();
  await Promise.allSettled([owner.end(),appRole.end()]);
 }
});
