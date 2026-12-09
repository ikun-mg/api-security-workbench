# UML 自动化处置活动图

![自动化任务处置活动图](assets/uml/automation-activity.png)

[查看 SVG 源图](assets/uml/自动化处置活动图.svg)

```mermaid
flowchart TD
  A([Worker 周期开始]) --> B[写节点心跳]
  B --> B1{到发送回收检查时间?}
  B1 -- 是 --> B2[锁定过期 SENDING 并原子记录执行未知和人工核对任务]
  B2 --> C[事务内 SKIP LOCKED 领取到期任务]
  B1 -- 否 --> C
  C --> D{领取成功?}
  D -- 否 --> Z([等待下一周期])
  D -- 是 --> E[记录 worker、租约和 attempt]
  E --> F{任务对象仍有效且权限状态可确认?}
  F -- 否 --> G[取消或安全失败并审计]
  F -- 是 --> H{任务类型}
  H -- RECONCILE_CALL --> I{有可信响应 ID?}
  I -- 否 --> M[MANUAL_REQUIRED]
  I -- 是 --> I2{来源、项目、模式与凭据仍匹配?}
  I2 -- 否 --> M
  I2 -- 是 --> J[只读 GET 查询固定响应资源]
  J --> K{得到可信结论?}
  K -- 已执行 --> S[原子提交成功状态与唯一动作]
  K -- 明确未执行 --> T[提交未执行结论]
  K -- 未知 --> L{次数和总期限未耗尽?}
  L -- 是 --> R[RETRY_WAIT + 有界退避]
  L -- 否 --> M
  H -- PROBE_UPSTREAM --> P0{Harness 模式?}
  P0 -- 否 --> M
  P0 -- 是 --> P[调用固定 readiness 能力]
  P --> Q{连续能力确认通过?}
  Q -- 否 --> U[AUTO_PAUSED 或 MANUAL_HOLD]
  Q -- 是 --> V[PROBING → RECOVERING → ACTIVE]
  H -- 其他受限类型 --> W[按类型白名单执行]
  S --> X[完成 attempt 与审计]
  T --> X
  G --> X
  R --> X
  M --> X
  U --> X
  V --> X
  W --> X
  X --> Z
```

## 并发与责任边界

租约过期后其他 Worker 可接管，但迟到旧 Worker 不能覆盖新所有者。最终副作用依赖唯一操作键和期望旧状态。数据库权威不可用时不得继续外部动作；`MANUAL_REQUIRED` 只由有权且近期复验的人处置。第20轮 OpenAI 来源只对已知 ID 做固定 GET，不重 POST；真实模式不借 Harness 探活自动恢复。本地图分支不代表真实供应商已验证。
