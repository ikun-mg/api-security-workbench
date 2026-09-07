$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
docker compose -f $compose --profile multi-instance up -d api api-secondary postgres web
if ($LASTEXITCODE -ne 0) { throw 'Unable to start Round 09 regression dependencies.' }
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round09-authentication.mjs') |
  docker compose -f $compose --profile multi-instance exec -T -e ROUND09_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw "Round 09 authentication regression failed with exit code $LASTEXITCODE" }
