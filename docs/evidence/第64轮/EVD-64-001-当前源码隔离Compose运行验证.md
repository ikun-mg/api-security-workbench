# EVD-64-001 当前源码隔离 Compose 运行验证

> 2026-10-18 第65轮只读更正：本轮没有验证命名卷持久化。保留的容器挂载显示 `codex-r64_gateway-postgres` 位于 `/var/lib/postgresql/data`，但镜像 PGDATA 为 `/var/lib/postgresql/18/docker`，实际属于父路径 `/var/lib/postgresql` 的匿名卷 `1fcc3ecaac6ca64f87d0d45923410fe57c9c0adcc060dc7804d37b753e031b37`。原“保留命名卷”的记录是真的，但不能据此认定数据库位于该命名卷。旧容器及两卷保留；第65轮修复仅作用于全新隔离环境。

## 证据元数据

- 日期：2026-10-18（Asia/Shanghai）
- 运行编号：`d4aa3449-9887-40af-92a9-43cff2a8ef7a`
- 工作区源码基线：`2861aa58e8ba40b62277a7d26855c24a0f90bbc6`
- 关联需求：`REQ-N-003`、`REQ-N-006`、`REQ-N-009`、`REQ-N-011`
- 关联用例：`TC-N-050`
- 工作流：WF-02、WF-04、WF-07
- 类型：`REAL LOCAL CONTAINER RUNTIME + CONTROLLED HARNESS`
- 计划：[`第64轮计划`](../../plans/第64轮-当前源码隔离Compose运行验证计划.md)

## 环境和隔离

实际执行配置：`deploy/compose.yaml` + `deploy/compose.verification.yaml`，项目名 `codex-r64`。主 Compose 项目为 `api-security-control`，没有对其执行 `up`、`build`、`run migrate`、`stop`、`restart`、`down` 或数据库命令。

| 项目 | 验证环境 | 演示主栈（仅只读核对） |
| --- | --- | --- |
| Compose 项目 | `codex-r64` | `api-security-control` |
| 宿主机端口 | `127.0.0.1:13000/13001/18080` | `127.0.0.1:3000/3001/8080` |
| 数据库 | 15项迁移实际位于匿名父卷；另有旧路径命名卷（见上述更正） | 未连接、未查询、未迁移 |
| 上游 | 本地受控 Harness | 未连接真实上游 |
| 服务 | 双 API、双 Worker、Web、Harness、PostgreSQL | 原七个容器保持 running |

隔离 overlay SHA-256：`4437FD406C04731AFA92A90DE26D1004D55884ABF7EE54675D25C87A224C3E67`。基础 compose 未修改。验证端口启动前无监听；最终主栈仍发布原来的三个 loopback 端口。API、Harness、Web 镜像均使用唯一验证标签，不覆盖主演示镜像标签。

## 构建与执行

初次并发构建遇 Docker Desktop BuildKit 会话头错误（`x-docker-expose-session-sharedkey` 值含不可打印字符），没有创建隔离容器。改为顺序构建后 API、Harness、Web 镜像均成功。随后首次启动顺序偏离 README：应用服务先于 migration 启动，Worker 在所需表未建立时按失败关闭策略退出并重启。隔离库迁移成功后，重启全部应用服务；最终 Worker 重启计数均为0，两个 Worker 均持续写入新心跳。该失败/纠正作为运行结果保留，而非从结论中删去。

隔离数据库迁移输出：`0 migrations already loaded`、`15 migrations found`、`15 migrations successfully applied`。之后 SQL 查询 `select count(*) from migrations` 返回 `15`。

## HTTP 与运行结果

| 请求/探测 | 预期 | 实际 |
| --- | --- | --- |
| API A `GET /api/v1/health/live`（13000） | 200 | 200，`instance_id=compose-api-1` |
| API A `GET /api/v1/health/ready`（13000） | 200 | 200，数据库 connected |
| API B `GET /api/v1/health/live`（13001） | 200 | 200，`instance_id=compose-api-2` |
| API B `GET /api/v1/health/ready`（13001） | 200 | 200，数据库 connected |
| Web `GET /`（18080） | 200 | 200，返回当前源码 Web HTML |
| Web 生产 JS bundle | 200 | 200，`/assets/index-CK8B0tDb.js` |
| Web 代理 `GET /api/v1/health/live` | 200 | 200，API A |
| Web 代理未认证 `GET /api/v1/auth/me` | 401 | 401，`Authentication required`；不是404 |
| 从 API 容器访问 Harness `/health/ready` | 200 | 200，`{"status":"ready","capability":"responses"}` |
| Web 安全响应头 | CSP、nosniff | CSP 存在，`X-Content-Type-Options: nosniff` |
| Worker 双实例 | 持续运行并写心跳 | 两容器 running、`restart=0`；4个API/Worker实例最近15秒均有心跳 |

仓库测试：API 106/106、Harness 4/4、Web 28/28、固定规则实验77/77，共215/215；`npm run typecheck` 三工作区通过。顺序容器构建包括 API `tsc`、Harness `tsc`、Web `vue-tsc` 与 Vite production build，均通过。

结束后，隔离项目七个容器均为 `exited`，新建卷仍存在且未删除；非主端口13000/13001/18080已释放。主栈七个容器继续 `running`，监听仍仅为127.0.0.1:3000、3001和8080。

仓库静态检查：`scripts/secret-scan.ps1` 未发现常见秘密模式；`git diff --check` 通过（仅报告既有LF/CRLF转换提示）；`scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime` 通过，扫描341份Markdown、279条本地链接、11份UML源文档、14个Mermaid块及14组SVG/PNG。由于本轮文档待提交，摘要为 `clean=false`；`runtime_checked=false` 是该静态预检显式跳过运行检查所致，不代表服务运行验证失败。

## 解释边界与遗留

本证据说明给定源码可在本机隔离 Compose + disposable PostgreSQL + 受控 Harness 中构建、迁移并提供双 API/Web/Worker 进程；首次启动的失败明确说明迁移应先于 API/Worker，这也与 README 的规定顺序相符。它不证明运行中的主 Compose 已更新，不证明真实供应商、密钥有效性、三台物理机器、防火墙/TLS/备份、独立组复现或 WF-09。固定规则线上策略和业务代码未改变。

测试结束后只停止本轮项目；为了遵守数据删除门禁，保留 `codex-r64_gateway-postgres` 卷，不执行 `down -v`。如需删除该 disposable volume，须另行按 WF-08 明确授权。
