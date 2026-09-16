$ErrorActionPreference = 'Stop'

$patterns = @(
  'sk-[A-Za-z0-9_-]{20,}',
  '-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----',
  'AKIA[0-9A-Z]{16}'
)

$findings = foreach ($pattern in $patterns) {
  $matches = & rg -n --pcre2 --glob '!scripts/secret-scan.ps1' -- $pattern .
  if ($LASTEXITCODE -eq 0) { $matches }
  elseif ($LASTEXITCODE -ne 1) { throw "secret scan failed with exit code $LASTEXITCODE" }
}

if ($findings) {
  $findings | ForEach-Object { Write-Error $_ }
  exit 1
}

Write-Output 'no common secret patterns found in repository files'
exit 0
