$ErrorActionPreference='Stop'
$repo=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Import-Module (Join-Path $repo scripts/Project.psm1) -Force
Import-Module (Join-Path $repo scripts/RedisPlan.psm1) -Force
$global:RedisPlanUnitDockerCalls=0
function global:docker {$global:RedisPlanUnitDockerCalls++;throw 'Docker prohibited in pure Redis/restore plan tests'}
$checks=0
function Reject-RedisUnit([scriptblock]$Check){$rejected=$false;try{& $Check|Out-Null}catch{$rejected=$true};if(-not $rejected){throw 'Expected plan guard rejection'};$script:checks++}
function Clone-RedisUnit($Value){$Value|ConvertTo-Json -Depth 12|ConvertFrom-Json -DateKind String}
try{
 $method='test_after_recreation_same_storage_counter_and_ttl_not_reset'
 $valid=$method+' (redis_persistence_scenarios.RedisPersistenceAcceptance.'+$method+") ... ok`n`nRan 1 test in 0.010s`n`nOK`n"
 $one=Assert-ProjectRedisSingleTestOutput -Text $valid -ExitCode 0 -Method $method
 if($one.count -ne 1){throw 'One-case proof rejected'};$checks++
 foreach($invalid in @($valid.Replace('Ran 1 test','Ran 0 tests'),$valid.Replace('... ok','... skipped '+[char]39+'disabled'+[char]39),$valid.Replace('OK','FAILED (failures=1)'),$valid.Replace($method,'test_nonexistent'),($valid+$valid),$valid.Replace('Ran 1 test','Ran 2 tests'))){
   Reject-RedisUnit {Assert-ProjectRedisSingleTestOutput -Text $invalid -ExitCode 0 -Method $method}
 }
 Reject-RedisUnit {Assert-ProjectRedisSingleTestOutput -Text $valid -ExitCode 1 -Method $method}
 Reject-RedisUnit {Assert-ProjectRedisSingleTestOutput -Text $valid -ExitCode 0 -Method test_nonexistent}
 $context=Get-ProjectRedisContext -Environment isolated-qa -QaId 63356fc05c24
 $writers=@();$index=0
 foreach($role in $context.writers){$writers+=@{service=$role;project=$context.project;container_id=([string][char](99+$index))*64;state='running'};$index++}
 $metadata=[pscustomobject]@{project=$context.project;service='redis';container=($context.project+'-redis-1');container_id=('a'*64);image_id=('sha256:'+('b'*64));image_ref=('redis:7.4-alpine@sha256:'+('f'*64));storage=@{type='bind';source=$context.storage_source;target='/data';writable=$true};mount_count=1;networks=@($context.project+'_local');published_ports=0;saved_command=@('redis-server','--appendonly','yes');used_memory=1048576;maxmemory=134217728;policy='noeviction';aof_enabled=1;appendfsync='everysec';aof_last_write_status='ok';aof_rewrite_in_progress=0;key_count=2;writers=$writers;observed_at_utc=[DateTimeOffset]::UtcNow.ToString('o')}
 $plan=New-ProjectRedisRecreationPlan -Metadata $metadata -Environment isolated-qa -QaId 63356fc05c24
 $null=Assert-ProjectRedisRecreationPlan -Plan $plan -Metadata $metadata
 $checks++
 Reject-RedisUnit {Assert-ProjectRedisRecreationPlan -Plan $plan -Metadata $metadata -ForExecution}
 $paused=Clone-RedisUnit $metadata;foreach($writer in $paused.writers){$writer.state='exited'}
 $null=Assert-ProjectRedisRecreationPlan -Plan $plan -Metadata $paused -ForExecution
 $checks++
 foreach($case in @('foreign-project','foreign-bind','named-volume','published-port','stale-metadata','unsafe-policy','bad-aof')){
  $m=Clone-RedisUnit $metadata
  switch($case){
   foreign-project {$m.project='tfm-inc001-local'}
   foreign-bind {$m.storage.source=Join-Path (Split-Path $context.storage_source) '../other'}
   named-volume {$m.storage.type='volume';$m.storage.source='tfm-inc001-local_redis_data'}
   published-port {$m.published_ports=1}
   stale-metadata {$m.observed_at_utc=[DateTimeOffset]::UtcNow.AddMinutes(-10).ToString('o')}
   unsafe-policy {$m.policy='allkeys-lru'}
   bad-aof {$m.aof_enabled=0}
  }
  Reject-RedisUnit {New-ProjectRedisRecreationPlan -Metadata $m -Environment isolated-qa -QaId 63356fc05c24}
 }
 $changed=Clone-RedisUnit $plan;$changed.executor_sha256='0'*64
 Reject-RedisUnit {Assert-ProjectRedisRecreationPlan -Plan $changed -Metadata $paused -ForExecution}
 Reject-RedisUnit {Assert-ProjectRedisPlanPath -Path (Join-Path $repo outside.json) -Context $context}
 $after=Clone-RedisUnit $paused;$after.container_id='9'*64;$after.saved_command=$plan.command
 Assert-ProjectRedisRecreatedState -Plan $plan -Metadata $after
 $checks++
 $after.maxmemory=0
 Reject-RedisUnit {Assert-ProjectRedisRecreatedState -Plan $plan -Metadata $after}
 # A fake snapshot exercises only sealing guards; it is never a real backup.
 $fixture=Join-Path (Split-Path $repo) ('.local-runtime/backups/restore-synthetic-'+[guid]::NewGuid().ToString('N'))
 $null=New-Item -ItemType Directory -Path (Join-Path $fixture private),(Join-Path $fixture contracts)
 [IO.File]::WriteAllText((Join-Path $fixture fake.dump),'FAKE PLAN TEST ONLY, NEVER RESTORE')
 [IO.File]::WriteAllText((Join-Path $fixture coherence.txt),'offline fixture')
 [IO.File]::WriteAllText((Join-Path $fixture baseline.json),'{"tables":{},"migrations":[]}')
 [IO.File]::WriteAllText((Join-Path $fixture private/fixture.txt),'synthetic fixture bytes')
 function Get-RedisUnitFileHash($path){(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()}
 foreach($name in @('access.openapi.json','local-access-policy.json')){Copy-Item (Join-Path $repo ('contracts/'+$name)) (Join-Path $fixture ('contracts/'+$name))}
 $manifest=@{version=1;dataset_kind='synthetic';coherence='writers-paused';coherence_evidence=(Join-Path $fixture coherence.txt);dump=(Join-Path $fixture fake.dump);dump_sha256=(Get-RedisUnitFileHash (Join-Path $fixture fake.dump));database_baseline=(Join-Path $fixture baseline.json);database_baseline_sha256=(Get-RedisUnitFileHash (Join-Path $fixture baseline.json));private_root=(Join-Path $fixture private);private_files=@(@{path='fixture.txt';sha256=(Get-RedisUnitFileHash (Join-Path $fixture private/fixture.txt))});contracts_root=(Join-Path $fixture contracts);contract_sha256=(Get-RedisUnitFileHash (Join-Path $fixture contracts/access.openapi.json));policy_sha256=(Get-RedisUnitFileHash (Join-Path $fixture contracts/local-access-policy.json));backend_image=('sha256:'+('a'*64));postgres_image=('postgres:17-synthetic@sha256:'+('b'*64))}
 $manifestPath=Join-Path $fixture manifest.json
 $manifest|ConvertTo-Json -Depth 8|Set-Content $manifestPath
 $restorePlan=New-ProjectRestorePlan -ManifestPath $manifestPath
 $null=Assert-ProjectRestoreExecutionPlan -ManifestPath $manifestPath -Plan $restorePlan
 $checks++
 foreach($field in @('adapter_sha256','evidence_adapter_sha256','verifier_sha256')){
  $altered=Clone-RedisUnit $restorePlan;$altered.$field='0'*64
  Reject-RedisUnit {Assert-ProjectRestoreExecutionPlan -ManifestPath $manifestPath -Plan $altered}
 }
 [IO.File]::WriteAllText((Join-Path $fixture baseline.json),'{"mode":"projected-old-columns","tables":{},"migrations":[]}')
 $manifest.database_baseline_sha256=Get-RedisUnitFileHash (Join-Path $fixture baseline.json)
 $manifest|ConvertTo-Json -Depth 8|Set-Content $manifestPath
 Reject-RedisUnit {New-ProjectRestorePlan -ManifestPath $manifestPath}
 Import-Module (Join-Path $repo scripts/RedisContinuity.psm1) -Force
 $anchors=@();$observations=@()
 foreach($envName in @('acceptance','development','isolated-qa')){
  $ctx=if($envName -ceq 'isolated-qa'){Get-ProjectRedisContext -Environment isolated-qa -QaId 63356fc05c24}else{Get-ProjectRedisContext -Environment $envName}
  $m=Clone-RedisUnit $metadata
  $m.project=$ctx.project;$m.container=$ctx.project+'-redis-1';$m.networks=@($ctx.project+'_local')
  $m.storage.type=$ctx.storage_type;$m.storage.source=$ctx.storage_source
  $m.saved_command=@('redis-server','--appendonly','yes','--appendfsync','everysec','--maxmemory','134217728','--maxmemory-policy','noeviction')
  $anchors+=@{environment=$envName;artifact_sha256=('a'*64);metadata=$m}
  $observations+=@{environment=$envName;metadata=(Clone-RedisUnit $m)}
 }
 $null=Assert-ProjectRedisContinuitySnapshot -Anchors $anchors -Observations $observations;$checks++
 $observations[0].metadata.observed_at_utc=[DateTime]::UtcNow
 $null=Assert-ProjectRedisContinuitySnapshot -Anchors $anchors -Observations $observations;$checks++
 $observations[0].metadata.observed_at_utc=[DateTimeOffset]::UtcNow
 $null=Assert-ProjectRedisContinuitySnapshot -Anchors $anchors -Observations $observations;$checks++
 $observations[0].metadata.observed_at_utc='invalid-timestamp'
 Reject-RedisUnit {Assert-ProjectRedisContinuitySnapshot -Anchors $anchors -Observations $observations}
 $observations[0].metadata.observed_at_utc=[DateTimeOffset]::UtcNow.ToString('o');$observations[0].metadata.container_id='9'*64
 Reject-RedisUnit {Assert-ProjectRedisContinuitySnapshot -Anchors $anchors -Observations $observations}
 if($global:RedisPlanUnitDockerCalls){throw 'Pure guard tests reached Docker'}
 $result=@{status='passed';checks=$checks;docker_calls=0;fake_metadata_and_dump_only=$true;redis_persistence_not_executed=$true;restore_not_executed=$true}
 $result|ConvertTo-Json|Set-Content (Join-Path $repo .artifacts/increment110-root-guard-tests.json)
 $result|ConvertTo-Json
}finally{Remove-Item Function:/docker -ErrorAction SilentlyContinue}
