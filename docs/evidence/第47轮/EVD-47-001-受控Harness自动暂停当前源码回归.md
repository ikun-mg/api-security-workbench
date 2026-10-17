# EVD-47-001 受控 Harness 自动暂停当前源码回归

- 日期：2026-10-17
- 运行 ID：`5acaad0f-6eea-4a3e-9da9-2d25e0bdeb8d`
- 关联：REQ-A-014、REQ-S-009、REQ-N-003/013、TC-A-019、TC-S-032、TC-N-033、EVAL-006、ADR-028/029、CHG-036～039
- 性质：当前工作区源码构建 + 本机双 API/双 Worker + 一次性 PostgreSQL + 本地受控 Harness + 数据库暂停故障注入
- 脚本：`pwsh -NoProfile -File scripts/verify-round39-paused-authority-outage.ps1`
- 边界：只代表本机受控 Harness 项目通道，不代表真实供应商、生产、集群 failover、三物理节点或 WF-09。

## 前置与隔离

执行前专用端口 3048、3049、4128、4129、5448 均未监听，同名 `api-security-round39-db` 容器不存在。脚本仅创建该 disposable PostgreSQL（宿主机仅 loopback 5448）和本地子进程；运行退出后本轮容器与端口均已清理。主 Compose 保持运行，没有触碰主库、卷或业务数据。运行前按本轮计划所示已明确限定 Harness 模式、单一 allowlist 项目和默认关闭动作配置。

本轮验证所用关键源码/运行器 SHA-256（在测试完成后复核；本轮未更改这些源文件）：

| 文件 | SHA-256 |
| --- | --- |
| `apps/api/src/online-rules/online-fixed-rule.ts` | `BE3CB8240358A843C7569116150F34BCCD894A7C88502EA123BE2C9E3261ADD2` |
| `apps/api/src/online-rules/online-rule-worker.ts` | `A7C9F5F296ACC6F7FFEE95108074D2417D7D01DD322B6AC82B676661DC0E36C7` |
| `apps/api/src/online-rules/online-rule-window.ts` | `6B9EF6F286EF14C26AADA7D18D0BC3C4B3FE9B9C5E9F9170A55D7C835A840FE9` |
| `apps/api/src/automation/channel-control.service.ts` | `13E08755C3880097B777595583D422367B65F7E4A3E718CD3974EF3317190E91` |
| `apps/api/src/config/environment.ts` | `08CD044844EFAC6C21437D5B82BA97C2B14844E2B965FDA2F00CBD2284CB2B71` |
| `scripts/verify-round38-dual-api-pause-propagation.mjs` | `15100C7873DEAD9183524705E430A2F9F2BA7D112AAC92C5B7F1A8E772F83CE3` |
| `scripts/verify-round39-paused-authority-outage.mjs` | `79CF18241FDC1ED7DCF6395F72EDF361F8D0C2D8E4969D2EA7EA72A7C84A6B42` |
| `scripts/verify-round39-paused-authority-outage.ps1` | `B3516B1E093A8F7F728B3FF974F9727AAD601A200EAB0D1C5982AF6CB619EF2F` |

## 实际结果

当前工作区源码构建 API、Harness、Web 均通过。隔离流程返回 `passed=true`，核心观测为：

| 断言 | 实际结果 |
| --- | --- |
| API/Worker 并发 | 2 API、4 Worker 评估进程、2 个并发动作 Worker；两 API readiness 在暂停前及暂停期间正常 |
| 暂停前网关调用 | 两 API 均 HTTP 200；每个请求在受控 Harness 各有1条记录 |
| 窗口与动作 | 4个已评估窗口均匹配；allowlist 通道 `AUTO_PAUSED`，唯一动作账本1条、暂停审计1条 |
| allowlist 隔离负例 | 第二项目保持 `ACTIVE`，动作账本0、暂停审计0 |
| 暂停后的发送边界 | 两 API 均 `503/CHANNEL_PAUSED`；Harness 对应新增记录均为0 |
| 权威数据库中断 | 两 API 均 `503/AUTHORITY_UNAVAILABLE`；请求恢复后仍为 `CHANNEL_PAUSED`，Harness 新增记录均为0 |
| 副作用与审计 | 自动任务0；网关请求行22；数据库审计链校验有效 |

脚本 JSON 的静态 `evidence_id` 字段仍输出历史值 `EVD-39-001`；本次唯一运行由上述新 `run_id` 标识，并以本记录 `EVD-47-001` 归档，不能把静态字段误认为本次运行编号。

## 回归与门禁

- `corepack npm test`：API 95/95、Harness 4/4、Web 26/26、离线实验77/77，合计202/202。
- `corepack npm run typecheck`：API、Harness、Web通过。
- 上述集成脚本内 `corepack npm run build`：API、Harness、Web构建通过。
- `scripts/secret-scan.ps1`：通过。
- `scripts/preflight-handoff.ps1 -AllowDirty`：通过；27个必需文件、282份Markdown、253本地链接、11份UML、14组Mermaid及SVG/PNG；工作区`clean=false`。
- `git diff --check`：通过；仅提示既有文件LF/CRLF转换提醒。

## 结论与剩余风险

当前源码回归进一步确认本地单库多进程下，受控 Harness allowlist 双窗暂停仅提交一次；未授权项目不受影响；暂停或数据库不可用时不会继续调用 Harness。该结果重复覆盖既有TC-A-019/TC-S-032/TC-N-033，并不关闭生产或外部风险。没有修改规则、产品配置或代码；没有重绘UML。自动暂停仍仅适用于用户允许的本地受控 Harness 范围，不能用于真实业务/上游，自动恢复仍禁止。
