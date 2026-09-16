$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
docker compose -f $compose --profile multi-instance up -d api api-secondary web
if ($LASTEXITCODE -ne 0) { throw 'Unable to start Round 11 ingress-boundary dependencies.' }
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round11-ingress.mjs') |
  docker compose -f $compose --profile multi-instance exec -T -e ROUND11_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw "Round 11 ingress-boundary regression failed with exit code $LASTEXITCODE" }
