[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
Import-Module (Join-Path $PSScriptRoot 'Evidence.psm1')
$null = Set-ProjectHostEnvironment
$root = Get-ProjectRoot
$fingerprint = Get-ProjectFingerprint Backend
$image = 'sha256:4e0b2d3dfc935a44882e7b07b5b82a2cc603d5de8d5cc831ce84e327b6ccbc16'
if ($fingerprint.file_count -ne 258 -or $fingerprint.sha256 -cne '6b28f9046a16038c4a30d78ae6ba2052d7f6f7595a7efdb55998bc03c8e062dd') {
    throw 'Backend freeze changed; no stale image verification permitted.'
}
$inventory = @(Get-ProjectInventory Backend | Where-Object { $_.StartsWith('backend/') } | ForEach-Object {
    @{
        path = $_.Substring('backend/'.Length)
        sha256 = (Get-FileHash (Join-Path $root $_)).Hash.ToLowerInvariant()
    }
})
$inputJson = $inventory | ConvertTo-Json -Depth 5 -Compress
$code = @'
import hashlib, json, pathlib, sys
files = json.load(sys.stdin)
for item in files:
    path = pathlib.Path('/app/backend') / item['path']
    assert path.is_file() and not path.is_symlink()
    assert hashlib.sha256(path.read_bytes()).hexdigest() == item['sha256']
print(json.dumps({'matched_backend_files': len(files), 'network': 'none', 'mounts': 0}))
'@
Invoke-EvidencedCheck -Suite resource-worker-backend-image -Scope Backend -Environment acceptance `
    -ExecutionTarget host -CommandIds source-image-compare `
    -VerifiedImages @{ backend = $image; 'mail-worker' = $image; 'platform-worker' = $image } -Check {
        $inputJson | & docker run --rm -i --network none --read-only --cap-drop ALL `
            --security-opt no-new-privileges --entrypoint python $image -c $code
        if ($LASTEXITCODE -ne 0) {
            throw 'Backend source/image comparison failed.'
        }
    }
$run = Get-Content (Join-Path $root '.artifacts/executions.jsonl') -Tail 1 | ConvertFrom-Json
[ordered]@{
    kind = 'actual-backend-source-image-comparison-not-role-health-or-tests'
    run_id = $run.run_id
    status = $run.result
    fingerprint = $fingerprint
    image = $image
    matched_backend_files = $inventory.Count
    contracts_in_scope_not_packaged_in_image = 2
    roles_same_digest = @('backend', 'backend-private', 'mail-worker', 'platform-worker')
    private_api_uses_same_image_not_separate_execution = $true
    network = 'none'
    mounts = 0
    builds = 0
    suites_repeated = 0
    runtime_changed = $false
} | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $root '.artifacts/resource-worker-backend-image-comparison.json')
