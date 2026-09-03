# ADR-003 OpenAI 上游与 Responses 契约

- 状态：已采纳为第一版集成基线
- 日期：2026-09-03
- 关联：REQ-F-006～008、REQ-F-014～018、REQ-A-003～004

## 背景

第一版需要一个真实上游和一类非流式请求，并需要可观察的响应标识与查询能力支持超时核对。

## 候选方案

1. OpenAI Responses API；
2. OpenAI Chat Completions API；
3. 其他兼容接口上游；
4. 仅使用模拟上游。

仅使用模拟上游无法完成真实集成证明。多上游会扩大适配、安全和验收范围。

## 决策

第一版真实上游采用 OpenAI Responses API，固定 `gpt-4.1-mini-2025-04-14`，只允许非流式纯文本、禁用工具、限制输出并启用响应存储。模拟上游实现同一受控契约用于绝大多数测试和故障注入。

官方文档表明创建接口可返回响应 ID、状态和用量，并可选择存储；查询接口可以按响应 ID取得已存储响应；所选模型快照支持 Responses API。

- [创建响应](https://developers.openai.com/api/reference/cli/resources/responses/methods/create)
- [查询响应](https://developers.openai.com/api/reference/cli/resources/responses/methods/retrieve)
- [模型快照](https://developers.openai.com/api/docs/models/gpt-4.1-mini)

## 安全与数据约束

- 真实 API Key 只存在于服务端受控配置；
- 第一版真实调用只使用非敏感课程测试文本；
- 不向客户端开放工具、文件、图像、后台或任意上游参数；
- 不依赖上游创建接口提供客户端幂等保证；
- 未获得响应 ID 的超时保持执行未知，不盲目重发；
- 上游能力或模型不可用时通过变更流程替换，不静默漂移。

## 回退

若真实账户不具备该模型或存储能力，保留网关内部契约，通过新 ADR 替换模型快照或上游适配器；模拟 Harness 继续作为独立验证基准。
