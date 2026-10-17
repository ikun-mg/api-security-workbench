# EVD-18-001 固定规则 UML 映射与本地预检

日期：2026-10-16。类型：REAL（本地渲染、测试、预检执行）/ MANUAL（图形可读性抽查）。关联 REQ-N-011、REQ-N-012、TC-N-008、TC-N-021～025 和第18轮计划。本证据验证图文工程一致性，不证明线上固定规则处置、真实上游或阶段验收。

## 源码和图形

权威判定代码为 `scripts/experiments/engines.mjs`，本轮未改动；规则语义见 `docs/固定规则实验规格.md`。图源位于 `docs/UML-固定规则判定活动图.md` 的唯一 Mermaid 块。图分别表示输入/断窗清理、授权和硬阈值优先、候选固定锚、两窗确认、最长12窗保持、恢复/到期退出、失败重试并行与只观察不告警；图文明确仅离线验证。

Mermaid CLI 12.0.0 从 Markdown 图源渲染 SVG；`node scripts/render-uml-previews.mjs fixed-rule-activity` 使用本地 Edge 从该 SVG 生成 PNG，输出为 `907x3540`。实际查看 PNG：图形没有裁切，告警、观察和清理分支分别有颜色标识，文字与箭头可读。SVG/PNG 是同一图的两种查看格式，不是重复设计稿。

| 资产 | SHA-256 |
| --- | --- |
| `docs/assets/uml/固定规则判定活动图.svg` | `5515f52355860c574616044d6f648a8d9d4eeb2af533cc616f128d4013619b6e` |
| `docs/assets/uml/fixed-rule-activity.png` | `df352aaee45bee95195f06e37bf366114c20cc84e3d5941f0a65f9b911642808` |

第一次运行 `npx --yes --package=@mermaid-js/mermaid-cli mmdc --version` 在下载依赖后返回 `ECOMPROMISED / Lock compromised`，没有将该命令记为通过。已缓存的 `mmdc` 可执行文件随后返回版本 `12.0.0`，实际渲染退出 0；生成过程不修改规则源码、冻结实验或业务数据库。若在新环境复现，应使用可信包源重新安装并检查渲染结果，而不是依赖本机缓存路径。

## 自动校验

`corepack npm test` 退出 0：API 38/38、Harness 4/4、Web 40/40、Node 68/68，合计 150/150；原始输出 `reports/round18/full-test.log`，SHA-256 `6fba4b244decf271eca1b4fd3f8803a98f864eb9028bdc70f6a2d262b4da3ac1`。`corepack npm run typecheck` 退出 0，原始输出 `reports/round18/typecheck.log`，SHA-256 `1acc9296f5c293f5b782236c73b7c0e763e35e1c6989d6c76fc712861e04e7c2`。`reports/` 是本地忽略目录；这些原始文件尚未进入远端交接包，克隆者需按命令重跑。

`pwsh -NoProfile -File scripts/preflight-handoff.ps1 -AllowDirty` 退出 0，带实际运行健康检查、秘密扫描和本地链接检查。收尾结果为 27 个必需文件、154 份 Markdown、170 个本地链接、10 份 UML 文档、13 个 Mermaid 块、13 个 SVG、13 个 PNG、8 个 Compose 服务；原始机器输出 `reports/round18/preflight.json`，SHA-256 `d55ca253169425e73678c910b6d8253b0f45702f7bf08afb431ac8e0b85524bd`。`clean=false`、`allow_dirty=true`，正式默认预检没有通过。此处的预检不替代 REQ-N-002 三物理节点、真实上游、独立复现或 WF-09。

## 限制和未执行项

本轮仅变更 UML、渲染/预检工具与同步文档。没有执行第03～13轮的数据库、双实例、故障注入和恢复聚合，也没有揭盲或评分第17轮新封存样本。图形抽查由本机执行，不是老师或其他组签署。后续真实上游适配、Web 管理功能、规则线上采集/处置分别进入独立轮次和门禁。
