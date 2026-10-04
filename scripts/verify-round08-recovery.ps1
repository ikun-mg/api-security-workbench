$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'PowerShell 7 or newer is required for binary-safe native redirection.' }

$compose = (Resolve-Path (Join-Path $PSScriptRoot '..\deploy\compose.yaml')).Path
$fixtureSource = Get-Content -Raw (Join-Path $PSScriptRoot 'verify-round08-fixture.mjs')
$fixturePath = (Resolve-Path (Join-Path $PSScriptRoot 'verify-round08-fixture.mjs')).Path
$runId = [Guid]::NewGuid().ToString('N')
$containerName = "api-security-restore-$runId"
$fixtureRemotePath = "/tmp/verify-round08-fixture-$runId.mjs"
$tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
$workDirectory = [System.IO.Path]::GetFullPath((Join-Path $tempRoot "api-security-backup-$runId"))
$dumpPath = Join-Path $workDirectory 'gateway.dump'
$tamperedPath = Join-Path $workDirectory 'gateway-tampered.dump'
$fixture = $null
$containerStarted = $false

if (-not $workDirectory.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe temporary recovery path.' }
New-Item -ItemType Directory -Path $workDirectory | Out-Null

try {
  # Copy the module into the container instead of piping it through PowerShell.
  # Native stdin piping can truncate template literals on Windows PowerShell.
  docker compose -f $compose cp $fixturePath "api:$fixtureRemotePath" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to copy recovery fixture into api container.' }
  $fixture = docker compose -f $compose exec -T -e ROUND08_LOCAL_RECOVERY=1 api node $fixtureRemotePath start |
    ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($fixture.project_id)) { throw 'Unable to create recovery fixture.' }

  docker compose -f $compose exec -T postgres pg_dump -U gateway -d gateway -Fc --no-owner --no-privileges > $dumpPath
  if ($LASTEXITCODE -ne 0 -or (Get-Item $dumpPath).Length -lt 1024) { throw 'Logical backup failed or is unexpectedly small.' }
  $originalHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $dumpPath).Hash.ToLowerInvariant()

  Copy-Item -LiteralPath $dumpPath -Destination $tamperedPath
  $stream = [System.IO.File]::Open($tamperedPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite)
  try {
    $position = [Math]::Floor($stream.Length / 2)
    $stream.Position = $position
    $value = $stream.ReadByte()
    $stream.Position = $position
    $stream.WriteByte($value -bxor 1)
  } finally { $stream.Dispose() }
  $tamperedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $tamperedPath).Hash.ToLowerInvariant()
  if ($tamperedHash -eq $originalHash) { throw 'Tampered backup was not detected by checksum.' }

  $primarySystemId = (docker compose -f $compose exec -T postgres psql -U gateway -d gateway -At -c 'SELECT system_identifier FROM pg_control_system();').Trim()
  docker run -d --rm --name $containerName --network none -e POSTGRES_USER=gateway -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18.1-alpine | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to start isolated restore database.' }
  $containerStarted = $true
  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    docker exec $containerName pg_isready -U gateway -d postgres *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) { throw 'Isolated restore database did not become ready.' }

  docker cp $dumpPath "${containerName}:/tmp/gateway.dump" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to copy backup to isolated database.' }
  docker exec $containerName createdb -U gateway restored
  if ($LASTEXITCODE -ne 0) { throw 'Unable to create isolated restore target.' }
  docker exec $containerName pg_restore -U gateway -d restored --exit-on-error /tmp/gateway.dump
  if ($LASTEXITCODE -ne 0) { throw 'Isolated restore failed.' }

  $restoredSystemId = (docker exec $containerName psql -U gateway -d restored -At -c 'SELECT system_identifier FROM pg_control_system();').Trim()
  if ($restoredSystemId -eq $primarySystemId) { throw 'Restore target is not an independent PostgreSQL cluster.' }
  $query = "SELECT (SELECT count(*) FROM projects WHERE id='$($fixture.project_id)'),(SELECT count(*) FROM project_tokens WHERE project_id='$($fixture.project_id)' AND status='DISABLED' AND revoked_at IS NOT NULL),(SELECT count(*) FROM policy_versions WHERE project_id='$($fixture.project_id)'),(SELECT count(*) FROM gateway_requests WHERE project_id='$($fixture.project_id)'),(SELECT count(*) FROM automation_tasks WHERE project_id='$($fixture.project_id)'),(SELECT count(*) FROM audit_events WHERE project_id='$($fixture.project_id)'),verify_audit_chain('$($fixture.project_id)'::uuid),(SELECT encode(last_hash,'hex') FROM audit_chain_heads WHERE scope_key='$($fixture.project_id)');"
  $restored = (docker exec $containerName psql -U gateway -d restored -At -F '|' -c $query).Trim().Split('|')
  if ($LASTEXITCODE -ne 0 -or $restored.Count -ne 8) { throw 'Unable to verify restored state.' }
  $expected = $fixture.snapshot
  $actualCounts = $restored[0..5] | ForEach-Object { [int]$_ }
  $expectedCounts = @($expected.projects, $expected.revoked_tokens, $expected.policies, $expected.requests, $expected.tasks, $expected.audits) | ForEach-Object { [int]$_ }
  if (($actualCounts -join ',') -ne ($expectedCounts -join ',')) { throw "Restored counts differ: $($actualCounts -join ',')" }
  if ($restored[6] -ne 't' -or $restored[7] -ne $expected.head_hash) { throw 'Restored audit chain differs from backup snapshot.' }

  [ordered]@{
    backup_sha256 = $originalHash
    tampered_copy_rejected = $true
    isolated_cluster = $true
    restored_counts = $actualCounts
    revoked_token_preserved = $true
    audit_chain_valid = $true
    audit_head_matches = $true
    primary_restore_not_used = $true
    passed = $true
  } | ConvertTo-Json -Compress
} finally {
  if ($fixture -and $fixture.project_id) {
    $cleanup = docker compose -f $compose exec -T -e ROUND08_LOCAL_RECOVERY=1 api node $fixtureRemotePath finish $fixture.project_id |
      ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $cleanup.fixture_disabled -ne $true) { Write-Error 'Recovery fixture cleanup failed.' }
  }
  docker compose -f $compose exec -T api rm -f $fixtureRemotePath *> $null
  if ($containerStarted -and $containerName.StartsWith('api-security-restore-')) {
    docker rm -f $containerName *> $null
  }
  $resolvedWork = [System.IO.Path]::GetFullPath($workDirectory)
  if ($resolvedWork.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase) -and (Split-Path $resolvedWork -Leaf).StartsWith('api-security-backup-')) {
    Remove-Item -LiteralPath $resolvedWork -Recurse -Force
  }
}
