# EVD-30-001 受控暂停事务失败与 Worker 恢复验证

- 日期：2026-10-17
- 运行 ID：`cfe0826b-7220-48eb-b5c7-71f062cf7cd3`
- 关联：REQ-A-014、REQ-N-013、TC-A-014、TC-S-027、TC-N-029、RISK-30-001、ADR-029、CHG-029
- 证据类型：一次性 PostgreSQL 17、真实应用构建产物、多个独立 OS Worker 进程、持久数据库夹具；Harness 只计数、不代表真实供应商
- 脚本：`scripts/verify-round30-action-retry.ps1`、`scripts/verify-round30-action-retry.mjs`、`scripts/verify-round30-worker-once.mjs`

## 命令和环境边界

```powershell
pwsh -NoProfile -File scripts/verify-round30-action-retry.ps1
corepack npm test
corepack npm run typecheck
```

回归脚本拒绝占用端口或同名容器，创建只绑定 `127.0.0.1:5442` 的 disposable `postgres:17-alpine` 与 `gateway_round30` 数据库，先构建当前源码再迁移和执行。没有连接供应商 API、外网、真实密钥、演示数据库或物理节点。受控 Harness HTTP 计数器仅用于证明本测试没有发出请求。

运行摘要：9 个 Worker 进程、6 个观察窗口、`passed=true`。窗口在 `ONLINE_RULE_ACTION_MODE=disabled` 时完成评估，证明 disabled 路径未产生动作；6个命中窗口组成一组非相邻窗、一个后续来源被改写的相邻对、一个有效相邻对。

## 故障注入与恢复结果

| 检查项 | 结果 |
| --- | --- |
| 首次动作事务故障 | `audit_events` 上临时 `BEFORE INSERT` 触发器主动抛出 `round30_injected_pause_audit_failure`，Worker 子进程非零退出 |
| 事务原子性 | 失败后通道状态数0、`online_rule_actions` 数0、暂停审计数0、自动任务数0；观察窗口投影保持已提交 |
| 陈旧来源 | 评估后改写权威请求来源；相应旧窗口进入 `LATE_REVISION`，未暂停 |
| 非相邻候选 | 两窗口间隔两分钟，动作数0 |
| 新 Worker 恢复 | 全新 OS 进程没有领取任何 OPEN 窗口（`processed=false`），但从共享 PostgreSQL 重扫到仍有效的相邻候选，并重新核验后将通道置为 `AUTO_PAUSED` |
| 唯一动作与幂等 | 恢复后恰有1条 `RULE_AUTO_PAUSE/APPLIED`、1条成功审计；再启动 Worker 后动作仍为1 |
| 外部副作用 | 自动任务0、Harness HTTP 请求0、Worker 创建的网关调用0 |

机器摘要关键值：`worker_processes=9`、`windows_assessed=6`、`disabled_mode_actions=0`、`nonadjacent_windows_action_count=0`、`stale_pair_status=LATE_REVISION`、`first_action_transaction_failed=true`、`channel_states_after_failed_transaction=0`、`retry_worker_claimed_open_window=false`、`retry_found_durable_pair=true`、`auto_pause_actions_after_retry=1`、`pause_audits_after_retry=1`、`repeated_restart_action_count=1`、`automation_tasks_created=0`、`harness_http_requests=0`、`gateway_requests_created_by_workers=0`。

## 全仓验证

- `corepack npm test`：API 95/95、Harness 4/4、Web 50/50、离线实验 68/68，合计217/217。
- `corepack npm run typecheck`：通过。
- 故障验证脚本先执行 `corepack npm run build`：API、Harness、Web 构建通过。
- Mermaid 源图经渲染更新 `在线观察窗口活动图.svg`，再运行 `node scripts/render-uml-previews.mjs online-observer-activity` 生成 PNG；目视检查整图可见候选扫描、事务回滚、新 Worker 重扫和人工恢复分支。
- `pwsh -NoProfile -File scripts/secret-scan.ps1`：未发现常见秘密模式。
- `pwsh -NoProfile -File scripts/preflight-handoff.ps1 -AllowDirty`：通过；必需文件27、Markdown 212、本地链接208、UML文档11、Mermaid 14块、SVG/PNG各14、Compose服务8；runtime检查通过。`clean=false`，分支 `master`；独立复现、物理节点、真实上游、人工 WF-09 均为 false。
- `git diff --check`：退出码0；Git 提示工作区存在 LF/CRLF 转换警告，无 whitespace 错误。工作区包含此前未提交改动，不得混合提交或冒称干净。

## 限制与未覆盖项

本轮验证的是 PostgreSQL 触发器制造的事务异常，以及独立进程重启后的共享库重扫；不是数据库主从切换、主机掉电、容器编排租约接管或外部持久存储故障。没有构造第二个非白名单项目作为跨项目负例；不声明该边界已动态测试。没有验证多 API/Worker 滚动版本、真实上游、真实密钥、外网、三物理节点、另一组独立复现、生产环境或 WF-09。受控 Harness 仅表示本地测试适配器，不是真实供应商调用证据。该结果只覆盖第30轮局部恢复需求，不能称 P3 或项目整体完成。
