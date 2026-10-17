# UML 固定规则判定活动图

![固定规则 v3 判定活动图](assets/uml/fixed-rule-activity.png)

[查看 SVG 源图](assets/uml/固定规则判定活动图.svg)

```mermaid
flowchart TB
  A["无标签窗口：校验字段、事件 ID 与顺序"] --> B{"阶段、offset 或批量上下文切换?"}
  B -- 是 --> C["清空软规则历史、计数和事件"]
  B -- 否 --> D{"授权或模型硬门禁拒绝?"}
  C --> D
  D -- 是 --> E["清空时序状态；正式告警"]
  D -- 否 --> F{"请求量、并发、Token、失败或重试超过硬阈值?"}
  F -- 是 --> E
  F -- 否 --> G["追加无标签测量；增长历史最多 9 窗"]
  G --> H{"已有增长事件?"}
  H -- 是 --> I{"当前窗仍满足固定锚、未到 12 窗且非健康批量?"}
  I -- 是 --> J["保持增长事件；正式告警"]
  I -- 否 --> K["清空增长历史与事件；同窗不可重入"]
  H -- 否 --> L{"联合增长候选成立且非健康批量?"}
  L -- 是 --> M["首次候选固定前 6 窗锚；累计确认"]
  M --> N{"连续 2 次成立?"}
  N -- 是 --> O["进入增长事件；正式告警"]
  N -- 否 --> Q["独立累计失败重试与容量压力"]
  L -- 否 --> P["候选断裂：清空锚与确认计数"]
  E --> V["返回 alert、score 和 reasons"]
  J --> Q
  K --> Q
  O --> Q
  P --> Q
  Q --> R{"失败重试连续 2 窗?"}
  R -- 是 --> S["加入正式告警理由"]
  R -- 否 --> T{"非健康批量且容量压力连续 3 窗?"}
  S --> T
  T -- 是 --> U["加入观察理由；不改变 alert"]
  T -- 否 --> V
  U --> V
  classDef alert fill:#fff0ea,stroke:#bd6d55,color:#4c2a22
  classDef observe fill:#eaf5fc,stroke:#5686a8,color:#203c50
  classDef boundary fill:#eef5f2,stroke:#62877b,color:#254b40
  class E,J,O,S alert
  class U observe
  class A,C,G,K,P,Q,V boundary
```

## 实现映射与边界

本图描述 `scripts/experiments/engines.mjs` 的 v3 **离线窗口判定**。`validateEvent` 校验无标签字段、唯一事件 ID、流内顺序；`observe` 在阶段、缺口或批量上下文变化时调用 `clearTemporal`，硬门禁与硬阈值先判定并清空时序状态。`observeGrowth` 固定首次候选锚，两次确认后进入事件；事件延续必须由**当前窗口**满足该锚，最长12窗含触发窗。退出仅调用 `clearGrowth`，所以同一窗仍可由独立失败重试规则告警，也可生成容量观察。

健康且已授权的批量任务只抑制软增长与容量压力，不能豁免授权、模型、硬阈值或失败重试。`observation:sustained_pressure` 是观察理由，不单独把 `alert` 改为 true；带观察的异常若无其他正式告警仍计 FN。固定规则系数和真值定义以[固定规则实验规格](固定规则实验规格.md)为准。图中不包含实际网关拦截、任务持久化或真实上游调用；这些能力的实现状态分别以网关/自动化证据和追踪矩阵为准。
