$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
docker compose -f $compose --profile multi-instance up -d api api-secondary postgres
if ($LASTEXITCODE -ne 0) { throw 'Unable to start Round 10 manual-disposition dependencies.' }
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round10-manual.mjs') |
  docker compose -f $compose --profile multi-instance exec -T -e ROUND10_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw "Round 10 manual-disposition regression failed with exit code $LASTEXITCODE" }
