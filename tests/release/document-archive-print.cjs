'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright'),{Client}=require('pg'),E=require('./environment.cjs');

test('A4 filing prints complete copper and cobalt details without the application shell',{timeout:90000},async()=>{
 const fixture=E.fixture(),db=new Client({connectionString:fixture.appCfg.databaseUrl});
 const port=4421,origin='http://127.0.0.1:'+port;
 const app=await require('../../server/app.cjs').build({config:{...fixture.appCfg,origin,port}});
 const output=path.join(E.runtime,'document-archive-print'),button='#wms-archive-print-button',paper='#wms-archive-print';
 fs.mkdirSync(output,{recursive:true});
 let browser;
 try{
  await db.connect();
  const row=async sql=>(await db.query(sql)).rows[0];
  const receipt=await row('SELECT r.id,r.code FROM receipts r JOIN receipt_lines l ON l.receipt_id=r.id LIMIT 1');
  const lot=await row("SELECT id,lot_no FROM allocations WHERE workflow_state IN ('PREPARED','PARTIAL','FULFILLED') ORDER BY created_at DESC LIMIT 1");
  const load=await row("SELECT id,code FROM loading_orders WHERE status='DEPARTED' ORDER BY created_at DESC LIMIT 1");
  const historic=await row("SELECT d.id,d.document_no FROM historical_business_documents d JOIN historical_movement_documents m ON m.id=d.source_id WHERE d.kind='OUTBOUND' AND m.product_code='CU_CATHODE' AND m.voided_at IS NULL LIMIT 1");
  assert(receipt&&lot&&load&&historic);
  await app.listen({host:'127.0.0.1',port});
  browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.print=()=>{window.archivePrintCount=(window.archivePrintCount||0)+1;};});
  await page.addLocatorHandler(page.locator('#task-notice[open]'),()=>page.evaluate(()=>document.querySelector('#task-notice [data-task-dismiss]')?.click()));
  await page.route(url=>url.pathname==='/api/v1/receipts/'+receipt.id,async route=>{
   const response=await route.fetch(),data=await response.json();
   if(response.ok()&&data.lines?.length){
    data.lines=Array.from({length:56},(_,i)=>({...data.lines[0],bundle_no:'ARCHIVE-CU-BUNDLE-'+String(i+1).padStart(2,'0'),
     remark:i===55?'ARCHIVE-CU-LAST-REMARK':''}));
   }
   await route.fulfill({response,json:data});
  });
  await page.goto(origin+'/receipts/'+receipt.id);
  const admin=fixture.accounts.find(account=>account.role==='admin');
  await page.locator('#login-username').fill(admin.username);
  await page.locator('#login-password').fill(admin.password);
  await page.locator('#login-form button[type=submit]').click();
  const savePDF=async name=>{
   const pdf=await page.pdf({path:path.join(output,name+'.pdf'),preferCSSPageSize:true});
   assert(pdf.byteLength>10000);
   return pdf.toString('latin1');
  };
  const native=()=>page.evaluate(()=>window.dispatchEvent(new Event('beforeprint')));
  const ready=async text=>{
   await page.locator('#business-title').waitFor();
   await page.locator('#page-content').getByText(text,{exact:false}).first().waitFor({state:'attached'});
   await page.locator(button).waitFor();
  };
  const assertPaper=async text=>{
   const archive=page.locator(paper);
   assert((await archive.textContent()).includes(text),await archive.textContent());
   assert.equal(await archive.locator('nav,button,input,select,textarea').count(),0);
   assert.equal(await archive.locator('.paper-workflow .paper-line').count(),0);
   assert.equal(await archive.locator('table tbody tr').count()>0,true);
   assert(await archive.isHidden());
  };
  await ready(receipt.code);
  await page.locator('#page-content .v34-columns summary').first().click();
  const column=page.locator('#page-content .v34-columns input').first();
  await column.uncheck();
  const screenHidden=await page.locator('#page-content table tr[hidden]').count();
  assert(screenHidden>=46);
  await native();
  await assertPaper(receipt.code);
  const copperRows=page.locator(paper+' tr').filter({hasText:'ARCHIVE-CU-BUNDLE-'});
  assert.equal(await copperRows.count(),56);
  assert.match(await copperRows.last().textContent(),/ARCHIVE-CU-LAST-REMARK/);
  assert.match(await page.locator(paper).getAttribute('class'),/paper-wide/);
  const copper=await savePDF('copper-receipt');
  assert((copper.match(/\/Type \/Page\b/g)||[]).length>=2);
  assert.equal(await page.locator(paper).count(),0);
  assert.equal(await column.isChecked(),false);
  assert.equal(await page.locator('#page-content table tr[hidden]').count(),screenHidden);

  for(const [url,code,file] of [
   ['/preparation/'+lot.id,lot.lot_no,'copper-preparation'],
   ['/outbounds/loads/'+load.id,load.code,'copper-stock-issue'],
   ['/stock-outbound/historical/'+historic.id,historic.document_no,'historical-stock-issue']
  ]){
   await page.evaluate(url=>Router.go(url),url);
   await ready(code);
   if(file==='copper-preparation'){
    await page.locator('#v261-filter').selectOption('unweighed');
    assert.equal(await page.locator('#v261-detail-items tbody tr').count(),0);
    await page.evaluate(()=>I18n.set('en'));
    await page.locator('#v262-history summary').click();
    const history=page.locator('#v262-history [data-work-action="WEIGH"]:visible').first();
    assert.match(await history.textContent(),/Weighing/);
    assert.match(await history.locator('code').textContent(),/Gross Weight/);
    assert.doesNotMatch(await history.locator('code').textContent(),/\p{Script=Han}/u);
   }
   await native();
   await assertPaper(code);
   if(file==='copper-preparation'){
    assert((await page.locator(paper+' tbody tr').allTextContents()).some(text=>/MUS-/.test(text)));
    assert.doesNotMatch(await page.locator(paper).textContent(),/Operation and Release History|Weighing Entered/);
    assert.match(await page.locator(paper).textContent(),/Approval History/);
   }
   await savePDF(file);
  }
  const prep=fixture.preparation,requested=[];
  await page.evaluate(()=>localStorage.setItem(ProductContext.key,'CO_HYDROXIDE'));
  let changed=false;
  await page.route(url=>url.pathname==='/api/v1/cobalt/preparations/'+prep||url.pathname==='/api/v1/cobalt/preparations/'+prep+'/work',async route=>{
   const response=await route.fetch(),data=await response.json(),url=new URL(route.request().url()),work=url.pathname.endsWith('/work');
   if(response.ok()){
    const bagPage=Number(url.searchParams.get('bag_page')||1);
    if(bagPage===1&&data.bags.length)data.bags=Array.from({length:200},(_,i)=>({...data.bags[0],bag_no:'ARCHIVE-CO-BAG-'+String(i+1).padStart(3,'0')}));
    if(bagPage===2&&work){
     requested.push(bagPage);
     data.bags=[{bag_id:'archive-test-final-bag',bag_no:'ARCHIVE-CO-BAG-201',actual_gross_kg:'650',seal_no:'ARCHIVE-LAST-SEAL',location_code:'AUDIT-01',sampled:true}];
     if(changed)data.work.version++;
    }
    if(work)data.summary.total_bags=201;
    else data.bag_count=201;
   }
   await route.fulfill({response,json:data});
  });
  await page.goto(origin+'/receipts/'+prep);
  await ready('ARCHIVE-CO-BAG-200');
  await native();
  assert.equal(await page.locator(paper+' .paper-notice').count(),1);
  assert.doesNotMatch(await page.locator(paper).textContent(),/ARCHIVE-CO-BAG-201/);
  await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
  await page.locator(button).click();
  await page.waitForFunction(()=>window.archivePrintCount===1);
  await assertPaper('ARCHIVE-CO-BAG-201');
  assert.match(await page.locator(paper).textContent(),/ARCHIVE-LAST-SEAL/);
  assert.equal(await page.locator(paper+' tr').filter({hasText:'ARCHIVE-CO-BAG-'}).count(),201);
  assert.equal(await page.locator(paper+' .paper-notice').count(),0);
  await savePDF('cobalt-preparation');
  assert.deepEqual(requested,[2]);
  assert.equal(await page.locator('#page-content').getByText('ARCHIVE-CO-BAG-201').count(),0);

  changed=true;
  await page.locator(button).click();
  await page.locator('#toast').getByText('单据或明细已变化，请刷新后再打印归档。',{exact:false}).waitFor();
  assert.equal(await page.evaluate(()=>window.archivePrintCount),1);
  assert.equal(await page.locator(paper).count(),0);
  assert.deepEqual(errors,[]);
 }finally{
  await browser?.close();
  await Promise.all([app.close(),db.end()]);
 }
});

test('Cobalt loading and stock issue archive prints in English and French and includes older reviews',{timeout:60000},async()=>{
 const fixture=E.fixture(),cobalt=JSON.parse(fs.readFileSync(path.join(E.runtime,'rc2-cobalt-browser-fixture.json'),'utf8'));
 assert.match(cobalt.database,/^musonoi_audit_[a-f0-9]{10}_test$/);
 const url=new URL(fixture.appCfg.databaseUrl);
 url.pathname='/'+cobalt.database;
 const db=new Client({connectionString:url.href}),port=4422,origin='http://127.0.0.1:'+port;
 const app=await require('../../server/app.cjs').build({config:{...fixture.appCfg,databaseUrl:url.href,origin,port}});
 let browser;
 try{
  await db.connect();
  const {rows:[posted]}=await db.query('SELECT l.id,l.code,p.id plan_id,p.code plan_code FROM co_outbounds o JOIN co_loading_orders l ON l.id=o.order_id JOIN co_loading_plans p ON p.id=l.plan_id LIMIT 1');
  assert(posted);
  await app.listen({host:'127.0.0.1',port});
  browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:390,height:844}}),paper=page.locator('#wms-archive-print'),button=page.locator('#wms-archive-print-button');
  await page.addInitScript(account=>{
   localStorage.setItem('musonoi-product:'+account,'CO_HYDROXIDE');
   window.print=()=>{window.archivePrintCount=(window.archivePrintCount||0)+1;};
  },cobalt.account.id);
  await page.addLocatorHandler(page.locator('#task-notice[open]'),()=>page.evaluate(()=>document.querySelector('#task-notice [data-task-dismiss]')?.click()));
  await page.route(url=>url.pathname==='/api/v1/cobalt/execution/orders/'+posted.id,async route=>{
   const response=await route.fetch(),data=await response.json(),history=data._approval?.history;
   if(history?.items.length){
    const query=new URL(route.request().url()).searchParams;
    history.page=Number(query.get('approval_page')||1);history.page_size=1;history.total=2;
    history.items=[{...history.items[0],note:'ARCHIVE-APPROVAL-PAGE-'+history.page}];
   }
   await route.fulfill({response,json:data});
  });
  await page.goto(origin+'/loading-plans/orders/'+posted.plan_id);
  await page.locator('#login-username').fill(cobalt.account.username);
  await page.locator('#login-password').fill(cobalt.account.password);
  await page.locator('#login-form button[type=submit]').click();
  await button.waitFor();
  await page.evaluate(()=>{I18n.set('en');return Router.show();});
  await button.getByText('Print for Filing').waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('beforeprint')));
  assert.match(await paper.textContent(),new RegExp(posted.plan_code));
  assert.equal(await paper.locator('nav,button').count(),0);
  const output=path.join(E.runtime,'document-archive-print');
  fs.mkdirSync(output,{recursive:true});
  await page.pdf({path:path.join(output,'cobalt-loading-plan-en.pdf'),preferCSSPageSize:true});

  await page.evaluate(url=>Router.go(url),'/outbounds/'+posted.id);
  await page.evaluate(()=>{I18n.set('fr');return Router.show();});
  await button.getByText('Imprimer pour archivage').waitFor();
  await page.locator('#page-content .r10-history').filter({hasText:'ARCHIVE-APPROVAL-PAGE-1'}).waitFor();
  await page.keyboard.press('Control+p');
  await page.waitForFunction(()=>window.archivePrintCount===1);
  const text=await paper.textContent();
  assert.match(text,new RegExp(posted.code));
  assert.match(text,/ARCHIVE-APPROVAL-PAGE-1/);
  assert.match(text,/ARCHIVE-APPROVAL-PAGE-2/);
  const firstBag=await page.locator('#co-execution-bags tbody tr').first().locator('td').first().textContent();
  assert(text.includes(firstBag));
  assert.equal(await paper.locator('nav,button,input').count(),0);
  await page.pdf({path:path.join(output,'cobalt-stock-issue-fr.pdf'),preferCSSPageSize:true});
  assert.equal(await paper.count(),0);
  assert.equal(await page.locator('#page-content').getByText('ARCHIVE-APPROVAL-PAGE-2').count(),0);
 }finally{
  await browser?.close();
  await Promise.all([app.close(),db.end()]);
 }
});
