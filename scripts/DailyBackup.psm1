Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-ProjectBackupDirectory {
    $root = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) '.local-runtime/backups'))
    if ($root -notlike 'E:\Maestria\TFM\*') { throw 'Backup fuera de E: no autorizado.' }
    $ancestor = $root
    while ($ancestor) {
        if ((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'El destino de respaldo contiene un enlace o junction.' }
        $ancestor = Split-Path -Parent $ancestor
    }
    $root
}

function Get-ProjectBackupStatus {
    $root = Get-ProjectBackupDirectory
    $latest = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'daily-*' -ErrorAction SilentlyContinue | ForEach-Object {
        $receipt = Join-Path $_.FullName 'verified.json'
        if (Test-Path -LiteralPath $receipt) {
            try {
                $value = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
                if ($value.kind -ceq 'daily-coherent-backup' -and $value.status -ceq 'verified' -and
                    (Test-Path -LiteralPath (Join-Path $_.FullName 'manifest.json')) -and
                    (Get-FileHash -LiteralPath (Join-Path $_.FullName 'manifest.json')).Hash.ToLowerInvariant() -ceq $value.manifest_sha256) {
                    # ConvertFrom-Json can materialize ISO dates as DateTime. Do not
                    # round-trip through the current culture (es-PE vs en-US).
                    $utc = if ($value.utc -is [DateTime]) { [DateTimeOffset]::new($value.utc) }
                        else { [DateTimeOffset]::Parse([string]$value.utc,[Globalization.CultureInfo]::InvariantCulture) }
                    [pscustomobject]@{directory=$_.FullName;utc=$utc}
                }
            } catch { }
        }
    } | Sort-Object utc -Descending)
    $last = if ($latest.Count) { $latest[0] } else { $null }
    [pscustomobject]@{directory=$root;last=$last;due=($null -eq $last -or ([DateTimeOffset]::UtcNow-$last.utc).TotalHours -ge 24);verified_count=$latest.Count;independent_disk=$false;automatic_trigger='daily-start, antes de arrancar aplicaciones detenidas';retention='Conservar respaldos existentes. Revisar capacidad y retención antes de eliminar.'}
}

function Get-ProjectDailyBackupInputs {
    param([Parameter(Mandatory)]$Inventory,[string]$BaselineImage,[string]$ContractsRoot,
          [string]$RollbackCapturePath,[string]$RollbackCaptureSha256,
          [string]$ReleasedContractSnapshotPath,[string]$ReleasedContractSnapshotSha256)
    $backend = @($Inventory.containers | Where-Object service -ceq 'backend')
    if ($Inventory.project -cne 'tfm-inc001-local' -or $backend.Count -ne 1) { throw 'Inventario diario inválido.' }
    $captureRequested = $BaselineImage -or $ContractsRoot -or $RollbackCapturePath -or $RollbackCaptureSha256
    $snapshotRequested = $ReleasedContractSnapshotPath -or $ReleasedContractSnapshotSha256
    if (-not ($captureRequested -or $snapshotRequested)) {
        return [pscustomobject]@{image=$backend[0].image;contracts=(Join-Path (Split-Path -Parent $PSScriptRoot) 'contracts');provenance=$null}
    }
    $backupRoot = Get-ProjectBackupDirectory
    function OwnedFile([string]$Path,[string]$Root=$backupRoot) {
        $full = [IO.Path]::GetFullPath($Path)
        if (-not $full.StartsWith($Root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or
            -not (Test-Path -LiteralPath $full -PathType Leaf)) { throw 'Evidencia de respaldo fuera de la carpeta autorizada.' }
        $node = $full
        while ($node -and $node.Length -ge $Root.Length) {
            if ((Get-Item -LiteralPath $node -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'La evidencia de respaldo contiene un enlace.' }
            $node = Split-Path -Parent $node
        }
        $full
    }
    function FileSha([string]$Path) { (Get-FileHash -LiteralPath $Path).Hash.ToLowerInvariant() }
    if ($snapshotRequested) {
        if ($captureRequested -or -not $ReleasedContractSnapshotPath -or $ReleasedContractSnapshotSha256 -cnotmatch '^[a-f0-9]{64}$') {
            throw 'El contrato publicado requiere un único snapshot identificado y su SHA-256.'
        }
        $snapshotFile = OwnedFile $ReleasedContractSnapshotPath
        $directory = Split-Path -Parent $snapshotFile
        if ((Split-Path -Parent $directory) -cne $backupRoot -or
            (Split-Path -Leaf $directory) -cnotmatch '^masters-(archive|csv)-prechange-[a-f0-9]{32}$' -or
            (Split-Path -Leaf $snapshotFile) -cne 'snapshot.json' -or (FileSha $snapshotFile) -cne $ReleasedContractSnapshotSha256) {
            throw 'Snapshot de contrato distinto del revisado.'
        }
        $snapshot = Get-Content -LiteralPath $snapshotFile -Raw | ConvertFrom-Json
        $repo = Split-Path -Parent $PSScriptRoot
        $releasePath = OwnedFile $Inventory.release_record.path (Join-Path $repo '.artifacts')
        $release = Get-Content -LiteralPath $releasePath -Raw | ConvertFrom-Json
        $contracts = Join-Path $directory 'contracts'
        $policy = FileSha (OwnedFile (Join-Path $contracts 'local-access-policy.json'))
        if ($snapshot.kind -cne 'published-contract-prechange-snapshot' -or $snapshot.project -cne $Inventory.project -or
            $snapshot.release_path -cne $releasePath -or $snapshot.release_sha256 -cne $Inventory.release_record.sha256 -or
            (FileSha $releasePath) -cne $Inventory.release_record.sha256 -or $release.status -cne 'passed' -or
            $release.kind -cne 'resource-runtime-release' -or $release.project -cne $Inventory.project -or
            $release.backend_image -cne $backend[0].image -or $snapshot.backend_image -cne $backend[0].image -or
            $snapshot.contracts_root -cne $contracts -or $snapshot.contract_sha256 -cne $Inventory.contract_sha256 -or
            $release.contract_sha256 -cne $Inventory.contract_sha256 -or
            (FileSha (OwnedFile (Join-Path $contracts 'access.openapi.json'))) -cne $Inventory.contract_sha256 -or
            $policy -cne $snapshot.policy_sha256 -or $policy -cne (FileSha (Join-Path $repo 'contracts/local-access-policy.json'))) {
            throw 'Snapshot, política o imagen distintos de la publicación activa.'
        }
        return [pscustomobject]@{image=$backend[0].image;contracts=$contracts;provenance=@{
            kind='published-contract-prechange-snapshot';released_backend_image=$backend[0].image;
            released_contract_snapshot_sha256=$ReleasedContractSnapshotSha256;release_record_sha256=$snapshot.release_sha256;
            contract_sha256=$snapshot.contract_sha256;policy_sha256=$policy}}
    }
    if ($BaselineImage -cnotmatch '^sha256:[a-f0-9]{64}$' -or $BaselineImage -ceq $backend[0].image -or
        -not $ContractsRoot -or -not $RollbackCapturePath -or $RollbackCaptureSha256 -cnotmatch '^[a-f0-9]{64}$') {
        throw 'La imagen de reversión requiere captura y contratos publicados verificados.'
    }
    $captureFile = OwnedFile $RollbackCapturePath
    $captureDirectory = Split-Path -Parent $captureFile
    if ((Split-Path -Parent $captureDirectory) -cne $backupRoot -or
        (Split-Path -Leaf $captureDirectory) -cnotmatch '^discard-rollback-capture-[a-f0-9]{32}$' -or
        (Split-Path -Leaf $captureFile) -cne 'rollback-capture.json' -or
        (FileSha $captureFile) -cne $RollbackCaptureSha256) { throw 'Captura de reversión distinta de la revisada.' }
    $capture = Get-Content -LiteralPath $captureFile -Raw | ConvertFrom-Json
    $base = @($capture.entries | Where-Object role -ceq 'backend')
    if ($capture.status -cne 'captured-and-verified' -or $capture.method -cne 'ExportImport' -or
        $capture.captures_mount_payloads -or $base.Count -ne 1 -or
        $base[0].source_container -cne $backend[0].id -or $base[0].original_image -cne $backend[0].image -or
        $base[0].fallback_image -cne $BaselineImage -or $base[0].runtime_stopped -or -not $base[0].independent_digest -or
        $base[0].rootfs_hash -cnotmatch '^[a-f0-9]{64}$' -or
        (FileSha (OwnedFile (Join-Path $captureDirectory 'backend-rootfs.tar'))) -cne $base[0].archive_sha256) {
        throw 'Captura backend no corresponde al contenedor publicado.'
    }
    $contracts = [IO.Path]::GetFullPath($ContractsRoot)
    $historyDirectory = Split-Path -Parent $contracts
    if ((Split-Path -Leaf $contracts) -cne 'contracts' -or (Split-Path -Parent $historyDirectory) -cne $backupRoot -or
        (Split-Path -Leaf $historyDirectory) -cnotmatch '^daily-\d{8}T\d{6}Z-[a-f0-9]{32}$') { throw 'Contratos sin respaldo diario identificado.' }
    $priorReceipt = Get-Content -LiteralPath (OwnedFile (Join-Path $historyDirectory 'verified.json')) -Raw | ConvertFrom-Json
    $priorManifestPath = OwnedFile (Join-Path $historyDirectory 'manifest.json')
    $priorManifest = Get-Content -LiteralPath $priorManifestPath -Raw | ConvertFrom-Json
    if ($priorReceipt.kind -cne 'daily-coherent-backup' -or $priorReceipt.status -cne 'verified' -or
        $priorReceipt.manifest_sha256 -cne (FileSha $priorManifestPath) -or $priorManifest.contracts_root -cne $contracts -or
        $priorManifest.contract_sha256 -cne $Inventory.contract_sha256 -or
        (FileSha (OwnedFile (Join-Path $contracts 'access.openapi.json'))) -cne $Inventory.contract_sha256 -or
        (FileSha (OwnedFile (Join-Path $contracts 'local-access-policy.json'))) -cne $priorManifest.policy_sha256) {
        throw 'Contrato o política publicados no coinciden con el respaldo verificado.'
    }
    [pscustomobject]@{image=$BaselineImage;contracts=$contracts;provenance=@{
        kind='locally-reconstructed-rollback-image';released_backend_image=$backend[0].image;
        rollback_capture_sha256=$RollbackCaptureSha256;released_contract_manifest_sha256=$priorReceipt.manifest_sha256;
        contract_sha256=$priorManifest.contract_sha256;policy_sha256=$priorManifest.policy_sha256}}
}

function Invoke-ProjectDailyBackup {
    param([Parameter(Mandatory)]$Inventory,[string]$BaselineImage,[string]$ContractsRoot,
          [string]$RollbackCapturePath,[string]$RollbackCaptureSha256,
          [string]$ReleasedContractSnapshotPath,[string]$ReleasedContractSnapshotSha256)
    $inputs = Get-ProjectDailyBackupInputs @PSBoundParameters
    # Refuse active writers. This runs in the cold-start window and never interrupts SMTP.
    $writers = @($Inventory.containers | Where-Object service -in @('backend','backend-private','mail-worker','platform-worker'))
    if ($Inventory.project -cne 'tfm-inc001-local' -or $writers.Count -ne 4) { throw 'Inventario diario inválido.' }
    foreach ($item in $writers) {
        $actual = & docker inspect --format '{{.Id}} {{.Image}} {{.State.Status}}' $item.id
        if ($LASTEXITCODE -ne 0 -or $actual -cne ($item.id+' '+$item.image+' exited')) { throw 'Respaldo diferido: las cuatro aplicaciones deben estar detenidas de forma controlada.' }
    }
    $backend = $writers | Where-Object service -eq backend
    $postgres = $Inventory.containers | Where-Object service -eq postgres
    $pgActual = & docker inspect --format '{{.Id}} {{.Image}} {{.State.Status}}' $postgres.id
    if ($LASTEXITCODE -ne 0 -or $pgActual -cne ($postgres.id+' '+$postgres.image+' running')) { throw 'PostgreSQL diario no disponible.' }
    $source = [IO.Path]::GetFullPath([string]($backend.mounts | Where-Object Destination -eq '/var/lib/tfm/maestras').Source)
    if (-not $source.StartsWith('E:\Maestria\TFM\.local-runtime\maestras\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Origen privado inesperado.' }
    $entries = @(Get-ChildItem -LiteralPath $source -Recurse -Force)
    foreach ($path in @($source) + @($entries.FullName)) {
        $ancestor = $path
        while ($ancestor) {
            if ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'No se respaldan enlaces o junctions.' }
            $ancestor = Split-Path -Parent $ancestor
        }
    }
    $bytes = ($entries | Where-Object { -not $_.PSIsContainer } | Measure-Object Length -Sum).Sum
    if ((Get-PSDrive E).Free -lt ($bytes * 2 + 1GB)) { throw 'Espacio insuficiente para un respaldo verificado.' }
    $root = Join-Path (Get-ProjectBackupDirectory) ('daily-'+[DateTimeOffset]::UtcNow.ToString('yyyyMMddTHHmmssZ')+'-'+[guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $root
    $acl = Get-Acl -LiteralPath $root
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'),[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    Set-Acl -LiteralPath $root -AclObject $acl
    foreach ($dir in @('private','contracts')) { $null = New-Item -ItemType Directory -Path (Join-Path $root $dir) }
    $dump = Join-Path $root 'before.dump'
    $start = [Diagnostics.ProcessStartInfo]::new('docker')
    $start.UseShellExecute=$false; $start.CreateNoWindow=$true; $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    foreach ($arg in @('exec',$postgres.id,'pg_dump','-U','tfm_local','-d','tfm_local','--format=custom','--no-owner','--no-acl')) { $start.ArgumentList.Add($arg) }
    $process=[Diagnostics.Process]::Start($start); $errors=$process.StandardError.ReadToEndAsync()
    $stream=[IO.File]::Open($dump,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
    try { $process.StandardOutput.BaseStream.CopyTo($stream) } finally { $stream.Dispose() }
    $process.WaitForExit(); $null=$errors.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0 -or (Get-Item $dump).Length -eq 0) { throw 'Falló el respaldo de PostgreSQL; no se marca como válido.' }
    $files = @(foreach ($file in $entries | Where-Object { -not $_.PSIsContainer }) {
        $relative=[IO.Path]::GetRelativePath($source,$file.FullName)
        $destination=Join-Path (Join-Path $root private) $relative
        $null=New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination)
        Copy-Item -LiteralPath $file.FullName -Destination $destination
        $hash=(Get-FileHash -LiteralPath $destination).Hash.ToLowerInvariant()
        if ($hash -cne (Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()) { throw 'Archivo privado cambió durante el respaldo.' }
        @{path=$relative;sha256=$hash}
    })
    foreach ($name in @('access.openapi.json','local-access-policy.json')) { Copy-Item -LiteralPath (Join-Path $inputs.contracts $name) -Destination (Join-Path $root ('contracts/'+$name)) }
    if ($inputs.provenance -and
        ((Get-FileHash -LiteralPath (Join-Path $root 'contracts/access.openapi.json')).Hash.ToLowerInvariant() -cne $inputs.provenance.contract_sha256 -or
         (Get-FileHash -LiteralPath (Join-Path $root 'contracts/local-access-policy.json')).Hash.ToLowerInvariant() -cne $inputs.provenance.policy_sha256)) {
        throw 'Contrato o política de reversión cambió durante la copia.'
    }
    # The established read-only baseline runs in a disposable helper, never a web/mail worker.
    $config=(& docker inspect --format '{{json .Config.Env}}' $backend.id | ConvertFrom-Json)
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar baseline.' }
    $start=[Diagnostics.ProcessStartInfo]::new('docker'); $start.UseShellExecute=$false; $start.CreateNoWindow=$true
    $start.RedirectStandardInput=$true; $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
    $arguments=@('run','--rm','--pull','never','--network','tfm-inc001-local_local','--read-only','--tmpfs','/tmp','--cap-drop','ALL','--security-opt','no-new-privileges')
    foreach ($key in @('POSTGRES_PASSWORD','DATABASE_HOST','DATABASE_NAME','DATABASE_USER','DATABASE_PORT')) {
        $pair=@($config | Where-Object { $_.StartsWith($key+'=') })
        if ($pair.Count) { $start.Environment[$key]=$pair[0].Substring($key.Length+1); $arguments+=@('--env',$key) }
    }
    $arguments+=@('--env','DJANGO_SECRET_KEY=backup-readonly-helper-not-a-serving-secret','--env','ACCESS_MAIL_MODE=capture','--env','ACCESS_MAIL_WORKER=false','--env','OPENAPI_PATH=/contracts/access.openapi.json','--env','ACCESS_POLICY_PATH=/contracts/local-access-policy.json','--mount',('type=bind,source='+(Join-Path $root contracts)+',target=/contracts,readonly'),'--entrypoint','python','-i',$inputs.image,'-')
    foreach ($arg in $arguments) { $start.ArgumentList.Add($arg) }
    $process=[Diagnostics.Process]::Start($start); $output=$process.StandardOutput.ReadToEndAsync(); $errors=$process.StandardError.ReadToEndAsync()
    $process.StandardInput.Write((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'backup_baseline.py') -Raw)); $process.StandardInput.Close(); $process.WaitForExit()
    $baseline=$output.GetAwaiter().GetResult(); $null=$errors.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0) { throw 'Baseline de solo lectura falló; respaldo conservado como incompleto.' }
    $null=$baseline | ConvertFrom-Json
    $baselinePath=Join-Path $root 'baseline.json'; [IO.File]::WriteAllText($baselinePath,$baseline)
    $coherence=Join-Path $root 'coherence.json'
    @{mode='writers-paused';all_writers_exited=$true;writers=@($writers.service);utc=[DateTimeOffset]::UtcNow.ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath $coherence
    $pgDigest=(& docker image inspect --format '{{index .RepoDigests 0}}' $postgres.image)
    $pgTag=(& docker inspect --format '{{.Config.Image}}' $postgres.id)
    $pgImage=($pgTag -split '@')[0]+'@'+($pgDigest -split '@')[1]
    if ($LASTEXITCODE -ne 0) { throw 'Falta digest PostgreSQL.' }
    $manifest=@{version=1;qa_id='';runtime_project='';dataset_kind='private-local';coherence='writers-paused';coherence_evidence=$coherence;coherence_evidence_sha256=(Get-FileHash $coherence).Hash.ToLowerInvariant();dump=$dump;dump_sha256=(Get-FileHash $dump).Hash.ToLowerInvariant();database_baseline=$baselinePath;database_baseline_sha256=(Get-FileHash $baselinePath).Hash.ToLowerInvariant();private_root=(Join-Path $root private);private_files=$files;contracts_root=(Join-Path $root contracts);contract_sha256=(Get-FileHash (Join-Path $root contracts/access.openapi.json)).Hash.ToLowerInvariant();policy_sha256=(Get-FileHash (Join-Path $root contracts/local-access-policy.json)).Hash.ToLowerInvariant();backend_image=$inputs.image;postgres_image=$pgImage}
    if ($inputs.provenance) { $manifest.baseline_provenance = $inputs.provenance }
    $manifestPath=Join-Path $root 'manifest.json'; $manifest | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $manifestPath
    $plan=New-ProjectRestorePlan -ManifestPath $manifestPath
    $plan | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $root 'restore-plan.json')
    $receipt=@{kind='daily-coherent-backup';status='verified';utc=[DateTimeOffset]::UtcNow.ToString('o');manifest_sha256=(Get-FileHash $manifestPath).Hash.ToLowerInvariant();restore_executed=$false;independent_disk=$false}
    $receipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'verified.json')
    [pscustomobject]@{status='verified';directory=$root;restore_executed=$false}
}
Export-ModuleMember -Function Get-ProjectBackupStatus,Get-ProjectDailyBackupInputs,Invoke-ProjectDailyBackup
