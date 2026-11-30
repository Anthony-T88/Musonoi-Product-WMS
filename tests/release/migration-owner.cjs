'use strict';

const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const test=require('node:test');
const E=require('./environment.cjs');
const {migrate}=require('../../scripts/production-db.cjs');

test('migration refuses a mismatched effective owner and detects drift of workflow function ownership',async()=>{
 const {client}=await E.database();
 const role='audit_provisioner_'+randomBytes(6).toString('hex');
 const signature='public.v26_load_action(uuid,uuid,integer,text,jsonb)';
 const options={environment:'test',appPassword:process.env.WMS_TEST_APP_PASSWORD};
 try{
  await client.query('CREATE ROLE '+role+' NOLOGIN SUPERUSER');
  await client.query('SET ROLE '+role);
  try{
   await assert.rejects(migrate(client,options),{code:'MIGRATION_OWNER_ROLE_REQUIRED'});
   await assert.rejects(migrate(client,{...options,apply:true}),{code:'MIGRATION_OWNER_ROLE_REQUIRED'});
  }finally{await client.query('RESET ROLE');}
  const {rows:[empty]}=await client.query("SELECT to_regclass('public.schema_migrations') migrations");
  assert.equal(empty.migrations,null);

  const installed=await migrate(client,{...options,apply:true});
  await client.query('ALTER FUNCTION '+signature+' OWNER TO '+role);
  try{
   await assert.rejects(migrate(client,options),{code:'MIGRATION_FUNCTION_OWNER_MISMATCH'});
   await assert.rejects(migrate(client,{...options,apply:true,backupVerified:true}),{code:'MIGRATION_FUNCTION_OWNER_MISMATCH'});
   const {rows:[unchanged]}=await client.query('SELECT count(*)::int count FROM schema_migrations');
   assert.equal(unchanged.count,installed.added);
  }finally{await client.query('ALTER FUNCTION '+signature+' OWNER TO musonoi_owner');}
  assert.equal((await migrate(client,{...options,apply:true,backupVerified:true})).added,0);
 }finally{
  await client.query('DROP ROLE IF EXISTS '+role).finally(()=>client.end());
 }
});
