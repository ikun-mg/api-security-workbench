# UML 安全调用与异常处置时序图

## 正常调用与幂等重放

![正常调用与幂等重放时序图](assets/uml/gateway-normal-sequence.png)

[查看 SVG 源图](assets/uml/安全调用-正常时序图.svg)

```mermaid
sequenceDiagram
  autonumber
  participant C as 调用方
  participant G as 网关
  participant D as PostgreSQL
  participant U as 固定适配器
  C->>G: 请求体、项目令牌、幂等键
  G->>G: 完成入口校验，计算摘要
  G->>D: 开始事务，取得项目准入锁，复查项目及令牌
  G->>D: 查询项目与操作的有效封禁
  alt 已封禁
    G->>D: 回滚准入，另起事务记拒绝审计
    G-->>C: 403 API_TEMP_BANNED
  else 未封禁
    G->>D: 按项目与幂等键查绑定
    alt 同键不同摘要
      G->>D: 回滚准入，另起事务记拒绝审计
      G-->>C: 409 IDEMPOTENCY_CONFLICT
    else 同键同摘要且原记录存在
      G->>D: 取原请求并写重放审计
      opt observe 模式
        G->>D: 追加重放事件，维护窗口
      end
      G->>D: 提交事务
      G-->>C: 返回原状态，replayed=true
    else 无绑定且新请求各项检查通过
      G->>D: 查策略、上游和通道，校验模型与长度
      opt OpenAI 模式
        G->>D: 核对目标并取有效凭据，在网关解密
      end
      G->>D: 先查频率，再查在途数
      G->>D: 保存 SENDING 和准入审计
      opt observe 模式
        G->>D: 追加准入事件，维护窗口
      end
      G->>D: 记录幂等绑定与状态转换，提交事务
      G->>U: 事务外发送一次
      U-->>G: 可信成功结果
      G->>D: 新事务条件更新状态并追加转换
      G-->>C: 200 execution_confirmed
    end
  end
```

## 超时、核对与人工处置

![超时、核对与人工处置时序图](assets/uml/gateway-exception-sequence.png)

[查看 SVG 源图](assets/uml/安全调用-异常处置时序图.svg)

```mermaid
sequenceDiagram
  autonumber
  participant G as 网关
  participant D as PostgreSQL
  participant U as 上游适配器
  participant W as 自动化 Worker
  participant M as 人工处置服务
  G->>D: 提交 SENDING
  G->>U: 发送创建请求
  U--xG: 未能确认执行结果
  alt 网关仍在运行
    G->>D: 条件更新为 EXECUTION_UNKNOWN 并登记核对任务
  else 进程中断且 SENDING 已过期
    W->>D: 回收在途名额，转执行未知并登记任务
  end
  alt 有可信回执 ID，任务可领取
    W->>D: 领取任务并检查回执 ID 与上游模式
    alt 来源上下文有效
      W->>U: 仅查询已有结果
      alt 取得可信执行结果
        W->>D: 更新调用、转换及任务记录
      else 暂时不能确认
        W->>D: 有限重试查询，耗尽转人工
      end
    else 原凭据或上下文不再可用
      W->>D: 停止上游查询，转人工
    end
  else 没有可信 ID
    Note over D,W: 任务初始即为 MANUAL_REQUIRED
  end
  opt 任务需人工处置
    M->>D: 近期复验，锁内核权并登记唯一处置记录
    Note over M,D: 保留不确定性，不补造回执或用量
  end
```

图示正常提交及未知结果的主要分支。发送后结果落库失败时也可能遗留 `SENDING`，按 [ADR-043](adr/ADR-043-在途发送中断后的回收.md) 处理。OpenAI 核对要求原项目、目标和凭据仍可用，Harness 使用本地查询。人工登记不能证明外部执行结果。

[在线观察窗口](UML-在线观察窗口活动图.md)与未知结果核对分别处理。拒绝事件仅在具备策略与相应错误码时采集。真实模式的 `MANUAL_HOLD` 由[授权人工解除](adr/ADR-042-OpenAI故障冻结的人工解除.md)，不使用 Harness 探活。TC-N-095 的路径测量没有启动 Worker 或连接真实供应商。
