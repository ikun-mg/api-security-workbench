# CHG-041 固定规则 Web 演示报告隐私投影

- 日期：2026-10-17
- 状态：计划中
- 决策：ADR-030
- 关联：REQ-N-012、REQ-S-009、RISK-41-001、TC-N-015/035、TC-S-034、第41轮计划

## 变更前基线

`run.mjs` 将内部揭盲报告原样发布为 `apps/web/public/experiments/latest.json`；报告中包含 `timeline[].scenario/truth/signals/decisions` 和 `seed_commitment`。Web 页面逐条呈现标签并允许筛选 FP/FN。

## 变更内容

- 给 Web 静态报告建立独立、版本化、安全字段 allowlist 投影；内部报告格式与私有评分流程不变。
- 将评测组件改为只显示汇总指标、五类场景表、固定规则版本回归和已知局限。
- 页面/浏览器测试拒绝旧全量 schema、未知字段及任何逐窗或私有种子材料。

## 影响与迁移

仅影响本地静态报告文件格式与 `RuleEvaluation.vue` 读取契约；不迁移数据库、不改业务 API、权限、网关、自动化动作或 UML 领域关系。现存 Web 报告文件若存在，需由新的 `demo` 命令安全替换；本轮开始时该文件不存在。完整揭盲报告保留在已忽略的 `reports/experiments/`。

## 回退

如出现兼容问题，关闭实验报告发布入口并保留内部报告；不得恢复“内部报告直接写入 Web”行为。真实调用工作台不受影响。
