# EVD-46-001 fixed-v4 封存样本一次性评分

- 类型：REAL LOCAL EXECUTION + SYNTHETIC FROZEN-HOLDOUT REPLAY + DERIVED PAIRED METRICS
- 日期：2026-10-17
- 关联：REQ-N-012、TC-N-040、EVAL-011、ADR-033、CHG-046、EVD-45-001
- 运行：`sealed_candidate_test-2026-10-17T11-25-14-914Z-3cd1de51`（Git ignored；本轮执行前为未评测）
- Freeze SHA-256：`D45205B9359C74F4733A9E550E5995A95432FFE842BBED83FE189D8BBCAEF0E1`
- Dataset SHA-256：`DC7D6D1F761EFED170F1E3F25809A2BDDB02BED46A082B00309A4BE18DEBDD3E`
- Internal report SHA-256：`9CA7EE39726C360096206D323C7A47856310747FE0DC1FE773A3BE6750F6E5CF`

## 执行与完整性

执行命令：`node scripts/experiments/run.mjs evaluate reports/experiments/sealed_candidate_test-2026-10-17T11-25-14-914Z-3cd1de51`，退出码0，`published=false`。执行前 freeze、dataset/source hash匹配，样本无 `evaluation-started`、预测、report或reveal。没有读取或打印seed、生成参数和私有标签；受限worker各自接收同一无标签输入。

评测后复核：v3/v4两个worker输入摘要相同；两份预测分别匹配`predictions-complete.json`中的SHA-256；报告记录`predictions_committed_before_reveal=true`；reveal状态为`REVEALED`且其report hash与内部报告实算SHA-256相同；五类报告齐全。Web没有发布。该次揭盲是一次性，不能再作为隐藏集。

共有1920个测试窗口：每类384窗、每类8个合成流。异常事件共24个（违规/缓增/重试各8）。

## 配对结果

| 指标 | fixed-v3 | fixed-v4 | 差异 |
|---|---:|---:|---:|
| TP / FP / TN / FN | 407 / 89 / 1305 / 119 | 419 / 91 / 1303 / 107 | +12 TP、+2 FP、-2 TN、-12 FN |
| 窗口召回率 | 77.38% | 79.66% | +2.28个百分点 |
| 误报率 | 6.38% | 6.53% | +0.14个百分点 |
| Precision | 82.06% | 82.16% | +0.10个百分点 |
| 异常事件检出 | 23/24 (95.83%) | 24/24 (100%) | +1条事件 |
| 中位检测延迟 | 2窗 | 2.5窗 | 增加0.5窗 |

| 场景 | fixed-v3 | fixed-v4 | 观察 |
|---|---:|---:|---|
| 正常 | 0/384 FP | 0/384 FP | 不变 |
| 明确违规 | TP174、FN0 | TP174、FN0 | 不变；8/8异常流检出 |
| 缓慢增长 | TP84、FN86；7/8事件检出；中位延迟5窗 | TP96、FN74；8/8事件检出；中位延迟4窗 | 检出改善，但异常窗口仍漏74个 |
| 重试/上游故障 | TP149、FN33 | TP149、FN33 | 不变；8/8异常流检出 |
| 合法批量 | FP89/384 (23.18%) | FP91/384 (23.70%) | 增加2个FP |

## 解释、限制与结论

在本次单批新合成留出数据上，fixed-v4增加12个TP、减少12个FN并多检出1个缓增事件，同时增加2个合法批量FP，整体FPR略升；中位延迟也增加半个窗口。v4并非所有指标都改善，也不能称作统计显著、普遍优胜或真实流量效果。每类只有8个合成流，生成器同源；本机文件管理员可访问private内容，因此这是“一次性本地冻结候选评分”，不是独立保管/盲测或教师验收。

评测后不再调整fixed-v4；该批数据不得再用于阈值选择。fixed-v4仍为离线候选，defaultConfig、Web公开报告、在线固定规则和Harness自动暂停均继续使用原策略。真实API、三物理节点、队友方法对比、独立组复现和WF-09均未由此证明。
