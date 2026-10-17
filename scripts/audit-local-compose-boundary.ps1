$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$composePath = Join-Path $repoRoot 'deploy/compose.yaml'
$webPath = Join-Path $repoRoot 'apps/web/nginx.conf'
$evidenceDirectory = Join-Path $repoRoot 'docs/evidence/runtime'
$evidenceName = "compose-boundary-audit-$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')).json"
$evidencePath = Join-Path $evidenceDirectory $evidenceName
$projectName = 'api-security-control'
$profileArgs = @('--profile', 'multi-instance', '--profile', 'multi-worker')

function Invoke-DockerText([string[]] $Arguments) {
  $output = & docker @Arguments 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { throw "Docker read-only inspection failed with exit code $LASTEXITCODE." }
  return $output
}

function Get-Hash([string] $Path) {
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

Push-Location $repoRoot
try {
  $configText = Invoke-DockerText (@('compose') + $profileArgs + @('-f', $composePath, 'config', '--format', 'json'))
  $config = $configText | ConvertFrom-Json
  $failures = [System.Collections.Generic.List[string]]::new()
  $expectedHostPorts = @{
    api = @()
    'api-secondary' = @()
    web = @('127.0.0.1:3000->3000/tcp', '127.0.0.1:3001->3001/tcp', '127.0.0.1:8080->8080/tcp')
  }
  $expectedNetworks = @{
    postgres = @('authority')
    harness = @('edge')
    web = @('edge', 'ingress')
    api = @('authority', 'edge')
    'api-secondary' = @('authority', 'edge')
    worker = @('authority', 'edge')
    'worker-secondary' = @('authority', 'edge')
  }

  if ($config.networks.authority.internal -ne $true) { $failures.Add('Compose authority network is not internal.') }
  $edgeInternal = $config.networks.edge.internal -eq $true
  if (-not $edgeInternal) { $failures.Add('Compose backend edge network is not internal for the Harness-only stack.') }
  if ($config.networks.ingress.internal -eq $true) { $failures.Add('Compose ingress network must permit loopback-published ports.') }

  foreach ($serviceName in $expectedNetworks.Keys) {
    $service = $config.services.$serviceName
    if ($null -eq $service) { $failures.Add("Compose service missing: $serviceName"); continue }
    $configuredNetworks = @($service.networks.PSObject.Properties.Name | Sort-Object)
    $requiredNetworks = @($expectedNetworks[$serviceName] | Sort-Object)
    if (($configuredNetworks -join ',') -ne ($requiredNetworks -join ',')) {
      $failures.Add("Compose network membership mismatch: $serviceName")
    }
    $expected = @($expectedHostPorts[$serviceName])
    $actual = @()
    if ($null -ne $service.ports) {
      $actual = @($service.ports | ForEach-Object {
        if ($null -ne $_.host_ip) { "$($_.host_ip):$($_.published)->$($_.target)/$($_.protocol)" }
        else { "0.0.0.0:$($_.published)->$($_.target)/$($_.protocol)" }
      } | Sort-Object)
    }
    if (($actual -join ',') -ne (@($expected | Sort-Object) -join ',')) {
      $failures.Add("Compose published-port mismatch: $serviceName")
    }
  }

  $containerNames = (Invoke-DockerText @('ps', '--filter', "label=com.docker.compose.project=$projectName", '--format', '{{.Names}}')) -split "`r?`n" |
    Where-Object { $_.Trim() } | Sort-Object
  $expectedServices = @('api', 'api-secondary', 'harness', 'postgres', 'web', 'worker', 'worker-secondary') | Sort-Object
  $inspectObjects = @()
  if ($containerNames.Count -gt 0) {
    $inspectText = Invoke-DockerText (@('inspect') + $containerNames)
    $inspectObjects = @($inspectText | ConvertFrom-Json)
  }
  $runtimeServices = @($inspectObjects | ForEach-Object { $_.Config.Labels.'com.docker.compose.service' } | Sort-Object)
  if (($runtimeServices -join ',') -ne ($expectedServices -join ',')) {
    $failures.Add('Running Compose service set does not match the expected local multi-instance stack.')
  }

  $runtime = @()
  foreach ($container in $inspectObjects) {
    $serviceName = $container.Config.Labels.'com.docker.compose.service'
    $actualNetworks = @($container.NetworkSettings.Networks.PSObject.Properties.Name | Sort-Object)
    $expectedNames = @($expectedNetworks[$serviceName] | ForEach-Object { $config.networks.$_.name } | Sort-Object)
    if (($actualNetworks -join ',') -ne ($expectedNames -join ',')) {
      $failures.Add("Runtime network membership mismatch: $serviceName")
    }

    $bindings = @()
    foreach ($port in $container.HostConfig.PortBindings.PSObject.Properties) {
      foreach ($binding in @($port.Value)) {
        if ($null -ne $binding -and $binding.HostPort) {
          $hostIp = if ($binding.HostIp) { $binding.HostIp } else { '0.0.0.0' }
          $bindings += "$hostIp`:$($binding.HostPort)->$($port.Name)"
        }
      }
    }
    $bindings = @($bindings | Sort-Object)
    $expectedRuntimeBindings = @($expectedHostPorts[$serviceName] | Sort-Object)
    if (($bindings -join ',') -ne ($expectedRuntimeBindings -join ',')) {
      $failures.Add("Unexpected host port publication: $serviceName")
    }
    $runtime += [ordered]@{ service = $serviceName; networks = $actualNetworks; host_bindings = $bindings }
  }

  $networkNames = @($config.networks.authority.name, $config.networks.edge.name, $config.networks.ingress.name)
  $networkInspectText = Invoke-DockerText (@('network', 'inspect') + $networkNames)
  $networkObjects = @($networkInspectText | ConvertFrom-Json)
  $networkSummary = @($networkObjects | ForEach-Object {
    [ordered]@{ name = $_.Name; internal = [bool]$_.Internal; driver = $_.Driver }
  } | Sort-Object name)
  $authorityActual = $networkSummary | Where-Object name -eq $config.networks.authority.name
  $edgeActual = $networkSummary | Where-Object name -eq $config.networks.edge.name
  $ingressActual = $networkSummary | Where-Object name -eq $config.networks.ingress.name
  if ($null -eq $authorityActual -or $authorityActual.internal -ne $true) { $failures.Add('Runtime authority network is not internal.') }
  if ($null -eq $edgeActual -or -not $edgeActual.internal) { $failures.Add('Runtime backend edge network is missing or not internal.') }
  if ($null -eq $ingressActual -or $ingressActual.internal) { $failures.Add('Runtime ingress network is missing or unexpectedly internal.') }
  $findings = @()
  if ($null -ne $ingressActual -and -not $ingressActual.internal) {
    $findings += 'Ingress-facing web has a non-internal network path; its egress is not blocked by Docker network isolation.'
  }

  $record = [ordered]@{
    evidence_id = 'LOCAL-COMPOSE-BOUNDARY-RUNTIME-AUDIT'
    classification = 'REAL_LOCAL_RUNTIME_AND_CONFIG'
    observed_at_utc = [DateTime]::UtcNow.ToString('o')
    compose_project = $projectName
    repository_head = (& git rev-parse HEAD).Trim()
    hashes = [ordered]@{ compose_sha256 = Get-Hash $composePath; nginx_sha256 = Get-Hash $webPath;
      audit_script_sha256 = Get-Hash $PSCommandPath }
    checks = [ordered]@{
      compose_loopback_bindings_only = ($failures -notcontains 'Compose published-port mismatch: api' -and
        $failures -notcontains 'Compose published-port mismatch: api-secondary' -and
        $failures -notcontains 'Compose published-port mismatch: web')
      compose_postgres_harness_worker_unpublished = ($failures -notcontains 'Compose published-port mismatch: postgres' -and
        $failures -notcontains 'Compose published-port mismatch: harness' -and
        $failures -notcontains 'Compose published-port mismatch: worker' -and
        $failures -notcontains 'Compose published-port mismatch: worker-secondary')
      compose_authority_internal = ($config.networks.authority.internal -eq $true)
      compose_backend_edge_internal = ($edgeInternal)
      compose_ingress_separate = ($null -ne $config.networks.ingress)
      runtime_service_set_complete = (($runtimeServices -join ',') -eq ($expectedServices -join ','))
      runtime_authority_internal = ($null -ne $authorityActual -and $authorityActual.internal -eq $true)
      runtime_backend_edge_internal = ($null -ne $edgeActual -and $edgeActual.internal)
      runtime_ingress_present = ($null -ne $ingressActual -and -not $ingressActual.internal)
    }
    networks = $networkSummary
    runtime_services = @($runtime | Sort-Object service)
    findings = $findings
    failures = @($failures)
    limits = @('Single local Docker host only; no physical nodes, production firewall, TLS boundary, cluster failover, or external-network test.')
  }

  $directory = Split-Path -Parent $evidencePath
  if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
  $record | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $evidencePath -Encoding utf8
  $relativeEvidencePath = [System.IO.Path]::GetRelativePath($repoRoot, $evidencePath).Replace('\', '/')
  Write-Output "services=$($runtime.Count) networks=$($networkSummary.Count) edge_internal=$($edgeActual.internal) failures=$($failures.Count) evidence=$relativeEvidencePath"
  if ($failures.Count -gt 0) { exit 1 }
} finally { Pop-Location }
