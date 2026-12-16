# UML 状态机图

## 调用状态

图中为状态机允许的路径。实际[网关准入](UML-核心业务流程图.md)拒绝时不新建调用行。新请求在同一事务登记前三步转换，成功响应保留 `EXECUTION_CONFIRMED`，不会立即追加 `CLOSED`。任务进入人工队列与调用进入 `MANUAL_REVIEW` 是两个独立的状态变化。

![调用状态机图](assets/uml/call-state.png)

[查看 SVG 源图](assets/uml/调用状态机图.svg)

```mermaid
stateDiagram-v2
  [*] --> RECEIVED
  RECEIVED --> VALIDATION_REJECTED: 发送前校验失败
  VALIDATION_REJECTED --> CLOSED
  RECEIVED --> READY_TO_SEND: 校验与准入通过
  READY_TO_SEND --> CONFIRMED_NOT_EXECUTED: 发送前明确失败
  READY_TO_SEND --> SENDING: 先持久化发送边界
  SENDING --> EXECUTION_CONFIRMED: 可信执行结果
  SENDING --> CONFIRMED_NOT_EXECUTED: 明确未执行
  SENDING --> EXECUTION_UNKNOWN: 结果不明或发送过期
  EXECUTION_UNKNOWN --> EXECUTION_CONFIRMED: 只读核对成功
  EXECUTION_UNKNOWN --> CONFIRMED_NOT_EXECUTED: 人工确认未执行
  EXECUTION_UNKNOWN --> MANUAL_REVIEW: 人工确认执行或取消
  EXECUTION_CONFIRMED --> CLOSED: 领域允许
  CONFIRMED_NOT_EXECUTED --> CLOSED: 领域允许
  MANUAL_REVIEW --> CLOSED: 人工确认执行
  CLOSED --> [*]
```

## 自动任务状态

![自动任务状态机图](assets/uml/automation-task-state.png)

[查看 SVG 源图](assets/uml/自动任务状态机图.svg)

```mermaid
stateDiagram-v2
  [*] --> PENDING: 可自动处理
  [*] --> MANUAL_REQUIRED: 未取得可信响应 ID
  PENDING --> RUNNING: 领取
  PENDING --> MANUAL_REQUIRED: 超过总期限
  RUNNING --> RUNNING: 租约过期后接管
  RUNNING --> RETRY_WAIT: 可重试的失败
  RETRY_WAIT --> RUNNING: 到期再领取
  RETRY_WAIT --> MANUAL_REQUIRED: 超过总期限
  RUNNING --> MANUAL_REQUIRED: 不满足条件或到限
  RUNNING --> SUCCEEDED: 处理完成
  MANUAL_REQUIRED --> SUCCEEDED: 人工确认调用结论
  MANUAL_REQUIRED --> CANCELLED: 人工取消
```

任务和通道两图只画[自动化服务](../apps/api/src/automation/automation.service.ts)和人工入口实际写入的转换。`FAILED` 为任务保留值。取消任务不会自动恢复通道，转人工也不会自动改写调用状态。

## 项目调用通道状态

![项目调用通道状态机图](assets/uml/channel-state.png)

[查看 SVG 源图](assets/uml/通道状态机图.svg)

```mermaid
stateDiagram-v2
  [*] --> ACTIVE
  ACTIVE --> AUTO_PAUSED: Harness 故障达阈值
  ACTIVE --> AUTO_PAUSED: 受控项目相邻双窗命中
  AUTO_PAUSED --> PROBING: 仅普通故障探测
  PROBING --> RECOVERING: 就绪成功且持锁复核通过
  RECOVERING --> ACTIVE: 独立任务再次确认就绪
  AUTO_PAUSED --> ACTIVE: 仅规则暂停可人工解除
  ACTIVE --> MANUAL_HOLD: OpenAI 故障达阈值
  MANUAL_HOLD --> ACTIVE: 管理员按来源解除
```

`DISABLED` 为通道保留值。规则暂停禁止自动探活。探活或恢复评估失败时，任务重试或转人工，通道可能停在 `PROBING` 或 `RECOVERING`。详见[自动化状态机](自动化状态机.md)。
