# UML 核心业务流程图

![安全调用核心业务流程图](assets/uml/core-business-flow.png)

[查看 SVG 源图](assets/uml/核心业务流程图.svg)

```mermaid
flowchart TD
  A[接收网关请求并生成 request_id] --> B{请求体、项目令牌和字段有效?}
  B -- 否 --> R1[拒绝且不访问上游]
  B -- 是 --> C[项目锁内读取项目、令牌、策略和通道]
  C --> D{权威状态可用且允许?}
  D -- 否 --> R2[安全失败并写审计]
  D -- 是 --> T{当前项目和固定操作\n处于临时封禁期?}
  T -- 是 --> R5[403 API_TEMP_BANNED\n审计且不发送]
  T -- 否 --> E{幂等键已存在?}
  E -- 同摘要 --> R3[返回原主请求状态]
  E -- 不同摘要 --> R4[409 冲突且不访问上游]
  E -- 不存在 --> F[原子检查频率/并发并创建请求快照]
  F --> G[RECEIVED → READY_TO_SEND → SENDING]
  G --> H[调用固定上游适配器]
  H --> I{获得可信结果?}
  I -- 是 --> J[EXECUTION_CONFIRMED → CLOSED]
  I -- 明确未执行 --> K[CONFIRMED_NOT_EXECUTED → CLOSED]
  I -- 无法确认 --> L[EXECUTION_UNKNOWN]
  L --> M{存在可信响应 ID?}
  M -- 是 --> N[创建 RECONCILE_CALL]
  M -- 否 --> O[任务进入 MANUAL_REQUIRED]
  N --> P{有限核对得出可信结论?}
  P -- 是 --> J
  P -- 否/到期 --> O
  O --> Q[授权人员近期复验并追加处置]
  Q --> S[保守终态且不伪造上游结果]
```

## 独立检查点

拒绝路径必须同时核对响应、数据库无非法变化和 Harness 无请求；执行未知路径必须证明没有创建第二次上游请求；人工处置必须核对角色、近期复验、唯一责任记录和审计链。
