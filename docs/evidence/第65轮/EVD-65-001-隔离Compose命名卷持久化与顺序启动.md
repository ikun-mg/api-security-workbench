# EVD-65-001 隔离 Compose 命名卷持久化与顺序启动

## 元数据与复现

- 时间：2026-10-18 12:29:20～12:30:55，Asia/Shanghai。
- 运行ID：`b5452248-ea9f-4a7b-92dc-1b08d7dc517f`；项目：`codex-verify-b5452248`。
- 基线提交：`7931ea407d2a1688b555f1a1c2ea58918af29006` 加本轮未提交的验证脚本/overlay；实际执行文件的SHA-256见JSON `source_hashes`，不得把结果视作未修改的基线提交已具备此修复。
- 范围：REQ-F-019 的存储子项、REQ-F-024、REQ-N-003/009；TC-N-051；CHG-058；WF-06/02/03/04/07。
- 类型：REAL 本机 Docker + 合成标记 + SIMULATED Harness；业务恢复、主库迁移、真实上游和物理节点不在本证据结论中。
- 原始输出：[commands.txt](raw/commands.txt)；机器结果：[result.json](raw/result.json)。原始文件关闭Git文本换行转换，保留字节摘要。

命令：`node scripts/verify-isolated-compose.mjs --output-dir docs/evidence/第65轮/raw`。目录必须不存在；以后复现可省略参数自动写入新的 `reports/isolated-compose/<run_id>/`。

## 问题与修复

只读检查第64轮已停止的数据库容器，发现旧命名卷挂在 `/var/lib/postgresql/data`，真实PGDATA `/var/lib/postgresql/18/docker`属于匿名父卷。本轮在第64轮EVD、日志和计划追加更正，保留原卷/容器和历史记录。

仅修改验证overlay，以 `!override` 将命名卷挂在 `/var/lib/postgresql`。新增执行器在任何创建操作前校验配置、端口、项目/卷名称和角色环境，以独立镜像标签顺序构建。先创建空数据库并迁移，再启动应用。固定数据库口令为既有本地测试默认值；可插值JWT、主密钥、Harness控制令牌本轮随机生成且不输出。完整Compose环境和inspect环境不写入原始日志。

## 结果

| 检查 | 实际结果 |
| --- | --- |
| 旧配置反例 | 真实基础Compose解析结果因PG18父挂载缺失被拒绝 |
| 新库初始化 | 迁移表原先不存在；15项当前迁移应用成功；迁移前仅有postgres容器，应用容器为0 |
| 实际存储 | SQL data_directory=`/var/lib/postgresql/18/docker`；唯一挂载为命名卷 `codex-verify-b5452248_gateway-postgres` → `/var/lib/postgresql` |
| 保卷重建 | 数据库容器ID `8c46dbec144f…` → `57b4ec9fe403…`；卷名、数据目录不变；随机UUID标记和15项迁移名称/顺序完全保留 |
| 应用启动 | 双API live/ready各200；Web HTML与生产JS为200；未认证`auth/me`为401；Harness readiness为200 |
| Worker | 两实例running且restart=0；4个API/Worker均有15秒内心跳；启动日志无缺表/权威失败/重启信号 |
| 主栈隔离 | 7个主栈容器ID、镜像、启动时间、状态、端口及挂载的前后快照完全相同 |
| 收尾 | 本轮7个容器均已停止；3个验证端口可重新绑定；命名卷保留；没有数据卷删除 |

脚本输出 `passed=true`，全部断言正常退出。另运行 `node --test scripts/isolated-compose-guards.test.mjs`，6/6通过，覆盖正常挂载、旧路径、误用主项目/主卷、external/bind卷、额外匿名挂载、越界数据目录。三个生产镜像顺序构建成功。没有业务源代码变化，未重复全仓业务测试；第64轮215/215继续仅作上一轮基线。

## 完整性与限制

提交前复核：8项源码/配置摘要与下列两项原始文件摘要一致；存储检查6/6、常见密钥模式扫描及diff空白检查通过。静态交接预检通过（345份Markdown、285条本地链接、11份UML/14块Mermaid/14组SVG-PNG、8项Compose服务），`clean=false`、`runtime_checked=false`；该静态检查不扩大上表真实运行的验证范围。

- `commands.txt` SHA-256：`e950cf519deee2f8586e3ec217ba1419fb446fa6f2d667bd6f4e5a5a5123882c`。
- `result.json` SHA-256：`d09bbba745b989c12b150d00f07ceeda9a7b9e0c2c37689961b42cc34e0af5e2`。
- 保卷重建只验证新建本机数据库的存储绑定、标记和schema记录；不证明备份恢复、真实用户/任务数据迁移或生产持久化设施。
- 基础Compose与主栈卷路径仍需WF-08数据保全及迁移审查，RISK-59-002保持开放；本轮没有关闭外部门禁或替人签署WF-09。
