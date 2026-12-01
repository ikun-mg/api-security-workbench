# UML 组件图

![API 安全调用与自动化管控系统组件图](assets/uml/component.png)

[查看 SVG 源图](assets/uml/组件图.svg)

```mermaid
flowchart LR
  browser[Vue Web / 浏览器]
  caller[外部调用程序]
  nginx[Nginx Edge]

  subgraph api[NestJS API 实例]
    ingress[请求 ID / 1 MiB 解析边界]
    auth[认证与 MFA]
    projects[项目、成员、令牌、策略\n接口封禁管理]
    gateway[安全调用网关\n按项目及操作查封禁]
    collector[在线准入与重放事件采集\n显式 observe 候选]
    manual[人工处置]
    evidence[证据与可观测]
    observerRead[在线观察只读查询\n读取时来源核验]
    devSearch[管理员开发搜索 API\nMFA + SYSTEM_ADMIN + Harness开关]
  end

  subgraph research[固定规则离线研究支路]
    ruleUi[工作台固定规则研究卡片]
    searchCli[固定四候选 CLI search\n无标签worker + 预测先哈希]
    aggregate[严格聚合白名单\n四候选 / 五场景]
    privateData[(Git忽略研究目录\nseed / labels / predictions)]
  end

  subgraph background[后台执行]
    worker1[Worker A]
    worker2[Worker B]
    observer[在线窗口观察器\n不执行处置]
  end

  db[(PostgreSQL\n权威状态与审计链)]
  harness[测试 Harness\nResponses + Echo 双接口]
  adapter[Responses 固定端点适配器\n本地仅假网络验证]
  upstream[真实供应商网络\nWF-08 门禁 未验证]
  scripts[测试/恢复/验收脚本]

  browser --> nginx --> ingress
  caller --> nginx
  ingress --> auth
  ingress --> projects
  ingress --> gateway
  gateway --> collector
  ingress --> manual
  ingress --> evidence
  ingress --> observerRead
  ingress --> devSearch
  ruleUi --> nginx --> devSearch
  devSearch -->|固定参数 / advisory lock| searchCli
  searchCli --> aggregate --> ruleUi
  searchCli --> privateData
  auth --> db
  projects --> db
  gateway --> db
  manual --> db
  evidence --> db
  observerRead --> db
  worker1 --> db
  worker2 --> db
  collector --> db
  observer --> db
  worker1 --> observer
  worker2 --> observer
  gateway --> harness
  worker1 --> harness
  worker2 --> harness
  gateway --> adapter
  worker1 --> adapter
  worker2 --> adapter
  adapter -.授权后才可访问.-> upstream
  scripts --> nginx
  scripts --> db
  scripts --> harness
```

## 边界

第69～70轮的`ScenarioStudio.vue`、`DataChart.vue`与`visualization/`是既有Vue/固定规则研究卡片内部的展示实现，仅消费同一聚合白名单；场景/版本/分流选择和手动讲解不增加服务、接口、数据源或跨边界连线。四区导航不改变后端授权，系统级Mermaid/SVG/PNG保持不变，避免为纯展示拆分重复建图。当前选择见ADR-037，历史验证EVD-69-001保留。

API 和 Worker 不依赖进程内长期权限缓存；PostgreSQL 是身份、策略、调用、任务和审计的权威来源。Harness 只在测试环境提供故障控制和独立请求记录。第20轮网关/Worker 已接入固定端点适配器的独立运行分支，但仅由隔离数据库与假网络验证；虚线到真实供应商网络表示尚未获得真实密钥和 WF-08 调用授权。两种模式由部署配置互斥选择，非一次请求同时访问两个上游。

固定规则离线验证属于既有测试脚本和 Web 展示层：第17轮 v2/v3 各自进程读取同一无标签窗口，预测保存后独立评分，容量观察不计正式检出。第23轮新增的 `collector` 和 `observer` 是**不同语义**的在线观察候选，只读取项目准入、同键重放和权威调用结果，不运行离线 v3。第26轮 `observerRead` 复用项目安全读取授权并在数据库快照中核验来源，仅向 Web 提供窗口观察，不提供在线固定规则告警或自动处置。详细分支见[在线观察窗口活动图](UML-在线观察窗口活动图.md)。

第60轮增加的 `devSearch` 仅由系统管理员通过Harness API启动同步离线搜索；`searchCli`写私有实验目录，Web只能取得经过第二次白名单校验的聚合投影。该支路不访问业务上游、不驱动自动暂停、不会发布策略。此图是代码依赖说明，不证明运行中Compose已重建。
