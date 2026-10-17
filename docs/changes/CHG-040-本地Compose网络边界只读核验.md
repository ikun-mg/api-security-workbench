# CHG-040 本地 Compose 网络边界只读核验

## 变更目的

补齐 REQ-S-010、REQ-N-003/005 的可重复本地网络边界核验。该变更只新增只读核验和证据，不改变运行代码、Docker 网络、端口、容器、卷或真实系统状态。

## 变更前基线

`deploy/compose.yaml` 声明 `authority` 为 internal 网络；Web/API 绑定 loopback，PostgreSQL/Harness/Worker 未配置宿主机端口。`edge` 未设 `internal: true`。该 Compose 实例当前运行，任何重新部署或网络重建均不在本变更授权内。

## 影响与迁移

- 仅新增核验脚本、测试条目、计划、日志和脱敏机器证据。
- 不改 API、服务权限、数据模型、接口、容器配置或数据库迁移；无回滚操作。
- 运行时核验使用 Docker 元数据只读接口；若命令无法只读完成，立即停止并标记未验证。
- `edge` 出站策略是独立架构决策，当前结果作为风险/缺口，不在此 CHG 中关闭。

## 验证

按 `docs/plans/第40轮-本地Compose网络边界核验计划.md` 执行 TC-S-033/TC-N-034；原始结果归档到 EVD-40-001。不得由静态 Compose 解析单独推出实际网络运行状态。
