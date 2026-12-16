# UML 核心业务流程图 · 网关分层准入活动图

对应 REQ-F-014～018、REQ-F-029。主路径为 Responses 创建请求，图中省略异常回滚、拒绝审计与观察采集细节，见[架构设计第 8.1 节](架构设计文档.md)和[事务时序图](UML-安全调用与异常处置时序图.md)。

![安全调用核心业务流程图](assets/uml/core-business-flow.png)

[查看 SVG 源图](assets/uml/核心业务流程图.svg)

```mermaid
flowchart TD
  S([网关 POST]) --> A["解析上限 1 MiB<br/>令牌校验<br/>DTO 校验"]
  A --> B["幂等键与模式<br/>计算摘要"]
  A -- 入口不通过 --> X([提前返回])
  B -- 键或模式无效 --> X
  B --> C["项目准入锁<br/>复查项目<br/>复查令牌"]
  C -- 无效 --> R([拒绝 · 不发送])
  C --> D{"项目与操作<br/>是否封禁？"}
  D -- 是 --> BAN["403 · 封禁"]
  D -- 否 --> E{"幂等绑定"}
  E -- 摘要不符 --> CON["409 · 冲突"]
  E -- 同摘要 --> RE["读原调用<br/>记重放审计<br/>返回已有状态"]
  E -- 新键 --> F["策略与上游<br/>通道状态<br/>模型与长度<br/>按需验凭据"]
  F -- 不允许 --> R2([拒绝 · 不发送])
  F --> Q{"频率与并发<br/>均有余量？"}
  Q -- 否 --> L["429 · 超限"]
  Q -- 是 --> T["写 SENDING<br/>审计与绑定<br/>记录转换<br/>提交事务"]
  T --> U["事务外发送"]
  U --> V{"结果事务"}
  V -- 已确认 --> OK([执行已确认])
  V -- 明确未执行 --> FAIL([确认未执行])
  V -- 无法确认 --> UN["执行未知<br/>登记核对任务<br/>无可信 ID<br/>转人工"]
  classDef entry fill:#edf4ff,stroke:#4879b0,color:#142f54
  classDef guard fill:#f5f3ff,stroke:#7762ab,color:#34275c
  classDef deny fill:#fff0ec,stroke:#c35f48,color:#792913
  classDef accept fill:#e2f6ef,stroke:#168269,color:#084e41
  classDef hold fill:#fff5dc,stroke:#bb831b,color:#734509
  class S,A,B,C,F,T,U entry
  class D,E,Q,V guard
  class X,R,BAN,CON,R2,L,FAIL deny
  class OK,RE accept
  class UN hold
```

## 独立检查点

[TC-N-095 实测](evidence/第95轮/EVD-95-001-网关分层路径实测.md)核对拒绝、重放和成功路径的响应、调用计数与 Harness 收件。冲突和重放共用已有收件，判据是没有新增。执行未知及人工处置另按[调用状态机](UML-状态机图.md)验证。
