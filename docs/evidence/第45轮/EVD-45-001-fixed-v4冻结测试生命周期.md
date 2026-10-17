# EVD-45-001 fixed-v4 冻结测试生命周期

- 类型：REAL LOCAL EXECUTION + SYNTHETIC OFFLINE SEALED DATA + HASH-CHAINED FREEZE
- 日期：2026-10-17
- 关联：REQ-N-012、TC-N-039、ADR-032、CHG-045
- 封存运行：`reports/experiments/sealed_candidate_test-2026-10-17T11-25-14-914Z-3cd1de51/`（Git ignored）
- Freeze SHA-256：`D45205B9359C74F4733A9E550E5995A95432FFE842BBED83FE189D8BBCAEF0E1`
- Dataset SHA-256：`DC7D6D1F761EFED170F1E3F25809A2BDDB02BED46A082B00309A4BE18DEBDD3E`

## 目标与边界

第44轮 fixed-v4 比较只覆盖已揭盲开发数据；既有 `seal` 生命周期只支持 v2/v3。本轮新增显式 `seal-v4`，以冻结的 fixed-v3 对照 fixed-v4，产生一份新随机种子/参数的封存样本供未来受控评测。

没有修改 `engines.mjs` 规则参数、`defaultConfig`、公开Web演示、fixed-online-v1、受控Harness自动暂停或业务 API/数据库/部署。样本本机管理员仍可访问私有标签，本证据不宣称第三方独立保管、独立盲测、教师审阅或线上效果。

## 实现及运行证据

- 冻结记录 mode 为 `sealed_candidate_test`，versions 为 current=`fixed-v4` / baseline=`fixed-v3`，配置分别为1.30/1.20与1.40/1.25增长比例；`frozen_at`早于`generated_at`。
- runner 输出 `SEALED_NOT_EVALUATED` 和 `seed_revealed=false`。根目录仅有 `events.jsonl`、`freeze.json`、`manifest.json`；预测、完成标记、评测报告、`evaluation-started.json`与`reveal.json`均不存在。
- freeze与数据文件SHA-256分别复算匹配manifest，运行目录由Git忽略。没有读取或记录私有种子、生成参数与标签。
- 在 `evaluateRun(..., publish=true)` 初始门禁拒绝 sealed 发布，且不写评测开始标记；合法本地评估只在预测两版都持久化并哈希后揭盲，`sealed_candidate_test`仍不能传入Web投影。

## 测试与失败处理

- 首次针对 lifecycle 测试暴露 `ReferenceError: filename is not defined`，原因是通用版本循环改造时哈希步骤残留旧变量。保留该失败，改为根据冻结版本映射生成的预测文件名后重新执行。
- `node --test scripts/experiments/lifecycle.test.mjs`：10/10通过，包括旧seal兼容、新v3/v4封存与评测、同输入/先提交、sealed禁止发布、数据/配置/源码篡改拒绝、一次性评测拒绝。
- `corepack npm test`：API 95/95、Harness 4/4、Web 26/26、固定规则实验77/77，合计202/202通过。
- `corepack npm run typecheck`：API/Harness/Web均通过；`corepack npm run build`：三工作区生产构建通过。
- `pwsh -NoProfile -File scripts/secret-scan.ps1`：未发现常见秘密模式。
- `pwsh -NoProfile -File scripts/preflight-handoff.ps1 -AllowDirty`：通过；27必需文件、276 Markdown、248本地链接、11 UML文档、14 Mermaid块及14 SVG/14 PNG、8 Compose服务；`clean=false`。独立复现、物理节点、真实上游和WF-09均false。
- `git diff --check`：退出码0；保留已有LF/CRLF提示。

## 结论及限制

新sealed样本只生成、未评测、未揭盲、未发布。测试评分用例生成的临时封存 fixture 不等于对这份证据样本评分。正式评测前须保持规则/配置冻结；如参数变化，必须另建样本。独立保管、教师审阅、真实上游、三物理节点与WF-09仍待外部/人工条件，且不能用本地sealed样本冒充完成。
