# EVD-57-001：fixed-v3 与适中候选新种子配对验证

- 类型：REAL LOCAL EXECUTION + SYNTHETIC DEVELOPMENT VALIDATION + DERIVED PAIRED METRICS
- 日期：2026-10-17
- 关联：REQ-N-012、TC-N-044、EVD-56-001
- 运行ID：`soft-validation-moderate-dev-2026-10-17T13-19-59-862Z-a516f932`
- Git base：`a4c3596d71217507f5f1f084926ba7ad3fcfe178`；freeze 记录工作区 dirty。
- Freeze SHA-256：`43c0b6e65362866c8aecbed1e94c5622f3ac95967a9b653320e2cd16f91eb317`
- 预测完成清单 SHA-256：`cc3a3031083a6b8f5854b18eb08633f3802ae325ead46d3df0709ab056cf2f4c`
- 私有汇总 SHA-256：`16d935008ddcf34f488467b6360f4f7d7f35454dc3dbc0e0813bc1d2398b8d41`

## 执行与隔离

命令 `node scripts/experiments/optimize-soft-rules.mjs validate-moderate` 退出码0。验证模式冻结恰好两个候选（v3 1.40/1.25、适中 1.30/1.20），生成20份全新开发数据、每份8次重复，5类场景共38,400测试窗口/候选、480个异常事件。产生40份候选预测和20个互异输入摘要；冻结的7份源码、freeze哈希、预测完成清单及40个预测文件哈希全部复核一致，`predictions_committed_before_reveal=true`。worker只收到无标签事件与配置，使用Node permission限制；seed/生成参数/标签及逐数据集预测留在 Git ignored 的 `private/`。

## 汇总及方向稳定性

| 候选 | 窗口召回 | FPR | Precision | 事件检出 | 中位延迟 | 缓增 FN / 事件 | 合法批量 FP / 7680 |
|---|---:|---:|---:|---:|---:|---:|---:|
| fixed-v3 | 72.91% | 5.40% | 83.54% | 428/480 | 2窗 | 2196 / 108/160 | 1507 |
| 适中 1.30/1.20 | 76.57% | 5.91% | 82.97% | 460/480 | 2窗 | 1812 / 140/160 | 1649 |

适中候选比v3多384个TP、少384个FN，多142个FP。五类拆分：正常两版均0/7680 FP；明确违规与重试/故障均160/160事件检出且计数相同；缓增FN减少384、事件检出增加32/160、场景中位延迟5→4窗；合法批量FP增加142。20个配对数据集中，召回提高18组、事件检出提高18组、FPR上升14组、Precision提高8组；总体中位延迟相同，5组数据的中位延迟增加。

## Eval 与边界

新种子验证重现了主要方向：适中候选提升总体/缓增检出，但总体FPR上升0.51个百分点、Precision下降0.57个百分点，且仍漏掉20/160个缓增事件。它支持“增长检出改善需付出合法批量误报代价”，不证明统计显著、跨分布泛化或优于队友方法。数据已揭盲且由本机开发环境管理，不是正式隐藏/独立测试或真实API效果；不得继续用于择参。正式v3、fixed-v4候选、Web和线上规则均未修改。

## 工程校验

- `corepack npm test`：API95、Harness4、Web26、实验77，共202/202通过。
- `corepack npm run typecheck`：API/Harness/Web通过。
- `scripts/secret-scan.ps1`、`git diff --check`：exit 0。
- `scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime`：exit 0；27项必需文件、316份Markdown、264个本地链接、11份UML、14个Mermaid块、14组SVG/PNG；工作区`clean=false`、`runtime_checked=false`。
- 运行态/主Compose未检查。
