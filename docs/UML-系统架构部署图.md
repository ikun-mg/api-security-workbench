# UML 系统架构部署图

## 目标三物理节点（未完成验证）

![目标三物理节点系统架构部署图](assets/uml/deployment.png)

[查看 SVG 源图](assets/uml/系统架构部署图.svg)

```mermaid
flowchart TB
  user[浏览器 / 项目调用方]
  upstream[受控真实上游]

  subgraph A[物理机器 A：入口节点]
    edge[Nginx HTTPS 入口]
    apiA[API 实例 A]
  end

  subgraph B[物理机器 B：应用与任务节点]
    apiB[API 实例 B]
    workerA[Worker A]
    workerB[Worker B]
  end

  subgraph C[物理机器 C：权威数据节点]
    postgres[(PostgreSQL)]
    backup[(加密备份/审计存储\n目标能力)]
  end

  user -->|HTTPS| edge
  edge --> apiA
  edge --> apiB
  apiA -->|受限数据库端口| postgres
  apiB -->|受限数据库端口| postgres
  workerA --> postgres
  workerB --> postgres
  apiA -->|HTTPS allowlist| upstream
  apiB -->|HTTPS allowlist| upstream
  workerA -->|受限核对/探测| upstream
  postgres -.受控备份.-> backup
```

## 当前证据状态

第68轮按专项授权完成主演示栈升级：断网恢复并验证旧业务数据后，将PG18切换到根目录命名卷并应用15项迁移。该变更不改变本图的目标物理节点和连线，Mermaid及现有SVG/PNG保持不变；本地运行证据见EVD-68-001，入口及数据边界见 `多节点部署与运维.md` 第10～11节。

本图是课程验收目标拓扑，不是已部署环境的证明。本地 Compose 已实现两个 API、两个 Worker、Nginx、PostgreSQL 和 Harness 的多进程替代拓扑；它不能代替上图的三物理节点验证。机器地址、防火墙、TLS、时间同步、生产秘密和加密备份仍待 WF-08 授权与外部环境。当前 `REQ-N-002` 状态为“阻塞”，不得标记为已实现或已完成。

当前本地Harness-only栈按ADR-034/CHG-056分为internal `authority`/后端`edge`和普通`ingress`；只有Web/Nginx连接ingress并loopback发布3000/3001/8080。第68轮TC-N-046实测7服务/3网络的成员、internal和端口元数据与配置相符；新后端网络物理名为`api-security-control_edge_v2`。Web仍有出站能力，本轮未探测公网或外部防火墙。旧网络与原数据库卷保留供人工回退，不参与新栈运行；不得由此推断三物理节点已经部署。
