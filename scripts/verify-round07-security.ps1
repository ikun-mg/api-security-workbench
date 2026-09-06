$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
docker compose -f $compose --profile multi-instance up -d api api-secondary harness postgres
if ($LASTEXITCODE -ne 0) { throw 'Unable to start dual API security regression dependencies.' }
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round07-security.mjs') |
  docker compose -f $compose --profile multi-instance exec -T -e ROUND07_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw "Round 07 security regression failed with exit code $LASTEXITCODE" }
