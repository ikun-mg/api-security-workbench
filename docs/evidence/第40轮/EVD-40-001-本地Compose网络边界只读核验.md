# EVD-40-001 本地 Compose 网络边界只读核验

## 结论

2026-10-17 对仓库 Compose 配置和运行中的 `api-security-control` 项目做了只读核验。脚本退出码为0：配置与运行时的7个服务、2个网络、端口发布及成员关系符合本地拓扑预期；权威数据库网只供内部服务使用；Web 与两个 API 映射到宿主机 loopback；PostgreSQL、Harness 和两个 Worker 没有宿主机端口发布。

这只证明本机 Docker Compose 当前边界，不证明外部节点或生产网络安全。

## 实际观察

- 服务：`api`、`api-secondary`、`web`、`postgres`、`harness`、`worker`、`worker-secondary` 均在运行。
- 宿主机监听映射仅为 `127.0.0.1:3000`、`127.0.0.1:3001`、`127.0.0.1:8080`；PostgreSQL、Harness、Worker 无 host binding。
- `postgres` 仅连接 `authority`；`harness`、`web` 仅连接 `edge`；API/Worker 连接两网。
- `authority` 的 Compose 声明和运行态均为 `internal=true`。
- `edge` 的 Compose 声明和运行态均为 `internal=false`。因此 Docker 网络没有限制该网络出站；这是未关闭的本地风险，不应误报为网络隔离或生产 egress 控制。
- 当前 Compose 仅配置 `UPSTREAM_MODE=harness`，该项不等于网络层阻断容器出站。

## 方法与完整性

执行：`pwsh -NoProfile -File scripts/audit-local-compose-boundary.ps1`。脚本通过 Compose 展开结果与 `docker inspect`/`docker network inspect` 对照实际配置，仅将白名单网络、端口和服务元数据写入机器证据，不读取或导出环境变量值。实际机器证据见同目录 JSON。

- 仓库 HEAD：`a4c3596d71217507f5f1f084926ba7ad3fcfe178`；工作区当时有未提交修改，HEAD 不包含这些修改。
- Compose SHA-256：`f137cf6badb4defcfef4bf3278f41d2ab177bdcc1f39c4d91fe774c64ca80ac5`。
- Nginx 配置 SHA-256：`418c53de09de5b81c878ca89b747dd97d1905d938dc4333ac21282e38f7abcaf`。
- 核验脚本 SHA-256：`d6cdcc5a020c22003791c776d181060bb0f40a76bdfde6b72b0a44e1212a9f1d`。
- 失败断言：0；预期保留的 `edge_egress_restricted=false` 已记录在结果中，不作为成功项。
- 执行历史保留两次脚本问题：首次把 Git 命令误发给 Docker CLI；随后把空 `ports` 列表误解析为占位绑定。修复只针对脚本取值逻辑，最终复跑结果退出码0；原始临时输出未含产品运行故障或数据变化。
- 交接预检 `-AllowDirty` 通过，27项必需文件、253份 Markdown、228条本地链接、11份 UML 文档、14个 Mermaid/SVG/PNG、8个 Compose 服务；工作区 `clean=false`，外部/人工门禁仍为 false。秘密扫描通过，`git diff --check` 退出码0。

## 限制与后续

本轮未启动/停止/重建容器或网络、未发应用请求、未读取数据卷、未更改端口/网络。没有验证外部防火墙、DNS/TLS、容器实际互联网访问、生产网络或三物理节点。若需限制本地 Harness 栈出站或定义生产 egress allowlist，须另走 WF-03 评审；本轮不擅自修改正在运行的 Compose 环境或信任边界。
