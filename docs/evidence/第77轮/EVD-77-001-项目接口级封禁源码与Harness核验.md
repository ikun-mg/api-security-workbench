# EVD-77-001 项目接口级封禁源码与 Harness 核验

日期：2026-12-01。类型：REAL LOCAL SOURCE TEST / REAL LOCAL HARNESS HTTP / MANUAL UML INSPECTION。关联 REQ-F-029、REQ-A-015、REQ-S-014、REQ-N-015，TC-F-029/TC-A-020/TC-S-045/TC-N-062，ADR-041/CHG-065。本条只证明下述已运行部分，不是该四项测试的完整通过声明。

## 实际执行

| 操作 | 观测结果 | 边界 |
| --- | --- | --- |
| `corepack npm test` | API 120/120、Harness 4/4、Web 52/52、固定规则实验 77/77，合计 253/253，退出 0 | API 封禁和管理服务用例使用内存伪 manager；未连接 PostgreSQL，也未验证真实 HTTP Guard/事务锁 |
| `corepack npm run typecheck` / `corepack npm run build` | 三工作区检查和构建均退出 0；Web 的 ECharts 打包仍有非失败体积提示 | 编译/构建不证明部署和数据库迁移 |
| 本地 `HARNESS_PORT=4197` 的 `node apps/harness/dist/server.js`，`POST /v1/echo` 带受控 `x-test-run-id`，再查 `GET /_control/runs/{run}` | HTTP 返回 `status=completed`、`output_text=HARNESS_OK: echo smoke`；控制记录 1 条，`endpoint=/v1/echo`；测试进程已停止 | 只验证第二个本地 Harness 入口，不证明网关在真实数据库上的放行/拒绝 |
| `node scripts/check-requirement-traceability.mjs` / `pwsh -NoProfile -File scripts/secret-scan.ps1` | 73/73 需求定义已追踪，`implementation_verified=false`；无常见秘密模式 | 静态门禁不证明安全负向 HTTP 结果 |
| `pwsh -NoProfile -File scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime`（修正跳过运行态时仍检查Engine的问题后复跑） | `handoff_preflight=passed`、`clean=false`、`runtime_checked=false`、393份Markdown、305条本地链接、11份UML文档/14组SVG/PNG、8个Compose服务；`docker=not_checked` | 只表示离线交接包结构可核对；没有运行态、主栈或数据库验证 |
| Mermaid CLI 12.0.0 + `scripts/render-uml-previews.mjs` | 六份受影响图源分别重渲染为 SVG/PNG；流程和正常时序 PNG 目视检查可读、无裁切 | 图是源码说明，不是执行证据 |

API 对象级用例覆盖：A/Responses 拒绝时伪 fetch 0，A/Echo 与 B/Responses 的固定目标分别放行，期限边界后恢复；同键重放不能绕过新封禁，封禁查询异常不发送；管理服务拒绝非管理员和无近期复验，限制无效时间及重复有效封禁，并验证审计写入和提前解除。Web 组件用例覆盖操作范围、复验请求与普通负责人无封禁表单。这些是**对象级测试**，其数据库行为由伪 manager 提供。

## 未完成验证与环境

本机 `com.docker.service` 为 `Stopped`，尝试 `Start-Service com.docker.service` 返回不能打开该服务；`docker version` 无可用服务端。因此一次性 PostgreSQL 的第17项迁移 up/down、真实 Nest 管理 HTTP、两 API 准入同步/并发/到期/故障、Harness 两接口独立收件计数和审计链均**未执行**。离线预检首次在 Docker Engine 检查处退出1；修正 `-SkipRuntime` 跳过Engine后静态复跑通过，但 `runtime_checked=false`。主8080数据库/镜像/容器、真实上游密钥和外部物理节点均未操作。第17项迁移和该功能不得在演示主栈宣称已运行。

剩余验收按第77轮计划与测试方案的 TC-F-029、TC-A-020、TC-S-045、TC-N-062 在一次性库继续；主库迁移另经 WF-08。历史证据 EVD-71 的主8080 15项迁移是最近只读基线，不推断当前可访问性。
