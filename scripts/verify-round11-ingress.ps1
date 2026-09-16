$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'

function Wait-HttpReady([string]$Uri, [int]$TimeoutSeconds = 60) {
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds($TimeoutSeconds)
  $lastFailure = 'not attempted'
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    try {
      $response = Invoke-WebRequest -SkipHttpErrorCheck -TimeoutSec 2 -Uri $Uri
      if ([int]$response.StatusCode -eq 200) { return }
      $lastFailure = "HTTP $([int]$response.StatusCode)"
    } catch { $lastFailure = $_.Exception.Message }
    Start-Sleep -Milliseconds 500
  }
  throw "Readiness deadline exceeded for $Uri ($lastFailure)"
}

docker compose -f $compose --profile multi-instance up -d api api-secondary web
if ($LASTEXITCODE -ne 0) { throw 'Unable to start Round 11 ingress-boundary dependencies.' }
Wait-HttpReady 'http://127.0.0.1:3000/api/v1/health/ready'
Wait-HttpReady 'http://127.0.0.1:3001/api/v1/health/ready'
Wait-HttpReady 'http://127.0.0.1:8080/'
Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round11-ingress.mjs') |
  docker compose -f $compose --profile multi-instance exec -T -e ROUND11_LOCAL_REGRESSION=1 api node --input-type=module
if ($LASTEXITCODE -ne 0) { throw "Round 11 ingress-boundary regression failed with exit code $LASTEXITCODE" }
