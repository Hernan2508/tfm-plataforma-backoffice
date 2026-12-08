[CmdletBinding()]
param(
    [ValidateSet('Prepare', 'ObserveQuiescence')][string]$Action = 'Prepare',
    [string]$FrontendImage = ''
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
$null = Set-ProjectHostEnvironment
$root = Get-ProjectRoot
$project = 'tfm-inc001-local'
# This helper deliberately has no stop/up/start/build/migrate operation.
function Read-ResourceSnapshot {
    $ids = @(& docker ps -aq --filter label=com.docker.compose.project)
    if ($LASTEXITCODE -ne 0 -or -not $ids.Count) {
        throw 'Container inventory unavailable.'
    }
    $format = '{"id":{{json .Id}},"name":{{json .Name}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"image":{{json .Image}},"status":{{json .State.Status}},"started_at":{{json .State.StartedAt}},"mounts":{{json .Mounts}},"ports":{{json .HostConfig.PortBindings}},"healthcheck":{{json .Config.Healthcheck}}}'
    @(foreach ($id in $ids) {
        $line = & docker inspect --format $format $id
        if ($LASTEXITCODE -ne 0) {
            throw 'Snapshot failed; no partial inventory accepted.'
        }
        $line | ConvertFrom-Json
    })
}
if ($Action -eq 'ObserveQuiescence') {
    $snapshot = @(Read-ResourceSnapshot)
    $demo = @($snapshot | Where-Object project -ceq $project)
    $frontends = @($demo | Where-Object { $_.service -in @('frontend', 'frontend-private') })
    if ($frontends.Count -ne 2 -or @($frontends | Where-Object status -cne 'exited').Count) {
        throw 'Both original frontends must already be stopped by Root to exclude producers.'
    }
    $code = Get-Content (Join-Path $PSScriptRoot 'resource_quiescence.py') -Raw
    foreach ($role in @('backend', 'backend-private')) {
        $api = @($demo | Where-Object { $_.service -ceq $role -and $_.status -ceq 'running' })
        if ($api.Count -ne 1 -or @($api[0].ports.PSObject.Properties).Count) {
            throw 'One running demo API without published host ports is required.'
        }
        $raw = @(& docker exec $api[0].id python manage.py shell -c $code)
        if ($LASTEXITCODE -ne 0) {
            throw 'Quiescence observation failed; stopping workers is forbidden.'
        }
        $json = @($raw | Where-Object { $_ -match '^\{"observed_at"' })
        if ($json.Count -ne 1) {
            throw 'One aggregate observation expected; no partial result accepted.'
        }
        $observation = $json[0] | ConvertFrom-Json
        [ordered]@{
            service = $role
            container_id = $api[0].id
            observation = $observation
        } | ConvertTo-Json -Depth 8
        if (-not $observation.quiescent) {
            throw 'Active or eligible-within-60s work exists; defer stopping without interrupting SMTP.'
        }
    }
    return
}
if ($FrontendImage -cnotmatch '^sha256:[a-f0-9]{64}$') {
    throw 'A newly reviewed exact frontend digest is required; the previous proxy candidate is not adopted.'
}
$snapshot = @(Read-ResourceSnapshot)
$demo = @($snapshot | Where-Object project -ceq $project)
if ($demo.Count -ne 9 -or @($demo | Where-Object status -cne 'running').Count) {
    throw 'Expected original nine running demo roles; review changed topology.'
}
$others = @($snapshot | Where-Object project -cne $project)
if ($others.Count -ne 14 -or @($others | Where-Object status -cne 'exited').Count) {
    throw 'Expected fourteen stopped QA/acceptance containers; review inventory.'
}
$history = @(
 'platform-shared-activation-20261021T194630Z/development-activation.yaml',
 'increment110-shared-development-14ee4e5faa6748b383e903a223bc4b83/candidate-activation.yaml',
 'access-request119-shared-development-ad944558b54747e9a1817b65c7382b66/candidate-activation.yaml',
 'access-request-compact-development-a3f7f816225340d9af014321e7473aaf/frontend-activation.yaml',
 'auth-form-polish-development-c22d6dae7b0b4bf09663c476788233d2/frontend-activation.yaml',
 'auth-brand-alignment-development-a288fc95107a4b4a8cc881198327869c/frontend-activation.yaml'
)
$files = @('compose.yaml', 'compose.private.yaml', 'compose.mail-private.yaml' | ForEach-Object { Join-Path $root $_ })
foreach ($item in $history) {
    $files += Join-Path (Split-Path $root -Parent) ('.local-runtime/backups/' + $item)
}
foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath $file)) {
        throw "Historical chain missing: $file"
    }
}
$folder = Join-Path (Split-Path $root -Parent) ('.local-runtime/backups/resource-adoption-review-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $folder
$snapshot | ConvertTo-Json -Depth 25 | Set-Content (Join-Path $folder 'before.json')
$candidate = Join-Path $folder 'candidate-activation.yaml'
@"
# Prepared only: Root must review before any runtime operation.
services:
  backend:
    image: sha256:4e0b2d3dfc935a44882e7b07b5b82a2cc603d5de8d5cc831ce84e327b6ccbc16
  backend-private:
    image: sha256:4e0b2d3dfc935a44882e7b07b5b82a2cc603d5de8d5cc831ce84e327b6ccbc16
  mail-worker:
    image: sha256:4e0b2d3dfc935a44882e7b07b5b82a2cc603d5de8d5cc831ce84e327b6ccbc16
  platform-worker:
    image: sha256:4e0b2d3dfc935a44882e7b07b5b82a2cc603d5de8d5cc831ce84e327b6ccbc16
  frontend:
    image: $FrontendImage
"@ | Set-Content $candidate
$plan = [ordered]@{
    kind = 'resource-adoption-review-not-execution'
    status = 'pending-root-review'
    project = $project
    snapshot = Join-Path $folder 'before.json'
    historical_chain = $files
    candidate_chain = @($files) + (Join-Path $root 'compose.daily.yaml') + $candidate
    recreate = @('backend', 'backend-private', 'mail-worker', 'platform-worker', 'frontend')
    preserve_running = @('postgres', 'redis', 'mailpit')
    preserve_stopped = 'frontend-private'
    other_containers_unchanged = 14
    prerequisite = @(
        'Proxy QA passes for the exact newly reviewed FE digest'
        'Root freezes support and reviews resolved compose without persisting secrets'
        'Root stops both FE first, verifies no API host ports and drains existing requests'
        'ObserveQuiescence twice; mail/signals horizon60s, no sending/recovery/running/queued jobs'
        'Last aggregate observation immediately before stopping workers within15s; nonzero/error/expired window defers stopping'
    )
    sequence = @(
        'Capture fresh complete before snapshot and compare identities to review'
        'Exclude producers and observe quiescence as specified above'
        'Gracefully stop workers, then APIs; retain original private FE stopped'
        'Use candidate chain with --no-build --no-deps for only four BE roles, then only frontend'
        'Verify eight healthy demo roles, legacy FE stopped and fourteen others stopped'
        'Verify three infrastructure IDs/start/mounts/ports/images unchanged'
        'Observe HTTP/HTTPS/cookies/SSE/probes/resources; publish receipt and daily inventory only after actual success'
    )
    rollback = [ordered]@{
        scope = @('backend', 'backend-private', 'mail-worker', 'platform-worker', 'frontend')
        infra_recreate = $false
        database_restore = $false
        prepare = 'resource_rollback.py must compare original inspected configuration against resolved rollback compose before adoption'
        runner = Join-Path $PSScriptRoot 'Invoke-ResourceRollback.ps1'
        requirement = 'Root reviews rollback-verification.json and exact protected hashes; runner requires RootReviewed, stopped FE, drained APIs and fresh quiescence'
        procedure = 'Restore five roles only, then start retained original private FE by exact ID. Never broad up/down, migrations, storage deletion, queue reset or SMTP replay.'
    }
    forbidden = @(
        'build during adoption', 'migration', 'SMTP test', 'account data output'
        'secret environment output', 'QA start', 'infra recreation', 'volume deletion', 'WSL changes'
    )
}
$plan | ConvertTo-Json -Depth 20 | Set-Content (Join-Path $folder 'plan.json')
Write-Output (Join-Path $folder 'plan.json')
