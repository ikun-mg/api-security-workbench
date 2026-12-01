# EVD-78-001 接口级封禁隔离数据库与双 API 实测

日期：2026-12-01。类型：REAL LOCAL POSTGRESQL 18.1 / TWO INDEPENDENT LOCAL API PROCESSES / REAL HTTP / CONTROLLED HARNESS / DATABASE FAULT INJECTION。关联 REQ-F-029、REQ-A-015、REQ-S-014、REQ-N-015；TC-F-029、TC-A-020、TC-S-045、TC-N-062；ADR-041/CHG-065。测试数据为本轮随机生成的非真实项目/账号；Harness 是模拟上游，不是供应商调用。

## 环境和原始证据

- 源码基线：`1b06ab314614c41ab79c102c92a5b492c0491789`（第77轮提交）。执行脚本：[verify-round78-api-bans.mjs](../../../scripts/verify-round78-api-bans.mjs)。官方去标识化结果：[EVD-78-001-result.json](EVD-78-001-result.json)，SHA-256 `1657fd75e295aa20551a801980b8f1c29a520a23828af2cfca6d2c609d5c43eb`。
- 一次性容器有唯一 `codex.owner=codex-r78-api-bans` 标签，PostgreSQL 18.1 仅发布本机环回端口；Harness 与两个不同 PID 的 API 进程分别监听本机端口。主 Compose 原有容器在运行前后均未启动，未运行主库迁移。
- 首次执行因验证脚本遗漏随机 `JWT_SECRET`，API 在启动前按环境校验拒绝，未进入功能用例；失败输出留在本机仓库外 `D:\CodexData\Generated\project-api-ban-r78\first-run.txt`，SHA-256 `882029f2a7cd94fa143aadc318a0d00eb094b367223d07b0ba3f88165b324540`。补齐运行时随机值后，官方运行36/36通过。随后给脚本增加新路径输出参数并在相同范围重新运行36/36通过；复跑原始JSON留在同一仓库外任务目录，不以它替换官方结果。

## 结果交叉核对

| 检查 | 实测 |
| --- | --- |
| 数据库迁移 | 全17项迁移成功；仅在一次性库回退第17项，表消失，再运行第17项，表恢复 |
| 真实管理鉴权 | 管理员密码+TOTP登录成功；近期复验前创建封禁403，复验后201；普通用户403；任意目标/无时区期限400；重复有效封禁409；跨项目撤销404 |
| 双 API 精确范围 | 封禁项目A/Responses后，两个独立API进程的新调用均403/`API_TEMP_BANNED`；A/Echo与B/Responses仍200；旧幂等键重放仍403 |
| 独立上游收件 | 两个被拒的A/Responses请求在Harness对应 `client_request_id` 的记录均为0；正常A/Echo与B/Responses各有1条，端点分别为 `/v1/echo`、`/v1/responses` |
| 自动到期和人工提前解除 | 数据库期限越过后A/Responses恢复200，历史封禁保留但 `active=false`；随后A/Echo独立封禁403，管理员提前解除后恢复200 |
| 权威中断 | 暂停本轮唯一PostgreSQL容器时新调用503且Harness收件0；解除暂停后API readiness恢复 |
| 数据库与审计 | 仅A有2条封禁；A合法网关请求5条、B合法请求2条，拒绝请求未新增网关行；A封禁拒绝审计4条，`verify_audit_chain(A)=true` |

脚本在 `finally` 仅停止持有本轮标签的 disposable 容器与本轮子进程。结束后核验该标签下容器0，3078/3079/4178/5478端口均无监听。结果不代表主8080已更新、Web真实浏览器操作、独立第三方复现、真实供应商第二接口、三台物理机器或 WF-09。主库迁移仍需WF-08专项审查与授权。

## 本轮源码回归与文档门禁

隔离集成后重新运行 `corepack npm test`：API120、Harness4、Web52、固定规则实验77，合计253/253；`corepack npm run typecheck`、`corepack npm run build` 均退出0，Web ECharts大块警告不影响构建。`node scripts/check-requirement-traceability.mjs` 为73/73且明确 `implementation_verified=false`；`scripts/secret-scan.ps1` 无常见秘密模式；`scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime` 静态通过，`runtime_checked=false`。这些回归不证明主演示栈已更新。
