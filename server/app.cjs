// Copyright (c) 2026 唐雷 (Tang Lei). All rights reserved.
'use strict';
process.env.TZ='Africa/Lubumbashi';
const Fastify=require('fastify'),{Pool}=require('pg'),path=require('node:path');
const {randomUUID}=require('node:crypto'),RequestAudit=require('./request-audit.cjs'),OperationAudit=require('./operation-audit.cjs');
const {config}=require('./config.cjs'),{verifyPassword,digest,token}=require('./security.cjs'),{transaction,where,bundleArchiveWhere,order,listing,invalid,inventoryInput,inventorySource}=require('./inventory.cjs');
const AccountPolicy=require('./account-policy.cjs'),LoginSession=require('./login-session.cjs');
const {supported:languageCodes}=require('./languages.cjs');
const ServiceErrors=require('./service-errors.cjs'),DB=require('./database-connection.cjs'),release=require('./release.cjs');
const {DownloadNames}=require('../dist/business-time.js');

const problem=(status,message)=>Object.assign(Error(message),{statusCode:status});
function publicAsset(req,reply){
 if(reply.statusCode!==200&&reply.statusCode!==304)return false;
 const [file,query]=req.url.split('?');
 return /^\/[a-z0-9-]+\.(?:js|css)$/.test(file)&&file!=='/sw.js'&&query==='rev='+release.frontendRevision;
}
async function verifyStartupDatabase(db,cfg){
 if(cfg.environment==='production'||cfg.db?.tier==='preproduction')await DB.verify(db,cfg);
 try{
  const {rows:[latest]}=await db.query('SELECT version,checksum FROM security_schema_status');
  const expected=require('../db/migration-baseline.json').migrations.find(entry=>entry.version===release.requiredMigration);
  if(latest&&latest.version===release.requiredMigration&&latest.checksum===expected?.checksum)return;
 }catch(error){
  if(error.code!=='42P01')throw error;
 }
 throw Object.assign(Error('数据库安全迁移未就绪，请先完成维护验收'),{code:'DB_SECURITY_SCHEMA_REQUIRED'});
}
async function build(options={}){
 const cfg=options.config||config();
 const proxy=require('./trusted-proxy.cjs').policy(cfg.trustedProxyIps);
 if(process.env.VERIFY_SOURCE_INTEGRITY==='1')require('./release-integrity.cjs').verify(cfg.root);
 const dbOptions=options.pool?null:DB.connection(cfg);
 if(dbOptions){
  await DB.network(cfg,dbOptions);
  await DB.verifyStartup(dbOptions,db=>verifyStartupDatabase(db,cfg));
 }else await verifyStartupDatabase(options.pool,cfg);
 const pool=options.pool||new Pool(dbOptions);
 const poolError=e=>ServiceErrors.report(e,null,options.errorReporter);pool.on('error',poolError);
 const Lease=require('./authorization-lease.cjs');
 const leasePool=options.authorizationPool||(options.pool?pool:new Pool({...dbOptions,max:Math.min(dbOptions.max||10,10),application_name:'musonoi-authorization'}));
 if(leasePool!==pool)leasePool.on('error',poolError);
 const app=Fastify({logger:false,bodyLimit:1024*1024,trustProxy:proxy.trust,requestIdHeader:false,genReqId:()=>randomUUID()});
 app.addHook('onRequest',async(req,reply)=>{
  reply.header('X-WMS-Request-Id',req.id);
  proxy.validate(req);
  reply.raw.once('close',()=>{if(!reply.raw.writableFinished)req.authorizationCancelled=true;});
 });
 // Separate lease and work pools prevent pool starvation when concurrent requests need both.
 const releaseLease=async req=>{try{await Lease.release(req);}catch(e){ServiceErrors.report(e,req,options.errorReporter);}};
 app.addHook('onRoute',route=>{const handler=route.handler;route.handler=async function(req,reply){try{return await handler.call(this,req,reply);}finally{await releaseLease(req);}};});
 app.addHook('onError',releaseLease);
 app.addHook('onResponse',releaseLease);
 if(cfg.environment==='production'||options.requestAuditReporter||process.env.WMS_REQUEST_AUDIT==='1'){
  app.addHook('onResponse',async(req,reply)=>RequestAudit.monitor(req,reply,options.requestAuditReporter));
 }
 await app.register(require('@fastify/cookie'));
 app.addContentTypeParser('application/x-www-form-urlencoded',{parseAs:'string',bodyLimit:8192},(req,body,done)=>{
  if(!LoginSession.nativeForm(req))return done(problem(415,'请求格式不支持'));
  const pairs=[...new URLSearchParams(body)];
  if(new Set(pairs.map(([field])=>field)).size!==pairs.length)return done(problem(400,'请求参数无效'));
  done(null,Object.fromEntries(pairs));
 });
 await app.register(require('@fastify/rate-limit'),{global:false});
 app.addHook('onSend',async(req,reply)=>{
  const disposition=reply.getHeader('Content-Disposition');
  if(req.routeOptions.config.dateDownload===false||typeof disposition!=='string'||!/^attachment(?:\s*;|$)/i.test(disposition))return;
  const name=DownloadNames.fromDisposition(disposition);
  if(name)reply.header('Content-Disposition',DownloadNames.disposition(DownloadNames.dated(name)));
 });
 app.addHook('onClose',async()=>{if(!options.authorizationPool&&!options.pool)await leasePool.end();if(leasePool!==pool)leasePool.removeListener('error',poolError);if(!options.pool)await pool.end();pool.removeListener('error',poolError);});
 app.setErrorHandler(async(e,req,reply)=>{req.auditErrorCode=RequestAudit.safeCode(e.code||e.cause?.code);try{await require('./v265.cjs').enrichSealError(pool,req,e);}catch{}const business=require('./v27-errors.cjs')(e,req)||require('./v265.cjs').businessError(e,req);if(req.user&&req.method!=='GET'&&/^\/api\/v1\//.test(req.url)){try{const failure=OperationAudit.failure(req,e,business?(e.statusCode||409):ServiceErrors.status(e),business?.code||e.code);await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,after_data,request_id,outcome) VALUES($1,'operation_failed',$2,$3,$4,$5,'FAILED')",[req.user.id,failure.entityType,failure.id,failure.data,req.id]);}catch{}}if(business&&e.code!=='SESSION_REPLACED'){reply.code(e.statusCode||409).send(business);return;}const status=ServiceErrors.status(e);if(LoginSession.nativeForm(req)&&req.headers.origin===cfg.origin){if(status>=500)ServiceErrors.report(e,req,options.errorReporter);return reply.redirect(LoginSession.destination(req.body?.continue_to,{wms_sign_in:'1',wms_login_error:status>=500?'service':status===429?'rate':'credentials'}),303);}if(status>=500){const errorId=ServiceErrors.report(e,req,options.errorReporter);req.serviceErrorId=errorId;reply.code(status).send({error:(status===503?'数据库或服务暂不可用，请稍后重试。':'服务处理失败，请联系管理员；提交结果请查询确认。')+' 错误编号：'+errorId,errorId});}else reply.code(status).send({error:e.validation?'请求参数无效':e.message,...(['HISTORY_BEFORE_START','SESSION_REPLACED','SESSION_EXPIRED','SHIPPING_TRANSPORT_REQUIRED','SHIPPING_DATE_REQUIRED','SHIPPING_WEIGHT_REQUIRED','SHIPPING_WEIGHT_INVALID','SHIPPING_REVISION_CHANGED','SHIPPING_SOURCE_CHANGED','SHIPPING_NOT_ELIGIBLE'].includes(e.code)?{code:e.code,details:e.details}:['CO_WORK_INCOMPLETE','CO_WORK_SEAL_DUPLICATE','CO_LOADING_NOT_READY'].includes(e.message)?{details:e.details}:{})});});
 app.addHook('onSend',async(req,reply,payload)=>{reply.header('Permissions-Policy','camera=(self), microphone=(), geolocation=()').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','same-origin').header('Cache-Control',publicAsset(req,reply)?'public, max-age=31536000, immutable':'no-store').header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'"+(req.routeOptions.config.gatePrint?" 'unsafe-inline'":"")+"; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");if(req.user&&Buffer.isBuffer(payload)&&String(reply.getHeader('content-type')||'').includes('spreadsheetml')&&!/\/shipping\/[^/]+\/packing-list\.xlsx/.test(req.url)&&!require('./cobalt-packing.cjs').allowed(req.url.split('?')[0],'GET')&&!['/api/v1/report-center/export','/api/v1/cobalt/reports/export','/api/v1/cobalt/metal/export'].includes(req.url.split('?')[0])&&!require('./gate-permits.cjs').download(req.url.split('?')[0]))return require('./export-language.cjs').workbook(payload,req.user.language_code);return payload;});
 async function dbEnvironment(c=pool){const r=await c.query('SELECT environment FROM system_info WHERE singleton');if(r.rows[0]?.environment!==cfg.environment)throw Error('Database environment mismatch');}
 async function userInfo(c,user){const role=(await c.query('SELECT name,name_en FROM roles WHERE code=$1',[user.role_code])).rows[0];return {role_name:role?.name,role_name_en:role?.name_en,...require('./employee-identity.cjs').enrich(user),permissions:(await c.query('SELECT permission_code FROM role_permissions WHERE role_code=$1',[user.role_code])).rows.map(r=>r.permission_code)};}
 async function auth(req){const reader=Lease.requiresLease(req)?await Lease.acquire(req,leasePool):pool;await dbEnvironment(reader);const sid=LoginSession.cookie(req);if(!sid)throw problem(401,'请先登录');const row=(await reader.query('SELECT u.id,u.username,u.display_name,u.role_code,u.language_code,s.csrf_hash,s.replaced_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active AND u.deleted_at IS NULL',[digest(sid)])).rows[0];if(row?.replaced_at)throw Object.assign(problem(401,'您的账号已在其他设备登录，当前会话已失效，请重新登录。'),{code:'SESSION_REPLACED'});if(!row||!await AccountPolicy.allowed(reader,row))throw Object.assign(problem(401,'登录已失效，请重新登录'),{code:'SESSION_EXPIRED'});delete row.replaced_at;req.user=await userInfo(reader,row);}
 const permitted=code=>async req=>{await auth(req);if(!req.user.permissions.includes(code))throw problem(403,'当前账号没有此操作权限');};
 async function csrf(req){if(req.headers.origin!==cfg.origin)throw problem(403,'请求来源不受信任');if(!req.user||digest(String(req.headers['x-csrf-token']||''))!==req.user.csrf_hash)throw problem(403,'安全令牌无效，请重新登录');}
 require('./activity-people.cjs')({app,pool});
 const cobaltUX7=(await pool.query("SELECT to_regclass('public.co_customer_profiles') IS NOT NULL ok")).rows[0].ok;
 const cobaltMetalEnabled=await require('./cobalt-metal.cjs').enabled(pool),cobaltEnabled=await require('./cobalt.cjs').enabled(pool),cobaltWorkEnabled=await require('./cobalt-work.cjs').enabled(pool),cobaltStockEnabled=await require('./cobalt-stock.cjs').enabled(pool),cobaltSalesEnabled=await require('./cobalt-sales.cjs').enabled(pool),cobaltLoadingEnabled=await require('./cobalt-loading.cjs').enabled(pool),cobaltExecutionEnabled=await require('./cobalt-execution.cjs').enabled(pool),cobaltPackingEnabled=await require('./cobalt-packing.cjs').enabled(pool);require('./product-context.cjs').install({app,auth,csrf,secure:cfg.secure,cobaltEnabled,cobaltWorkEnabled,cobaltStockEnabled,cobaltSalesEnabled,cobaltLoadingEnabled,cobaltExecutionEnabled,cobaltPackingEnabled,cobaltMetalEnabled});
 require('./document-drafts.cjs').register({app,pool,auth,csrf});
 require('./historical-movements.cjs').register({app,pool,auth,csrf});
 if(cobaltEnabled)await require('./cobalt.cjs').register({app,pool,auth,permitted,csrf,workEnabled:cobaltWorkEnabled,stockEnabled:cobaltStockEnabled,salesEnabled:cobaltSalesEnabled,loadingEnabled:cobaltLoadingEnabled,executionEnabled:cobaltExecutionEnabled,packingEnabled:cobaltPackingEnabled,metalEnabled:cobaltMetalEnabled});
 if(cobaltWorkEnabled)await require('./cobalt-work.cjs').register({app,pool,permitted,csrf});
 if(cobaltStockEnabled)await require('./cobalt-stock.cjs').register({app,pool,permitted,csrf});
 if(cobaltSalesEnabled)await require('./cobalt-sales.cjs').register({app,pool,permitted,csrf,auth});
 if(cobaltLoadingEnabled)await require('./cobalt-loading.cjs').register({app,pool,permitted,csrf});
 if(cobaltExecutionEnabled)await require('./cobalt-execution.cjs').register({app,pool,permitted,csrf});
 if(cobaltPackingEnabled)await require('./cobalt-packing.cjs').register({app,pool,permitted,csrf});
 if(cobaltMetalEnabled)await require('./cobalt-metal.cjs').register({app,pool,auth,permitted,csrf});
 if(cobaltPackingEnabled)await require('./cobalt-reports.cjs').register({app,pool,permitted,csrf});
 await require('./sales-approval.cjs').register({app,pool,permitted,csrf});
 await require('./outbound-workspace.cjs').register({app,pool,permitted,csrf});
 await require('./cobalt-stocktaking.cjs').register({app,pool,permitted,csrf});
 await require('./stock-balance.cjs').register({app,pool,permitted,csrf});
 // Schema capabilities are fixed for a running release. Read mutable policy per request.
 const frontendConfig={
  environment:cfg.environment,
  showTestLoginLabel:cfg.environment==='test'&&cfg.db?.tier==='preproduction'&&cfg.testLoginLabelEnabled===true,
  displayVersion:release.displayVersion,
  frontendRevision:release.frontendRevision,
  cobaltStocktakingV451:await require('./cobalt-stocktaking.cjs').enabled(pool),
  outboundWorkspaceUX11:await require('./outbound-workspace.cjs').enabled(pool),
  salesApprovalUX10:await require('./sales-approval.cjs').enabled(pool),
  cobaltV38:cobaltEnabled,
  cobaltMetalV471:cobaltMetalEnabled,
  cobaltWorkV39:cobaltWorkEnabled,
  cobaltStockV40:cobaltStockEnabled,
  cobaltSalesV41:cobaltSalesEnabled,
  cobaltLoadingV42:cobaltLoadingEnabled,
  cobaltExecutionV43:cobaltExecutionEnabled,
  cobaltPackingV44:cobaltPackingEnabled,
  cobaltReportsV441:cobaltPackingEnabled,cobaltUX7,
  cobaltUX9:cobaltPackingEnabled,
  gatePermits:(await pool.query("SELECT to_regclass('public.gate_permits') IS NOT NULL ok")).rows[0].ok,
  arrivalWorkflowV34:await require('./vehicle-arrivals.cjs').enabled(pool),
  managementV34:await require('./management.cjs').enabled(pool),
  inventoryDepthV33:await require('./inventory-depth.cjs').enabled(pool),
  inventoryControlV32:await require('./inventory-control.cjs').enabled(pool),
  dispatchCapacityV31:await require('./packing-templates.cjs').enabled(pool),
  salesDispatchV31:(await pool.query("SELECT to_regclass('public.sales_dispatch_imports') IS NOT NULL ok")).rows[0].ok,
  version:release.version,
  unifiedLoadingV31:await require('./unified-loading-plans.cjs').enabled(pool),
  loadingPlanAccessV31:true,
  invoiceHeaderV31:(await pool.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='loading_plan_groups' AND column_name='invoice_no') ok")).rows[0].ok,
  loadingPlanV31:await require('./loading-plans.cjs').enabled(pool),
  supplementV262:await require('./v262-supplement.cjs').enabled(pool),
  lotWorkV262:await require('./v262.cjs').enabled(pool),
  lotWorkV261:await require('./v261.cjs').enabled(pool),
  source:'PostgreSQL',
  businessWrites:true,
  modules:['masters','receipts','allocations','samples','weighings','loads','outbounds','moves','stocktakes','adjustments','reports','dashboard','labels','language','operations','shipping','loading-plans']
 };
 app.get('/api/v1/config',async()=>({...frontendConfig,
  productionReceiptSelfReviewEnabled:cfg.environment==='test'&&(await AccountPolicy.policy(pool)).production_receipt_self_review}));
 app.get('/api/v1/health',async()=>{await dbEnvironment();await pool.query('SELECT 1');return {database:'ok',environment:cfg.environment};});
 for(const path of ['/customs','/customs/bp','/customs/templates','/customs/packing-list','/customs/packing-list/:id','/customs/clearance-files','/customs/release-files']){
  const bpPermissions=['customs:bp','customs:bp-template'];
  const entryPermissions=path==='/customs'?[...bpPermissions,'load:read','packing-template:write','customs:clearance-files','customs:release-files']:bpPermissions;
  const permission=['/customs','/customs/bp'].includes(path)?async req=>{
   await auth(req);
   if(!entryPermissions.some(code=>req.user.permissions.includes(code)))throw Object.assign(Error('当前账号没有此页面权限'),{statusCode:403});
  }:({
   '/customs/templates':'packing-template:write',
   '/customs/clearance-files':'customs:clearance-files',
   '/customs/release-files':'customs:release-files'
  }[path]||'load:read');
  app.get(path,(req,reply)=>require('./ui-page-response.cjs').serve(req,reply,{auth,permitted,permission}));
 }
 app.post('/api/v1/auth/login',{config:{rateLimit:{max:10,timeWindow:'1 minute'}},schema:{body:{type:'object',additionalProperties:false,required:['username','password'],properties:{username:{type:'string',maxLength:80},password:{type:'string',maxLength:128},language:{type:'string',enum:languageCodes},continue_to:{type:'string',maxLength:1800}}}}},async(req,reply)=>{
 if(req.headers.origin!==cfg.origin)throw problem(403,'请求来源不受信任');await dbEnvironment();
 const u=(await pool.query('SELECT * FROM users WHERE username=$1',[req.body.username.toLowerCase()])).rows[0];
 const fallback='invalid-salt:'+Buffer.alloc(64).toString('hex'),denied=problem(401,'账号或密码错误');
 const ok=verifyPassword(req.body.password,u?.password_hash||fallback);
 if(!u||!ok||!u.active||u.deleted_at){await LoginSession.audit(pool,req,u,'login_failed','FAILED');throw denied;}
 let session;
 try{session=await LoginSession.open(pool,req,u,AccountPolicy.allowed,denied,userInfo);}
 catch(e){if(e===denied)await LoginSession.audit(pool,req,u,'login_failed','FAILED');throw e;}
 const cookieOptions={...LoginSession.cookieOptions(cfg.secure),maxAge:LoginSession.cookieMaxAge};
 if(LoginSession.nativeForm(req)){
  const tab=randomUUID().replaceAll('-','');
  reply.setCookie('musonoi_session_'+tab,session.sid,cookieOptions);
  return reply.redirect(LoginSession.destination(req.body.continue_to,{[LoginSession.tabParameter]:tab}),303);
 }
 reply.setCookie('musonoi_session',session.sid,cookieOptions);
 return {csrfToken:session.csrfToken,user:session.user};
 });
 function clearSessionCookies(req,reply){
  const options=LoginSession.cookieOptions(cfg.secure);
  reply.clearCookie(LoginSession.cookieName(req),options);
  const product=LoginSession.cookieName(req,'musonoi_product');
  if(product!=='musonoi_product')reply.clearCookie(product,options);
 }
 app.get('/api/v1/me',{preHandler:auth},async req=>{const {csrf_hash,...u}=req.user;return u;});
 app.post('/api/v1/auth/change-password',{preHandler:[auth,csrf]},async(req,reply)=>{
  if(req.user.role_code==='general_manager')throw problem(403,'总经理账号密码由维护人员轮换');
  const {status,code,error}=await LoginSession.changePassword(pool,req,AccountPolicy.allowed);
  if(status!==200)return reply.code(status).send({code,error});
  clearSessionCookies(req,reply);
  return {ok:true};
 });
 app.post('/api/v1/auth/csrf',{preHandler:auth},async req=>{
  if(req.headers.origin!==cfg.origin)throw problem(403,'请求来源不受信任');
  const sid=LoginSession.cookie(req),value=LoginSession.csrf(sid),hash=digest(value);
  if(hash!==req.user.csrf_hash)await pool.query('UPDATE sessions SET csrf_hash=$1 WHERE token_hash=$2 AND replaced_at IS NULL',[hash,digest(sid)]);
  return {csrfToken:value};
 });
 app.post('/api/v1/auth/logout',{preHandler:[auth,csrf]},async(req,reply)=>{
  await transaction(pool,async c=>{
   await c.query('DELETE FROM sessions WHERE token_hash=$1',[digest(LoginSession.cookie(req))]);
   await LoginSession.audit(c,req,req.user,'logout','COMMITTED',{ended_at:new Date()});
  });
  clearSessionCookies(req,reply);
  return {ok:true};
 });
 app.get('/api/v1/inventory',{preHandler:permitted('inventory:read')},req=>transaction(pool,c=>listing(c,req.user.id,req.query)));
 app.get('/api/v1/inventory/weight-exceptions',{preHandler:permitted('inventory:read')},async req=>{const w=where(req.user.id,req.query);return {notice:'历史毛重未知，不推算。核实后须另行授权迁移或调整，不能覆盖已确认历史。',items:(await pool.query(`SELECT v.id,v.receipt_code,v.weight,v.original_weight,v.gross_weight,v.packaging_weight,v.weight_basis FROM inventory_view v WHERE ${w.text} AND v.weight_basis<>'GROSS_MINUS_PACKAGING' ORDER BY v.id LIMIT 10000`,w.values)).rows};});
 app.get('/api/v1/inventory/options',{preHandler:permitted('inventory:read')},async req=>{const w=where(req.user.id);const result=await pool.query(`SELECT DISTINCT CASE WHEN v.p3_area THEN 'P3-LEFTOVER' WHEN v.p5_area THEN '临时堆存区' ELSE location END AS location,batch,coalesce(CASE WHEN v.p3_area THEN v.p3_customer_name END,to_jsonb(v)->>'current_customer',customer) AS customer,allocated_customer FROM inventory_view v WHERE ${w.text}`,w.values);return Object.fromEntries(['location','batch','customer','allocated_customer'].map(k=>[k,[...new Set(result.rows.map(r=>r[k]).filter(Boolean))].sort()]));});
 app.post('/api/v1/inventory/selection',{preHandler:[permitted('inventory:read'),csrf]},async req=>{const filters=inventoryInput(req.body?.filters),w=where(req.user.id,filters,req.body?.selected_ids||[],{history:true});return {ids:(await pool.query(`SELECT v.id FROM ${inventorySource(filters)} v WHERE ${w.text}`,w.values)).rows.map(r=>r.id)};});
 app.get('/api/v1/bundles/:id',{preHandler:permitted('inventory:read')},async req=>{const w=bundleArchiveWhere(req.user.id,req.params.id);const row=(await pool.query(`SELECT v.*,(SELECT physical_status FROM bundles b WHERE b.id=v.uuid) AS physical_status,(SELECT version FROM bundles b WHERE b.id=v.uuid) AS version FROM inventory_view v WHERE ${w.text} ORDER BY ${w.order} LIMIT 1`,w.values)).rows[0];if(!row)throw problem(404,'捆包不存在或不在授权范围内');const loading=(await pool.query(`SELECT coalesce(p.packing_list_no,l.code) AS loading_document_no,CASE WHEN ${require('./export-shipping.cjs').posted} THEN coalesce(l.manager_at,(SELECT max(o.departed_at) FROM outbound_orders o WHERE o.loading_id=l.id AND o.status='DEPARTED' AND o.reversal_status<>'CONFIRMED')) END AS outbound_date FROM loading_items i JOIN loading_orders l ON l.id=i.loading_id LEFT JOIN loading_plan_matches m ON m.loading_id=l.id LEFT JOIN loading_plan_documents p ON p.id=m.document_id WHERE i.bundle_id=$1 AND NOT i.plan_removed AND (i.active OR (${require('./export-shipping.cjs').posted})) AND coalesce(l.workflow_state,'LEGACY') NOT IN('REJECTED','CANCELLED') ORDER BY l.created_at DESC LIMIT 1`,[row.uuid])).rows[0];return {...row,...loading,business_status:require('./inventory.cjs').businessStatus(row)};});
 app.post('/api/v1/inventory/exports',{preHandler:[permitted('inventory:export'),csrf],config:{rateLimit:{max:20,timeWindow:'1 minute'}}},async(req,reply)=>{
 const b=req.body||{};if(!['csv','xlsx'].includes(b.format))invalid('导出格式无效');if(b.selected_ids!==undefined&&!Array.isArray(b.selected_ids))invalid('选中捆包参数无效');
 const ids=b.selected_ids?.length?b.selected_ids:undefined,filters=inventoryInput(b.filters),w=where(req.user.id,filters,ids,{history:true}),sort=order(b.sort||{});
 const rows=await transaction(pool,async c=>{const result=await c.query(`SELECT v.*,dispatch.export_loading_no,dispatch.export_outbound_at,dispatch.export_outbound_operator FROM ${inventorySource(filters)} v LEFT JOIN LATERAL(SELECT coalesce(lp.packing_list_no,l.code) export_loading_no,coalesce(l.manager_at,o.departed_at) export_outbound_at,u.display_name export_outbound_operator FROM loading_items li JOIN loading_orders l ON l.id=li.loading_id LEFT JOIN loading_plan_matches lm ON lm.loading_id=l.id LEFT JOIN loading_plan_documents lp ON lp.id=lm.document_id LEFT JOIN outbound_orders o ON o.loading_id=l.id AND o.status='DEPARTED' AND o.reversal_status<>'CONFIRMED' LEFT JOIN users u ON u.id=coalesce(l.manager_by,o.departed_by) WHERE li.bundle_id=v.uuid AND NOT li.plan_removed AND v.status='已出库' AND (${require('./export-shipping.cjs').posted}) ORDER BY coalesce(l.manager_at,o.departed_at) DESC NULLS LAST LIMIT 1) dispatch ON true WHERE ${w.text} ORDER BY ${sort} LIMIT 10001`,w.values);if(result.rows.length>10000)throw problem(413,'单次最多导出 10000 条，请缩小筛选范围');if(ids&&result.rows.length!==new Set(ids).size)throw problem(409,'选中记录已变化或超出授权范围，请重新查询');await c.query('INSERT INTO audit_logs(actor_id,action,entity_type,after_data,request_id) VALUES($1,$2,$3,$4,$5)',[req.user.id,'inventory_export','bundles',{count:result.rows.length,format:b.format,filters:b.filters||{}},req.id]);return result.rows;});
 const headers=['数据性质','捆包编号','生产批次','货位','捆包片数','净重（吨）','库存状态','取样状态','入库日期','当前分配客户','备货单号','销售计划号','入库单号','入库确认时间','生产日期','入库操作人','备注','出库单号','车辆','离场时间','出库客户','原始毛重（吨）','包装重量（吨）','重量规则版本','重量依据','合同号','铅封号'].map(h=>require('./weight-display.cjs').headings([h],req)[0]);
 const matrix=rows.map(r=>[require('./export-language.cjs').inventorySourceLabel(r,req.user.language_code),r.id,r.historical_import?'':r.batch,require('./copper-storage-label.cjs')(r.location,req.user.language_code),r.sheets_per_bundle??'未录入',require('../dist/tonnes.js').format(r.weight),require('./inventory.cjs').businessStatus(r),r.historical_import?'':require('../dist/core.js').samplingState(r),r.historical_import?'':r.date,r.current_customer||r.customer,r.allocation_code||'',r.sales_plan_code||'',r.receipt_code||'',require('./business-time.cjs').display(r.confirmed_at),r.production_date||'',r.inbound_operator||'期初未知',r.historical_import?(req.user.language_code==='en'?'Shipping date ':'发运日期 ')+r.shipping_date:r.remark||'',r.outbound_code||'',r.vehicle_no||'',require('./business-time.cjs').display(r.departed_at),r.dispatched_customer||'',require('../dist/tonnes.js').format(r.gross_weight),require('../dist/tonnes.js').format(r.packaging_weight),r.weight_rule_version||'',r.weight_basis,r.contract_no||'',r.seal_no??'未录入']);
 const filename=`musonoi_inventory_${rows.length}.${b.format}`;reply.header('Content-Disposition',`attachment; filename="${filename}"`).header('X-Export-Count',rows.length);
 if(b.format==='csv'){const clean=x=>{let s=String(x);if(/^[\s\u0000-\u001f]*[=+@\-]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};return reply.type('text/csv; charset=utf-8').send('\ufeff'+[headers,...matrix].map(r=>r.map(clean).join(',')).join('\r\n'));}
 return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await require('./warehouse-templates.cjs').inventory(rows,req.user.language_code));
 });
 app.get('/api/v1/audit',{preHandler:permitted('audit:read')},req=>require('./management-security.cjs').read(pool,req,'audit:read',async(c,a)=>({items:(await c.query('SELECT a.id,a.action,a.entity_type,a.entity_id,a.before_data,a.after_data,a.occurred_at,u.username FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE '+require('./audit-security.cjs').visible('a','$2')+' ORDER BY a.id DESC LIMIT 100',[a.id,a.role_code==='admin'])).rows.map(require('./audit-security.cjs').record)})));
 await require('./accounts.cjs').register({app,pool,permitted,csrf});
 await require('./registration-requests.cjs')({app,pool,permitted,csrf,secure:cfg.secure,origin:cfg.origin});
 await AccountPolicy.register({app,pool,permitted,csrf});
 await require('./contracts.cjs')({app,pool,cfg,permitted,csrf});
 await require('./masters.cjs')({app,pool,cfg,permitted,csrf});
 await require('./receipts.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./receipt-import.cjs')({app,pool,cfg,permitted,csrf});
 await require('./allocations.cjs')({app,pool,cfg,permitted,csrf});
 if(await require('./vehicle-arrivals.cjs').enabled(pool))await require('./vehicle-arrivals.cjs').register({app,pool,permitted,csrf});
 await require('./sales-dispatch.cjs').register({app,pool,permitted,csrf});
 require('./dispatch-transport.cjs').register({app,pool,permitted,csrf});
 require('./customs-bp.cjs').register({app,pool,permitted,csrf});
 require('./copper-clearance-operations.cjs').register({app,pool,permitted,csrf});
 await require('./packing-templates.cjs').register({app,pool,permitted,csrf});
 await require('./inventory-control.cjs').register({app,pool,permitted,csrf});
 await require('./inventory-depth.cjs').register({app,pool,permitted,csrf});
 if(await require('./management.cjs').enabled(pool))await require('./management.cjs').register({app,pool,permitted,csrf,auth});
 await require('./v265.cjs').register({app,pool,permitted,csrf});
 await require('./approval-summary.cjs')({app,pool,permitted});
 await require('./bundle-history.cjs')({app,pool,cfg,permitted});
 await require('./bundle-corrections.cjs').register({app,pool,permitted,csrf});
 require('./preparation-reversals.cjs').register({app,pool,permitted,csrf});
 await require('./sampling.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./weighing.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./workflow-attachments.cjs')({app,pool,cfg,permitted,csrf});
 await require('./loading.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./outbound.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./moves.cjs')({app,pool,cfg,permitted,csrf});
 await require('./stocktakes.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./v27-stocktakes.cjs')({app,pool,permitted,csrf});
 await require('./v27-corrections.cjs')({app,pool,permitted,csrf});
 await require('./audit-records.cjs')({app,pool,permitted,csrf});
 await require('./v27-lifecycle.cjs')({app,pool,permitted});
 await require('./adjustments.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./reports.cjs').register({app,pool,cfg,permitted,csrf});
 require('./report-center.cjs').register({app,pool,permitted,csrf});
 require('./report-mail-settings.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./dashboard.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./overview.cjs').register({app,pool,permitted});
 if((await pool.query("SELECT to_regclass('public.gate_permits') IS NOT NULL ok")).rows[0].ok){await require('./gate-permits.cjs').register({app,pool,permitted,csrf});}
 if(cobaltPackingEnabled)await require('./cobalt-overview.cjs').register({app,pool,permitted,auth});
 await require('./labels.cjs')({app,pool,cfg,permitted,csrf});
 require('./copper-product-labels.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./stock-map.cjs')({app,pool,cfg,permitted,csrf});
 await require('./v27-map.cjs')({app,pool,permitted});
 if(await require('./unified-loading-plans.cjs').enabled(pool))await require('./unified-loading-plans.cjs').register({app,pool,permitted,csrf});
 if(await require('./loading-plans.cjs').enabled(pool))await require('./loading-plans.cjs').register({app,pool,permitted,csrf});
 await require('./export-shipping.cjs').register({app,pool,permitted,csrf});
 require('./sales-invoices.cjs').register({app,pool,permitted,csrf});
 require('./export-licenses.cjs').register({app,pool,permitted,csrf});
 require('./preparation-plans.cjs').register({app,pool,auth,csrf});

 await require('./v262-supplement.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./v262.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./v261.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./v26.cjs').register({app,pool,cfg,permitted,csrf});
 await require('./outbound-date-corrections.cjs').register({app,pool,permitted,csrf,cobaltExecutionEnabled});
 await require('./outbound-transport-corrections.cjs').register({app,pool,permitted,csrf,cobaltExecutionEnabled});
 await require('./preferences.cjs')({app,pool,cfg,auth,csrf});
 await require('./copper461.cjs').register({app,pool,permitted,auth,csrf});
 if(cobaltSalesEnabled)await require('./cobalt461.cjs').register({app,pool,permitted,auth,csrf});
 await require('./operations.cjs')({app,pool,cfg,auth});
 // Further business modules are registered incrementally.
 await app.register(require('@fastify/static'),{root:options.uiRoot||path.join(cfg.root,'dist'),index:false});
 for(const route of ['/sales-plans','/sales-plans/*','/loading-plans','/loading-plans/*','/export-shipments','/export-shipments/*','/export-licenses','/export-licenses/*','/cobalt-metal','/reports','/stocktaking','/stocktaking/*','/audit','/stock-map','/stock-map/*','/overview','/overview/*','/inventory','/inventory/*','/customers','/customers/*','/receipts','/receipts/*','/preparation','/preparation/*','/outbounds','/outbounds/*','/workbench','/workbench/*'])app.get(route,async(req,reply)=>{const pathname=req.url.split('?')[0],coPage=LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE'&&(cobaltStockEnabled&&/^\/(?:inventory(?:\/[0-9a-f-]{36})?|stock-map|overview)$/.test(pathname)||/^\/preparation(?:\/(?:new|[0-9a-f-]{36}(?:\/work)?))?$/.test(pathname));const coSalesPage=LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE'&&cobaltSalesEnabled&&/^\/(?:sales-plans(?:\/(?:new|[0-9a-f-]{36}(?:\/(?:edit|dispatch))?))?|customers|loading-plans)$/.test(pathname);const coLoadingPage=LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE'&&cobaltLoadingEnabled&&/^\/loading-plans\/(?:query|new|orders\/[0-9a-f-]{36}|[0-9a-f-]{36}\/edit)$/.test(pathname);const coExecutionPage=LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE'&&cobaltExecutionEnabled&&(/^\/loading-plans\/execution\/[0-9a-f-]{36}$/.test(pathname)||/^\/outbounds(?:\/[0-9a-f-]{36})?$/.test(pathname));const coPackingPage=LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE'&&cobaltPackingEnabled&&/^\/outbounds\/[0-9a-f-]{36}\/packing-list$/.test(pathname);const coRefinedPage=LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE'&&cobaltUX7&&(/^\/receipts(?:\/(?:new|[0-9a-f-]{36}(?:\/work)?))?$/.test(pathname)||pathname==='/export-shipments');const coCountPage=LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE'&&/^\/stocktaking(?:\/(?:new|[0-9a-f-]{36}))?$/.test(pathname);const coTodos=pathname==='/overview'&&req.query.management==='todos';const gatePage=['departures','printers'].includes(req.query.view)&&pathname==='/outbounds';const coMetalPage=pathname==='/cobalt-metal'&&cobaltMetalEnabled&&LoginSession.cookie(req,'musonoi_product')==='CO_HYDROXIDE';const permission=coMetalPage?require('./cobalt-metal.cjs').authorizePage(auth):gatePage?'gate:read':coTodos?null:coCountPage?(pathname.endsWith('/new')?'stocktake:write':'stocktake:read'):coRefinedPage?(pathname==='/export-shipments'?'loading-plan:read':pathname.endsWith('/new')?'co:create':'co:read'):coPackingPage?'load:read':coExecutionPage?'load:read':coLoadingPage?(pathname.endsWith('/new')||pathname.endsWith('/edit')?'loading-plan:write':'loading-plan:read'):coSalesPage?(pathname==='/customers'?'customer:read':pathname==='/loading-plans'?'vehicle-arrival:read':pathname.endsWith('/dispatch')?'dispatch:read':pathname.endsWith('/new')?'plan:write':'plan:read'):coPage?(pathname==='/overview'?'dashboard:read':/^\/(inventory|stock-map)(\/|$)/.test(pathname)?'inventory:read':pathname.endsWith('/new')?'co:create':'co:read'):AccountPolicy.pagePermission(pathname);return require('./ui-page-response.cjs').serve(req,reply,{auth,permitted,permission,systemHub:pathname==='/workbench',authenticatedView:coTodos});});
 for(const legacy of ['/samples','/samples/*','/sampling','/sampling/*'])app.get(legacy,async(req,reply)=>reply.redirect('/preparation/history-sampling'));
 app.get('/workbench/report-mail',(req,reply)=>require('./ui-page-response.cjs').serve(req,reply,{
  permission:require('./report-mail-settings.cjs').administrator(permitted)
 }));
 const Historical=require('./historical-movements.cjs'),Backfill=require('./historical-backfill.cjs');
 for(const route of ['/workbench/historical-movements','/workbench/historical-movements/:id']){
  app.get(route,(req,reply)=>require('./ui-page-response.cjs').serve(req,reply,{permission:Historical.administrator(auth)}));
 }
 for(const route of ['/historical-movements','/historical-movements/:id']){
  app.get(route,{preHandler:Historical.administrator(auth)},(req,reply)=>reply.redirect('/workbench'+req.url));
 }
 for(const area of [...Object.keys(Backfill.docKinds),'inventory']){
  for(const suffix of area==='inventory'?['/:id']:['','/:id']){
   app.get('/'+area+'/historical'+suffix,(req,reply)=>require('./ui-page-response.cjs').serve(req,reply,{permission:Backfill.authorizePage(auth,area)}));
  }
 }
 app.get('/preparation/work-plans/new',(req,reply)=>require('./ui-page-response.cjs').serve(req,reply,{permission:async request=>{
  await auth(request);
  require('./preparation-plans.cjs').assertCreate(request.user);
 }}));
 for(const route of ['/preparation/work-plans','/preparation/work-plans/:id'])app.get(route,(req,reply)=>require('./ui-page-response.cjs').serve(req,reply,{permission:async request=>{
  await auth(request);
  require('./preparation-plans.cjs').assertRead(request.user,LoginSession.cookie(request,'musonoi_product'));
 }}));
 app.setNotFoundHandler((req,reply)=>{
  const requestedPath=req.url.split('?')[0];
  if(req.method==='GET'&&String(req.headers.accept||'').includes('text/html')&&
   /^\/(?:[a-zA-Z0-9_-]+\/?)*$/.test(requestedPath)&&!/^\/(?:api|assets|backups|server|scripts|db|node_modules)(?:\/|$)/.test(requestedPath)){
   return reply.code(404).type('text/html; charset=utf-8').sendFile('index.html');
  }
  return reply.code(404).send({message:'Route '+req.method+':'+req.url+' not found',error:'Not Found',statusCode:404});
 });
 app.get('/',async(req,reply)=>reply.sendFile('index.html'));app.get('/demo',async(req,reply)=>reply.redirect('/overview'));
 return app;
}
module.exports={build};
if(require.main===module)build().then(app=>app.listen({host:config().host,port:config().port})).then(address=>console.log('Musonoi V'+require('./release.cjs').version+': '+address)).catch(e=>{console.error(JSON.stringify(require('./database-connection.cjs').safeError(e)));process.exitCode=1;});
