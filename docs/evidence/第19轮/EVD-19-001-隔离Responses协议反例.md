# EVD-19-001 隔离 Responses 协议反例

日期：2026-10-16。类型：REAL（本地命令执行）/ SIMULATED（注入的假网络响应）。关联 REQ-F-006～008、REQ-F-014～018、REQ-S-004～006、TC-S-018、ADR-020。环境：本机 Windows/PowerShell，当前工作区未提交版本；执行主体为本地开发会话。代码为 `apps/api/src/gateway/openai-responses.adapter.ts` 及同目录测试。无真实密钥、外部 API 请求或生产数据。

## 实际验证

`corepack npm test` 退出 0：API 55/55（其中本适配器 17/17）、Harness 4/4、Web 40/40、Node 68/68，合计 167/167。`corepack npm run typecheck` 与 `corepack npm run build` 均退出 0。假网络测试核对了唯一固定 HTTPS 目标、固定请求参数、无效输入/凭据发送前拒绝、3xx/4xx/5xx 保守未知、超时只发送一次、错误正文取消卡住时有界返回、非完成响应、恶意响应 ID、非文本、异常用量与 64 KiB 响应边界；这些只验证本地代码路径。

| 原始输出（本地忽略目录） | SHA-256 |
| --- | --- |
| `reports/round19/full-test.log` | `4226496ccf22d2a5c894c4e4795e7c3d27ba47597feba12cf49a31c21472b7f7` |
| `reports/round19/typecheck.log` | `1acc9296f5c293f5b782236c73b7c0e763e35e1c6989d6c76fc712861e04e7c2` |
| `reports/round19/build.log` | `95913844741634920122fc204189748d21297fb0b168ccebbd25795a6fdca779` |
| `reports/round19/preflight.log` | `c08fafc15cf2f7aba5adcb492b45b3c38b28c3f9643e44bd897d8e1d36af7ddc` |

原始日志在被 Git 忽略的 `reports/`，未进入远端交接包；克隆者须用同命令独立复跑。`preflight-handoff.ps1 -AllowDirty` 退出 0，检查 27 个必需文件、158 份 Markdown、172 个链接、10 份 UML/13 组图形、8 个 Compose 服务及本地运行健康；`clean=false`、`allow_dirty=true`，不能当正式交接通过。`git diff --check` 无补丁空白错误，PowerShell 显示现有 LF/CRLF 转换提示；`scripts/secret-scan.ps1` 最终退出 0。

## 失败与修复记录

首次类型检查因 `usage` 对象在回调内未正确收窄，TS7053 非零退出；改为先保存已验证对象后复测。首次秘密扫描在测试夹具中命中形似 API Key 的明文字面量并非真实凭据，但不符合仓库扫描门禁；改为运行时构造的无效本地夹具，重新扫描通过。两次失败均不计为成功，最终命令与哈希如上。

## 边界与未执行

适配器未接入 `GatewayService`；`UPSTREAM_MODE=openai` 仍被环境校验拒绝，Worker 仍只识别 Harness。没有真实 OpenAI DNS/TLS/账户/模型验证、凭据解密接线、上游响应按 ID 查询、线上网关处置或三物理节点证据。测试中的 `confirmed` 只是模拟合格响应的解析结果，不能写成真实调用成功。真实接线须先处理模型 Deprecated 复核、ADR/CHG、WF-08、独立状态/安全反例；本轮不关闭 EVAL-003～004 或 WF-09。
