# UML 安全调用与异常处置时序图

## 正常调用与幂等重放

![正常调用与幂等重放时序图](assets/uml/gateway-normal-sequence.png)

[放大查看 PNG](assets/uml/gateway-normal-sequence.png) · [查看 SVG 源图](assets/uml/安全调用-正常时序图.svg)

```mermaid
sequenceDiagram
  autonumber
  participant C as 调用程序
  participant E as Nginx/API入口
  participant G as GatewayService
  participant D as PostgreSQL
  participant U as Harness/受控上游

  C->>E: POST /gateway/responses + 项目令牌 + 幂等键
  E->>G: 已校验请求体与 request_id
  G->>D: 项目锁内读取令牌/策略/通道/配额
  D-->>G: 权威允许
  G->>D: 创建请求、幂等绑定及发送前转换
  G->>D: 持久化 SENDING
  G->>U: 固定目标、固定非流式请求
  U-->>G: 可信响应 ID 与结果
  G->>D: 原子写 EXECUTION_CONFIRMED 与审计
  G-->>C: 200 + request_id
  C->>E: 相同键与相同内容重放
  G->>D: 查询既有幂等绑定
  D-->>G: 原主请求
  G-->>C: 原结果 + replayed=true
```

## 超时、核对与人工处置

![超时、核对与人工处置时序图](assets/uml/gateway-exception-sequence.png)

[放大查看 PNG](assets/uml/gateway-exception-sequence.png) · [查看 SVG 源图](assets/uml/安全调用-异常处置时序图.svg)

```mermaid
sequenceDiagram
  autonumber
  participant C as 调用程序
  participant G as GatewayService
  participant D as PostgreSQL
  participant U as Harness/受控上游
  participant W as Worker
  participant O as 管理员/项目负责人

  C->>G: 发起合法调用
  G->>D: 持久化 SENDING
  G->>U: 发送请求
  U--xG: 超时/连接中断
  G->>D: 写 EXECUTION_UNKNOWN
  alt 有可信响应 ID
    G->>D: 创建 RECONCILE_CALL
    W->>D: SKIP LOCKED 领取并取得租约
    W->>U: 按可信 ID 查询既有结果
    alt 核对成功
      W->>D: 原子更新调用、任务、动作和审计
    else 证据不足或期限耗尽
      W->>D: 任务转 MANUAL_REQUIRED
    end
  else 无可信响应 ID
    G->>D: 直接创建 MANUAL_REQUIRED
  end
  O->>D: 登录并完成密码+MFA近期复验
  O->>D: 项目/任务锁内重新授权并追加处置
  D-->>O: 唯一责任记录和保守终态
  Note over O,D: 不填造上游响应 ID、输出或用量
```
