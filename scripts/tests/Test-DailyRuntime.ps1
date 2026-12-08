$ErrorActionPreference='Stop'
$repo=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Import-Module (Join-Path $repo scripts/Project.psm1) -Force
Import-Module (Join-Path $repo scripts/DailyRuntime.psm1) -Force
Import-Module (Join-Path $repo scripts/DailyBackup.psm1) -Force
$checks=0
function Reject-Daily([scriptblock]$Check){$failed=$false;try{& $Check|Out-Null}catch{$failed=$true};if(-not $failed){throw 'Expected daily guard rejection'};$script:checks++}
$folder=Join-Path $repo ('.artifacts/daily-unit-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $folder
$roles=@('postgres','redis','mailpit','backend','backend-private','mail-worker','platform-worker','frontend')
$items=@(foreach($role in $roles){$id=[guid]::NewGuid().ToString('N');@{service=$role;id=($id+$id);image=('sha256:'+('a'*64));name=('tfm-inc001-local-'+$role+'-1')}})
$release=Join-Path $folder 'fixture-not-real-release.json'
$publishedContract=(Get-FileHash (Join-Path $repo contracts/access.openapi.json)).Hash.ToLowerInvariant()
@{kind='resource-runtime-release';status='passed';project='tfm-inc001-local';containers=$items;backend_image=('sha256:'+('a'*64));contract_sha256=$publishedContract}|ConvertTo-Json -Depth 8|Set-Content $release
$inventory=@{kind='released-daily-runtime-inventory';project='tfm-inc001-local';containers=$items;contract_sha256=$publishedContract;release_record=@{path=$release;sha256=(Get-FileHash $release).Hash.ToLowerInvariant()}}
$path=Join-Path $folder 'fixture-inventory.json'
function Save-Daily($Value){$Value|ConvertTo-Json -Depth 12|Set-Content $path}
Save-Daily $inventory
$null=Get-ProjectDailyInventory -Path $path;$checks++
foreach($field in @('project','contract_sha256')){
 $bad=$inventory|ConvertTo-Json -Depth 12|ConvertFrom-Json;$bad.$field='foreign'
 Save-Daily $bad;Reject-Daily {Get-ProjectDailyInventory -Path $path}
}
$bad=$inventory|ConvertTo-Json -Depth 12|ConvertFrom-Json;$bad.containers[0].service='frontend-private'
Save-Daily $bad;Reject-Daily {Get-ProjectDailyInventory -Path $path}
$bad=$inventory|ConvertTo-Json -Depth 12|ConvertFrom-Json;$bad.containers[0].image='sha256:'+('b'*64)
Save-Daily $bad;Reject-Daily {Get-ProjectDailyInventory -Path $path}
$bad=$inventory|ConvertTo-Json -Depth 12|ConvertFrom-Json;$bad.containers[0].id=$bad.containers[1].id
Save-Daily $bad;Reject-Daily {Get-ProjectDailyInventory -Path $path}
$bad=$inventory|ConvertTo-Json -Depth 12|ConvertFrom-Json;$bad.release_record.sha256='0'*64
Save-Daily $bad;Reject-Daily {Get-ProjectDailyInventory -Path $path}

$backend=$items | Where-Object service -ceq 'backend'
$default=Get-ProjectDailyBackupInputs -Inventory $inventory
if($default.image -cne $backend.image -or $default.provenance){throw 'Default backup unexpectedly changed its image source.'};$checks++
$backupRoot=Join-Path (Split-Path -Parent $repo) '.local-runtime/backups'
$proofDirectory=Join-Path $backupRoot ('discard-rollback-capture-'+[guid]::NewGuid().ToString('N'))
$historyDirectory=Join-Path $backupRoot ('daily-20000101T000000Z-'+[guid]::NewGuid().ToString('N'))
$snapshotDirectory=Join-Path $backupRoot ('masters-csv-prechange-'+[guid]::NewGuid().ToString('N'))
$snapshotContracts=Join-Path $snapshotDirectory 'contracts'
$contracts=Join-Path $historyDirectory 'contracts'
$null=New-Item -ItemType Directory -Path $proofDirectory,$contracts,$snapshotContracts
try {
    $archive=Join-Path $proofDirectory 'backend-rootfs.tar'
    $capturePath=Join-Path $proofDirectory 'rollback-capture.json'
    $priorManifest=Join-Path $historyDirectory 'manifest.json'
    $priorReceipt=Join-Path $historyDirectory 'verified.json'
    $contract=Join-Path $contracts 'access.openapi.json'
    $policy=Join-Path $contracts 'local-access-policy.json'
    $fallback='sha256:'+('b'*64)
    [IO.File]::WriteAllText($archive,'test fixture only')
    [IO.File]::WriteAllText($contract,'{}')
    [IO.File]::WriteAllText($policy,'{}')
    $fixtureInventory=@{project='tfm-inc001-local';containers=$items;contract_sha256=(Get-FileHash $contract).Hash.ToLowerInvariant()}
    $capture=@{status='captured-and-verified';method='ExportImport';captures_mount_payloads=$false;entries=@(
        @{role='backend';source_container=$backend.id;original_image=$backend.image;fallback_image=$fallback;
          runtime_stopped=$false;independent_digest=$true;rootfs_hash=('c'*64);archive_sha256=(Get-FileHash $archive).Hash.ToLowerInvariant()}
    )}
    $capture|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $capturePath
    @{contracts_root=$contracts;contract_sha256=$fixtureInventory.contract_sha256;policy_sha256=(Get-FileHash $policy).Hash.ToLowerInvariant()} |
        ConvertTo-Json | Set-Content -LiteralPath $priorManifest
    @{kind='daily-coherent-backup';status='verified';manifest_sha256=(Get-FileHash $priorManifest).Hash.ToLowerInvariant()} |
        ConvertTo-Json | Set-Content -LiteralPath $priorReceipt
    $options=@{Inventory=$fixtureInventory;BaselineImage=$fallback;ContractsRoot=$contracts;
        RollbackCapturePath=$capturePath;RollbackCaptureSha256=(Get-FileHash $capturePath).Hash.ToLowerInvariant()}
    $resolved=Get-ProjectDailyBackupInputs @options
    if($resolved.image -cne $fallback -or $resolved.provenance.released_backend_image -cne $backend.image){throw 'Verified fallback was not bound to the published runtime.'};$checks++
    Reject-Daily {Get-ProjectDailyBackupInputs -Inventory $fixtureInventory -BaselineImage $fallback}
    foreach($change in @('RollbackCaptureSha256','BaselineImage','ContractsRoot')){
        $changed=$options.Clone();$changed[$change]='invalid'
        Reject-Daily {Get-ProjectDailyBackupInputs @changed}
    }
    [IO.File]::WriteAllText($archive,'tampered test fixture')
    Reject-Daily {Get-ProjectDailyBackupInputs @options}
    [IO.File]::WriteAllText($archive,'test fixture only')
    [IO.File]::WriteAllText($policy,'tampered test fixture')
    Reject-Daily {Get-ProjectDailyBackupInputs @options}
    $snapshotPath=Join-Path $snapshotDirectory 'snapshot.json'
    $snapshotPolicy=Join-Path $snapshotContracts 'local-access-policy.json'
    Copy-Item -LiteralPath (Join-Path $repo 'contracts/access.openapi.json'),(Join-Path $repo 'contracts/local-access-policy.json') -Destination $snapshotContracts
    $snapshot=@{kind='published-contract-prechange-snapshot';project=$inventory.project;contracts_root=$snapshotContracts;
        release_path=$release;release_sha256=$inventory.release_record.sha256;backend_image=$backend.image;
        contract_sha256=$inventory.contract_sha256;policy_sha256=(Get-FileHash $snapshotPolicy).Hash.ToLowerInvariant()}
    $snapshot | ConvertTo-Json | Set-Content -LiteralPath $snapshotPath
    $snapshotOptions=@{Inventory=$inventory;ReleasedContractSnapshotPath=$snapshotPath;
        ReleasedContractSnapshotSha256=(Get-FileHash $snapshotPath).Hash.ToLowerInvariant()}
    $resolved=Get-ProjectDailyBackupInputs @snapshotOptions
    if($resolved.image -cne $backend.image -or $resolved.contracts -cne $snapshotContracts -or
        $resolved.provenance.release_record_sha256 -cne $snapshot.release_sha256){throw 'Snapshot changed release identity.'};$checks++
    Reject-Daily {Get-ProjectDailyBackupInputs @snapshotOptions -BaselineImage $fallback}
    Reject-Daily {Get-ProjectDailyBackupInputs -Inventory $inventory -ReleasedContractSnapshotPath $snapshotPath}
    $changed=$snapshotOptions.Clone();$changed.ReleasedContractSnapshotSha256='0'*64
    Reject-Daily {Get-ProjectDailyBackupInputs @changed}
    [IO.File]::WriteAllText($snapshotPolicy,'tampered policy')
    Reject-Daily {Get-ProjectDailyBackupInputs @snapshotOptions}
} finally {
    foreach($fixtureRoot in @($proofDirectory,$historyDirectory,$snapshotDirectory)){
        $resolved=(Resolve-Path -LiteralPath $fixtureRoot).Path
        if((Split-Path -Parent $resolved) -cne $backupRoot){throw 'Fixture cleanup escaped its own backup directory.'}
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
@{status='passed';checks=$checks;kind='pure-fixture-daily-release-identity-guards';docker_calls=0;starts=0;actual_release_claims=0}|ConvertTo-Json
