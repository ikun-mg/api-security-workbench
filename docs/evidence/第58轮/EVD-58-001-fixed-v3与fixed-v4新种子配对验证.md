# EVD-58-001：fixed-v3 与 fixed-v4 新种子配对验证

## 基本信息

- 关联：`REQ-N-012`、`TC-N-045`、第58轮计划。
- 时间：2026-10-17。
- 环境：本地 Node.js 合成开发验证；不访问真实 API、主 Compose、数据库或 sealed 样本。
- 运行：`node scripts/experiments/optimize-soft-rules.mjs validate-v4`
- Run ID：`fixed-v4-validation-dev-2026-10-17T13-26-10-010Z-1903396d`
- 开发集摘要：`340e5b29ee16f35068d0fcf80cce78fd0b21529db4f0863a7bda52cabd367378`
- 冻结摘要：`4d2e05cef242e5a820b7d549ffdd0510f5bfbb755ff7e50e4a46ea60679d5808`
- 预测完成清单 SHA-256：`e4dafeb3ce8bf337daa1132a0197041ce343bf4cde94aef1702c50dcf4c749cf`

## 方法与完整性

冻结 `fixed-v3` 与 `fixed-v4` 两个固定规则候选，对20份新生成开发数据进行同输入配对；每份数据含正常、明确违规、缓慢增长、重试/故障、合法批量五类，每类8次重复。共40份候选预测。20个输入摘要、7个冻结源摘要及40个预测摘要复核一致；所有预测先持久化并哈希，再评分揭盲。摘要确认恰好两个候选、20份输入，预测提交早于标签揭盲。

## 结果

| 指标 | fixed-v3 | fixed-v4 |
| --- | ---: | ---: |
| 窗口召回 | 70.323% | 74.422% |
| 误报率 | 5.486% | 5.875% |
| Precision | 83.085% | 82.918% |
| 异常事件检出 | 414/480（86.25%） | 450/480（93.75%） |
| 窗口 TP / FP / TN / FN | 7481 / 1523 / 26239 / 3157 | 7917 / 1631 / 26131 / 2721 |
| 合并中位检测延迟 | 2窗 | 2窗 |

缓慢增长场景 TP/FN 从1124/2479变为1560/2043，事件检出从94/160变为130/160，中位延迟均为5窗。合法批量误报从1523增至1631。其余场景的完整分项和逐数据集结果保存在本地运行摘要中。

20组中，召回和事件检出各19组改善；误报率12组上升；14组单批中位延迟增加。固定事件保持机制降低缓增漏报，但以合法批量更多误报为代价；总体及缓增合并中位延迟没有改善。两候选均在Pareto前沿，不能据此宣称有普遍最优者。

## 验证门禁

- `corepack npm test`：202/202通过（API 95、Harness 4、Web 26、experiment 77）。
- `corepack npm run typecheck`：所有工作区通过。
- `scripts/secret-scan.ps1`：通过，exit 0。
- `git diff --check`：通过，exit 0；Git仅输出既有工作区LF/CRLF转换提示。
- `scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime`：通过；27项必需文件、319份Markdown、265个本地链接、11份UML文档及图像计数满足静态门槛。预检明确标记 `clean=false`（仓库原有大量未提交改动）、`runtime_checked=false`；独立复现、物理节点、真实上游、WF-09均为false。
- 秘密扫描：`no common secret patterns found`，exit 0。

## 证据边界与结论

这是本机可访问标签的一批合成开发数据，已经揭盲；不是第三方独立盲测、统计显著结论、真实流量/真实 API 表现或教师验收。数据不能再次用作隐藏集调参。没有修改 `defaultConfig`、Web公开结果、线上规则或候选定义；fixed-v3仍是正式配置，fixed-v4仍仅为离线候选。不得将本证据用于真实项目自动暂停的启用依据。
