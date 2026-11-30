'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {Client}=require('pg');
const E=require('./environment.cjs');
const DB=require('../../server/database-connection.cjs');
const bundle=require('../../dist/bundle-number.js');

test('the WMS role uses Lubumbashi dates from a UTC database, including month and year boundaries',async()=>{
 const fixture=E.fixture(),owner=new Client(E.options(fixture.database)),app=new Client(DB.connection(fixture.appCfg));
 try{
  await owner.connect();
  await app.connect();
  const ownerZone=(await owner.query("SELECT current_setting('TimeZone') zone")).rows[0].zone;
  const {rows:[identity]}=await app.query("SELECT current_user role,current_setting('TimeZone') zone");
  assert.equal(identity.role,'musonoi_app');
  assert.equal(identity.zone,'Africa/Lubumbashi');
  const timestamps=['2026-10-31T21:59:59Z','2026-10-31T22:00:00Z','2026-12-31T21:59:59Z','2026-12-31T22:00:00Z'];
  const {rows:days}=await app.query(`SELECT at::date::text business_day FROM unnest($1::timestamptz[]) WITH ORDINALITY AS t(at,n) ORDER BY n`,[timestamps]);
  assert.deepEqual(days.map(row=>row.business_day),['2026-10-31','2026-11-01','2026-12-31','2027-01-01']);
  assert.equal(bundle.productionDate('MUS-2026-365-28A',true),'2027-01-01');
  assert.equal(bundle.productionDate('MUS-2024-366-28A',true),'2025-01-01');
  E.save('v491-calendar-results.json',{status:'PASS',syntheticOnly:true,ownerZone,applicationZone:identity.zone,
   timestamps,explicitBusinessDays:days.map(row=>row.business_day)});
 }finally{await Promise.allSettled([owner.end(),app.end()]);}
});
