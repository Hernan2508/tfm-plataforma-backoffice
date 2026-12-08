Import-Module (Join-Path $PSScriptRoot 'Project.psm1')

function Get-ProjectDailyInventory {
    param([string]$Path)
    $root=Get-ProjectRoot
    if(-not $Path){$Path=Join-Path $root '.artifacts/daily-runtime.json'}
    $pathFull=[IO.Path]::GetFullPath($Path)
    $owned=(Join-Path $root '.artifacts')+[IO.Path]::DirectorySeparatorChar
    if(-not $pathFull.StartsWith($owned,[StringComparison]::OrdinalIgnoreCase)){throw 'Daily inventory must be an owned release artifact.'}
    $p=Get-Content -LiteralPath $pathFull -Raw|ConvertFrom-Json
    $roles=@('postgres','redis','mailpit','backend','backend-private','mail-worker','platform-worker','frontend')
    if($p.kind -cne 'released-daily-runtime-inventory' -or $p.project -cne 'tfm-inc001-local' -or
       @($p.containers).Count -ne 8 -or (($p.containers.service|Sort-Object)-join '|') -cne (($roles|Sort-Object)-join '|') -or
       @($p.containers.id|Select-Object -Unique).Count -ne 8 -or $p.contract_sha256 -cne (Get-FileHash (Join-Path $root 'contracts/access.openapi.json')).Hash.ToLowerInvariant()){
        throw 'Daily start requires the exact released8-role demo inventory; never QA/acceptance or an unreviewed topology.'
    }
    $release=[IO.Path]::GetFullPath($p.release_record.path)
    if(-not $release.StartsWith($owned,[StringComparison]::OrdinalIgnoreCase) -or
       (Get-FileHash $release).Hash.ToLowerInvariant() -cne $p.release_record.sha256){throw 'Actual daily release record missing/changed.'}
    $r=Get-Content $release -Raw|ConvertFrom-Json
    if($r.kind -cne 'resource-runtime-release' -or $r.status -cne 'passed' -or $r.project -cne $p.project){throw 'Daily start cannot certify or deploy a new release.'}
    foreach($item in $p.containers){
        if($item.id -cnotmatch '^[a-f0-9]{64}$' -or $item.image -cnotmatch '^sha256:[a-f0-9]{64}$' -or
           $item.name -cne ($p.project+'-'+$item.service+'-1')){throw 'Exact immutable existing container identities required.'}
        $released=@($r.containers|Where-Object service -ceq $item.service)
        if($released.Count -ne 1 -or $released[0].id -cne $item.id -or $released[0].image -cne $item.image){throw 'Daily inventory differs from actual published release.'}
    }
    $p
}

function Get-ProjectDailyMetadata {
    param($Inventory)
    $format='{"id":{{json .Id}},"image":{{json .Image}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"status":{{json .State.Status}},"health":{{json .State.Health.Status}},"mounts":{{json .Mounts}},"ports":{{json .HostConfig.PortBindings}}}'
    @(foreach($item in $Inventory.containers){
        $raw=& docker inspect --format $format $item.id
        if($LASTEXITCODE -ne 0){throw 'Existing daily container missing; no recreation permitted.'}
        $actual=$raw|ConvertFrom-Json
        if($actual.id -cne $item.id -or $actual.image -cne $item.image -or $actual.project -cne 'tfm-inc001-local' -or
           $actual.service -cne $item.service -or $actual.status -notin @('running','exited')){throw 'Daily identity/state changed; Root review required.'}
        foreach($key in @('mounts','ports')){if(($actual.$key|ConvertTo-Json -Depth 18 -Compress) -cne ($item.$key|ConvertTo-Json -Depth 18 -Compress)){throw 'Daily storage/port configuration differs from release.'}}
        $actual
    })
}

function Start-ProjectDailyExisting {
    param([string]$Path)
    $p=Get-ProjectDailyInventory -Path $Path
    $before=@(Get-ProjectDailyMetadata -Inventory $p)
    Import-Module (Join-Path $PSScriptRoot 'DailyBackup.psm1') -Force
    $backupStatus=Get-ProjectBackupStatus
    foreach($role in @('postgres','redis','mailpit','backend','backend-private','mail-worker','platform-worker','frontend')){
        if ($role -ceq 'backend' -and $backupStatus.due) {
            $writers=@($before | Where-Object service -in @('backend','backend-private','mail-worker','platform-worker'))
            if (@($writers | Where-Object status -ne exited).Count -eq 0) {
                try { $null=Invoke-ProjectDailyBackup -Inventory $p; $backupStatus=Get-ProjectBackupStatus }
                catch { Write-Warning 'No se completó el respaldo automático. Comprueba backup-status; los archivos incompletos se conservan y el arranque continúa.' }
            } else { Write-Warning 'Respaldo pendiente de ventana sin escritores. No se interrumpieron las aplicaciones activas.' }
        }
        $item=$p.containers|Where-Object service -ceq $role
        $current=$before|Where-Object service -ceq $role
        if($current.status -ceq 'exited'){
            $null=& docker start $item.id
            if($LASTEXITCODE -ne 0){throw 'Existing daily start failed; no automatic recreate/rollback.'}
        }
        $deadline=[DateTimeOffset]::UtcNow.AddSeconds(150)
        do{
            $health=& docker inspect --format '{{.State.Health.Status}}' $item.id
            if($LASTEXITCODE -ne 0){throw 'Daily health observation failed.'}
            if($health -ceq 'healthy'){break}
            Start-Sleep -Milliseconds 1000
        }while([DateTimeOffset]::UtcNow -lt $deadline)
        if($health -cne 'healthy'){throw 'Daily role not healthy; no dependent role started.'}
    }
    $after=@(Get-ProjectDailyMetadata -Inventory $p)
    [ordered]@{kind='existing-released-daily-start-not-deployment-or-tests';status='passed';project=$p.project;roles=8;containers=$after;new_containers=0;builds=0;migrations=0;QA_acceptance_actions=0}
}
Export-ModuleMember -Function Get-ProjectDailyInventory,Get-ProjectDailyMetadata,Start-ProjectDailyExisting
