param(
  [string]$PrimaryUrl = 'http://127.0.0.1:3000/api/v1',
  [string]$SecondaryUrl = 'http://127.0.0.1:3001/api/v1'
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($env:ROUND03_ADMIN_SESSION)) {
  throw 'Set ROUND03_ADMIN_SESSION to a recently reauthenticated system administrator session.'
}

function Invoke-Json {
  param(
    [string]$Method,
    [string]$Uri,
    [hashtable]$Headers = @{},
    [object]$Body
  )
  $arguments = @{
    Method = $Method
    Uri = $Uri
    Headers = $Headers
  }
  if ($null -ne $Body) {
    $arguments.ContentType = 'application/json'
    $arguments.Body = $Body | ConvertTo-Json
  }
  Invoke-RestMethod @arguments
}

function Assert-Equal {
  param([object]$Actual, [object]$Expected, [string]$Label)
  if ($Actual -ne $Expected) {
    throw "$Label expected '$Expected' but received '$Actual'."
  }
}

$adminHeaders = @{ Authorization = "Bearer $($env:ROUND03_ADMIN_SESSION)" }
$me = Invoke-Json -Method Get -Uri "$PrimaryUrl/auth/me" -Headers $adminHeaders
$suffix = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$temporaryPassword = "R03!$([Guid]::NewGuid().ToString('N'))aA1"

$owner = Invoke-Json -Method Post -Uri "$PrimaryUrl/users" -Headers $adminHeaders -Body @{
  email = "owner-$suffix@example.test"
  password = $temporaryPassword
}
$auditor = Invoke-Json -Method Post -Uri "$PrimaryUrl/users" -Headers $adminHeaders -Body @{
  email = "auditor-$suffix@example.test"
  password = $temporaryPassword
}
$project = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects" -Headers $adminHeaders -Body @{
  slug = "access-$suffix"
  name = 'Round 03 automated access verification'
  owner_user_id = $me.id
}

$null = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/members" -Headers $adminHeaders -Body @{
  user_id = $owner.id
  role = 'PROJECT_MEMBER'
}
$null = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/members" -Headers $adminHeaders -Body @{
  user_id = $auditor.id
  role = 'AUDITOR'
}

$ownerLogin = Invoke-Json -Method Post -Uri "$PrimaryUrl/auth/login" -Body @{
  email = $owner.email
  password = $temporaryPassword
}
$auditorLogin = Invoke-Json -Method Post -Uri "$PrimaryUrl/auth/login" -Body @{
  email = $auditor.email
  password = $temporaryPassword
}
$ownerHeaders = @{ Authorization = "Bearer $($ownerLogin.token)" }
$auditorHeaders = @{ Authorization = "Bearer $($auditorLogin.token)" }

$ownerProjects = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects" -Headers $ownerHeaders)
if ($ownerProjects.id -notcontains $project.id) { throw 'Project member cannot list the assigned project.' }

$memberAudit = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/audit-events" -Headers $ownerHeaders
Assert-Equal -Actual ([int]$memberAudit.StatusCode) -Expected 404 -Label 'Project member audit access'
$deniedRequestId = $memberAudit.Headers['x-request-id'] | Select-Object -First 1

$auditorAudit = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/audit-events" -Headers $auditorHeaders)
if ($auditorAudit.request_id -notcontains $deniedRequestId) { throw 'Auditor cannot locate the denied access event.' }

$transfer = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/owner-transfer" -Headers $adminHeaders -Body @{
  new_owner_user_id = $owner.id
}
Assert-Equal -Actual $transfer.role -Expected 'PROJECT_OWNER' -Label 'Transferred membership role'
$members = Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/members" -Headers $adminHeaders
$ownerCount = @($members | ForEach-Object { if ($_.role -eq 'PROJECT_OWNER') { $_ } }).Count
Assert-Equal -Actual $ownerCount -Expected 1 -Label 'Project owner count'

$issued = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/tokens" -Headers $adminHeaders -Body @{
  name = 'project-disable-check'
  expires_at = [DateTimeOffset]::UtcNow.AddDays(1).ToString('o')
}
$listedTokens = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/tokens" -Headers $auditorHeaders)
if ($listedTokens.id -notcontains $issued.id) { throw 'Auditor cannot locate the project token status.' }
if (@($listedTokens | Where-Object { $_.PSObject.Properties.Name -contains 'token' }).Count -ne 0) {
  throw 'Project token listing exposed a plaintext token field.'
}

$null = Invoke-Json -Method Put -Uri "$PrimaryUrl/projects/$($project.id)/tokens/$($issued.id)/status" -Headers $adminHeaders -Body @{ status = 'DISABLED' }
$projectTokenHeaders = @{ Authorization = "Bearer $($issued.token)" }
$disabledTokenPrimary = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/project-token/status" -Headers $projectTokenHeaders
$disabledTokenSecondary = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$SecondaryUrl/project-token/status" -Headers $projectTokenHeaders
Assert-Equal -Actual ([int]$disabledTokenPrimary.StatusCode) -Expected 401 -Label 'Primary disabled token status'
Assert-Equal -Actual ([int]$disabledTokenSecondary.StatusCode) -Expected 401 -Label 'Secondary disabled token status'

$null = Invoke-Json -Method Put -Uri "$PrimaryUrl/projects/$($project.id)/tokens/$($issued.id)/status" -Headers $adminHeaders -Body @{ status = 'ACTIVE' }
$enabledTokenPrimary = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/project-token/status" -Headers $projectTokenHeaders
$enabledTokenSecondary = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$SecondaryUrl/project-token/status" -Headers $projectTokenHeaders
Assert-Equal -Actual ([int]$enabledTokenPrimary.StatusCode) -Expected 200 -Label 'Primary re-enabled token status'
Assert-Equal -Actual ([int]$enabledTokenSecondary.StatusCode) -Expected 200 -Label 'Secondary re-enabled token status'

$replacement = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/tokens/$($issued.id)/rotate" -Headers $adminHeaders -Body @{
  name = 'rotated-project-disable-check'
  expires_at = [DateTimeOffset]::UtcNow.AddDays(1).ToString('o')
}
$oldAfterRotation = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/project-token/status" -Headers $projectTokenHeaders
Assert-Equal -Actual ([int]$oldAfterRotation.StatusCode) -Expected 401 -Label 'Replaced token status'
$replacementHeaders = @{ Authorization = "Bearer $($replacement.token)" }
$newAfterRotation = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$SecondaryUrl/project-token/status" -Headers $replacementHeaders
Assert-Equal -Actual ([int]$newAfterRotation.StatusCode) -Expected 200 -Label 'Replacement token status'

$removed = Invoke-Json -Method Delete -Uri "$PrimaryUrl/projects/$($project.id)/members/$($auditor.id)" -Headers $adminHeaders
Assert-Equal -Actual $removed.removed -Expected $true -Label 'Auditor removal'
$null = Invoke-Json -Method Put -Uri "$PrimaryUrl/users/$($auditor.id)/status" -Headers $adminHeaders -Body @{ status = 'DISABLED' }
$disabledUserSession = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/auth/me" -Headers $auditorHeaders
Assert-Equal -Actual ([int]$disabledUserSession.StatusCode) -Expected 401 -Label 'Disabled user existing session'
$selfDisable = Invoke-WebRequest -SkipHttpErrorCheck -Method Put -Uri "$PrimaryUrl/users/$($me.id)/status" -Headers $adminHeaders -ContentType 'application/json' -Body (@{ status = 'DISABLED' } | ConvertTo-Json)
Assert-Equal -Actual ([int]$selfDisable.StatusCode) -Expected 403 -Label 'Administrator self-disable'

$disabled = Invoke-Json -Method Put -Uri "$PrimaryUrl/projects/$($project.id)/status" -Headers $adminHeaders -Body @{
  status = 'DISABLED'
}
Assert-Equal -Actual $disabled.status -Expected 'DISABLED' -Label 'Project status'

$primaryAfterDisable = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/project-token/status" -Headers $replacementHeaders
$secondaryAfterDisable = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$SecondaryUrl/project-token/status" -Headers $replacementHeaders
Assert-Equal -Actual ([int]$primaryAfterDisable.StatusCode) -Expected 401 -Label 'Primary token status after project disable'
Assert-Equal -Actual ([int]$secondaryAfterDisable.StatusCode) -Expected 401 -Label 'Secondary token status after project disable'

$badUuid = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/projects/not-a-uuid" -Headers $adminHeaders
Assert-Equal -Actual ([int]$badUuid.StatusCode) -Expected 400 -Label 'Malformed project UUID'

[ordered]@{
  project_member_list = 'passed'
  member_audit_denied = 'passed'
  auditor_read_and_denied_event = 'passed'
  owner_transfer_single_owner = 'passed'
  member_removal = 'passed'
  token_list_masked = 'passed'
  token_disable_enable_two_instances = 'passed'
  token_rotation = 'passed'
  user_disable_revokes_session = 'passed'
  admin_self_disable_denied = 'passed'
  project_disable_two_instances = 'passed'
  malformed_uuid_rejected = 'passed'
} | ConvertTo-Json -Compress
