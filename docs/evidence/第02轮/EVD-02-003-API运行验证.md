# EVD-02-003 API 运行验证

- 时间：2026-09-03 23:51～23:52，Asia/Shanghai；
- 类型：REAL；
- 环境：主机进程，`DATABASE_ENABLED=false`，只使用测试秘密；
- 命令：构建后执行 API，并使用 `curl.exe -i` 请求健康端点。

实际结果：

```text
GET /api/v1/health/live -> HTTP/1.1 200 OK
body -> {"status":"ok","role":"api","instance_id":"local-api-1",...}
GET /api/v1/health/ready -> HTTP/1.1 503 Service Unavailable
error body contains request_id and status 503
```

响应同时包含 CSP、HSTS、`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN` 等 Helmet 头。首次运行曾因构建输出在 `dist/src` 而启动脚本查找 `dist/main.js` 失败；收紧 `rootDir` 后实际启动成功。NestJS 12 通配路由兼容警告也已改用命名通配符消除，尚待修正后容器复测。
