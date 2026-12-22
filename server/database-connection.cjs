'use strict';
// Shared by the application and maintenance tools. Never include URLs in errors.
const fs=require('node:fs'),net=require('node:net'),dns=require('node:dns').promises;
const {Client}=require('pg'),{setTimeout:delay}=require('node:timers/promises');
const startupRetryCodes=new Set(['57P03','ECONNREFUSED','ETIMEDOUT']);
function fail(code){throw Object.assign(Error(code),{code});}
function number(value,fallback,min,max){const n=value===undefined||value===''?fallback:Number(value);if(!Number.isInteger(n)||n<min||n>max)fail('DB_INVALID_LIMIT');return n;}
function settings(env=process.env){return {tier:env.DEPLOYMENT_TIER,hosts:env.DB_ALLOWED_HOSTS,name:env.DB_EXPECTED_NAME,ca:env.DB_TLS_CA_FILE,poolMax:env.DB_POOL_MAX,waitMs:env.DB_CONNECT_TIMEOUT_MS,major:env.DB_EXPECTED_MAJOR};}
function connection(cfg,purpose='app'){
 const d=cfg.db||settings(),production=cfg.environment==='production',tier=d.tier||(production?'production':'local');
 if(!['local','production','preproduction'].includes(tier)||(tier==='production'&&!production))fail('DB_INVALID_TIER');
 if(d.major!==undefined&&d.major!==''&&![16,17].includes(Number(d.major)))fail('DB_UNSUPPORTED_MAJOR');
 if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')fail('DB_TLS_BYPASS_FORBIDDEN');
 let u;try{u=new URL(cfg.databaseUrl);}catch{fail('DB_INVALID_URL');}
 if(!['postgres:','postgresql:'].includes(u.protocol)||u.search||u.hash)fail('DB_URL_OPTIONS_FORBIDDEN');
 let database,user,password;try{database=decodeURIComponent(u.pathname.slice(1));user=decodeURIComponent(u.username);password=decodeURIComponent(u.password);}catch{fail('DB_INVALID_URL');}
 if(!database||!user||!password||!u.hostname)fail('DB_INCOMPLETE_URL');
 const host=u.hostname.replace(/^\[|\]$/g,'');
 if(production||tier==='preproduction'){
  const hosts=String(d.hosts||'').split(',').map(s=>s.trim()).filter(Boolean);
  if(!hosts.includes(host)||!d.name||database!==d.name)fail('DB_TARGET_NOT_ALLOWED');
  if(purpose==='app'&&user!=='musonoi_app'||purpose==='owner'&&user==='musonoi_app')fail('DB_ACCOUNT_SEPARATION_REQUIRED');
 }
 if(!production&&/production/i.test(database)&&!/^musonoi_[a-z0-9_]*preproduction_test$/.test(database))fail('DB_TEST_PRODUCTION_TARGET_FORBIDDEN');
 if(tier==='preproduction'&&!/^musonoi_[a-z0-9_]+_test$/.test(database))fail('DB_TEST_NAME_REQUIRED');
 let ssl=false;
 if(production){
  if(!d.ca)fail('DB_CA_REQUIRED');let ca;try{ca=fs.readFileSync(d.ca,'utf8');}catch{fail('DB_CA_UNREADABLE');}
  if(!ca.includes('-----BEGIN CERTIFICATE-----'))fail('DB_CA_INVALID');
  ssl={ca,rejectUnauthorized:true,minVersion:'TLSv1.2',...(net.isIP(host)?{}:{servername:host})};
 }
 return {host,port:number(u.port,5432,1,65535),database,user,password,ssl,max:number(d.poolMax,10,1,50),connectionTimeoutMillis:number(d.waitMs,5000,500,60000),
  options:'-c timezone=Africa/Lubumbashi -c idle_in_transaction_session_timeout=120000',application_name:'musonoi-'+purpose};
}
function privateIp(ip){return /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(ip)||/^(fc|fd)[0-9a-f]{2}:/i.test(ip);}
async function network(cfg,options){
 if((cfg.db?.tier||(cfg.environment==='production'?'production':'local'))!=='production')return;
 const addresses=net.isIP(options.host)?[{address:options.host}]:await dns.lookup(options.host,{all:true}).catch(()=>fail('DB_DNS_FAILED'));
 if(!addresses.length||addresses.some(r=>!privateIp(r.address)))fail('DB_PRIVATE_NETWORK_REQUIRED');
}
async function verify(client,cfg,purpose='app'){
 const r=(await client.query("SELECT current_setting('server_version_num')::int version,current_user username,current_database() database")).rows[0];
 const major=Math.floor(r.version/10000);if(![16,17].includes(major))fail('DB_UNSUPPORTED_MAJOR');
 if(cfg.environment==='production'){
  if(major!==Number(cfg.db?.major||16))fail('DB_UNCONFIRMED_MAJOR');
  if(!(await client.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0]?.ssl)fail('DB_TLS_REQUIRED');
  if(purpose==='app'){
   const {rows:[role]}=await client.query(`SELECT rolsuper,rolcreatedb,rolcreaterole,rolbypassrls,rolreplication,
     has_database_privilege(current_database(),'CREATE') database_create,
     has_schema_privilege('public','CREATE') schema_create,
     EXISTS(SELECT 1 FROM pg_roles granted WHERE granted.rolname<>current_user
      AND pg_has_role(current_user,granted.oid,'MEMBER')) role_membership,
     EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relowner=pg_roles.oid) owns_data
     FROM pg_roles WHERE rolname=current_user`);
   if(r.username!=='musonoi_app'||!role||Object.values(role).some(Boolean))fail('DB_APP_ROLE_PRIVILEGED');
  }
  if(purpose==='owner'&&r.username==='musonoi_app')fail('DB_ACCOUNT_SEPARATION_REQUIRED');
 }
 return {major,database:r.database,username:r.username};
}

async function verifyStartup(options,verifyDatabase,{timeoutMs=180_000,intervalMs=2_000,
 report=record=>console.log(JSON.stringify(record))}={}){
 const started=performance.now();
 const remaining=()=>Math.ceil(timeoutMs-(performance.now()-started));
 let lastCode;
 const timedOut=()=>Object.assign(Error('DB_STARTUP_TIMEOUT'),{code:'DB_STARTUP_TIMEOUT',lastCode});
 for(;;){
  const left=remaining();
  if(left<=0)throw timedOut();
  // Each attempt has its own connection. Closing it also cancels a stalled startup query.
  const client=new Client({...options,connectionTimeoutMillis:Math.min(options.connectionTimeoutMillis,left)});
  let connectionError;
  client.on('error',error=>{connectionError=error;});
  try{
   await client.connect();
   await verifyDatabase({query(text,values){
    if(connectionError)throw connectionError;
    const queryTimeout=remaining();
    if(queryTimeout<=0)throw timedOut();
    return client.query({text,values,query_timeout:queryTimeout});
   }});
   if(remaining()<=0)throw timedOut();
   if(lastCode)report({status:'DB_READY',waitMs:Math.round(performance.now()-started)});
   return;
  }catch(error){
   const failure=error.code?error:connectionError||error;
   if(!failure.code&&failure.message==='Query read timeout')throw timedOut();
   // The pinned PostgreSQL client reports handshake timeouts without an error code.
   const code=failure.code??(failure.message==='timeout expired'?'ETIMEDOUT':null);
   if(!startupRetryCodes.has(code))throw failure;
   if(!lastCode)report({status:'DB_WAITING',code,timeoutMs});
   lastCode=code;
  }finally{
   await client.end();
  }
  const pause=Math.min(intervalMs,remaining());
  if(pause>0)await delay(pause);
 }
}
function safeError(e){
 const code=/^[A-Z0-9_]{2,60}$/.test(e?.code||'')?e.code:'DB_OPERATION_FAILED';
 const repair=e?.repair267;
 if(code==='LICENSE_REPAIR_267_TARGET_EVIDENCE_MISMATCH'&&[1,2].includes(repair?.target)&&
    ['missing_evidence','fingerprint_mismatch'].includes(repair.reason)&&Array.isArray(repair.missing)&&
    repair.missing.every(field=>['plan','load','license','invoice','net'].includes(field))){
  return {status:'FAILED',code,target:repair.target,reason:repair.reason,missing:repair.missing};
 }
 return {status:'FAILED',code,...(code==='DB_STARTUP_TIMEOUT'&&startupRetryCodes.has(e.lastCode)?{lastCode:e.lastCode}:{})};
}
module.exports={connection,settings,network,verify,verifyStartup,fail,safeError};
