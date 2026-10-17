$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$container = 'api-security-round49-revocation-db'
$port = 5459
$containerStarted = $false

if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
  throw "Port $port is already in use; refusing to touch an unknown service."
}
if (@(docker ps -aq --filter "name=^/$container$").Count -gt 0) {
  throw "Container $container already exists; inspect it manually instead of reusing test state."
}
foreach ($apiPort in @(3049, 3050)) {
  if (Get-NetTCPConnection -State Listen -LocalPort $apiPort -ErrorAction SilentlyContinue) {
    throw "API port $apiPort is already in use; refusing to touch an unknown service."
  }
}

Push-Location $repo
try {
  docker run --detach --rm --name $container --publish "127.0.0.1:${port}:5432" `
    --env POSTGRES_DB=gateway_round49 --env POSTGRES_USER=gateway --env POSTGRES_PASSWORD=round49-local-only `
    postgres:17-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start the isolated Round49 PostgreSQL container.' }
  $containerStarted = $true
  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    docker exec $container pg_isready -U gateway -d gateway_round49 *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Isolated Round49 PostgreSQL did not become ready.' }

  corepack npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed; refusing to run Round49 against stale output.' }
  $env:ROUND49_LOCAL_REGRESSION = '1'
  $env:DATABASE_URL = "postgresql://gateway:round49-local-only@127.0.0.1:${port}/gateway_round49"
  node scripts/verify-round49-online-read-revocation.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Round49 two-instance authorization revocation test failed.' }
} finally {
  if ($containerStarted) { docker stop $container *> $null }
  Pop-Location
}
