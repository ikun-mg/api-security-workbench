# UML 在线观察窗口活动图

![在线观察窗口活动图](assets/uml/online-observer-activity.png)

[查看 SVG 源图](assets/uml/在线观察窗口活动图.svg)

```mermaid
flowchart TD
  A([网关准入事务]) --> B{显式 observe?}
  B -- 否 --> C[原网关流程 不产生观察事件]
  B -- 是 --> D[追加 ADMITTED 或 IDEMPOTENCY_REPLAY]
  C --> D0[现有策略/资源拒绝]
  D --> E{事件写入成功?}
  E -- 否 --> F[回滚准入 不发送上游]
  E -- 是 --> W[预建对应分钟窗并锁住窗口行]
  W --> X{窗口已有结论?}
  X -- 是 --> Y[标记 LATE_REVISION 和 LATE_EVENT 保留原摘要]
  X -- 否 --> G[提交准入与幂等绑定]
  Y --> G
  G --> H[原网关发送与结果事务]
  H --> I[(权威 gateway_requests)]
  G --> J[(online_rule_events)]
  J --> K[Worker 等待分钟窗超过三分钟]
  K --> L[唯一窗口键与 SKIP LOCKED 领取]
  L --> M[读取事件和权威结果 投影来源哈希]
  I --> M
  M --> FR[fixed-online-v1 固定规则投影]
  FR --> FS{最低样本 且终态已知 且来源无重复?}
  FS -- 否 --> FI[规则质量不足 INSUFFICIENT_EVIDENCE]
  FS -- 是 --> FT{未执行率 ≥ 0.20 且同键重放率 ≥ 0.15?}
  FT -- 否 --> FN[NO_MATCH]
  FT -- 是 --> FM[OBSERVATION_MATCH]
  FI --> FO[写白名单观察摘要]
  FN --> FO
  FM --> FO
  FO --> G1{显式启用且项目在单一Harness白名单?}
  G1 -- 否 --> G2[只观察 不扫描动作候选]
  G1 -- 是 --> G11[从共享库有界扫描未完成相邻命中对]
  G11 --> G12{存在持久候选双窗?}
  G12 -- 否 --> G2
  G12 -- 是 --> G3{双窗哈希重算一致且仍相邻命中?}
  G3 -- 否 --> G13[标记来源变更/跳过 候选不动作]
  G3 -- 是 --> G4{通道ACTIVE且无探测/恢复任务?}
  G4 -- 否 --> G2
  G4 -- 是 --> G5[同一PostgreSQL事务锁通道并暂停]
  G5 --> G6[唯一动作账本 + 哈希链审计]
  G6 --> G7[不建探测任务 自动化Worker禁止恢复]
  G5 -- 事务失败 --> G14[回滚通道/账本/审计 窗口投影保留]
  G14 --> G15[下一tick或新Worker从持久窗口重新扫描]
  G15 --> G11
  G7 --> G8{负责人/管理员近期密码+MFA复验并提交理由与证据?}
  G8 -- 否 --> G9[保持AUTO_PAUSED]
  G8 -- 是 --> G10[人工恢复事务与审计]
  M --> N{结果 用量 并发字段齐全?}
  N -- 否 --> O[INSUFFICIENT_EVIDENCE]
  N -- 是 --> P[COMPLETE 但只 OBSERVATION_ONLY]
  O --> Q[独立 Worker 按 last_verified_at 轮转复核来源哈希]
  P --> Q
  I --> Q
  Q --> V{来源哈希变化?}
  V -- 是 --> R[LATE_REVISION 和 LATE_OUTCOME 不静默改判]
  V -- 否 --> S[仅更新 last_verified_at 保留原窗口]
  R --> T([待后续修订设计])
  S --> T
  D0 --> U[独立拒绝事务]
  U --> U1[写哈希链审计]
  U1 --> U2{显式 observe 且策略已知?}
  U2 -- 否 --> U3[仅保留现有审计]
  U2 -- 是 --> U4[追加 PROJECT_DENIED 并预建锁定窗口]
  U4 --> U5{观察事件提交成功?}
  U5 -- 否 --> U6[回滚拒绝审计 调用不发送]
  U5 -- 是 --> U7[Worker 和读取接口按同一审计来源计数与哈希]
```

此图表示第23～30轮隔离候选：默认仍只观察；动作显式启用时，Worker 每轮有界扫描单个非生产受控 Harness 项目的共享持久窗口，再在动作事务中即时复算双窗哈希/规则/状态。动作事务失败会回滚通道、账本和审计，但保留已提交的观察窗口；下一 tick 或新 Worker 可重新扫描，唯一账本防重。动作不创建探测任务，禁止自动恢复；仅具备权限且近期密码+MFA复验的人可提交人工恢复。`COMPLETE` 指整体窗口评估字段完整，不是风险判断正确或业务动作。在线窗口与离线固定规则 v3 是不同输入契约。EVD-30-001 只验证本地数据库触发器故障与新 Worker 恢复，不证明数据库集群故障切换、真实上游、外部 Harness、物理节点、生产或独立组。
