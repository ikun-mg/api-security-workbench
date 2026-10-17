# 第59轮 Harness 本地网络出站隔离计划

日期：2026-10-17。状态：仓库配置与隔离原型验证完成；当前Compose运行态未迁移。工作流：WF-02/03/04/05/07。关联 `REQ-A-014`、`REQ-S-006`、`REQ-N-003/009/013`、`TC-S-040/041`、`TC-N-046`、`ADR-034`、`CHG-056`。

## 缺口与目标

EVD-40-001 已确认本地 Compose 的 `edge` 网络 `internal=false`，虽然服务配置为 Harness 模式，容器仍没有 Docker 网络层出站隔离。为落实用户限定的受控 Harness 范围，本轮将本地 Compose 明确为 Harness-only、默认无外部路由；保持 Web→API、API/Worker→Harness、服务→PostgreSQL，以及 loopback 发布端口。真实供应商 egress 必须经独立部署设计与 WF-08，不复用本本地栈。

## 方案比较与范围

- 方案A：维持当前 bridge 出站。兼容未来外部上游，但模拟 Harness 场景存在不必要的容器出站能力；不选。
- 方案B：整个 `edge` 改为 internal。隔离原型实测host-published入口无可用binding，破坏宿主机访问，否决。
- 方案C：拆分internal后端`edge`与普通`ingress`；唯一Web/Nginx容器双网，API/Worker/Harness只接internal网络，原型验证后端无默认路由、内部服务发现和loopback发布可用；选用。
- Web容器因接入ingress仍有出站能力，作为剩余风险，不宣称整栈零egress。

## 安全边界与禁止事项

- 只改 Compose 声明、只读审计脚本、静态配置测试及文档；不触及应用逻辑、数据库/迁移、凭据或线上规则。
- **不得**启动、停止、重建、重连现有 `api-security-control` 栈；不得迁移或访问演示主库/卷，不做外部连通探测。
- 当前运行容器是旧声明的网络实例，修改仓库 Compose 不会更新它。真实运行态隔离保持“待 WF-08/受控部署验证”，不标成已完成。
- 更新部署 UML 的本地边界说明；目标三物理节点图仍保持独立，物理网络未验证。

## 任务与验收

1. 新建 ADR-034 比较出站网络方案并记录真实上游拆分边界，CHG-056 记录基线、实现和回退。完成。
2. `deploy/compose.yaml` 拆分internal后端网络和独立ingress；Nginx代理原API host ports；静态配置断言不读取或回显Compose环境值。完成。
3. 更新运行态核验脚本，使配置/运行态与新网络拓扑不符时明确失败；没有在当前旧运行态执行。完成（脚本本身未对当前主栈运行）。
4. 更新安全设计、负向矩阵、TC/追踪/自检、架构、UML当前状态、README/AGENTS、证据索引及本轮日志/EVD。完成。
5. 执行静态配置测试、Compose config、UML预览再渲染、全仓测试、typecheck、secret scan、diff check和静态交接预检。结果以EVD-59-001及第59轮日志为准。

## 退出限制

仓库配置和一次性network prototype已验证，但主栈未迁移。仅Web/Nginx接普通ingress，仍有出站能力；不宣称全栈零egress。prototype发现PostgreSQL 18容器数据挂载根路径已变更；当前Compose仍把命名卷挂在旧路径，任何重建/数据迁移前需独立WF-08方案。运行态出站、生产和外部门禁均不能标为通过。
