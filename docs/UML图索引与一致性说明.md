# UML 图索引与一致性说明

## 1. 目的

UML 图用于把需求、架构、数据、接口、状态、部署和运行证据连接起来，不作为脱离实现的装饰图。图中“已实现”“目标部署”和“外部门禁”必须明确区分。

## 2. 图集

| 图文说明 | 直接看图 | 回答的问题 | 权威对照 |
| --- | --- | --- | --- |
| [用例图](UML-用例图.md) | [PNG](assets/uml/use-case.png) | 哪些主体能做什么 | 需求规格、角色权限矩阵 |
| [领域类图](UML-领域类图.md) | [PNG](assets/uml/domain-class.png) | 核心对象、服务和职责如何组织 | 代码模块、数据模型 |
| [ER 图](UML-ER图.md) | [PNG](assets/uml/er.png) | 权威数据实体如何关联 | TypeORM 实体、迁移、数据模型 |
| [组件图](UML-组件图.md) | [PNG](assets/uml/component.png) | Web、API、Worker、数据库和上游如何依赖 | 架构设计、Compose |
| [核心业务流程图](UML-核心业务流程图.md) | [PNG](assets/uml/core-business-flow.png) | 封禁、幂等短路和新调用如何分流 | 网关契约、调用状态机 |
| [系统架构部署图](UML-系统架构部署图.md) | [PNG](assets/uml/deployment.png) | 本地和三物理节点如何部署 | 多节点部署与运维 |
| [安全调用与异常处置时序图](UML-安全调用与异常处置时序图.md) | [正常调用](assets/uml/gateway-normal-sequence.png) / [异常处置](assets/uml/gateway-exception-sequence.png) | 正常结果和执行未知如何交互 | 接口、网关、自动化设计 |
| [自动化处置活动图](UML-自动化处置活动图.md) | [PNG](assets/uml/automation-activity.png) | Worker 的领取、核对、重试和人工门禁如何分支 | 自动化状态机 |
| [固定规则判定活动图](UML-固定规则判定活动图.md) | [PNG](assets/uml/fixed-rule-activity.png) | v3 候选、事件保持、退出与容量观察如何判定 | 固定规则实验规格、`scripts/experiments/engines.mjs`；仅离线验证 |
| [在线观察窗口活动图](UML-在线观察窗口活动图.md) | [PNG](assets/uml/online-observer-activity.png) | 采集、投影、双窗核验、受控暂停与人工恢复怎样分支 | 在线固定规则采集与处置规格、`apps/api/src/online-rules/`、通道控制 |
| [状态机图](UML-状态机图.md) | [调用](assets/uml/call-state.png) / [任务](assets/uml/automation-task-state.png) / [通道](assets/uml/channel-state.png) | 调用、任务和通道状态怎样转换 | 两份状态机权威文档 |

全部渲染文件位于 `docs/assets/uml/`。每份图文说明在页面顶部嵌入 PNG 预览，同时保留 SVG 源图链接和 Mermaid 源码。第29轮受影响的 ER、领域类、通道状态和在线活动图已依据对应权威文档更新，并需重新渲染 SVG/PNG 目视检查。固定规则离线活动图不证明线上规则表现；本地在线图不证明真实上游、生产或物理部署。

## 3. 一致性规则

1. 图中的角色必须来自 `角色权限矩阵.md`，页面是否显示不能代替后端授权；
2. 类和实体必须能定位到 `apps/api/src` 或明确标记为目标模型；
3. 接口名称、状态和错误语义以接口文档及状态机为准；
4. 当前 Compose 只能证明本地多进程，部署图中的三物理节点属于课程目标，未验证前不得着色为完成；
5. Harness 必须标为模拟上游，不能画成真实 OpenAI 证据；
6. 代码、迁移、权限、状态或部署变更时，同轮检查受影响 UML；
7. Mermaid 源码与说明文本一同进入 Git，确保可审查、可复现和可差异比较。

## 4. 并发与多节点表达

本项目不是单线程顺序系统。组件图和部署图明确两个 API、两个 Worker 与共享 PostgreSQL；正常调用时序和核心流程图明确项目级准入锁、幂等绑定及并发配额临界区；自动化活动图明确 `SKIP LOCKED` 领取、租约、跨 Worker 接管、迟到结果隔离和唯一操作键。UML 采用多张互补视图拆分复杂度，不以一张“大而全”图掩盖并发、安全边界或人工责任。

## 5. 版本核对

第95轮修正网关分层准入与两张时序图。第96轮修正[在线观察窗口活动图](UML-在线观察窗口活动图.md)的重放、发送和观察分支，更新[用例图](UML-用例图.md)下的验收说明。历次渲染与追补说明见[UML 变更记录](archive/UML变更记录.md)。
