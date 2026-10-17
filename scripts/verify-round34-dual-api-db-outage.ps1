$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$container = 'api-security-round34-db'
$ports = @(5446, 3034, 3035, 4114)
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
  docker run --detach --rm --name $container --publish '127.0.0.1:5446:5432' `
    --env POSTGRES_DB=gateway_round34 --env POSTGRES_USER=gateway --env POSTGRES_PASSWORD=round34-local-only `
    postgres:17-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start isolated Round34 PostgreSQL.' }
  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    docker exec $container pg_isready -U gateway -d gateway_round34 *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Isolated Round34 PostgreSQL did not become ready.' }

  corepack npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed; refusing to run Round34 against stale output.' }
  $env:ROUND34_LOCAL_REGRESSION = '1'
  $env:ROUND34_DB_CONTAINER = $container
  $env:DATABASE_URL = 'postgresql://gateway:round34-local-only@127.0.0.1:5446/gateway_round34'
  node scripts/verify-round34-dual-api-db-outage.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Round34 dual API database outage verification failed.' }
} finally {
  docker unpause $container *> $null
  docker stop $container *> $null
  Pop-Location
}
