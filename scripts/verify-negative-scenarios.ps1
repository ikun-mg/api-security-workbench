$ErrorActionPreference = 'Stop'
$compose = (Resolve-Path (Join-Path $PSScriptRoot '..\deploy\compose.yaml')).Path
$script:negativeGroups = 0

function Invoke-Step([string]$Name, [scriptblock]$Action) {
  Write-Output "NEGATIVE_STEP_START $Name"
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "Negative verification step failed: $Name ($LASTEXITCODE)" }
  Write-Output "NEGATIVE_STEP_PASS $Name"
}

function Invoke-NegativeStep([string]$Name, [scriptblock]$Action) {
  Invoke-Step $Name $Action
  $script:negativeGroups++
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

# Build and start from current sources so negative results cannot rely on stale images.
Invoke-Step 'repository-unit-component' { & (Join-Path $PSScriptRoot 'verify.ps1') }
Invoke-Step 'compose-configuration' { docker compose -f $compose --profile tools --profile multi-instance --profile multi-worker config --quiet }
Invoke-Step 'build-api' { docker compose -f $compose build api }
Invoke-Step 'build-harness' { docker compose -f $compose build harness }
Invoke-Step 'build-web' { docker compose -f $compose build web }
Invoke-Step 'start-postgres' { docker compose -f $compose up -d postgres }
Invoke-Step 'migrations' { npm run migrate:compose }
Invoke-Step 'start-system' {
  docker compose -f $compose --profile multi-instance --profile multi-worker up -d --force-recreate api api-secondary worker worker-secondary harness web
}
Invoke-Step 'system-readiness' {
  Wait-HttpReady 'http://127.0.0.1:3000/api/v1/health/ready'
  Wait-HttpReady 'http://127.0.0.1:3001/api/v1/health/ready'
  Wait-HarnessReady
  Wait-HttpReady 'http://127.0.0.1:8080/'
}

Invoke-NegativeStep 'identity-project-access' { & (Join-Path $PSScriptRoot 'verify-round03-access-local.ps1') }
Invoke-NegativeStep 'gateway-input-idempotency-authority' { & (Join-Path $PSScriptRoot 'verify-round04-gateway-local.ps1') }
Invoke-NegativeStep 'quota-concurrency-race' { & (Join-Path $PSScriptRoot 'verify-round04-quota.ps1') }
Invoke-NegativeStep 'automation-timeout-replay-worker-failure' { & (Join-Path $PSScriptRoot 'verify-round05-automation.ps1') }
Invoke-NegativeStep 'observability-redaction-export' { & (Join-Path $PSScriptRoot 'verify-round06-observability.ps1') }
Invoke-NegativeStep 'revocation-authorization-capability-races' { & (Join-Path $PSScriptRoot 'verify-round07-security.ps1') }
Invoke-NegativeStep 'audit-tamper-backup-recovery' { & (Join-Path $PSScriptRoot 'verify-round08-recovery.ps1') }
Invoke-NegativeStep 'authentication-abuse-mfa-origin' { & (Join-Path $PSScriptRoot 'verify-round09-authentication.ps1') }
Invoke-NegativeStep 'browser-session-boundary' { & (Join-Path $PSScriptRoot 'verify-round09-browser.ps1') }
Invoke-NegativeStep 'manual-disposition-authorization-replay' { & (Join-Path $PSScriptRoot 'verify-round10-manual.ps1') }
Invoke-NegativeStep 'browser-reauth-authority-refresh' { & (Join-Path $PSScriptRoot 'verify-round10-browser.ps1') }
Invoke-NegativeStep 'malformed-oversize-compressed-ingress' { & (Join-Path $PSScriptRoot 'verify-round11-ingress.ps1') }
Invoke-NegativeStep 'repository-secret-patterns' { & (Join-Path $PSScriptRoot 'secret-scan.ps1') }

[ordered]@{
  negative_verification = 'passed'
  local_groups = $script:negativeGroups
  upstream_source = 'simulated_harness'
  real_upstream = $false
  physical_nodes = $false
  production_edge = $false
  production_kms = $false
  independent_reproduction = $false
  human_wf09 = $false
} | ConvertTo-Json -Compress
