# EVD-61-001：工作台管理员 MFA 端到端隔离验证

## 证据元数据

- 日期：2026-10-17
- 关联：`REQ-F-028`、`REQ-S-013`、`REQ-N-014`、`TC-N-048`、`TC-S-043`、第61轮计划
- 环境：Windows 本机；当前工作区构建产物；PostgreSQL 18.1-alpine 一次性容器；Nest API；Vite Web；Microsoft Edge headless
- 运行标识：最终复核运行 `8871d1d7-24e3-420e-9a35-3beddd6516d8`；开发搜索 `soft-optimization-dev-2026-10-17T15-08-54-476Z-6294b947`
- 真实性边界：真实本机 HTTP、真实密码/TOTP 管理员会话、真实 Web 浏览器和真实 PostgreSQL；搜索数据仍是合成开发数据并已揭盲

## 方法与结果

运行命令：`node scripts/verify-round61-admin-search.mjs`。脚本使用一次性随机数据库口令、仅本次容器中的临时测试账户和短时本地端口，不复用演示账户；管理员账号 MFA 已确认，浏览器通过登录 API 提交密码及当期 TOTP。API 与 Web 采用实际服务代码，未替换 `UserAuthGuard`、`SystemAdminGuard` 或搜索服务。

| 验证项 | 实际结果 |
| --- | --- |
| 管理员浏览器登录与 MFA | 成功进入工作台 |
| 管理员按钮触发真实 API 搜索 | HTTP 200，返回有效 request_id/run_id |
| 固定规则汇总和页面渲染 | 4 个候选；每候选 5 类场景；汇总表 4 行，展开后场景表 20 行 |
| 普通用户界面与后端授权 | 按钮不可见；以真实登录会话直连接口返回 403 |
| API 结果对象私密字段键扫描 | 禁止字段 0 |
| 浏览器错误 | 0 |
| 真实上游调用 | 0 |
| 构建与全仓测试 | API/Web build 成功；API 106/106、Harness 4/4、Web 28/28、固定规则实验 77/77，共 215/215；三工作区 typecheck 成功 |
| 依赖生产审计 | `npm audit --omit=dev`：0 vulnerabilities |
| 仓库秘密扫描与静态交接预检 | `scripts/secret-scan.ps1` 未发现常见秘密模式；handoff preflight passed，27必需文件、332 Markdown、271本地链接、11 UML文档、14 Mermaid块及14 SVG/PNG、8 Compose服务；`clean=false`（已有工作区改动），`runtime_checked=false`（显式 `-SkipRuntime`） |

实际管理员工作台页面截图：[工作台管理员搜索结果.png](工作台管理员搜索结果.png)。截图由最终复核浏览器运行生成并目视检查；包含真实搜索汇总及五类场景明细，不含测试口令、TOTP seed/验证码或会话令牌。SHA-256：`75AFE0C59E6A6B74DCEB514BCEEDA9387359C59E98D32CA56F07BFAE244BE1D0`。API 聚合摘要 SHA-256：`39C6E43F94CE110DA0F5E073B77C0C40DEF725A956A36570C6990DCD1FE82D5C`。

## 隔离和清理

- 数据库名为本轮专用 `gateway_round61`；随机凭据仅通过短时子进程环境和本轮容器环境传递，未放入命令行参数、仓库或证据。
- 容器带本轮唯一 `codex.owner=codex-r61-admin-search` 标签、无持久化卷。脚本退出前按容器 ID 与标签校验后停止，`--rm` 移除容器。
- 运行结束复核标签容器不存在，端口 5461、3061、5176 均无监听。
- 没有连接、查询、迁移、重启或更新主 Compose/其数据库；没有调用 Harness 上游或供应商；没有触发自动处置。
- 完整搜索材料按既有工作流留在 Git 忽略的 `reports/experiments/<run-id>/private/`；本证据只登记聚合结果摘要，不复制标签、种子、生成参数或逐样本预测。

## 结论与限制

本轮补上第60轮缺少的“真实管理员 MFA → 浏览器按钮 → 真实 API Guard → 固定搜索 → 页面渲染”本机隔离链路；并以真实普通用户会话验证界面隐藏之外的 API 拒绝。当前工作台源码在隔离环境可演示。

这不是对当前正在运行主 Compose 的更新或验收：EVD-51-001 所见镜像/迁移漂移未处理，更新仍需 WF-08 数据保护审查；本轮不证明生产配置、三台物理机器、真实上游/密钥、独立组复现或教师/WF-09 验收。搜索结果为已揭盲开发数据，不是隐藏测试或真实流量表现；正式 fixed-v3 和线上规则未变。
