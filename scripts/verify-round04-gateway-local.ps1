$ErrorActionPreference = 'Stop'
$composeFile = Join-Path $PSScriptRoot '../deploy/compose.yaml'
$fixtureSource = Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round04-admin-fixture.mjs')
$fixture = $fixtureSource |
  docker compose -f $composeFile exec -T -e ROUND04_LOCAL_REGRESSION=1 api node --input-type=module - start |
  ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($fixture.token)) {
  throw 'Failed to create the local Round 04 administrative fixture.'
}

try {
  $env:ROUND04_ADMIN_SESSION = $fixture.token
  & (Join-Path $PSScriptRoot 'verify-round04-gateway.ps1') -ComposeFile $composeFile
  if ($LASTEXITCODE -ne 0) { throw 'Round 04 gateway regression failed.' }
} finally {
  Remove-Item Env:ROUND04_ADMIN_SESSION -ErrorAction SilentlyContinue
  $cleanup = $fixtureSource |
    docker compose -f $composeFile exec -T -e ROUND04_LOCAL_REGRESSION=1 api node --input-type=module - finish $fixture.user_id |
    ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $cleanup.fixture_disabled -ne $true) {
    Write-Error 'The local Round 04 fixture could not be disabled.'
  }
}
