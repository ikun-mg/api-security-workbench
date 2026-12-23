# API 安全调用与自动化管控系统

本组负责项目 1 的固定规则管控引擎。调用方通过统一网关访问付费 API，管理员按项目管理凭据、策略和临时封禁。工作台提供规则实验、调用追踪、自动任务与审计记录。项目 2 的行为基线与自适应方法由对抗组独立实现。

## 仓库索引

**[运行与验证](docs/本地运行与验证.md)** · **[准备演示数据](docs/本地演示数据准备.md)** · **[教师基线与证据映射](docs/工程化自检与评分依据.md#21-教师共同基线与项目证据映射)** · **[双项目对抗材料索引](对抗材料/README.md)** · **[文档总览](docs/README.md)**

[课程检查](#课程检查) · [功能与源码](#功能与源码) · [双向对抗](#双向对抗) · [UML 工程图](#uml-工程图) · [工作台演示](#工作台演示) · [验证边界](#验证边界) · [本地运行](#本地运行)

### 课程检查

| 检查项 | 从哪里看 | 如何核对 |
| --- | --- | --- |
| 需求与项目目标 | [项目定位与分工](docs/项目基调与工程基线.md) · [功能、安全及自动化需求](docs/需求规格说明书.md) | [按 REQ 编号查实现、用例和证据](docs/需求追踪矩阵.md) |
| 规约与数据模型 | [接口路径、权限和错误码](docs/接口设计文档.md) · [表、字段和约束](docs/数据模型设计.md) | [实体定义](apps/api/src/access/access.entities.ts) · [数据库迁移](apps/api/src/database/migrations/) |
| 架构与 ADR | [系统分层](docs/架构设计文档.md) · [设计决策目录](docs/adr/README.md) | [原技术栈](docs/adr/ADR-001-技术栈与模块化单体.md) → [替代原因与影响](docs/adr/ADR-006-TypeScript实现栈替代Java基线.md) |
| 项目级 Harness | [开发规范与授权边界](AGENTS.md) · [AI 协作流程](docs/workflow/AI协作开发工作流.md) | [专项工作流](docs/workflow/README.md) · [日志、审计与追踪](docs/可观测性与证据设计.md) |
| Global / Plan / Tasks | [初期计划](docs/plans/第00轮-开发计划.md) · [规格冻结](docs/plans/第01轮-规格冻结计划.md) | [任务拆分与执行规范](docs/workflow/迭代计划与任务执行.md) · [按轮次对照计划、日志和证据](docs/工程演进索引.md) |
| 可执行验证与评价 | [测试用例](docs/测试方案与测试用例.md) · [Eval 判据](docs/Eval规格.md) · [自检指标](docs/工程化自检与评分依据.md) | [测试命令](package.json) · [第94轮 · 274 项测试与 10 组隔离 PostgreSQL 回归](docs/evidence/第94轮/回归输出.txt) · [证据索引](docs/evidence/证据索引.md) |

### 功能与源码

按[功能模块 P01～P08](docs/功能模块说明.md)查找。右栏中的脚本用于复跑，记录和报告用于核对已有结果。

| 要查的行为 | 规则或实现 | 验证入口 |
| --- | --- | --- |
| P01 退出后会话能否被并发请求重新激活 | [认证与会话更新](apps/api/src/auth/auth.service.ts) | [撤销与回写竞争](scripts/verify-session-writeback.mjs) · [MFA 限流与重放](scripts/verify-mfa-throttle.mjs) |
| P01 负责人能否被降级或移除 | [角色权限矩阵](docs/角色权限矩阵.md) · [成员变更与转移](apps/api/src/projects/projects.service.ts) | [负责人保护回归](scripts/verify-owner-guard.mjs) |
| P02 密钥轮换后旧凭据何时失效 | [活跃凭据唯一约束](apps/api/src/database/migrations/1761500000000-unique-active-credential.ts) | [串行与并发轮换](scripts/verify-credential-rotation.mjs) |
| P03 令牌、模型、频率和并发限制 | [令牌校验](apps/api/src/projects/project-token-auth.service.ts) · [策略设置](apps/web/src/components/ProjectManagement.vue) | [负向场景矩阵](docs/负向场景验证矩阵.md) · [13 组专项结果](docs/evidence/第13轮/EVD-13-001-负向场景完整专项验收.md) |
| P04 封禁、重放和新请求谁先检查 | [网关契约](docs/第一版上游与网关契约.md) · [准入顺序的取舍](docs/adr/ADR-044-网关分层准入与短路顺序.md) · [网关源码](apps/api/src/gateway/gateway.service.ts) | [七条路径耗时和收件](docs/evidence/第95轮/EVD-95-001-网关分层路径实测.md) · [准入代码审计](docs/evidence/第95轮/EVD-95-002-准入代码审计.md) |
| P04 发送中断后如何释放名额、防止重发 | [调用状态机](docs/调用状态机.md) · [回收判据](docs/adr/ADR-043-在途发送中断后的回收.md) | [中断回归脚本](scripts/verify-interrupted-send.mjs) · [原始结果](docs/evidence/第92轮/中断发送回收实测.json) |
| P05 再次故障能否重新探活 | [自动化规则](docs/自动化管控设计.md) · [Worker 领取与恢复](apps/api/src/automation/automation.service.ts) | [两次故障与恢复](docs/evidence/第90轮/连续两次故障恢复.json) · [探活与暂停竞争](scripts/verify-probe-pause-race.mjs) |
| P05 人工处置任务与解除通道冻结有何区别 | [任务与通道状态机](docs/自动化状态机.md) · [人工处置](apps/api/src/automation/manual-disposition.service.ts) · [恢复授权](apps/api/src/automation/channel-control.service.ts) | [人工处置记录](docs/evidence/第10轮/EVD-10-001-受控人工处置闭环.md) · [OpenAI 模式隔离验证](docs/evidence/第91轮/OpenAI人工恢复实测.json) |
| P05 哪些窗口能触发自动暂停 | [在线判据](docs/在线固定规则采集与处置规格.md) · [单窗规则](apps/api/src/online-rules/online-fixed-rule.ts) · [双窗复核](apps/api/src/online-rules/online-rule-worker.ts) | [迟到窗口重算](scripts/verify-window-revision.mjs) · [暂停传播与数据库中断](docs/evidence/第53轮/EVD-53-001-当前源码受控暂停隔离回归.md) |
| P06 调用详情如何关联审计 | [证据查询与导出](apps/api/src/observability/observability.service.ts) | [项目隔离与审计关联](scripts/verify-call-evidence.mjs) · [第93轮回归输出](docs/evidence/第93轮/回归输出.txt) |
| P07 如何部署和独立恢复 | [多节点拓扑](docs/多节点部署与运维.md) · [本地 Compose](deploy/compose.yaml) · [备份与复现](docs/备份恢复与独立复现.md) | [审计链和隔离恢复](docs/evidence/第08轮/EVD-08-001-审计完整性与隔离恢复.md) |
| P08 只封禁项目 A 的一个接口，到期自动解除 | [变更前后 CHG-065](docs/changes/CHG-065-项目接口级临时封禁.md) · [封禁服务](apps/api/src/projects/project-api-bans.service.ts) | [双 API 验证脚本](scripts/verify-round78-api-bans.mjs) · [36 项实测与复跑](docs/evidence/第78轮/EVD-78-001-接口级封禁隔离数据库与双API实测.md) |

### 双向对抗

按**被测项目**选行。方案、初测和回执保存在评价方目录。双方提交号、数据批次和文件摘要见[交接核验](docs/evidence/第94轮/EVD-94-001-双向对抗交接核验.md)。

| 被测项目 | 评价方提出的要求 | 初测 | 复检与回执 |
| --- | --- | --- | --- |
| [项目 1 · 本组固定规则](对抗材料/本组-项目1-规则管控/本组-项目1-阶段01-项目内容.md) | [项目 2 要求按项目临时封禁单个接口](对抗材料/对抗组-项目2-行为基线/对抗组-项目2-阶段02-对项目1对抗方案.md) | [0f26f76 · 六项初测通过](对抗材料/对抗组-项目2-行为基线/对抗组-项目2-阶段03-测试结果.md) | [复检不适用 · 六份原始回执](对抗材料/对抗组-项目2-行为基线/对抗组-项目2-阶段04-复检结果.md) |
| [项目 2 · 对抗组行为基线](对抗材料/对抗组-项目2-行为基线/对抗组-项目2-阶段01-项目内容.md) | [本组要求同一接口同时检测 10 秒和 60 秒窗口](对抗材料/本组-项目1-规则管控/本组-项目1-阶段02-对项目2对抗方案.md) | [10f2273 · 混合流短窗误报 29/365](对抗材料/本组-项目1-规则管控/本组-项目1-阶段03-测试结果.md) | [b9e5866 · 原样本 0/365，新样本 0/947](对抗材料/本组-项目1-规则管控/本组-项目1-阶段04-复检结果.md) |

### UML 工程图

| 查阅方向 | 图源与预览 |
| --- | --- |
| 谁能操作、组件如何部署 | [用例图](docs/UML-用例图.md) · [组件图](docs/UML-组件图.md) · [系统架构部署图](docs/UML-系统架构部署图.md) |
| 对象、外键与状态转换 | [领域类图](docs/UML-领域类图.md) · [ER 图](docs/UML-ER图.md) · [调用、任务、通道三张状态机图](docs/UML-状态机图.md) |
| 一次请求如何放行、拒绝或转人工 | [准入流程](docs/UML-核心业务流程图.md) · [正常与异常时序](docs/UML-安全调用与异常处置时序图.md) · [自动化处置活动图](docs/UML-自动化处置活动图.md) |
| 离线判定和在线暂停 | [固定规则判定活动图](docs/UML-固定规则判定活动图.md) · [在线观察窗口活动图](docs/UML-在线观察窗口活动图.md) |
| 核对图与实现 | [图集与一致性说明](docs/UML图索引与一致性说明.md) · [PNG 和 SVG 原图目录](docs/assets/uml/) |

### 工作台演示

用 `node scripts/start-workbench.mjs` 启动独立的全流程工作台（`http://127.0.0.1:18090`），步骤见[运行说明](docs/本地运行与验证.md#全流程工作台)。首页「模块总览」列出 P01～P08 的实时状态，「全流程工作台」可逐环节发送请求、触发检测并恢复通道，见[联调证据](docs/evidence/第97轮/EVD-97-001-全流程工作台联调.md)。

下表对应第97轮之前的分页名称，「实验分析」现为「实验数据」，其余内容并入流程各环节。「实验分析」读取已有的离线聚合报告。「调用与任务」展示经过网关的请求，演示数据使用本地模拟上游。两处的数量分别按窗口和调用统计。

| 工作台位置 | 可以查看什么 | 直接核对 |
| --- | --- | --- |
| 实验分析 | 点击「加载固定规则结果」查看 1,920 个合成窗口。进入讲解模式，用左右键切换正常、明确违规、缓慢增长、重试与故障、合法批量，Esc 退出 | [五类实验规格](docs/固定规则实验规格.md) · [数据生成](scripts/experiments/generate.mjs) · [规则实现](scripts/experiments/engines.mjs) · [评分](scripts/experiments/score.mjs) |
| 实验分析 · 版本对比 | 切换 fixed-v2 和 fixed-v3，点击分流或判定格查看同一批数据上的误报、漏报。正式离线版本为 fixed-v3，fixed-v4 仍是候选 | [v3 事件保持](docs/evidence/第17轮/EVD-17-001-固定规则事件保持与观察验证.md) · [v4 本地封存评分](docs/evidence/第46轮/EVD-46-001-fixed-v4封存样本一次性评分.md) · [讲解组件](apps/web/src/components/ScenarioStudio.vue) · [场景联动](docs/evidence/第70轮/EVD-70-001-场景联动与讲解验证.md) · [页面回归](docs/evidence/第82轮/EVD-82-001-文档与页面回归核对.md) |
| 实验分析 → 运行开发搜索 | 已完成 MFA 的管理员可运行四个候选的开发集比较。页面不接收逐条标签，搜索不写线上策略 | [搜索器](scripts/experiments/optimize-soft-rules.mjs) · [浏览器实测](docs/evidence/第61轮/EVD-61-001-工作台管理员MFA端到端隔离验证.md) · [拒绝路径](docs/evidence/第62轮/EVD-62-001-固定规则搜索拒绝路径实测.md) |
| 调用与任务 | 按演示步骤准备 5 条主调用，从调用号查看状态转换、核对任务和审计。Harness 单独记录收件 | [工作台源码](apps/web/src/App.vue) · [模拟上游规格](docs/测试Harness规格.md) · [收件记录实现](apps/harness/src/harness.ts) |
| 在线观察 | 查看窗口是否完整、是否迟到和缺失区间。自动暂停默认关闭，仅限明确授权的单个本地 Harness 项目。规则暂停后须人工恢复 | [窗口面板](apps/web/src/components/OnlineRuleWindows.vue) · [缺窗识别](docs/evidence/第72轮/EVD-72-001-在线观察缺窗可见性验证.md) · [持久记录](docs/evidence/第73轮/EVD-73-001-在线观察缺窗持久证据.md) · [容量实测](docs/evidence/第74轮/EVD-74-001-在线缺窗扫描容量实测.md) · [故障隔离](docs/evidence/第75轮/EVD-75-001-缺窗扫描故障隔离实测.md) |
| 项目设置 → 接口级临时封禁 | 管理员选择项目和接口，填写到期时间及原因。用同项目另一接口、另一项目同一接口作对照，再核对到期失效。演示前需确认已应用第 17 项迁移 | [变更理由](docs/adr/ADR-041-项目接口级临时封禁.md) · [管理路由](apps/api/src/projects/project-api-bans.controller.ts) |

### 验证边界

- **安全检查**　[威胁模型](docs/威胁模型.md) · [安全设计与验证](docs/安全设计与验证.md) · [OWASP ASVS 映射](docs/OWASP-ASVS-5.0.0映射.md)。[并发复核](docs/evidence/第96轮/EVD-96-001-并发复核.md)记录两项开放风险。暂停提交后，已通过通道检查的请求仍可能完成准入。人为持续锁住观察窗口时，合法请求可能超时返回 500。
- **部署状态**　[命名卷验证](docs/evidence/第65轮/EVD-65-001-隔离Compose命名卷持久化与顺序启动.md) · [主栈保全升级](docs/evidence/第68轮/EVD-68-001-主演示栈保全升级.md) · [演示链路复核](docs/evidence/第71轮/EVD-71-001-当前演示链路与部署状态复核.md)。第 71 轮核验主栈时已应用 15 项迁移，当前源码有 19 项。尚未确认主栈已部署接口级封禁。真实上游、外部三物理节点、全系统独立复现与人工签署仍待完成，见[验收清单](docs/本地完成审计与外部门禁清单.md)。
- **版本与历史**　[变更目录](docs/changes/README.md) · [轮次计划](docs/plans/) · [迭代日志](docs/logs/) · [历史归档](docs/archive/README.md)。跨组结论仅适用于表中受测版本。

## 本地运行

首次运行先查阅页首的「运行与验证」。已有数据库的安装请保留原卷，迁移或恢复需另行授权。

本地开发需要 Node.js 24、npm 11.19.1 或更高版本、Docker Desktop 与 Docker Compose。仓库用 `packageManager` 和容器构建层固定 npm 11.19.1。若系统 npm 较旧，可使用 `corepack npm` 获取仓库固定版本。以下命令安装依赖、检查类型、运行测试并构建项目。

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

真库回归使用带 pgcrypto 的 PostgreSQL 工具目录（`PG_BIN`），可用 `VERIFICATION_TMPDIR` 指定已存在的临时父目录。执行 `npm run test:pg` 会编译当前 API，顺序启动十个一次性 PostgreSQL 集群并验证并发、权限、恢复及窗口行为。

当前范围暂缓金额预算、费用结算和成本分析。
