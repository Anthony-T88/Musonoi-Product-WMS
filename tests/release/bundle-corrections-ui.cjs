'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),
 {chromium}=require('playwright'),E=require('./environment.cjs'),P=require('./preparation-fixture.cjs');
const cu='CU_CATHODE',requester='production_operator',reviewer='production_manager',operator='logistics_field_operator';
const numberReview='inventory:correct-number-review';
const activeStockBlock='当前库存或作业状态限制更正，请先核对该捆包的库存及关联作业。';
const preparationBlock='申请提交后该捆包曾被备货占用。请退回原申请，核对后重新提交。';
const updatedBundleBlock='申请提交后捆包资料已更新。请退回原申请，按最新档案重新提交。';
test('bundle corrections and permission dependencies with a fresh TEST database',async t=>{
 const {client:c,name}=await E.database();let app,browser;
 try{
  await require('../../scripts/production-db.cjs').migrate(c,{apply:true,appPassword:process.env.WMS_TEST_APP_PASSWORD,environment:'test'});
assert.equal((await c.query("SELECT count(*)::int n FROM role_permissions WHERE permission_code='printer:manage'")).rows[0].n,0);
  const f=await E.seed(c,name),port=4397,origin='http://127.0.0.1:'+port,logins=new Map();
  app=await require('../../server/app.cjs').build({config:{...f.appCfg,port,origin,trustedProxyIps:'127.0.0.1'}});
  async function signIn(role){
   const a=f.accounts.find(x=>x.role===role),r=await app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:'127.87.0.'+(f.accounts.indexOf(a)+1),
    headers:{origin},payload:{username:a.username,password:a.password}});
   assert.equal(r.statusCode,200,role);
   const state={cookie:r.cookies.map(item=>item.name+'='+item.value).join('; '),'x-csrf-token':r.json().csrfToken};
   logins.set(role,state);return state;
  }
  async function request(role,url,body,method=body?'POST':'GET'){
   const headers=logins.get(role)||await signIn(role);
   return app.inject({url:'/api/v1'+url,method,payload:body,headers:{...headers,origin,'x-product-code':cu,'idempotency-key':crypto.randomUUID()}});
  }
  async function api(role,url,body,expected=200,method){
   const r=await request(role,url,body,method);
   assert.equal(r.statusCode,expected,url+' '+r.body.slice(0,300));return r.json();
  }
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const lines=[1,2,3,4,5,6,7,8].map(n=>({...E.receiptBundle(day,n),sheets_per_bundle:48,inbound_at:new Date().toISOString()}));
  const receipt=await api(requester,'/receipts',{project_id:f.project,lines});
  const submitted=await api(requester,'/receipts/'+receipt.id+'/submit',{version:receipt.version});
  await api(reviewer,'/receipts/'+receipt.id+'/confirm',{version:submitted.version});
  const {rows:[main,second,delegated,originalSealBundle,firstCandidate,secondCandidate,renumbered,competitor]}=await c.query('SELECT * FROM bundles WHERE receipt_id=$1 ORDER BY bundle_no',[receipt.id]);
  const base=row=>'/bundles/'+row.id+'/corrections';
  const proposed=row=>({version:row.version,changes:{sheets_per_bundle:49},reason:'Synthetic label verified'});
  const current=async id=>(await c.query('SELECT * FROM bundles WHERE id=$1',[id])).rows[0];

  await t.test('retired printing permission and independent gate confirmation',async()=>{
   const roles=await api('admin','/security/roles');
   assert(roles.catalog.legacy.includes('printer:manage'));
   assert(!roles.catalog.workflow['printer:manage']);
   assert.deepEqual(roles.catalog.dependencies['gate:exit'],['gate:read']);
   assert.deepEqual(roles.catalog.dependencies[numberReview],['inventory:read']);
   assert.equal(roles.catalog.workflow[numberReview].product_roles,undefined);
   assert(roles.items.find(row=>row.code===reviewer).permissions.includes(numberReview));
   assert(roles.items.find(row=>row.code==='admin').permissions.includes(numberReview));
   const sales=roles.items.find(row=>row.code==='sales_operator');
   await api('admin','/security/roles/'+sales.code,{version:sales.version,permissions:['gate:exit','printer:manage']},400,'PUT');
   const saved=await api('admin','/security/roles/'+sales.code,{version:sales.version,permissions:[...new Set([...sales.permissions.filter(p=>p!=='gate:print'),'gate:exit','gate:read'])]},200,'PUT');
   assert(saved.permissions.includes('gate:exit')&&saved.permissions.includes('gate:read')&&!saved.permissions.includes('gate:print'));

  });
  await t.test('a bundle number request is blocked after preparation until it is returned and resubmitted',async()=>{
   await api('logistics_office_operator',base(main),proposed(main),403);
   await api('admin','/v262/bundles/'+main.id+'/sheets',{version:main.version,sheets_per_bundle:51,reason:'Should require approval'},409,'PATCH');
   const correctedNumber=E.receiptBundle(day,90,1).bundle_no;
   const draft=await api(operator,base(second),{
    version:second.version,changes:{bundle_no:correctedNumber},reason:'Verified physical bundle label'
   });
   await api(requester,base(second),proposed(second),409);
   await api(operator,base(second)+'/'+draft.id+'/review',{decision:'APPROVED'},403);
   assert.equal((await current(second.id)).sheets_per_bundle,48);
   const planApi=(role,product,url,body)=>api(role,url,body),sales=await P.salesPlan(planApi,f,cu),plan=await P.approved(planApi,cu,sales,P.batch(cu,819));
   await c.query("UPDATE stock_map_source SET status='VERIFIED',source_sha256=$1,source_name='Synthetic CI geometry',notes='Synthetic test only'",[crypto.createHash('sha256').update('CORRECTION GEOMETRY').digest('hex')]);
   await c.query("UPDATE stock_map_cells SET x=0,y=0,width=100,height=100 WHERE code='P1-01'");
   const slot=await api('admin','/masters/locations',{project_id:f.project,warehouse_id:f.warehouse,code:'P1-01',active:true});
   await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code='P1-01' WHERE id=$1",[slot.id]);
   const work=await api(operator,'/v261/lots',{preparation_plan_id:plan.id,planned_location_id:slot.id,items:[{bundle_id:second.id,sample_required:false}]});
   const blocked=await api(reviewer,base(second)+'/'+draft.id+'/review',{decision:'APPROVED'},409);
   assert.equal(blocked.error,activeStockBlock);
   const lockedDetails=await api(operator,base(second));
   assert(!lockedDetails.can_request);
   assert.equal(lockedDetails.items[0].approval_blocked_reason,activeStockBlock);
   await api(operator,'/v262/lots/'+work.id+'/revoke',{version:work.version,reason:'Synthetic unlocked',work_stopped:true,physical_state_verified:true});
   const released=await api(reviewer,base(second));
   assert(released.bundle.available);
   assert.equal(released.items[0].approval_blocked_reason,preparationBlock);
   const outdated=await api(reviewer,base(second)+'/'+draft.id+'/review',{decision:'APPROVED'},409);
   assert.equal(outdated.error,preparationBlock);
   await api(reviewer,base(second)+'/'+draft.id+'/review',{decision:'REJECTED',note:'Preparation locking happened during review'});
   assert.equal((await current(second.id)).sheets_per_bundle,48);
   const refreshed=await api(operator,base(second),{
    version:(await current(second.id)).version,changes:{bundle_no:correctedNumber},reason:'Verified after preparation was cancelled'
   });
   const approved=await api(reviewer,base(second)+'/'+refreshed.id+'/review',{decision:'APPROVED'});
   assert.equal(approved.bundle_no,correctedNumber);
  });
  await t.test('approved seal correction releases the old number for a different preparation bundle',async()=>{
   const planApi=(role,product,url,body)=>api(role,url,body);
   const sales=await P.salesPlan(planApi,f,cu);
   async function prepare(bundle,sequence){
    const code='P1-0'+sequence;
    await c.query("UPDATE stock_map_cells SET x=$2,y=0,width=100,height=100 WHERE code=$1",[code,sequence*100]);
    const slot=await api('admin','/masters/locations',{project_id:f.project,warehouse_id:f.warehouse,code,active:true});
    await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code=$2 WHERE id=$1",[slot.id,code]);
    const plan=await P.approved(planApi,cu,sales,P.batch(cu,819+sequence));
    const work=await api(operator,'/v261/lots',{preparation_plan_id:plan.id,planned_location_id:slot.id,items:[{bundle_id:bundle.id,sample_required:false}]});
    return api(operator,'/v261/lots/'+work.id);
   }
   const oldSeal='SYNTH-WRONG-SEAL',newSeal='SYNTH-CORRECTED-SEAL';
   const weighPath=work=>'/v262/lots/'+work.id+'/weigh';
   const weigh=(work,seal)=>({version:work.version,items:work.items.map(item=>({
    bundle_id:item.id,item_version:item.item_version,gross_weight:'2.0350',seal_no:seal
   }))});
   async function available(bundle,value,expected){
    const result=await api(operator,'/identity/check',{kind:'seal',items:[{bundle_id:bundle.id,value}]});
    assert.equal(result.valid,expected);
    if(!expected)assert.equal(result.conflicts[0].code,'DUPLICATE_SEAL_NO');
   }
   let original=await prepare(originalSealBundle,2);
   original=(await api(operator,weighPath(original),weigh(original,oldSeal))).lot;
   await api(operator,'/v262/lots/'+original.id+'/revoke',{version:original.version,reason:'Synthetic release for correction',
    work_stopped:true,physical_state_verified:true,observation:'Weighed bundle and seal inspected in place'});
   const a=await prepare(firstCandidate,3),b=await prepare(secondCandidate,4);
   const draft=async()=>api(requester,base(originalSealBundle),{
    version:(await current(originalSealBundle.id)).version,changes:{seal_no:newSeal},reason:'Synthetic old seal was entered in error'
   });
   const review=(correction,decision,note)=>api(reviewer,base(originalSealBundle)+'/'+correction.id+'/review',{decision,note});
   const first=await draft();
   await available(firstCandidate,oldSeal,false);
   assert.equal((await api(operator,weighPath(a),weigh(a,oldSeal),409)).code,'DUPLICATE_SEAL_NO');
   await review(first,'REJECTED','Retain the current seal until the evidence is verified');
   await available(firstCandidate,oldSeal,false);
   const second=await draft();
   await review(second,'APPROVED','Verified the correct physical seal');
   assert.equal((await current(originalSealBundle.id)).seal_no,newSeal);
   await available(firstCandidate,' '+oldSeal.toLowerCase()+' ',true);
   await available(firstCandidate,' '+newSeal.toLowerCase()+' ',false);
   assert.equal((await api(operator,weighPath(a),weigh(a,newSeal.toLowerCase()),409)).code,'DUPLICATE_SEAL_NO');
   const outcomes=await Promise.all([request(operator,weighPath(a),weigh(a,oldSeal)),request(operator,weighPath(b),weigh(b,oldSeal.toLowerCase()))]);
   assert.deepEqual(outcomes.map(result=>result.statusCode).sort(),[200,409],outcomes.map(result=>result.body).join(' / '));
   assert.equal(outcomes.find(result=>result.statusCode===409).json().code,'DUPLICATE_SEAL_NO');
   const won=outcomes[0].statusCode===200?firstCandidate:secondCandidate;
   const lost=won.id===firstCandidate.id?secondCandidate:firstCandidate;
   assert.equal((await current(won.id)).seal_no.toUpperCase(),oldSeal);
   assert.equal((await current(lost.id)).seal_no,null);
   const winningLot=outcomes.find(result=>result.statusCode===200).json().lot;
   const losingLot=won.id===firstCandidate.id?b:a;
   const replacement='SYNTH-PREPARATION-EDIT';
   await api(operator,weighPath(winningLot),weigh(winningLot,replacement));
   await available(lost,oldSeal,true);
   await api(operator,weighPath(losingLot),weigh(losingLot,oldSeal));
   assert.equal((await current(won.id)).seal_no,replacement);
   assert.equal((await current(lost.id)).seal_no,oldSeal);
   const history=await api(reviewer,'/v262/bundles/'+originalSealBundle.id+'/metadata-history');
   const evidence=history.items.find(item=>item.kind==='BUNDLE_CORRECTION');
   assert.equal(evidence.before_data.seal_no,oldSeal);
   assert.equal(evidence.after_data.seal_no,newSeal);
  });
  await app.listen({host:'127.0.0.1',port});
  browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
  let browserLogin=0;
  async function open(role,language='en',width=1440){
   const a=f.accounts.find(row=>row.role===role),context=await browser.newContext({extraHTTPHeaders:{'X-Forwarded-For':'127.87.1.'+(++browserLogin)},viewport:{width,height:900}});
   const r=await context.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:a.username,password:a.password}});
   assert.equal(r.status(),200);
   logins.delete(role);
   const page=await context.newPage();page.setDefaultTimeout(12000);
   await page.goto(origin+'/overview');
   await page.waitForFunction(()=>window.AppSignedIn&&typeof Router!=='undefined'&&!Router.rendering&&typeof I18n!=='undefined');
   if(language!==await page.evaluate(()=>I18n.language))await page.evaluate(value=>I18n.change(value),language);
   await page.addLocatorHandler(page.locator('#task-notice[open]'),()=>page.evaluate(()=>document.querySelector('#task-notice [data-task-dismiss]')?.click()));
   return {context,page};
  }
  await t.test('draft edits and receipt rejection release numbers, with duplicate checks on resubmission',async()=>{
   const oldNumber='MUS-2026-333-17',newNumber='MUS-2026-334-17';
   const line=(bundle_no,production_date='2026-12-01')=>({
    bundle_no,production_date,sheets_per_bundle:65,inbound_at:'2026-12-03T08:00:00+02:00'
   });
   const makeReceipt=lines=>api(requester,'/receipts',{project_id:f.project,lines});
   const receiptAction=(role,row,action,fields={})=>api(role,'/receipts/'+row.id+'/'+action,{version:row.version,...fields});
   const saveDraft=(row,lines)=>api(requester,'/receipts/'+row.id,{version:row.version,lines},200,'PATCH');
   const claim=async number=>(await c.query('SELECT * FROM bundle_number_registry WHERE number_key=v265_bundle_key($1)',[number])).rows[0];
   const searchNew=()=>api(requester,'/inventory?status=ALL&search='+newNumber);
   const source=await makeReceipt([line(oldNumber,'2026-11-30')]);
   await receiptAction(reviewer,await receiptAction(requester,source,'submit'),'confirm');
   const {rows:[bundle]}=await c.query('SELECT * FROM bundles WHERE bundle_no=$1',[oldNumber]);
   const keptLine=line('MUS-2026-334-51');
   const draft=await makeReceipt([line('MUS-2026-334-0017'),keptLine]);
   const retained=await claim(keptLine.bundle_no);
   assert.equal((await searchNew()).total,0);
   assert.equal((await claim(newNumber)).owner_id,draft.id);

   for(const [language,message] of [
    ['en','The corrected bundle number is on a receipt. Check the Inbound Management page.'],
    ['fr','Le numéro de paquet corrigé figure sur un bon d’entrée. Consultez la page de gestion des entrées.']
   ]){
    const {context,page}=await open(requester,language);
    try{
     await page.goto(origin+'/inventory/'+oldNumber);
     await page.locator('#bundle-correction-request').click();
     const form=page.locator('#bundle-correction-form');
     await form.locator('[name=bundle_no]').fill(newNumber);
     await form.locator('[name=reason]').fill('Verified against the physical bundle label');
     await form.locator('button[type=submit]').click();
     await form.getByText(message,{exact:true}).waitFor();
     assert.equal(await form.locator('[name=bundle_no]').inputValue(),newNumber);
    }finally{await context.close();}
   }

   await saveDraft(draft,[keptLine]);
   assert.equal(await claim(newNumber),undefined);
   assert.deepEqual(await claim(keptLine.bundle_no),retained);
   const correction=await api(requester,base(bundle),{
    version:bundle.version,changes:{bundle_no:newNumber},reason:'Verified against the physical bundle label'
   });
   assert.equal(correction.state,'PENDING');
   const checkNumber=value=>api(requester,'/identity/check',{kind:'bundle',items:[{value}]});
   assert.equal((await checkNumber(oldNumber)).valid,false);

   const replacement=line('MUS-2026-334-52');
   const occupied=await receiptAction(requester,await makeReceipt([line(newNumber),replacement]),'submit');
   await api('admin','/receipts/'+occupied.id+'/cancel',{version:occupied.version,reason:'Pending receipt'},409);
   const reviewPath=base(bundle)+'/'+correction.id+'/review';
   const blocked=await api(reviewer,reviewPath,{decision:'APPROVED'},409);
   assert.equal(blocked.error,'更正后的捆包号仍在入库单明细中，请在入库管理核对');
   assert.equal((await current(bundle.id)).bundle_no,oldNumber);
   assert.equal((await api(reviewer,base(bundle))).items[0].state,'PENDING');
   const rejected=await receiptAction(reviewer,occupied,'reject',{reason:'Wrong line entered for test'});
   assert.equal(await claim(newNumber),undefined);
   assert.equal(await claim(replacement.bundle_no),undefined);
   const rejectedDetail=await api(requester,'/receipts/'+rejected.id);
   assert.deepEqual(rejectedDetail.lines.map(row=>row.bundle_no),[newNumber,replacement.bundle_no]);
   assert.equal(rejectedDetail.rejection_reason,'Wrong line entered for test');
   const resubmitted=await receiptAction(requester,rejected,'submit');
   assert.equal((await claim(newNumber)).owner_id,rejected.id);
   await api(reviewer,reviewPath,{decision:'APPROVED'},409);
   const released=await receiptAction(reviewer,resubmitted,'reject',{reason:'Release number for the verified correction'});
   assert.equal(await claim(newNumber),undefined);
   assert.equal((await api('admin',base(bundle))).items[0].can_review,true);
   // Advance the synthetic stock record while its bundle number remains unchanged and available.
   await c.query('UPDATE bundles SET version=version+1 WHERE id=$1',[bundle.id]);
   const stale=await api('admin',base(bundle));
   assert(stale.bundle.number_available);
   assert.equal(stale.items[0].approval_blocked_reason,updatedBundleBlock);
   assert.equal((await api('admin',reviewPath,{decision:'APPROVED'},409)).error,updatedBundleBlock);
   const {context,page}=await open('admin','zh-CN',390);
   try{
    await page.goto(origin+'/inventory/'+oldNumber);
    const record=page.locator('#bundle-correction-records tr').filter({hasText:updatedBundleBlock});
    await record.getByText(updatedBundleBlock,{exact:true}).waitFor();
    assert(await record.getByRole('button',{name:'审核通过',exact:true}).isDisabled());
    await record.getByRole('button',{name:'退回',exact:true}).click();
    const dialog=page.locator('#operation-confirm');
    await dialog.locator('#operation-confirm-comment').fill('The stock record changed after the request');
    await dialog.locator('#operation-confirm-accept').click();
    await record.waitFor({state:'detached'});
    await page.locator('#bundle-correction-records').getByText('已退回',{exact:true}).waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
   }finally{await context.close();}
   const returned=(await api(requester,base(bundle))).items.find(row=>row.id===correction.id);
   assert.equal(returned.state,'REJECTED');
   assert.equal(returned.review_note,'The stock record changed after the request');
   const renewed=await api(requester,base(bundle),{
    version:(await current(bundle.id)).version,changes:{bundle_no:newNumber},reason:'Verified current bundle record'
   });
   assert.equal((await api('admin',base(bundle))).items[0].approval_blocked_reason,null);
   const approved=await api('admin',base(bundle)+'/'+renewed.id+'/review',{decision:'APPROVED'});
   assert.equal(approved.bundle_no,newNumber);
   assert.equal((await searchNew()).items[0].uuid,bundle.id);
   assert.equal((await current(bundle.id)).bundle_no,newNumber);
   const blockedSubmit=await api(requester,'/receipts/'+released.id+'/submit',{version:released.version},409);
   assert.equal(blockedSubmit.code,'DUPLICATE_BUNDLE_NO');
   assert.equal((await api(requester,'/receipts/'+released.id)).status,'REJECTED');
   assert.equal(await claim(replacement.bundle_no),undefined);
   const review=(await api('admin',base(bundle))).items.find(row=>row.id===renewed.id);
   assert.equal(review.reviewer,'Audit admin');
   assert.equal((await api(requester,'/receipts/'+source.id)).lines[0].bundle_no,oldNumber);
   assert.equal((await api(requester,'/bundles/'+oldNumber+'/history')).bundle.uuid,bundle.id);
   assert.equal(await claim(oldNumber),undefined,'Approval must release the former number');
   assert.equal((await checkNumber(oldNumber)).valid,true);
   assert.equal((await checkNumber(newNumber)).valid,false);
   const reused=await makeReceipt([line('MUS-2026-333-0017','2026-11-30')]);
   const competing=await api(requester,'/receipts',{project_id:f.project,lines:[line(oldNumber,'2026-11-30')]},409);
   assert.equal(competing.code,'DUPLICATE_BUNDLE_NO');
   await receiptAction(reviewer,await receiptAction(requester,reused,'submit'),'confirm');
   const newArchive=(await api(requester,'/bundles/'+oldNumber+'/history')).bundle;
   assert.notEqual(newArchive.uuid,bundle.id);
   assert.equal(newArchive.receipt_id,reused.id);
   const found=await api(requester,'/inventory?status=ALL&search='+oldNumber);
   assert.deepEqual(new Set(found.items.map(row=>row.uuid)),new Set([bundle.id,newArchive.uuid]));
   assert.equal((await api(requester,'/bundles/'+newNumber+'/history')).bundle.uuid,bundle.id);
   assert.equal((await api(requester,'/receipts/'+source.id)).lines[0].bundle_no,oldNumber);
   assert.equal((await api(requester,base(bundle))).items.find(row=>row.id===renewed.id).state,'APPROVED');
  });
  await t.test('the last line of a draft can be cancelled in the browser while keeping the receipt and audit history',async()=>{
   const line={...E.receiptBundle(day,85),sheets_per_bundle:65,inbound_at:new Date().toISOString()};
   const draft=await api(requester,'/receipts',{project_id:f.project,lines:[line]});
   const route='/receipts/'+draft.id;
   await api(operator,route+'/cancel',{version:draft.version,reason:'Attempt to cancel another operator’s receipt'},403);
   await api(requester,route,{version:draft.version,lines:[]},400,'PATCH');
   const {context,page}=await open(requester,'zh-CN',390);
   try{
    await page.goto(origin+route);
    await page.locator('#edit-receipt').click();
    const form=page.locator('#v26-receipt');
    await form.getByRole('button',{name:'移除',exact:true}).click();
    assert(!(await form.getByRole('button',{name:'保存草稿',exact:true}).isEnabled()));
    const cancel=form.getByRole('button',{name:'取消入库单',exact:true});
    await cancel.click();
    await page.locator('#operation-confirm-cancel').click();
    await cancel.click();
    await page.locator('#operation-confirm-comment').fill('Single bundle entered on the wrong receipt');
    const [cancelled]=await Promise.all([
     page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1'+route+'/cancel'),
     page.locator('#operation-confirm-accept').click()
    ]);
    assert.equal(cancelled.status(),200,await cancelled.text());
    await page.getByText('流程已终止',{exact:true}).waitFor();
    await page.locator('.business-table').getByRole('cell',{name:line.bundle_no,exact:true}).waitFor();
    const history=page.locator('.r10-history tbody tr').filter({hasText:'Single bundle entered on the wrong receipt'});
    await history.getByText('取消入库单',{exact:true}).waitFor();
    assert.equal(await page.locator('#edit-receipt').count(),0);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
   }finally{await context.close();}
   const saved=await api(requester,route);
   assert.equal(saved.status,'CANCELLED');
   assert.equal(saved.lines.length,1);
   assert.equal(saved.lines[0].bundle_no,line.bundle_no);
   assert.equal(saved.cancel_reason,'Single bundle entered on the wrong receipt');
   assert.equal((await c.query('SELECT 1 FROM bundle_number_registry WHERE number_key=v265_bundle_key($1)',[line.bundle_no])).rowCount,0);
   assert((await api(requester,'/v34/lists/receipts?status=CANCELLED')).items.some(row=>row.id===draft.id));
   await api(requester,route+'/submit',{version:saved.version},409);
   await api(requester,route,{version:saved.version,lines:[line]},409,'PATCH');
   await api(requester,'/receipts',{project_id:f.project,lines:[line]});
  });
  await t.test('an authorized manager approves a verified number change on the same bundle',async()=>{
   const target=E.receiptBundle(day,92,1),newNumber=target.bundle_no+'A';
   const oldUrl='/inventory/'+renumbered.bundle_no,newUrl='/inventory/'+newNumber;
   const change=(row,no,extra={})=>({version:row.version,changes:{bundle_no:no,...extra},reason:'Verified against the physical bundle label'});
   const receiptEvidence=async()=>(await c.query('SELECT * FROM receipt_lines WHERE receipt_id=$1 ORDER BY line_no',[receipt.id])).rows;
   const eventCount=async()=>(await c.query('SELECT count(*)::int n FROM inventory_events WHERE bundle_id=$1',[renumbered.id])).rows[0].n;
   const originalLines=await receiptEvidence(),originalEvents=await eventCount();

   await api(operator,base(renumbered),change(renumbered,'invalid number'),400);
   await api(operator,base(renumbered),change(renumbered,competitor.bundle_no.replace(/-08$/,'-00008')),409);
   await api(operator,base(renumbered),change(renumbered,newNumber,{production_date:day}),400);
   await assert.rejects(c.query('UPDATE bundles SET bundle_no=$2 WHERE id=$1',[renumbered.id,newNumber]),/immutable/i);

   const entry=await open(requester,'zh-CN',390);
   try{
    const p=entry.page;await p.goto(origin+oldUrl);
    await p.getByRole('button',{name:'申请捆包信息更正'}).click();
    const form=p.locator('#bundle-correction-form');
    await form.getByRole('textbox',{name:/更正后捆包号/}).fill(newNumber.toLowerCase());
    assert.equal(await form.locator('[name=production_date]').inputValue(),target.production_date);
    assert(await form.locator('[name=production_date]').evaluate(input=>input.readOnly));
    await form.locator('[name=reason]').fill('Verified against the physical bundle label');
    await form.getByRole('button',{name:'提交审核'}).click();
    await p.getByText('待改号审批',{exact:true}).waitFor();
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
   }finally{await entry.context.close();}
   const pending=(await api(reviewer,base(renumbered))).items[0];
   assert.equal(pending.original.bundle_no,renumbered.bundle_no);
   assert.equal(pending.changes.bundle_no,newNumber);
   assert.equal(pending.changes.production_date,target.production_date);
   assert.equal((await current(renumbered.id)).bundle_no,renumbered.bundle_no);
   assert.equal((await api('admin',base(renumbered))).items[0].can_review,true);
   await api(operator,base(renumbered)+'/'+pending.id+'/review',{decision:'APPROVED'},403);
   await api(requester,base(renumbered)+'/'+pending.id+'/review',{decision:'APPROVED'},403);
   assert.equal((await api(reviewer,base(renumbered))).items[0].can_review,true);

   const competing=await api(operator,base(competitor),change(competitor,newNumber));
   const {items:roles}=await api('admin','/security/roles');
   const supervisor=roles.find(role=>role.code==='site_supervisor');
   await api('admin','/security/roles/'+supervisor.code,{version:supervisor.version,permissions:[...new Set([...supervisor.permissions,'inventory:read',numberReview])]},200,'PUT');
   const approver=await open('site_supervisor','en');
   try{
    const p=approver.page;await p.goto(origin+'/overview?management=todos');
    const task=p.locator('tr').filter({has:p.locator('a[href="'+oldUrl+'"]')});
    await task.getByText('Bundle Number Correction Awaiting Approval',{exact:true}).waitFor();
    await task.getByRole('link',{name:'Document Details'}).click();
    await p.locator('#bundle-correction-records').getByRole('button',{name:'Approve',exact:true}).click();
    await p.locator('#operation-confirm-accept').click();
    await p.waitForURL(origin+newUrl);
    await p.locator('#bundle-correction-records').getByText('Approved',{exact:true}).waitFor();
    await p.locator('#bundle-correction-records').getByText(renumbered.bundle_no+' → '+newNumber,{exact:true}).waitFor();
   }finally{await approver.context.close();}
   await api(reviewer,base(competitor)+'/'+competing.id+'/review',{decision:'APPROVED'},409);
   await api(reviewer,base(competitor)+'/'+competing.id+'/review',{decision:'REJECTED',note:'Correct number already assigned'});
   assert.equal((await current(competitor.id)).bundle_no,competitor.bundle_no);

   const updated=await current(renumbered.id);
   assert.equal(updated.bundle_no,newNumber);
   assert.equal(updated.version,renumbered.version+1);
   for(const field of ['id','receipt_id','net_weight','gross_weight','location_id','physical_status','inbound_at'])assert.deepEqual(updated[field],renumbered[field],field);
   assert.deepEqual(await receiptEvidence(),originalLines);
   assert.equal(await eventCount(),originalEvents);
   const historicLink=await api(requester,'/bundles/'+renumbered.bundle_no+'/history');
   assert.equal(historicLink.bundle.uuid,renumbered.id);
   assert.equal(historicLink.bundle.id,newNumber);
   assert.equal(historicLink.bundle.batch,target.bundle_no.slice(0,target.bundle_no.lastIndexOf('-')));
   const oldSearch=await api(requester,'/inventory?search='+encodeURIComponent(renumbered.bundle_no));
   assert(oldSearch.items.some(row=>row.uuid===renumbered.id&&row.id===newNumber));
   await api('customer_admin','/bundles/'+renumbered.bundle_no+'/history',null,404);
   const {items}=await api(reviewer,'/v262/bundles/'+renumbered.id+'/metadata-history');
   const audit=items.find(row=>row.kind==='BUNDLE_CORRECTION');
   assert.equal(audit.before_data.bundle_no,renumbered.bundle_no);
   assert.equal(audit.after_data.bundle_no,newNumber);
   assert.equal(audit.actor_role_snapshot,'site_supervisor');
   const manager=await open('admin','zh-CN');
   try{
    const p=manager.page;await p.goto(origin+'/workbench/permissions');
    await p.locator('[data-role=production_manager]').click();
    await p.locator('tr[data-permission-module=inventory] [data-permission-column="2"] summary').click();
    const permission=p.locator('.s46-r2-matrix input[value="'+numberReview+'"]');
    await permission.waitFor();
    assert(await permission.isChecked());
    assert.doesNotMatch(await permission.getAttribute('aria-description')||'',/铜业务审批限以下岗位/);
   }finally{await manager.context.close();}
  });
   await t.test('request and manager approval from the bundle detail and tasks',async()=>{
   const url='/inventory/'+main.bundle_no;
   let login=await open(requester,'zh-CN',390);
   try{
    const p=login.page;await p.goto(origin+url);
    await p.getByRole('button',{name:'申请捆包信息更正'}).click();
    const form=p.locator('#bundle-correction-form');
    await form.locator('[name=sheets_per_bundle]').fill('51');
    await form.locator('[name=seal_no]').fill('SYNTH-APPROVED-TEST-SEAL');
    const date=new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
    await form.locator('[name=production_date]').fill(date);
    await form.locator('[name=reason]').fill('Synthetic proof of corrected label');
    await form.getByRole('button',{name:'提交审核'}).click();
    await p.getByText('Synthetic proof of corrected label',{exact:true}).waitFor().catch(async e=>{throw Error((await form.locator('[role=alert]').allTextContents()).join(' / '),{cause:e});});
    assert.equal((await current(main.id)).sheets_per_bundle,48);
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
   }finally{await login.context.close();}
   login=await open(reviewer,'en');
   try{
    const p=login.page;await p.goto(origin+'/overview?management=todos');
    const task=p.locator('tr').filter({has:p.locator('a[href="'+url+'"]')});
    await task.getByText('Bundle Correction Awaiting Production Manager Review',{exact:true}).waitFor();
    await task.getByRole('link',{name:'Document Details'}).click();
    await p.getByRole('button',{name:'Approve',exact:true}).click();
    await p.locator('#operation-confirm-accept').click();
    await p.locator('#bundle-correction-records').getByText('Approved',{exact:true}).waitFor();
    const after=await current(main.id);
    assert.equal(after.sheets_per_bundle,51);
    assert.equal(after.seal_no,'SYNTH-APPROVED-TEST-SEAL');
    assert.notDeepEqual(after.production_date,main.production_date);
    assert.equal(after.net_weight,main.net_weight);
    assert.equal(after.location_id,main.location_id);
    assert.equal((await c.query("SELECT count(*)::int n FROM bundle_metadata_history WHERE bundle_id=$1 AND kind='BUNDLE_CORRECTION'",[main.id])).rows[0].n,1);
   }finally{await login.context.close();}
  });
   await t.test('administrator grants both correction permissions and sales submits and approves its own request',async()=>{
   const permission='inventory:correct-request',review='inventory:correct-review',role='sales_operator';
   const management=await open('admin');
   try{
    const p=management.page;await p.goto(origin+'/workbench/permissions');
    await p.locator('[data-role=admin]').click();
    const choice=p.locator('.s46-r2-matrix input[value="'+permission+'"]');
    await choice.waitFor();
    assert(await choice.isEnabled());
    await p.locator('[data-role='+role+']').click();
    await choice.waitFor();
    assert(await choice.isEnabled());
    assert.equal(await choice.isChecked(),false);
    assert.match(await choice.locator('xpath=..').innerText(),/Suggested roles:.*Production Operator.*Logistics Field Operator/);
    await choice.check();
    await p.locator('tr[data-permission-module=inventory] [data-permission-column="2"] summary').click();
    await p.locator('.s46-r2-matrix input[value="'+review+'"]').check();
    const [saved]=await Promise.all([
     p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/v1/security/roles/'+role),
     p.locator('#role-save').click()
    ]);
    assert.equal(saved.status(),200,await saved.text());
    const grants=(await saved.json()).permissions;
    assert(grants.includes(permission)&&grants.includes(review));
   }finally{await management.context.close();}

   const sales=await open(role,'zh-CN');
   try{
    const url='/inventory/'+delegated.bundle_no,p=sales.page;
    await p.goto(origin+url);
    await p.getByRole('button',{name:'申请捆包信息更正'}).click();
    const form=p.locator('#bundle-correction-form');
    await form.locator('[name=sheets_per_bundle]').fill('52');
    await form.locator('[name=reason]').fill('Synthetic delegated correction proof');
    const [submitted]=await Promise.all([
     p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1'+base(delegated)),
     form.getByRole('button',{name:'提交审核'}).click()
    ]);
    assert.equal(submitted.status(),200,await submitted.text());
     const correction=await submitted.json();
     assert.equal(correction.state,'PENDING');
    await p.getByText('Synthetic delegated correction proof',{exact:true}).waitFor();
    assert.equal((await current(delegated.id)).sheets_per_bundle,48);
     const approve=p.locator('#bundle-correction-records [data-bundle-correction="'+correction.id+'"][data-decision=APPROVED]');
     await approve.click();
     const [approved]=await Promise.all([
      p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1'+base(delegated)+'/'+correction.id+'/review'),
      p.locator('#operation-confirm-accept').click()
     ]);
     assert.equal(approved.status(),200,await approved.text());
     await p.locator('#bundle-correction-records').getByText('已通过',{exact:true}).waitFor();
     const after=await current(delegated.id);
     assert.equal(after.sheets_per_bundle,52);
     assert.equal(after.net_weight,delegated.net_weight);
     const roleActor=f.accounts.find(account=>account.role===role).id;
     const {rows:[record]}=await c.query('SELECT requester_id,reviewer_id FROM bundle_corrections WHERE id=$1',[correction.id]);
     assert.deepEqual(record,{requester_id:roleActor,reviewer_id:roleActor});
   }finally{await sales.context.close();}
  });
  await t.test('grant and revoke show the affected permissions and honor cancellation',async()=>{
   const {context,page}=await open('admin');
   try{
    await page.goto(origin+'/workbench/permissions');
    await page.locator('button[data-role="sales_operator"]').click();
    const gate=page.locator('tr[data-permission-module=gate]'),read=gate.locator('input[value="gate:read"]'),print=gate.locator('input[value="gate:print"]');
    assert.equal(await page.locator('input[value="printer:manage"]').count(),0);
    await read.click();
    await page.getByRole('heading',{name:'Disable Dependent Permissions'}).waitFor();
    assert.match(await page.locator('#operation-confirm').innerText(),/Confirm Physical Gate Exit/);
    await page.locator('#operation-confirm-cancel').click();assert(await read.isChecked());
    await read.click();await page.locator('#operation-confirm-accept').click();assert(!(await read.isChecked()));
    if(!await print.isVisible())await gate.locator('details').filter({has:page.locator('input[value="gate:print"]')}).locator('summary').click();
    await print.click();
    await page.getByRole('heading',{name:'Enable Required Permissions'}).waitFor();
    assert.match(await page.locator('#operation-confirm').innerText(),/View Vehicle Gate Exit and Permit History/);
    await page.locator('#operation-confirm-accept').click();assert(await read.isChecked()&&await print.isChecked());
   }finally{await context.close();}
  });
  await t.test('a pending BP hides current output and shows the revised weights after synchronization',async()=>{
   const {context,page}=await open('admin','zh-CN',1440);
   try{
    const id=crypto.randomUUID(),number='SYNTH-BP-RETURN';
    let synced=false;
    await page.route(url=>url.pathname==='/api/v1/customs/bp',route=>route.fulfill({json:{
     items:[],total:0,document_total:1,page:1,page_size:10,document_page:1,document_page_size:10,customer_options:[],
     documents:[{id,document_no:number,created_at:'2026-12-04T06:00:00Z',vehicle_count:1,revision:synced?2:1,
      source_pending:!synced,customer:'Synthetic customer',net_mt:synced?'2.0100':'1.9900',gross_mt:synced?'2.0125':'1.9925'}]
    }}));
    await page.route('**/api/v1/customs/bp/'+id+'/sync',route=>{
     assert.deepEqual(route.request().postDataJSON(),{revision:1});
     synced=true;
     return route.fulfill({json:{id,document_no:number,revision:2}});
    });
    await page.goto(origin+'/customs/bp?view=documents');
    const row=page.locator('#customs-bp-documents tbody tr').filter({hasText:number}).first();
    await row.getByText('待同步',{exact:true}).waitFor();
    assert.equal(await row.getByRole('link',{name:'下载 Excel'}).count(),0);
    assert.equal(await row.getByRole('link',{name:'预览 / 打印'}).count(),0);
    await row.getByRole('button',{name:'同步出库数据'}).click();
    await row.getByText('r2',{exact:true}).waitFor();
    await row.getByRole('cell',{name:'2.010 MT',exact:true}).waitFor();
    await row.getByRole('link',{name:'预览 / 打印'}).waitFor();
    assert.match(await row.getByRole('link',{name:'下载 Excel'}).getAttribute('href'),/revision=2/);
   }finally{await context.close();}
  });
  await t.test('vehicle gate exit shows a BP number above each lot on desktop and mobile',async()=>{
   for(const [language,width,label] of [['en',1440,'BP Number'],['zh-CN',390,'BP号']]){
    const {context,page}=await open('sales_operator',language,width);
    try{
     const rows=[{bp_number:'MUSONOI BP 269-2026-CU',state:'MISSING'},
      {bp_number:null,state:'MISSING'},{bp_number:null,state:'EXITED',historical_source_id:crypto.randomUUID(),shipping_date:'2026-12-01'}]
      .map((row,i)=>({order_id:crypto.randomUUID(),batch_number:'SYNTHETIC-LOT-'+(i+1),code:'ARCHIVE-'+i,
       truck_no:'SYNTH-TRUCK',customer_name:'Synthetic Buyer',approved_at:'2026-12-07T12:00:00Z',...row}));
     await page.route(url=>url.pathname==='/api/v1/gate-permits',route=>route.fulfill({json:{items:rows,counts:{MISSING:2,EXITED:1},total:3,page:1,page_size:30}}));
     await page.goto(origin+'/outbounds?view=departures');
     for(const row of rows){
      const line=page.locator('#gate-list [data-gate-order="'+row.order_id+'"] [data-gate-bp]');
      await line.getByText(label+' · '+(row.bp_number||'—'),{exact:true}).waitFor();
      assert.equal(await line.evaluate(node=>node.nextElementSibling.textContent),row.batch_number);
     }
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
    }finally{await context.close();}
   }
  });
  await t.test('vehicle arrivals offer a new plan after the rejected loading plan is closed',async()=>{
   const {context,page}=await open('logistics_manager','zh-CN',1440);
   try{
    const salesId=crypto.randomUUID(),arrivalId=crypto.randomUUID(),activePlan=crypto.randomUUID();
    const base={sales_plan_id:salesId,sales_plan_code:'SYNTH-SALES',customer_name:'Synthetic customer',shipment_month:'2026-12',
     arrived_at:'2026-12-04T06:00:00Z',capacity_tonnes:'31.0000',registration_phase:'CONFIRMED'};
    await page.route(url=>url.pathname==='/api/v1/loading-plans/arrivals',route=>route.fulfill({json:{
     items:[
      {...base,truck_no:'SYNTH-RELEASED',dispatch_vehicle_id:crypto.randomUUID(),arrival_id:arrivalId,
       registration_state:'WAITING_PLAN',arrival_state:'WAITING_PLAN',plan_document_id:null},
      {...base,truck_no:'SYNTH-PLANNED',dispatch_vehicle_id:crypto.randomUUID(),arrival_id:crypto.randomUUID(),
       registration_state:'PLANNED',arrival_state:'PLANNED',plan_document_id:activePlan}
     ],total:2,page:1,page_size:50,month_options:['2026-12'],state_counts:{WAITING_PLAN:1,PLANNED:1}
    }}));
    await page.goto(origin+'/loading-plans?tab=arrivals&shipment_month=');
    const released=page.locator('#cu-arrivals-table tbody tr').filter({hasText:'SYNTH-RELEASED'});
    await released.getByText('等待创建装车计划',{exact:true}).waitFor();
    const create=released.getByRole('link',{name:'创建装车计划',exact:true});
    assert.equal(await create.getAttribute('href'),'/loading-plans/new?sales_plan_id='+salesId+'&arrival_id='+arrivalId);
    assert.equal(await released.getByRole('link',{name:'查看装车计划'}).count(),0);
    const planned=page.locator('#cu-arrivals-table tbody tr').filter({hasText:'SYNTH-PLANNED'});
    assert.equal(await planned.getByRole('link',{name:'查看装车计划'}).getAttribute('href'),'/loading-plans/orders/'+activePlan);
   }finally{await context.close();}
  });
  await t.test('quota help stays readable and allocation columns keep their business order',async()=>{
   const permit=await api('admin','/export-permits',{contract_id:f.customers[cu].contract,applied_on:day,
    proforma_no:'SYNTH-QUOTA-DISPLAY',quantity:'7500'});
   const {context,page}=await open('admin','zh-CN',1440);
   try{
    await page.route('**/api/v1/export-permits/'+permit.id,async route=>{
     const response=await route.fetch();
     const result=await response.json();
     result.allocations=[{plan_no:'SYNTH-PLAN',bp_number:'123/2026/CU',batch_no:'SYNTH-LOT',
      invoice_no:'SYNTH-INVOICE',active_reserved_quantity:'0',reserved_quantity:'30.5',used_quantity:'0',state:'RELEASED'}];
     await route.fulfill({response,json:result});
    });
    await page.goto(origin+'/export-licenses/'+permit.id);
    const row=page.locator('#permit-allocations tbody tr');
    await row.waitFor();
    assert.deepEqual((await row.locator('td').allTextContents()).slice(0,5),['SYNTH-PLAN','123/2026/CU','SYNTH-LOT','SYNTH-INVOICE','0.0000']);
    const help=page.locator('.permit-quota .wms-help');
    await help.locator('summary').click();
    for(const width of [1440,1280,390]){
     await page.setViewportSize({width,height:900});
     const rect=await help.locator(':scope > span').boundingBox();
     assert(rect.width>=220&&rect.x>=0&&rect.x+rect.width<=width,JSON.stringify(rect));
     assert(rect.height<165,JSON.stringify(rect));
    }
   }finally{await context.close();}
  });
  await t.test('preparation plan customer options and overview allocatable license quota use the API values',async()=>{
   const {context,page}=await open('admin','zh-CN',1440);
   try{
    const customer=f.customers[cu].id;
    await page.goto(origin+'/preparation/work-plans');
    const select=page.locator('#preparation-plan-filter [name=customer_id]');
    await select.locator('option[value="'+customer+'"]').waitFor({state:'attached'});
    await select.selectOption(customer);
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/preparation-plans'&&
     new URL(r.url()).searchParams.get('customer_id')===customer);
    await page.locator('#preparation-plan-filter button[type=submit],#preparation-plan-filter button:not([type])').first().click();
    const filtered=await (await response).json();
    assert(filtered.items.length&&filtered.items.every(row=>row.customer_id===customer));
    assert.equal(await select.inputValue(),customer);
    await page.route(url=>url.pathname==='/api/v1/export-permits',route=>route.fulfill({json:{
     indicators:{active:1,expiring:0},units:[{unit:'MT',remaining:'7000',available:'6400'}]
    }}));
    await page.goto(origin+'/overview');
    const card=page.locator('.oa-permit-kpis .oa-kpi').filter({hasText:'许可证可分配额度'});
    await card.waitFor();
    assert.match(await card.locator('strong').innerText(),/^6,?400\.0000\s+吨$/);
   }finally{await context.close();}
  });
  await t.test('downloaded copper map separates leftover bundles from prepared lot counts and weights',async()=>{
   const {context,page}=await open('admin','zh-CN',1440);
   try{
    const lot={customer_id:'synthetic-client',customer_name:'Synthetic Client',batch_no:'SYNTH-LOT',prepared:true,active_preparation:true,bundle_count:1};
    await page.route('**/api/v1/stock-map/pdf-data*',async route=>{
     const response=await route.fetch(),result=await response.json();
     for(const location of result.locations)location.matched={...location.matched,bundle_count:0,customer_batch_groups:[]};
     for(const code of ['P1','P2','P3']){
      const cell=result.cells.find(item=>item.region_code===code);
      let location=result.locations.find(row=>row.region_code===code);
      if(!location){
       location={...result.locations[0],id:crypto.randomUUID(),map_usage:'FORMAL',region_code:code,cell_code:cell.code,code:cell.code};
       result.locations.push(location);
      }
      const weight=code==='P1'?'1.234440':'2.345640';
      const groups=[{...lot,net_weight:weight,known_net_weight:weight,unweighed_count:0}];
      if(code==='P3'){
       location.map_usage='LEFTOVER';
       const remainder={...lot,active_preparation:false,leftover:true,unweighed_count:0};
       groups.splice(0,1,
        {...remainder,net_weight:'1.507500',known_net_weight:'1.507500'},
        {...remainder,batch_no:'HISTORIC-LOT',net_weight:'1.547700',known_net_weight:'1.547700'},
        {...remainder,customer_id:'third',customer_name:'Third Client',bundle_count:4,batch_no:'HISTORIC-LOT-2',
         net_weight:'8.150000',known_net_weight:'8.150000'});
      }
      if(code==='P2')groups.push(
       {...lot,customer_id:'second',customer_name:'Second Client',batch_no:'SYNTH-LOT-2',bundle_count:2,
        net_weight:'0.469940',known_net_weight:'0.469940',unweighed_count:1},
       {...lot,customer_id:'waiting',customer_name:'Waiting Client',batch_no:'SYNTH-LOT-3',
        net_weight:null,known_net_weight:'0',unweighed_count:1},
       {...lot,prepared:false,active_preparation:false,batch_no:'PRODUCTION-ONLY',net_weight:'7.5',known_net_weight:'7.5',unweighed_count:0});
      location.matched={...location.matched,bundle_count:groups.reduce((sum,group)=>sum+group.bundle_count,0),
       customer_batch_groups:groups};
     }
     await route.fulfill({response,json:result});
    });
    await page.goto(origin+'/stock-map');
    const button=page.locator('#stock-map-pdf');
    await button.waitFor();
    await page.evaluate(()=>{
     const draw=MapPDF.drawSummary;
     MapPDF.drawSummary=function(ctx,summary,...rest){
      window.testLotSummary=summary;
      window.testLotText=[];
      const fill=ctx.fillText;
      ctx.fillText=function(text,...args){window.testLotText.push(text);return fill.call(this,text,...args);};
      try{return draw.call(this,ctx,summary,...rest);}finally{ctx.fillText=fill;}
     };
    });
    const download=page.waitForEvent('download');
    await button.click();
    const file=await download;
    const summary=await page.evaluate(()=>window.testLotSummary);
    assert.deepEqual(summary.clients,[['Second Client',1,'0.469940',1],['Synthetic Client',1,'3.580080',0],['Waiting Client',1,null,1]]);
    assert.equal(summary.total,3);
    assert.deepEqual(summary.preparedWeight,['4.050020',2]);
    assert.deepEqual(summary.leftovers,[['Synthetic Client',2,'3.055200',0],['Third Client',4,'8.150000',0]]);
    assert.equal(summary.leftoverCount,6);
    assert.deepEqual(summary.leftoverWeight,['11.205200',0]);
    assert.deepEqual(summary.grandWeight,['15.255220',2]);
    assert.equal(Object.fromEntries(summary.areas).P1,1);
    assert.equal(Object.fromEntries(summary.areas).P2,3);
    assert.equal(Object.fromEntries(summary.areas).P3,0);
    const text=await page.evaluate(()=>window.testLotText);
    for(const printed of ['净重（吨）','0.4699*','3.5801','—*','4.0500*','Synthetic Client · 剩余捆包',
     'Third Client · 剩余捆包','11.2052','备货与余包总净重（吨） · 15.2552*'])assert(text.includes(printed),printed);
    await file.saveAs(require('node:path').join(E.runtime,'v493-ui5-stock-map.pdf'));
    const bytes=require('node:fs').readFileSync(await file.path());
    assert(bytes.subarray(0,8).equals(Buffer.from('%PDF-1.4'))&&bytes.length>10000);
   }finally{await context.close();}
  });
  await t.test('authorized return to preparation opens the same lot for a weight correction',async()=>{
   const {context,page}=await open('site_supervisor','zh-CN',1440);
   try{
    const id=crypto.randomUUID(),path='/api/v1/v261/lots/'+id,bundleId=crypto.randomUUID(),reason='实物重称后更正毛重';
    const lotNo='SYNTH-RETURNED-WEIGHT',stillLoading=crypto.randomUUID();
    const reopenBodies=[];
    const mockLot=(target,reviewer=true)=>target.route('**'+path,route=>route.fulfill({json:{
     id,lot_no:lotNo,workflow_version:'2.6.1',
     workflow_state:reopenBodies.length?'RECTIFY':'PREPARED',
     reopen_mode:!reopenBodies.length&&reviewer?'RETURNED':null,
     reopen_blocker:!reopenBodies.length&&!reviewer?'REVIEW_PERMISSION':null,
     reopen_returned:!reopenBodies.length,version:reopenBodies.length?8:7,
     plan:{code:'SYNTH-PLAN',customer_name:'Synthetic customer'},planned:{code:'P1-01'},
     items:[{id:bundleId,bundle_no:'SYNTH-001',batch:'SYNTH',sample_required:true,sample_stage:'WEIGHED',final_weighed:true,
      gross_weight:'2.0450',net_weight:'2.0425',seal_valid:true,seal_no:'SYNTH-SEAL'}],
     history:[{action:'WEIGH',actor_name:'Archive work operator',occurred_at:'2026-12-07 14:00:00',before_data:{},
      after_data:{gross_weight:'2.0450',net_weight:'2.0425'}},{action:'SEAL_INVALIDATED',actor_name:'Archive work operator',
      occurred_at:'2026-12-07 14:00:00',before_data:{seal_valid:true},after_data:{seal_valid:false},note:'取样/复磅后须重新确认铅封'}],
     summary:{total:1,weighed:1,known_gross:'2.0450',known_net:'2.0425'},
     _approval:{kind:'lot',id,product:cu,workflows:[{kind:'lot',state:'PREPARED',rank:0,
      nodes:[{title:'备货审核',title_en:'Preparation Review',roles:[{code:'supervisor',name:'打印测试岗位',name_en:'Archive Workflow Role'}]}]}],
      history:{items:[{id:'review',at:'2026-12-07T14:00:00Z',title:['审核通过','Approved'],actor_name:'Archive Approver',
       role_name:'审批记录岗位',role_name_en:'Archive Recorded Role',result:['已通过','Approved']}],page:1,page_size:20,total:1}}
    }}));
    await mockLot(page);
    await page.route('**'+path+'/reopen',route=>{
     reopenBodies.push(route.request().postDataJSON());
     return route.fulfill({json:{workflow_state:'RECTIFY'}});
    });
    const accepted={id,lot_no:lotNo,workflow_state:'PREPARED',created_at:new Date().toISOString(),customer_name:'Synthetic customer',bundles:1,net_weight:'2.0425'};
    await page.route('**/api/v1/v34/lists/lots?*',route=>route.fulfill({json:{items:[accepted,{
     ...accepted,id:stillLoading,lot_no:'SYNTH-LOADING',workflow_state:'PARTIAL',outbound_bundles:0
    }],total:2,scope_total:2,page:1,page_size:50,state_counts:{PREPARED:1,PARTIAL:1},customer_options:[]}}));
    await page.goto(origin+'/preparation');
    await page.locator('#op-table [data-op-row="'+id+'"]').getByText('备货完成',{exact:true}).waitFor();
    await page.locator('#op-table [data-op-row="'+stillLoading+'"]').getByText('装车出库办理中',{exact:true}).waitFor();
    await page.goto(origin+'/preparation/'+id);
    await page.locator('#v262-history summary').click();
    await page.evaluate(()=>I18n.set('en'));
    const work=page.locator('#v262-history');
    await work.getByText('Seal Invalidated',{exact:true}).waitFor();
    assert.match(await work.locator('code').first().textContent(),/Recorded.*Gross Weight.*Net Weight/);
    assert.doesNotMatch(await work.textContent(),/\p{Script=Han}/u);
    await page.getByText('Archive Workflow Role',{exact:true}).waitFor();
    const sample=page.locator('#v261-detail-items .sample-highlight td').nth(2);
    await sample.locator('.sample-indicator').waitFor();
    const layout=await sample.evaluate(cell=>{
     const badge=cell.querySelector('.sample-indicator').getBoundingClientRect(),range=document.createRange();
     range.selectNode(cell.lastChild);
     const text=range.getBoundingClientRect();
     return {status:cell.lastChild.textContent,badgeBottom:badge.bottom,textTop:text.top,offset:Math.abs((badge.left+badge.right-text.left-text.right)/2)};
    });
    assert.match(layout.status,/Completed Weighing/);
    assert(layout.textTop>=layout.badgeBottom&&layout.offset<3,JSON.stringify(layout));
    await page.evaluate(()=>window.dispatchEvent(new Event('beforeprint')));
    const paper=page.locator('#wms-archive-print');
    assert.match(await paper.textContent(),/✓.*Preparation Review/);
    assert.match(await paper.textContent(),/Archive Recorded Role/);
    assert.doesNotMatch(await paper.textContent(),/Archive Workflow Role|Archive work operator|Operation and Release History/);
    assert((await page.pdf({preferCSSPageSize:true})).byteLength>10000);
    await page.evaluate(()=>I18n.set('zh-CN'));
    const action=page.locator('.p46-action-card').getByRole('button',{name:'重新备货（更正重量）'});
    assert.equal(await page.locator('.business-toolbar').filter({has:page.locator('#v261-filter')}).locator('#v261-reopen').count(),0);
    const worker=await open('logistics_field_operator','zh-CN',1440);
    try{
     await mockLot(worker.page,false);
     await worker.page.goto(origin+'/preparation/'+id);
     await worker.page.getByText('请由有备货审核权限的人员办理重新备货。',{exact:true}).waitFor();
     assert.equal(await worker.page.getByRole('button',{name:'重新备货（更正重量）'}).count(),0);
     await action.click();
     await page.locator('#operation-confirm-cancel').click();
     assert.equal(reopenBodies.length,0);
     await action.click();
     const dialog=page.locator('#operation-confirm');
     await dialog.getByLabel('更正原因（必填）').fill(reason);
     const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname===path+'/reopen'),
      dialog.locator('#operation-confirm-accept').click()
     ]);
     assert(response.ok());
     assert.deepEqual(reopenBodies,[{version:7,note:reason,all_weighed_and_stored:false}]);
     await action.waitFor({state:'detached'});
     await worker.page.reload();
     await worker.page.locator('[data-v261-gross="'+bundleId+'"]').waitFor();
     await worker.page.getByRole('button',{name:'提交备货审核'}).waitFor();
    }finally{await worker.context.close();}
   }finally{await context.close();}
  });
  await t.test('copper stock issue list and preview distinguish logistics review from final approval',async()=>{
   const roles=await api('admin','/security/roles');
   const role=roles.items.find(row=>row.code==='export_supervisor');
   await api('admin','/security/roles/'+role.code,{version:role.version,
    permissions:[...new Set([...role.permissions,'outbound:logistics-review'])]},200,'PUT');
   logins.delete(role.code);
   const {context,page}=await open(role.code,'zh-CN',1440);
   try{
    const reviewerId=f.accounts.find(account=>account.role==='logistics_manager').id;
    const row=(code,logistics_review_by)=>({
     id:crypto.randomUUID(),code,lot_no:code,workflow_state:'DEPARTED_PENDING',status:'LOADED',
     logistics_review_by,vehicle_no:'SYNTH-TRUCK',customer_name:'Synthetic customer',total_net_weight:'30.5125',version:1,
     packing_list_no:code+'-PL',bundle_count:15,created_at:'2026-12-03T08:00:00Z',items:[]
    });
    const logistics=row('QA-LOGISTICS-PENDING',null),production=row('QA-FINAL-PENDING',reviewerId);
    await page.route(url=>url.pathname==='/api/v1/outbound-workspace',route=>route.fulfill({json:{
     items:[logistics,production],total:2,page:1,page_size:50,state_counts:{DEPARTED_PENDING:2,OUTBOUND:1133},scope_total:1135,
     pending_loading_match_count:1
    }}));
    for(const load of [logistics,production]){
     await page.route('**/api/v1/loads/'+load.id,route=>route.fulfill({json:load}));
     await page.route('**/api/v1/v26/reviews/loads/'+load.id,route=>route.fulfill({json:{items:[]}}));
     await page.route('**/api/v1/outbound-workspace/orders/'+load.id+'/corrections',route=>route.fulfill({json:{items:[]}}));
    }
    await page.goto(origin+'/outbounds');
    const stats=page.locator('.op-stats-loading-match');
    await stats.getByText('待匹配装车计划数',{exact:true}).waitFor();
    assert.deepEqual(await stats.locator('strong').allTextContents(),['1','1135','0','2','1133']);
    assert.equal(await stats.locator('[data-pending-loading-matches]').evaluate(n=>getComputedStyle(n).borderRightWidth),'0px');
    assert.equal(await stats.evaluate(n=>new Set([...n.children].map(el=>Math.round(el.getBoundingClientRect().top))).size),1);
    const preview=page.locator('#op-preview');
    for(const [load,label,step] of [[logistics,'待物流经理审核','物流'],[production,'待出库终审','终审']]){
     const listed=page.locator('#op-table [data-op-row="'+load.id+'"]');
     await listed.locator('.op-badge').getByText(label,{exact:true}).waitFor();
     await listed.locator('[data-op-select]').click();
     await preview.locator('.op-preview-body .op-badge').getByText(label,{exact:true}).waitFor();
     await preview.locator('[aria-current=step] .op-flow-label').getByText(step,{exact:true}).waitFor();
     await preview.getByRole('link',{name:load===logistics?'办理物流审核':'单据详情',exact:true}).waitFor();
    }
    assert.equal(await page.locator('#op-filter option[value=DEPARTED_PENDING]').textContent(),'待出库审批');
    await page.evaluate(()=>OperationWorkspace.dispose());
    const fallback=page.locator('#ux11-outbound-table tbody tr');
    await fallback.filter({hasText:logistics.code}).getByRole('cell',{name:'待物流经理审核',exact:true}).waitFor();
    await fallback.filter({hasText:production.code}).getByRole('cell',{name:'待出库终审',exact:true}).waitFor();
    await page.goto(origin+'/outbounds/loads/'+logistics.id);
    await page.getByRole('button',{name:'物流审核通过',exact:true}).click();
    const confirmation=page.locator('#operation-confirm');
    await confirmation.getByText('确认物流审核通过',{exact:true}).waitFor();
    await confirmation.locator('#operation-confirm-cancel').click();
    await page.getByRole('button',{name:'物流审核退回',exact:true}).waitFor();
    await page.goto(origin+'/outbounds/loads/'+production.id);
    await page.locator('#business-title').waitFor();
    assert.equal(await page.locator('[data-v26-action="logistics-approve"],[data-v26-action="manager-approve"]').count(),0);
   }finally{await context.close();}
  });
  await t.test('loading plan statuses keep whole words and dispatch uses the available width',async()=>{
   const {context,page}=await open('admin','en',1440);
   try{
    const id=crypto.randomUUID();
    await page.route(url=>url.pathname==='/api/v1/v34/lists/loading',route=>route.fulfill({json:{
     items:[{id,entry_type:'DOCUMENT',state:'PENDING_OUTBOUND',status:'待正式出库',invoice_no:'UI-PLAN-1',
      packing_list_no:'UI-PLAN-1-PL',vehicle_no:'UI-TRUCK',created_at:'2026-12-09T12:00:00Z'}],
     total:1,page:1,page_size:25,scope_total:1,state_counts:{PENDING_OUTBOUND:1},customer_options:[]
    }}));
    await page.goto(origin+'/loading-plans/query');
    const status=page.locator('td[data-v34-state-cell] .v34-state').first();
    await status.waitFor();
    assert.equal(await status.evaluate(n=>getComputedStyle(n).whiteSpace),'nowrap');
    await page.setViewportSize({width:390,height:844});
    assert.deepEqual(await status.evaluate(n=>[getComputedStyle(n).wordBreak,getComputedStyle(n).overflowWrap]),['normal','normal']);
    await page.setViewportSize({width:1440,height:900});
    const sales=(await c.query('SELECT id FROM sales_plans ORDER BY created_at,id LIMIT 1')).rows[0];
    assert(sales);
    await page.goto(origin+'/sales-plans/'+sales.id+'/dispatch');
    const main=page.locator('.p46-dispatch .p46-main,.p46-composition .p46-grid.p46-full>.p46-main').first();
    await main.getByRole('heading',{name:'Dispatch Records'}).waitFor();
    assert.equal(await page.locator('#page-content .p46-aside:visible').count(),0);
    assert.equal(await main.evaluate(n=>Math.round(n.getBoundingClientRect().width)),
     await main.evaluate(n=>Math.round(n.parentElement.getBoundingClientRect().width)));
   }finally{await context.close();}
  });
  await t.test('stock issue browser sends the selected date and displays each correction approval stage',async()=>{
   const {context,page}=await open('admin','zh-CN',390);
   try{
    const id=crypto.randomUUID(),correction=crypto.randomUUID(),url='/outbounds/loads/'+id;
    const path='/api/v1/v26/loads/'+id,base=path+'/outbound-date-corrections',review=base+'/'+correction+'/review';
    const declared='2001-02-03',corrected='2040-12-31',reason='Synthetic stock issue date evidence',requests=[];
    let posted=false,stage=null;
    const states=['PENDING_LOGISTICS','PENDING_PRODUCTION','APPROVED'];
    const fulfill=(route,data)=>route.fulfill({json:data});
    await page.route('**/api/v1/loads/'+id,route=>fulfill(route,{id,code:'DATE-UI-TEST',
     customer_name:'Synthetic date customer',vehicle_no:'DATE-UI',items:[],version:1,
     status:posted?'DEPARTED':'LOADED',workflow_state:posted?'OUTBOUND':'READY'}));
    await page.route('**/api/v1/v26/reviews/loads/'+id,route=>fulfill(route,{items:[]}));
    await page.route('**/api/v1/outbound-workspace/orders/'+id+'/corrections',route=>fulfill(route,{items:[]}));
    await page.route('**'+path+'/depart',route=>{
     requests.push(route.request().postDataJSON());
     posted=true;
     return fulfill(route,{id});
    });
    await page.route('**'+base,route=>{
     if(route.request().method()==='POST'){
      requests.push(route.request().postDataJSON());
      stage=0;
      return fulfill(route,{id:correction});
     }
     return fulfill(route,{outbound_date:stage===2?corrected:declared,can_request:stage===null,
      items:stage===null?[]:[{id:correction,version:stage+1,state:states[stage],can_review:stage<2,
       original_date:declared,corrected_date:corrected,requester_name:'Synthetic operator',reason}]});
    });
    await page.route('**'+review,route=>{
     requests.push(route.request().postDataJSON());
     stage++;
     return fulfill(route,{id:correction});
    });
    await page.goto(origin+url+'?date_correction=1#outbound-date-correction-panel');
    const date=page.locator('#v26-departure-date');
    await date.fill(declared);
    assert.equal(await date.getAttribute('min'),null);
    assert.equal(await date.getAttribute('max'),null);
    await page.locator('[data-v26-action=depart]').click();
    const confirmation=page.locator('#operation-confirm');
    await confirmation.getByText(declared,{exact:true}).waitFor();
    const [departure]=await Promise.all([
     page.waitForResponse(r=>new URL(r.url()).pathname===path+'/depart'),
     confirmation.locator('#operation-confirm-accept').click()
    ]);
    assert.equal(departure.status(),200,await departure.text());
    await page.goto(origin+url+'?date_correction=1#outbound-date-correction-panel');
    const request=page.locator('#outbound-date-correction-request');
    await request.click().catch(async error=>{
     throw Error((await page.locator('#page-content').innerText()).slice(0,1400),{cause:error});
    });
    const form=page.locator('#outbound-date-correction-form');
    await form.locator('[name=outbound_date]').fill(corrected);
    await form.locator('[name=reason]').fill(reason);
    await form.locator('button[type=submit]').click();
    const panel=page.locator('#outbound-date-correction-panel');
    for(const title of ['待物流经理审批','待生产管理部经理审批']){
     await panel.getByText(title,{exact:true}).waitFor();
     await panel.locator('[data-decision=APPROVED]').click();
     await page.locator('#operation-confirm-accept').click();
    }
    await panel.getByText('已生效',{exact:true}).waitFor();
    assert.equal(await panel.locator('.business-toolbar span[data-no-i18n]').textContent(),corrected);
    assert.deepEqual(requests,[
     {version:1,note:'',actual_departure:true,outbound_date:declared},
     {expected_date:declared,outbound_date:corrected,reason},
     {version:1,decision:'APPROVED',note:''},{version:2,decision:'APPROVED',note:''}
    ]);
   }finally{await context.close();}
  });
  await t.test('posted stock issue transport form and both approval confirmations work in English',async()=>{
   const {context,page}=await open('admin','en',390);
   try{
    const id=crypto.randomUUID(),recordId=crypto.randomUUID(),path='/api/v1/v26/loads/'+id;
    const base=path+'/outbound-transport-corrections',before={vehicle_no:'ORIGINAL-TRUCK',trailer_one:'TRAILER',
     trailer_two:'',container_no:'OLD',driver_name:'Original Driver',passport_no:'OLD-ID'};
    const sent=[];let proposed=null,stage=0;
    const states=['PENDING_LOGISTICS','PENDING_PRODUCTION','APPROVED'];
    await page.route('**/api/v1/loads/'+id,route=>route.fulfill({json:{id,code:'TRANSPORT-UI-TEST',
     customer_name:'Synthetic Customer',vehicle_no:stage===2&&proposed?proposed.vehicle_no:before.vehicle_no,items:[],version:1,
     status:'DEPARTED',workflow_state:'OUTBOUND'}}));
    for(const url of ['/api/v1/v26/reviews/loads/'+id,'/api/v1/outbound-workspace/orders/'+id+'/corrections',path+'/outbound-date-corrections'])
     await page.route('**'+url,route=>route.fulfill({json:{items:[]}}));
    await page.route('**'+base,route=>{
     if(route.request().method()==='POST'){
      const payload=route.request().postDataJSON();
      sent.push(payload);proposed=payload.transport;
      return route.fulfill({json:{id:recordId,state:states[stage],version:1}});
     }
     return route.fulfill({json:{transport:stage===2?proposed:before,token:'browser-token',can_request:!proposed,
      items:proposed?[{id:recordId,version:stage+1,state:states[stage],can_review:stage<2,can_approve:true,
       requester_name:'Synthetic Operator',requested_at:'2026-01-01T12:00:00Z',reason:'Verify new details',
       original_transport:before,corrected_transport:proposed}]:[]}});
    });
    await page.route('**'+base+'/'+recordId+'/review',route=>{
     sent.push(route.request().postDataJSON());stage++;
     return route.fulfill({json:{id:recordId,state:states[stage],version:stage+1}});
    });
    await page.goto(origin+'/outbounds/loads/'+id);
    const panel=page.locator('#outbound-transport-correction-panel');
    await panel.getByRole('button',{name:'Request Vehicle and Driver Correction'}).click();
    const form=page.locator('#outbound-transport-correction-form');
    await form.getByLabel('Truck Plate').fill('CORRECTED-TRUCK');
    await form.getByLabel('Passport No.').fill('NEW-ID');
    await form.getByLabel('Correction Reason').fill('Verify new details');
    assert(await form.evaluate(node=>node.scrollWidth<=node.clientWidth+2));
    await form.getByRole('button',{name:'Submit Correction Request'}).click();
    for(const stage of ['Awaiting Logistics Manager Approval','Awaiting Production Manager Approval']){
     await panel.getByText(stage,{exact:false}).waitFor();
     await panel.getByRole('button',{name:'Approve',exact:true}).click();
     await page.locator('#operation-confirm').getByText('ORIGINAL-TRUCK → CORRECTED-TRUCK',{exact:true}).waitFor();
     await page.locator('#operation-confirm-accept').click();
    }
    await panel.getByText('Effective',{exact:false}).waitFor();
    assert.deepEqual(sent,[
     {token:'browser-token',transport:{...before,vehicle_no:'CORRECTED-TRUCK',passport_no:'NEW-ID'},reason:'Verify new details'},
     {version:1,decision:'APPROVED',note:''},{version:2,decision:'APPROVED',note:''}
    ]);
   }finally{await context.close();}
  });
 }finally{await browser?.close();await app?.close();await c.end();}
});
