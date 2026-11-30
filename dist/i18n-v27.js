'use strict';
Object.assign(TRANSLATIONS.en,{'登录其他账号':'Sign in with another account'});
Object.assign(TRANSLATIONS.en,{
  "库存盘点": "Inventory Count",
  "异常与一致性": "Exceptions and Consistency",
  "操作审计": "Operation Audit",
  "当前在库按未正式出库账面范围查询；已离场待审批单独标识，现场实物口径见信息总览。": "Current inventory uses the ledger scope before final stock issue; departed goods awaiting approval are marked separately. See Overview for on-site physical inventory.",
  "备货批号": "Lot Number",
  "盘点任务": "Inventory Count Task",
  "任务状态": "Task Status",
  "盘点任务编号": "Inventory Count Task No.",
  "盘点类型": "Inventory Count Type",
  "负责人": "Responsible Person",
  "快照时间": "Snapshot Time",
  "月度常规盘点": "Monthly Routine Count",
  "临时专项盘点": "Special Count",
  "进行中": "In Progress",
  "待复核": "Pending Review",
  "待调整生效": "Pending Adjustment Posting",
  "已取消": "Cancelled",
  "货位范围": "Location Scope",
  "全部正式货位与临时堆存区": "All Formal Locations and Temporary Storage",
  "盘点负责人": "Count Owner",
  "计划截止时间": "Planned Cutoff Time",
  "开始盘点时冻结即时账面快照；不虚构回溯历史快照。后续正常业务继续运行。": "An immediate snapshot is frozen when counting starts. Historical snapshots are not fabricated. Normal business continues.",
  "当前范围无盘点任务": "No stocktaking tasks in this scope",
  "快照及已完成结果不可覆盖。重量仅汇总已知值，未检斤不按零处理；已装车与已离场状态单独核查。": "Snapshots and completed results cannot be overwritten. Only known weights are summed; unweighed bundles are not zero. Loaded and departed goods require separate checks.",
  "草稿尚未冻结快照": "Draft snapshot has not been frozen",
  "快照已知净重": "Known Snapshot Net Weight",
  "截止已知净重": "Known Closing Net Weight",
  "已知重量差异": "Known Weight Difference",
  "捆快照重量未知": "bundles with unknown snapshot weight",
  "捆截止重量未知": "bundles with unknown closing weight",
  "录入实盘结果": "Record Physical Count",
  "开始盘点": "Start Counting",
  "提交差异复核": "Submit Differences for Review",
  "取消任务": "Cancel Task",
  "复核通过": "Complete Review",
  "审批通过": "Approve",
  "驳回复盘": "Reject for Recount",
  "完成并归档": "Complete and Archive",
  "导出盘点档案": "Export Count Archive",
  "查看范围地图": "View Scope on Map",
  "差异类型": "Difference Type",
  "快照净重（吨）": "Snapshot Net Weight (MT)",
  "实盘毛重（吨）": "Actual Gross Weight (MT)",
  "实盘净重（吨）": "Actual Net Weight (MT)",
  "实际货位": "Actual Location",
  "实际清点时间": "Observation Time",
  "差异原因": "Difference Reason",
  "录入或有据更正": "Record or Audited Correction",
  "差异处理": "Resolve Difference",
  "差异处理与调整记录": "Difference Resolutions and Adjustments",
  "查看调整单": "View Adjustment",
  "盘点审批及历史": "Count Approvals and History",
  "操作依据": "Reason and Evidence",
  "确认提交": "Confirm Submission",
  "实存确认": "Physical Presence",
  "实物已找到": "Bundle Found",
  "实物未找到": "Bundle Not Found",
  "实际业务状态": "Observed Workflow State",
  "未备货": "Not Prepared",
  "实盘毛重": "Actual Gross Weight",
  "未称重留空，不以零代表未知；净重按毛重减0.0025吨计算。": "Leave unmeasured weights blank; unknown is not zero. Net weight is gross less 0.0025 MT.",
  "差异或更正原因": "Difference or Correction Reason",
  "保存清点进度": "Save Count Progress",
  "处理差异": "Difference to Resolve",
  "处理方式": "Resolution Method",
  "创建正式调整单": "Create Formal Adjustment",
  "关联已确认入库单": "Link Confirmed Inbound",
  "原业务流程核查完成": "Verified in Original Workflow",
  "实测毛重（吨）": "Measured Gross Weight (MT)",
  "来源单据依据": "Source Document Evidence",
  "已确认入库单内部编号": "Confirmed Inbound Internal ID",
  "处理依据": "Resolution Evidence",
  "生成处理记录": "Create Resolution Record",
  "尚未清点": "Not Counted",
  "货位差异": "Location Difference",
  "状态差异": "State Difference",
  "重复登记": "Duplicate Observation",
  "正常业务流转移出": "Removed by Normal Business Flow",
  "已离场待正式出库": "Departed / Awaiting Final Stock Issue",
  "盘亏": "Inventory Loss",
  "盘盈": "Inventory Gain",
  "重量差异": "Weight Difference",
  "待核实": "To Be Verified",
  "更正单或关联装车业务状态已变化，请重新核对。": "The correction or related loading state has changed; please check again.",
  "更正申请必须由其他授权人员审批核查。": "The correction requires independent authorized review.",
  "请提供车辆更正或实物退回核验依据。": "Provide vehicle correction or physical return evidence.",
  "退回货物须明确进入本项目启用的临时堆存区。": "Returned goods require an active temporary storage area in this project.",
  "请核对正式出库状态，并先由授权人员重新开放已关闭的销售计划。": "Check the posted stock issue state and have an authorized user reopen a closed sales plan.",
  "盘点阶段或版本已变化，请重新核对。": "The stocktaking phase or version has changed; please check again.",
  "盘点范围、负责人或截止时间无效。": "Invalid stocktaking scope, assignee or cutoff time.",
  "盘点编号重复或录入无效；更正请关联原观察记录。": "Duplicate or invalid count entry; corrections must reference the original observation.",
  "清点时间须在快照开始后，且不能晚于当前时间。": "The observation time must be after the snapshot and not in the future.",
  "实盘毛重须大于0.0025吨，最多4位小数。": "Actual gross weight must exceed 0.0025 MT with at most four decimal places.",
  "原观察记录已更正或更正依据缺失。": "The original observation has already been corrected or the correction reason is missing.",
  "必须由未参与创建或清点的授权人员复核审批。": "An authorized person independent of creation and counting must review this task.",
  "请完成清点、处理重复与流转核查，并填写差异原因。": "Complete counting, resolve duplicates and movement checks, and provide difference reasons.",
  "差异处理尚未完成或调整单尚未审批生效。": "Difference resolution or adjustment approval is still pending.",
  "盘盈须提供合法入库或来源单据依据。": "Inventory gain requires a valid inbound or source document.",
  "重量调整必须提供实测毛重并按0.0025吨扣重计算净重。": "Weight adjustment requires measured gross weight and a 0.0025 MT packaging deduction.",
  "状态差异须在原业务流程核查，不得通过盘点强制改状态。": "Investigate status differences in their original workflow; stocktaking cannot override business states.",
  "数量、货位及重量差异须通过正式调整或有记录的复盘处理。": "Quantity, location and weight differences require formal adjustment or an audited recount.",
  "本任务须使用新版盘点复核流程。": "This task requires the current stocktaking review workflow.",
  "找不到对应的已审批差异。": "The corresponding approved difference was not found.",
  "溢短装比例须为0至100，最多4位小数。": "Quantity tolerance must be between 0 and 100 with up to four decimal places.",
  "备货月份须为YYYY-MM。": "Preparation month must use YYYY-MM.",
  "计划备货批次数须为正整数。": "Planned Lot count must be a positive integer.",
  "捆包编号已登记，请核对冲突记录。": "Bundle number is already registered; check conflicting records.",
  "铅封号已属于其他捆包或存在历史冲突。": "Seal number belongs to another bundle or has a historical conflict.",
  "已达到销售计划备货批次数上限。": "The planned Lot count limit has been reached.",
  "累计有效净重超过销售计划允许上限。": "Effective net weight exceeds the sales plan maximum.",
  "销售计划无效或已关闭。": "The sales plan is invalid or closed.",
  "请补齐溢短装比例、备货月份及计划备货批次数。": "Complete quantity tolerance, preparation month and planned Lot count.",
  "计划尚不符合最终完成条件，请核对有效占用和出库净重。": "The plan is not ready to close; check assigned and stock issue net weights."
});
TRANSLATIONS.errorKeys={
  "V27_CORRECTION_STATE_CONFLICT": "更正单或关联装车业务状态已变化，请重新核对。",
  "V27_INDEPENDENT_CORRECTION_REVIEWER_REQUIRED": "更正申请必须由其他授权人员审批核查。",
  "V27_CORRECTION_EVIDENCE_REQUIRED": "请提供车辆更正或实物退回核验依据。",
  "V27_RETURN_LOCATION_REQUIRED": "退回货物须明确进入本项目启用的临时堆存区。",
  "V27_PLAN_REOPEN_REQUIRED": "请核对正式出库状态，并先由授权人员重新开放已关闭的销售计划。",
  "V27_COUNT_STATE_CONFLICT": "盘点阶段或版本已变化，请重新核对。",
  "V27_INVALID_COUNT_SCOPE": "盘点范围、负责人或截止时间无效。",
  "V27_DUPLICATE_OR_INVALID_COUNT_ROW": "盘点编号重复或录入无效；更正请关联原观察记录。",
  "V27_INVALID_OBSERVATION_TIME": "清点时间须在快照开始后，且不能晚于当前时间。",
  "V27_INVALID_GROSS_WEIGHT": "实盘毛重须大于0.0025吨，最多4位小数。",
  "V27_INVALID_OBSERVATION_CORRECTION": "原观察记录已更正或更正依据缺失。",
  "V27_INDEPENDENT_COUNT_REVIEWER_REQUIRED": "必须由未参与创建或清点的授权人员复核审批。",
  "V27_COUNT_DIFFERENCES_REQUIRE_REVIEW": "请完成清点、处理重复与流转核查，并填写差异原因。",
  "V27_COUNT_ADJUSTMENTS_PENDING": "差异处理尚未完成或调整单尚未审批生效。",
  "V27_GAIN_DOCUMENT_REQUIRED": "盘盈须提供合法入库或来源单据依据。",
  "V27_GROSS_BASIS_REQUIRED": "重量调整必须提供实测毛重并按0.0025吨扣重计算净重。",
  "V27_USE_RELATED_WORKFLOW": "状态差异须在原业务流程核查，不得通过盘点强制改状态。",
  "V27_USE_ADJUSTMENT_OR_RECOUNT": "数量、货位及重量差异须通过正式调整或有记录的复盘处理。",
  "V27_USE_STOCKTAKE_API": "本任务须使用新版盘点复核流程。",
  "V27_DIFFERENCE_NOT_FOUND": "找不到对应的已审批差异。",
  "DUPLICATE_BUNDLE_NO": "捆包编号已登记，请核对冲突记录。",
  "DUPLICATE_SEAL_NO": "铅封号已属于其他捆包或存在历史冲突。",
  "LOT_COUNT_LIMIT_EXCEEDED": "已达到销售计划备货批次数上限。",
  "SALES_PLAN_WEIGHT_EXCEEDED": "累计有效净重超过销售计划允许上限。",
  "SALES_PLAN_REQUIRED_FIELDS_MISSING": "请补齐溢短装比例、备货月份及计划备货批次数。",
  "INVALID_QUANTITY_TOLERANCE": "溢短装比例须为0至100，最多4位小数。",
  "INVALID_PREPARATION_MONTH": "备货月份须为YYYY-MM。",
  "INVALID_PLANNED_LOT_COUNT": "计划备货批次数须为正整数。",
  "SALES_PLAN_INVALID": "销售计划无效或已关闭。",
  "SALES_PLAN_COMPLETION_NOT_READY": "计划尚不符合最终完成条件，请核对有效占用和出库净重。"
};

Object.assign(TRANSLATIONS.en,{
  "缩放": "Zoom",
  "执行只读一致性检查": "Run Read-only Consistency Check",
  "检查只生成异常清单，不会自动删除、改号或调整库存。历史冲突须依据原始记录处理。": "Checks produce findings only. They never delete records, renumber identities or adjust inventory automatically. Investigate historical conflicts using original evidence.",
  "尚未运行一致性检查": "No consistency check has run",
  "原装车单内部编号": "Original Loading Internal ID",
  "关联业务内部编号": "Related Business Internal ID",
  "业务模块": "Business Module",
  "修改依据": "Change Evidence",
  "数据库备份执行记录": "Database Backup Executions",
  "此处仅查看执行结果，不提供数据库恢复按钮。定时任务需在实际服务器配置并核对首次运行。": "Execution records only; database restore is not available here. Configure scheduling on the actual server and verify its first run.",
  "执行结果": "Execution Result",
  "备份文件": "Backup File",
  "恢复验证": "Restore Verification",
  "错误码": "Error Code",
  "装车与正式出库更正": "Loading and Posted Stock Issue Corrections",
  "新建装车或出库更正": "New Loading or Stock Issue Correction",
  "原装车单": "Original Loading Order",
  "处理类型": "Correction Type",
  "授权装车撤销": "Authorized Load Cancellation",
  "正式出库返场冲销": "Posted Stock Issue Physical Return",
  "车辆信息关联更正": "Linked Vehicle Information Correction",
  "待授权": "Pending Authorization",
  "已授权待核验": "Authorized / Pending Verification",
  "实物退回已核验": "Physical Return Verified",
  "更正记录": "Correction Record",
  "查看原装车与出库单": "View Original Loading & Stock Issue",
  "原始单据及捆包证据": "Original Document and Bundle Evidence",
  "授权更正": "Authorize Correction",
  "确认实物退回核验": "Verify Physical Return",
  "执行授权更正": "Apply Authorized Correction",
  "驳回更正": "Reject Correction",
  "更正审批历史": "Correction Approval History",
  "申请更正": "Request Correction",
  "实物退回核验": "Physical Return Verification",
  "关联装车单": "Related Loading Order",
  "退回临时堆存区": "Return Temporary Storage",
  "更正后车牌": "Corrected Vehicle Number",
  "确认实物退回，待独立现场核验": "Physical return declared; independent on-site verification required",
  "实物核查依据": "Physical Verification Evidence",
  "更正依据": "Correction Reason",
  "正式出库原单不删除。返场冲销必须经授权、实物核验及最终记账。": "The original posted stock issue is retained. Reversal requires authorization, physical return verification and final posting.",
  "提交更正申请": "Submit Correction Request",
  "原异常处理入口": "Original Exception Workflow",
  "问题总数": "Total Findings",
  "严重": "Critical",
  "高风险": "High Risk",
  "提示": "Warning",
  "异常类别": "Finding Type",
  "严重程度": "Severity",
  "关联编号": "Related Identifier",
  "核查依据": "Evidence",
  "原始关联信息": "Original Relationship Evidence",
  "检查结果": "Check Results",
  "前后数据": "Before and After Data",
  "成功": "Success",
  "失败": "Failed",
  "未执行": "Not Executed",
  "历史铅封归属冲突": "Historical Seal Ownership Conflict",
  "旧计划控制字段待补齐": "Legacy Plan Controls Required"
});

Object.assign(TRANSLATIONS.en,{
  "正式调整": "Formal Adjustment",
  "入库依据": "Inbound Evidence",
  "原业务已核查": "Original Workflow Verified",
  "关联已生效冲销或更正": "Link Applied Reversal or Correction",
  "已生效更正单内部编号": "Applied Correction Internal ID",
  "用户登录": "User Sign-in",
  "用户退出": "User Sign-out",
  "操作失败": "Operation Failed",
  "一致性检查": "Consistency Check",
  "盘点草稿": "Count Draft",
  "业务操作": "Business Operation",
  "角色权限修改": "Role Permission Change",
  "库存导出": "Inventory Export",
  "库存调整": "Inventory Adjustment",
  "出库更正": "Stock Issue Correction",
  "装车与出库": "Loading & Stock Issue",
  "角色权限": "Role Permissions",
  "捆包档案": "Bundle Record",
  "业务记录": "Business Record",
  "操作代码": "Operation Code",
  "数据重复、已占用或状态冲突：": "Duplicate, occupied or state conflict:",
  "清点结果须包含实存确认；重量仅录毛重": "Count entries require a physical presence decision; enter gross weight only",
  "分页参数无效": "Invalid pagination parameters"
});

Object.assign(TRANSLATIONS.en,{'当前货位实存':'Physical Bundles at This Location','规划锁定捆数':'Planned Reserved Bundles','规划客户':'Planned Customer','规划已知净重':'Known Planned Net Weight'});

Object.assign(TRANSLATIONS.en,{'查看关联批次':'View Related Lots'});

Object.assign(TRANSLATIONS.en,{'备货库存批次数':'Reserved Inventory Lots','货位信息标签':'Location Information Labels','按真实货位编号关联；实存数量不包含已移上车辆的货物，规划锁定数量单独列示。':'Labels reference the actual location codes. Physical counts exclude goods moved to vehicles; planned reservations are shown separately.','关闭详情':'Close Details','放大':'Zoom In','缩小':'Zoom Out','已授权调整移出':'Removed by Authorized Adjustment'});

Object.assign(TRANSLATIONS.en,{'inventory.state.IN_STOCK':'In Stock','inventory.state.OUTBOUND':'Dispatched','inventory.state.ADJUSTED_OUT':'Removed by Authorized Adjustment'});

Object.assign(TRANSLATIONS.en,{'批次编号':'Lot Number','系统日志':'System Logs','未分配':'Unassigned','月份待确认':'Month Unconfirmed','备货批次':'Reserved Lots','备货月份':'Preparation Month','业务工作台':'Business Workbench'});

Object.assign(TRANSLATIONS.en,{'年度盘点':'Annual Inventory Count','客户 / 月份 / 批次':'Customer / Month / Lot','批次数':'Lot Count','客户数量':'Customers'});

Object.assign(TRANSLATIONS.en,{'出口发运记录':'Export Shipments','计划数量（吨）':'Planned Quantity (MT)','已备货数量（吨）':'Prepared Quantity (MT)','已正式出库数量（吨）':'Issued Quantity (MT)','剩余待发数量（吨）':'Remaining to Ship (MT)','发运进度':'Shipping Progress','销售计划发运进度':'Sales Plan Shipping Progress','合同号':'Contract No.','客户名称':'Customer Name','出库单号':'Stock Issue No.','正式出库单号':'Posted Stock Issue No.','车牌号':'Truck Registration','尚未生成':'Not Generated','已生成':'Generated','生成 Packing List':'Generate Packing List','重新生成 Packing List':'Regenerate Packing List','查看 Packing List':'View Packing List','下载 Excel':'Download Excel','运输与收货信息':'Transport and Delivery Information','总捆包数':'Total Bundles','总毛重（吨）':'Total Gross Weight (MT)','总净重（吨）':'Total Net Weight (MT)','单证版本':'Document Revision','生成说明':'Generation Reason','保存运输信息':'Save Transport Information','修改原因':'Reason for Change','客户联系信息':'Customer Contact Information','收货地址':'Delivery Address','货运代理':'Forwarder','司机姓名':'Driver Name','护照号':'Passport No.','出口许可证号':'Export License No.','集装箱号':'Container No.','集装箱封签号':'Container Seal No.','挂车一':'Trailer 1','挂车二':'Trailer 2','单证生成与修改记录':'Document Revision History','查看原装车单':'Original Loading Order','查看全部关联发运记录':'View All Related Shipments','关联备货批次':'Related Preparation Lots','正式出库车辆':'Posted Vehicles','计划数量':'Planned Quantity','已备货数量':'Prepared Quantity','已正式出库数量':'Issued Quantity','剩余待发数量':'Remaining to Ship','出库开始日期':'Stock Issue Date From','出库结束日期':'Stock Issue Date To','装车 / 出库单号':'Loading / Stock Issue No.','当前范围无正式出库车辆':'No posted vehicles in the authorized scope','无匹配装车记录':'No matching loading records','生成后可在此预览Packing List。':'Generate a Packing List to preview it here.','运输信息已更新，请重新生成Packing List。下方预览仍为上次生成的版本。':'Transport information has changed. Regenerate the Packing List. The preview shows the last generated revision.','暂无正式出库车辆':'No posted vehicles yet','已知备货净重':'Known Prepared Net Weight'});

Object.assign(TRANSLATIONS.en,{'运输资料修改':'Transport Information Updated','生成Packing List':'Generate Packing List','出口运输资料修改':'Export Transport Updated','正在载入预览…':'Loading preview…','尚无生成记录':'No generated revisions yet','客户 / 合同':'Customer / Contract','捆数 / 净重（吨）':'Bundles / Net Weight (MT)','Packing List预览':'Packing List Preview'});

Object.assign(TRANSLATIONS.en,{'Packing List只能基于已正式出库且未冲销的装车单生成或下载':'Packing Lists require a posted stock issue with no applied return reversal.','运输资料版本已变化，请刷新':'Transport information has changed. Refresh the record.','单证或运输资料版本已变化，请刷新后重新生成':'The document or transport information has changed. Refresh before regenerating.','请先生成Packing List':'Generate the Packing List first.','单证文件校验失败':'Document file verification failed.','修改原因至少5个字':'Enter a change reason of at least five characters.','生成原因至少5个字':'Enter a generation reason of at least five characters.','装车记录不存在或超出授权范围':'Loading record not found or outside your authorized scope.','正式出库日期缺失，请核查原始记录':'The posted stock issue date is missing. Check the original record.','正式出库明细或原始重量缺失，不能生成Packing List：':'Posted stock issue details or original weights are missing. Cannot generate Packing List: ','原出库净重与每捆扣2.5kg规则不一致，请先核查原记录：':'The posted net weight does not match the 2.5 kg per-bundle deduction. Check the original record: '});

Object.assign(TRANSLATIONS.en,{'运输信息尚未保存，请先保存运输信息。':'Save the transport information before generating the Packing List.'});

Object.assign(TRANSLATIONS.en,{'总捆包数':'Total Bundles','未取样':'Not sampled','无需取样':'No sampling required','取样/待取样':'Sampling / Awaiting sampling','完成取样':'Sampling completed','物流经理审核离场':'Logistics Manager Departure Review','生产部经理批准正式出库':'Production Manager Final Stock Issue Approval','待生产部经理审批出库':'Pending Production Manager Approval','待物流经理审核离场':'Pending Logistics Manager Departure Review'});

Object.assign(TRANSLATIONS.en,{'已从现场地图移除，正式出库仍须完成物流审核及生产部经理审批。':'Removed from the site map; final stock issue still requires logistics review and production manager approval.','物流经理审核':'Logistics Manager Review','生产部经理审批':'Production Manager Approval','原流程经理审批':'Original Workflow Manager Approval'});

Object.assign(TRANSLATIONS.en,{'拖动缩放':'Drag to Zoom','缩放比例':'Zoom Level','缩放百分比':'Zoom Percentage','应用缩放':'Apply Zoom','点击查看捆包':'Click to View Bundles','查看捆包 →':'View Bundles →','请输入100至800之间的缩放百分比':'Enter a zoom percentage between 100 and 800'});

Object.assign(TRANSLATIONS.en,{'备货单批次号':'Preparation Order Lot Number','在库捆包':'In-stock Bundles','当前筛选范围 · 不含已出库':'Current filters · excludes stock issue stock','合同号可修正，关联客户与历史单据保持可追溯。':'Contract numbers may be corrected; customer links and business history remain traceable.','删除合同档案':'Delete Contract Record','删除说明（选填）':'Deletion Note (Optional)','合同已删除，历史关联保留。':'Contract deleted; historical links are retained.','合同已删除，业务历史已保留':'Contract deleted; business history retained','删除后从合同档案列表移除，不再用于新销售计划。关联单据和历史记录保留。':'Removed from the contract list and unavailable to new sales plans. Linked documents and history are retained.'});

Object.assign(TRANSLATIONS.en,{'库存明细':'Inventory Details','当前筛选结果 · 库存明细 · 净重单位：吨':'Current filters · Inventory details · Net weight in MT','分配客户':'Assigned Customer','批次号':'Lot Number','数据库库存明细，点击列标题排序':'Database inventory details; click column headings to sort'});

Object.assign(TRANSLATIONS.en,{'统计仅计在库；明细与导出按当前筛选条件显示，可包含已出库记录。':'Statistics include in-stock inventory only; details and exports follow the current filters and may include stock issue records.'});

const returnRecheckErrors={
 V27_RETURN_PREPARED_BLOCKED:['原备货货位、捆包重量、铅封或库存占用未通过核验，无法退回已备货待装车。','The original storage location, weights, seals or stock assignments could not be verified for a return to prepared stock.'],
 V27_RETURN_PREPARED_CONFIRMATION:['请确认实物已退回原备货货位，且净重及铅封与原单一致。','Confirm that the goods are back in their original preparation locations with matching net weights and seals.'],
 V27_RETURN_RECHECK_PENDING:['已有重新核验待审批，请刷新更正记录。','A reverification is awaiting approval. Refresh the correction.'],
 V27_RETURN_RECHECK_STALE:['库存流水、货位或原备货单已变化，请刷新后重新核验。','The stock history, location or original preparation changed. Refresh and reverify.'],
 V27_RETURN_RECHECK_MEASUREMENTS:['请确认核验，并逐捆填写与退回记录一致的实物货位和净重。','Confirm the verification and enter the recorded return location and matching physical net weight for each bundle.'],
 V27_RETURN_RECHECK_RESTORE_BLOCKED:['恢复时发现库存或销售计划约束冲突，请核对原备货单后重试。','A stock or sales plan constraint prevented restoration. Check the original preparation and retry.'],
 V27_RETURN_RECHECK_SCOPE:['该更正记录超出你的仓库或客户授权范围。','This correction is outside your warehouse or customer scope.']
};
for(const [code,[zh,en]] of Object.entries(returnRecheckErrors)){
 TRANSLATIONS.errorKeys[code]=zh;
 TRANSLATIONS.en[zh]=en;
}
Object.assign(TRANSLATIONS.en,{
 '请选择有效的出口许可证后再创建装车计划':'Select a valid export license before creating the loading plan',
 '原装车计划尚未完成冲销或与当前销售计划不一致':'The original loading plan has not been reversed or belongs to a different sales plan'
});
