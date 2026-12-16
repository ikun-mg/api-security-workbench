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
  SENDING --> CONFIRMED_NOT_EXECUTED: 可信未执行证明
  SENDING --> EXECUTION_UNKNOWN: 响应不确定 或 Worker 回收过期发送
  EXECUTION_UNKNOWN --> EXECUTION_CONFIRMED: 自动核对成功
  EXECUTION_UNKNOWN --> CONFIRMED_NOT_EXECUTED: 可信核对未执行
  EXECUTION_UNKNOWN --> MANUAL_REVIEW: 自动证据不足
  EXECUTION_CONFIRMED --> CLOSED
  CONFIRMED_NOT_EXECUTED --> CLOSED
  MANUAL_REVIEW --> CLOSED: 授权人工决定
  CLOSED --> [*]
```

## 自动任务状态

![自动任务状态机图](assets/uml/automation-task-state.png)

[查看 SVG 源图](assets/uml/自动任务状态机图.svg)

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> RUNNING: 原子领取
  PENDING --> CANCELLED
  RUNNING --> SUCCEEDED
  RUNNING --> RETRY_WAIT
  RUNNING --> FAILED
  RUNNING --> MANUAL_REQUIRED
  RUNNING --> CANCELLED
  RETRY_WAIT --> RUNNING: 到期再领取
  RETRY_WAIT --> FAILED
  RETRY_WAIT --> MANUAL_REQUIRED
  RETRY_WAIT --> CANCELLED
  MANUAL_REQUIRED --> SUCCEEDED: 受控人工确认
  MANUAL_REQUIRED --> FAILED: 受控人工结论
  MANUAL_REQUIRED --> CANCELLED: 受控取消
```

## 项目调用通道状态

![项目调用通道状态机图](assets/uml/channel-state.png)

[查看 SVG 源图](assets/uml/通道状态机图.svg)

```mermaid
stateDiagram-v2
  [*] --> ACTIVE
  ACTIVE --> AUTO_PAUSED: 故障阈值 或 指定Harness双窗命中
  ACTIVE --> MANUAL_HOLD: OpenAI 核对失败达到阈值
  ACTIVE --> DISABLED: 管理员停用
  AUTO_PAUSED --> PROBING: 有限探测
  AUTO_PAUSED --> ACTIVE: 人工重新认证与留痕（仅固定规则暂停）
  AUTO_PAUSED --> MANUAL_HOLD: 高风险/证据冲突
  PROBING --> RECOVERING: 探活后持锁确认仍为普通探测
  PROBING --> AUTO_PAUSED: 探测失败
  PROBING --> MANUAL_HOLD
  RECOVERING --> ACTIVE: 再次独立确认
  RECOVERING --> AUTO_PAUSED: 恢复期失败
  RECOVERING --> MANUAL_HOLD
  MANUAL_HOLD --> ACTIVE: 故障来源匹配 系统管理员复验与审计
  DISABLED --> ACTIVE: 管理员复验
```

固定规则暂停仅对显式白名单的本地受控 Harness 项目启用，专用暂停来源禁止自动探测/恢复，人工恢复需近期 MFA 复验、理由、证据引用和审计。普通 `AUTO_PAUSED` 仍按既有受限探测路径。OpenAI 核对故障导致的人工冻结仅由系统管理员解除，其他目标转换以自动化状态机和需求追踪矩阵为准。
