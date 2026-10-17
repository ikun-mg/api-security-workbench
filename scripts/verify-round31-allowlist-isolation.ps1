$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$container = 'api-security-round31-db'
$dbPort = 5443

if (Get-NetTCPConnection -State Listen -LocalPort $dbPort -ErrorAction SilentlyContinue) {
  throw "Port $dbPort is already in use; refusing to touch an unknown database service."
}
if ((docker ps -aq --filter "name=^/$container$").Count -gt 0) {
  throw "Container $container already exists; inspect it manually instead of reusing test state."
}

Push-Location $repo
try {
  docker run --detach --rm --name $container --publish "127.0.0.1:${dbPort}:5432" `
    --env POSTGRES_DB=gateway_round31 --env POSTGRES_USER=gateway --env POSTGRES_PASSWORD=round31-local-only `
    postgres:17-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start isolated Round31 PostgreSQL.' }

  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    docker exec $container pg_isready -U gateway -d gateway_round31 *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Isolated Round31 PostgreSQL did not become ready.' }

  corepack npm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed; refusing to run Round31 against stale output.' }
  $env:ROUND31_LOCAL_REGRESSION = '1'
  $env:DATABASE_URL = "postgresql://gateway:round31-local-only@127.0.0.1:${dbPort}/gateway_round31"
  node scripts/verify-round31-allowlist-isolation.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Round31 allowlist isolation verification failed.' }
} finally {
  docker stop $container *> $null
  Pop-Location
}
