# EVD-49-001：双 API 角色撤权传播

- 运行编号：`08ff032a-a976-4c47-be43-555c0fd78d03`
- 时间：2026-10-17 12:08:40 UTC
- 来源：两个独立 Node API 操作系统进程，共享一次性 PostgreSQL 容器；仅loopback真实HTTP
- 关联：REQ-S-002/009、REQ-F-020～023、TC-S-037、ADR-025/012
- 原始机器结果：`EVD-49-001-双API角色撤权传播.json`
- API启动日志：`EVD-49-001-双API进程日志.txt`
- 复现入口：`scripts/verify-round49-online-read-revocation.ps1`

## 实际结果

两个不同PID（43160、21264）的API进程分别监听3049、3050。测试只登录一次，在同一会话下两端撤权前均返回HTTP 200。隔离数据库提交 `AUDITOR -> PROJECT_MEMBER` 后，同一会话分别发给两端的新请求均返回HTTP 404，不需要重登录或重启。两条拒绝审计均存在，数据库 `verify_audit_chain(project_id)` 返回 `true`。

真实上游调用：0。状态：专项通过。该结果证明本机两个独立进程对共享权威库角色变化的后续请求无陈旧本地授权缓存；不证明跨主机网络分区、三台物理机器、生产部署或真实上游能力。

## 复现

在仓库根目录执行：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/verify-round49-online-read-revocation.ps1
```

脚本检查专用数据库端口5459以及API端口3049/3050，遇占用则拒绝运行。它创建随机账号/密码、项目和会话，只连接本轮 PostgreSQL；执行完后终止两个API子进程并移除具名 disposable 容器。脚本明确将 `UPSTREAM_MODE=disabled`，不连接Harness或真实供应商。

## 证据完整性与边界

证据由当前工作树现场运行生成；JSON保存运行编号、PID、端口、HTTP结果、提交时间和审计验证结果。SHA-256如下：

| 文件 | SHA-256 |
| --- | --- |
| `scripts/verify-round49-online-read-revocation.mjs` | `22DB2B4EDA5BA421317441A38E57D12305A1813DF29CD053DBE338401B233CD6` |
| `scripts/verify-round49-online-read-revocation-worker.mjs` | `8E3F1730210C5F7B24C83421E021C37B5C8D9A1858A35125FD5906D824C0F24C` |
| `scripts/verify-round49-online-read-revocation.ps1` | `8B3AB84A82BD8F76F114895A750417B46D9F1382F085CD0A35CDB5C052A39DE8` |
| `apps/api/src/observability/observability.service.ts` | `9ABFFC2955F9C52975DC9D042695BDEFE45AE03852E5A0128908309711A2A18C` |
| `apps/api/src/online-rules/online-rule-read.service.ts` | `897640FD4CBB343B73459CCF93D254FB082A4E33A109BC8A4F8A988B93317E33` |

本证据只覆盖撤权提交后的新请求，不测试撤权时已经在途的读取。第48轮显示该场景可能在撤权提交后完成，目标策略仍待用户确认；本证据不裁决或关闭该问题。它也不替代独立团队复现、外部三物理节点或WF-09人工验收。
