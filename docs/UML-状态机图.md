# UML 状态机图

## 调用状态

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
  SENDING --> EXECUTION_UNKNOWN: 超时/中断/不可解析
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
  ACTIVE --> DISABLED: 管理员停用
  AUTO_PAUSED --> PROBING: 有限探测
  AUTO_PAUSED --> ACTIVE: 人工重新认证与留痕（仅固定规则暂停）
  AUTO_PAUSED --> MANUAL_HOLD: 高风险/证据冲突
  PROBING --> RECOVERING: 能力确认
  PROBING --> AUTO_PAUSED: 探测失败
  PROBING --> MANUAL_HOLD
  RECOVERING --> ACTIVE: 再次独立确认
  RECOVERING --> AUTO_PAUSED: 恢复期失败
  RECOVERING --> MANUAL_HOLD
  MANUAL_HOLD --> AUTO_PAUSED: 人工授权
  MANUAL_HOLD --> PROBING: 人工授权
  DISABLED --> ACTIVE: 管理员复验
```

固定规则暂停仅对显式白名单的本地受控 Harness 项目启用，专用暂停来源禁止自动探测/恢复，人工恢复需近期 MFA 复验、理由、证据引用和审计。普通 `AUTO_PAUSED` 仍按既有受限探测路径。图中其他目标转换的已实现程度以 `调用状态机.md`、`自动化状态机.md` 和需求追踪矩阵为准，尤其不得把尚未实现的 `MANUAL_HOLD` 解除画成已验证。
