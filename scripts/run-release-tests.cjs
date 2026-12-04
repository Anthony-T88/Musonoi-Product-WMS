'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),mode=process.argv[2]||'unit';
if(!['unit','integration','ui','security','reliability','acceptance'].includes(mode))throw Error('Unknown release test mode');
const suites=mode==='acceptance'?['unit','integration','security','reliability','ui']:[mode];
for(const suite of suites){
 if(['integration','security','reliability'].includes(suite)&&(!process.env.WMS_TEST_OWNER_URL||!process.env.WMS_TEST_APP_PASSWORD))throw Error('Integration tests require WMS_TEST_OWNER_URL and WMS_TEST_APP_PASSWORD for an isolated TEST server');
 const files=suite==='unit'?fs.readdirSync(path.join(root,'tests/release')).filter(f=>f.endsWith('.test.cjs')&&!['database.test.cjs','ui.test.cjs','security.test.cjs','reliability.test.cjs'].includes(f)):{integration:['database.test.cjs','migration-owner.cjs','security-governance.cjs','report-movement-documents.cjs'],security:['security.test.cjs','v473-security.cjs'],ui:['ui.test.cjs','document-archive-print.cjs','historical-upload-ui.cjs','bundle-corrections-ui.cjs','preparation-history-ui.cjs','preparation-reversal-ui.cjs','v483-hotfix.cjs','exception-pages.cjs','report-mail-ui.cjs','outbound-failure-audit.cjs'],reliability:['reliability.test.cjs','pool-reliability.cjs','core-flows.cjs','copper-core.cjs','stocktake-core.cjs','lock-order.cjs','shipment-reports.cjs']}[suite];
 const run=spawnSync(process.execPath,['--test','--test-concurrency=1',...files.map(f=>path.join(root,'tests/release',f))],{cwd:root,env:{...process.env},stdio:'inherit',windowsHide:true});
 const output=path.join(root,'.runtime/release-tests');fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'runner-'+suite+'.json'),JSON.stringify({suite,status:run.status===0?'PASS':'FAIL',exitCode:run.status,checkedAt:new Date().toISOString()},null,2));
 if(run.status!==0){process.exitCode=run.status||1;break;}
}
