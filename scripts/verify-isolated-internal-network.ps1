$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runId = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$edgeName = "codex-r59-edge-$runId"
$ingressName = "codex-r59-ingress-$runId"
$apiName = "codex-r59-api-$runId"
$secondaryName = "codex-r59-api-secondary-$runId"
$webName = "codex-r59-web-$runId"
$webImage = "codex-r59-web-probe:$runId"
$nodeImage = 'node:24.13.0-bookworm-slim'
$networkLabel = 'codex.r59.network-test=true'
$containerLabel = 'codex.r59.network-test=true'
$edgeCreated = $false
$ingressCreated = $false
$apiId = $null
$secondaryId = $null
$webId = $null
$webImageId = $null
$stage = 'preflight'

function Invoke-DockerText([string[]]$Arguments) {
  $output = & docker @Arguments 2>&1 | Out-String
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) { throw "Docker '$($Arguments[0])' command failed with exit code $exitCode." }
  return $output.Trim()
}

function Assert-OwnedContainer([string]$Id) {
  if (-not $Id) { return $false }
  $item = @((Invoke-DockerText @('inspect', $Id)) | ConvertFrom-Json)[0]
  return $item.Config.Labels.'codex.r59.network-test' -eq 'true'
}

function Assert-OwnedNetwork([string]$Name) {
  if (-not $Name) { return $false }
  $item = @((Invoke-DockerText @('network', 'inspect', $Name)) | ConvertFrom-Json)[0]
  return $item.Labels.'codex.r59.network-test' -eq 'true'
}

function Get-HostPort([string]$Id, [string]$PrivatePort) {
  $item = @((Invoke-DockerText @('inspect', $Id)) | ConvertFrom-Json)[0]
  $binding = @($item.NetworkSettings.Ports.$PrivatePort)
  if ($binding.Count -ne 1 -or $binding[0].HostIp -ne '127.0.0.1') {
    throw "Expected one loopback-only published port for $PrivatePort."
  }
  return [int]$binding[0].HostPort
}

function Wait-Web([string]$Uri) {
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds(45)
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    try {
      $response = Invoke-WebRequest -SkipHttpErrorCheck -TimeoutSec 2 -Uri $Uri
      if ([int]$response.StatusCode -eq 200) { return }
    } catch { }
    Start-Sleep -Milliseconds 500
  }
  throw 'Disposable Nginx ingress readiness deadline exceeded.'
}

try {
  $stage = 'verify-local-base-images'
  [void](Invoke-DockerText @('image', 'inspect', $nodeImage))
  $stage = 'build-unique-web-image'
  [void](Invoke-DockerText @('build', '--pull=false', '--tag', $webImage, '--file',
    (Join-Path $repoRoot 'apps/web/Dockerfile'), $repoRoot))
  $webImageId = (Invoke-DockerText @('image', 'inspect', '--format', '{{.Id}}', $webImage)).Trim()

  $stage = 'create-isolated-networks'
  [void](Invoke-DockerText @('network', 'create', '--internal', '--label', $networkLabel, $edgeName))
  $edgeCreated = $true
  [void](Invoke-DockerText @('network', 'create', '--label', $networkLabel, $ingressName))
  $ingressCreated = $true
  $edge = @((Invoke-DockerText @('network', 'inspect', $edgeName)) | ConvertFrom-Json)[0]
  $ingress = @((Invoke-DockerText @('network', 'inspect', $ingressName)) | ConvertFrom-Json)[0]
  if (-not $edge.Internal -or $ingress.Internal) { throw 'Disposable network internal flags do not match the split-network design.' }

  $apiScript = "const http=require('node:http');http.createServer((req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({service:process.env.PROBE_SERVICE,path:req.url}))}).listen(3000,'0.0.0.0')"
  $stage = 'start-internal-api-probes'
  $apiId = (Invoke-DockerText @('run', '--pull=never', '-d', '--name', $apiName, '--label', $containerLabel,
    '--network', $edgeName, '--network-alias', 'api', '--env', 'PROBE_SERVICE=primary', $nodeImage, 'node', '-e', $apiScript)).Trim()
  $secondaryId = (Invoke-DockerText @('run', '--pull=never', '-d', '--name', $secondaryName, '--label', $containerLabel,
    '--network', $edgeName, '--network-alias', 'api-secondary', '--env', 'PROBE_SERVICE=secondary', $nodeImage, 'node', '-e', $apiScript)).Trim()
  if (-not (Assert-OwnedContainer $apiId) -or -not (Assert-OwnedContainer $secondaryId)) { throw 'Internal API probe ownership check failed.' }

  $stage = 'create-web-ingress'
  $webId = (Invoke-DockerText @('create', '--name', $webName, '--label', $containerLabel,
    '--network', $ingressName, '--publish', '127.0.0.1::3000', '--publish', '127.0.0.1::3001',
    '--publish', '127.0.0.1::8080', $webImage)).Trim()
  if (-not (Assert-OwnedContainer $webId)) { throw 'Web ingress ownership check failed.' }
  [void](Invoke-DockerText @('network', 'connect', $edgeName, $webId))
  [void](Invoke-DockerText @('start', $webId))
  [void](Invoke-DockerText @('exec', $webId, 'nginx', '-t'))

  $stage = 'verify-backend-isolation'
  $routeProbe = "const fs=require('node:fs');const lines=fs.readFileSync('/proc/net/route','utf8').trim().split('\\n').slice(1);if(lines.some(x=>x.trim().split(/\\s+/)[1]==='00000000'))process.exit(1);console.log('default-route-absent')"
  $routeResult = Invoke-DockerText @('exec', $apiId, 'node', '-e', $routeProbe)
  if ($routeResult -ne 'default-route-absent') { throw 'Internal API probe unexpectedly has an external default route.' }

  $apiPort = Get-HostPort $webId '3000/tcp'
  $secondaryPort = Get-HostPort $webId '3001/tcp'
  $webPort = Get-HostPort $webId '8080/tcp'
  $stage = 'verify-proxied-api-ports'
  Wait-Web "http://127.0.0.1:$webPort/"
  $primaryResponse = Invoke-RestMethod -TimeoutSec 5 -Uri "http://127.0.0.1:$apiPort/api/v1/health/ready"
  $secondaryResponse = Invoke-RestMethod -TimeoutSec 5 -Uri "http://127.0.0.1:$secondaryPort/api/v1/health/ready"
  if ($primaryResponse.service -ne 'primary' -or $primaryResponse.path -ne '/api/v1/health/ready') {
    throw 'Host API port 3000 did not proxy to the primary backend.'
  }
  if ($secondaryResponse.service -ne 'secondary' -or $secondaryResponse.path -ne '/api/v1/health/ready') {
    throw 'Host API port 3001 did not proxy to the secondary backend.'
  }
  $webResponse = Invoke-WebRequest -TimeoutSec 5 -Uri "http://127.0.0.1:$webPort/"
  if ([int]$webResponse.StatusCode -ne 200 -or $webResponse.Content -notmatch '<html') {
    throw 'Host Web port 8080 did not serve the built dashboard shell.'
  }

  [ordered]@{
    backend_edge_internal = $edge.Internal
    backend_default_route_present = $false
    ingress_network_internal = $ingress.Internal
    primary_api_proxy = $true
    secondary_api_proxy = $true
    web_shell = $true
    host_ports_loopback_only = $true
    real_upstream_contacted = $false
    main_compose_touched = $false
    named_data_volume_created = $false
    web_image_id = $webImageId
  } | ConvertTo-Json -Compress
} catch {
  throw "Isolated network verification failed at '$stage': $($_.Exception.Message)"
} finally {
  foreach ($id in @($webId, $secondaryId, $apiId)) {
    if ($id -and (Assert-OwnedContainer $id)) { [void](Invoke-DockerText @('rm', '-f', $id)) }
  }
  if ($edgeCreated -and (Assert-OwnedNetwork $edgeName)) { [void](Invoke-DockerText @('network', 'rm', $edgeName)) }
  if ($ingressCreated -and (Assert-OwnedNetwork $ingressName)) { [void](Invoke-DockerText @('network', 'rm', $ingressName)) }
  if ($webImageId) {
    $imageInfo = @((Invoke-DockerText @('image', 'inspect', $webImageId)) | ConvertFrom-Json)[0]
    if (@($imageInfo.RepoTags) -contains $webImage) { [void](Invoke-DockerText @('image', 'rm', $webImageId)) }
  }
}
