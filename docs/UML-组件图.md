# UML 组件图

![API 安全调用与自动化管控系统组件图](assets/uml/component.png)

[放大查看 PNG](assets/uml/component.png) · [查看 SVG 源图](assets/uml/组件图.svg)

```mermaid
flowchart LR
  browser[Vue Web / 浏览器]
  caller[外部调用程序]
  nginx[Nginx Edge]

  subgraph api[NestJS API 实例]
    ingress[请求 ID / 1 MiB 解析边界]
    auth[认证与 MFA]
    projects[项目、成员、令牌、策略]
    gateway[安全调用网关]
    manual[人工处置]
    evidence[证据与可观测]
  end

  subgraph background[后台执行]
    worker1[Worker A]
    worker2[Worker B]
  end

  db[(PostgreSQL\n权威状态与审计链)]
  harness[测试 Harness\n模拟上游]
  upstream[真实上游\nWF-08 门禁]
  scripts[测试/恢复/验收脚本]

  browser --> nginx --> ingress
  caller --> nginx
  ingress --> auth
  ingress --> projects
  ingress --> gateway
  ingress --> manual
  ingress --> evidence
  auth --> db
  projects --> db
  gateway --> db
  manual --> db
  evidence --> db
  worker1 --> db
  worker2 --> db
  gateway --> harness
  worker1 --> harness
  worker2 --> harness
  gateway -.授权后才可替换.-> upstream
  scripts --> nginx
  scripts --> db
  scripts --> harness
```

## 边界

API 和 Worker 不依赖进程内长期权限缓存；PostgreSQL 是身份、策略、调用、任务和审计的权威来源。Harness 只在测试环境提供故障控制和独立请求记录。真实上游虚线表示尚未获得密钥和 WF-08 授权。
