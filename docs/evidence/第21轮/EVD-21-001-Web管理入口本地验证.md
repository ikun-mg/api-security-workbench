# EVD-21-001 Web 管理入口本地验证

日期：2026-10-17。类型：REAL（本机 Edge、真实 Web/API、隔离 PostgreSQL）/ SIMULATED（无效上游密钥夹具）。关联 REQ-F-001～013、REQ-S-001～006、TC-S-021～023、CHG-021。尚未提交；不代表真实上游、外部物理节点、独立组或 WF-09 验收。

## 环境与执行

从当前源码构建 API，使用独立 `postgres:18.1-alpine` 容器 `api-security-round21-db`（仅 `127.0.0.1:5435`，数据库 `gateway_round21`）、临时随机测试秘密、`UPSTREAM_MODE=disabled`，启动本机 API 3021、Vite 5174 和真实 Microsoft Edge 无头浏览器。执行 `ROUND21_LOCAL_REGRESSION=1`、限定本地数据库 URL 后运行 `node scripts/verify-round21-browser.mjs`。脚本拒绝非指定隔离库，不读取演示 Compose 主库；上游密钥是运行时生成的不可用夹具，未向供应商发包。原始日志在 Git 忽略的 `reports/round21/`。

本次成功运行 `run_id=e8a067a0-6c98-4011-b736-d427019be84f`、`passed=true`。浏览器管理员先用真实 TOTP 登录并跨时间步复验，创建 A/B 两项目；在 A 项目新增审计员、保存固定上游配置、创建 v1 策略和一次性令牌。数据库重新查询到成员、密文凭据、策略和令牌摘要；页面输入框清空且正文不出现夹具密钥，切换到 B 后不再出现 A 的一次性令牌。直接 HTTP 用非成员跨项目读取/写入返回 404，读系统用户返回 403，目标成员计数为 0；审计员可读本项目策略但直接写入被拒，策略计数仍为 1。负责人浏览器完成 MFA 注册、复验并在明确选中的 A 项目创建 v2 策略；浏览器页面错误 0。

## 全仓回归与原始输出

`corepack npm test` 退出 0：API 67/67、Harness 4/4、Web 46/46、Node 固定规则实验 68/68，总计 185/185。`corepack npm run typecheck`、`corepack npm run build`、`scripts/secret-scan.ps1` 均退出 0。六个新增 Web 组件测试涵盖角色可见性、复验失败、一次性令牌切换/延迟响应和错误语义；真实浏览器/数据库是独立于这些 mock 的验证。脚本没有测试真实供应商连通性、物理节点或全部生命周期按钮。

| 本地原始日志 | SHA-256 |
| --- | --- |
| `reports/round21/browser-fifth.log` | `09e677c50c5836ea1b300e35aaca2e2898636d6f66a5b16b3f483fdb0793e577` |
| `reports/round21/full-test.log` | `fc61eb7f333094b23d58464f98db0dbe5a4ad5351356996916158c7d101d12bb` |
| `reports/round21/typecheck.log` | `1acc9296f5c293f5b782236c73b7c0e763e35e1c6989d6c76fc712861e04e7c2` |
| `reports/round21/build.log` | `9c1f61cd2715c39abb9364b91db2579df9bccf0f0ccf74c1c4cc4214d03dd2ab` |
| `reports/round21/secret-scan.log` | `cedc5d77f4a2d93d0ac69e9cccd5a5d286b598fdd99863ddfbb0a64a7d4785b3` |
| `reports/round21/preflight.log` | `a9ff49d15b06af505b4f081433dabc10cb2ca039ee3cd98584ae527ae578ab2d` |
| `reports/round21/web-deploy.log` | `69d2b4a4ef18261859315e3b122f26624bb2fdd11ea1efa25d08c6eaa81fa8ce` |
| `reports/round21/web-live.log` | `2b3d5f8fd0b2eefc41c7131b9afd00d204de079ed456ba91b8b6cd3767c6c4dd` |

## 失败过程与清理

前三次浏览器脚本在负责人策略计数处失败：脚本过早假定 MFA 后默认项目未变，实际写入 B 而查询 A；增加显式项目选择和实际 POST 目标断言。第四次执行期间编辑了 Vite 源码，热更新造成等待成员超时；第五次在无并发编辑下通过。失败日志 `browser-first.log`～`browser-fourth.log` 均保留，不能计为成功。应用的 MFA 确认刷新也已改为保留仍可访问的当前项目，避免用户无感跳转。

只停止本轮独立容器；`docker inspect` 确认它启用 `--rm` 且只有一个本轮匿名卷，停止后容器与卷均不存在。该隔离库的测试夹具不可恢复；演示 Compose 和权威主库未清空、未覆盖。测试日志不是截图或真实上游回执。

开发态 `preflight-handoff.ps1 -AllowDirty` 退出 0：167 份 Markdown、176 条本地链接、10 份 UML 文档和 13 组 Mermaid/SVG/PNG 均通过检查；`clean=false`、`independent_reproduction=false`、`physical_nodes=false`、`real_upstream=false`、`human_wf09=false`。此项是本地交接预检，不是独立组验收。

为了让 `http://127.0.0.1:8080/` 演示站点实际显示新入口，仅执行 `docker compose ... up -d --no-deps --build web`，未重建 API、Worker、PostgreSQL。部署后 Web 页面、`/api/v1/health/live` 与新 JS 资源均返回 200，资源内包含“项目管理”。这是现有演示站点的可访问性烟测；本轮没有用该旧 API 镜像和现有演示主库重新执行登录/管理写入，完整管理链路的真实浏览器证据来自上述隔离环境，不混为一谈。

## 门禁与一致性

现有 UML 用例图 U1～U3、组件图 Web→API→数据库已表示本轮角色与流向；本轮复用已有接口、角色和实体，无新增 UML 节点，故不复制图例或渲染一张内容相同的新图。页面角色隐藏不代替服务端权限；客户端复验缓存不放宽后端短时门禁。真实密钥、真实 API、三台外部物理机、独立组复现、生产秘密设施及 WF-09 签署仍未验证。
