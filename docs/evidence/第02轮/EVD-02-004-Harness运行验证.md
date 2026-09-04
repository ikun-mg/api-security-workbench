# EVD-02-004 Harness 运行验证

- 时间：2026-09-03 23:53，Asia/Shanghai；
- 类型：SIMULATED；
- 环境：本地独立 Harness，端口 4010，测试控制令牌；
- 关联：测试 Harness 规格。

创建请求返回 `hresp_c697e480-8215-499a-b291-4c9ba0c3cc97`、`status=completed`、`output_text=HARNESS_OK: baseline-runtime-check` 与模拟 token 用量；随后按该 ID 查询得到一致响应。受保护控制记录显示：

```text
headers_received
body_received
execution_accepted
execution_completed
response_started
response_completed
```

不携带控制令牌查询同一记录返回 `HTTP/1.1 401 Unauthorized` 和 `{"error":"control_auth_required"}`。该证据只证明受控模拟服务，不代表真实 OpenAI 上游。
