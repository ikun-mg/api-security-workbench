param(
  [string]$PrimaryUrl = 'http://127.0.0.1:3000/api/v1',
  [string]$SecondaryUrl = 'http://127.0.0.1:3001/api/v1',
  [string]$ComposeFile = 'deploy/compose.yaml'
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:ROUND04_ADMIN_SESSION)) {
  throw 'Set ROUND04_ADMIN_SESSION to a recently reauthenticated system administrator session.'
}

function Invoke-Json {
  param([string]$Method, [string]$Uri, [hashtable]$Headers = @{}, [object]$Body)
  $args = @{ Method = $Method; Uri = $Uri; Headers = $Headers }
  if ($null -ne $Body) { $args.ContentType = 'application/json'; $args.Body = $Body | ConvertTo-Json -Compress }
  Invoke-RestMethod @args
}

function Invoke-Gateway {
  param([string]$Url, [string]$Token, [string]$Key, [object]$Body)
  $headers = @{ Authorization = "Bearer $Token" }
  if ($Key) { $headers['Idempotency-Key'] = $Key }
  $response = Invoke-WebRequest -SkipHttpErrorCheck -Method Post -Uri "$Url/gateway/responses" -Headers $headers -ContentType 'application/json' -Body ($Body | ConvertTo-Json -Compress)
  [pscustomobject]@{
    Status = [int]$response.StatusCode
    RequestId = $response.Headers['x-request-id'] | Select-Object -First 1
    Body = $response.Content | ConvertFrom-Json
  }
}

function Invoke-HarnessControl {
  param([string]$Path, [string]$Method = 'GET', [string]$Body = '')
  $node = @'
const [path, method, body] = process.argv.slice(1);
const response = await fetch(`http://127.0.0.1:4100${path}`, {
  method,
  headers: { authorization: 'Bearer local-compose-control-token', 'content-type': 'application/json' },
  ...(body ? { body } : {})
});
process.stdout.write(JSON.stringify({ status: response.status, body: await response.json() }));
'@
  $raw = & docker compose -f $ComposeFile exec -T harness node --input-type=module -e $node $Path $Method $Body
  if ($LASTEXITCODE -ne 0) { throw 'Harness control query failed.' }
  $raw | ConvertFrom-Json
}

function Assert-Equal { param([object]$Actual, [object]$Expected, [string]$Label)
  if ($Actual -ne $Expected) { throw "$Label expected '$Expected' but received '$Actual'." }
}
function Measure-ResultCount { param([object]$Value)
  if ($null -eq $Value) { return 0 }
  if ($Value -is [array]) { return $Value.Count }
  return 1
}

$adminHeaders = @{ Authorization = "Bearer $($env:ROUND04_ADMIN_SESSION)" }
$me = Invoke-Json -Method Get -Uri "$PrimaryUrl/auth/me" -Headers $adminHeaders
$suffix = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$project = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects" -Headers $adminHeaders -Body @{
  slug = "gateway-$suffix"; name = 'Round 04 gateway verification'; owner_user_id = $me.id
}
$null = Invoke-Json -Method Put -Uri "$PrimaryUrl/projects/$($project.id)/upstream" -Headers $adminHeaders -Body @{
  kind = 'OPENAI_RESPONSES'; base_url = 'https://api.openai.com/v1';
  allowed_model = 'gpt-4.1-mini-2025-04-14'; api_key = "course-only-not-real-$([Guid]::NewGuid().ToString('N'))"
}
$null = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/policies" -Headers $adminHeaders -Body @{
  allowed_endpoint = '/v1/responses'; allowed_model = 'gpt-4.1-mini-2025-04-14';
  max_requests_per_minute = 50; max_concurrency = 4; max_input_chars = 64
}
$token = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/tokens" -Headers $adminHeaders -Body @{
  name = 'round04-gateway'; expires_at = [DateTimeOffset]::UtcNow.AddDays(1).ToString('o')
}

$normalBody = @{ model = 'gpt-4.1-mini-2025-04-14'; input = 'round04 safe text'; max_output_tokens = 32; client_request_id = "normal-$suffix" }
$normalKey = "normal-$suffix"
$first = Invoke-Gateway -Url $PrimaryUrl -Token $token.token -Key $normalKey -Body $normalBody
Assert-Equal $first.Status 200 'Initial gateway call'
Assert-Equal $first.Body.status 'execution_confirmed' 'Initial gateway state'
Assert-Equal $first.Body.replayed $false 'Initial gateway replay flag'
$replay = Invoke-Gateway -Url $SecondaryUrl -Token $token.token -Key $normalKey -Body $normalBody
Assert-Equal $replay.Status 200 'Cross-instance replay'
Assert-Equal $replay.Body.request_id $first.Body.request_id 'Replay master request'
Assert-Equal $replay.Body.replayed $true 'Replay flag'

$conflict = Invoke-Gateway -Url $SecondaryUrl -Token $token.token -Key $normalKey -Body (@{ model = $normalBody.model; input = 'changed'; max_output_tokens = 32; client_request_id = $normalBody.client_request_id })
Assert-Equal $conflict.Status 409 'Idempotency conflict status'
Assert-Equal $conflict.Body.code 'IDEMPOTENCY_CONFLICT' 'Idempotency conflict code'

$oversizedClient = "oversized-$suffix"
$oversized = Invoke-Gateway -Url $PrimaryUrl -Token $token.token -Key "oversized-$suffix" -Body @{
  model = $normalBody.model; input = ('x' * 65); max_output_tokens = 32; client_request_id = $oversizedClient
}
Assert-Equal $oversized.Status 403 'Policy input limit'
$missingKey = Invoke-Gateway -Url $PrimaryUrl -Token $token.token -Key '' -Body @{
  model = $normalBody.model; input = 'missing key'; max_output_tokens = 32; client_request_id = "missing-$suffix"
}
Assert-Equal $missingKey.Status 400 'Missing idempotency key'
$unknownField = Invoke-Gateway -Url $PrimaryUrl -Token $token.token -Key "unknown-field-$suffix" -Body @{
  model = $normalBody.model; input = 'unknown field'; max_output_tokens = 32; client_request_id = "unknown-field-$suffix"; tools = @()
}
Assert-Equal $unknownField.Status 400 'Unknown request field'

$query = Invoke-Json -Method Get -Uri "$SecondaryUrl/gateway/requests/$($first.Body.request_id)" -Headers @{ Authorization = "Bearer $($token.token)" }
Assert-Equal $query.status 'execution_confirmed' 'Cross-instance request query'
$otherProject = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects" -Headers $adminHeaders -Body @{
  slug = "gateway-other-$suffix"; name = 'Round 04 isolated query project'; owner_user_id = $me.id
}
$otherToken = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($otherProject.id)/tokens" -Headers $adminHeaders -Body @{
  name = 'round04-other-project'; expires_at = [DateTimeOffset]::UtcNow.AddDays(1).ToString('o')
}
$crossProjectQuery = Invoke-WebRequest -SkipHttpErrorCheck -Method Get -Uri "$SecondaryUrl/gateway/requests/$($first.Body.request_id)" -Headers @{ Authorization = "Bearer $($otherToken.token)" }
Assert-Equal ([int]$crossProjectQuery.StatusCode) 404 'Cross-project gateway request query'

$parallelKey = "parallel-$suffix"
$parallelBody = @{ model = $normalBody.model; input = 'parallel same request'; max_output_tokens = 32; client_request_id = "parallel-$suffix" } | ConvertTo-Json -Compress
$env:GATEWAY_TOKEN = $token.token; $env:GATEWAY_BODY = $parallelBody; $env:GATEWAY_KEY = $parallelKey
$parallelNode = @'
const urls = ['http://127.0.0.1:3000/api/v1','http://127.0.0.1:3001/api/v1','http://127.0.0.1:3000/api/v1','http://127.0.0.1:3001/api/v1'];
const results = await Promise.all(urls.map(async base => {
  const response = await fetch(`${base}/gateway/responses`, { method: 'POST', headers: {
    authorization: `Bearer ${process.env.GATEWAY_TOKEN}`, 'idempotency-key': process.env.GATEWAY_KEY, 'content-type': 'application/json'
  }, body: process.env.GATEWAY_BODY });
  return { status: response.status, body: await response.json() };
}));
process.stdout.write(JSON.stringify(results));
'@
$parallel = (& node --input-type=module -e $parallelNode) | ConvertFrom-Json
Remove-Item Env:GATEWAY_TOKEN,Env:GATEWAY_BODY,Env:GATEWAY_KEY -ErrorAction SilentlyContinue
if (@($parallel | Where-Object { $_.status -notin @(200, 202) }).Count -ne 0) { throw 'Concurrent idempotency returned an unexpected error.' }
Assert-Equal (@($parallel.body.request_id | Select-Object -Unique).Count) 1 'Concurrent master request count'
Assert-Equal (@($parallel | Where-Object { $_.body.replayed -eq $false }).Count) 1 'Concurrent original count'

$timeoutClient = "timeout-$suffix"
$configured = Invoke-HarnessControl -Path "/_control/scenarios/$timeoutClient" -Method PUT -Body '{"scenario":"timeout_after_execution"}'
Assert-Equal $configured.Status 200 'Harness timeout scenario configuration'
$timeoutBody = @{ model = $normalBody.model; input = 'timeout after execution'; max_output_tokens = 32; client_request_id = $timeoutClient }
$unknown = Invoke-Gateway -Url $PrimaryUrl -Token $token.token -Key "timeout-$suffix" -Body $timeoutBody
Assert-Equal $unknown.Status 202 'Execution unknown status'
Assert-Equal $unknown.Body.status 'execution_unknown' 'Execution unknown state'
$unknownReplay = Invoke-Gateway -Url $SecondaryUrl -Token $token.token -Key "timeout-$suffix" -Body $timeoutBody
Assert-Equal $unknownReplay.Status 202 'Execution unknown replay status'
Assert-Equal $unknownReplay.Body.request_id $unknown.Body.request_id 'Execution unknown master request'

$null = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/policies" -Headers $adminHeaders -Body @{
  allowed_endpoint = '/v1/responses'; allowed_model = $normalBody.model;
  max_requests_per_minute = 50; max_concurrency = 1; max_input_chars = 64
}
$slowClient = "slow-concurrency-$suffix"; $blockedClient = "blocked-concurrency-$suffix"
$null = Invoke-HarnessControl -Path "/_control/scenarios/$slowClient" -Method PUT -Body '{"scenario":"timeout_after_execution"}'
$env:GATEWAY_TOKEN=$token.token; $env:SLOW_CLIENT=$slowClient; $env:BLOCKED_CLIENT=$blockedClient; $env:CONC_SUFFIX=$suffix
$concurrencyNode = @'
const body = client => JSON.stringify({ model:'gpt-4.1-mini-2025-04-14', input:'concurrency check', max_output_tokens:32, client_request_id:client });
const call = (base,key,client) => fetch(`${base}/gateway/responses`, { method:'POST', headers:{ authorization:`Bearer ${process.env.GATEWAY_TOKEN}`, 'idempotency-key':key, 'content-type':'application/json' }, body:body(client) }).then(async response => ({ status:response.status, body:await response.json() }));
const first = call('http://127.0.0.1:3000/api/v1',`slow-${process.env.CONC_SUFFIX}`,process.env.SLOW_CLIENT);
await new Promise(resolve => setTimeout(resolve, 250));
const second = await call('http://127.0.0.1:3001/api/v1',`blocked-${process.env.CONC_SUFFIX}`,process.env.BLOCKED_CLIENT);
const slow = await first;
process.stdout.write(JSON.stringify({ slow, second }));
'@
$concurrency = (& node --input-type=module -e $concurrencyNode) | ConvertFrom-Json
Remove-Item Env:GATEWAY_TOKEN,Env:SLOW_CLIENT,Env:BLOCKED_CLIENT,Env:CONC_SUFFIX -ErrorAction SilentlyContinue
Assert-Equal $concurrency.slow.status 202 'Slow request unknown result'
Assert-Equal $concurrency.second.status 429 'Concurrency limit status'
Assert-Equal $concurrency.second.body.code 'CONCURRENCY_LIMITED' 'Concurrency limit code'

$null = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/policies" -Headers $adminHeaders -Body @{
  allowed_endpoint = '/v1/responses'; allowed_model = $normalBody.model;
  max_requests_per_minute = 1; max_concurrency = 4; max_input_chars = 64
}
$rateClient = "rate-blocked-$suffix"
$rateLimited = Invoke-Gateway -Url $PrimaryUrl -Token $token.token -Key "rate-$suffix" -Body @{
  model = $normalBody.model; input = 'rate check'; max_output_tokens = 32; client_request_id = $rateClient
}
Assert-Equal $rateLimited.Status 429 'Rate limit status'
Assert-Equal $rateLimited.Body.code 'RATE_LIMITED' 'Rate limit code'

$normalHarness = Invoke-HarnessControl -Path "/_control/runs/$($first.Body.request_id)"
$parallelHarness = Invoke-HarnessControl -Path "/_control/clients/parallel-$suffix"
$timeoutHarness = Invoke-HarnessControl -Path "/_control/clients/$timeoutClient"
$oversizedHarness = Invoke-HarnessControl -Path "/_control/clients/$oversizedClient"
$unknownFieldHarness = Invoke-HarnessControl -Path "/_control/clients/unknown-field-$suffix"
$slowHarness = Invoke-HarnessControl -Path "/_control/clients/$slowClient"
$blockedHarness = Invoke-HarnessControl -Path "/_control/clients/$blockedClient"
$rateHarness = Invoke-HarnessControl -Path "/_control/clients/$rateClient"
Assert-Equal (Measure-ResultCount $normalHarness.Body) 1 'Normal Harness execution count'
Assert-Equal (Measure-ResultCount $parallelHarness.Body) 1 'Concurrent Harness execution count'
Assert-Equal (Measure-ResultCount $timeoutHarness.Body) 1 'Unknown Harness execution count'
Assert-Equal (Measure-ResultCount $oversizedHarness.Body) 0 'Rejected request Harness count'
Assert-Equal (Measure-ResultCount $unknownFieldHarness.Body) 0 'Unknown field Harness count'
Assert-Equal (Measure-ResultCount $slowHarness.Body) 1 'Slow concurrency Harness count'
Assert-Equal (Measure-ResultCount $blockedHarness.Body) 0 'Concurrency rejection Harness count'
Assert-Equal (Measure-ResultCount $rateHarness.Body) 0 'Rate rejection Harness count'
if ($timeoutHarness.Body.stages.stage -notcontains 'execution_completed') { throw 'Unknown result lacks independent execution evidence.' }

$deniedAudit = @(Invoke-Json -Method Get -Uri "$PrimaryUrl/projects/$($project.id)/audit-events" -Headers $adminHeaders)
foreach ($requestId in @($conflict.RequestId, $oversized.RequestId, $missingKey.RequestId, $concurrency.second.body.request_id, $rateLimited.RequestId)) {
  if ([string]::IsNullOrWhiteSpace($requestId)) { continue }
  if (@($deniedAudit | Where-Object { $_.request_id -eq $requestId -and $_.action -eq 'GATEWAY_REQUEST' -and $_.outcome -eq 'DENIED' }).Count -ne 1) {
    throw "Gateway denial audit missing for request '$requestId'."
  }
}

$null = Invoke-Json -Method Post -Uri "$PrimaryUrl/projects/$($project.id)/tokens/$($token.id)/revoke" -Headers $adminHeaders
$revoked = Invoke-Gateway -Url $SecondaryUrl -Token $token.token -Key "after-revoke-$suffix" -Body $normalBody
Assert-Equal $revoked.Status 401 'Revoked token gateway status'

[ordered]@{
  normal_call_confirmed = 'passed'; cross_instance_replay_single_request = 'passed';
  idempotency_conflict_rejected = 'passed'; policy_and_header_rejections = 'passed';
  cross_instance_state_query = 'passed'; cross_project_state_query_denied = 'passed'; concurrent_idempotency_single_master = 'passed';
  execution_unknown_not_resent = 'passed'; harness_single_execution_evidence = 'passed';
  rejected_request_not_sent = 'passed'; denial_audit_persisted = 'passed'; concurrency_and_rate_limits = 'passed'; revoked_token_not_sent = 'passed'
} | ConvertTo-Json -Compress
