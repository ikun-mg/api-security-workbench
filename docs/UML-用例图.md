# UML 用例图

![API 安全调用与自动化管控系统用例图](assets/uml/use-case.png)

[查看 SVG 源图](assets/uml/用例图.svg)

```mermaid
flowchart LR
  admin[系统管理员]
  owner[项目负责人]
  member[项目成员]
  auditor[审计查看者]
  client[外部调用程序\n项目令牌]
  worker[后台任务身份]
  reviewer[独立复现/验收人员]

  subgraph system[API 安全调用与自动化管控系统]
    U1((管理用户与项目))
    U2((管理成员、令牌与策略))
    U3((配置受限上游与密钥))
    U4((发起安全网关调用))
    U5((查看调用与节点证据))
    U6((导出受控证据))
    U7((自动核对、暂停与恢复))
    U8((处置 MANUAL_REQUIRED))
    U9((备份恢复与独立复现))
    U10((查看在线观察窗口\n仅隔离候选))
    U11((设置、查看和提前解除\n项目接口临时封禁))
  end

  admin --> U1
  admin --> U2
  admin --> U3
  admin --> U5
  admin --> U6
  admin --> U8
  admin --> U10
  admin --> U11
  owner --> U2
  owner --> U5
  owner --> U6
  owner --> U8
  owner --> U10
  member --> U5
  auditor --> U5
  auditor --> U6
  auditor --> U10
  client --> U4
  worker --> U7
  reviewer --> U9
  U4 -.异常触发.-> U7
  U7 -.证据不足.-> U8
```

## 约束

- `U2`、`U3`、`U6`、`U8` 的高风险操作需要服务端授权和适用的近期复验；
- `U10` 仅复用项目安全读取权限；项目普通成员和非成员不能直接读取，服务端在一致快照内复核来源，且该视图不是在线告警；
- `U11` 仅系统管理员可用，创建与提前解除还需 MFA 近期复验；到期不解除整项目通道暂停。[第78轮](evidence/第78轮/EVD-78-001-接口级封禁隔离数据库与双API实测.md)已完成隔离 PostgreSQL 和双 API 验证，[第94轮](../对抗材料/README.md)归档六项专项互测。主栈及物理多机仍待核验。
- 项目成员只能读取所属项目的允许视图，审计查看者无业务写权限；
- Worker 只能执行已持久化且类型受限的任务；
- 备份恢复、外部部署和最终验收仍受 WF-08/WF-09 人工门禁。

## 追踪

对应 `REQ-F-001～027`、`REQ-A-001～013`、`REQ-N-013`、`REQ-S-001～012`，实现入口位于 `auth`、`projects`、`gateway`、`automation`、`observability`、`online-rules` 模块。`U10` 为在线观察读取，REQ-A-013 仍有未验证范围。`U11` 对应 REQ-F-029、REQ-A-015、REQ-S-014、REQ-N-015。
