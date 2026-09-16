$ErrorActionPreference = 'Stop'

function Invoke-Step([string]$Name, [scriptblock]$Action) {
  Write-Output "VERIFY_STEP_START $Name"
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "Repository verification failed: $Name ($LASTEXITCODE)" }
  Write-Output "VERIFY_STEP_PASS $Name"
}

Invoke-Step 'typecheck' { npm run typecheck }
Invoke-Step 'test' { npm test }
Invoke-Step 'build' { npm run build }
Invoke-Step 'diff-check' { git diff --check }

Write-Output 'verification completed'
