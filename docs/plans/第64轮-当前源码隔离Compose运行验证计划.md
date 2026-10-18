# 第64轮 当前源码隔离 Compose 运行验证计划

日期：2026-10-17～18。状态：已完成（本机隔离运行验证）。工作流：WF-02/04/07。关联 `REQ-N-003`、`REQ-N-006`、`REQ-N-009`、`REQ-N-011`、`TC-N-050`、`EVD-64-001`。

## 目标

在不修改或重启演示主 Compose、不连接真实上游的前提下，以当前工作区源码构建一套可销毁的隔离 Compose 项目，验证数据库迁移、API 健康状态、Web 页面入口和 Harness 连通性，补足“仓库源码当前可启动”的运行证据。

## 范围与限制

- 仅使用本地 Docker、受控 Harness 和全新 disposable PostgreSQL；Compose 项目名、镜像标签、网络、卷和宿主机端口均与主栈隔离。
- 禁止执行主项目的 `down`、重建、重启、迁移、清空或卷操作；不查询或导出主库业务数据。
- 禁止使用真实上游、密钥、外部物理节点或公网入口；本轮不验证这些边界。
- 全新数据库只应用当前工作区迁移。完成验证后只清理本轮精确命名的隔离资源，并保留去敏命令输出及结果摘要。
- 如遇端口冲突、项目/卷名不符、Compose 合并后仍含主栈端口或资源标签不符，立即停止，不尝试触碰冲突资源。

## 用例与验收条件

1. `TC-N-050`：隔离 Compose 配置须解析成功，项目资源名前缀独立，端口不与主栈冲突；最终 API/Worker 进程必须在数据库迁移完成后启动。
2. 同一隔离项目完整构建并启动 API、Worker、Web、Harness 和全新 PostgreSQL；数据库健康且迁移到当前源码最新版本。
3. 当前源码 API liveness/readiness 达到预期，Web 首页和静态资源返回成功，Web 代理的受保护 API 路由返回认证拒绝而非路由缺失；Harness 健康响应来自受控模拟上游。
4. 采集 Compose 状态、HTTP 状态、迁移终态与本轮构建提交 SHA；任何失败如实记录并进入 WF-06，不隐去或修改预期。
5. 停止仅限本轮独立项目的服务并复核演示主栈仍在；本轮新建的隔离数据库卷保留，删除需另行满足 WF-08 数据操作授权。

## 实施步骤

1. 解析并核对隔离 Compose 覆盖配置、项目名、标签、卷与端口；运行前置主栈只读快照。
2. 以独立项目顺序构建镜像；只启动 disposable PostgreSQL，应用当前全部迁移；确认迁移完成后再启动 API/Worker/Web/Harness 应用进程。
3. 从宿主机和容器网络分别执行健康、页面、认证拒绝及 Harness 探测。
4. 保存原始输出并以运行环境/边界标注建立 `EVD-64-001`。
5. 按精确资源名清理隔离栈，再复核主栈未受影响。
6. 同步测试方案、需求追踪矩阵、证据索引、README、必要的运行说明和第64轮日志；部署 UML 只在拓扑发生变化时更新，本轮不改变目标三物理节点图。
7. 执行相关回归、秘密扫描、静态交接预检和 Git 检查；按用户已确认的仓库同步要求提交并推送。

## 退出条件

当前工作区源码的隔离启动结果有可复核原始证据；测试失败/跳过、数据库迁移数、端口/资源隔离、主栈前后状态和模拟/真实边界明确；相关文档互相一致。该轮结果仅代表当前源码在本机隔离 Compose + Harness 环境可运行，不代表主演示栈已更新、真实上游、外部物理节点、独立复现或 WF-09 完成。

## 执行结果

- 工作区源码基线提交：`2861aa58e8ba40b62277a7d26855c24a0f90bbc6`；本轮仅新增计划、验证覆盖配置和文档，没有修改业务源代码或主 `deploy/compose.yaml`。
- 新增 `deploy/compose.verification.yaml`，Compose 项目名使用 `codex-r64`，镜像标签为 `api-security-control-verify-*`，端口映射为 `13000/13001/18080`，解析出的数据库卷为 `codex-r64_gateway-postgres`。验证前这些端口未监听；演示主栈继续占用原有 `3000/3001/8080`。
- 首次并行 `up --build` 遇到 Docker Desktop BuildKit 会话头错误；未创建容器。改为 API、Harness、Web 顺序构建后均成功，镜像摘要分别为 `sha256:62f54477c68094153e7333d4a8c15ad7e613cffdba2c2aea3e720b0fa7a99b5b`、`sha256:4b737f3d695da2e41097d294d83b9921284bfee86fbb1a1f6225a6c1b5e6855d`、`sha256:b54c8676415522593280e6985c6db9266fa1ba0da9200301f4677825b2b840d7`。
- 执行偏差：首次全栈 `up` 发生在迁移之前，Worker 在表尚不存在期间失败关闭并自动重启；此操作顺序不符合计划/README。对隔离库完成15项迁移后，停止并重新启动应用服务。最终 API/Worker 进程运行在已迁移数据库上；两个 Worker 容器 `restart=0`，四个实例心跳在15秒内更新。该失败与纠正保留于 EVD，不将首次失败隐去。
- API 两实例 liveness/readiness 均为200；Web 首页与构建后的 JS 资源为200；经 Web 的未认证 `/api/v1/auth/me` 返回401；从 API 容器访问 Harness `/health/ready` 返回200；数据库迁移行数为15。Web CSP 与 `X-Content-Type-Options: nosniff` 存在。
- 完整测试：API 106/106、Harness 4/4、Web 28/28、固定规则实验77/77，共215/215；三个工作区 typecheck 通过。容器构建已通过 API TypeScript build、Harness TypeScript build、Web `vue-tsc` 与生产 Vite build。
- 主栈前后只做 Compose 状态/端口只读核对，七个容器保持运行且仍只发布 `127.0.0.1:3000/3001/8080`；没有向主栈执行迁移、构建、重启或数据库请求。物理节点、真实上游、独立复现及 WF-09 未验证。
- 本轮隔离服务已按唯一项目名停止；其 disposable named volume 保留，不对其执行删除。隔离卷清理另受 WF-08 数据操作门禁约束。
- `scripts/secret-scan.ps1`、`git diff --check`、`scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime` 通过；静态预检扫描341份Markdown、279条本地链接及11份UML文档，明确 `clean=false`、`runtime_checked=false`。该预检仅作静态仓库检查。

原始运行摘要与环境标识见 [EVD-64-001](../evidence/第64轮/EVD-64-001-当前源码隔离Compose运行验证.md)。

第65轮后续复核：上述命名卷存在，但实际PGDATA归属匿名父卷；本轮未覆盖命名卷持久化或容器重建。第65轮将此缺口纳入TC-N-051，并在EVD-64-001明确订正，保留原运行记录。
