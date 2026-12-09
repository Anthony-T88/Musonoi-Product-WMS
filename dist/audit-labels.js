(function(root){'use strict';
const actions={receipt_cancelled:["取消入库单","Cancel Receipt"],access_change_submitted:["提交权限变更","Submit access change"],access_change_decided:["审批权限变更","Decide access change"],general_manager_provisioned:["开通总经理账号","Provision General Manager account"],general_manager_password_rotated:["轮换总经理密码","Rotate General Manager password"],audit_evidence_exported:["导出审计证据","Export audit evidence"],arrival_trailer_two_backfilled:["补全到厂登记挂车 2","Backfill arrival trailer 2"],dispatch_vehicle_transport_updated:['更新派车运输资料','Update dispatch route details'],customs_bp_generated:['生成BP表','Generate BP sheet'],outbound_return_preparation_restored:['返厂冲销恢复原备货单','Restore original preparation after a return'],copper_return_loading_plan_closed:['返厂冲销关闭原装车计划','Close the original loading plan after a return'],password_changed:['自助修改密码','Change own password'],password_change_failed:['当前密码验证失败','Current password verification failed'],sales_dispatch_vehicle_removed:['删除未到厂派车车辆','Remove unarrived dispatch vehicle'],dispatch_vehicle_restored_from_import:['从原派车单恢复已删除车辆','Restore a deleted vehicle from its original dispatch sheet'],role_created:['新增角色','Create role'],role_renamed:['修改角色名称','Rename role'],workflow_role_permissions_optimized:['优化岗位权限','Optimize workflow permissions'],login:['用户登录','User login'],logout:['用户退出','User logout'],language_preference:['切换系统语言','Change system language'],inventory_export:['导出库存','Export inventory'],packing_list_generated:['生成装箱单','Generate packing list'],export_transport_updated:['修改运输资料','Update transport details'],packing_template_updated:['修改装箱单模板','Update packing list template'],customer_transport_book_saved:['保存客户记录簿','Save customer record'],customer_transport_book_edited:['编辑客户记录簿','Edit customer record'],customer_transport_book_deleted:['删除客户记录簿条目','Delete customer record'],vehicle_arrival_registered:['登记车辆到厂','Register vehicle arrival'],vehicle_arrival_updated:['修改到厂登记','Update arrival registration'],vehicle_arrival_draft_saved:['保存到场登记草稿','Save arrival registration draft'],vehicle_arrival_cleared:['取消到场并清除登记信息','Cancel arrival and clear details'],receipt_rejected:['驳回入库单','Reject receipt'],receipt_review_comment:['入库审批意见','Receipt review comment'],role_permissions_changed:['修改角色权限','Change role permissions'],operation_failed:['操作失败','Operation failed'],consistency_scan:['一致性检查','Consistency scan'],management_report_export:['导出统计报表','Export report'],INBOUND:['确认入库','Confirm receipt'],LOCK:['备货锁定','Reserve inventory'],UNLOCK:['解除锁定','Release reservation'],WEIGH:['登记检斤','Record weighing'],SAMPLE:['取样检验','Sampling'],LOAD:['确认装车','Confirm loading'],UNLOAD:['取消装车','Cancel loading'],MOVE:['货位调整','Relocate bundles'],OUTBOUND:['正式出库','Post stock issue'],APPROVE:['审核通过','Approve'],REJECT:['驳回','Reject'],SUBMIT:['提交审核','Submit for review'],CREATE_ITEM:['捆包加入备货单','Add bundle to lot'],SEAL:['登记铅封号','Record seal'],SEAL_INVALIDATED:['铅封号失效','Invalidate seal'],INHERIT:['继承检斤记录','Inherit weighing'],'SAMPLE-STAGE':['更新取样状态','Update sampling state'],'SAMPLE-MARK':['调整取样标记','Change sampling selection'],RETURNED:['完成取样','Complete sampling'],RELEASE_REMAINDER:['释放未装车余捆','Release unselected bundles'],RETURN_REMAINDER:['余捆返回堆存区','Return remaining bundles'],'LOGISTICS-APPROVE':['物流经理审核离场','Approve departure'],'MANAGER-APPROVE':['生产经理批准出库','Approve formal stock issue'],DEPART:['登记实际离场','Record actual departure'],MATCH:['匹配装车管理单','Match loading plan'],UNMATCH:['解除装车匹配','Unmatch loading plan']};
Object.assign(actions,{
 historical_backfill_imported:['导入历史装箱单','Import Historical Packing List'],
 historical_movement_voided:['作废历史单据','Void Historical Document'],
 access_change_retired:['停用旧权限变更申请','Retire pending access change'],
 cobalt_loading_plan_cancelled:['取消钴装车计划','Cancel cobalt loading plan'],
 licensed_cobalt_plan_cancelled:['取消钴装车计划并释放许可证预占','Cancel cobalt loading plan and release permit quota'],
 report_mail_settings_updated:['修改报表邮件设置','Update Report Email Settings'],
 report_mail_transport_updated:['修改报表邮件服务器','Update Report Email Server'],
 customs_bp_template_saved:['保存BP表模板','Save BP Sheet Template'],
 co_metal_save:['保存ARECOMS金属量','Save ARECOMS Metal Quantity'],
 customs_bp_revised:['修订BP表','Revise BP Sheet'],
 customs_bp_transport_synchronized:['同步 BP 运输资料','Synchronize BP Transport Details'],customs_bp_batches_revised:['重新生成BP表批次','Regenerate BP Sheet Lots'],
 customs_bp_agency_created:['新增清关代理','Add Customs Agency'],
 customs_bp_agency_updated:['更新清关代理','Update Customs Agency'],
 customs_bp_agency_archived:['归档清关代理','Archive Customs Agency']
});
Object.assign(actions,{
 outbound_transport_correction_requested:['提交车辆与司机资料更正','Request Vehicle and Driver Correction'],
 outbound_transport_correction_logistics_approved:['通过车辆与司机资料更正物流审核','Approve Vehicle and Driver Correction at Logistics Review'],
 outbound_transport_correction_logistics_rejected:['物流审核驳回车辆与司机资料更正','Reject Vehicle and Driver Correction at Logistics Review'],
 outbound_transport_correction_production_approved:['通过车辆与司机资料更正终审','Give Final Approval to Vehicle and Driver Correction'],
 outbound_transport_correction_production_rejected:['终审驳回车辆与司机资料更正','Reject Vehicle and Driver Correction at Final Review'],
 outbound_date_declared:['出库日期申报','Stock Issue Date Declaration'],
 outbound_date_correction_requested:['提交出库日期更正申请','Submit Stock Issue Date Correction'],
 outbound_date_correction_logistics_approved:['物流经理通过出库日期更正','Logistics Manager Approved Stock Issue Date Correction'],
 outbound_date_correction_logistics_rejected:['物流经理驳回出库日期更正','Logistics Manager Rejected Stock Issue Date Correction'],
 outbound_date_correction_production_approved:['生产管理部经理通过出库日期更正','Production Manager Approved Stock Issue Date Correction'],
 outbound_date_correction_production_rejected:['生产管理部经理驳回出库日期更正','Production Manager Rejected Stock Issue Date Correction']
});
const nouns={receipt:'入库单',receipts:'入库单',lot:'备货单',allocation:'备货单',loading:'装车单',load:'装车单',loading_plan:'装车管理',loading_plan_document:'装车管理',sales_plan:'销售计划',customer:'客户档案',contract:'合同档案',user:'员工账户',account:'员工账户',stocktake:'盘点任务',outbound_correction:'出库更正'};
const verbs={created:['创建','Create'],updated:['修改','Update'],submitted:['提交','Submit'],confirmed:['确认','Confirm'],approved:['批准','Approve'],rejected:['驳回','Reject'],cancelled:['取消','Cancel'],deleted:['删除','Delete'],restored:['恢复','Restore'],observed:['登记实盘','Record observations'],start:['开始','Start'],review:['复核','Review'],approve:['批准','Approve'],complete:['完成','Complete'],cancel:['取消','Cancel']};
const api={actions,label(code,language){const en=language?language==='en':typeof I18n!=='undefined'&&I18n.usesEnglish,a=actions[code]||actions[String(code).toUpperCase()];if(a)return a[en?1:0];for(const [verb,pair] of Object.entries(verbs)){if(String(code).endsWith('_'+verb)){const kind=String(code).slice(0,-verb.length-1);return en?pair[1]+' '+kind.replaceAll('_',' '):pair[0]+(nouns[kind]||'业务记录');}}return en?'Business operation':'业务操作';}};
if(typeof module==='object'&&module.exports)module.exports=api;else root.AuditLabels=api;
})(typeof globalThis==='object'?globalThis:this);
