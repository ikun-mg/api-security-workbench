$ErrorActionPreference = 'Stop'
# Fixed local Compose target; the runner creates and disables only its own fixtures.
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round04-quota.mjs') |
  docker compose -f (Join-Path $PSScriptRoot '../deploy/compose.yaml') exec -T -e ROUND04_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw 'Round04 quota regression failed; inspect the sanitized JSON results above.' }
