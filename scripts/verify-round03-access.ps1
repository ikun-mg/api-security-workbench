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

function Measure-ResultCount {
  param([object]$Value)
  if ($null -eq $Value) { return 0 }
  if ($Value -is [array]) { return $Value.Count }
  return 1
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

$isolatedProject = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects" -Headers $adminHeaders -Body @{
  slug = "isolated-$suffix"
  name = 'Round 03 cross-project modification target'
  owner_user_id = $me.id
}
$crossMember = Invoke-WebRequest -SkipHttpErrorCheck -Method Post -Uri "$PrimaryUrl/projects/$($isolatedProject.id)/members" -Headers $ownerHeaders -ContentType 'application/json' -Body (@{
  user_id = $auditor.id
  role = 'PROJECT_MEMBER'
} | ConvertTo-Json)
Assert-Equal -Actual ([int]$crossMember.StatusCode) -Expected 404 -Label 'Cross-project member modification'
$crossToken = Invoke-WebRequest -SkipHttpErrorCheck -Method Post -Uri "$PrimaryUrl/projects/$($isolatedProject.id)/tokens" -Headers $ownerHeaders -ContentType 'application/json' -Body (@{
  name = 'cross-project-denied'
  expires_at = [DateTimeOffset]::UtcNow.AddDays(1).ToString('o')
} | ConvertTo-Json)
Assert-Equal -Actual ([int]$crossToken.StatusCode) -Expected 404 -Label 'Cross-project token issue'
$crossPolicy = Invoke-WebRequest -SkipHttpErrorCheck -Method Post -Uri "$PrimaryUrl/projects/$($isolatedProject.id)/policies" -Headers $ownerHeaders -ContentType 'application/json' -Body (@{
  allowed_endpoint = '/v1/responses'
  allowed_model = 'gpt-4.1-mini-2025-04-14'
  max_requests_per_minute = 60
  max_concurrency = 4
  max_input_chars = 4096
} | ConvertTo-Json)
Assert-Equal -Actual ([int]$crossPolicy.StatusCode) -Expected 404 -Label 'Cross-project policy modification'
$crossRequestIds = @(
  $crossMember.Headers['x-request-id'] | Select-Object -First 1
  $crossToken.Headers['x-request-id'] | Select-Object -First 1
  $crossPolicy.Headers['x-request-id'] | Select-Object -First 1
)
$isolatedAudit = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($isolatedProject.id)/audit-events" -Headers $adminHeaders)
foreach ($requestId in $crossRequestIds) {
  $deniedEvent = @($isolatedAudit | Where-Object { $_.request_id -eq $requestId -and $_.outcome -eq 'DENIED' })
  if ($deniedEvent.Count -ne 1) { throw "Cross-project denial audit missing for request '$requestId'." }
}
$isolatedMembers = Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($isolatedProject.id)/members" -Headers $adminHeaders
$isolatedMemberCount = Measure-ResultCount -Value $isolatedMembers
Assert-Equal -Actual $isolatedMemberCount -Expected 1 -Label 'Cross-project member side effect'
$isolatedTokens = Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($isolatedProject.id)/tokens" -Headers $adminHeaders
$isolatedTokenCount = Measure-ResultCount -Value $isolatedTokens
Assert-Equal -Actual $isolatedTokenCount -Expected 0 -Label 'Cross-project token side effect'

$ownerProjects = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects" -Headers $ownerHeaders)
if ($ownerProjects.id -notcontains $project.id) { throw 'Project member cannot list the assigned project.' }

$memberAudit = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/audit-events" -Headers $ownerHeaders
Assert-Equal -Actual ([int]$memberAudit.StatusCode) -Expected 404 -Label 'Project member audit access'
$deniedRequestId = $memberAudit.Headers['x-request-id'] | Select-Object -First 1

$auditorAudit = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/audit-events" -Headers $auditorHeaders)
if ($auditorAudit.request_id -notcontains $deniedRequestId) { throw 'Auditor cannot locate the denied access event.' }

$temporaryUpstreamKey = "course-only-not-real-$([Guid]::NewGuid().ToString('N'))"
$upstream = Invoke-Json -Method Put -Uri "$PrimaryUrl/projects/$($project.id)/upstream" -Headers $adminHeaders -Body @{
  kind = 'OPENAI_RESPONSES'
  base_url = 'https://api.openai.com/v1'
  allowed_model = 'gpt-4.1-mini-2025-04-14'
  api_key = $temporaryUpstreamKey
}
Assert-Equal -Actual $upstream.credential_configured -Expected $true -Label 'Upstream credential configuration'
$upstreamView = Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/upstream" -Headers $auditorHeaders
Assert-Equal -Actual $upstreamView.id -Expected $upstream.id -Label 'Auditor upstream configuration read'
if ($upstreamView.PSObject.Properties.Name -contains 'api_key' -or $upstreamView.PSObject.Properties.Name -contains 'ciphertext') {
  throw 'Upstream configuration read exposed credential material.'
}
$probe = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/upstream/probes" -Headers $adminHeaders
Assert-Equal -Actual $probe.mode -Expected 'HARNESS' -Label 'Upstream probe mode'
Assert-Equal -Actual $probe.outcome -Expected 'SUCCEEDED' -Label 'Simulated upstream probe'
$auditorProbes = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/upstream/probes" -Headers $auditorHeaders)
if ($auditorProbes.id -notcontains $probe.id) { throw 'Auditor cannot locate the upstream probe result.' }

$unlistedTarget = Invoke-WebRequest -SkipHttpErrorCheck -Method Put -Uri "$PrimaryUrl/projects/$($project.id)/upstream" -Headers $adminHeaders -ContentType 'application/json' -Body (@{
  kind = 'OPENAI_RESPONSES'
  base_url = 'https://example.com/v1'
  allowed_model = 'gpt-4.1-mini-2025-04-14'
  api_key = $temporaryUpstreamKey
} | ConvertTo-Json)
Assert-Equal -Actual ([int]$unlistedTarget.StatusCode) -Expected 403 -Label 'Unlisted upstream target'
$loopbackTarget = Invoke-WebRequest -SkipHttpErrorCheck -Method Put -Uri "$PrimaryUrl/projects/$($project.id)/upstream" -Headers $adminHeaders -ContentType 'application/json' -Body (@{
  kind = 'OPENAI_RESPONSES'
  base_url = 'http://127.0.0.1:4100'
  allowed_model = 'gpt-4.1-mini-2025-04-14'
  api_key = $temporaryUpstreamKey
} | ConvertTo-Json)
Assert-Equal -Actual ([int]$loopbackTarget.StatusCode) -Expected 400 -Label 'Loopback upstream target'

$policy = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/policies" -Headers $adminHeaders -Body @{
  allowed_endpoint = '/v1/responses'
  allowed_model = 'gpt-4.1-mini-2025-04-14'
  max_requests_per_minute = 60
  max_concurrency = 4
  max_input_chars = 4096
}
Assert-Equal -Actual $policy.version -Expected 1 -Label 'Initial policy version'
$secondPolicy = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/policies" -Headers $adminHeaders -Body @{
  allowed_endpoint = '/v1/responses'
  allowed_model = 'gpt-4.1-mini-2025-04-14'
  max_requests_per_minute = 30
  max_concurrency = 2
  max_input_chars = 2048
}
Assert-Equal -Actual $secondPolicy.version -Expected 2 -Label 'Second policy version'
$policyHistory = Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/policies" -Headers $auditorHeaders
Assert-Equal -Actual (Measure-ResultCount -Value $policyHistory) -Expected 2 -Label 'Policy history count'
Assert-Equal -Actual $policyHistory[0].version -Expected 1 -Label 'Policy history first version'
Assert-Equal -Actual $policyHistory[1].version -Expected 2 -Label 'Policy history second version'
$invalidPolicy = Invoke-WebRequest -SkipHttpErrorCheck -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/policies" -Headers $adminHeaders -ContentType 'application/json' -Body (@{
  allowed_endpoint = '/v1/responses'
  allowed_model = 'unapproved-floating-model'
  max_requests_per_minute = 60
  max_concurrency = 1001
  max_input_chars = 4096
} | ConvertTo-Json)
Assert-Equal -Actual ([int]$invalidPolicy.StatusCode) -Expected 400 -Label 'Invalid policy boundary'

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

$logout = Invoke-Json -Method Post -Uri "$PrimaryUrl/auth/logout" -Headers $ownerHeaders
Assert-Equal -Actual $logout.revoked -Expected $true -Label 'Current session logout'
$loggedOutSession = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$SecondaryUrl/auth/me" -Headers $ownerHeaders
Assert-Equal -Actual ([int]$loggedOutSession.StatusCode) -Expected 401 -Label 'Logged-out session on secondary instance'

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
  cross_project_modifications_denied_and_audited = 'passed'
  cross_project_modifications_no_side_effects = 'passed'
  member_audit_denied = 'passed'
  auditor_read_and_denied_event = 'passed'
  simulated_upstream_probe_persisted = 'passed'
  upstream_configuration_read_is_credential_free = 'passed'
  auditor_probe_read = 'passed'
  unlisted_and_loopback_upstreams_denied = 'passed'
  policy_allowlist_and_limits = 'passed'
  policy_history_preserved_and_readable = 'passed'
  owner_transfer_single_owner = 'passed'
  member_removal = 'passed'
  token_list_masked = 'passed'
  token_disable_enable_two_instances = 'passed'
  token_rotation = 'passed'
  user_disable_revokes_session = 'passed'
  admin_self_disable_denied = 'passed'
  logout_revokes_session_across_instances = 'passed'
  project_disable_two_instances = 'passed'
  malformed_uuid_rejected = 'passed'
} | ConvertTo-Json -Compress
