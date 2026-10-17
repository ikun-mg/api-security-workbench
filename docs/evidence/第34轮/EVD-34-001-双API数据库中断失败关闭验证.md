# EVD-34-001 双 API 数据库中断失败关闭验证

- 日期：2026-10-17
- 运行 ID：`3db5141e-ff8e-46eb-91e9-adc842a58ec0`
- 关联：REQ-A-011、REQ-S-009、REQ-N-003、TC-A-017、TC-S-030、TC-N-031、RISK-011、CHG-033
- 证据类型：当前源码构建、一次性 PostgreSQL 17、两个独立 API OS 进程、独立受控 Harness OS 进程、合成项目令牌/策略
- 脚本：`scripts/verify-round34-dual-api-db-outage.ps1`、`scripts/verify-round34-dual-api-db-outage.mjs`、`scripts/verify-round34-api-once.mjs`

## 环境与执行

```powershell
pwsh -NoProfile -File scripts/verify-round34-dual-api-db-outage.ps1
```

仅创建本轮 disposable PostgreSQL 容器 `api-security-round34-db` 并绑定 `127.0.0.1:5446`；API 进程监听 `127.0.0.1:3034/3035`，仓库 Harness 监听 `127.0.0.1:4114`。所有端口先做冲突检查；同名容器或任一端口已占用时拒绝运行。两个 API 均先从真实 HTTP readiness 得到 `ready` 后才暂停数据库容器。

## 实际结果

| 阶段 | API A | API B | 独立证据 |
| --- | --- | --- | --- |
| 中断前 | `/health/ready` 为 200/ready | `/health/ready` 为 200/ready | 已建立共享数据库依赖 |
| 数据库暂停 | `/health/live` 仍为 200/ok；ready 为 503 | `/health/live` 仍为 200/ok；ready 为 503 | 进程存活与依赖就绪正确区分 |
| 故障期间有效网关 POST | 503 `AUTHORITY_UNAVAILABLE` | 503 `AUTHORITY_UNAVAILABLE` | 两个 client request id 在 Harness 均为0；无 gateway 主记录/自动任务 |
| 恢复后 | ready 恢复，调用200 | ready 恢复，调用200 | 每个 client request id 在 Harness 各1条；DB gateway request 共2条；审计链有效 |

最终机器摘要：`api_processes=2`、`readiness_before_outage=[ready,ready]`、`liveness_during_outage=[ok,ok]`、`readiness_during_outage=[unavailable,unavailable]`、`gateway_outage_responses=[503/AUTHORITY_UNAVAILABLE,503/AUTHORITY_UNAVAILABLE]`、`outage_harness_records=[0,0]`、`readiness_after_recovery=[ready,ready]`、`post_recovery_successful_calls=[200,200]`、`harness_records_after_recovery=[1,1]`、`gateway_request_rows=2`、`automation_tasks=0`、`audit_chain_valid=true`、`passed=true`。

## 失败与修复记录

首轮发现产品错误语义缺陷：`/health/ready` 在依赖不可用时虽为 HTTP 503，但 `HealthController` 传入不带 `code` 的异常体，通用过滤器将其报告为 `INTERNAL_ERROR`。修复为稳定 `AUTHORITY_UNAVAILABLE` 错误码和通用消息，并增加控制器单测；没有暴露数据库细节。第二轮发现集成驱动仍断言旧版响应体 `body.status=unavailable`，保留该测试失败并修正为 HTTP status + 错误码断言。第三轮原双实例预期全部通过。

## 结论与边界

这证明本机上两个独立 API 进程共享一个 disposable PostgreSQL 时，数据库中断会阻止有效网关请求触达受控 Harness；恢复后两实例可恢复服务。它不是 PostgreSQL 集群故障切换、外部网络分区、三物理节点、生产上游或生产 WAF 证据；受控 Harness 不是真实供应商。
