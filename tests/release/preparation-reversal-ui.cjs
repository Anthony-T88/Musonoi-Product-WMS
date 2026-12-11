'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {chromium}=require('playwright'),E=require('./environment.cjs'),P=require('./preparation-fixture.cjs');
const {migrate}=require('../../scripts/production-db.cjs');
const copper='CU_CATHODE',cobalt='CO_HYDROXIDE';
const operator='logistics_field_operator',supervisor='site_supervisor',manager='logistics_manager';
const requestBody=version=>({version,reason:'Synthetic preparation error',observation:'Count and locations verified',verified:true});
const approval={decision:'APPROVED',note:'Verified complete batch in stock',verified:true};
const rejection={decision:'REJECTED',note:'Synthetic return for a fresh stock check'};
const planBase=product=>product===cobalt?'/cobalt/preparation-plans':'/preparation-plans';
const base=product=>product===cobalt?'/cobalt/preparations':'/v261/lots';

test('preparation plan reopening and whole-batch reversal',async t=>{
 const {client:c,name}=await E.database();let app,browser;
 try{
  await migrate(c,{apply:true,appPassword:process.env.WMS_TEST_APP_PASSWORD,environment:'test'});
  const f=await E.seed(c,name),port=4399,origin='http://127.0.0.1:'+port,sessions=new Map();
  app=await require('../../server/app.cjs').build({config:{...f.appCfg,port,origin,trustedProxyIps:'127.0.0.1'}});
  async function request(role,product,url,body,key=crypto.randomUUID()){
   const account=f.accounts.find(a=>a.role===role);
   if(!sessions.has(role)){
    const r=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},remoteAddress:'127.87.0.'+(f.accounts.indexOf(account)+1),
     payload:{username:account.username,password:account.password}});
    assert.equal(r.statusCode,200);
    sessions.set(role,{origin,cookie:r.cookies.map(x=>x.name+'='+x.value).join('; '),'x-csrf-token':r.json().csrfToken});
   }
   return app.inject({method:body?'POST':'GET',url:'/api/v1'+url,headers:{...sessions.get(role),'x-product-code':product,'idempotency-key':key},payload:body});
  }
  async function api(role,product,url,body,expected=200){
   const r=await request(role,product,url,body);
   assert.equal(r.statusCode,expected,url+' '+r.body.slice(0,500));
   return r.json();
  }
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const receipt=await api('production_operator',copper,'/receipts',{project_id:f.project,lines:[1,2,3,4].map(n=>({
   ...E.receiptBundle(day,'00'+n),sheets_per_bundle:48,inbound_at:new Date().toISOString()
  }))});
  const submit=await api('production_operator',copper,'/receipts/'+receipt.id+'/submit',{version:receipt.version});
  await api('production_manager',copper,'/receipts/'+receipt.id+'/confirm',{version:submit.version});
  const {rows:bundles}=await c.query('SELECT * FROM bundles WHERE receipt_id=$1 ORDER BY bundle_no',[receipt.id]);
  await c.query("UPDATE stock_map_source SET status='VERIFIED',source_sha256=$1,source_name='Synthetic geometry',notes='Synthetic test'",[crypto.createHash('sha256').update('REVERSAL GEOMETRY').digest('hex')]);
  await c.query("UPDATE stock_map_cells SET x=0,y=0,width=100,height=100 WHERE code='P1-01'");
  const slot=await api('admin',copper,'/masters/locations',{project_id:f.project,warehouse_id:f.warehouse,code:'P1-01',active:true});
  await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code='P1-01' WHERE id=$1",[slot.id]);
  const fixtures={};
  for(const product of [copper,cobalt]){
   const co=product===cobalt,sale=await P.salesPlan(api,f,product),plan=await P.approved(api,product,sale,P.batch(product,921));
   const payload=co?{total_bags:2}:{planned_location_id:slot.id,items:bundles.slice(0,2).map(b=>({bundle_id:b.id,sample_required:false}))};
   fixtures[product]={sale,plan,payload};
   await t.test(product+' cancels only work; same approved plan is directly executable with original batch',async()=>{
    const first=await api(operator,product,base(product),{...payload,preparation_plan_id:plan.id,preparation_plan_version:plan.version});
    const path=planBase(product)+'/'+plan.id,creator='export_supervisor';
    const claimed=await api(manager,product,path),month=claimed.shipment_month==='2099-01'?'2099-02':'2099-01';
    const progress=planBase(product)+'/progress?month='+claimed.shipment_month;
    const unweighed=(await api(creator,product,progress)).items.find(row=>row.customer_id===f.customers[product].id);
    assert.equal(unweighed.valid,1);assert.equal(unweighed.complete,0);assert.equal(unweighed.awaiting,1);
    assert.equal(Number(unweighed.planned),30);assert.equal(Number(unweighed.maximum),co?30:31.5);
    assert.equal(Number(unweighed.available),co?30:31.5);
    const scoped=await api('customer_admin',product,progress);
    assert.equal(scoped.items.length,co?0:1);
    const target=await P.salesPlan(api,f,product,month);
    const input={version:claimed.version,month,reason:'Synthetic preparation schedule change'};
    assert.equal((await api(creator,product,path)).actions.request_month,true);
    await api(operator,product,path+'/month-change/request',input,403);
    const submitted=await api(creator,product,path+'/month-change/request',input);
    assert.equal(submitted.shipment_month,claimed.shipment_month);
    const {id:request_id}=submitted.monthChanges.find(change=>change.state==='PENDING');
    await api(creator,product,path+'/month-change/request',input,409);
    await api(creator,product,path+'/month-change/approve',{request_id},403);
    const changed=await api(manager,product,path+'/month-change/approve',{request_id});
    assert.equal(changed.shipment_month,month);
    assert.equal(changed.sales_shipment_month,month);
    assert.equal(changed.sales_plan_id,target);
    assert.equal(changed.allocation_id||changed.co_preparation_id,first.id);
    const filtered=await api(creator,product,planBase(product)+'?shipment_month='+month);
    assert(filtered.items.some(row=>row.id===plan.id));
    assert.equal(claimed.actions.cancel,false);
    await api(manager,product,path+'/cancel',{version:changed.version,reason:'Already started'},409);
    let cancelled;
    if(co){
     const started=await api(operator,product,base(product)+'/'+first.id+'/submit',{version:first.version});
     cancelled=await api(operator,product,base(product)+'/'+first.id+'/withdraw',{version:started.version,reason:'Synthetic cancellation before receipt'});
    }else cancelled=await api(operator,product,'/v262/lots/'+first.id+'/revoke',{
     version:(await api(operator,product,base(product)+'/'+first.id)).version,reason:'Synthetic cancellation before final approval',work_stopped:true,physical_state_verified:true
    });
    assert.equal(co?cancelled.status:cancelled.workflow_state,co?'WITHDRAWN':'CANCELLED');
    const r=await api(operator,product,planBase(product)+'?executable=1&search='+plan.batch_no);
    assert.deepEqual(r.items.map(x=>x.id),[plan.id]);
    const reopened=r.items[0];
    const detail=await api(operator,product,planBase(product)+'/'+reopened.id);
    assert.equal(detail.state,'APPROVED');
    assert(detail.events.some(e=>e.action==='WORK_CANCEL'&&(e.allocation_id||e.co_preparation_id)===first.id));
    assert.equal(detail.events.filter(e=>e.action==='APPROVE').length,1);
    await api(operator,product,base(product),{...payload,preparation_plan_id:plan.id,preparation_plan_version:plan.version},409);
    const candidates=await Promise.all([1,2].map(()=>request(operator,product,base(product),{...payload,preparation_plan_id:plan.id,preparation_plan_version:reopened.version})));
    assert.deepEqual(candidates.map(r=>r.statusCode).sort(),[200,409],candidates.map(r=>r.body).join(' '));
    const second=candidates.find(r=>r.statusCode===200).json();
    assert.notEqual(first.id,second.id);
    assert.equal(co?second.preparation_batch_no:second.lot_no,plan.batch_no);
    fixtures[product].work=second;
   });
  }

  for(const product of [copper,cobalt])await t.test(product+' final reversal enforces authors, verifies stock and preserves physical inventory',async()=>{
   const co=product===cobalt,{plan,work}=fixtures[product],url=base(product)+'/'+work.id,path=url+'/reversal';
   assert(work?.id,'Reopened work is required');
   if(co){
    await api(operator,product,url+'/submit',{version:work.version});
    let current=await api(operator,product,url+'/work');
    await api(operator,product,url+'/work/save',{batch_version:current.work.version,bags:current.bags.map((b,i)=>({
     bag_id:b.bag_id,version:b.version,actual_gross_kg:'650',seal_no:'REVERSAL-CO-'+i,sampled:true
    }))});
    current=await api(operator,product,url+'/work');
    const layout=await api(supervisor,product,'/cobalt/stock/layout'),location=layout.locations.find(x=>x.id===f.location);
    const placement={preparation_id:work.id,batch_version:current.work.version,selection:'ALL',target_location_id:location.id,target_version:location.version,source:'PREPARATION'};
    const preview=await api(supervisor,product,'/cobalt/stock/place-preview',placement);
    await api(supervisor,product,'/cobalt/stock/place',{...placement,preview_hash:preview.preview_hash});
    await api(operator,product,url+'/work/submit',{batch_version:current.work.version});
    current=await api(supervisor,product,url+'/work');
    await api(supervisor,product,url+'/work/approve',{batch_version:current.work.version});
    const detail=await api('production_manager',product,url);
    await api('production_manager',product,url+'/production-approve',{version:detail.version});
   }else{
    const detail=await api(operator,product,url),weighed=(await api(operator,product,'/v262/lots/'+work.id+'/weigh',{version:work.version,
     items:detail.items.map((b,i)=>({bundle_id:b.id,item_version:b.item_version,gross_weight:'2.1000',seal_no:'REVERSAL-CU-'+i}))})).lot;
    const submitted=await api(operator,product,url+'/submit',{version:weighed.version});
    await api(supervisor,product,url+'/approve',{version:submitted.version,all_weighed_and_stored:true});
   }
   const snapshot=async()=>co?(await c.query(`SELECT i.bag_id,i.received_by,i.received_at,x.actual_gross_kg,x.seal_no,p.location_id
      FROM co_inventory i JOIN co_bag_work x USING(bag_id) JOIN co_positions p USING(bag_id)
      WHERE i.preparation_id=$1 ORDER BY i.bag_id`,[work.id])).rows:(await c.query(`SELECT b.* FROM bundles b JOIN allocation_items i ON i.bundle_id=b.id
      WHERE i.allocation_id=$1 ORDER BY b.id`,[work.id])).rows;
   const original=await snapshot();
   assert.equal(original.length,2);
   const summary=(await api('export_supervisor',product,planBase(product)+'/progress?month='+P.localMonth())).items.find(row=>row.customer_id===f.customers[product].id);
   const prepared=(await api('export_supervisor',product,planBase(product)+'/progress?month=2099-01')).items.find(row=>row.customer_id===f.customers[product].id);
   assert.equal(prepared.complete,1);assert.equal(summary.awaiting,0);
   assert.equal(Number(prepared.assigned),co?1.294:4.195);
   assert.equal(Number(prepared.available),co?28.706:27.305);
   const facts=await api(supervisor,product,path);
   assert(facts.can_request,JSON.stringify(facts));
   await api(operator,product,path,requestBody(facts.version),403);
   await api('export_supervisor',product,path,requestBody(facts.version),403);
   await api(supervisor,product,path,{...requestBody(facts.version),verified:false},400);
   const replay=crypto.randomUUID(),first=(await request(supervisor,product,path,requestBody(facts.version),replay));
   assert.equal(first.statusCode,200,first.body);
   const result=first.json(),review=path+'/'+result.reversal_id+'/review';
   assert.deepEqual((await request(supervisor,product,path,requestBody(facts.version),replay)).json(),result);
   await api(supervisor,product,path,requestBody(facts.version),409);
   const temporaryGrant=await c.query("INSERT INTO role_permissions VALUES('site_supervisor','lot:reverse-review') ON CONFLICT DO NOTHING");
   sessions.delete(supervisor);
   try{
    assert.equal((await api(supervisor,product,path)).can_review,false);
    await api(supervisor,product,review,approval,403);
   }finally{
    if(temporaryGrant.rowCount)await c.query("DELETE FROM role_permissions WHERE role_code='site_supervisor' AND permission_code='lot:reverse-review'");
    sessions.delete(supervisor);
   }
   await api(manager,product,review,rejection);
   assert.deepEqual(await snapshot(),original);
   const requester=co?'admin':supervisor;
   const ready=await api(requester,product,path);
   const submitted=await api(requester,product,path,requestBody(ready.version));
   fixtures[product].reversal={id:submitted.reversal_id,workId:work.id,url,planId:plan.id,original,snapshot};
  });

  await app.listen({host:'127.0.0.1',port});
  browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
  await t.test('reviewers can cancel unstarted copper and cobalt plans and recreate the same lot number',async()=>{
   const creator='export_supervisor',account=f.accounts.find(a=>a.role===manager);
   for(const [product,{sale}] of Object.entries(fixtures)){
    const batchNo=P.batch(product,928),old=await P.approved(api,product,sale,batchNo);
    const collection=planBase(product),path=collection+'/'+old.id,operation=path+'/cancel';
    const input={version:old.version,reason:'Incorrect shipment assignment'};
    const values={sales_plan_id:sale,shipment_month:P.localMonth(),batch_no:batchNo};
    assert.equal((await api(creator,product,path)).actions.cancel,false);
    await api(creator,product,operation,input,409);
    await api(manager,product,operation,{version:old.version},400);
    assert.equal((await api(creator,product,collection+'/batch/preview',{items:[values]})).items[0].status,409);
    if(product===copper){
     const applicant=f.accounts.find(a=>a.role===creator);
     const requestContext=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
     try{
      assert.equal((await requestContext.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:applicant.username,password:applicant.password}})).status(),200);
      const page=await requestContext.newPage();
      await page.addLocatorHandler(page.locator('#task-notice[open] [data-task-dismiss]'),button=>button.click());
      await page.goto(origin+'/preparation/work-plans');
      const progress=page.locator('#preparation-progress');
      await progress.locator('table tbody tr').first().waitFor();
      assert.equal(await progress.locator('thead th').count(),7);
      const pendingQuota=progress.locator('tbody tr td:last-child').filter({hasText:/待核算|Awaiting calculation/}).first();
      assert.match(await pendingQuota.locator('strong').innerText(),/\d+\.\d{4}/);
      assert.match(await pendingQuota.innerText(),/暂估|Estimate/);
      assert.doesNotMatch(await progress.locator('thead').innerText(),/取样|Sampling/);
      const selected=await progress.getAttribute('data-month'),months=progress.locator('[data-progress-month]');
      const labels=await months.allTextContents(),period=progress.locator('h2 time');
      assert.equal(await period.getAttribute('datetime'),selected);
      assert.equal(await period.innerText(),labels.at(-1));
      await months.first().click();
      assert.equal(await period.getAttribute('datetime'),await months.first().getAttribute('data-progress-month'));
      assert.equal(await period.innerText(),labels[0]);
      assert.notEqual(await progress.getAttribute('data-month'),selected);
      await progress.locator('.preparation-progress-message').filter({hasText:/暂无计划|No sales plans/}).waitFor();
      assert.deepEqual(await months.allTextContents(),labels);
      assert.equal(await progress.locator('thead th').count(),7);
      assert.equal(await months.first().getAttribute('aria-pressed'),'true');
      const emptyMonth=await period.getAttribute('datetime');
      let refreshes=0;
      const countRefresh=request=>{if(/\/api\/v1\/preparation-plans(?:\/progress)?$/.test(new URL(request.url()).pathname))refreshes++;};
      page.on('request',countRefresh);
      await page.locator('#preparation-plan-filter input[name=batch_no]').fill('unsaved filter');
      for(const [language,heading] of [['en','Monthly Preparation Progress by Customer'],['fr','Avancement mensuel de la préparation par client'],['zh-CN','客户月度备货进度']]){
       await page.evaluate(language=>I18n.change(language),language);
       await progress.getByRole('heading',{name:new RegExp(heading)}).waitFor();
       assert.equal(await period.getAttribute('datetime'),emptyMonth);
       assert.equal(await months.first().getAttribute('aria-pressed'),'true');
       assert.equal(await progress.locator('[aria-busy=true]').count(),0);
       if(language==='fr'){
        const label=await page.evaluate(()=>{
         const fragment='提交装车审核',had=I18n.protected.has(fragment);
         I18n.protected.add(fragment);
         try{return I18n.translate('保存并提交装车审核',true);}
         finally{if(!had)I18n.protected.delete(fragment);}
        });
        assert.equal(label,'Enregistrer et soumettre le chargement à validation');
       }
       assert.equal(await page.locator('#preparation-plan-filter input[name=batch_no]').inputValue(),'unsaved filter');
      }
      page.off('request',countRefresh);
      assert.equal(refreshes,0);
      await months.last().click();
      await progress.locator('tbody th').first().waitFor();
      assert.equal(await period.getAttribute('datetime'),selected);
      assert.equal(await period.innerText(),labels.at(-1));
      await page.goto(origin+'/preparation/work-plans/'+old.id);
      await page.locator('[data-plan-action=request-month]').click();
      const form=page.locator('#preparation-month-form');
      await form.locator('[name=month]').fill('2099-04');
      await form.locator('[name=reason]').fill('Move the preparation reporting month');
      await P.salesPlan(api,f,product,'2099-04');
      const posted=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/month-change/request'));
      await form.locator('button').click();
      assert.equal((await posted).status(),200);
      await page.locator('#preparation-month-changes tbody').getByText('2099-04',{exact:false}).waitFor();
     }finally{await requestContext.close();sessions.delete(creator);}
     const pending=await api(manager,product,path),change=pending.monthChanges.find(row=>row.state==='PENDING');
     assert.equal(pending.shipment_month,old.shipment_month);
     await api(manager,product,path+'/month-change/reject',{request_id:change.id,reason:'Keep the original schedule'});
     const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
     try{
      assert.equal((await context.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:account.username,password:account.password}})).status(),200);
      const page=await context.newPage();
      await page.addLocatorHandler(page.locator('#task-notice[open] [data-task-dismiss]'),button=>button.click());
      await page.goto(origin+'/preparation/work-plans/'+old.id);
      const button=page.locator('[data-plan-action=cancel]');
      await button.click();
      const confirmation=page.locator('#operation-confirm');
      await confirmation.locator('textarea').fill(input.reason);
      const posted=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(operation));
      await confirmation.locator('#operation-confirm-accept').click();
      assert.equal((await posted).status(),200);
      await page.locator('.wms-identity .status-pill').filter({hasText:/已取消|Cancelled/}).waitFor();
      assert.equal(await button.count(),0);
      await page.locator('.preparation-plan-approval-slot tbody tr').filter({hasText:input.reason}).waitFor();
     }finally{await context.close();sessions.delete(manager);}
    }else{
     const key=crypto.randomUUID(),first=await request(manager,product,operation,input,key);
     assert.equal(first.statusCode,200,first.body);
     assert.deepEqual((await request(manager,product,operation,input,key)).json(),first.json());
     const status=collection+'/operations/status?'+new URLSearchParams({path:operation,key,method:'POST'});
     assert.equal((await api(manager,product,status)).committed,true);
    }
    const cancelled=await api(manager,product,path);
    assert.equal(cancelled.state,'CANCELLED');
    assert(cancelled.events.some(e=>e.action==='CANCEL'&&e.reason===input.reason));
    assert(cancelled.events.some(e=>e.action==='APPROVE'));
    await api(manager,product,operation,input,409);
    assert.deepEqual((await api(creator,product,collection+'/occupied?search='+batchNo)).items,[]);
    assert.deepEqual((await api(creator,product,collection+'/batch/preview',{items:[values]})).items,[{index:0,error:null}]);
    const {items:[replacement]}=await api(creator,product,collection+'/batch',{items:[values]});
    assert.notEqual(replacement.id,old.id);
    assert.equal(replacement.batch_no,batchNo);
    await api(creator,product,collection,values,409);
   }
  });
  await t.test('a previously approved copper lot can reselect after authorized correction and rejection',async()=>{
   const planned=await api('admin',copper,'/masters/locations',{project_id:f.project,warehouse_id:f.warehouse,code:'P1-02',active:true});
   await c.query("UPDATE stock_map_cells SET x=100,y=0,width=100,height=100 WHERE code='P1-02'");
   await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code='P1-02' WHERE id=$1",[planned.id]);
   const {rows:[vacantCell]}=await c.query("SELECT code FROM stock_map_cells WHERE region_code='P1' AND code NOT IN('P1-01','P1-02') ORDER BY code LIMIT 1");
   assert(vacantCell,'A separate formal location is required for reselection');
   const vacant=await api('admin',copper,'/masters/locations',{project_id:f.project,warehouse_id:f.warehouse,code:vacantCell.code,active:true});
   await c.query('UPDATE stock_map_cells SET x=200,y=0,width=100,height=100 WHERE code=$1',[vacantCell.code]);
   await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code=$1 WHERE id=$2",[vacantCell.code,vacant.id]);
   const plan=await P.approved(api,copper,fixtures[copper].sale,P.batch(copper,923));
   const create={preparation_plan_id:plan.id,preparation_plan_version:plan.version,planned_location_id:planned.id};
   const [wrong,right]=bundles.slice(2);
   const work=await api(operator,copper,base(copper),{...create,items:[{bundle_id:wrong.id,sample_required:false}]});
   const lotPath=id=>base(copper)+'/'+id;
   const weighAndSubmit=async(id,seal)=>{
    const d=await api(operator,copper,lotPath(id));
    const saved=await api(operator,copper,'/v262/lots/'+id+'/weigh',{version:d.version,
     items:d.items.map(b=>({bundle_id:b.id,item_version:b.item_version,gross_weight:'2.1000',seal_no:seal}))});
    return api(operator,copper,lotPath(id)+'/submit',{version:saved.lot.version});
   };
   const queued=await weighAndSubmit(work.id,'RESELECT-OLD-SEAL');
   const approved=await api(supervisor,copper,lotPath(work.id)+'/approve',{version:queued.version,all_weighed_and_stored:true});
   assert.equal(approved.workflow_state,'PREPARED');
   const revokeBody=version=>({version,reason:'Synthetic wrong bundle correction',work_stopped:true,
    physical_state_verified:true,observation:'Checked original bundle at its actual location'});
   const revokePath='/v262/lots/'+work.id+'/revoke';
   await api(operator,copper,revokePath,revokeBody(approved.version),409);
   const reversalPath=lotPath(work.id)+'/reversal';
   assert.equal((await api(supervisor,copper,reversalPath)).can_request,true);
   const requester=f.accounts.find(a=>a.role===supervisor);
   const requesterContext=await browser.newContext({serviceWorkers:'block'});
   try{
    const login=await requesterContext.request.post(origin+'/api/v1/auth/login',{headers:{origin},
     data:{username:requester.username,password:requester.password,language:'zh-CN'}});
    assert(login.ok());
    const page=await requesterContext.newPage();
    await page.addLocatorHandler(page.locator('#task-notice[open] [data-task-dismiss]'),button=>button.click());
    await page.goto(origin+'/preparation/'+work.id);
    const section=page.locator('#preparation-reversal');
    await section.getByRole('button',{name:'申请整批撤销备货',exact:true}).waitFor();
    const language=page.locator('.top-actions select[data-language]');
    await language.selectOption('en');
    await section.getByRole('heading',{name:'Whole-Batch Preparation Reversal',exact:true}).waitFor();
    const reopenButton=page.getByRole('button',{name:'Reopen Preparation (Correct Weight)',exact:true});
    await reopenButton.waitFor();
    const [reopenBox,currentBox,reversalBox,reversalTitle]=await Promise.all([
     reopenButton.boundingBox(),page.locator('.preparation-reopen-card').boundingBox(),
     section.getByRole('button',{name:'Request Whole-Batch Reversal',exact:true}).boundingBox(),section.locator('h2').boundingBox()
    ]);
    assert(reopenBox&&currentBox&&reopenBox.width<currentBox.width/2, JSON.stringify({reopenBox,currentBox,style:await reopenButton.evaluate(n=>({root:n.closest('.p46-root')?.className, card:n.closest('.p46-action-card')?.className, parent:n.parentElement.className,width:getComputedStyle(n).width,flex:getComputedStyle(n).flex}))}));
    assert(reversalBox&&reversalTitle&&reversalBox.x>reversalTitle.x+reversalTitle.width);
    await section.getByRole('button',{name:'Request Whole-Batch Reversal',exact:true}).click();
    const form=page.locator('#preparation-reversal-form');
    await form.getByLabel('Reason for Reversal').waitFor();
    await form.getByLabel('Physical Stock, Quantity and Location Check').waitFor();
    assert.doesNotMatch(await form.innerText(),/\p{Script=Han}/u);
    await form.getByRole('button',{name:'Cancel',exact:true}).click();
    await language.selectOption('zh-CN');
    await section.getByRole('button',{name:'申请整批撤销备货',exact:true}).waitFor();
   }finally{await requesterContext.close();sessions.delete(supervisor);}
   const pendingReversal=await api(supervisor,copper,reversalPath,requestBody(approved.version));
   await api(supervisor,copper,lotPath(work.id)+'/reopen',{version:approved.version,note:'Correct the selected bundle'},409);
   await api(manager,copper,reversalPath+'/'+pendingReversal.reversal_id+'/review',rejection);
   const reopened=await api(supervisor,copper,lotPath(work.id)+'/reopen',{version:approved.version,note:'Correct the selected bundle'});
   assert.equal(reopened.workflow_state,'RECTIFY');
   const resubmitted=await api(operator,copper,lotPath(work.id)+'/submit',{version:reopened.version});
   const rejected=await api(supervisor,copper,lotPath(work.id)+'/reject',{version:resubmitted.version,note:'Wrong bundle selected'});
   assert.equal(rejected.workflow_state,'RECTIFY');
   const returnedFacts=(await api(operator,copper,lotPath(work.id))).preapproval;
   assert.equal(returnedFacts.was_approved,true);
   assert.equal(returnedFacts.has_active_approval,false);
   assert.equal(returnedFacts.can_reselect,true,JSON.stringify(returnedFacts));
   const reviewer=(await api(supervisor,copper,lotPath(work.id))).preapproval;
   assert.equal(reviewer.can_revoke,true);
   assert.equal(reviewer.can_reselect,false);
   const positions=async()=> (await c.query('SELECT id,location_id,physical_status FROM bundles WHERE id=ANY($1::uuid[]) ORDER BY id',[[wrong.id,right.id]])).rows;
   const before=await positions();
   assert.equal(before.find(bundle=>bundle.id===wrong.id).location_id,planned.id);
   const auth=f.accounts.find(a=>a.role===operator),context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
   let replacement;
   try{
    const login=await context.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:auth.username,password:auth.password,language:'zh-CN'}});
    assert(login.ok());
    const page=await context.newPage();
    await page.addLocatorHandler(page.locator('#task-notice[open] [data-task-dismiss]'),button=>button.click());
    await page.goto(origin+'/preparation/'+work.id);
    await page.locator('#lot-revoke').waitFor();
    const language=page.locator('.top-actions select[data-language]');
    assert.equal(await language.getAttribute('aria-label'),'语言/Language');
    assert.deepEqual(await language.locator('option').allTextContents(),['中文','English','Français']);
    await language.selectOption('en');
    const englishReselect=page.getByRole('button',{name:'Reselect Bundles',exact:true});
    await englishReselect.waitFor();
    await page.getByRole('button',{name:'Cancel Preparation',exact:true}).waitFor();
    await englishReselect.click();
    const dialog=page.locator('#lot-preapproval-dialog');
    await dialog.getByRole('heading',{name:'Cancel Preparation and Reselect Bundles',exact:true}).waitFor();
    await dialog.getByRole('button',{name:'Cancel and Reselect',exact:true}).waitFor();
    assert.doesNotMatch(await dialog.innerText(),/\p{Script=Han}/u);
    await dialog.locator('#lot-preapproval-back').click();
    await language.selectOption('zh-CN');
    assert.deepEqual(await language.locator('option').allTextContents(),['中文','English','Français']);
    const reselect=page.getByRole('button',{name:'重选捆包',exact:true});
    await reselect.waitFor();
    for(const width of [1280,390,1440]){
     await page.setViewportSize({width,height:900});
     assert(await reselect.isVisible());
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
    }
    await reselect.click();
    await dialog.getByRole('button',{name:'返回',exact:true}).click();
    assert.equal((await c.query('SELECT workflow_state FROM allocations WHERE id=$1',[work.id])).rows[0].workflow_state,'RECTIFY');
    await reselect.click();
    await dialog.locator('[name=reason]').fill('Synthetic wrong bundle correction');
    await dialog.locator('[name=work_stopped]').check();
    await dialog.locator('[name=physical_state_verified]').check();
    assert(await dialog.locator('[name=observation]').evaluate(input=>input.required));
    await dialog.locator('[name=observation]').fill('Checked original bundle at its actual location');
    const cancelled=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/v262/lots/'+work.id+'/revoke'));
    await dialog.getByRole('button',{name:'确认撤销并重选',exact:true}).click();
    const changed=await cancelled;
    assert.equal(changed.status(),200,await changed.text());
    assert.equal((await changed.json()).reopened_preparation_plan_id,plan.id);
    await page.waitForURL(url=>url.pathname==='/preparation/new'&&url.searchParams.get('preparation_plan')===plan.id);
    assert.equal(await page.locator('#v261-lot-no').inputValue(),plan.batch_no);
    await page.locator('[data-v261-pick="'+right.id+'"]').check();
    assert.equal(await page.locator('[data-v261-pick="'+wrong.id+'"]').isChecked(),false);
    const location=page.locator('#v261-planned');
    assert(await location.locator('option[value="'+planned.id+'"]').evaluate(option=>option.disabled));
    await location.selectOption(vacant.id);
    const created=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/v261/lots'));
    await page.locator('#v261-create-submit').click();
    const response=await created;
    assert.equal(response.status(),200,await response.text());
    replacement=await response.json();
    assert.notEqual(replacement.id,work.id);
    assert.equal(replacement.lot_no,work.lot_no);
   }finally{await context.close();sessions.delete(operator);}
   assert.deepEqual(await positions(),before);
   const archived=await api(operator,copper,lotPath(work.id));
   assert.equal(archived.workflow_state,'CANCELLED');
   assert(archived.history.some(item=>item.action==='APPROVE'));
   assert(archived.history.some(item=>item.action==='REOPEN'&&item.note==='Correct the selected bundle'));
   assert(archived.history.some(item=>item.action==='REJECT'&&item.note==='Wrong bundle selected'));
   assert(archived.history.some(item=>item.action==='REVOKE'));
   assert(archived.items.every(item=>item.released_at));
   assert.deepEqual((await api(operator,copper,lotPath(replacement.id))).items.map(item=>item.id),[right.id]);
   const retry=await weighAndSubmit(replacement.id,'RESELECT-NEW-SEAL');
   assert.equal(retry.workflow_state,'PENDING');
   const returned=await api(supervisor,copper,lotPath(replacement.id)+'/reject',{version:retry.version,note:'Synthetic cancellation path'});
   await api(supervisor,copper,'/v262/lots/'+replacement.id+'/revoke',{version:returned.version,reason:'Verified stop',
    observation:'Stock and locations checked',work_stopped:true,physical_state_verified:true});
   assert.equal((await api(operator,copper,lotPath(replacement.id))).preapproval.reopened_preparation_plan_id,plan.id);
  });
  await t.test('manager approves the copper reversal and administrator approves their own cobalt reversal',async()=>{
   for(const [i,product] of [copper,cobalt].entries()){
    const role=i?'admin':manager,a=f.accounts.find(x=>x.role===role);
    const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
    try{
     assert.equal((await context.request.post(origin+'/api/v1/auth/login',{headers:{origin},data:{username:a.username,password:a.password}})).status(),200);
     const page=await context.newPage();
     await page.addLocatorHandler(page.locator('#task-notice[open] [data-task-dismiss]'),button=>button.click());
     await page.goto(origin+'/overview');
     await page.waitForFunction(()=>window.AppSignedIn&&typeof Router!=='undefined'&&!Router.rendering);
     const fx=fixtures[product].reversal;
     assert(fx,'Reversal fixture was prepared for '+product);
     if(i){
      await page.goto(origin+'/overview?management=todos');
      await page.locator('#c461-task-product').selectOption(product);
      await page.waitForFunction(()=>window.ProductContext?.ready&&ProductContext.code==='CO_HYDROXIDE'&&typeof Router!=='undefined'&&!Router.rendering);
     }
     const path=(i?'/receipts/':'/preparation/')+fx.workId+'?reversal='+fx.id+'#preparation-reversal';
     await page.goto(origin+'/overview?management=todos');
     const todo=page.locator('#page-content a[href='+JSON.stringify(path)+']').first();
     await todo.click();
     const section=page.locator('#preparation-reversal');
     await section.locator('[data-reversal-action=approve]').waitFor();
     if(i)await page.setViewportSize({width:390,height:844});
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
     await section.locator('[data-reversal-action=approve]').click();
     const form=page.locator('#preparation-reversal-review');
     await form.locator('[name=note]').fill('Verified physical stock and location');
     await form.locator('[name=verified]').check();
     const approved=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/'+fx.id+'/review'));
     await form.locator('button[type=submit]').click();
     const response=await approved;
     assert.equal(response.status(),200,await response.text());
     await section.getByText(/已撤销|Reversed/).first().waitFor();
     assert.deepEqual(await fx.snapshot(),fx.original);
     const {rows:[state]}=await c.query('SELECT state FROM preparation_plans WHERE id=$1',[fx.planId]);
     assert.equal(state.state,'CANCELLED');
     const saved=(await c.query('SELECT * FROM preparation_reversals WHERE id=$1',[fx.id])).rows[0];
     assert.equal(saved.state,'APPROVED');
     assert.equal(saved.stock_snapshot.length,2);
     assert.equal(saved.reviewed_by,a.id);
     if(i){
      assert.equal(saved.requested_by,saved.reviewed_by);
      const inventory=await api(operator,product,'/cobalt/stock/batches/'+fx.workId);
      assert(inventory.items.every(row=>row.status==='REVERSED'));
     }else{
      assert.notEqual(saved.requested_by,saved.reviewed_by);
      const active=(await c.query('SELECT count(*)::int n FROM reservations WHERE allocation_id=$1 AND released_at IS NULL',[fx.workId])).rows[0].n;
      assert.equal(active,0);
     }
    }finally{await context.close();sessions.delete(role);}
   }
  });

  await t.test('approved copper reversal releases the batch number for a new bulk plan and new work',async()=>{
   const {sale,plan,payload,reversal:fx}=fixtures[copper];
   const path=planBase(copper),creator='export_supervisor';
   const values={sales_plan_id:sale,shipment_month:P.localMonth(),batch_no:plan.batch_no};
   const occupiedPath=path+'/occupied?search='+encodeURIComponent(plan.batch_no);
   assert.deepEqual((await api(creator,copper,occupiedPath)).items,[]);
   const batch={items:[values]};
   assert.deepEqual((await api(creator,copper,path+'/batch/preview',batch)).items,[{index:0,error:null}]);
   const {items:[created]}=await api(creator,copper,path+'/batch',batch);
   await api(creator,copper,path,values,409);
   const draft=await api(creator,copper,path+'/'+created.id);
   const pending=await api(creator,copper,path+'/'+draft.id+'/submit',{version:draft.version});
   const next=await api(manager,copper,path+'/'+draft.id+'/approve',{version:pending.version});
   const {rows:[cell]}=await c.query(`SELECT code FROM stock_map_cells s WHERE region_code='P1'
    AND NOT EXISTS(SELECT 1 FROM locations l WHERE l.code=s.code OR l.map_cell_code=s.code) ORDER BY code LIMIT 1`);
   const location=await api('admin',copper,'/masters/locations',{project_id:f.project,warehouse_id:f.warehouse,code:cell.code,active:true});
   await c.query('UPDATE stock_map_cells SET x=300,y=0,width=100,height=100 WHERE code=$1',[cell.code]);
   await c.query("UPDATE locations SET map_usage='FORMAL',map_cell_code=$1 WHERE id=$2",[cell.code,location.id]);
   const start=await api(operator,copper,base(copper),{...payload,planned_location_id:location.id,preparation_plan_id:next.id,preparation_plan_version:next.version});
   assert.notEqual(start.id,fx.workId);
   assert.equal(start.lot_no,plan.batch_no);
   assert.equal((await api(creator,copper,occupiedPath)).items.length,1);
   const old=await api(creator,copper,path+'/'+plan.id);
   assert.equal(old.state,'CANCELLED');
   const archive=await api(operator,copper,fx.url+'/reversal?record='+fx.id);
   assert(archive.items.some(x=>x.id===fx.id&&x.state==='APPROVED'&&x.stock.length===2));
  });

  await t.test('replacement cobalt plan uses the same bags, location and receipt, while retaining the old batch',async()=>{
   const {sale,plan,reversal:fx}=fixtures[cobalt];
   const values={sales_plan_id:sale,shipment_month:P.localMonth(),reversal_id:fx.id};
   const path=planBase(cobalt);
   await api('export_supervisor',cobalt,path,{...values,batch_no:plan.batch_no},409);
   const draft=await api('export_supervisor',cobalt,path,{...values,batch_no:P.batch(cobalt,922)});
   const pending=await api('export_supervisor',cobalt,path+'/'+draft.id+'/submit',{version:draft.version});
   const next=await api(manager,cobalt,path+'/'+draft.id+'/approve',{version:pending.version});
   const start=await api(operator,cobalt,base(cobalt),{preparation_plan_id:next.id,preparation_plan_version:next.version});
   assert.equal(start.id,fx.workId);
   assert.equal(start.preparation_batch_no,next.batch_no);
   assert.deepEqual(await fx.snapshot(),fx.original);
   const detail=await api(operator,cobalt,fx.url+'/work');
   assert.equal(detail.work.status,'PREPARING');
   const {rows:[old]}=await c.query('SELECT * FROM preparation_plans WHERE id=$1',[plan.id]);
   assert.equal(old.state,'CANCELLED');
   assert.equal(old.co_preparation_id,null);
   const archive=await api(operator,cobalt,fx.url+'/reversal?record='+fx.id);
   assert(archive.items.some(x=>x.batch_no===plan.batch_no&&x.replacement_plan_id===next.id&&x.stock.length===2));
   await api('export_supervisor',cobalt,path,{sales_plan_id:sale,shipment_month:P.localMonth(),batch_no:plan.batch_no},409);
  });
 }finally{if(browser)await browser.close();if(app)await app.close();await c.end();}
});
