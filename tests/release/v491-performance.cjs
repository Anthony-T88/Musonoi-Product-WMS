'use strict';

const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {chromium}=require('playwright');
const {Workbook}=require('exceljs');
const E=require('./environment.cjs');

const networks=[
 {name:'loopback',rttMs:0},
 {name:'weak-network',rttMs:180,downloadBytesPerSecond:250000,uploadBytesPerSecond:125000}
];
const products=[
 ['CU_CATHODE','#stock-map-canvas svg'],
 ['CO_HYDROXIDE','#co-map-canvas svg']
];
const elapsed=start=>Math.round(performance.now()-start);
const date=stamp=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lubumbashi'}).format(new Date(stamp));
const ready=page=>page.waitForFunction(()=>window.AppSignedIn&&window.V469R2?.installed&&document.getElementById('session-restore').hidden);

async function measure(browser,config,account,network){
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:900},acceptDownloads:true});
 try{
  const page=await context.newPage(),client=await context.newCDPSession(page);
  page.setDefaultTimeout(60000);
  await page.addLocatorHandler(page.locator('#task-notice[open]'),()=>page.evaluate(()=>document.querySelector('#task-notice [data-task-dismiss]')?.click()));
  await client.send('Network.enable');
  if(network.rttMs)await client.send('Network.emulateNetworkConditions',{
   offline:false,latency:network.rttMs,downloadThroughput:network.downloadBytesPerSecond,uploadThroughput:network.uploadBytesPerSecond
  });
  await page.goto(config.origin+'/overview');
  await page.locator('#login-username').fill(account.username);
  await page.locator('#login-password').fill(account.password);
  const startLogin=performance.now();
  await page.locator('#login-form button[type=submit]').click();
  await ready(page);
  const loginMs=elapsed(startLogin),measured={};
  const today=Date.now(),reportPath='/reports?'+new URLSearchParams({kind:'movement',from:date(today-364*86400000),to:date(today)});
  for(const [product,map] of products){
   if(product!=='CU_CATHODE'){
    await page.evaluate(()=>Router.go('/overview'));
    await page.locator('[data-product-switch="'+product+'"]').click();
    await page.locator('[data-product-switch="'+product+'"][aria-pressed=true]').waitFor();
    await ready(page);
   }
   const load=async(route,selector)=>{
    const start=performance.now();
    await page.evaluate(route=>{ void Router.go(route); },route);
    await page.locator(selector).first().waitFor();
    return elapsed(start);
   };
   const licensesMs=await load('/export-licenses','#export-license-table tbody a');
   const mapMs=await load('/stock-map',map);
   const reportMs=await load(reportPath,'#r481-export:enabled');
   const startExport=performance.now(),downloaded=page.waitForEvent('download');
   await page.locator('#r481-export').click();
   const file=await downloaded,stream=await file.createReadStream(),chunks=[];
   for await(const chunk of stream)chunks.push(chunk);
   const exportMs=elapsed(startExport),bytes=Buffer.concat(chunks);
   const book=new Workbook();
   await book.xlsx.load(bytes);
   assert(book.worksheets.length>0);
   measured[product]={licensesMs,mapMs,reportMs,exportMs,exportBytes:bytes.length,
    sheetRows:book.worksheets.map(s=>s.actualRowCount)};
  }
  return {...network,loginMs,products:measured};
 }finally{await context.close();}
}

async function main(){
 const fixture=E.fixture(),port=4418,config={...fixture.appCfg,port,origin:'http://127.0.0.1:'+port};
 const app=await require('../../server/app.cjs').build({config});
 let browser;
 try{
  await app.listen({host:'127.0.0.1',port});
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||undefined});
  const accounts=fixture.accounts.find(user=>user.role==='admin'),samples=[];
  for(const network of networks)samples.push(await measure(browser,config,accounts,network));
  for(const [product] of products)assert.deepEqual(samples[0].products[product].sheetRows,samples[1].products[product].sheetRows);
  const result={status:'PASS',syntheticOnly:true,browser:browser.version(),samplesPerNetwork:1,samples};
  E.save('v491-performance-results.json',result);
  console.log(JSON.stringify(result));
 }finally{
  await browser?.close();
  await app.close();
 }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
