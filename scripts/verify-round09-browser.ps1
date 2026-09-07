$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot '..\deploy\compose.yaml'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path -LiteralPath $edge)) { throw 'Microsoft Edge is required for the real-browser regression.' }
$password = "Round09-$([guid]::NewGuid())-Strong!"
$fixtureRaw = Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round09-browser-fixture.mjs') |
  docker compose -f $compose exec -T -e ROUND09_BROWSER_FIXTURE=1 api node --input-type=module - start $password
if ($LASTEXITCODE -ne 0) { throw 'Unable to create browser fixture.' }
$fixture = $fixtureRaw | ConvertFrom-Json
try {
  $env:ROUND09_EDGE_PATH = $edge; $env:ROUND09_EMAIL = $fixture.email
  $env:ROUND09_PASSWORD = $password; $env:ROUND09_PROJECT = $fixture.project_name
  node (Join-Path $PSScriptRoot 'verify-round09-browser.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Round 09 real-browser regression failed.' }
} finally {
  Remove-Item Env:ROUND09_EDGE_PATH,Env:ROUND09_EMAIL,Env:ROUND09_PASSWORD,Env:ROUND09_PROJECT -ErrorAction SilentlyContinue
  Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round09-browser-fixture.mjs') |
    docker compose -f $compose exec -T -e ROUND09_BROWSER_FIXTURE=1 api node --input-type=module - finish ignored $fixture.user_id $fixture.project_id | Write-Output
}
