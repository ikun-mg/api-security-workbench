# CHG-055 依赖供应链 advisory 修复

- 日期：2026-10-17
- 状态：已实施并通过本地全量回归（EVD-55-001）；主 Compose/容器镜像未更新。
- 来源：当前 lockfile 只读生产审计检出5个、完整依赖树检出7个受影响包组；Multer 2.3.0 仍处于影响范围。
- 关联：REQ-S-007/012、REQ-N-007/009、TC-S-039、EVD-54-001、EVD-55-001。

## 变更内容

第55轮精确更新 Nest platform-express 12.1.3、Multer 2.4.0、Vitest 4.1.12，以及 brace-expansion 2.1.7、proxy-addr 2.0.8、source-map-js 1.2.2；npm 更新后 lockfile 与安装树一致。未执行全量 `npm audit fix`，未借机升级无关依赖。最终证据与版本检查见 EVD-55-001。

## 安全与回退

没有证明 advisory 已能从本系统直接利用，但版本命中需修复。若兼容性回归失败，保留失败日志并只回退本 CHG 造成的精确 manifest/lockfile 差异；不得覆盖工作区中其他改动。此变更不修改 Compose、数据库、上游模式或自动化规则。
