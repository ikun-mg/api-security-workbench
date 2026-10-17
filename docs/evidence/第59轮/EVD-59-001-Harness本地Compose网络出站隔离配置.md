# EVD-59-001 Harness 本地 Compose 网络出站隔离配置

- 日期：2026-10-17
- 类型：REAL（本地配置检查与一次性 Docker 原型；无外部上游）
- 关联：`REQ-A-014`、`REQ-S-006`、`REQ-N-003/009/013`、`TC-S-040/041`、`TC-N-046`、`ADR-034`、`CHG-056`
- 范围：仓库 Harness-only Compose 配置、唯一标记的临时容器/网络/镜像；不含当前主 Compose 运行态切换。

## 方法与观测

1. `pwsh -NoProfile -File scripts/test-harness-compose-isolation.ps1` 通过，摘要：`compose_backend_edge_internal=true ingress_network_separate=true api_ports_proxied_by_web=true host_ports_loopback_only=true services=7`。
2. `docker compose -f deploy/compose.yaml --profile multi-instance --profile multi-worker --profile tools config --quiet` 退出码 0。
3. `pwsh -NoProfile -File scripts/verify-isolated-internal-network.ps1` 在唯一随机名称、带 `codex.r59.network-test=true` 标签的临时资源中通过，输出：`backend_edge_internal=true`、`backend_default_route_present=false`、`ingress_network_internal=false`、`primary_api_proxy=true`、`secondary_api_proxy=true`、`web_shell=true`、`host_ports_loopback_only=true`、`real_upstream_contacted=false`、`main_compose_touched=false`、`named_data_volume_created=false`。脚本以服务响应验证主/副 API 代理、8080 Web 页面，以及后端无IPv4默认路由；不访问公共网络或真实上游。
4. 临时 Web 镜像在本轮脚本 `finally` 中按本轮唯一镜像 ID 清理；本轮标记的容器和网络均无残留。
5. `node scripts/render-uml-previews.mjs deployment` 成功，部署图预览生成 `1086x751`。
6. `corepack npm test` 通过：API 95、Harness 4、Web 26，应用测试 125/125；实验测试 77/77，总计 202/202。
7. `corepack npm run typecheck` 退出码 0；`corepack npm run build` 成功；`pwsh -NoProfile -File scripts/secret-scan.ps1` 输出 `no common secret patterns found in repository files`；`git diff --check` 退出码 0（仅有仓库现存的LF/CRLF提示）。

## 方案边界与发现

- 先验证“整个 edge 设 internal”方案。一次性 Docker 原型证实宿主发布入口不可用，故否决；此失败没有改动主栈。
- 选定分网：PostgreSQL仅在 internal `authority`；API、Worker、Harness处于internal `edge`；Web/Nginx同时接 `edge` 与普通 `ingress`，代理loopback发布的3000/3001/8080。API/Worker/Harness没有普通网络路由。
- Web连接普通`ingress`，仍具有网络出站能力；没有宣称整栈零egress或生产网络过滤。
- 本轮没有停止、重建、重连或迁移现有 `api-security-control` 服务、网络、数据库或卷。当前演示运行态仍保留旧声明，不算TC-N-046运行态通过。
- 原型还发现PostgreSQL 18.1数据目录挂载契约与Compose当前卷目标不一致：配置挂载到`/var/lib/postgresql/data`，官方18+镜像使用`/var/lib/postgresql`。这不证明现存数据丢失，但主栈重建/数据迁移前必须另行完成WF-08备份、迁移、校验和回滚审查；本轮没有改卷或迁移数据。
- `pwsh -NoProfile -File scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime` 首次失败，原因是该证据文件当时尚未创建导致README链接断开。创建文档后需重跑，不能把首次失败隐去。

## 尚未验证

当前主Compose运行网络是否应用新分网；Web的出站限制；PostgreSQL 18数据卷安全迁移；真实Provider egress；生产防火墙/TLS；三物理节点及独立组复现。以上均不能由此证据标记通过。
