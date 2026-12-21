# WMS 零点备份与报表邮件

## 备份内容

- `database/YYYY-MM-DD.dump.enc` 是 PostgreSQL 的完整自定义格式快照。文件名标识上一个已结束的卢本巴希业务日，快照记录实际执行时间。服务器延迟启动时，快照反映实际执行时的数据。
- `logs/YYYY-MM-DD.jsonl.gz.enc` 保存该业务日 `00:00:00` 到次日 `00:00:00` 之间的业务审计和 WMS 应用日志。日志内容按记录的时间归档，文件内含记录数。
- 两项任务分别调度、校验和记录执行结果。同一天已存在且通过认证的归档会复用。旧文件由服务器管理员按保存周期管理。
- 数据库快照覆盖数据库内的数据。上传文件、数据库角色、服务器配置和备份密钥需要按原有运维流程单独保存。密钥应有独立的受限副本。

## Linux Docker 主机

两项备份都在服务器自己的硬盘上运行，时区固定为 `Africa/Lubumbashi`（UTC+2）。以下操作在已运行 WMS 的 Linux Docker 主机上执行。保留原 Compose 项目名、覆盖文件顺序及环境配置。

1. 以该环境的现有 Compose 项目为基础，合并 `deploy/compose.nightly.yaml`。复制 `deploy/nightly-host.env.example` 至 `/etc/musonoi/nightly-host.env`。填写当前发布目录、项目名、Compose 文件和插值配置。已有多个覆盖文件时，按原顺序写入 `WMS_COMPOSE_OVERRIDES_FILE` 指定的文本文件。设置 `WMS_PG_CLIENT_MAJOR` 与 PostgreSQL 主版本一致。
2. 在选定服务器硬盘上创建 `WMS_BACKUP_HOST_DIR` 下的 `database` 和 `logs`。确保两目录属于任务容器用户 UID 1000，权限为 0700。备份目录位于 Web 发布目录之外。
3. 在 `WMS_BACKUP_SECRET_DIR` 创建一个只有运行任务的用户和管理员可读取的 `backup.key`，内容为 32 字节随机密钥的 64 位十六进制表示。用私有 `WMS_BACKUP_JOB_ENV_FILE` 指定与本环境吻合的 `APP_ENV`、`DEPLOYMENT_TIER`、`DATABASE_OWNER_URL`、`DB_ALLOWED_HOSTS`、`DB_EXPECTED_NAME` 和 `DB_EXPECTED_MAJOR`。正式环境还需 `DB_TLS_CA_FILE`，指向同一容器只读挂载的 CA，例如 `/run/wms-backup/db-ca.pem`。数据库所有者凭据仅提供给备份任务。
4. 以同一 Compose 文件组合构建 `nightly-backup`，再将 `musonoi-maintenance@.service`、`musonoi-backup-database.timer` 和 `musonoi-backup-logs.timer` 安装至 `/etc/systemd/system/`。执行 `systemctl daemon-reload` 后，分别启动一次 `musonoi-maintenance@database.service` 和 `musonoi-maintenance@logs.service`。验证输出后，通过 `systemctl enable --now musonoi-backup-database.timer musonoi-backup-logs.timer` 启用零点备份。
5. 查看 `systemctl list-timers 'musonoi-*'` 和对应任务的 `journalctl -u` 记录。通过现有应用审计查询核对备份历史。测试环境可使用 `WMS_REQUEST_AUDIT=1` 开启结构化 HTTP 日志。云主机需保留覆盖目标日期的容器日志。

### 启用与手工检查

下面的命令在填好 `/etc/musonoi/nightly-host.env` 及备份任务的私有配置后，以服务器运维账号的 root shell 运行。已有 `backup.key` 必须沿用，旧归档需要原密钥。

```bash
set -a
. /etc/musonoi/nightly-host.env
set +a
backup_root=${WMS_BACKUP_HOST_DIR:-/var/lib/musonoi/nightly}
install -d -m 0700 -o 1000 -g 1000 "$backup_root" "$backup_root/database" "$backup_root/logs"
compose=(docker compose --project-name "$WMS_COMPOSE_PROJECT" --env-file "$WMS_COMPOSE_ENV_FILE" -f "$WMS_COMPOSE_FILE")
if [[ -n ${WMS_COMPOSE_OVERRIDES_FILE:-} ]]; then
  while IFS= read -r layer; do
    [[ -z $layer ]] || compose+=(-f "$layer")
  done < "$WMS_COMPOSE_OVERRIDES_FILE"
fi
"${compose[@]}" -f "$WMS_REPO_DIR/deploy/compose.nightly.yaml" --profile nightly build nightly-backup
install -m 0644 "$WMS_REPO_DIR/deploy/musonoi-maintenance@.service" /etc/systemd/system/
install -m 0644 "$WMS_REPO_DIR/deploy/musonoi-backup-database.timer" "$WMS_REPO_DIR/deploy/musonoi-backup-logs.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl start musonoi-maintenance@database.service musonoi-maintenance@logs.service
systemctl enable --now musonoi-backup-database.timer musonoi-backup-logs.timer
systemctl list-timers 'musonoi-backup-*' --all
journalctl -u musonoi-maintenance@database.service -u musonoi-maintenance@logs.service -n 25 --no-pager
```

在日志中分别确认 `status=PASS`、业务日期和文件大小，并检查 `database` 与 `logs` 下的归档。主机停机错过零点后，定时器会在重新运行时补触发。数据库快照仍以实际执行时间为准。应用日志只包含归档时仍可读取的容器记录，应用重建前应保全待归档的运行日志。业务操作审计从数据库提取。

### 恢复验证

设置 `WMS_BACKUP_KEY_FILE` 后，使用 `node scripts/database-backup.cjs verify <档案>` 校验。使用 `node scripts/database-backup.cjs decrypt <档案> <受限临时路径>` 解封。数据库文件通过相同主版本的 `pg_restore --list` 检查，然后恢复到独立的验证数据库核对业务数据。日志解封后为 gzip 压缩的 JSON Lines。

1. 停止故障库的业务写入并保留故障库。选取故障前最近一份通过认证的数据库归档，准备它对应的密钥、PostgreSQL 工具和空白验证库。先准备 WMS 所需的数据库角色。
2. 在受限临时目录解封，仅以原有数据库维护账号连接验证库。以下命令中的 `$VERIFY_DB` 必须是新建的空白验证库。

   ```bash
   export WMS_BACKUP_KEY_FILE=/restricted/backup.key
   node scripts/database-backup.cjs verify "$BACKUP_ARCHIVE"
   node scripts/database-backup.cjs decrypt "$BACKUP_ARCHIVE" "$PRIVATE_DIR/wms.dump"
   pg_restore --list "$PRIVATE_DIR/wms.dump"
   pg_restore --exit-on-error --single-transaction --no-owner --dbname="$VERIFY_DB" "$PRIVATE_DIR/wms.dump"
   ```

3. 用与该备份匹配的 WMS 版本检查数据库健康、账号权限、最新铜钴出入库单、库存数量和审计流水。核验通过后按公司维护流程切换应用数据库连接，另行处理快照之后的业务单据。操作结束后清理临时明文文件。

## Windows 本地 TEST

`deploy/nightly-local-test.ps1` 接收 `-Job database|logs`、`-ProfileRoot <本地私有配置目录>` 和 `-Node <node.exe绝对路径>`。使用现有 TEST 所有者配置与 PostgreSQL 工具。准备 `<配置目录>/nightly` 下的两处归档目录与受限密钥，使用 Windows 计划任务在零点分别启动。计划任务的运行账户需要读取配置、密钥和日志，并能写入归档目录。

两项任务可在同一时刻触发。脚本发现本机 TEST 数据库未启动时，先按现有配置启动其专用 PostgreSQL，再开始归档。在任务计划程序选择「错过计划后尽快启动」。如果测试机需要在没有用户登录时运行，在 Windows 中为任务选用具备本地文件权限的运行账号并配置后台登录。手工右键运行两项任务，确认「上次运行结果」均为 `0x0`，再检查下一次触发时间和实际归档文件。

## 报表邮件

系统管理员可在「系统管理 → 报表邮件」维护邮件服务器和发送计划。先保存 SMTP 登录账号及邮件服务商提供的密码或应用专用密码，再选择报表授权账号、收件账号、铜钴报表和发送时段。发送时重新读取各收件账号当前的注册邮箱。账号停用、邮箱未登记或不符合下方收件规则时，该计划本轮停止发送，任务日志记录对应错误代码。报表的查看、导出权限和数据范围继续以报表授权账号为准。

首次保存计划时，页面计划接管服务器文件中的旧计划。此前已保存到系统的固定收件邮箱会继续沿用，选择收件账号并保存该计划后改用注册邮箱。关闭定时发送后，后续任务停止发送。

在 `WMS_REPORT_SECRET_DIR` 保存私有 `reports.json`，例如：

```json
{
  "smtp": {"url": "smtp://smtp.company.example:587", "from": "wms@company.example"},
  "recipientAllowlist": ["reader@company.example"],
  "recipientDomains": ["company.example"]
}
```

- `recipientAllowlist` 批准单个地址。可在 `recipientDomains` 批准已登记邮箱所属的精确域名，域名规则只适用于收件账号。旧计划中的固定地址仍须列在 `recipientAllowlist`。可另设 `allowedSmtpUrls` 和 `senderAllowlist` 数组，向管理员提供经过主机批准的中继和发件地址选项，其中须包含 `smtp` 对应的默认值。
- 省略 `smtp.mode` 时沿用 SMTP 认证模式，也可显式填 `auth`。使用 `deploy/compose.report-mail.yaml` 并在策略目录生成独立的 `mail.key` 后，系统管理员可在页面保存 SMTP 凭据。密钥为 32 字节随机值的 64 位十六进制表示，权限 0600，所有者为容器任务用户 UID 1000。数据库恢复时，已保存的密文需要对应的原密钥。
- 认证模式未在页面保存 SMTP 传输设置时，沿用权限 0600 的 `smtp.netrc`，格式为 `machine <SMTP主机> login <邮箱账号> password <SMTP凭据>`。缺少当前中继的凭据会报告 `REPORT_MAIL_AUTH_CREDENTIALS_REQUIRED`。认证未协商成功时任务不会提交报表内容。页面保存的凭据加密存储，任务在私有临时目录内解封并在连接结束后清理。
- 始终验证 SMTP 服务器证书，最低 TLS 1.2。`smtp://主机:端口` 要求升级到 STARTTLS，`smtps://主机:端口` 从连接开始即使用 TLS。协商或证书校验失败会停止投递。受信的企业 CA 可通过私有任务环境文件的 `WMS_REPORT_MAIL_CA_FILE=/run/wms-mail/smtp-ca.pem` 配置。
- `hour` 使用卢本巴希时间。日报读取上一个完整日，月报在每月 1 日读取上一个完整月。报表标识为 `shipping`、`movement`、`stocktake`、`balance`、`sales`。产品值为 `CU_CATHODE` 或 `CO_HYDROXIDE`。
- 私有 `WMS_REPORT_JOB_ENV_FILE` 使用现有 WMS 应用账户的数据库连接配置。生产环境还需将数据库 CA 放入邮件配置目录，并在环境文件中设置容器内路径。新建 0700 的持久化 `WMS_REPORT_STATE_DIR`，由容器用户 UID 1000 写入。
- 构建 `report-mail` 服务后，安装且启用 `musonoi-report-mail.timer`。该任务每小时检查是否到达指定发送时段。TEST 邮件限制为回环 SMTP 与 `.test` 邮箱。

### IP 白名单 SMTP 中继

先应用数据库迁移 268 并更新应用和 `report-mail` 任务镜像。使用现有 Compose 文件组合加上 `deploy/compose.report-mail-ip-relay.yaml` 挂载策略。该配置只需要 `reports.json`。下例中的主机、端口、TLS 模式和收件地址是占位值，部署时换成 Securicom 为该租户提供的实际参数和已批准收件人。

```json
{
  "smtp": {
    "mode": "ip_relay",
    "url": "smtp://relay.example.invalid:587",
    "from": "pwms.reports@musonoi.com"
  },
  "allowedSmtpUrls": ["smtp://relay.example.invalid:587"],
  "senderAllowlist": ["pwms.reports@musonoi.com"],
  "recipientAllowlist": ["acceptance-recipient@example.invalid"]
}
```

`smtp.mode` 是主机默认值。已在系统管理的「报表邮件 → 服务器邮箱」保存的设置优先。切换既有设置时，在该页面选择「IP 白名单中继」，确认批准的服务器、连接方式和发件地址并保存。保存会清除数据库中的 SMTP 登录名和密文；切回 SMTP 认证需重新配置密钥并输入凭据。IP 中继任务不读取密钥、数据库凭据或 netrc，也不发出 SMTP AUTH。

发件人 `From` 和 SMTP 信封 `MAIL FROM` 都是 `pwms.reports@musonoi.com`。邮件没有独立的 `Reply-To`，普通回复按 `From` 返回。下游退信通常发往信封发件地址；如中继重写退信地址，收件端的 `Return-Path` 是实际投递所用地址。IT 应确认此地址或中继重写后的地址由谁接收与监控。PWMS 只发信，无需邮箱读取权限。任务的 `ACCEPTED` 表示 SMTP 中继接受，最终投递由收件检查及退信确认。

#### IT 上线验收

1. 向 Securicom 核准租户中继 FQDN、端口、TLS 模式、证书信任链、认可的信封发件人与邮件头发件人、外部投递权限、退信路由，以及实际对外发信的 SPF 和 DKIM 签名配置。
2. 在生产 VM 分别走主用和备用出口。由 IT 核实中继看到的公网源 IP 与白名单一致，并在两个出口分别通过定时任务发送给 IT 批准的外部测试收件人。使用不同的验收计划 ID 或不同报告周期触发两次测试，保留持久化发送状态目录。同一计划、周期和地址的重复运行应报告已处理。
3. 核对外部收件和 XLSX 附件，查看邮件原始头的 `From`、`Reply-To`、`Return-Path` 和收件端生成的 `Authentication-Results`。记录 SPF、DKIM、DMARC 是否通过，核对信封域和 DKIM 签名域与 `From` 域的对齐。
4. 由 IT 执行一封获批的回复和可控退信测试，确认分别进入预期处理路径。在两个出口的中继日志记录接收时间、源 IP 和投递结果。
