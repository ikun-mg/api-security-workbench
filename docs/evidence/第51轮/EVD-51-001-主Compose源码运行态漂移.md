# EVD-51-001：主 Compose 与当前源码的运行态漂移

- 时间：2026-10-17（只读核查）
- 关联：REQ-N-003/006/009、TC-N-041
- 环境：现有本机 Compose `api-security-control`；未启停容器、未请求 Harness/供应商、未执行写操作
- 复现计划：`docs/plans/第51轮-主Compose运行态与源码漂移核查计划.md`

## 观察结果

| 检查项 | 观察 |
| --- | --- |
| Web `http://127.0.0.1:8080/` | HTTP 200 |
| API `/api/v1/health/live`、`/ready` | 均 HTTP 200；数据库 readiness 为 ready |
| 当前源码在线观察读取路由（未认证 GET） | 主 API 镜像返回HTTP 404；当前源码已包含 `OnlineRuleReadController` 路由 |
| 当前 API 镜像 | ID `sha256:f358a35e9d8fd1b0c8d0b03747b942bf524ed720ce1cd1b1012796b28c20c7b8`；创建于2026-10-10 02:29:07 UTC，运行容器自2026-10-15 10:34:11 UTC启动 |
| 当前 Web 镜像 | ID `sha256:b1682377b03fe15a348b424faf8d90d46661d271ded723a654daf588ceaf195b`；创建于2026-10-17 03:16:37 UTC |
| 数据库迁移 | 已应用11项，最新 `ManualDispositions1760700000000`；当前源码登记15项，剩4项未应用 |
| 在线观察表 | `online_rule_events`、`online_rule_windows`、`online_rule_actions` 在主库均不存在 |
| API环境 | `ONLINE_RULE_MODE` / `ONLINE_RULE_ACTION_MODE` 未设置，源码默认均为disabled；`UPSTREAM_MODE=harness`；Compose `NODE_ENV=production`，该模式拒绝打开在线观察候选 |
| 主库只读基线 | users 392、projects 294、gateway_requests 319、audit_events 2396；所有含项目ID的现存审计链无效数0 |
| Compose 服务 | API、secondary API、两个 worker、Web、PostgreSQL及Harness均在运行；PostgreSQL healthy |

## 结论与限制

这是实际运行态不一致，不是服务宕机：主页和健康检查可用，但主 API 镜像落后当前源码，因而当前在线观察读取路由在演示实例中不存在；数据库也未应用当前源码的四个新迁移。最新Web镜像早于API，进一步存在前后端版本不一致风险。

本次只读探测未调用Harness或真实上游，也未改动主库。主库包含现存账户、项目、调用和审计数据；不据此擅自执行迁移或重建服务。观察模式不能在现有 `NODE_ENV=production` 下启用；不能为显示功能而绕过该保护。修复需单独确定：保持模式关闭的代码版本更新，或建立隔离的非生产演示栈；若涉及主库/运行服务变更，必须先经WF-08门禁与明确授权。

## 源码摘要

- `deploy/compose.yaml`：`F137CF6BADB4DEFCFEF4BF3278F41D2AB177BDCC1F39C4D91FE774C64CA80AC5`
- `apps/api/src/online-rules/online-rule-read.controller.ts`：`801BDCA908649FD3D47EF9B69F2C035F4AE859239CC29FBB1D9194D0203D34BA`
- `apps/api/src/config/environment.ts`：`08CD044844EFAC6C21437D5B82BA97C2B14844E2B965FDA2F00CBD2284CB2B71`

不记录 `DATABASE_URL`、密码、令牌、凭据明文或业务明细。
