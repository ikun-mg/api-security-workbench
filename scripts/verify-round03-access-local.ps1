$ErrorActionPreference = 'Stop'
$compose = (Resolve-Path (Join-Path $PSScriptRoot '..\deploy\compose.yaml')).Path
$fixtureSource = Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round04-admin-fixture.mjs')
$fixture = $fixtureSource |
  docker compose -f $compose exec -T -e ROUND04_LOCAL_REGRESSION=1 api node --input-type=module - start |
  ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($fixture.token)) { throw 'Unable to create local access-control fixture.' }
try {
  $env:ROUND03_ADMIN_SESSION = $fixture.token
  & (Join-Path $PSScriptRoot 'verify-round03-access.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'Round 03 access-control regression failed.' }
} finally {
  Remove-Item Env:ROUND03_ADMIN_SESSION -ErrorAction SilentlyContinue
  $cleanup = $fixtureSource |
    docker compose -f $compose exec -T -e ROUND04_LOCAL_REGRESSION=1 api node --input-type=module - finish $fixture.user_id |
    ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $cleanup.fixture_disabled -ne $true) { Write-Error 'Local access-control fixture cleanup failed.' }
}
