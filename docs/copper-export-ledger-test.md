# 阴极铜出口总台账 TEST 验证

报表入口为「统计报表 → 阴极铜出口总台账」。明细按正式出库归属日期筛选，已导入的历史发运按历史凭证日期纳入。备货计划和汇总按筛选日期覆盖的合同月份取数。许可证页展示所选明细涉及的许可证及其当前已使用、有效预占、剩余和可分配数量。BP 跟踪按所选明细中的批次去重统计车次。实际出厂日来自有效门岗记录。Arrive Date、Weekly Price、Weight Limits 和 Agency 优先读取原台账同项目、同批次和同商业发票的已导入值。新业务从确认的 Truck Arrival Register、归档的发票装箱单、派车单和 BP 最新归档中读取相应值。

报表网页明细、Excel 五张工作表的列标题及出口主表的分组标题均显示中英双语。出口主表按毛重乘以 50 美元每吨计算 Freight Fee，按净重乘以周价计算 FCA Value，两项相加得到 Total Value。使用未舍入的明细重量，金额显示两位小数。Excel 保留 Export License、Lot Preparation、Allocation、Copper General table 和 BP Tracking。查询和导出使用现有报表权限，许可证明细同时使用已有许可证读取权限与项目、客户范围。清关进度、税务、实验室和收款字段在缺少可用系统来源时显示「待补录」。

## 从原台账补录历史字段

先按正常 TEST 流程应用迁移 269 和 270。由 TEST 数据库维护人员在仓库根目录设置私有的 WMS_READY_DATE_TEST_OWNER_URL，使其指向本机 TEST 库的维护连接。命令默认预演并回滚。

```powershell
node server/import-copper-ready-dates.cjs "<私有原始台账路径.xlsx>" "<TEST 项目 UUID>"
node server/import-copper-ready-dates.cjs "<私有原始台账路径.xlsx>" "<TEST 项目 UUID>" --apply-test
```

结果中 identified 是拥有至少一个有效字段及可用批次和发票号的记录数，available 逐字段列出可导入数量。conflictingWorkbook 表示同一批次和发票在原表中存在冲突，conflictingExisting 表示与库中已有值不同。导入保留已入库值，只填空字段，每个补录字段保留源文件 SHA-256 和源行号。重复导入同一原表不会重复写入。

回归对账时选择完整月份，按批次核对净重、毛重、BP、商业发票、清关文件备妥日期和车辆载重。许可证金额及额度按许可证页核对。台账工作簿及对账产物包含业务数据，保存在本机私有目录中。
