[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('redis-plan','redis-recreate','redis-verify')][string]$Action,
      [ValidateSet('development','acceptance','isolated-qa')][string]$Environment='isolated-qa',
      [string]$QaId='', [Parameter(Mandatory)][string]$RedisPlanPath,
      [string]$ReviewedPlanSha256='', [string]$RedisQaProofPath='', [switch]$RestartForProof)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
Import-Module (Join-Path $PSScriptRoot 'RedisPlan.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'Evidence.psm1') -Force
$context=Get-ProjectRedisContext -Environment $Environment -QaId $QaId
$path=Assert-ProjectRedisPlanPath -Path $RedisPlanPath -Context $context
function Invoke-RedisMaintenanceDocker([string[]]$Arguments){
    $output=@(& docker @Arguments 2>&1)
    if($LASTEXITCODE -ne 0){throw 'Redis maintenance step failed; raw private output withheld. No automatic retry.'}
    $output
}
function Save-RedisMaintenanceJson([string]$Target,$Value){
    $null=Assert-ProjectRedisPlanPath -Path $Target -Context $context
    $stream=[IO.File]::Open($Target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
    try{$bytes=[Text.UTF8Encoding]::new($false).GetBytes(($Value|ConvertTo-Json -Depth 12));$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
}
if($Action -eq 'redis-plan'){
    if(Test-Path -LiteralPath $path){throw 'Redis plan already exists; keep reviewed originals.'}
    $parent=Split-Path -Parent $path
    $null=New-Item -ItemType Directory -Force -Path $parent
    $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetAccessRuleProtection($true,$false)
    foreach($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
    Set-Acl -LiteralPath $parent -AclObject $acl
    $metadata=Get-ProjectRedisMetadata -Environment $Environment -QaId $QaId
    $plan=New-ProjectRedisRecreationPlan -Metadata $metadata -Environment $Environment -QaId $QaId
    Save-RedisMaintenanceJson $path $plan
    Save-RedisMaintenanceJson ($path+'.metadata.json') $metadata
    [pscustomobject]@{status='plan-only';plan=$path;sha256=(Get-FileHash $path).Hash.ToLowerInvariant();project=$plan.project;storage=$plan.storage;image=$plan.image_ref;runtime_changed=$false}|ConvertTo-Json -Depth 5
    return
}
if($ReviewedPlanSha256 -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() -cne $ReviewedPlanSha256){throw 'Exact reviewed Redis plan SHA256 required.'}
$plan=Get-Content -LiteralPath $path -Raw|ConvertFrom-Json
if($plan.environment -cne $Environment -or $plan.qa_id -cne $QaId){throw 'Redis plan cannot switch environment.'}
if($RestartForProof -and (-not $context.qa -or $Action -ne 'redis-recreate')){throw 'Extra restart proof is isolated QA only and belongs to the reviewed recreation window.'}
if($Action -eq 'redis-recreate'){
    $metadata=Get-ProjectRedisMetadata -Environment $Environment -QaId $QaId
    $null=Assert-ProjectRedisRecreationPlan -Plan $plan -Metadata $metadata -ForExecution
    if(-not $context.qa){
        $qaContext=Get-ProjectRedisContext -Environment isolated-qa -QaId 63356fc05c24
        $proofPath=Assert-ProjectRedisPlanPath -Path $RedisQaProofPath -Context $qaContext
        $proof=Get-Content -LiteralPath $proofPath -Raw|ConvertFrom-Json
        $record=Get-Content -LiteralPath ($proofPath+'.record.json') -Raw|ConvertFrom-Json
        $ledger=@(Get-Content -LiteralPath (Join-Path (Get-ProjectRoot) '.artifacts/executions.jsonl')|Where-Object {-not [string]::IsNullOrWhiteSpace($_)}|ForEach-Object {$_|ConvertFrom-Json})
        $run=@($ledger|Where-Object run_id -ceq $record.run_id)
        if($run.Count -ne 1 -or $run[0].result -cne 'passed' -or -not $run[0].source_stable -or
           $run[0].runtime_project -cne $qaContext.project -or $run[0].tested_scope.sha256 -cne (Get-ProjectFingerprint Root).sha256 -or
           $run[0].redis_provenance.proof_sha256 -cne (Get-FileHash $proofPath).Hash.ToLowerInvariant()){throw 'Shared Redis requires the actual current passed QA ledger, not a standalone proof envelope.'}
        if($proof.status -cne 'passed' -or $proof.project -cne $qaContext.project -or -not $proof.restart_proven -or
           -not $proof.counter_and_ttl_verified -or $proof.adapter_sha256 -cne $plan.adapter_sha256 -or
           $proof.contract_sha256 -cne (Get-FileHash (Join-Path (Get-ProjectRoot) 'contracts/access.openapi.json')).Hash.ToLowerInvariant() -or
           $proof.application_sha256 -cne (Get-ProjectFingerprint Application).sha256){throw 'Current actual isolated-QA persistence/restart proof required before shared Redis recreation.'}
    }
    $composeArgs=@(Get-ProjectComposeArguments -Environment $Environment -QaId $QaId)
    $override=$path+'.compose.yaml'
    if(Test-Path $override){throw 'Redis attempt/override already exists; review a fresh plan instead of retrying.'}
    $lines=@('services:','  redis:',('    image: "'+$plan.image_ref+'"'),'    build: !reset null','    ports: !reset []','    secrets: !reset []','    networks: !override [local]',('    command: [redis-server, --appendonly, "yes", --appendfsync, "'+$plan.appendfsync+'", --maxmemory, "134217728", --maxmemory-policy, noeviction]'),'    volumes: !override')
    if($plan.storage.type -eq 'bind'){
        $lines+=@('      - type: bind',('        source: "'+$plan.storage.source.Replace('\','/')+'"'),'        target: /data')
    }else{
        $lines+=@('      - type: volume','        source: redis_maintenance_aof','        target: /data','volumes:','  redis_maintenance_aof:','    external: true',('    name: "'+$plan.storage.source+'"'))
    }
    [IO.File]::WriteAllText($override,($lines -join [Environment]::NewLine),[Text.UTF8Encoding]::new($false))
    $composeArgs+=@('--file',$override)
    $effective=((Invoke-RedisMaintenanceDocker (@($composeArgs)+@('config','--format','json')))-join [Environment]::NewLine)|ConvertFrom-Json
    $service=$effective.services.redis
    if($service.image -cne $plan.image_ref -or ($service.command -join '|') -cne ($plan.command -join '|') -or
       $service.ports -or $service.secrets -or $service.build -or @($service.volumes).Count -ne 1 -or
       $service.volumes[0].target -cne '/data' -or $service.volumes[0].type -cne $plan.storage.type -or
       @($service.networks.PSObject.Properties).Count -ne 1 -or
       $effective.networks.local.name -cne $plan.network -or -not $effective.networks.local.internal){throw 'Effective Redis configuration differs from reviewed persistent plan.'}
    if($plan.storage.type -eq 'bind'){
        if([IO.Path]::GetFullPath($service.volumes[0].source) -cne [IO.Path]::GetFullPath($plan.storage.source)){throw 'Redis effective bind changed.'}
    }elseif($effective.volumes.redis_maintenance_aof.name -cne $plan.storage.source -or -not $effective.volumes.redis_maintenance_aof.external){throw 'Redis must reuse the exact external existing volume.'}
    $image=(Invoke-RedisMaintenanceDocker @('image','inspect','--format','{{.Id}}',$plan.image_ref))-join ''
    if($image -cne $plan.image_id){throw 'Local Redis image no longer equals the exact reviewed image.'}
    Save-RedisMaintenanceJson ($path+'.preflight.json') $metadata
    $backup=$path+'.aof-before'
    $null=Assert-ProjectRedisPlanPath -Path (Join-Path $backup 'inventory.json') -Context $context
    if(Test-Path $backup){throw 'AOF backup destination exists; never overwrite.'}
    $oldStopped=$false;$recreationStarted=$false
    try{
        $null=Invoke-RedisMaintenanceDocker @('stop',$plan.previous_container_id)
        $oldStopped=$true
        $null=New-Item -ItemType Directory -Path $backup
        $null=Invoke-RedisMaintenanceDocker @('cp',($plan.container+':/data/.'),$backup)
        $inventory=@(Get-ChildItem $backup -Recurse -File|ForEach-Object {@{path=[IO.Path]::GetRelativePath($backup,$_.FullName);bytes=$_.Length;sha256=(Get-FileHash $_.FullName).Hash.ToLowerInvariant()}})
        if(-not $inventory.Count){throw 'Cleanly stopped AOF backup is empty; no recreation.'}
        Save-RedisMaintenanceJson ($path+'.aof-inventory.json') $inventory
        $recreationStarted=$true
        $null=Invoke-RedisMaintenanceDocker (@($composeArgs)+@('up','--detach','--no-deps','--no-build','--pull','never','--force-recreate','--wait','--wait-timeout','120','redis'))
        $after=Get-ProjectRedisMetadata -Environment $Environment -QaId $QaId
        Assert-ProjectRedisRecreatedState -Plan $plan -Metadata $after -RequirePaused
        if($RestartForProof){
            $null=Invoke-RedisMaintenanceDocker @('restart',$after.container_id)
            $ready=$false
            for($attempt=0;$attempt -lt 30;$attempt++){
                try{$pong=@(& docker exec $after.container_id redis-cli ping 2>&1);$code=$LASTEXITCODE}
                catch [System.Management.Automation.NativeCommandExitException]{$code=$_.Exception.ExitCode;$pong=@()}
                if($code -eq 0 -and ($pong -join '') -ceq 'PONG'){$ready=$true;break}
                if($code -notin @(0,1)){throw 'Non-transient Redis restart probe failure.'}
                Start-Sleep -Seconds 1
            }
            if(-not $ready){throw 'Redis restart did not become ready within the bounded probe.'}
            $after=Get-ProjectRedisMetadata -Environment $Environment -QaId $QaId
            Assert-ProjectRedisRecreatedState -Plan $plan -Metadata $after -RequirePaused
        }
        Save-RedisMaintenanceJson ($path+'.recreated.json') @{status='passed';plan_sha256=$ReviewedPlanSha256;metadata=$after;restart_proven=[bool]$RestartForProof;other_services_controlled=$false;writers_left_paused=$true;flush_or_reset=$false}
    }finally{
        if($oldStopped -and -not $recreationStarted){
            # Backup failure before replacement: resume only the same unchanged Redis.
            $null=Invoke-RedisMaintenanceDocker @('start',$plan.previous_container_id)
        }
    }
    Write-Output 'Only reviewed Redis recreated; same AOF/image, persistent128/noeviction. Writers remain paused for Root coordination.'
    return
}
$actual=Get-ProjectRedisMetadata -Environment $Environment -QaId $QaId
Assert-ProjectRedisRecreatedState -Plan $plan -Metadata $actual
$execution=Get-Content -LiteralPath ($path+'.recreated.json') -Raw|ConvertFrom-Json
if($execution.plan_sha256 -cne $ReviewedPlanSha256 -or $execution.metadata.container_id -cne $actual.container_id){throw 'Redis verification lacks exact recorded recreation.'}
if($context.qa){
    if(-not $execution.restart_proven){throw 'QA must prove persistent configuration through the explicitly reviewed restart.'}
    $python=Join-Path (Get-ProjectRoot) 'backend/.venv/Scripts/python.exe'
    $runner=Join-Path (Get-ProjectRoot) 'tests/integration/redis_persistence_scenarios.py'
    $methods=Assert-ProjectRedisTestSelection -PythonPath $python -RunnerPath $runner
    $savedPhase=$env:INC001_REDIS_PERSISTENCE_PHASE;$savedMax=$env:INC001_REDIS_EXPECTED_MAXMEMORY;$savedFsync=$env:INC001_REDIS_EXPECTED_APPENDFSYNC
    try{
        $env:INC001_REDIS_PERSISTENCE_PHASE='after-recreation';$env:INC001_REDIS_EXPECTED_MAXMEMORY='134217728';$env:INC001_REDIS_EXPECTED_APPENDFSYNC=$plan.appendfsync
        Invoke-EvidencedCheck -Suite redis-persistence-verify -Scope Root -Environment isolated-qa -RuntimeProject $context.project -CommandIds redis-aof-persistence,redis-restart-cap -RedisProofPath ($path+'.proof.json') -Check {
            # Existing QA's actual after-phase, never a synthetic success envelope.
            $log=$path+'.after-phase.log'
            if(Test-Path -LiteralPath $log){throw 'Existing phase output retained; refuse to overwrite.'}
            & $python -m unittest discover -v -s (Join-Path (Get-ProjectRoot) 'tests/integration') -p redis_persistence_scenarios.py -k $methods.after *> $log
            $test=Assert-ProjectRedisSingleTestOutput -Text (Get-Content -LiteralPath $log -Raw) -ExitCode $LASTEXITCODE -Method $methods.after
            $proof=@{status='passed';project=$context.project;restart_proven=$true;counter_and_ttl_verified=$true;plan_sha256=$ReviewedPlanSha256;adapter_sha256=$plan.adapter_sha256;executor_sha256=$plan.executor_sha256;qa_runner_sha256=$plan.qa_runner_sha256;contract_sha256=(Get-FileHash (Join-Path (Get-ProjectRoot) 'contracts/access.openapi.json')).Hash.ToLowerInvariant();application_sha256=(Get-ProjectFingerprint Application).sha256;redis_image_id=$actual.image_id;storage=$actual.storage;metadata=$actual}
            $proof.actual_test_id=$test.test_id;$proof.actual_test_count=$test.count;$proof.actual_test_output_sha256=(Get-FileHash -LiteralPath $log).Hash.ToLowerInvariant()
            Save-RedisMaintenanceJson ($path+'.proof.json') $proof
        }
        $entry=Get-Content -LiteralPath (Join-Path (Get-ProjectRoot) '.artifacts/executions.jsonl') -Tail 1|ConvertFrom-Json
        if($entry.suite -cne 'redis-persistence-verify' -or $entry.result -cne 'passed' -or $entry.runtime_project -cne $context.project){throw 'QA Redis passed ledger not found; no shared proof record.'}
        Save-RedisMaintenanceJson ($path+'.proof.json.record.json') @{run_id=$entry.run_id;proof_sha256=(Get-FileHash ($path+'.proof.json')).Hash.ToLowerInvariant()}
    }finally{$env:INC001_REDIS_PERSISTENCE_PHASE=$savedPhase;$env:INC001_REDIS_EXPECTED_MAXMEMORY=$savedMax;$env:INC001_REDIS_EXPECTED_APPENDFSYNC=$savedFsync}
}else{
    Save-RedisMaintenanceJson ($path+'.verified.json') @{status='passed';metadata=$actual;plan_sha256=$ReviewedPlanSha256;extra_live_restart=$false}
}
Write-Output 'Persistent command, image and same AOF verified; Root resumes only the reviewed existing writers.'
