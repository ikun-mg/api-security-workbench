$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
docker compose -f $compose --profile multi-worker up -d worker worker-secondary
if ($LASTEXITCODE -ne 0) { throw 'Unable to start the two local worker instances.' }
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round05-automation.mjs') |
  docker compose -f $compose --profile multi-instance --profile multi-worker exec -T -e ROUND05_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw "Round 05 automation regression failed with exit code $LASTEXITCODE" }
