# EVD-29-001 受控 Harness 双窗暂停与人工恢复验证

- 日期：2026-10-17
- 运行 ID：`203cc494-949c-4ca8-85d5-3abbd4f425c5`
- 关联：REQ-A-014、REQ-S-009、REQ-N-013、TC-A-013、TC-S-026、TC-N-028、RISK-29-001、ADR-028、CHG-028
- 证据类型：一次性 PostgreSQL 17、两个独立 Worker 进程、本地 Nest API、Vite 与 Microsoft Edge；受控 Harness HTTP 监听器只计数、不接收请求；夹具不含真实凭据或业务数据
- 主要产物：本文件、`受控Harness双窗暂停-工作台.png`、`scripts/verify-round29-controlled-pause.ps1` 及对应 MJS 驱动

## 执行命令与环境边界

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-round29-controlled-pause.ps1
corepack npm test
corepack npm run typecheck
```

脚本拒绝复用已有容器或占用端口，使用仅绑定 `127.0.0.1:5441` 的临时 `postgres:17-alpine`，迁移只应用到一次性 `gateway_round29` 数据库。服务地址为本地回环地址；Harness 端口 `4110` 运行计数型空响应监听器。没有连接供应商 API、外部网络、真实密钥、演示库或物理节点。

最终运行 ID 为 `203cc494-949c-4ca8-85d5-3abbd4f425c5`。迁移通过；同窗双 Worker 竞争结果 `[true,false]`；共评估12个窗口。命令退出摘要中 `passed=true`、`browser_errors=0`、`harness_http_requests=0`、`gateway_requests_created_by_workers=0`。

## 执行结果

| 检查项 | 实际结果 |
| --- | --- |
| 五类基础与边界场景 | 正常、明确策略违规、缓慢增长、重试/故障、合法批量均保留；重试/故障固定规则命中；合法批量重叠仍出现命中，作为误报候选；低样本且含未知结果为 `INSUFFICIENT_EVIDENCE` |
| 现存自动任务冲突 | 存在 `PENDING PROBE_UPSTREAM` 时规则不暂停，通道动作数为0；将夹具任务转为 `MANUAL_REQUIRED` 后才允许后续相邻窗口进入动作判定 |
| 双窗口和动作原子性 | 单一 allowlist 项目的两个相邻故障/重放窗口导致唯一一次 `AUTO_PAUSED`；产生1条 `RULE_AUTO_PAUSE/APPLIED` 动作记录及1条成功审计；没有任务新增 |
| 并发与重放 | 两 Worker 竞争同窗仅一个领取；相邻窗口并发/重复计算没有重复暂停或第二条自动动作 |
| 项目边界 | 未列入 allowlist 的项目即使有两个相邻命中窗口，仍为0条自动动作、0条通道状态 |
| 恢复授权 | 未近期重新认证返回403；MFA 重新认证后的人工恢复返回201；相同请求 ID 重放幂等；跨项目返回404；已恢复后以新请求重复恢复返回409 |
| 上游/网关副作用 | 受控 Harness HTTP 计数为0；Worker 新建网关调用为0；Worker 未新增自动任务 |
| 工作台 | API 投影只包含授权字段；Edge 显示真实持久化暂停和人工恢复边界，不显示“异常概率”；浏览器错误0 |

基础场景逐窗摘要沿用第28轮定义：正常/明确策略违规/缓慢增长/合法批量为 `NO_MATCH`，重试/故障为 `OBSERVATION_MATCH`；合法批量重叠为误报候选。重试/故障窗口整体状态仍可能是 `INSUFFICIENT_EVIDENCE`（缺失用量），但固定规则信号单独命中；不能把观察命中说成统计告警、真值或供应商故障证明。

## 全仓验证

- `corepack npm test`：API 95/95、Harness 4/4、Web 50/50、离线实验 68/68，合计217/217。
- `corepack npm run typecheck`：通过。
- 隔离验证脚本先执行 `corepack npm run build`：API、Harness、Web 构建通过。
- `pwsh -NoProfile -File scripts/preflight-handoff.ps1 -AllowDirty`：通过，必需文件27、Markdown 207、本地链接206、UML文档11、Mermaid 14块、SVG/PNG各14、Compose服务8；runtime检查通过。预检记录 `clean=false`、分支 `master`、独立复现/物理节点/真实上游/WF-09 均 `false`。
- `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/secret-scan.ps1`：未发现常见秘密模式；`git diff --check`：退出码0（Git 仅提示工作区 LF/CRLF 转换警告）。
- 本地工作台截图：`受控Harness双窗暂停-工作台.png`；按真实 Edge 视口截取在线观察面板顶部，可同时看到当前自动暂停提示、人工恢复边界和双窗命中记录。

## 未覆盖与真实性边界

本轮没有验证数据库断连、Worker 崩溃/租约到期接管、两个 API 实例、非相邻窗口/窗口哈希被恶意改写、规则配置运行时漂移、演示主库迁移、真实供应商 API、真实密钥、任意容器网络出口、三台外部物理机器、另一组独立复现、隐藏测试或人工 WF-09。HTTP 计数只对本地 Harness 监听端口有效，不是对外部网络流量的独立抓包。执行成功只支持本地受控环境中的实现子集，不是生产准入或项目最终验收。
