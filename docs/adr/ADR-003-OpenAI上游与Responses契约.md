# ADR-003 OpenAI 上游与 Responses 契约

- 状态：已采纳为目标集成方案；真实适配与调用未实施、未验证，当前运行模式仅 `disabled`/`harness`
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

## 为什么选择方案 1

本项目对“执行未知”不能盲目重发，因此选型首先看能否取得受控响应标识并在已有标识时核对，而不是按模型能力或价格排序。官方 Responses 创建与查询契约提供响应 ID、状态及存储/检索路径，适合设计单一、非流式、无工具的受限适配器；Chat Completions 也可完成文本调用，但不作为本项目首版“已存储响应按 ID 核对”的目标契约。兼容接口上游在缺少已核验的存储/查询语义前不能等同替代。Harness 可验证本地状态机和故障分支，却不能证明真实网络或账户权限。以上是文档契约比较，不是实测成功率或真实上游连通性比较。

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

## 证据与未决验证

官方接口与模型页面仅支持“文档声明的能力”；当前代码 `apps/api/src/config/environment.ts` 会拒绝 `openai` 运行模式，EVD-03-008 仅证明模拟探测。启用前仍须 WF-08 授权、真实账户与模型可用性验证、存储/查询语义和超时边界验证，并重新审查请求数据保留风险。不得因文档有 retrieve 接口就声称“无响应 ID 的超时可自动确认未执行”。

2026-10-16 状态补充： [官方模型页](https://developers.openai.com/api/docs/models/gpt-4.1-mini)已将本 ADR 选定的 `gpt-4.1-mini-2025-04-14` 标为 Deprecated。原决策和当时依据保留；这只是后续真实接入的复核触发条件，不等于账户实测失败，也不直接替换本 ADR。若更换模型，须另立 ADR/CHG 并验证新快照及接口语义。
