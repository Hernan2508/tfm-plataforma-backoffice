$ErrorActionPreference='Stop'
Import-Module (Join-Path (Split-Path -Parent $PSScriptRoot) 'Project.psm1') -Force
$global:RestoreAdapterDockerCalls=0
function global:docker {$global:RestoreAdapterDockerCalls++;throw 'Docker forbidden in adapter dry-run'}
$checks=0
function MustReject([scriptblock]$Check){$rejected=$false;try{& $Check|Out-Null}catch{$rejected=$true};if(-not $rejected){throw 'Expected adapter rejection'};$script:checks++}
$root=Get-ProjectRoot
$fixture=Join-Path (Split-Path -Parent $root) ('.local-runtime/backups/restore-synthetic-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path (Join-Path $fixture private),(Join-Path $fixture contracts)
[IO.File]::WriteAllText((Join-Path $fixture fixture.dump),'FAKE SYNTHETIC PLAN FIXTURE, NEVER RESTORE')
[IO.File]::WriteAllText((Join-Path $fixture coherence.txt),'synthetic-only source not running')
[IO.File]::WriteAllText((Join-Path $fixture baseline.json),'{"tables":{},"migrations":[]}')
[IO.File]::WriteAllText((Join-Path $fixture private/fixture.txt),'synthetic bytes')
foreach($file in @('access.openapi.json','local-access-policy.json')){Copy-Item -LiteralPath (Join-Path $root ('contracts/'+$file)) -Destination (Join-Path $fixture ('contracts/'+$file))}
function Hash([string]$Path){(Get-FileHash -LiteralPath $Path).Hash.ToLowerInvariant()}
$manifest=@{version=1;dataset_kind='synthetic';coherence='writers-paused';coherence_evidence=(Join-Path $fixture coherence.txt);dump=(Join-Path $fixture fixture.dump);dump_sha256=(Hash (Join-Path $fixture fixture.dump));database_baseline=(Join-Path $fixture baseline.json);database_baseline_sha256=(Hash (Join-Path $fixture baseline.json));private_root=(Join-Path $fixture private);private_files=@(@{path='fixture.txt';sha256=(Hash (Join-Path $fixture private/fixture.txt))});contracts_root=(Join-Path $fixture contracts);contract_sha256=(Hash (Join-Path $fixture contracts/access.openapi.json));policy_sha256=(Hash (Join-Path $fixture contracts/local-access-policy.json));backend_image=('sha256:'+('a'*64));postgres_image=('postgres:17-synthetic@sha256:'+('b'*64))}
$manifestPath=Join-Path $fixture manifest.json
$manifest|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $manifestPath
$plan=New-ProjectRestorePlan -ManifestPath $manifestPath
$layout=Assert-ProjectRestoreExecutionPlan -ManifestPath $manifestPath -Plan $plan
if($layout.workspace -cne $plan.workspace -or (Test-Path -LiteralPath $plan.workspace)){throw 'Plan unexpectedly created workspace'};$checks++
$planPath=Join-Path $fixture reviewed-plan.json
foreach($case in @('outside-target','existing-target','other-project','other-network','other-container','ports','worker','smtp','gmail','egress','private-writable','wrong-manifest','wrong-verifier','wrong-image','enabled-plan')){
 $candidate=$plan|ConvertTo-Json -Depth 10|ConvertFrom-Json
 switch($case){
  outside-target {$candidate.workspace=$fixture}
  existing-target {$null=New-Item -ItemType Directory -Path $candidate.workspace}
  other-project {$candidate.project='tfm-inc001-local'}
  other-network {$candidate.network='tfm-inc001-local_local'}
  other-container {$candidate.postgres_container='tfm-inc001-local-postgres-1'}
  ports {$candidate.ports=@('5432:5432')}
  worker {$candidate.workers=@('mail-worker')}
  smtp {$candidate.smtp_enabled=$true}
  gmail {$candidate.gmail_secret_mount=$true}
  egress {$candidate.network_internal=$false}
  private-writable {$candidate.originals_read_only=$false}
  wrong-manifest {$candidate.manifest_sha256='c'*64}
  wrong-verifier {$candidate.verifier_sha256='c'*64}
  wrong-image {$candidate.backend_image='sha256:'+('c'*64)}
  enabled-plan {$candidate.execution_enabled=$true}
 }
 $candidate|ConvertTo-Json -Depth 10|Set-Content -LiteralPath $planPath
 MustReject {Invoke-ProjectRestoreRehearsal -ManifestPath $manifestPath -PlanPath $planPath}
 if($case -eq 'existing-target'){
  # No deletion: keep this rejected empty synthetic destination as evidence;
  # generate a new independent plan for subsequent negative cases.
  $plan=New-ProjectRestorePlan -ManifestPath $manifestPath
 }
}
$manifest.dataset_kind='operational'
$manifest|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $manifestPath
$plan=New-ProjectRestorePlan -ManifestPath $manifestPath
MustReject {Assert-ProjectRestoreExecutionPlan -ManifestPath $manifestPath -Plan $plan}
$previousState=@{features=@{accessRequests119=$true;mastersDocumentArchive=$false}}
$archiveState=@{features=@{accessRequests119=$true;mastersDocumentArchive=$true}}
$personalState=@{features=@{accessRequests119=$true;mastersDocumentArchive=$true;mastersPersonalDaily=$true}}
$previousSchema=@{schema_tables=50;schema_migrations=43}
$archiveSchema=@{schema_tables=50;schema_migrations=44;schema_archive_migration='0008_source_version_archival'}
Assert-ProjectRestoreSchemaBinding -State $previousState -Provenance $previousSchema -RequireVerifiedRelationships
Assert-ProjectRestoreSchemaBinding -State $archiveState -Provenance $archiveSchema
$checks+=2
MustReject {Assert-ProjectRestoreSchemaBinding -State $archiveState -Provenance $previousSchema}
MustReject {Assert-ProjectRestoreSchemaBinding -State $previousState -Provenance $archiveSchema}
MustReject {Assert-ProjectRestoreSchemaBinding -State $archiveState -Provenance $archiveSchema -RequireVerifiedRelationships}
$archiveSchema.schema_foreign_keys=91
$archiveSchema.result_sha256='d'*64
Assert-ProjectRestoreSchemaBinding -State $archiveState -Provenance $archiveSchema -RequireVerifiedRelationships
$checks++
foreach($key in @('schema_tables','schema_migrations','schema_archive_migration','schema_foreign_keys','result_sha256')){
    $invalid=$archiveSchema.Clone()
    $invalid[$key]=$null
    MustReject {Assert-ProjectRestoreSchemaBinding -State $archiveState -Provenance $invalid -RequireVerifiedRelationships}
}
$personalSchema=$archiveSchema.Clone()
$personalSchema.schema_migrations=45
$personalSchema.schema_personal_migration='0009_personal_daily_periods'
Assert-ProjectRestoreSchemaBinding -State $personalState -Provenance $personalSchema
$checks++
MustReject {Assert-ProjectRestoreSchemaBinding -State $personalState -Provenance $archiveSchema}
MustReject {Assert-ProjectRestoreSchemaBinding -State $archiveState -Provenance $personalSchema}
MustReject {Assert-ProjectRestoreSchemaBinding -State $personalState -Provenance $personalSchema -RequireVerifiedRelationships}
$personalSchema.schema_personal_period_columns=5
Assert-ProjectRestoreSchemaBinding -State $personalState -Provenance $personalSchema -RequireVerifiedRelationships
$checks++
foreach($key in @('schema_archive_migration','schema_personal_migration','schema_personal_period_columns','schema_foreign_keys','result_sha256')){
    $invalid=$personalSchema.Clone()
    $invalid[$key]=$null
    MustReject {Assert-ProjectRestoreSchemaBinding -State $personalState -Provenance $invalid -RequireVerifiedRelationships}
}
$pretemporalState=@{features=@{accessRequests119=$true;mastersDocumentArchive=$true;mastersPersonalDaily=$true;workloadsPretemporal=$true}}
$pretemporalSchema=$personalSchema.Clone()
$pretemporalSchema.schema_tables=52
$pretemporalSchema.schema_migrations=46
$pretemporalSchema.schema_foreign_keys=93
$pretemporalSchema.schema_pretemporal_migration='0001_initial'
Assert-ProjectRestoreSchemaBinding -State $pretemporalState -Provenance $pretemporalSchema -RequireVerifiedRelationships
$checks++
MustReject {Assert-ProjectRestoreSchemaBinding -State $pretemporalState -Provenance $personalSchema -RequireVerifiedRelationships}
MustReject {Assert-ProjectRestoreSchemaBinding -State $personalState -Provenance $pretemporalSchema -RequireVerifiedRelationships}
foreach($key in @('schema_tables','schema_migrations','schema_foreign_keys','schema_pretemporal_migration')){
    $invalid=$pretemporalSchema.Clone()
    $invalid[$key]=$null
    MustReject {Assert-ProjectRestoreSchemaBinding -State $pretemporalState -Provenance $invalid -RequireVerifiedRelationships}
}
$workloadState=@{features=$pretemporalState.features.Clone()}
$workloadState.features.workloadsGeneration=$true
$workloadSchema=$pretemporalSchema.Clone()
$workloadSchema.schema_tables=53
$workloadSchema.schema_migrations=47
$workloadSchema.schema_foreign_keys=94
$workloadSchema.schema_workload_batch_migration='0002_workloadbatch'
Assert-ProjectRestoreSchemaBinding -State $workloadState -Provenance $workloadSchema -RequireVerifiedRelationships
$checks++
MustReject {Assert-ProjectRestoreSchemaBinding -State $workloadState -Provenance $pretemporalSchema -RequireVerifiedRelationships}
MustReject {Assert-ProjectRestoreSchemaBinding -State $pretemporalState -Provenance $workloadSchema -RequireVerifiedRelationships}
foreach($key in @('schema_tables','schema_migrations','schema_foreign_keys','schema_workload_batch_migration')){
    $invalid=$workloadSchema.Clone()
    $invalid[$key]=$null
    MustReject {Assert-ProjectRestoreSchemaBinding -State $workloadState -Provenance $invalid -RequireVerifiedRelationships}
}
$invalidState=@{features=$workloadState.features.Clone()}
$invalidState.features.workloadsPretemporal=$false
MustReject {Assert-ProjectRestoreSchemaBinding -State $invalidState -Provenance $workloadSchema -RequireVerifiedRelationships}
if($global:RestoreAdapterDockerCalls -ne 0){throw 'Adapter dry-run attempted Docker'}
Remove-Item Function:/docker
[pscustomobject]@{status='passed';checks=$checks;docker_calls=0;restore_executed=$false;fixture=$fixture;limits='Fake dump for plan/negative tests only'}|ConvertTo-Json
