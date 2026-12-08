'use strict';
// Extends the existing catalog; one language state and one DOM translator are retained.
Object.assign(TRANSLATIONS.en,{
 '重新备货（更正重量）':'Reopen Preparation (Correct Weight)',
 '物流审核通过':'Approve Logistics Review',
 '物流审核退回':'Return Logistics Review',
 '重选捆包':'Reselect Bundles',
 '保留原出库、返厂冲销及备货流水。重选后须重新提交备货审核。':'The original Stock Issue, return reversal and preparation records are kept. Submit the reselected bundles for preparation review.',
 '撤销备货':'Cancel Preparation',
 '按原计划重选捆包':'Reselect Bundles for the Original Plan',
 '撤回备货审核':'Withdraw Preparation Review',
 '撤销本次备货并重选捆包':'Cancel Preparation and Reselect Bundles',
 '确认撤回':'Confirm Withdrawal',
 '确认撤销':'Confirm Cancellation',
 '确认撤销并重选':'Cancel and Reselect',
 '备货捆数':'Preparation Bundles',
 '已检斤捆数':'Weighed Bundles',
 '规划堆存货位':'Planned Storage Location',
 '撤销原因':'Reason for Cancellation',
 '已停止原备货作业':'The prior preparation work has stopped',
 '已逐捆核实当前实物位置':'Verified each bundle’s actual location',
 '现场作业及位置核实说明':'Work and Location Check Notes',
 '撤回后恢复备货作业，保留现有捆包和货位锁定。':'Resume preparation with the current bundle and location reservations.',
 '确认后从原备货计划进入选货。原作业记录保留。':'Select bundles for the original plan after confirmation. The previous attempt stays in history.',
 '系统按核对结果释放备货锁定，捆包仍在当前实物货位。':'Eligible reservations are released. Bundles stay at their actual locations.',
 '本备货单的最终审核已生效，请按整批撤销流程办理。':'Final approval is in effect. Use whole-batch reversal.',
 '已有装车匹配或装车记录，请先核对装车状态。':'Loading matches or records exist. Verify the loading status first.',
 '本备货单已有待审核的整批撤销申请，请先处理该申请':'Review the pending whole-batch reversal request first',
 '捆包仍在实验室取样，请先登记返回并重新打包。':'Record the return and repacking of any bundles still being sampled.',
 '有捆包的实际货位待定位或已停用，请先核实货位。':'Verify any unlocated bundles or inactive storage locations.',
 '请由有撤销权限的创建人或备货审核人办理。':'An authorized creator or preparation reviewer can cancel this order.'
});
Object.assign(TRANSLATIONS.en,Object.fromEntries(`
产品仓储管理系统=Product WMS
穆松尼项目产品仓储管理系统首页=Musonoi Project Product WMS Home
业务导航=Business Navigation
系统设置=System Settings
不可配置权限=Permissions Outside This Role
库存查询与库存地图=Inventory and Stock Map
库存与地图查看=View Inventory and Stock Map
备货创建、取样、检斤、铅封及提交=Create Preparation, Sample, Weigh, Seal and Submit
备货审核及授权更正=Review Preparation and Authorize Corrections
入库创建、编辑及提交=Create, Edit and Submit Inbound Receipts
入库审核=Review Inbound Receipts
装车创建、编辑及确认离场=Create and Edit Loading Orders; Confirm Departure
装车审核=Review Loading Orders
员工账号及密码管理=Manage Employee Accounts and Passwords
角色权限配置=Configure Role Permissions
库存调整待核查=Inventory Adjustment Pending Verification
公共临时堆存区，可共存多个入库批次；实物数量按数据库统计=Public temporary storage supports multiple inbound batches; physical quantities come from the database
公共区域，不参与单Lot独占=Public area; not subject to exclusive Lot reservation
创建Lot时实物可留在P5；主管审核并确认归位后才更新正式货位。未知重量不推算。=Goods may remain in P5 when a Lot is created. The formal location is updated only after supervisor approval and placement confirmation. Unknown weights are not estimated.
释放分配不会自动移动实物；主管审核时统一确认规划货位归位。=Releasing an allocation does not move goods. The supervisor confirms placement at the planned location during review.
提交状态未知：请求超时或网络中断；请保留原幂等键，重新查询操作结果。=Submission status is unknown because the request timed out or the network disconnected. Retain the original idempotency key and query the operation result.
请求超时或网络中断；未联网查询到实时库存，请重新查询。=The request timed out or the network disconnected. Live inventory could not be queried; please retry the query.
服务处理失败，请联系管理员；提交结果请查询确认。=The service could not process the request. Contact an administrator and query the result before resubmitting.
错误编号=Error ID
请求参数无效=Invalid request parameters
数据重复、已占用或状态冲突=Duplicate data, reservation or workflow conflict
铅封号可能重复，请核对实验室记录=Seal number may be duplicated; verify the laboratory records
页码无效=Invalid page number
本Lot曾通过审核，禁止普通撤销=This Lot was previously approved; ordinary revocation is prohibited
已有装车流程记录，禁止普通撤销=Loading history exists; ordinary revocation is prohibited
捆包仍在实验室取样，须先登记返回并重新打包=Bundles are still in laboratory sampling. Record their return and repacking first
只允许创建人撤回；普通操作员只能撤销自己创建的Lot=Only the creator may withdraw a submission; operators may revoke only their own Lots
规划货位必须是启用的地图货位=The planned location must be active and mapped
规划货位存在其他客户实物或有效Lot规划占用=The planned location holds another customer's goods or an active Lot reservation
规划货位数量或已知净重超过容量=Planned bundle count or known net weight exceeds location capacity
Lot锁定状态冲突=Lot reservation state conflict
锁定历史不可覆盖=Reservation history cannot be overwritten
只有经理正式出库或专门取消可释放Lot=A Lot may only be released by final stock issue approval or an authorized cancellation
该捆包取样须在所属Lot作业内登记=Record sampling within the bundle's Lot workflow
规划货位不属于该项目=The planned location does not belong to this project
捆包已占用或存在业务冲突=The bundle is reserved or has a business conflict
Lot捆包与规划货位需属于同一仓库=Lot bundles and planned location must belong to the same warehouse
只允许在备货作业/整改期间修改，或版本已变化=Changes require an active preparation or rectification stage and a current version
捆包已不属于本Lot有效作业=The bundle is no longer active in this Lot
取样标记须为布尔值=The sampling flag must be boolean
已经发生取样的记录不可抹除；请走授权更正=Existing sampling records cannot be erased; use an authorized correction
取样须依次待取样→取样中→已返回→最终检斤，不能跳步=Sampling must follow Awaiting Sampling, In Progress, Returned, then Final Weighing; stages cannot be skipped
返回时须确认已完成重新打包=Confirm repacking when recording the return
取样捆包须先返回并重新打包后才能最终检斤=Sampled bundles must return and be repacked before final weighing
毛重与扣包后净重须大于零=Gross weight and net weight after packaging deduction must be positive
Lot版本或流程冲突=Lot version or workflow conflict
主管不能审核自己创建的Lot=Supervisors cannot approve their own Lots
只有作业中或整改Lot可提交审核=Only active preparation or rectification Lots can be submitted
只允许审核待审核Lot=Only Lots pending review can be reviewed
主管须确认全部捆包检斤完成且已归位=The supervisor must confirm that all bundles are weighed and placed
仍有捆包在实验室取样，不可释放；须先确认返回重新打包=Bundles remain in laboratory sampling and cannot be released. Confirm their return and repacking first
已有取样/检斤事实，须核实全部捆包当前状态并填写观察说明=Sampling or weighing history exists. Verify the current state of every bundle and record observations
已有有效装车占用，不可取消=Active loading reservations prevent cancellation
编号须为MUS-YYYY-DDD-至少两位非全零序号，保留前导零=Bundle numbers require MUS-YYYY-DDD followed by at least two non-zero sequence digits; leading zeros are retained
生产入库批次/客户/临时区不匹配=Production inbound batch, customer or temporary area does not match
仅可修改当前版本待审核装车单；已审核单须走正式纠正流程=Only the current version of a loading order pending review may be edited. Approved orders require formal correction
仅原创建人可纠正并重提已驳回装车单=Only the original creator can correct and resubmit a rejected loading order
仅可纠正并重提已驳回装车单=Only rejected loading orders can be corrected and resubmitted
规划货位已被Lot锁定或仍有现场实物，不可选择=The planned location is reserved by a Lot or still holds physical stock
完成最终检斤后才可确认铅封=Complete final weighing before confirming the seal
Lot版本或作业状态冲突=Lot version or operation state conflict
Lot版本已变化，请核对最新数据，未覆盖已有录入=The Lot version changed. Review the latest data; existing entries were not overwritten
缺少有效铅封号或需重新确认铅封=A valid seal number is missing or the seal requires reconfirmation
Lot规划货位独占锁定失效=The Lot's exclusive planned location reservation is no longer valid
版本冲突，或正整数片数及更正原因缺失=Version conflict, or a positive integer sheet count and correction reason are required
取样/复磅后须重新确认铅封=Reconfirm the seal after sampling or reweighing
未重新取样；沿用有效检斤和铅封，不代替新Lot取样=No resampling. Existing weighing and seal records are reused and do not replace sampling for the new lot.
有效Lot必须持有唯一规划货位锁定=An active Lot must hold a unique planned location reservation
装车前须完成有效检斤与铅封，历史已审核Lot可授权补录=Complete valid weighing and seals before loading. Previously approved Lots may use authorized entry
仅可授权更正已备货且未被装车占用的捆包；版本及原因必须有效=Authorized correction requires a prepared, unloaded bundle, a current version and a valid reason
Lot状态/版本已变化，请刷新核对；不覆盖已有审批=Lot state or version changed. Refresh and verify; existing approvals are not overwritten
只能撤销自己创建的Lot，或由授权物流主管处理=Only the Lot creator or an authorized logistics supervisor may revoke it
已审核或进入装车流程的Lot禁止普通撤回/撤销，请走既有授权业务流程=Approved Lots or Lots with loading history cannot use ordinary withdrawal or revocation. Use the existing authorized workflow
仅创建人可以撤回待审核Lot；主管可按原权限驳回待整改=Only the creator may withdraw a Lot pending review. Supervisors may reject it for rectification
待审核Lot必须先撤回审核；仅作业中或待整改可以撤销=Withdraw a pending review first. Only active preparation or rectification Lots may be revoked
请确认已停止原备货作业，并核实全部捆包当前实物位置=Confirm that preparation work has stopped and verify every bundle's actual position
仍有捆包在实验室取样中，须先登记返回并重新打包，不能自动撤销=Bundles remain in laboratory sampling. Record return and repacking first; automatic revocation is prohibited
捆包锁定、实物或装车/调整状态存在冲突，整单未撤销=Bundle reservations, physical state, loading or adjustment state conflict. The entire revocation was rejected
已经发生检斤、取样、铅封或移位，请填写现场作业及位置核实说明=Weighing, sampling, seal or movement history exists. Enter site operation and position verification notes
请选择已在现场图定位的有效正式货位；P5临时堆存区及未定位货位不可独占=Select an active mapped formal location. P5 temporary storage and unmapped locations cannot be reserved exclusively
存在未定位或停用的实际货位，须先核查位置，整单未撤销且未释放任何锁定=An actual location is unmapped or inactive. Verify the positions first; nothing was revoked or released
未分配取样中=Unallocated / Sampling in Progress
管理员会话或权限已失效=Administrator session or permission is no longer valid
地图只读；数量取现有捆包/备货/装车关系。已装车未离场计入厂内总量，在车辆区单独计入，不重复计入普通货位。未知历史毛重不推算。受限账号仅展示授权库存，不据此判断空位或剩余容量。=Read-only map based on existing bundle, preparation and loading records. Loaded goods awaiting departure count in on-site totals and are shown separately in the vehicle area. Unknown historical gross weights are not estimated. Restricted accounts see only authorized stock; vacancy and remaining capacity cannot be inferred.
以下为Lot规划，实物仍按当前确认位置计数。虚线图格仅提示规划，不增加该格实物数量。=The following shows Lot planning. Physical quantities remain at confirmed locations. Dashed cells indicate plans and do not add physical stock to those cells.
未定位或无效的历史货位已从现场图和新Lot正式货位选择中隐藏；相关库存与历史保留，可在库存查询中核查。=Unmapped or invalid historical locations are hidden from the site map and new Lot location choices. Their inventory and history are retained for review in Inventory.
以下库存不重复计入普通货位；装车点文字按既有单据展示，未匹配地图装车点时不猜测坐标。=The following stock is not duplicated in ordinary locations. Loading point names come from existing documents; coordinates are not guessed when no map link exists.
当前授权范围无待审批离场货物=No departed goods awaiting approval in the authorized scope
创建Lot立即锁定 → 分阶段取样与检斤 → 全部完成后提交主管审核。规划货位在主管确认归位后成为正式货位。=Create a Lot to reserve bundles, perform sampling and weighing in stages, then submit for supervisor review. The planned location becomes actual only after supervisor confirmation of placement.
客户及合同由销售计划自动带出，不可手工改客户。=The customer and contract come from the sales plan. The customer cannot be changed manually.
规划货位并非已确认实际货位；无需逐捆填写位置。创建前勾选及取样标记不锁定。=The planned location is not a confirmed physical position. Individual positions need not be entered. Selecting bundles and sampling flags before creation does not reserve stock.
表头全选作用于当前筛选结果的所有页，最多500捆；搜索和翻页保留其他选择。=The header selects all matching pages, up to 500 bundles. Searching and pagination retain other selections.
状态筛选=Workflow Filter
来自信息总览的授权状态明细，按同一截止时点和数据范围统计。=Authorized workflow details from Overview, using the same cutoff and data scope.
清除状态筛选=Clear Workflow Filter
账户管理=Account Management
账号管理=Accounts
角色与权限=Roles and Permissions
系统管理员=System Administrator
物流经理=Logistics Manager
物流现场主管=Logistics Site Supervisor
物流操作员=Logistics Operator
生产管理部=Production Management Department
所属角色=Role
编辑账号=Edit Account
删除账号=Delete Account
恢复账号=Restore Account
新建账号=Create Account
搜索账号=Search Accounts
用户名或显示名称=Username or display name
全部角色=All roles
未删除账号=Unarchived accounts
已删除=Deleted
全部账号=All accounts
员工账号列表=Employee accounts
创建时间=Created At
最近登录时间=Last Login
当前筛选无账号=No accounts match these filters
显示名称=Display name
初始密码=Initial password
授权项目范围=Authorized projects
再次输入用户名=Re-enter username
删除原因=Deletion reason
确认删除账号=Confirm Account Deletion
维护员工账号及五角色权限。删除采用归档方式，业务历史完整保留。=Manage employee accounts and five-role permissions. Deleted accounts are archived; business history is retained.
现有数据范围保持不变。角色变更将撤销该账号旧会话。=Existing data scopes remain unchanged. Changing roles revokes this account's sessions.
设置新密码后旧会话立即失效，请安全交付密码。=Setting a new password revokes old sessions. Deliver the password securely.
删除后无法登录，历史业务和审批记录完整保留。=The account will lose access. Business and approval history will be retained.
关联待办=Linked pending work
已核查待办，理解不会转移审批历史=I have checked pending work and understand approval history will not be reassigned
账号已保存=Account saved
账号状态=Account status
选择角色=Select role
已授权权限项=Granted permissions
不可配置=Not configurable
历史角色=Historical role
创建及编辑=Create and edit
业务审核=Review business documents
释放锁定=Release reservations
正式审批=Final approval
取消审批=Approve cancellation
门岗核验=Gate verification
装箱确认=Packing confirmation
监督复核=Supervisory review
打印标签=Print labels
其他授权业务=Other authorized operations
权限变化影响该角色全部账号，并撤销旧会话。不可突破角色授权上限。=Changes affect all accounts in this role and revoke their sessions. Role permission limits cannot be exceeded.
管理员核心权限受保护=Core administrator permissions are protected
有未保存的权限修改=There are unsaved permission changes
请先保存或恢复未保存修改=Save or discard unsaved changes first
恢复未保存修改=Discard unsaved changes
保存权限=Save Permissions
仅系统管理员可以管理账号=Only system administrators can manage accounts
账号参数无效=Invalid account parameters
密码须为10–48个字符=Password must contain 10–48 characters
请选择现有五角色之一=Select one of the five supported roles
请输入有效显示名称=Enter a valid display name
至少选择一个授权数据范围=Select at least one authorized data scope
数据范围超出管理员授权=Data scope exceeds the administrator's authority
数据范围无效=Invalid data scope
账号状态筛选无效=Invalid account status filter
用户名已存在；已删除账号请使用恢复=Username already exists; restore the archived account instead
账号已删除，请先恢复=Account is deleted; restore it first
不能移除自身管理员权限或数据范围=You cannot remove your own administrator permissions or data scope
必须保留至少一个有效管理员=At least one active administrator must remain
不能删除当前登录账号=You cannot delete the account currently signed in
请确认用户名并填写删除原因=Confirm the username and enter a deletion reason
账号仍有关联待办，请核查并明确确认；审批历史不会转移=The account has pending work. Check and explicitly acknowledge it; approval history will not be reassigned
账号未删除=Account is not deleted
按入库、在库、出库流程查看当前授权范围。=View inbound, on-hand and stock issue operations within your authorized scope.
进入库存查询=Open Inventory
统计期间与数据范围=Period and data scope
统计开始日期=Period start date
统计期间=Period
现场与业务状态截至=Inventory and workflow snapshot as of
期间早于可追溯历史起点，仅展示可验证区间；不推算缺失历史。=The period starts before traceable history. Only the verifiable interval is shown; missing history is not estimated.
本期已审核入库=Inbound This Period
当前待审核入库单=Current Pending Inbound Receipts
当前现场库存=Current On-site Inventory
现场已知净重合计=Known On-site Net Weight
未完成检斤=Weighing Incomplete
当前可备货=Available for Preparation
备货作业中或已备货=In Preparation or Prepared
包含已装车待离场，排除已离场待审批。未知重量不按零计入。=Includes loaded goods awaiting departure; excludes departed goods awaiting approval. Unknown weights are not treated as zero.
按审核通过并完成入库记账时间统计，待审核及驳回单不计入。=Counted by approved and posted inbound time. Pending and rejected receipts are excluded.
本期正式出库=Stock Issue This Period
本期正式出库净重=Stock Issue Net Weight This Period
已离场待正式出库审批=Departed / Pending Stock Issue Approval
仅最终审批并完成出库记账计入本期出库，车辆离场不提前记账。=Only final approval and posting count as stock issue. Vehicle departure alone does not post stock issue stock.
当前状态按捆唯一分类；待审核入库使用单据数，已出库另列历史范围。=Current states classify each bundle once. Pending inbound counts receipts; completed stock issue history is shown separately.
入库阶段=Inbound Stage
备货阶段=Preparation Stage
装车及出库阶段=Loading & Stock Issue Stage
已入库、可备货=Received / Available for Preparation
其他有效锁定=Other Active Reservations
已审核待离场=Approved / Awaiting Departure
已离场待出库审批=Departed / Pending Stock Issue Approval
已离场待纠正=Departed / Correction Required
历史装车待核查=Historical Loading / Verification Required
账面口径、历史状态与趋势=Ledger Scope, Historical States and Trends
截至时点账面库存=Ledger Inventory at Snapshot
历史累计已出库=Cumulative Historical Stock Issue
其他历史状态=Other Historical States
本期入库和本期出库是期间发生量，现场库存是时点存量，不直接加减。历史重量不完整时仅显示已知合计。=Inbound and stock issue are period flows; on-site inventory is a point-in-time balance. They are not directly reconciled by addition and subtraction. Only known historical weights are totalled.
下列为既有正式库存账趋势，包含已离场待审批差异；不作为现场实物重量。=The following existing ledger trend includes departed goods pending approval. It does not represent on-site physical weight.
捆包业务状态=Bundle Workflow Status
备货作业中=Preparation in Progress
已备货待装车=Prepared / Awaiting Loading
在库=On-hand Inventory
业务状态筛选无效=Invalid workflow state filter
捆包片数=Sheets per Bundle
库存总片数=Total Inventory Sheets
片数=Sheets
总片数=Total Sheets
片=Sheets
未录入=Not recorded
待检斤=Awaiting Weighing
铅封号=Seal No.
公共新生产捆包堆存区，可共存多个入库批次；实物数量按数据库统计=Public New Production Bundles Stock Area supports multiple inbound batches; physical quantities come from the database
请选择已在现场图定位的有效正式货位；P5新生产捆包堆存区及未定位货位不可独占=Select an active mapped formal location. P5 New Production Bundles Stock Area and unmapped locations cannot be reserved exclusively
新生产捆包堆存区=New Production Bundles Stock Area
公共新生产捆包堆存区=New Production Bundles Stock Area
新生产捆包堆存区自动指定；生产批次自动解析，无重量录入。=The New Production Bundles Stock Area is assigned automatically. Production batches are parsed automatically; no inbound weight entry.
公共新生产捆包堆存区，可共存多个入库批次；实物数量按数据库统计。=Public New Production Bundles Stock Area supports multiple inbound batches. Physical quantities are read from the database.
临时堆存区=Temporary Storage Area
公共临时堆存区=Public Temporary Storage Area
规划堆存货位=Planned Storage Location
已释放=Released
无需取样=Not Required
取样标记=Sampling Required
授权补录=Authorized Entry
待铅封=Seal Required
更正片数=Correct Sheets
更正铅封=Correct Seal
已知重量=Known Weight
取样进度=Sampling Progress
仅授权视图=Authorized View Only
待纠正=Correction Required
待完整填写=Complete All Fields
净重须大于=Net weight must exceed
物流经理批准正式出库=Stock Issue approved by the logistics manager
更正说明=Correction Note
待取样=Awaiting Sampling
请选择统一规划货位=Select a shared planned location
已知毛重=Known Gross Weight
驳回待整改（保留锁定）=Reject for Rectification (Keep Reservations)
已返回并重新打包=Returned and Repacked
登记返回=Record Return
规划货位=Planned Location
原始备货捆数=Original Preparation Bundles
已存在检斤、取样、铅封或移位记录，撤销后全部保留=Existing weighing, sampling, seal and movement records will all be retained after revocation
已规划锁定=Reserved for Planning
已正式占用=Occupied
核实及更正原因=Verification and Correction Reason
作业=Operations
另有=Additional
捆未录入=Bundles Not Recorded
现场已知净重=Known On-site Net Weight
待确认=Pending Confirmation
悬停重量可查看完整精度，导出统一四位小数，数据库保留历史原始精度。=Hover over weights for full precision. Exports use four decimal places; original historical precision is retained in the database.
操作数据会持久保存=Changes are saved persistently
业务记录持久保存，操作及审批均有审计。=Business records are persistent. Operations and approvals are audited.
生效日期=Effective Date
有效期按刚果金业务日期=Validity follows the DRC business date
由服务器判定=Determined by the server
停用或到期后不能新增备货，历史记录继续保留。=Disabled or expired contracts cannot be used for new preparation. Historical records are retained.
新计划与新备货必须使用有效合同；合同号与客户关系建立后不可替换。=New plans and preparation require a valid contract. Contract number and customer cannot be replaced once linked.
到期、停用不删除既有业务历史。=Expiration and disabling retain existing business history.
连接中断后，页面已显示数据仅供参考，不是实时库存。=After disconnection, displayed data is for reference and is not live inventory.
只保留查询凭据，不缓存库存或离线自动提交。=Only lookup receipts are retained; inventory is not cached and offline operations are not submitted automatically.
毛重单位：吨，最多四位小数。=Gross weight is in tonnes, with up to four decimal places.
每捆固定扣包=Fixed packaging deduction per bundle
包装重量（吨）=Packaging Weight (t)
库存流水与全流程历史=Inventory Transactions and Workflow History
混放=Mixed Storage
正在读取数据库库存与货位=Loading inventory and locations from the database
有效备货客户优先，否则货权客户=Active preparation customer takes precedence; otherwise the stock owner
点击区域放大；缩放后可在图内滑动=Select a region to zoom; pan within the zoomed map
每格：货位=Each cell: Location
客户简称=Customer Abbreviation
公共临时区=Public Temporary Area
货位占用为授权实存口径，库存重量为当前筛选口径。=Location occupancy reflects authorized physical stock; weight reflects current filters.
未关联图格=Unlinked Map Cells
未定位主数据货位=Unmapped Master Locations
捆缺少历史毛重，已知毛重小计=Bundles have no historical gross weight; known gross subtotal
合计不推算=Totals are not estimated
图纸来源=Drawing Source
已校核布局=Verified Layout
图上尺寸为绘图坐标，不是实测导航。=Drawing dimensions are plotting coordinates, not surveyed navigation.
混放异常=Mixed-storage Exception
无普通堆场占用=No Ordinary Yard Occupancy
集装箱装车点=Container Loading Point
此图格尚未关联现有货位主数据。=This map cell has no linked master location.
库存及空置状态未知，不能认定为空货位。=Inventory and vacancy are unknown; this cannot be treated as an empty location.
请管理员按现场核实后配置关联。=An administrator must verify the site before configuring the link.
未定位到现场图的货位=Locations Not Mapped to the Site Drawing
历史混放异常=Historical Mixed-storage Exception
无未定位货位=No Unmapped Locations
已从现场地图移除，正式出库仍等待物流经理审批。=Removed from the on-site map; final stock issue approval by the logistics manager is still pending.
当前授权范围无待审批离场货物。=No departed goods awaiting approval in the authorized scope.
这里不会确认装车、出库或离场。=This view does not confirm loading, stock issue or departure.
图纸目录=Drawing Catalog
仅汇总当前筛选的普通货位库存，车辆区单列。=Totals cover ordinary locations matching the filters. Vehicle areas are listed separately.
尚未关联现场区域=Not Linked to a Site Region
授权视图=Authorized View
仅授权库存，不据此判断空位和剩余容量。=Authorized stock only; do not infer vacancy or remaining capacity.
当前授权实存=Authorized Physical Stock
最大捆数=Maximum Bundles
最大净重=Maximum Net Weight
当前筛选没有授权普通货位库存。=No authorized ordinary-location stock matches the filters.
无效十进制重量=Invalid Decimal Weight
毛重输入精度错误：最多=Invalid gross weight precision: maximum
毛重须大于=Gross weight must exceed
位小数=Decimal Places
已审核/待离场=Approved / Awaiting Departure
已离场/待出库审批=Departed / Pending Stock Issue Approval
已离场/待纠正=Departed / Correction Required
入库不录重量，审核确认后按捆数入账；毛重和净重将在备货时检斤。=Inbound does not record weight. Approval posts the bundle quantity; gross and net weights are recorded during preparation.
历史未录入=Not Recorded Historically
历史已释放=Historical Release
选择计划后加载可备货捆包=Select a plan to load available bundles
实际移动确认=Confirm Physical Movement
保持实际货位=Keep Actual Location
已实际移动=Physically Moved
待填写=Entry Required
审核意见=Review Note
驳回并释放锁定=Reject and Release Reservations
查看地图=View Map
确认现场已实际移动=Confirm Goods Have Physically Moved
请选择已审核且有剩余捆包的=Select an approved lot with remaining bundles
含缺失片数=Includes Missing Sheet Counts
已占用/出库=Occupied / Stock Issue
剩余可装=Remaining Loadable
请选择本车实际装载的捆包=Select the bundles actually loaded on this vehicle
已离场待审批货物单独隔离=Departed Goods Awaiting Approval Are Isolated
提交更正说明并重新审批=Submit Correction Note for Reapproval
驳回待纠正（保持离场隔离）=Reject for Correction (Keep Departure Isolation)
经理审批=Manager Approval
审批意见=Approval Note
临时堆存区自动指定；生产批次自动解析，无重量录入。=The temporary storage area is assigned automatically. Production batches are parsed automatically; no inbound weight entry.
已驳回/待整改=Rejected / Rectification Required
已返回/已重新打包=Returned / Repacked
加入备货=Added to Preparation
检斤重量录入/修订=Weighing Entered / Revised
取样进度更新=Sampling Progress Updated
取样标记调整=Sampling Selection Changed
驳回待整改=Rejected for Rectification
主管授权更正=Supervisor-authorized Correction
无先前记录=No Previous Record
已记录=Recorded
毛重=Gross Weight
净重=Net Weight
铅封已确认=Seal Confirmed
铅封待确认=Seal Awaiting Confirmation
登记铅封号=Record Seal
铅封号失效=Seal Invalidated
继承检斤记录=Inherit Weighing
返厂冲销恢复备货=Restore Preparation After Return
释放未装车余捆=Release Unloaded Bundles
余捆返回堆存区=Return Remaining Bundles to Stock Area
需要取样=Sampling Required
立即锁定=Reserve Immediately
分阶段取样与检斤=Staged Sampling and Weighing
历史释放=Historical Release
已选择=Selected
已知净重=Known Net Weight
全选或取消当前筛选结果=Select or Clear All Matching Results
全选筛选结果=Select All Matching Results
不自动迁移或重建历史锁定=Historical Reservations Are Not Migrated or Rebuilt Automatically
主管已确认归位=Placement Confirmed by Supervisor
规划，不表示已实际归位=Planned; Physical Placement Not Yet Confirmed
总捆数=Total Bundles
已返回待检斤=Returned / Awaiting Weighing
完成比例=Completion
总重=Total Weight
作业说明=Operation Note
确认全部捆包已完成检斤并归位=Confirm All Bundles Have Been Weighed and Placed
查看实物与规划地图=View Physical and Planning Map
作业记录（最近=Operation History (Latest
条，历史不覆盖=Records; History Is Retained
变更前后=Before and After
并释放规划及锁定=And Release Planning and Reservations
不删除已发生的取样或检斤历史。=Existing sampling and weighing history is retained.
实验室取样中的捆包必须先返回。=Bundles being sampled in the laboratory must return first.
已核实全部捆包当前真实状态及所在位置=I have verified the actual current state and position of every bundle
返回作业=Back to Operations
返回历史取样=Back to Historical Sampling
返回备货=Back to Lot Preparation
机构=Organization
规划/备货中=Planned / In Preparation
规划堆存占用=Planned Storage Reservations
规划捆数=Planned Bundles
待审批数量加载失败，请重新查询=Pending approvals could not be loaded; retry the query
生产入库、审核与片数登记=Production Inbound, Approval and Sheet Counts
优先展示待审批，当前筛选最近=Pending Approvals First; Latest Matching
撤回审核=Withdraw Review Submission
已停止原备货作业=Original Preparation Work Has Stopped
已逐捆核实当前实物位置=Actual Position Verified for Every Bundle
现场作业及位置核实说明=Site Operations and Position Verification Note
撤回备货审核=Withdraw Preparation Review Submission
确认撤回=Confirm Withdrawal
已撤回审核，捆包及货位继续锁定=Review submission withdrawn; bundles and locations remain reserved
公共临时堆存区，可共存多个入库批次；实物数量按数据库统计。=Public temporary storage supports multiple inbound batches. Physical quantities are read from the database.
正在读取=Loading
独占=Exclusive
未知重量不推算=Unknown Weights Are Not Estimated
查看临时区库存=View Temporary Area Inventory
存在待重新分配实物=Physical Stock Awaits Reallocation
一键保存全部检斤=Save All Weighing Entries
确认全部捆包已最终检斤、铅封且完成规划货位归位=Confirm Final Weighing, Seals and Placement for All Bundles
授权更正（未装车）=Authorized Correction (Not Loaded)
作业与释放历史=Operation and Release History
原始=Original
已确认铅封=Confirmed Seals
原始备货已知毛重=Original Preparation Known Gross Weight
有效分配已知毛重=Active Allocation Known Gross Weight
当前录入预览=Current Input Preview
条输入精度或重量无效=Entries Have Invalid Precision or Weight
捆有未保存修改=Bundles Have Unsaved Changes
待最终检斤=Final Weighing Required
检斤与铅封完成=Weighing and Seal Complete
铅封号不能为空=Seal Number Is Required
没有可保存的修改，空白毛重保持待检斤=No changes to save; blank gross weights remain unweighed
检斤与铅封已保存=Weighing and Seals Saved
检斤及铅封状态=Weighing and Seal Status
原铅封=Original Seal
需重新确认=Reconfirmation Required
保存检斤与铅封=Save Weighing and Seals
请先保存当前检斤和铅封修改，再执行业务审批。=Save current weighing and seal changes before performing approval actions.
请填写取消原因及核实观察说明。=Enter the cancellation reason and verified observations.
确认已核实全部捆包的当前真实状态及所在位置？取消将保留所有历史。=Have you verified the current actual state and position of every bundle? Cancellation retains all history.
当前片数=Current Sheet Count
保留原值、修改人、时间和原因；不改写历史装车快照。=Original values, actor, time and reason are retained. Historical loading snapshots are not rewritten.
保存授权更正=Save Authorized Correction
货位独占与实物状态=Location Exclusivity and Physical Status
空闲=Available
待重新分配=Awaiting Reallocation
释放分配不等于实物已移动。=Releasing an allocation does not move physical goods.
当前普通货位实物=Current Physical Stock in Ordinary Locations
片数与铅封历史=Sheet Count and Seal History
更正=Correction
仅限已备货且未被装车占用的捆包。=Only prepared bundles without loading reservations are eligible.
必须核实最终检斤及现场铅封，历史装车快照不改写。=Verify final weighing and physical seals. Historical loading snapshots are not rewritten.
张=Receipts
单=Documents
捆=Bundles
入库=Inbound
出库=Stock Issue
返回=Back
编辑=Edit
区=Region
格=Cells
`.trim().split('\n').map(x=>{const i=x.indexOf('=');return [x.slice(0,i),x.slice(i+1)];})));

Object.assign(TRANSLATIONS.en,{
  "吨": "MT",
  "新建备货单": "New Lot Preparation",
  "新建入库单": "New Stock Entry",
  "已知库存净重": "Known Inventory Net Weight",
  "本期正式出库批次数": "Stock Issue Batches This Period",
  "本期正式出库捆包数": "Stock Issue Bundles This Period",
  "批": "batches",
  "溢短装（%）": "Quantity Tolerance (%)",
  "备货月份": "Preparation Month",
  "计划备货批次数量": "Planned Lot Count",
  "允许最大净重": "Maximum Allowed Net Weight",
  "最低允许净重": "Minimum Allowed Net Weight",
  "当前累计有效净重": "Effective Net Weight",
  "尚未出库的有效分配净重": "Assigned Net Weight Awaiting Stock Issue",
  "已正式出库净重": "Posted Stock Issue Net Weight",
  "剩余可用净重额度": "Remaining Net Weight Allowance",
  "已使用Lot数量": "Used Lot Count",
  "剩余可创建Lot数量": "Remaining Lot Count",
  "重量尚未完全确定": "Weight Is Not Yet Fully Known",
  "请补齐计划控制字段": "Complete the Plan Control Fields",
  "装车待审核": "Loading Pending Review",
  "正式出库待审批": "Pending Final Stock Issue Approval",
  "已驳回/待整改": "Rejected / Rectification Required",
  "编号冲突，请核对以下记录": "Number conflict; check the following records",
  "编号验证暂不可用，请重新检查": "Number validation unavailable; please check again",
  "销售计划数量超限，已保留真实检斤数据": "Sales plan quantity exceeded; actual weighing data has been retained",
  "符合完成条件": "Eligible for Completion",
  "尚不符合完成条件": "Not Yet Eligible for Completion",
  "当前筛选": "Current Filter"
});

Object.assign(TRANSLATIONS.en,{'已释放净重':'Released Net Weight','修改入库草稿':'Edit Inbound Draft','装车':'Loading','出库':'Stock Issue','待主管审核':'Pending Supervisor Review','计划净重':'Planned Net Weight'});
Object.assign(TRANSLATIONS.en,{'计划目标净重（吨，最多四位小数）':'Planned Net Weight (MT, up to 4 decimal places)'});

Object.assign(TRANSLATIONS.en,{'未完成检斤为交叉指标，不参与阶段状态合计。':'Weighing incomplete is a cross-cutting measure, excluded from stage totals.'});

Object.assign(TRANSLATIONS.en,{"库存视图":"Inventory View","当前在库":"Current Inventory","全部历史":"All History","Lot编号":"Lot Number","正式货位总数":"Total Formal Locations","已占用正式货位数":"Occupied Formal Locations","空闲正式货位数":"Free Formal Locations","临时堆存区":"Temporary Storage Area","全屏查看":"Full Screen","完整地图":"Fit Complete Map","客户高亮":"Highlight Customer","货位状态":"Location Status","Lot编号定位":"Find Lot","客户备货统计":"Customer Preparation Summary","活跃备货单数量":"Active Lots","备货锁定净重（吨）":"Locked Net Weight (MT)","已装车待出库净重（吨）":"Loaded / Pending Stock Issue Net Weight (MT)","当前备货合计净重（吨）":"Current Prepared Net Weight (MT)","捆未完成检斤":"bundles awaiting weighing","当前授权范围无活跃备货":"No active preparation in the authorized scope","仅当前有效分配及已装车待正式出库；未知重量单独提示，历史已出库不计入。":"Current active assignment and loaded goods awaiting final stock issue only; unknown weights are flagged; historical stock issue is excluded.","当前有效Lot":"Current Active Lot","规划锁定不等于本货位实物；已装车货物不重复计入原货位。":"Planned assignment differs from physical storage; loaded goods are excluded from their previous location."});
