$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$container = 'api-security-round38-db'
$ports = @(3048, 3049, 4128, 4129, 5448)
$containerStarted = $false

foreach ($port in $ports) {
  if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
    throw "Port $port is already in use; refusing to touch an unknown service."
  }
}
if ((docker ps -aq --filter "name=^/$container$").Count -gt 0) {
  throw "Container $container already exists; inspect it manually instead of reusing test state."
}

Push-Location $repo
try {
  Remove-Item Env:ROUND39_AUTHORITY_OUTAGE_EXTENSION -ErrorAction SilentlyContinue
  Remove-Item Env:ROUND39_LOCAL_REGRESSION -ErrorAction SilentlyContinue
  docker run --detach --rm --name $container --publish '127.0.0.1:5448:5432' `
    --env POSTGRES_DB=gateway_round38 --env POSTGRES_USER=gateway --env POSTGRES_PASSWORD=round38-local-only `
    postgres:17-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start the isolated Round38 PostgreSQL container.' }
  $containerStarted = $true

  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    docker exec $container pg_isready -U gateway -d gateway_round38 *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Isolated Round38 PostgreSQL did not become ready.' }

  corepack npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed; refusing to run Round38 against stale output.' }
  $env:ROUND38_LOCAL_REGRESSION = '1'
  $env:CONTROLLED_TEST_DB_CONTAINER = $container
  $env:DATABASE_URL = 'postgresql://gateway:round38-local-only@127.0.0.1:5448/gateway_round38'
  node scripts/verify-round38-dual-api-pause-propagation.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Round38 dual API/Worker pause propagation verification failed.' }
} finally {
  if ($containerStarted) {
    docker stop $container *> $null
  }
  Pop-Location
}
