# CHG-056 Harness 本地 Compose 网络出站隔离

- 日期：2026-10-17
- 状态：仓库配置实现/隔离原型完成；当前运行态未应用，PostgreSQL挂载路径迁移另待授权
- 来源：EVD-40-001 的 `edge.internal=false` 已知风险；ADR-034
- 关联：`REQ-A-014`、`REQ-S-006`、`REQ-N-003/009/013`、`TC-S-040/041`、`TC-N-046`

## 变更前基线

第40轮核验时，当前 Compose 的本地 Harness 用 `edge` 普通 bridge 网络；`authority` 为 internal。代码与本地 Compose 只配置 Harness 模式，但 edge 有普通出站路由。主 Compose正在运行，且后续EVD-51-001记录了源码/运行态漂移。

## 实施

按ADR-034拆分 `authority`/`edge` internal后端网络与普通 `ingress`；API/Worker/Harness无普通网络，Web/Nginx同时接edge/ingress并代理原loopback发布的3000、3001、8080端口。新增不读取或打印环境值的静态断言和一次性Docker网络原型；运行态审计脚本核对三网成员、loopback发布及实际网络类型。

## 安全、迁移与回退

- 本变更不访问或改变现有容器、Docker网络、主数据库/卷、真实上游或秘密；旧运行network仍照旧运行。
- 本地默认 Compose 现在明确仅用于Harness，不可以此配置接真实provider。唯一接入普通网络的Web/Nginx容器仍有egress能力，未主张全栈零出站。
- 数据库无迁移，API契约、权限和业务状态无变更；只改变未来按该仓库配置创建的本地容器网络边界。
- PostgreSQL18一次性原型要求tmpfs/volume挂在`/var/lib/postgresql`；当前Compose命名卷仍挂在旧目标`/var/lib/postgresql/data`。不得迁移或重建主库，须另立WF-08数据保护计划。
- 若分网在新disposable项目验证失败，保留旧主栈不动，另按ADR评估；不得静默回退到后端外联bridge。

实际静态与运行态验证、证据边界和剩余条件记录于第59轮计划/日志及 EVD-59-001。
