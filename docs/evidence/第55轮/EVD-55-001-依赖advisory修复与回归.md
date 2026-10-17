# EVD-55-001：依赖 advisory 修复与回归

日期：2026-10-17。关联 CHG-055、TC-S-039、EVD-54-001。Node `v24.13.0`，npm `11.19.1`。当前 lockfile SHA-256：`FE8348C69BB6E1BF961AA0F18D573ECF9BDEE3E1DE9ACA7C954E4A2C912DC5F2`。

## 修复版本

| 依赖 | EVD-54 受影响版 | 当前版 |
|---|---:|---:|
| `@nestjs/platform-express` | 12.0.1 | 12.1.3 |
| `multer` | 2.3.0（实际树）；Nest lock 声明2.2.0 | 2.4.0 |
| `brace-expansion` | 2.1.4 | 2.1.7 |
| `proxy-addr` | 2.0.7 | 2.0.8 |
| `source-map-js` | 1.2.1 | 1.2.2 |
| `vitest` / `@vitest/mocker` | 4.0.15 | 4.1.12 |

## 验证结果

- `corepack npm audit --omit=dev`：exit 0，0 vulnerabilities。
- `corepack npm audit`：exit 0，0 vulnerabilities。
- `corepack npm ls multer proxy-addr brace-expansion source-map-js vitest @nestjs/platform-express --all`：exit 0；安装树显示上述版本，未见 invalid 项。
- `corepack npm test`：API 95/95、Harness 4/4、Web 26/26、固定规则实验77/77，共202/202。
- `corepack npm run typecheck`：API/Harness/Web均通过。
- `corepack npm run build`：API/Harness/Web生产构建通过。
- `scripts/secret-scan.ps1`：exit 0，无常见秘密模式命中。
- `git diff --check`：exit 0；仅输出工作区原有 LF/CRLF 转换提示。
- `scripts/preflight-handoff.ps1 -AllowDirty -SkipRuntime`：exit 0；27项必需文件、310份Markdown、262个本地链接、11份UML、14个Mermaid块、14组SVG/PNG通过；`clean=false`、`runtime_checked=false`。
- `git diff -- deploy/compose.yaml`：无差异；没有重启/重建运行服务或镜像。

## 首轮失败及处理

首次 `npm install --ignore-scripts` 之后，复核发现3个传递依赖仍是旧版本，`npm ls` 标为 invalid，audit 仍有3组告警；该失败未被计作完成。随后只对 `brace-expansion`、`proxy-addr`、`source-map-js` 执行定向 `npm update`，报告0 vulnerabilities，再重复 audit/tree 和全仓回归。全过程未运行全量 `npm audit fix`。

## 结论边界

当前工作区 registry audit 与 lock/tree 供应链检查通过；旧 EVD-54-001 是真实历史审计发现，不被覆盖。此结果未验证主 Compose 旧镜像、三物理节点、真实上游、生产构建链或 WF-09。当前工作区仍有大量既有未提交变更，本轮没有提交或清理。
