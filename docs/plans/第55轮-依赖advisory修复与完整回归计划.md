# 第55轮 依赖 advisory 修复与完整回归计划

日期：2026-10-17。状态：已完成本地修复与回归。工作流：WF-02/03/04/05/07。关联 REQ-S-007/012、REQ-N-007/009、TC-S-039、EVD-54-001、EVD-55-001、CHG-055。

## 目标

修复 EVD-54-001 记录的生产与开发依赖 advisory，避免以粗放 `npm audit fix` 改写无关依赖；同步根 manifest、workspace manifest、锁文件及实际安装树。

## 范围

- 将 Nest platform-express 更新到已核验兼容范围的安全版本；将 Multer 更新到2.4.0；Vitest 更新到4.1.12；为 `brace-expansion`、`proxy-addr`、`source-map-js` 固定审计建议的安全补丁版本。
- 通过 npm 正常解析更新 lockfile，不手工伪造 lock 条目；先检查 peer/engine 兼容性，再执行安装。
- 执行 `npm ls`、生产与完整 `npm audit`、全仓测试、typecheck、build、秘密扫描及 diff 检查；如依赖升级导致回归，保留失败证据并修复。
- 不升级其他未关联依赖，不触碰 Compose/数据库/运行服务/真实 API/密钥/外部部署，不改项目检测规则。

## 完成条件

1. npm lock/tree 安装解析一致，受影响 advisory 已消除；若注册表短暂失败，明确标 `INCONCLUSIVE`。
2. 受影响 workspace 的测试、类型检查、构建及全仓验证通过，并记录版本和退出码。
3. 更新 CHG、依赖相关 ADR（若决策具有持续架构影响）、测试、追踪矩阵、自检、安全文档、证据及日志。
4. 不声称已运行部署镜像或外部节点验证；主 Compose 不变。
