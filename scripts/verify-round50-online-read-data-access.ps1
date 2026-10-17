$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$container = 'api-security-round50-read-db'
$port = 5460
$containerStarted = $false
if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Port $port is occupied; refusing to touch an unknown service." }
foreach ($apiPort in @(3051, 3052)) {
  if (Get-NetTCPConnection -State Listen -LocalPort $apiPort -ErrorAction SilentlyContinue) { throw "API port $apiPort is occupied; refusing to touch an unknown service." }
}
if (@(docker ps -aq --filter "name=^/$container$").Count -gt 0) { throw "Container $container already exists; inspect manually." }
Push-Location $repo
try {
  docker run --detach --rm --name $container --publish "127.0.0.1:${port}:5432" `
    --env POSTGRES_DB=gateway_round50 --env POSTGRES_USER=gateway --env POSTGRES_PASSWORD=round50-local-only `
    postgres:17-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start disposable Round50 PostgreSQL.' }
  $containerStarted = $true
  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    docker exec $container pg_isready -U gateway -d gateway_round50 *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Disposable Round50 PostgreSQL did not become ready.' }
  corepack npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed; refusing to test stale output.' }
  $env:ROUND50_LOCAL_REGRESSION = '1'
  $env:DATABASE_URL = "postgresql://gateway:round50-local-only@127.0.0.1:${port}/gateway_round50"
  node scripts/verify-round50-online-read-data-access.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Round50 protected-data authorization test failed.' }
} finally {
  if ($containerStarted) { docker stop $container *> $null }
  Pop-Location
}
