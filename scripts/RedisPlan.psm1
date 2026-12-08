function Assert-ProjectRedisSingleTestOutput {
    param([string]$Text,[int]$ExitCode,
          [ValidateSet('test_prepare_fresh_counter_aof_memory_and_ttl','test_after_recreation_same_storage_counter_and_ttl_not_reset')][string]$Method)
    $id='redis_persistence_scenarios.RedisPersistenceAcceptance.'+$Method
    $line='(?m)^'+[regex]::Escape($Method+' ('+$id+') ... ok')+'[ \t\r]*$'
    if($ExitCode -ne 0 -or [regex]::Matches($Text,$line).Count -ne 1 -or
       [regex]::Matches($Text,'(?m)^Ran 1 test in [0-9.]+s[ \t\r]*$').Count -ne 1 -or
       [regex]::Matches($Text,'(?m)^OK[ \t\r]*$').Count -ne 1 -or
       $Text -match '(?im)\b(skipped|FAILED|ERROR|expected failure|unexpected success)\b' -or
       [regex]::Matches($Text,'(?m)^test_\w+ \(').Count -ne 1){throw 'Exactly one real named passing Redis test is required; zero/skipped/failure is not proof.'}
    @{test_id=$id;count=1;passed=$true}
}

function Assert-ProjectRedisTestSelection {
    param([string]$PythonPath,[string]$RunnerPath)
    $code=@'
import ast,json,pathlib,sys
p=pathlib.Path(sys.argv[1]); tree=ast.parse(p.read_text(encoding="utf-8-sig"))
names=["test_prepare_fresh_counter_aof_memory_and_ttl","test_after_recreation_same_storage_counter_and_ttl_not_reset"]
classes=[n for n in tree.body if isinstance(n,ast.ClassDef) and n.name=="RedisPersistenceAcceptance"]
assert len(classes)==1 and not classes[0].decorator_list
for name in names:
    methods=[n for n in classes[0].body if isinstance(n,ast.FunctionDef) and n.name==name]
    assert len(methods)==1 and not methods[0].decorator_list
print(json.dumps({"before":names[0],"after":names[1]}))
'@
    $out=@(& $PythonPath -c $code $RunnerPath)
    if($LASTEXITCODE -ne 0){throw 'Redis QA AST selector preflight failed; no counter may be created.'}
    ($out-join "`n")|ConvertFrom-Json
}

function Get-ProjectRedisContext {
    param([ValidateSet('development','acceptance','isolated-qa')][string]$Environment,[string]$QaId='')
    $runtime=Join-Path (Split-Path -Parent (Get-ProjectRoot)) '.local-runtime'
    if($Environment -eq 'isolated-qa'){
        $qa=Get-ProjectQaContext -QaId $QaId
        return @{project=$qa.project;storage_type='bind';storage_source=(Join-Path $qa.root 'redis');plan_root=(Join-Path $qa.root 'evidence');writers=@('backend','mail-worker','platform-worker');qa=$true}
    }
    if($QaId){throw 'Redis QA id cannot select shared infrastructure.'}
    $project=if($Environment -eq 'acceptance'){'tfm-inc001-acceptance'}else{'tfm-inc001-local'}
    $writers=if($Environment -eq 'acceptance'){@('backend','mail-worker','platform-worker')}else{@('backend','backend-private','mail-worker','platform-worker')}
    @{project=$project;storage_type='volume';storage_source=($project+'_redis_data');plan_root=(Join-Path $runtime 'backups');writers=$writers;qa=$false}
}

function Assert-ProjectRedisMetadata {
    param([Parameter(Mandatory)]$Metadata,[Parameter(Mandatory)]$Context)
    if($Metadata.project -cne $Context.project -or $Metadata.service -cne 'redis' -or
       $Metadata.container -cne ($Context.project+'-redis-1') -or $Metadata.container_id -cnotmatch '^[a-f0-9]{64}$' -or
       $Metadata.image_id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
       $Metadata.image_ref -cnotmatch '^redis:[A-Za-z0-9._-]+@sha256:[a-f0-9]{64}$' -or
       @($Metadata.networks).Count -ne 1 -or $Metadata.networks[0] -cne ($Context.project+'_local') -or
       $Metadata.published_ports -ne 0 -or $Metadata.mount_count -ne 1 -or
       $Metadata.storage.target -cne '/data' -or -not $Metadata.storage.writable -or
       $Metadata.storage.type -cne $Context.storage_type){throw 'Redis metadata is not the exact owned isolated target.'}
    if($Context.storage_type -eq 'bind'){
        $source=[IO.Path]::GetFullPath([string]$Metadata.storage.source)
        if($source -cne [IO.Path]::GetFullPath($Context.storage_source)){throw 'Redis bind escaped the reviewed QA root.'}
        $ancestor=$source
        while($ancestor){
            if((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Redis bind ancestor is a link.'}
            $ancestor=Split-Path -Parent $ancestor
        }
    }elseif($Metadata.storage.source -cne $Context.storage_source){throw 'Redis must preserve the exact existing named AOF volume.'}
    if($Metadata.aof_enabled -ne 1 -or $Metadata.appendfsync -notin @('always','everysec') -or $Metadata.aof_last_write_status -cne 'ok' -or
       $Metadata.aof_rewrite_in_progress -ne 0 -or $Metadata.policy -cne 'noeviction' -or
       [long]$Metadata.used_memory -le 0 -or [long]$Metadata.used_memory -gt 100663296 -or
       [string]$Metadata.key_count -notmatch '^\d+$'){throw 'Redis AOF/policy/headroom preflight failed.'}
    $observed=[DateTimeOffset]::Parse([string]$Metadata.observed_at_utc)
    $age=([DateTimeOffset]::UtcNow-$observed).TotalSeconds
    if($age -lt -5 -or $age -gt 300){throw 'Redis metadata must be freshly observed within five minutes.'}
    $allowed=@('redis-server','--appendonly','yes','--appendfsync','always','everysec','--maxmemory','128mb','134217728','--maxmemory-policy','noeviction')
    if(@($Metadata.saved_command|Where-Object {$_ -notin $allowed}).Count -or
       'redis-server' -notin $Metadata.saved_command -or '--appendonly' -notin $Metadata.saved_command -or 'yes' -notin $Metadata.saved_command){throw 'Redis command is not the reviewed AOF command.'}
    if(@($Metadata.writers).Count -ne $Context.writers.Count){throw 'Redis writer inventory incomplete.'}
    foreach($role in $Context.writers){
        $writer=@($Metadata.writers|Where-Object service -ceq $role)
        if($writer.Count -ne 1 -or $writer[0].container_id -cnotmatch '^[a-f0-9]{64}$' -or $writer[0].project -cne $Context.project){throw 'Redis writer labels/IDs mismatch.'}
    }
}

function New-ProjectRedisRecreationPlan {
    param([Parameter(Mandatory)]$Metadata,[ValidateSet('development','acceptance','isolated-qa')][string]$Environment,[string]$QaId='')
    $context=Get-ProjectRedisContext -Environment $Environment -QaId $QaId
    Assert-ProjectRedisMetadata -Metadata $Metadata -Context $context
    [pscustomobject]@{
        version=1;mode='plan-only';execution_enabled=$false;action='recreate-only-owned-redis-preserve-aof'
        environment=$Environment;qa_id=$QaId;project=$context.project;container=$Metadata.container;previous_container_id=$Metadata.container_id
        image_id=$Metadata.image_id;image_ref=$Metadata.image_ref;storage=$Metadata.storage;network=$Metadata.networks[0]
        command=@('redis-server','--appendonly','yes','--appendfsync',$Metadata.appendfsync,'--maxmemory','134217728','--maxmemory-policy','noeviction')
        appendfsync=$Metadata.appendfsync
        maxmemory_bytes=134217728;policy='noeviction';aof_enabled=$true;ports=@();flush_allowed=$false;delete_allowed=$false
        writer_ids=@($Metadata.writers|ForEach-Object {@{service=$_.service;container_id=$_.container_id}})
        adapter_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'RedisPlan.psm1')).Hash.ToLowerInvariant()
        executor_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'redis-maintenance.ps1')).Hash.ToLowerInvariant()
        qa_runner_sha256=(Get-FileHash -LiteralPath (Join-Path (Get-ProjectRoot) 'tests/integration/redis_persistence_scenarios.py')).Hash.ToLowerInvariant()
        observed_at_utc=$Metadata.observed_at_utc
        review_required=$true;writers_must_be_paused=$true;resume_writers_by_root_only=$true
        limits=@('No automatic retry/rollback/reset','Verify persistent command and canary TTL in isolated QA before any shared recreation','Expired keys may expire naturally; never extend TTL or reset rate-limit counters')
    }
}

function Assert-ProjectRedisRecreationPlan {
    param([Parameter(Mandatory)]$Plan,[Parameter(Mandatory)]$Metadata,[switch]$ForExecution)
    $context=Get-ProjectRedisContext -Environment $Plan.environment -QaId $Plan.qa_id
    Assert-ProjectRedisMetadata -Metadata $Metadata -Context $context
    if($Plan.version -ne 1 -or $Plan.mode -cne 'plan-only' -or $Plan.execution_enabled -or
       $Plan.action -cne 'recreate-only-owned-redis-preserve-aof' -or $Plan.project -cne $context.project -or
       $Plan.container -cne $Metadata.container -or $Plan.previous_container_id -cne $Metadata.container_id -or
       $Plan.image_id -cne $Metadata.image_id -or $Plan.image_ref -cne $Metadata.image_ref -or
       $Plan.storage.type -cne $Metadata.storage.type -or $Plan.storage.source -cne $Metadata.storage.source -or
       $Plan.storage.target -cne '/data' -or -not $Plan.storage.writable -or $Plan.network -cne $Metadata.networks[0] -or
       $Plan.appendfsync -cne $Metadata.appendfsync -or
       ($Plan.command -join '|') -cne ('redis-server|--appendonly|yes|--appendfsync|'+$Plan.appendfsync+'|--maxmemory|134217728|--maxmemory-policy|noeviction') -or
       $Plan.maxmemory_bytes -ne 134217728 -or $Plan.policy -cne 'noeviction' -or -not $Plan.aof_enabled -or
       @($Plan.ports).Count -or $Plan.flush_allowed -or $Plan.delete_allowed -or -not $Plan.review_required -or
       -not $Plan.writers_must_be_paused -or -not $Plan.resume_writers_by_root_only -or
       @($Plan.writer_ids).Count -ne $context.writers.Count -or
       $Plan.adapter_sha256 -cne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'RedisPlan.psm1')).Hash.ToLowerInvariant() -or
       $Plan.executor_sha256 -cne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'redis-maintenance.ps1')).Hash.ToLowerInvariant() -or
       $Plan.qa_runner_sha256 -cne (Get-FileHash -LiteralPath (Join-Path (Get-ProjectRoot) 'tests/integration/redis_persistence_scenarios.py')).Hash.ToLowerInvariant()){throw 'Redis plan changed or would alter unapproved resources.'}
    foreach($writer in $Metadata.writers){
        $expected=@($Plan.writer_ids|Where-Object service -ceq $writer.service)
        if($expected.Count -ne 1 -or $expected[0].container_id -cne $writer.container_id){throw 'Writer changed since Redis plan review.'}
        if($ForExecution -and $writer.state -cne 'exited'){throw 'Pause only reviewed application writers before Redis recreation; do not interrupt jobs.'}
    }
    $context
}

function Get-ProjectRedisMetadata {
    param([ValidateSet('development','acceptance','isolated-qa')][string]$Environment,[string]$QaId='')
    $context=Get-ProjectRedisContext -Environment $Environment -QaId $QaId
    $container=$context.project+'-redis-1'
    function Invoke-RedisMetadataDocker([string[]]$Arguments){
        $output=@(& docker @Arguments 2>&1)
        if($LASTEXITCODE -ne 0){throw 'Redis metadata unavailable; raw output withheld.'}
        $output
    }
    $identity=(Invoke-RedisMetadataDocker @('inspect','--format','{{.Id}}|{{.Image}}|{{.Config.Image}}|{{ index .Config.Labels "com.docker.compose.project" }}|{{ index .Config.Labels "com.docker.compose.service" }}',$container))-join ''
    $parts=$identity.Split('|')
    if($parts[3] -cne $context.project -or $parts[4] -cne 'redis'){throw 'Redis target label mismatch.'}
    $mounts=((Invoke-RedisMetadataDocker @('inspect','--format','{{json .Mounts}}',$container))-join [Environment]::NewLine)|ConvertFrom-Json
    $data=@($mounts|Where-Object Destination -ceq '/data')
    if($data.Count -ne 1){throw 'Redis data mount missing/ambiguous.'}
    $storage=@{type=$data[0].Type;source=$(if($data[0].Type -eq 'volume'){$data[0].Name}else{$data[0].Source});target=$data[0].Destination;writable=$data[0].RW}
    $networks=((Invoke-RedisMetadataDocker @('inspect','--format','{{json .NetworkSettings.Networks}}',$container))-join [Environment]::NewLine)|ConvertFrom-Json
    $ports=((Invoke-RedisMetadataDocker @('inspect','--format','{{json .HostConfig.PortBindings}}',$container))-join [Environment]::NewLine)|ConvertFrom-Json
    $command=((Invoke-RedisMetadataDocker @('inspect','--format','{{json .Config.Cmd}}',$container))-join [Environment]::NewLine)|ConvertFrom-Json
    $allowed=@('redis-server','--appendonly','yes','--appendfsync','always','everysec','--maxmemory','128mb','134217728','--maxmemory-policy','noeviction')
    if(@($command|Where-Object {$_ -notin $allowed}).Count){throw 'Unexpected Redis command; refuse to retain arbitrary arguments.'}
    $info=@{}
    foreach($section in @('memory','persistence')){
        foreach($line in (Invoke-RedisMetadataDocker @('exec',$container,'redis-cli','--raw','INFO',$section))){
            if($line -match '^([a-z_]+):(.+)$' -and $matches[1] -in @('used_memory','maxmemory','maxmemory_policy','aof_enabled','aof_last_write_status','aof_rewrite_in_progress')){$info[$matches[1]]=$matches[2].Trim()}
        }
    }
    $keys=[long]((Invoke-RedisMetadataDocker @('exec',$container,'redis-cli','--raw','DBSIZE'))-join '')
    $fsync=@(Invoke-RedisMetadataDocker @('exec',$container,'redis-cli','--raw','CONFIG','GET','appendfsync'))
    if($fsync.Count -ne 2 -or $fsync[0] -cne 'appendfsync' -or $fsync[1] -notin @('always','everysec')){throw 'Redis fsync setting is unavailable or unsafe.'}
    $writers=@(foreach($role in $context.writers){
        $value=(Invoke-RedisMetadataDocker @('inspect','--format','{{.Id}}|{{.State.Status}}|{{ index .Config.Labels "com.docker.compose.project" }}|{{ index .Config.Labels "com.docker.compose.service" }}',($context.project+'-'+$role+'-1')))-join ''
        $fields=$value.Split('|')
        if($fields[2] -cne $context.project -or $fields[3] -cne $role){throw 'Redis writer label mismatch.'}
        @{service=$role;container_id=$fields[0];state=$fields[1];project=$fields[2]}
    })
    $metadata=[pscustomobject]@{project=$context.project;service='redis';container=$container;container_id=$parts[0];image_id=$parts[1];image_ref=$parts[2];storage=$storage;mount_count=@($mounts).Count;networks=@($networks.PSObject.Properties.Name);published_ports=$(if($ports){@($ports.PSObject.Properties).Count}else{0});saved_command=@($command);used_memory=[long]$info.used_memory;maxmemory=[long]$info.maxmemory;policy=$info.maxmemory_policy;aof_enabled=[int]$info.aof_enabled;appendfsync=$fsync[1];aof_last_write_status=$info.aof_last_write_status;aof_rewrite_in_progress=[int]$info.aof_rewrite_in_progress;key_count=$keys;writers=$writers;observed_at_utc=[DateTimeOffset]::UtcNow.ToString('o')}
    Assert-ProjectRedisMetadata -Metadata $metadata -Context $context
    $metadata
}

function Assert-ProjectRedisPlanPath {
    param([Parameter(Mandatory)][string]$Path,[Parameter(Mandatory)]$Context)
    $resolved=[IO.Path]::GetFullPath($Path)
    $root=[IO.Path]::GetFullPath($Context.plan_root)
    if(-not $resolved.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Redis plan/evidence path is outside the owned runtime root.'}
    if(-not $Context.qa){
        $relative=[IO.Path]::GetRelativePath($root,$resolved)
        if(($relative -split '[\\/]')[0] -cnotmatch '^redis-maintenance-[a-f0-9]{32}$'){throw 'Shared Redis maintenance requires a new exclusive redis-maintenance GUID directory.'}
    }
    $ancestor=Split-Path -Parent $resolved
    while($ancestor){
        if((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Redis plan/evidence ancestor is a link.'}
        $ancestor=Split-Path -Parent $ancestor
    }
    $resolved
}

function Assert-ProjectRedisRecreatedState {
    param([Parameter(Mandatory)]$Plan,[Parameter(Mandatory)]$Metadata,[switch]$RequirePaused)
    $context=Get-ProjectRedisContext -Environment $Plan.environment -QaId $Plan.qa_id
    Assert-ProjectRedisMetadata -Metadata $Metadata -Context $context
    if($Metadata.container_id -ceq $Plan.previous_container_id -or $Metadata.image_id -cne $Plan.image_id -or
       $Metadata.image_ref -cne $Plan.image_ref -or $Metadata.storage.type -cne $Plan.storage.type -or
       $Metadata.storage.source -cne $Plan.storage.source -or $Metadata.networks[0] -cne $Plan.network -or
       ($Metadata.saved_command -join '|') -cne ($Plan.command -join '|') -or
       $Metadata.maxmemory -ne 134217728 -or $Metadata.appendfsync -cne $Plan.appendfsync -or $Metadata.policy -cne 'noeviction' -or
       $Plan.adapter_sha256 -cne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'RedisPlan.psm1')).Hash.ToLowerInvariant()){throw 'Recreated Redis does not have the reviewed persistent command/image/AOF.'}
    foreach($writer in $Metadata.writers){
        $old=@($Plan.writer_ids|Where-Object service -ceq $writer.service)
        if($old.Count -ne 1 -or $old[0].container_id -cne $writer.container_id){throw 'Application writer was recreated during Redis-only maintenance.'}
        if($RequirePaused -and $writer.state -cne 'exited'){throw 'Reviewed writers must remain paused throughout Redis maintenance/restart proof.'}
    }
}

Export-ModuleMember -Function Get-ProjectRedisContext,New-ProjectRedisRecreationPlan,Assert-ProjectRedisRecreationPlan,Get-ProjectRedisMetadata,Assert-ProjectRedisMetadata,Assert-ProjectRedisPlanPath,Assert-ProjectRedisRecreatedState,Assert-ProjectRedisSingleTestOutput,Assert-ProjectRedisTestSelection
