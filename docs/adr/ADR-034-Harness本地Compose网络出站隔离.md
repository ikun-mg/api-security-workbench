# ADR-034 Harness 本地 Compose 网络出站隔离

- 日期：2026-10-17
- 状态：Accepted（仓库配置分网）；当前Docker Compose运行态未切换
- 关联：`REQ-A-014`、`REQ-S-006`、`REQ-N-003/009/013`、`RISK-59-001/002`、`TC-S-040/041`、`TC-N-046`、`CHG-056`

## 背景

EVD-40-001证明本地Compose的`edge`是普通bridge网络。当前Compose使用本地Harness，但API、Worker和Harness容器仍连接可出站的网络。用户已经把自动暂停范围限定为单一受控Harness项目；本地Harness部署不需要真实provider egress。

## 决策驱动因素

- 将API、Worker、Harness和PostgreSQL放在无外部默认路由的internal网络。
- 宿主机仍能通过loopback访问Web和原API端口3000/3001；Web需反向代理到内网API。
- 不触碰当前运行的演示Compose、数据库卷或容器；源配置与运行态分别验证。
- 真实上游的出站模式必须单独设计、审查和授权。

## 候选方案

| 方案 | 优点 | 代价/风险 | 结论 |
| --- | --- | --- | --- |
| A. 保持所有服务共用普通bridge | 保持端口直映射，改动最少 | 所有后端/Worker/Harness有不必要的容器出站能力 | 拒绝 |
| B. 将整个`edge`改为internal | 后端服务无外部默认路由，服务间DNS可用 | Docker隔离原型证明internal网络上的服务没有可用的published host-port binding，宿主机无法按当前方式访问，破坏教师演示入口 | 拒绝；原型反例保留于EVD-59-001 |
| C. 后端internal edge + 单独ingress网络 | API/Worker/Harness仅接authority/edge；Web反向代理接edge与ingress，宿主机loopback端口仍可达 | Web成为唯一有普通网络出站能力的容器；需维护API端口代理与网络成员测试 | 选择 |
| D. 普通bridge配合Windows/Docker Desktop主机防火墙出口规则 | 可精细限制Web/API不同目的地 | 规则不随Compose可移植，依赖宿主机配置并容易漂移；当前工作流无可复现的统一入口 | 不作为本轮项目内控制 |

Docker官方文档确认internal网络没有外部默认网关，并提示容器加入非internal网络后仍能经该网络出站；published ports由Docker映射到宿主机。[Compose networking](https://docs.docker.com/compose/how-tos/networking/#internal-networks)、[port publishing](https://docs.docker.com/engine/network/port-publishing/)。本轮一次性Docker原型验证了本机Engine行为，不以文档契约替代运行证据。

## 决策

仓库Harness-only Compose采用三个边界：`authority` internal仅PostgreSQL；`edge` internal承载API、Worker、Harness及Web；`ingress`普通网络仅Web接入。Web(Nginx)在loopback发布原8080、3000、3001入口，并分别静态代理到API与可选副API；API与Worker本身不再publish端口。API/Worker/Harness均不接ingress或其他普通网络，因此没有Docker默认外部路由。应用服务名解析和内部访问必须在同一Compose网络内完成。

Web同时接入ingress和edge，故**Web容器自身仍有普通网络出站能力**；本决策没有实现全容器零出站，也不提供生产egress过滤。其反向代理目标固定在仓库Nginx配置中，不允许用户参数任意指定目标。真实provider不得复用此Harness-only Compose；后续真实模式要单独定义受限egress和信任边界。

## 数据迁移风险

构建隔离网络原型时发现官方 `postgres:18.1-alpine` 镜像拒绝将 `/var/lib/postgresql/data` 作为未使用挂载；18+镜像数据目录及volume挂载根已变更为 `/var/lib/postgresql`。当前Compose仍把命名卷挂在旧路径。主容器现在运行，不代表重建安全；任何修改卷挂载或迁移现有PostgreSQL数据前，必须独立制定备份、复制/升级、校验与回滚方案并通过WF-08。当前本轮不改卷路径、不停止容器、不迁移主库。官方说明：[PostgreSQL Docker image 18+ volume change](https://github.com/docker-library/docs/blob/master/postgres/content.md#pgdata)。

## 回退与验收边界

新配置经`TC-S-040`静态断言、`TC-S-041`一次性Docker网络原型、Web构建及Nginx配置语法验证。当前演示容器/网络未重建；旧API直映射仍在运行，新Compose配置尚未部署。未来切换还被PostgreSQL18 volume路径风险阻塞，需WF-08授权及隔离迁移验证。配置测试不等于Docker运行态、真实provider、生产或三物理节点验收。
