'use strict';
const DB=require('../server/database-connection.cjs');
const Maintenance=require('./maintenance-connection.cjs');

function argumentsFor(args,cfg){
 const apply=Maintenance.authorize(args,cfg);
 const keys=new Set(['--loading','--correction','--reviewer','--truck','--trailer-one','--reason','--confirm-database']);
 const values=new Map();
 const flags=args.filter(arg=>arg==='--apply');
 if(flags.length>1)DB.fail('VEHICLE_RESTORE_INPUT');
 const pairs=args.filter(arg=>arg!=='--apply');
 for(let index=0;index<pairs.length;index+=2){
  const name=pairs[index],value=pairs[index+1];
  if(!keys.has(name)||values.has(name)||!value||value.startsWith('--'))DB.fail('VEHICLE_RESTORE_INPUT');
  values.set(name,value.trim());
 }
 const data=Object.fromEntries([...keys].filter(name=>name!=='--confirm-database').map(name=>[name.slice(2),values.get(name)]));
 if(Object.values(data).some(value=>!value))DB.fail('VEHICLE_RESTORE_INPUT');
 return {apply,data};
}

async function restore(client,{apply,data}){
 await client.query('BEGIN');
 try{
  const {rows:[reviewer]}=await client.query(
   'SELECT id FROM users WHERE username=$1 AND active AND deleted_at IS NULL',[data.reviewer]);
  if(!reviewer)DB.fail('VEHICLE_RESTORE_REVIEWER_REQUIRED');
  const {rows:[{result}]}=await client.query('SELECT copper_restore_planned_vehicle($1,$2,$3,$4,$5,$6) result',
   [reviewer.id,data.loading,data.correction,data.truck,data['trailer-one'],data.reason]);
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  await client.query(apply?'COMMIT':'ROLLBACK');
  return {status:apply?'APPLIED':'DRY_RUN_ROLLED_BACK',...result};
 }catch(error){await client.query('ROLLBACK');throw error;}
}

module.exports={restore,argumentsFor};
if(require.main===module)(async()=>{
 const config=Maintenance.configuration();
 const operation=argumentsFor(process.argv.slice(2),config);
 const client=await Maintenance.open(config);
 try{console.log(JSON.stringify(await restore(client,operation)));}
 finally{await client.end();}
})().catch(error=>{
 console.error(JSON.stringify(/^VEHICLE_RESTORE_[A-Z_]+$/.test(error.message)?{code:error.message}:DB.safeError(error)));
 process.exitCode=1;
});
