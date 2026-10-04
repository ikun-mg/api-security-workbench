# UML 系统架构部署图

## 目标三物理节点（未完成验证）

![目标三物理节点系统架构部署图](assets/uml/deployment.png)

[放大查看 PNG](assets/uml/deployment.png) · [查看 SVG 源图](assets/uml/系统架构部署图.svg)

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

本图是课程验收目标拓扑，不是已部署环境的证明。本地 Compose 已实现两个 API、两个 Worker、Nginx、PostgreSQL 和 Harness 的多进程替代拓扑；它不能代替上图的三物理节点验证。机器地址、防火墙、TLS、时间同步、生产秘密和加密备份仍待 WF-08 授权与外部环境。当前 `REQ-N-002` 状态为“阻塞”，不得标记为已实现或已完成。
