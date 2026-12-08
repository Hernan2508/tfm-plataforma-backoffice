[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ReviewFolder,
    [switch]$RootReviewed
)

$ErrorActionPreference = 'Stop'
if (-not $RootReviewed) {
    throw 'Review the exact rollback override and evidence before explicitly selecting RootReviewed.'
}
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
$null = Set-ProjectHostEnvironment
$root = Get-ProjectRoot
$folder = [IO.Path]::GetFullPath($ReviewFolder)
$owned = (Join-Path (Split-Path $root -Parent) '.local-runtime/backups/')
if (-not $folder.StartsWith($owned, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Rollback must belong to the owned review folder.'
}
$report = Get-Content (Join-Path $folder 'rollback-verification.json') -Raw | ConvertFrom-Json
$null = Assert-ProjectComposePrefix -Arguments @($report.compose_arguments)
if ($report.status -cne 'passed' -or $report.kind -cne 'rollback-resolved-compose-vs-original-runtime') {
    throw 'A real successful rollback comparison is required.'
}
foreach ($file in $report.protected_file_sha256.PSObject.Properties) {
    if ((Get-FileHash -LiteralPath $file.Name).Hash.ToLowerInvariant() -cne $file.Value) {
        throw 'Reviewed rollback configuration changed; do not execute.'
    }
}
$before = Get-Content (Join-Path $folder 'before.json') -Raw | ConvertFrom-Json
$project = 'tfm-inc001-local'
foreach ($item in $before) {
    if ($item.project -cne $project -or $item.service -in @('postgres', 'redis', 'mailpit', 'frontend-private')) {
        $actual = & docker inspect --format '{{json .}}' $item.id | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $actual.Image -cne $item.image) {
            throw 'Protected original container changed; rollback halted.'
        }
        if ($item.project -cne $project -and $actual.State.Status -cne 'exited') {
            throw 'QA/acceptance must remain stopped.'
        }
        if ($item.service -in @('postgres', 'redis', 'mailpit') -and $item.project -ceq $project) {
            if ($actual.State.StartedAt -cne $item.started_at -or
                ($actual.Mounts | ConvertTo-Json -Depth 12 -Compress) -cne ($item.mounts | ConvertTo-Json -Depth 12 -Compress) -or
                ($actual.HostConfig.PortBindings | ConvertTo-Json -Depth 12 -Compress) -cne ($item.ports | ConvertTo-Json -Depth 12 -Compress)) {
                throw 'Infrastructure continuity changed; rollback halted.'
            }
        }
    }
}
# Root first stops the two FE producers and drains APIs. This helper never bypasses it.
$watch = [Diagnostics.Stopwatch]::StartNew()
& (Join-Path $PSScriptRoot 'Prepare-ResourceAdoption.ps1') -Action ObserveQuiescence
if (-not $?) { throw 'Quiescence failed; workers were not stopped.' }
if ($watch.Elapsed.TotalSeconds -gt 15) { throw 'Quiescence observation too old; repeat under Root review.' }
foreach ($role in @('mail-worker', 'platform-worker', 'backend', 'backend-private')) {
    if ($role -in @('mail-worker', 'platform-worker') -and $watch.Elapsed.TotalSeconds -gt 15) {
        throw 'Worker stop window expired; defer remaining stops and obtain a fresh aggregate observation.'
    }
    $ids = @(& docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$role")
    if ($LASTEXITCODE -ne 0 -or $ids.Count -ne 1) { throw 'Exact current demo role required.' }
    if ($role -in @('mail-worker', 'platform-worker')) {
        & docker stop --signal SIGINT --timeout 310 $ids[0]
    }
    else {
        & docker stop --signal SIGTERM --timeout 310 $ids[0]
    }
    if ($LASTEXITCODE -ne 0) { throw 'Graceful stop failed; no automatic force/retry.' }
}
$compose = @($report.compose_arguments)
foreach ($roles in @(@('backend', 'backend-private'), @('mail-worker', 'platform-worker'), @('frontend'))) {
    & docker @compose up --detach --no-build --no-deps --wait @roles
    if ($LASTEXITCODE -ne 0) { throw 'Bounded rollback failed; no automatic retry.' }
}
$legacy = @($before | Where-Object { $_.project -ceq $project -and $_.service -ceq 'frontend-private' })
if ($legacy.Count -ne 1) { throw 'Original retained private FE required.' }
& docker start $legacy[0].id
if ($LASTEXITCODE -ne 0) { throw 'Original retained private frontend did not start.' }
Write-Output 'Bounded rollback commands completed; Root must observe health, HTTP/HTTPS and full continuity before closure.'
