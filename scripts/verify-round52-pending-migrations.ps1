$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$container = 'api-security-round52-migration-db'
$port = 5461
$containerStarted = $false
if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Port $port is occupied; refusing to touch an unknown service." }
if (@(docker ps -aq --filter "name=^/$container$").Count -gt 0) { throw "Container $container already exists; inspect manually." }
Push-Location $repo
try {
  docker run --detach --rm --name $container --publish "127.0.0.1:${port}:5432" `
    --env POSTGRES_DB=gateway_round52 --env POSTGRES_USER=gateway --env POSTGRES_PASSWORD=round52-local-only `
    postgres:18.1-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start disposable Round52 PostgreSQL.' }
  $containerStarted = $true
  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    docker exec $container pg_isready -U gateway -d gateway_round52 *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Disposable Round52 PostgreSQL did not become ready.' }
  corepack npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed; refusing to test stale migration output.' }
  $env:ROUND52_LOCAL_REGRESSION = '1'
  $env:DATABASE_URL = "postgresql://gateway:round52-local-only@127.0.0.1:${port}/gateway_round52"
  node scripts/verify-round52-pending-migrations.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Round52 isolated pending-migration rehearsal failed.' }
} finally {
  if ($containerStarted) { docker stop $container *> $null }
  Pop-Location
}
