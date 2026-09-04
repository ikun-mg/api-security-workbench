$ErrorActionPreference = 'Stop'

npm run typecheck
npm test
npm run build
git diff --check

Write-Output 'verification completed'
