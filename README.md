# API 安全调用与自动化管控系统

本仓库用于网络安全实训与 Web 工程化课程的综合项目。项目目标是在多台物理机器上部署一个完整 Web 系统；当前仓库已完成本地多进程替代验证，三台物理机器部署仍属于待执行的课程验收条件。系统通过统一调用网关隔离真实上游密钥，对项目身份、权限、调用策略和异常状态进行管控，并以自动化处置、全链路追踪、安全验证和独立复现证明系统行为。

第 11 轮是完整本地聚合基线，状态以 EVD-11-002 为准；第 12 轮增加独立复现交接预检。第 13 轮进一步把权限、输入、并发、自动化、故障、篡改、认证和入口攻击形成 13 组负向专项，状态以 EVD-13-001 为准。上述本地闭环均不等于真实上游、外部物理节点、独立复现或 WF-09 验收通过。

## 当前范围

第一阶段围绕以下能力展开：

- 项目、成员、角色和跨项目数据隔离；
- 上游密钥保护与受限项目令牌生命周期；
- 一种上游、一类非流式文本请求的安全调用链；
- 接口、模型、请求量、并发和单次资源策略；
- 无效凭据拒绝、异常核对、故障暂停、有限探测和受控恢复；
- 持久化后台任务、重复投递防护和人工处置；
- 三物理节点部署目标、共享权威状态和本地多实例故障验证；
- 可观测性、审计证据、安全测试和跨组复现。

当前不实施金额预算、费用结算和成本分析。这些内容作为后续扩展保留，不纳入当前阶段完成条件。

## 项目共同基线

项目同时遵循两条主线：

- **工程化主线**：需求、设计、实现、测试、部署、运维、变更和复现；
- **安全主线**：资产、威胁、权限、控制、攻击、处置、证据和责任。

所有重要结论应形成同一条可追踪链路：

```text
需求编号 -> 设计位置 -> 实现模块 -> 测试或 Eval -> 日志与 Trace -> 证据 -> 迭代与版本
```

## 文档入口

- [项目基调与工程基线](docs/项目基调与工程基线.md)
- [需求规格说明书](docs/需求规格说明书.md)
- [架构设计文档](docs/架构设计文档.md)
- [功能模块说明](docs/功能模块说明.md)
- [自动化管控设计](docs/自动化管控设计.md)
- [测试方案与测试用例](docs/测试方案与测试用例.md)
- [安全设计与验证](docs/安全设计与验证.md)
- [OWASP ASVS 5.0.0 适用控制映射](docs/OWASP-ASVS-5.0.0映射.md)
- [备份恢复与独立复现](docs/备份恢复与独立复现.md)
- [需求追踪矩阵](docs/需求追踪矩阵.md)
- [本地完成审计与外部门禁清单](docs/本地完成审计与外部门禁清单.md)
- [负向场景验证矩阵](docs/负向场景验证矩阵.md)
- [双项目统一开发与交叉评价标准](docs/双项目统一开发与交叉评价标准.md)
- [UML 图索引与一致性说明](docs/UML图索引与一致性说明.md)
- [UML 渲染图目录](docs/assets/uml/)
- [项目工作流索引](docs/workflow/README.md)
- [角色权限矩阵](docs/角色权限矩阵.md)
- [调用状态机](docs/调用状态机.md)
- [自动化状态机](docs/自动化状态机.md)
- [测试 Harness 规格](docs/测试Harness规格.md)
- [第一版上游与网关契约](docs/第一版上游与网关契约.md)
- [第 01 轮规格冻结计划](docs/plans/第01轮-规格冻结计划.md)
- [第 02 轮工程骨架计划](docs/plans/第02轮-工程骨架计划.md)
- [第 03 轮身份项目与凭据计划](docs/plans/第03轮-身份项目与凭据计划.md)
- [第 04 轮调用网关与幂等计划](docs/plans/第04轮-调用网关与幂等计划.md)
- [第 05 轮自动任务与异常处置计划](docs/plans/第05轮-自动任务与异常处置计划.md)
- [第 06 轮证据工作台与可观测计划](docs/plans/第06轮-证据工作台与可观测计划.md)
- [第 07 轮真实性复核与安全修正计划](docs/plans/第07轮-真实性复核与安全修正计划.md)
- [第 08 轮审计完整性与恢复交付计划](docs/plans/第08轮-审计完整性与恢复交付计划.md)
- [第 09 轮认证防护与浏览器安全计划](docs/plans/第09轮-认证防护与浏览器安全计划.md)
- [第 10 轮人工处置闭环计划](docs/plans/第10轮-人工处置闭环计划.md)
- [第 11 轮入口请求边界与错误语义计划](docs/plans/第11轮-入口请求边界与错误语义计划.md)
- [第 12 轮独立复现交接预检计划](docs/plans/第12轮-独立复现交接预检计划.md)
- [第 13 轮负向场景完整验证计划](docs/plans/第13轮-负向场景完整验证计划.md)
- [第 14 轮双项目统一开发与互评标准计划](docs/plans/第14轮-双项目统一开发与互评标准计划.md)
- [第 06 轮迭代日志](docs/logs/第06轮-迭代日志.md)
- [第 07 轮迭代日志](docs/logs/第07轮-迭代日志.md)
- [第 08 轮迭代日志](docs/logs/第08轮-迭代日志.md)
- [第 09 轮迭代日志](docs/logs/第09轮-迭代日志.md)
- [第 10 轮迭代日志](docs/logs/第10轮-迭代日志.md)
- [第 11 轮迭代日志](docs/logs/第11轮-迭代日志.md)
- [第 12 轮迭代日志](docs/logs/第12轮-迭代日志.md)
- [第 13 轮迭代日志](docs/logs/第13轮-迭代日志.md)
- [第 14 轮迭代日志](docs/logs/第14轮-迭代日志.md)

UML 图集包括用例、领域类、ER、组件、核心业务流程、目标部署、安全调用与异常处置时序、自动化处置活动和状态机图。图中的目标三物理节点和真实上游不代表已经部署或验证，完成状态仍以追踪矩阵和证据索引为准。

## 仓库规则

- `AGENTS.md` 是 AI Agent 的项目工程上下文和行为边界；
- 计划与迭代日志按轮次拆分；
- UML 同时保存可审查的 Mermaid 源码和渲染 SVG，角色、模块、数据、状态或部署变化必须同步更新；
- 正式工程文档不混入答辩稿、PPT、聊天记录或老师课件截图；
- 截图只有在能够证明真实运行结果时才进入证据目录；
- 未经测试和证据验证的内容不得标记为“已完成”；
- UML 中出现的目标节点或外部能力不得当作运行证据；
- 仓库不得保存真实上游密钥、项目令牌或其他敏感信息。

## 本地运行

环境要求：Node.js 24、npm 11.19.1 或更高版本、Docker Desktop 与 Docker Compose。仓库用 `packageManager` 和容器构建层固定 npm 11.19.1；若系统 npm 较旧，可使用 `corepack npm` 获取仓库固定版本。首次运行：

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

复制 `.env.example` 时必须替换本地占位秘密；32 字节主密钥可在 PowerShell 中生成：

```powershell
[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
```

只启动主机进程时，可分别运行 `npm run dev:api`、`npm run dev:harness` 和 `npm run dev:web`。默认 API 地址为 `http://127.0.0.1:3000/api/v1`，Harness 默认地址为 `http://127.0.0.1:4100`。

容器组合的标准顺序为：

```powershell
docker compose -f deploy/compose.yaml build api
docker compose -f deploy/compose.yaml build harness
docker compose -f deploy/compose.yaml build web
docker compose -f deploy/compose.yaml up -d postgres
npm run migrate:compose
docker compose -f deploy/compose.yaml up -d api worker harness web
docker compose -f deploy/compose.yaml ps
```

Windows 中文路径下不要使用并行 Compose 构建；本机 Docker Desktop 4.84.0 已观察到 BuildKit 会话头兼容故障，顺序构建可避开该问题。开发组合中的 Harness 仅连接内部网络，不向主机公开端口。

一键本地代码校验使用 `pwsh -NoProfile -File scripts/verify.ps1`，常见秘密模式检查使用 `pwsh -NoProfile -File scripts/secret-scan.ps1`。真实上游仍保持关闭。

聚合本地验收使用 `pwsh -NoProfile -File scripts/acceptance-local.ps1`。该入口从 fail-fast 代码校验、顺序构建、迁移和有界就绪检查开始，执行第 03～11 轮系统回归、审计链与隔离恢复、两个真实 Edge 流程及秘密扫描；最终边界明确真实上游、物理节点和人工 WF-09 均为 false。第 11 轮最终通过结果见 EVD-11-002。

第 03 轮访问控制回归使用 `scripts/verify-round03-access.ps1`。运行前只通过进程环境变量 `ROUND03_ADMIN_SESSION` 注入一个已完成近期复验的本地管理员会话；脚本不保存或输出该令牌，并会创建唯一的测试用户和已停用测试项目。

第 04 轮网关回归使用 `scripts/verify-round04-gateway.ps1`，通过进程环境变量 `ROUND04_ADMIN_SESSION` 注入近期复验会话。脚本只使用课程测试文本与假密钥，验证双实例幂等、策略拒绝、执行未知和 Harness 三方证据，不访问真实 OpenAI。

本地 Compose 无现成管理员会话时，可运行 `scripts/verify-round04-gateway-local.ps1`。它创建十分钟有效且不能通过密码登录的本地测试管理员夹具，调用原网关脚本，并在退出路径停用夹具用户、会话、项目和令牌；不得用于外部或生产环境。

项目配额并发补充回归使用 `scripts/verify-round04-quota.ps1`，要求本地 Compose 双 API、数据库和 Harness 已运行。它直接创建专用数据库夹具，执行不同键的双实例并发请求并独立核对 Harness；最终只停用本次夹具，不删除历史记录。该脚本不验证管理员身份流程，不能替代完整网关回归。

第 05 轮自动任务回归使用 `scripts/verify-round05-automation.ps1`。脚本启动两个本地 worker，使用临时项目验证可信响应 ID 核对、无可信 ID 转人工、重复投递、过期租约接管、双 worker 争用、故障暂停、暂停期间零上游请求、有限探测、受控恢复及撤销令牌不恢复；退出时仅停用自身夹具。

第 07 轮安全真实性回归使用 `scripts/verify-round07-security.ps1`，在双 API 和共享 PostgreSQL 上验证撤销/准入线性化、撤销后零上游发送、负责人并发转移单胜者和跨实例退出。第 05/06 轮脚本同时作为能力恢复和字段级权限的受影响回归。

第 08 轮恢复回归使用 `scripts/verify-round08-recovery.ps1`，在仓库外临时目录创建带 SHA-256 的逻辑备份，拒绝单字节改写副本，并恢复到断网的一次性 PostgreSQL 集群；脚本不会 restore、清空或覆盖权威主库。备份可能含敏感摘要和密文，不得进入仓库或证据。

第 10 轮人工处置回归使用 `scripts/verify-round10-manual.ps1`，在双 API 与共享 PostgreSQL 上验证角色和近期复验、三种决定、并发冲突、安全重放、追加责任记录及审计链。`scripts/verify-round10-browser.ps1` 使用一次性 MFA 项目负责人夹具和真实 Edge 验证登录、不同时间步 TOTP 复验、提交与权威状态刷新；两者均只停用自己的夹具，不处理真实任务。

第 11 轮入口回归使用 `scripts/verify-round11-ingress.ps1`，有界等待主 API、第二 API 和 Nginx Web 就绪后，从 Compose API 容器验证 128 KiB JSON、畸形 JSON、明文超限和 gzip 解压超限。三入口及聚合结果见 EVD-11-002。

独立交接前运行 `pwsh -NoProfile -File scripts/preflight-handoff.ps1`。它默认要求 `master`、干净工作区、固定工具版本、完整文档/UML/Compose 拓扑、EVD-11-002 原始输出摘要、秘密扫描和本地四入口健康全部通过。`-SkipRuntime` 仅用于离线制品检查，不能证明系统可运行；`-AllowDirty` 仅供脚本开发调试，不能作为正式交接结论。

完整本地负向专项使用 `pwsh -NoProfile -File scripts/verify-negative-scenarios.ps1`。该入口从当前源码重新执行测试、构建、镜像、迁移和就绪，再运行 13 组攻击/故障验证；任一步失败立即停止。最终 JSON 明确标记 Harness 来源及真实上游、物理节点、生产 Edge/KMS、独立复现和 WF-09 边界。

## 完成状态说明

文档中的“必须”“应当”和验收条件描述的是目标基线，不表示当前已经实现。实际状态以需求追踪矩阵、测试结果、证据索引和迭代日志共同为准。
