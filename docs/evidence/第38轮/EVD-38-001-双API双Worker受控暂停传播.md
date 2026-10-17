# EVD-38-001 双 API / 双 Worker 受控暂停传播

- 日期：2026-10-17
- 性质：REAL LOCAL MULTI-PROCESS + SYNTHETIC FIXTURE + CONTROLLED LOCAL HARNESS
- 关联：REQ-A-014、REQ-S-009、REQ-N-003、TC-A-018、TC-S-031、TC-N-032、ADR-028/029、CHG-038
- 证据边界：一次性 PostgreSQL 17、两个独立 API OS 进程、两个独立 Worker OS 进程、本地 Harness；不代表物理多节点、外部 PostgreSQL 集群故障切换、真实上游、生产授权或 WF-09。

## 命令与隔离

```powershell
pwsh -NoProfile -File scripts/verify-round38-dual-api-pause-propagation.ps1
```

脚本先检查端口 `3048/3049/4128/4129/5448` 和唯一容器名 `api-security-round38-db`；占用时拒绝运行。它只启动绑定 `127.0.0.1` 的一次性 PostgreSQL，使用随机合成账号、项目令牌、run ID 和本地 Harness。API、Harness 与 Worker 均从当前仓库源码构建结果启动。退出时仅停止本轮创建的具名 disposable DB。主 Compose 服务全程未停止或改写。

## 执行结果

最终成功运行 ID：`7689d8d8-a915-4beb-ad6e-f02014dc02b2`。

```json
{
  "api_processes": 2,
  "independent_api_ports": [3048, 3049],
  "api_ready_before_and_during_pause": true,
  "pre_pause_calls": [200, 200],
  "pre_pause_harness_records": [1, 1],
  "projects": 2,
  "assessed_windows": 4,
  "matching_windows": 4,
  "live_open_observation_windows": 1,
  "worker_evaluation_processes": 4,
  "concurrent_action_workers": 2,
  "barrier_arrivals": 2,
  "allowlisted_channel": "AUTO_PAUSED",
  "allowlisted_action_rows": 1,
  "allowlisted_pause_audits": 1,
  "unlisted_channel": "ACTIVE",
  "unlisted_action_rows": 0,
  "unlisted_pause_audits": 0,
  "post_pause_calls": [
    {"status": 503, "code": "CHANNEL_PAUSED"},
    {"status": 503, "code": "CHANNEL_PAUSED"}
  ],
  "post_pause_harness_records": [0, 0],
  "gateway_request_rows": 22,
  "automation_tasks": 0,
  "audit_chain_valid": true,
  "passed": true
}
```

四个历史合成夹具窗口均命中。暂停前两次真实 HTTP 网关请求分别由两个 API 发送到 Harness 并各留一条记录；其合并形成一个仍为 OPEN 的实时观察窗口，所以断言把它与四个合成夹具窗口分开，不能把 OPEN 窗口计为命中。两 Worker 在双人屏障后竞争，只产生一条 allowlist 暂停动作与成功审计。非 allowlist 项目保持 ACTIVE。暂停后两 API 均仍 ready，但调用在触达 Harness 前返回 `503/CHANNEL_PAUSED`；数据库仍只有20条合成窗口对应调用请求和2条暂停前 HTTP 请求。

## 迭代中的失败与修正

失败结果没有删除或改写。前两次运行在 API `NestFactory.create()` readiness 等待阶段超时，且诊断输出粒度不足；增加启动阶段日志和更充分的有界 readiness 检查后，第三次运行进入功能断言，并发现测试把真实预调用生成的额外 OPEN 窗口错误计入四个固定夹具窗口。修正后按 project/window_start 精确选择四个夹具窗口，并要求非夹具窗口仍是 OPEN；第四次运行功能通过，但机器摘要计数仍错误地把 5 个总窗口记为 5 个匹配窗口。最终再次从源码 build 并运行，修正摘要为 4 个已评估/命中夹具窗口及 1 个 OPEN 实时窗口，得到上方成功结果。没有通过放宽规则阈值、修改标签或移除负例来获得通过。

## 构建、测试与安全检查

- 本轮集成脚本最终运行：通过；2 API、2 Worker、共享一次性 PostgreSQL 与本地 Harness。
- `corepack npm test`：通过，API 95、Harness 4、Web 50、离线实验 68，共 217 项；失败 0。
- `corepack npm run typecheck`：API、Harness、Web 均通过。
- `corepack npm run build`：最终脚本执行前置源码构建通过，API、Harness、Web 均成功；构建包含 Web Vite 产物。
- 本地端口和容器清理、秘密扫描、交接预检及 `git diff --check` 的轮末结果由迭代日志记录。

## 结论与遗留

EVD-38-001 支持“本地单机多进程下，受控 Harness 双窗规则动作可经共享权威 PostgreSQL 传播至两个 API，且对非 allowlist 项目隔离”的有限结论。它不证明三物理节点、跨主机网络、数据库集群 failover、租约/滚动升级、真实供应商 API、演示主库发布或人工阶段验收；这些仍需对应环境和 WF-08/WF-09 门禁。
