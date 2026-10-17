# 第38轮 双 API / 双 Worker 受控暂停传播验证计划

日期：2026-10-17。状态：本地跨进程传播子集已通过（EVD-38-001）；不代表完整 P3、外部集群或 WF-09 验收。关联 REQ-A-014、REQ-S-009、REQ-N-003、TC-A-018、TC-S-031、TC-N-032、ADR-028/029、CHG-038；工作流 WF-02 → WF-04 → WF-05 → WF-07。

## 缺口与目标

现有证据分别验证了双 Worker 动作竞争（EVD-32-001）和双 API 在数据库中断时失败关闭（EVD-34-001），但没有在同一次真实隔离运行中证明：两个独立 API 共用的权威通道状态，被两个独立 Worker 的受控双窗暂停原子更新后，两个 API 都停止向 Harness 发送新调用。本轮通过本地一次性 PostgreSQL + 受控 Harness 验证这条跨进程闭环。

## 范围与安全边界

- 仅使用仓库源码构建的 API/Harness、一次性 PostgreSQL 和合成令牌/固定数据；数据库/Harness/两个 API/屏障监听均绑定 `127.0.0.1`。
- 继续使用固定 `fixed-online-v1` 和已批准的 `controlled-harness-auto-pause`；默认/主 Compose 配置不变，动作范围单一 allowlist 项目。
- 另建一个不在 allowlist 的同形项目，验证双 Worker 不会暂停该项目。
- 每个 API 在暂停前各通过一次正常真实 HTTP 网关调用，Harness 各记录1次；暂停后分别发不同 request/idempotency key，各应返回 `503/CHANNEL_PAUSED`，Harness 对这两个请求为0，数据库不新增网关调用行。
- 两个关闭动作的 Worker 先完成4个历史夹具窗口评估；随后两个开启动作的独立 Worker 经双人屏障同时重扫候选。
- 不操作正在运行的 Compose 服务，不触达真实上游/密钥/公网/演示主库，不暂停当前数据库，不改持久模型或线上代码，不删除用户数据。

## 测试断言

1. 两个 API 独立 ready 且都能对受控 Harness 成功调用；合成窗口仅含本地测试数据。
2. allowlist 与非 allowlist 项目各有两个相邻 `OBSERVATION_MATCH` 窗口；匹配前动作数为0。
3. 两 Worker 在屏障后同时扫描，allowlist 项目唯一变为 `AUTO_PAUSED`，仅产生一条动作账本和一条成功审计；非 allowlist 项目保持 `ACTIVE`，动作和自动暂停审计为0。
4. 暂停后两个 API 的 ready 仍正常；两边都返回 `503/CHANNEL_PAUSED`，无 Harness 记录、无新增 gateway request；审计链有效、自动任务为0。
5. 保留源码构建、真实 HTTP/数据库/Harness 计数原始结果；任何断言失败保留并诊断，不放宽预期。

## 执行顺序和产物

1. 冻结 TC-A-018、TC-S-031、TC-N-032，建立计划和 CHG-038。
2. 新增只用于本轮的一次性 PowerShell 容器编排及 Node 驱动/进程入口；先校验端口和容器名，无冲突才运行。
3. 当前源码 build；执行 API→Harness 基线调用、双项目四窗口投影、双 Worker 同步候选动作、两 API 暂停后负向调用。
4. 保留独立数据库、Harness 和 HTTP 结果；核验动作/审计唯一性及哈希链。
5. 执行本轮脚本、全仓测试、typecheck、build、secret scan、preflight 和 diff-check；若环境失败或失配，进入 WF-06，保留失败。实测前三次运行分别暴露 API readiness 超时诊断不足（两次）和窗口计数把真实 API 产生的 OPEN 窗口误算为夹具的问题；修正有界等待/诊断及断言后重跑通过，具体见 EVD-38-001。
6. 更新测试方案、追踪矩阵、在线规格/安全文档（如测试结果影响结论）、UML映射、证据索引和日志。

## UML / 数据影响 / 退出

不改变实现、接口、角色、实体、状态机或部署模型。运行视图对应现有在线观察窗口活动图、通道状态图、部署图；核对图中两个 API、两个 Worker、共享数据库和本地 Harness 的边界即可，不应产生重复图例。

退出条件：5条断言全部有独立 API/DB/Harness 证据；完整脚本和产品测试结果真实记录；未授权范围零外呼；其余 failover、多 API 滚动发布、真实节点和 WF-09 保持未验证。不把本轮单机多进程运行称作物理多节点或完整 P3。
