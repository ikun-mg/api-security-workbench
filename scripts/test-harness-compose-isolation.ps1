$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$composePath = Join-Path $repoRoot 'deploy/compose.yaml'
$raw = & docker compose -f $composePath --profile multi-instance --profile multi-worker config --format json 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw 'Unable to parse the repository Compose configuration.' }
$config = $raw | ConvertFrom-Json

if ($config.networks.authority.internal -ne $true) { throw 'authority must be an internal network.' }
if ($config.networks.edge.internal -ne $true) { throw 'Backend edge must be an internal network.' }
if ($config.networks.ingress.internal -eq $true) { throw 'Published ingress cannot be an internal network.' }

$expectedNetworks = @{
  postgres = @('authority')
  harness = @('edge')
  web = @('edge', 'ingress')
  api = @('authority', 'edge')
  'api-secondary' = @('authority', 'edge')
  worker = @('authority', 'edge')
  'worker-secondary' = @('authority', 'edge')
}
foreach ($serviceName in $expectedNetworks.Keys) {
  $service = $config.services.$serviceName
  if ($null -eq $service) { throw "Required service missing from Compose configuration: $serviceName" }
  $actual = @($service.networks.PSObject.Properties.Name | Sort-Object)
  $expected = @($expectedNetworks[$serviceName] | Sort-Object)
  if (($actual -join ',') -ne ($expected -join ',')) {
    throw "Compose network membership mismatch for service: $serviceName"
  }
}

$expectedPorts = @{
  api = @()
  'api-secondary' = @()
  web = @('127.0.0.1:3000', '127.0.0.1:3001', '127.0.0.1:8080')
}
foreach ($serviceName in $expectedNetworks.Keys) {
  $service = $config.services.$serviceName
  $ports = @()
  if ($null -ne $service.ports) { $ports = @($service.ports) }
  $actualPorts = @($ports | ForEach-Object { "$($_.host_ip):$($_.published)" } | Sort-Object)
  $expected = @($expectedPorts[$serviceName] | Sort-Object)
  if (($actualPorts -join ',') -ne ($expected -join ',')) {
    throw "Published port boundary mismatch for service: $serviceName"
  }
}

$nginxPath = Join-Path $repoRoot 'apps/web/nginx.conf'
$nginx = Get-Content -LiteralPath $nginxPath -Raw
foreach ($required in @('listen 3000;', 'listen 3001;', 'listen 8080;', 'proxy_pass http://api:3000;', 'set $secondary_api api-secondary;')) {
  if (-not $nginx.Contains($required)) { throw 'Nginx must proxy all published API/Web host ports through the ingress service.' }
}

Write-Output 'compose_backend_edge_internal=true ingress_network_separate=true api_ports_proxied_by_web=true host_ports_loopback_only=true services=7'
