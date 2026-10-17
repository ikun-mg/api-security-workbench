# EVD-32-001 持久候选双 Worker 并发扫描验证

- 日期：2026-10-17
- 运行 ID：`30917d88-277f-4dd5-83eb-91c02eae46c9`
- 关联：REQ-A-014、REQ-S-009、REQ-N-013、TC-A-015、TC-S-028、RISK-30-001、ADR-028/029、CHG-031
- 证据类型：一次性 PostgreSQL 17、当前 API/Worker 构建、3个独立 OS Worker 进程、测试数据夹具；受控 Harness HTTP listener 仅计数
- 脚本：`scripts/verify-round32-concurrent-scan.ps1`、`scripts/verify-round32-concurrent-scan.mjs`、`scripts/verify-round32-worker-once.mjs`

## 执行方式

```powershell
pwsh -NoProfile -File scripts/verify-round32-concurrent-scan.ps1
```

回归脚本拒绝使用已有本地端口 `5444` 或同名容器，创建仅绑定 `127.0.0.1:5444` 的 disposable `postgres:17-alpine` 和 `gateway_round32`，从当前源码构建 API/Harness/Web 并执行数据库迁移。创建一个非生产 Harness allowlist 项目及两个连续分钟窗的权威调用/重放夹具。

先用两个独立 Worker 进程在 `ONLINE_RULE_ACTION_MODE=disabled` 下分别处理完窗口；检查窗口均为 `OBSERVATION_MATCH`、没有 OPEN 窗口且没有动作。随后双 Worker 分别建立自己的 Node/PostgreSQL 连接，向本地启动屏障报到；收到两个 Worker 后屏障同时释放它们进入 `runOne()`，使候选扫描真实并发而非顺序执行。再额外启动一个 Worker 检查幂等重扫。

## 结果

| 检查项 | 实际结果 |
| --- | --- |
| 匹配候选 | 2个窗口均已评估并匹配；竞争开始前动作数为0；没有 OPEN 窗口 |
| 双进程同步 | 双人屏障收到2个独立 Worker；结果均为 `processed=false`（没有新窗口），但持久候选扫描实际执行；两进程均正常退出 |
| 通道转换 | 恰1条项目通道，状态为 `AUTO_PAUSED` |
| 自动动作与审计 | 恰1条 `RULE_AUTO_PAUSE/APPLIED` 账本及1条成功审计 |
| 审计完整性 | PostgreSQL `verify_audit_chain(project_id)` 返回 `true` |
| 重复扫描 | 第三个 Worker 返回 `processed=false`，账本和审计仍各1条 |
| 非预期副作用 | 自动任务0、Harness HTTP请求0、gateway request 前后均20（20条均为预置夹具） |

机器摘要：`independent_worker_processes=3`、`concurrent_workers_released_together=true`、`worker_results=[{"processed":false},{"processed":false}]`、`windows_assessed_before_race=2`、`matching_windows=2`、`channel_transitions=1`、`auto_pause_action_ledger_rows=1`、`pause_audit_rows=1`、`audit_chain_valid=true`、`automation_tasks=0`、`harness_http_requests=0`、`gateway_requests_before_and_after=20`、`repeat_scan_action_count=1`、`passed=true`。

## 首次测试驱动失败及诊断

初次运行在限时内未完成，诊断运行进一步确认：两个竞争 Worker 到达/通过双人屏障并完成竞争后，第三个顺序幂等 Worker 被测试驱动错误地也要求进入只允许两个竞争进程的屏障，收到503。失败发生在测试夹具屏障，不是被测 Worker 的错误退出。保留失败后，将屏障限定为两个竞争进程，使用相同数据与断言重新运行，得到上述完整通过摘要。没有删去或放宽并发断言，也没有修改线上规则实现。

## 边界

这是本地单 PostgreSQL 上的两个并发进程竞争测试，不是多物理节点、不同 PostgreSQL 主副本、主机故障切换、多 API 滚动版本或生产运行证据。没有连接真实供应商、使用真实密钥、触达外网、演示数据库或创建自动任务；受控 Harness 仅为请求计数适配器。它只覆盖持久候选双 Worker 同时扫描的本地子集，不代表完整 P3 或 WF-09。
