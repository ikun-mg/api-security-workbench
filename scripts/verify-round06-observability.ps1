$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
docker compose -f $compose --profile multi-instance --profile multi-worker up -d api api-secondary worker worker-secondary
if ($LASTEXITCODE -ne 0) { throw 'Unable to start the local multi-instance topology.' }
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round06-observability.mjs') |
  docker compose -f $compose --profile multi-instance --profile multi-worker exec -T -e ROUND06_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw "Round 06 observability regression failed with exit code $LASTEXITCODE" }
