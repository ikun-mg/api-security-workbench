# ADR-028 受控 Harness 固定规则双窗暂停

- 日期：2026-10-17
- 状态：Accepted（仅本地受控 Harness 限定实现）；EVD-29-001 验证本地实现，阶段/WF-09 人工验收仍未完成
- 关联：REQ-A-014、REQ-S-009、REQ-N-013、RISK-29-001、CHG-028、TC-A-013、TC-S-026、TC-N-028

## 背景

第28轮 `fixed-online-v1` 已在只观察模式命中单窗故障/重放组合。用户允许后续版本仅对受控 Harness 项目自动暂停。现有 `AutomationService.recordChannelFailure` 在 `AUTO_PAUSED` 时会创建 `PROBE_UPSTREAM`，后续 `probe` 和 `evaluateRecovery` 可继续恢复；直接复用此状态转换会违背“不得自动恢复”。系统现有 `UPSTREAM_MODE` 是进程级配置，单写 `harness` 无法限定到某一个项目，也不能排除误配到公网的 Harness URL。

## 决策驱动因素

- 仅对一个显式 allowlist 项目生效，默认禁用；
- 自动动作不可以把真实模式或外部 host 变为可触发；
- 要求两个相邻分钟窗各自匹配固定规则，且可信来源最新复算一致；
- 状态转换、唯一动作记录和哈希链审计必须在同一 PostgreSQL 事务原子提交；
- 不允许已有探测/恢复任务越过人工门禁；不自动恢复；
- 保留硬网关控制与现有人工授权模型，不授予新的用户权限。

## 候选方案

| 方案 | 结果 | 取舍 |
| --- | --- | --- |
| A. 直接复用 `recordChannelFailure` 的 AUTO_PAUSED + PROBE_UPSTREAM | 自动暂停后可健康探测和自动恢复 | 违反本次明确禁止自动恢复，排除 |
| B. 设为 MANUAL_HOLD | 不会自动恢复 | 状态语义是高风险人工冻结，UI/管理操作兼容性不明确；需改变状态机语义，暂不选 |
| C. 保留 AUTO_PAUSED，以专用来源 `ONLINE_FIXED_RULE_CONFIRMED` 标记人工恢复门禁；不建探测任务，并阻断已有 probe/recovery worker | 与网关现有非 ACTIVE 拒绝逻辑兼容；保留可见的自动暂停状态，明确禁止自动探测和恢复 | 选择；需确保 Worker 检查来源且活跃任务互斥 |
| D. 只记录规则动作建议，等待人操作 | 风险最低 | 无法满足用户授权的受控 Harness 自动暂停目标，作为回退路径 |

## 决策

选择 C，仅在 `NODE_ENV != production`、`UPSTREAM_MODE=harness`、`ONLINE_RULE_ACTION_MODE=controlled-harness-auto-pause`、单一合法 UUID `ONLINE_RULE_HARNESS_PROJECT_ID`、本地 Harness host allowlist 均同时满足时启用。默认 `disabled`；启用参数无效则应用启动失败。运行时还须当前项目与 allowlist 严格相同。

同一 `(project, policy)` 且相邻的 UTC 分钟窗口，两个 `fixed-online-v1` 都为 `OBSERVATION_MATCH`。在同一事务内重新投影当前窗和前一窗，逐一比较已存 SHA-256、规则版本、项目/策略及窗口状态。任一 hash 变化则将旧窗置 `LATE_REVISION`（按既有迟到语义）并中止动作。随后确保 channel row 存在并 `FOR UPDATE`；只允许 `ACTIVE` 且无活跃 `PROBE_UPSTREAM`/`EVALUATE_RECOVERY` 的指定项目转换到 `AUTO_PAUSED`。通过新 `online_rule_actions` 表唯一操作键记录 `APPLIED`，同时写 `audit_events` 哈希链。事务失败则全部回滚。重复/并发触发仅一个动作；不创建任何恢复任务。

`AutomationService.probe` 与 `evaluateRecovery` 在发 Harness 网络请求前和提交前检查专用来源；匹配后把仍未完成的任务标为 `MANUAL_REQUIRED` 并追加原因，不探测、不转 `RECOVERING` 或 `ACTIVE`。普通 `AUTO_PAUSED` 既有探测流程保持原样。人类恢复需走既有管理端点和角色/复验/审计，不新增角色或隐式自动恢复。

## 后果和限制

- 新增可空动作账本表，无旧表破坏性变更；默认配置不改变现有调用。
- allowlist 是部署级单一项目约束，若需多项目/production 行为必须另立 ADR 和明确授权。
- 两窗确认至少引入分钟窗口延迟；观察迟到和规则误报仍可能导致指定 Harness 项目误暂停，必须在隔离证据中展示。
- “Harness”依赖环境标记和域名 allowlist，不能证明任意容器网络最终目的地址；本地 compose 证据仍不是外部部署证明。
- 自动暂停不等于上游请求终止；已经发送的未知请求保持原执行语义。数据库不可用时不执行动作，网关的其他安全门继续生效。

## 回退与验证

设置 `ONLINE_RULE_ACTION_MODE=disabled` 即停止新动作，不解除已经暂停的通道；解除仍需授权人工操作。新表迁移只在隔离库应用；不对演示主库运行。TC-A-013/TC-S-026/TC-N-028 的本地覆盖和局限见 EVD-29-001；用户授权及本地验证均不等于真实上游、生产或阶段/WF-09 验收通过。
