$ErrorActionPreference = 'Stop'
$compose = (Resolve-Path (Join-Path $PSScriptRoot '..\deploy\compose.yaml')).Path

function Invoke-Step([string]$Name, [scriptblock]$Action) {
  Write-Output "ACCEPTANCE_STEP_START $Name"
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "Acceptance step failed: $Name ($LASTEXITCODE)" }
  Write-Output "ACCEPTANCE_STEP_PASS $Name"
}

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

function Wait-HarnessReady([int]$TimeoutSeconds = 60) {
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds($TimeoutSeconds)
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    docker compose -f $compose exec -T harness node -e "fetch('http://127.0.0.1:4100/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if ($LASTEXITCODE -eq 0) { return }
    Start-Sleep -Milliseconds 500
  }
  throw 'Readiness deadline exceeded for internal Harness capability endpoint'
}

Invoke-Step 'repository-verification' { & (Join-Path $PSScriptRoot 'verify.ps1') }
Invoke-Step 'compose-configuration' { docker compose -f $compose --profile tools --profile multi-instance --profile multi-worker config --quiet }
Invoke-Step 'build-api' { docker compose -f $compose build api }
Invoke-Step 'build-harness' { docker compose -f $compose build harness }
Invoke-Step 'build-web' { docker compose -f $compose build web }
Invoke-Step 'start-postgres' { docker compose -f $compose up -d postgres }
Invoke-Step 'migrations' { npm run migrate:compose }
Invoke-Step 'start-system' { docker compose -f $compose --profile multi-instance --profile multi-worker up -d --force-recreate api api-secondary worker worker-secondary harness web }
Invoke-Step 'system-readiness' {
  Wait-HttpReady 'http://127.0.0.1:3000/api/v1/health/ready'
  Wait-HttpReady 'http://127.0.0.1:3001/api/v1/health/ready'
  Wait-HarnessReady
  Wait-HttpReady 'http://127.0.0.1:8080/'
}
Invoke-Step 'round03-access' { & (Join-Path $PSScriptRoot 'verify-round03-access-local.ps1') }
Invoke-Step 'round04-gateway' { & (Join-Path $PSScriptRoot 'verify-round04-gateway-local.ps1') }
Invoke-Step 'round04-quota' { & (Join-Path $PSScriptRoot 'verify-round04-quota.ps1') }
Invoke-Step 'round05-automation' { & (Join-Path $PSScriptRoot 'verify-round05-automation.ps1') }
Invoke-Step 'round06-observability' { & (Join-Path $PSScriptRoot 'verify-round06-observability.ps1') }
Invoke-Step 'round07-security' { & (Join-Path $PSScriptRoot 'verify-round07-security.ps1') }
Invoke-Step 'round08-recovery' { & (Join-Path $PSScriptRoot 'verify-round08-recovery.ps1') }
Invoke-Step 'round09-authentication' { & (Join-Path $PSScriptRoot 'verify-round09-authentication.ps1') }
Invoke-Step 'round09-real-browser' { & (Join-Path $PSScriptRoot 'verify-round09-browser.ps1') }
Invoke-Step 'round10-manual-disposition' { & (Join-Path $PSScriptRoot 'verify-round10-manual.ps1') }
Invoke-Step 'round10-real-browser' { & (Join-Path $PSScriptRoot 'verify-round10-browser.ps1') }
Invoke-Step 'round11-ingress-boundary' { & (Join-Path $PSScriptRoot 'verify-round11-ingress.ps1') }
Invoke-Step 'secret-scan' { & (Join-Path $PSScriptRoot 'secret-scan.ps1') }

Write-Output '{"local_acceptance":"passed","real_upstream":false,"physical_nodes":false,"human_wf09":false}'
