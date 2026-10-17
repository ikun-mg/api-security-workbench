# ADR-006 TypeScript 实现栈替代 Java 基线

- 状态：已采纳，取代 ADR-001 的语言与框架部分
- 日期：2026-09-03
- 关联：REQ-N-001、REQ-N-007～009

## 背景

第 02 轮环境盘点发现：本机只有 Java 8 且没有 Maven，不满足 ADR-001 的 Java 21/Spring Boot 3 前提；Node.js 24.13.0、npm 11.6.2 和 Git 可用。Docker CLI 已安装但服务端当时未启动。

继续 Java 方案需要额外安装系统级 JDK/Maven，或把所有开发验证绑定到尚未运行的 Docker 服务，增加环境改动和迭代阻塞。项目的接口、领域、安全、一致性和多节点目标并不依赖 Java。

## 候选方案

1. 安装 Java 21 和 Maven，保持 ADR-001；
2. 只在 Docker 中构建 Java 项目；
3. 改用 Node.js/TypeScript、NestJS、Vue 和 PostgreSQL。

## 为什么选择方案 3

三种方案都能保留相同的业务和安全目标。方案 1 的 Java 生态并无原则性缺陷，但当时必须先改变本机工具链；方案 2 免去宿主机安装，却把每次基础验证依赖于尚未运行的 Docker 服务。方案 3 使用已可用的 Node/npm，前后端同语言，并继续把事务、锁与租约放在 PostgreSQL；因此当时的优势是更快得到可运行、可测试的基线，不是“TypeScript 更安全”或“Java 无法实现”。如后续依赖治理、性能或维护证据推翻此权衡，应另写 ADR，而不是改写本次历史。

## 决策

采用方案 3：

- 后端：Node.js 24、TypeScript、NestJS；
- 前端：Vue 3、TypeScript、Vite；
- 数据访问：TypeORM 与 PostgreSQL；
- 数据迁移：版本化 SQL/TypeORM migration，不启用生产自动同步；
- 测试：Vitest/Jest 等与选定版本兼容的工具、Supertest、浏览器端到端测试；
- 入口、可观测、任务和多节点设计保持原 ADR 不变；
- 使用 npm lockfile 固定依赖，不使用无约束浮动版本。

具体版本以第 02 轮实际安装成功并通过构建测试的 lockfile 为准。进入实现前通过 npm registry 核对了 NestJS 12、Vue 3、Vite、TypeORM、PostgreSQL 驱动和测试工具的当前发布与 Node 引擎要求。

## 影响

- 优点：与现有环境匹配、前后端统一 TypeScript、降低初始工具链阻塞；
- 风险：Node 生态依赖面较大，需要严格锁定、审计和更新；
- 安全：框架守卫不能替代资源级授权，TypeORM 不能替代项目边界约束；
- 一致性：事务、锁、任务租约和幂等仍由 PostgreSQL 提供权威保证；
- 多节点：同一后端制品通过 API 或 worker 运行角色启动。

## 迁移与回退

当前尚无业务代码和数据，因此切换无数据迁移。若第 02 轮无法完成可运行骨架、迁移和测试，可回退 Java 方案；回退必须通过新 ADR，不覆盖本记录。

## 验证

第 02 轮必须证明：依赖可重复安装、后端与前端可构建、健康检查可运行、数据库迁移可执行、基础测试通过、lockfile 和启动说明完整。

环境盘点和实际安装/构建/迁移结果分别见 EVD-02-001～005。它们支持“在当时环境中选择方案 3 可落地”，不构成跨技术栈性能比较实验。
