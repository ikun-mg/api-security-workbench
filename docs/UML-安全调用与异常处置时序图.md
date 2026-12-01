# UML 安全调用与异常处置时序图

## 正常调用与幂等重放

![正常调用与幂等重放时序图](assets/uml/gateway-normal-sequence.png)

[查看 SVG 源图](assets/uml/安全调用-正常时序图.svg)

```mermaid
sequenceDiagram
  autonumber
  participant C as 调用程序
  participant E as Nginx/API入口
  participant G as GatewayService
  participant D as PostgreSQL
  participant U as 上游适配器

  C->>E: POST /gateway/responses + 项目令牌 + 幂等键
  E->>G: 已校验请求体与 request_id
  G->>D: 项目锁内读取令牌和精确接口封禁
  alt 封禁有效
    D-->>G: project_id + operation 命中
    G-->>C: 403 API_TEMP_BANNED；不发送上游
  else 未封禁
    G->>D: 读取幂等绑定/策略/通道/配额
  D-->>G: 权威允许
  G->>D: 创建请求、幂等绑定及发送前转换
  opt 隔离环境显式 observe
    G->>D: 同一事务追加 ADMITTED 事件，失败则回滚且不发送
    G->>D: 预建分钟窗并锁住窗口行，已评估则标记失效
  end
  G->>D: 持久化 SENDING
  G->>U: 当前模式固定目标、固定非流式请求
  U-->>G: 可信响应 ID 与结果
  G->>D: 原子写 EXECUTION_CONFIRMED 与审计
  Note over G,D: 结果事务不写观察窗口，迟到结果由独立 Worker 异步复核
  G-->>C: 200 + request_id
  C->>E: 相同键与相同内容重放
  G->>D: 查询既有幂等绑定
  D-->>G: 原主请求
  opt 隔离环境显式 observe
    G->>D: 同一事务追加 IDEMPOTENCY_REPLAY
    G->>D: 预建并锁住窗口行，重复事件不增加计数
  end
  G-->>C: 原结果 + replayed=true
  end
```

## 超时、核对与人工处置

![超时、核对与人工处置时序图](assets/uml/gateway-exception-sequence.png)

[查看 SVG 源图](assets/uml/安全调用-异常处置时序图.svg)

```mermaid
sequenceDiagram
  autonumber
  participant C as 调用程序
  participant G as GatewayService
  participant D as PostgreSQL
  participant U as 上游适配器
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
    W->>D: 核对调用/项目/来源/模式及凭据
    alt OpenAI模式凭据轮换或上下文不符
      W->>D: MANUAL_REQUIRED 不访问上游
    else 上下文有效
      W->>U: 按可信 ID 固定 GET 查询既有结果
    end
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

第20轮真实协议分支仅在隔离 PostgreSQL 和假网络通过；图中的 Responses 适配器调用不代表已接通真实供应商。第23～25轮事件只在隔离 `observe` 模式参与发送前事务；同事务预建并锁住窗口行，发送后结果由权威调用表读取，结果事务不得依赖观察窗口写入；独立哈希复核见[在线观察窗口活动图](UML-在线观察窗口活动图.md)。真实模式没有 Harness `/health/ready` 自动恢复分支，失败到阈值进入人工保持。轮换发生在已发请求之后时不能撤销外部执行，仍需保守处理。
