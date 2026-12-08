Import-Module (Join-Path $PSScriptRoot 'RedisPlan.psm1')

function Assert-ProjectRedisContinuitySnapshot {
    # Pure comparison. This is NOT a new AOF/counter/restart test.
    param([object[]]$Anchors,[object[]]$Observations)
    $environments=@('acceptance','development','isolated-qa')
    if($Anchors.Count -ne 3 -or $Observations.Count -ne 3 -or
       @($Anchors.environment|Select-Object -Unique).Count -ne 3 -or
       @($Observations.environment|Select-Object -Unique).Count -ne 3){throw 'Exactly three unique historical/current Redis instances required.'}
    foreach($environment in $environments){
        $a=@($Anchors|Where-Object environment -ceq $environment)
        $o=@($Observations|Where-Object environment -ceq $environment)
        if($a.Count -ne 1 -or $o.Count -ne 1 -or $a[0].artifact_sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Missing exact historical/current environment.'}
        $old=$a[0].metadata;$now=$o[0].metadata
        $context=if($environment -ceq 'isolated-qa'){Get-ProjectRedisContext -Environment isolated-qa -QaId 63356fc05c24}else{Get-ProjectRedisContext -Environment $environment}
        if($now.project -cne $context.project -or $now.service -cne 'redis' -or $now.container -cne ($context.project+'-redis-1') -or
           $now.container_id -cnotmatch '^[a-f0-9]{64}$' -or $now.image_id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
           $now.image_ref -cnotmatch '^redis:[^@]+@sha256:[a-f0-9]{64}$' -or
           @($now.networks).Count -ne 1 -or $now.networks[0] -cne ($context.project+'_local') -or
           $now.mount_count -ne 1 -or $now.published_ports -ne 0){throw 'Observed Redis is not exact owned context.'}
        foreach($key in @('container_id','image_id','image_ref','project','container')){if($now.$key -cne $old.$key){throw 'Redis identity/image changed since actual persistence evidence.'}}
        foreach($key in @('type','source','target','writable')){if($now.storage.$key -cne $old.storage.$key){throw 'Historical AOF storage changed.'}}
        if($now.storage.type -cne $context.storage_type -or $now.storage.target -cne '/data' -or -not $now.storage.writable){throw 'AOF storage is not the owned existing writable mount.'}
        if($context.storage_type -ceq 'bind'){
            if([IO.Path]::GetFullPath($now.storage.source) -cne [IO.Path]::GetFullPath($context.storage_source)){throw 'QA AOF bind escaped reviewed root.'}
        }elseif($now.storage.source -cne $context.storage_source){throw 'Shared AOF volume changed.'}
        if(($now.saved_command-join '|') -cne ($old.saved_command-join '|') -or
           ($now.saved_command-join '|') -cne 'redis-server|--appendonly|yes|--appendfsync|everysec|--maxmemory|134217728|--maxmemory-policy|noeviction' -or
           $now.maxmemory -ne 134217728 -or $now.policy -cne 'noeviction' -or $now.aof_enabled -ne 1 -or
           $now.appendfsync -cne 'everysec' -or $now.aof_last_write_status -cne 'ok' -or $now.aof_rewrite_in_progress -ne 0 -or
           $now.used_memory -le 0 -or $now.used_memory -gt 100663296 -or $now.key_count -lt 0){throw 'Persistent configuration/AOF/headroom differs; continuity cannot be claimed.'}
        if($now.observed_at_utc -isnot [DateTime] -and $now.observed_at_utc -isnot [DateTimeOffset]){
            $null=[DateTimeOffset]::Parse([string]$now.observed_at_utc,[Globalization.CultureInfo]::InvariantCulture)
        }
    }
    $true
}

function Get-ProjectRedisContinuityAnchors {
    $root=Get-ProjectRoot
    $qaPath=Join-Path (Split-Path -Parent $root) '.local-runtime/qa/63356fc05c24/evidence/redis-maintenance-df31765c14f24c73a997d09d528129c9/redis110-plan.json.proof.json'
    $qaSha='62c5140e600ec8447f49c3c167826b9ad25f3c2591f8edc4b2fb542fcce8761c'
    if((Get-FileHash $qaPath).Hash.ToLowerInvariant() -cne $qaSha){throw 'Original actual QA proof changed.'}
    $proof=Get-Content $qaPath -Raw|ConvertFrom-Json
    $rows=@(Get-Content (Join-Path $root '.artifacts/executions.jsonl')|Where-Object {-not[string]::IsNullOrWhiteSpace($_)}|ForEach-Object {$_|ConvertFrom-Json})
    $run=@($rows|Where-Object run_id -ceq '3cbf63e8-930d-4b3b-ae13-fc5d31e24cec')
    if($run.Count -ne 1 -or $run[0].result -cne 'passed' -or -not $run[0].source_stable -or
       $run[0].tested_scope.sha256 -cne '51520085430f99e7dc1ab0f5f1d932e9535806c8b514a590feb92d8c08324f49' -or
       $run[0].application_context.sha256 -cne '7cc4989512742b48cd526b8f4ac969b4dd2eaedbdf0b053157ecb009862cd0d5' -or
       $run[0].redis_provenance.proof_sha256 -cne $qaSha -or $proof.status -cne 'passed' -or
       $proof.actual_test_count -ne 1 -or -not $proof.restart_proven -or -not $proof.counter_and_ttl_verified){throw 'Actual historical proof/ledger provenance missing.'}
    @{environment='isolated-qa';artifact=$qaPath;artifact_sha256=$qaSha;metadata=$proof.metadata}
    $shared=@(
        @{environment='acceptance';folder='redis-maintenance-ba959ffed68e46a39f2d72564def0949';file='acceptance-final-plan.json.verified.json';sha='aeea8bf88599b1cc99137a75e22c91817c4a376a7916ed33b4e16bd5a8182f79'},
        @{environment='development';folder='redis-maintenance-98ede9e608414f41b98bf0f3b930be20';file='development-final-plan.json.verified.json';sha='cef7ccdd0d156f341d39fb941c68fe80207c971eea9bd57614f0599ef0778ec4'}
    )
    foreach($item in $shared){
        $path=Join-Path (Split-Path -Parent $root) ('.local-runtime/backups/'+$item.folder+'/'+$item.file)
        if((Get-FileHash $path).Hash.ToLowerInvariant() -cne $item.sha){throw 'Original shared verification changed.'}
        $v=Get-Content $path -Raw|ConvertFrom-Json
        if($v.status -cne 'passed' -or $v.extra_live_restart){throw 'Historical shared persistence observation invalid.'}
        @{environment=$item.environment;artifact=$path;artifact_sha256=$item.sha;metadata=$v.metadata}
    }
}

function Get-ProjectRedisContinuityReview {
    $anchors=@(Get-ProjectRedisContinuityAnchors)
    $observations=@(foreach($environment in @('acceptance','development','isolated-qa')){
        $m=if($environment -ceq 'isolated-qa'){Get-ProjectRedisMetadata -Environment isolated-qa -QaId 63356fc05c24}else{Get-ProjectRedisMetadata -Environment $environment}
        @{environment=$environment;metadata=$m}
    })
    $null=Assert-ProjectRedisContinuitySnapshot -Anchors $anchors -Observations $observations
    @{kind='historical-persistence-plus-current-read-only-continuity-review';historical_qa_run_id='3cbf63e8-930d-4b3b-ae13-fc5d31e24cec';historical_source_root='51520085430f99e7dc1ab0f5f1d932e9535806c8b514a590feb92d8c08324f49';historical_source_application='7cc4989512742b48cd526b8f4ac969b4dd2eaedbdf0b053157ecb009862cd0d5';historical_qa_proof_sha256='62c5140e600ec8447f49c3c167826b9ad25f3c2591f8edc4b2fb542fcce8761c';verifier_sha256=(Get-FileHash $PSCommandPath).Hash.ToLowerInvariant();anchors=$anchors;observations=$observations;application_sha256=(Get-ProjectFingerprint Application).sha256;contract_sha256=(Get-FileHash (Join-Path (Get-ProjectRoot) 'contracts/access.openapi.json')).Hash.ToLowerInvariant();new_counter_restart_test=$false;runtime_mutations=$false}
}
Export-ModuleMember -Function Assert-ProjectRedisContinuitySnapshot,Get-ProjectRedisContinuityAnchors,Get-ProjectRedisContinuityReview
