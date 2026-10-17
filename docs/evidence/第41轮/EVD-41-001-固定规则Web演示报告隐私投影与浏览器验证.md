# EVD-41-001 固定规则 Web 演示报告隐私投影与浏览器验证

- 类型：REAL LOCAL BUILD/TEST/BROWSER + SYNTHETIC OFFLINE REPLAY + DERIVED PUBLIC PROJECTION
- 日期：2026-10-17
- 关联：REQ-N-012、REQ-S-009、RISK-41-001、TC-N-015/035、TC-S-034、ADR-030、CHG-041
- 计划/日志：第41轮
- Web 报告：`apps/web/public/experiments/latest.json`（本机生成文件，Git 忽略）
- 报告 SHA-256：`159DF0E0E0CAA41CB53D9D6F7294F7EC6BC6F1BCF1C93623827D6286FFD0A626`
- 开发运行编号：`development_demo-2026-10-17T10-31-20-588Z-90c64848`
- 内部完整揭盲材料：仅位于本机忽略的 `reports/experiments/<run-id>/`；本证据不保存标签、种子或生成参数。

## 目的与方法

将内部评分报告与浏览器公开报告拆分。内部报告由现有固定规则评分器产生；`publicProjection()` 只允许输出 schema v3 的一个 `rule` 方法、总体及五类聚合指标、v2/v3 聚合比较、策略、完整性标记及局限。组件 schema 校验拒绝旧 schema、逐窗口/私有字段、未知顶层字段和第二个方法。页面不显示单窗口、标签真值、信号轨迹、FP/FN 单条筛选或理由下钻。

运行一次 `npm run experiment:demo`；未运行 `validate`、`seal` 或已封存数据评测。对生成的实际 Web JSON 递归检查字段；再使用 Edge 打开本地 Vite production preview（4173，API 路径使用浏览器 stub），核验页面汇总、桌面/移动布局、私有路径响应和生产 Nginx 配置。主 Compose/8080 未重建或重启。

## 结果

- 发布投影：schema 3；仅 `rule`；五类场景；版本比较 `fixed-v2 → fixed-v3`；递归禁用字段检查结果为空。
- 公开 JSON 保留的顶层字段仅为 `algorithms, created_at, dataset_sha256, freeze_sha256, integrity, limitations, mode, run_id, schema_version, source, version_comparison`；不包含 `timeline`, `truth`, `scenario`, `signals`, `decisions`, `seed`, `seed_commitment`, `generation`, `labels` 或源码快照哈希字段。
- Web Vue：26/26 测试通过；类型检查通过；Vite 生产构建通过。
- 固定规则测试：`core/temporal/episode/pipeline` 62/62 通过。封存生命周期测试未执行，避免本轮创建隐藏封存运行。
- Edge 隔离预览：场景汇总 5 行，版本回归 2 行，固定规则方法数 1；无逐窗控件；page errors 0；移动页面无横向溢出。桌面截图 SHA-256：`934393BAD4722A23CD3FB0286D07854575101EB867FCA64E5F1E931C1BDB06F3`，截图保留在本机忽略目录 `screenshots/_local/fixed-rule-evaluation/<run-id>/`，未作为仓库提交文件。
- 私有路径 `/experiments/private/labels.jsonl` 在 Vite SPA preview 返回 HTML fallback、不是 JSON 且不含标签；生产 Nginx `location /experiments/` 使用 `try_files $uri =404`。本轮没有重建 Nginx 容器，生产运行态状态未重新验证。
- 秘密/文档链接/预检结果以最终轮次日志为准。未执行真实 API 调用、外部部署或自动暂停动作。

## 演示数据观察（已揭盲开发演示，不是隐藏测试）

| 场景 | 窗口数 | v2 窗口检出率 / 误报率 | v3 窗口检出率 / 误报率 | v3 TP / FP / TN / FN |
| --- | ---: | ---: | ---: | ---: |
| 正常调用 | 384 | 不适用 / 0.0% | 不适用 / 0.0% | 0 / 0 / 384 / 0 |
| 明确违反规则 | 384 | 100.0% / 0.0% | 100.0% / 0.0% | 174 / 0 / 210 / 0 |
| 缓慢增长等行为异常 | 384 | 36.5% / 0.0% | 49.4% / 0.0% | 84 / 0 / 214 / 86 |
| 重试风暴和上游故障 | 384 | 81.9% / 0.0% | 81.9% / 0.0% | 149 / 0 / 202 / 33 |
| 合法批量任务等正常业务变化 | 384 | 不适用 / 20.1% | 不适用 / 23.2% | 0 / 89 / 295 / 0 |

总体 v2→v3：窗口召回率 73.2%→77.4%，误报率 5.5%→6.4%，精确率 83.3%→82.1%，事件检出率 100%→95.8%（23/24），漏报 141→119，误报 77→89。该单次可重复开发演示同时出现改善与退步；不能当作全面优化、独立验证或与队友方法的比较。缓慢增长仍漏 86 窗口，合法批量仍误报 89 窗口。

## 失败与修正记录

1. 初次 Vue 回归发现旧校验常量残留，页面加载失败；修正引用后重跑，25/25 通过。
2. 首次浏览器检查因前端场景名称白名单与真实报告名称不一致而拒绝加载；按权威场景规格对齐准确名称后通过。
3. Vite preview 对不存在的私有 URL 返回 SPA HTML fallback 200，而不是 404。确认响应为 `text/html` 且不含标签 JSON；生产 Nginx 的静态目录专用 location 明确 404。修正浏览器用例以区别 preview fallback 和生产 Nginx 契约。
4. 一次只读 JSON 检查命令误将空 `Set` 对象当布尔值，打印 PASS 字段后错误退出码 1；修正为检查 `Set.size === 0` 并重跑通过。不是系统或报告校验失败。

## 边界

报告中的完整性字段是实验工具自报，未独立签署；Web 汇总指标属于已揭盲演示结果。不会证明标签文件权限可抵御本机管理员、正式盲测、在线网关行为、真实供应商、真实 API 或物理节点部署。当前运行中的 8080 主服务仍可能提供旧构建/404；本轮遵守不重建主 Compose，页面新版本需后续按明确启动流程部署后才在主服务生效。
