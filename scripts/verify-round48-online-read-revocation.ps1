$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$container = 'api-security-round48-authz-race-db'
$port = 5458
$containerStarted = $false

if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
  throw "Port $port is already in use; refusing to touch an unknown service."
}
if (@(docker ps -aq --filter "name=^/$container$").Count -gt 0) {
  throw "Container $container already exists; inspect it manually instead of reusing test state."
}

Push-Location $repo
try {
  docker run --detach --rm --name $container --publish "127.0.0.1:${port}:5432" `
    --env POSTGRES_DB=gateway_round48 --env POSTGRES_USER=gateway --env POSTGRES_PASSWORD=round48-local-only `
    postgres:17-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start the isolated Round48 PostgreSQL container.' }
  $containerStarted = $true

  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    docker exec $container pg_isready -U gateway -d gateway_round48 *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Isolated Round48 PostgreSQL did not become ready.' }

  corepack npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed; refusing to run Round48 against stale output.' }
  $env:ROUND48_LOCAL_REGRESSION = '1'
  $env:DATABASE_URL = "postgresql://gateway:round48-local-only@127.0.0.1:${port}/gateway_round48"
  node scripts/verify-round48-online-read-revocation.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Round48 authorization/read timing characterization failed.' }
} finally {
  if ($containerStarted) { docker stop $container *> $null }
  Pop-Location
}
