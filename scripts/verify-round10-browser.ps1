$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path -LiteralPath $edge)) { throw 'Microsoft Edge is required for the Round 10 browser regression.' }
$password = "Round10-$([guid]::NewGuid())-Strong!"
$fixtureRaw = Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round10-browser-fixture.mjs') |
  docker compose -f $compose exec -T -e ROUND10_BROWSER_FIXTURE=1 api node --input-type=module - start $password
if ($LASTEXITCODE -ne 0) { throw 'Unable to create Round 10 browser fixture.' }
$fixture = $fixtureRaw | ConvertFrom-Json
try {
  $env:ROUND10_EDGE_PATH = $edge; $env:ROUND10_EMAIL = $fixture.email; $env:ROUND10_PASSWORD = $password
  $env:ROUND10_PROJECT = $fixture.project_name; $env:ROUND10_TOTP_SECRET = $fixture.secret
  node (Join-Path $PSScriptRoot 'verify-round10-browser.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Round 10 real-browser regression failed.' }
} finally {
  Remove-Item Env:ROUND10_EDGE_PATH,Env:ROUND10_EMAIL,Env:ROUND10_PASSWORD,Env:ROUND10_PROJECT,Env:ROUND10_TOTP_SECRET -ErrorAction SilentlyContinue
  Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round10-browser-fixture.mjs') |
    docker compose -f $compose exec -T -e ROUND10_BROWSER_FIXTURE=1 api node --input-type=module - finish ignored $fixture.user_id $fixture.project_id $fixture.task_id $fixture.request_id | Write-Output
}
