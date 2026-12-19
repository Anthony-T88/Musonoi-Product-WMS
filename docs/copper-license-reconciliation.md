# 阴极铜已出厂装车单补记许可证额度

## 随系统升级执行的迁移 267

按现行 GitHub 升级流程运行正式数据库迁移。迁移 267 在同一事务内核对并处理指定的两笔记录，许可证管理继续按原有台账明细汇总。缺少其中一笔、门岗或重量证据不一致、额度冲突时会回滚升级的数据库事务。完全一致的已结算明细会跳过。两笔均不存在的其他数据库正常通过。

本次补记由迁移自动完成，升级后可在对应许可证的「装车及额度记录」核对两笔已使用明细，并在审计日志中核对 `export_license_gate_usage_reconciled`。业务编号由数据库读取，公开仓库里的迁移使用固定指纹匹配。

## 其他单据的维护工具

从 GitHub 更新代码后，使用正式环境现有的 Compose 配置重建 `migrate` 镜像。补记工具随镜像交付，由数据库维护账号按单执行。每次输入已核实的许可证号，以及装车计划 UUID、装车单 UUID、装车计划发票号和四位小数净重（吨）。可在同一命令内重复提供 `--shipment`，整批在一个事务中处理。

以下为命令格式示例。部署使用自定义 Compose 文件时，保留现场现用的 `-f`、`--env-file` 和项目名参数。

```sh
docker compose -f deploy/compose.production.yaml --profile maintenance build migrate
docker compose -f deploy/compose.production.yaml --profile maintenance run --rm --no-deps migrate \
  node scripts/reconcile-copper-license.cjs \
  --license 'EXAMPLE-LICENSE' \
  --shipment '11111111-1111-1111-1111-111111111111,22222222-2222-2222-2222-222222222222,EXAMPLE-INVOICE,30.0000' \
  --reason '核实正式出库、门岗确认及许可证关联缺失'
```

默认预演并回滚。预演结果中的 `WOULD_SETTLE` 表示证据、状态及可分配额度足以补记。已有完全相符的结算明细显示 `ALREADY_SETTLED`。其他现存额度记录、历史用量冲突、装车资料或重量不一致、缺少门岗确认都会令整批回滚。遇到冲突以业务原始单据核对原因。

备份并验证正式库后，使用相同参数执行，在 Compose 的 `run` 参数中加入 `-e PRODUCTION_BACKUP_VERIFIED=yes`，在脚本参数末尾加入 `--apply --confirm-database <DB_EXPECTED_NAME的配置值>`。核对结果和许可证「装车及额度记录」中的原计划、重量和出厂日期。执行成功后重复执行会返回 `ALREADY_SETTLED`。

补记使用现有装车计划、发票和门岗确认记录，写入一笔已结算额度明细和一笔补记审计。许可证页面沿用现有明细汇总。升级和启动过程无需加载任何现场单据参数。
