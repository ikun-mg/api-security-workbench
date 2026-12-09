param(
  [switch]$AllowDirty,
  [switch]$VerifySoftware,
  [switch]$SkipRuntime
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$compose = Join-Path $repo 'deploy\compose.yaml'

function Assert-True([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw $Message }
}

function Invoke-Native([scriptblock]$Action, [string]$Message) {
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Message (exit $LASTEXITCODE)" }
}

function Wait-HttpReady([string]$Uri, [int]$TimeoutSeconds = 60) {
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds($TimeoutSeconds)
  $lastFailure = 'not attempted'
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    try {
      $response = Invoke-WebRequest -SkipHttpErrorCheck -TimeoutSec 2 -Uri $Uri
      if ([int]$response.StatusCode -eq 200) { return }
      $lastFailure = "HTTP $([int]$response.StatusCode)"
    } catch { $lastFailure = $_.Exception.Message }
    Start-Sleep -Milliseconds 500
  }
  throw "Readiness deadline exceeded for $Uri ($lastFailure)"
}

function Wait-HarnessReady([int]$TimeoutSeconds = 60) {
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds($TimeoutSeconds)
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    docker compose -f $compose exec -T harness node -e "fetch('http://127.0.0.1:4100/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if ($LASTEXITCODE -eq 0) { return }
    Start-Sleep -Milliseconds 500
  }
  throw 'Readiness deadline exceeded for internal Harness endpoint'
}

Push-Location $repo
try {
  $requiredFiles = @(
    'README.md',
    'AGENTS.md',
    'package.json',
    'package-lock.json',
    '.env.example',
    'deploy/compose.yaml',
    'docs/项目基调与工程基线.md',
    'docs/需求规格说明书.md',
    'docs/架构设计文档.md',
    'docs/功能模块说明.md',
    'docs/数据模型设计.md',
    'docs/接口设计文档.md',
    'docs/测试方案与测试用例.md',
    'docs/安全设计与验证.md',
    'docs/工程化自检与评分依据.md',
    'docs/需求追踪矩阵.md',
    'docs/负向场景验证矩阵.md',
    'docs/备份恢复与独立复现.md',
    'docs/本地完成审计与外部门禁清单.md',
    'docs/UML图索引与一致性说明.md',
    'docs/UML-固定规则判定活动图.md',
    '对抗材料/README.md',
    'docs/workflow/README.md',
    'docs/workflow/阶段验收与独立交接.md',
    'scripts/acceptance-local.ps1',
    'scripts/verify-negative-scenarios.ps1',
    'scripts/verify-round08-recovery.ps1',
    'scripts/secret-scan.ps1'
    'scripts/check-requirement-traceability.mjs'
  )
  $missingFiles = @($requiredFiles | Where-Object { -not (Test-Path -LiteralPath (Join-Path $repo $_) -PathType Leaf) })
  Assert-True ($missingFiles.Count -eq 0) "Required handoff files missing: $($missingFiles -join ', ')"

  $branch = (& git branch --show-current).Trim()
  Assert-True ($LASTEXITCODE -eq 0) 'Cannot read Git branch'
  Assert-True ($branch -eq 'master') "Handoff branch must be master, got $branch"
  $commit = (& git rev-parse HEAD).Trim()
  Assert-True ($LASTEXITCODE -eq 0 -and $commit -match '^[0-9a-f]{40}$') 'Cannot read Git commit'
  $statusLines = @(& git status --porcelain=v1)
  Assert-True ($LASTEXITCODE -eq 0) 'Cannot read Git working tree status'
  $clean = $statusLines.Count -eq 0
  if (-not $AllowDirty) { Assert-True $clean 'Working tree is dirty; commit or remove scoped changes before handoff' }

  $nodeVersionText = (& node --version).Trim().TrimStart('v')
  Assert-True ($LASTEXITCODE -eq 0) 'Node.js is unavailable'
  $npmVersionText = (& npm --version).Trim()
  Assert-True ($LASTEXITCODE -eq 0) 'npm is unavailable'
  $nodeVersion = [version]$nodeVersionText
  $npmVersion = [version]$npmVersionText
  Assert-True ($nodeVersion -ge [version]'24.0.0') "Node.js 24.0.0 or newer is required, got $nodeVersionText"
  $packageManager = 'npm'
  if ($npmVersion -lt [version]'11.19.1') {
    $corepackNpmVersionText = (& corepack npm --version).Trim()
    Assert-True ($LASTEXITCODE -eq 0 -and $corepackNpmVersionText) "npm 11.19.1 or newer is required and Corepack could not provide the pinned version; installed npm is $npmVersionText"
    $corepackNpmVersion = [version]$corepackNpmVersionText
    Assert-True ($corepackNpmVersion -ge [version]'11.19.1') "npm 11.19.1 or newer is required, installed npm is $npmVersionText and Corepack provides $corepackNpmVersionText"
    $npmVersionText = $corepackNpmVersionText
    $packageManager = 'corepack npm'
  }

  $requirementJson = & node (Join-Path $PSScriptRoot 'check-requirement-traceability.mjs')
  Assert-True ($LASTEXITCODE -eq 0) 'Requirement definitions and traceability check failed'
  $requirementAudit = $requirementJson | ConvertFrom-Json
  Assert-True ($requirementAudit.requirement_traceability -eq 'passed') 'Requirement check did not report success'

  $dockerVersion = 'not_checked'
  if (-not $SkipRuntime) {
    Invoke-Native { docker version --format '{{.Server.Version}}' *> $null } 'Docker Engine is unavailable'
    $dockerVersion = (& docker version --format '{{.Server.Version}}').Trim()
    Assert-True ($LASTEXITCODE -eq 0 -and $dockerVersion) 'Cannot read Docker Engine version'
  }
  $composeVersion = (& docker compose version --short).Trim()
  Assert-True ($LASTEXITCODE -eq 0 -and $composeVersion) 'Docker Compose is unavailable'
  Invoke-Native { docker compose -f $compose --profile tools --profile multi-instance --profile multi-worker config --quiet } 'Compose configuration is invalid'
  $actualServices = @(& docker compose -f $compose --profile tools --profile multi-instance --profile multi-worker config --services)
  Assert-True ($LASTEXITCODE -eq 0) 'Cannot enumerate Compose services'
  $expectedServices = @('api', 'api-secondary', 'harness', 'migrate', 'postgres', 'web', 'worker', 'worker-secondary')
  $missingServices = @($expectedServices | Where-Object { $_ -notin $actualServices })
  $unexpectedServices = @($actualServices | Where-Object { $_ -notin $expectedServices })
  Assert-True ($missingServices.Count -eq 0) "Compose services missing: $($missingServices -join ', ')"
  Assert-True ($unexpectedServices.Count -eq 0) "Unexpected Compose services: $($unexpectedServices -join ', ')"

  $umlDocs = @(Get-ChildItem -LiteralPath (Join-Path $repo 'docs') -Filter 'UML-*.md' -File)
  $umlSvgs = @(Get-ChildItem -LiteralPath (Join-Path $repo 'docs\assets\uml') -Filter '*.svg' -File)
  $umlPngs = @(Get-ChildItem -LiteralPath (Join-Path $repo 'docs\assets\uml') -Filter '*.png' -File)
  $mermaidBlocks = 0
  $svgReferences = New-Object System.Collections.Generic.HashSet[string]([StringComparer]::OrdinalIgnoreCase)
  $pngReferences = New-Object System.Collections.Generic.HashSet[string]([StringComparer]::OrdinalIgnoreCase)
  foreach ($doc in $umlDocs) {
    $content = Get-Content -Raw -LiteralPath $doc.FullName
    $mermaidBlocks += ([regex]::Matches($content, '(?m)^```mermaid\s*$')).Count
    foreach ($match in [regex]::Matches($content, 'assets/uml/([^\s\)]+\.svg)')) {
      [void]$svgReferences.Add([Uri]::UnescapeDataString($match.Groups[1].Value))
    }
    foreach ($match in [regex]::Matches($content, '!\[[^\]]*\]\(assets/uml/([^\s\)]+\.png)\)')) {
      [void]$pngReferences.Add([Uri]::UnescapeDataString($match.Groups[1].Value))
    }
  }
  Assert-True ($umlDocs.Count -eq 11) "Expected 11 UML documents, got $($umlDocs.Count)"
  Assert-True ($mermaidBlocks -eq 14) "Expected 14 Mermaid blocks, got $mermaidBlocks"
  Assert-True ($umlSvgs.Count -eq $mermaidBlocks) "Expected $mermaidBlocks rendered UML SVGs, got $($umlSvgs.Count)"
  Assert-True ($umlPngs.Count -eq $mermaidBlocks) "Expected $mermaidBlocks UML PNG previews, got $($umlPngs.Count)"
  Assert-True ($svgReferences.Count -eq $mermaidBlocks) "Expected $mermaidBlocks distinct UML SVG references, got $($svgReferences.Count)"
  Assert-True ($pngReferences.Count -eq $mermaidBlocks) "Expected $mermaidBlocks distinct embedded UML PNG previews, got $($pngReferences.Count)"
  $unreferencedSvgs = @($umlSvgs.Name | Where-Object { $_ -notin $svgReferences })
  Assert-True ($unreferencedSvgs.Count -eq 0) "Unreferenced UML SVGs: $($unreferencedSvgs -join ', ')"
  $unreferencedPngs = @($umlPngs.Name | Where-Object { $_ -notin $pngReferences })
  Assert-True ($unreferencedPngs.Count -eq 0) "Unreferenced UML PNG previews: $($unreferencedPngs -join ', ')"

  $markdownFiles = @(
    Get-Item -LiteralPath (Join-Path $repo 'README.md'), (Join-Path $repo 'AGENTS.md')
    Get-ChildItem -LiteralPath (Join-Path $repo 'docs') -Filter '*.md' -File -Recurse
    Get-ChildItem -LiteralPath (Join-Path $repo '对抗材料') -Filter '*.md' -File -Recurse
  )
  $linkCount = 0
  $brokenLinks = New-Object System.Collections.Generic.List[string]
  foreach ($markdown in $markdownFiles) {
    $content = Get-Content -Raw -LiteralPath $markdown.FullName
    foreach ($match in [regex]::Matches($content, '(?<!`)!?\[[^\]]*\]\(([^\)]+)\)')) {
      $target = $match.Groups[1].Value.Trim().Trim('<', '>')
      if (-not $target -or $target.StartsWith('#') -or $target -match '^(https?|mailto|codex):') { continue }
      $target = ($target -split '#', 2)[0]
      if (-not $target) { continue }
      $target = [Uri]::UnescapeDataString($target)
      $candidate = if ([IO.Path]::IsPathRooted($target)) { $target } else { Join-Path $markdown.DirectoryName $target }
      $linkCount++
      if (-not (Test-Path -LiteralPath $candidate)) {
        $relativeMarkdown = [IO.Path]::GetRelativePath($repo, $markdown.FullName)
        $brokenLinks.Add("$relativeMarkdown -> $target")
      }
    }
  }
  Assert-True ($brokenLinks.Count -eq 0) "Broken local Markdown links: $($brokenLinks -join '; ')"

  $evidenceHashes = @{
    'docs/evidence/第11轮/raw/完整聚合验收.txt' = 'eda744d914652ca96d48dbd9eb91e50585fedbcd2ae50a38b0c8ce66ccad5f83'
    'docs/evidence/第11轮/raw/生产依赖审计.txt' = '4b02d4a3c23d969c46bd2041360f80bfcb1fe760d9db864009acdd710f9de601'
    'docs/evidence/第13轮/raw/完整负向专项验收.txt' = 'afe69b45a99916f58472df4e55aa32728f0725d2480a63bbb46a16edea7636a0'
  }
  foreach ($entry in $evidenceHashes.GetEnumerator()) {
    $path = Join-Path $repo $entry.Key
    Assert-True (Test-Path -LiteralPath $path -PathType Leaf) "Evidence file missing: $($entry.Key)"
    $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
    Assert-True ($actualHash -eq $entry.Value) "Evidence hash mismatch: $($entry.Key)"
  }

  & (Join-Path $PSScriptRoot 'secret-scan.ps1') *> $null
  Assert-True ($LASTEXITCODE -eq 0) 'Secret scan failed'

  if ($VerifySoftware) {
    Invoke-Native { corepack npm run verify } 'Software acceptance failed'
  }
  $runtimeChecked = -not $SkipRuntime
  if ($runtimeChecked) {
    Wait-HttpReady 'http://127.0.0.1:3000/api/v1/health/ready'
    Wait-HttpReady 'http://127.0.0.1:3001/api/v1/health/ready'
    Wait-HarnessReady
    Wait-HttpReady 'http://127.0.0.1:8080/'
  }

  [ordered]@{
    handoff_preflight = 'passed'
    commit = $commit
    branch = $branch
    clean = $clean
    allow_dirty = [bool]$AllowDirty
    software_acceptance_ran = [bool]$VerifySoftware
    runtime_checked = $runtimeChecked
    required_files = $requiredFiles.Count
    requirement_definitions = $requirementAudit.definitions
    requirement_counts = $requirementAudit.counts
    requirement_traced = $requirementAudit.traced_definitions
    requirement_implementation_verified = $false
    markdown_files = $markdownFiles.Count
    local_links = $linkCount
    uml_documents = $umlDocs.Count
    mermaid_blocks = $mermaidBlocks
    uml_svgs = $umlSvgs.Count
    uml_pngs = $umlPngs.Count
    evidence_hashes = $evidenceHashes.Count
    compose_services = $actualServices.Count
    node = $nodeVersionText
    npm = $npmVersionText
    package_manager = $packageManager
    docker = $dockerVersion
    compose = $composeVersion
    independent_reproduction = $false
    physical_nodes = $false
    real_upstream = $false
    human_wf09 = $false
  } | ConvertTo-Json -Compress
} finally {
  Pop-Location
}
