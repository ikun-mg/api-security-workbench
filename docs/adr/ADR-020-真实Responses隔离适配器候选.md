# ADR-020 真实 Responses 隔离适配器候选

- 日期：2026-10-16
- 状态：Proposed（本地协议候选；不启用真实运行模式）
- 关联：REQ-F-006～008、REQ-F-014～018、REQ-S-004～006、第19轮计划、ADR-003/008/009

## Context

现有网关仅支持 `disabled/harness`，Worker 的核对和探活也绑定 Harness。课程目标需要少量真实 API 接入证据，但仅更改 `UPSTREAM_MODE` 会绕过凭据、状态和授权审查。第一版模型快照已在官方页面标为 Deprecated，账户可用性尚未实测。本轮只能在本地、无真实密钥条件下验证协议代码。

## Alternatives

1. 保持纯 Harness，直到 WF-08 授权后才写协议代码：门禁最简单，但届时才能发现解析和超时错误，增加真实调试风险。
2. 用官方 SDK 编写受限包装器并注入假客户端测试：SDK维护协议，适合长期升级；当前需要引入依赖，并且仍需自行证明固定参数、请求大小、错误语义和状态边界。
3. 用原生 `fetch` 写固定端点的窄适配器，网络函数可注入，先用本地反例测试，再决定是否接入网关：实现面小、没有新依赖，但需自己维护响应解析和超时/体积防护。

## Decision

选择方案 3 作为本地候选，不选择“直接启用 OpenAI 模式”。实现位置为 `apps/api/src/gateway/openai-responses.adapter.ts`：目标写死为官方 HTTPS Responses 创建端点，参数固定为非流式、`store=true`、`tools=[]`、文本输入和受限输出。调用方必须先完成权威准入、持久化发送状态和项目密钥解密；目前没有调用方，不能由运行 API 触发。创建请求不自动重试；发送边界后的 HTTP 错误、超时、非完成、解析失败均不能据此认定未执行。仅在 2xx 且响应 ID、状态、文本和用量结构均可信时返回确认。

官方创建/查询文档支持此协议形状：[创建响应](https://developers.openai.com/api/reference/resources/responses/methods/create)、[按 ID 查询](https://developers.openai.com/api/reference/resources/responses/methods/retrieve)。这是文档依据，不是账户实测或端到端验证。

## Consequences and validation

收益：可在不接触真实秘密的条件下测试固定目标、参数、体积、错误与超时；适配器不会默默沿用 Harness 的 `hresp_` 解析。代价：现有网关/Worker 未接线，缺少按真实 `resp_` ID 的项目密钥隔离查询、非完成状态终结及真实 API 实测。不能把本地假网络测试写成真实连通性。

第19轮测试须覆盖成功、多文本块、非完成、4xx/5xx、超时、超大响应、恶意 ID、拒绝内容和非法凭据，并执行全仓回归。真实接线前还须：另立 CHG 修改运行模式和状态/Worker；完成模型快照选择、数据保留评审、WF-08 精确授权；证明凭据作用域、无响应 ID 人工门禁、响应 ID 查询和失败恢复不会产生第二次创建请求。

## Rollback and status

移除未接线的适配器及测试即可回退本轮代码，不改数据库或历史调用。若未来改选 SDK，须对照相同反例与安全约束复测。当前状态保持 Proposed，等待代码、安全和人工审查；ADR-003/008 的真实接入门禁不被取代。
