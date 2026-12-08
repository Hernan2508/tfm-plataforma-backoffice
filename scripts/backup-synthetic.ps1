[CmdletBinding()]
param([Parameter(Mandatory)][switch]$RootQaIdleSignal,[Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{12}$')][string]$QaId,[Parameter(Mandatory)][ValidatePattern('^sha256:[a-f0-9]{64}$')][string]$BackendImage,[Parameter(Mandatory)][string]$ReleaseManifestPath)
$ErrorActionPreference='Stop'
if(-not $RootQaIdleSignal){throw 'Root QA-idle signal required'}
Import-Module (Join-Path $PSScriptRoot 'Project.psm1') -Force
$qa=Get-ProjectQaContext -QaId $QaId
$saved=Set-ProjectQaEnvironment -Context $qa
$roles=@('backend','mail-worker','platform-worker')
$be=$BackendImage
$paused=$false
function CheckedDocker([string[]]$Arguments){$out=@(& docker @Arguments 2>&1);if($LASTEXITCODE -ne 0){throw 'QA backup Docker step failed; private output withheld'};$out}
function Get-SyntheticBackupFileSha256($path){(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()}
try {
 $compose=@(Get-ProjectComposeArguments -Environment isolated-qa -QaId $qa.id)
 $release=Get-Content -LiteralPath $ReleaseManifestPath -Raw|ConvertFrom-Json
 if($release.runtime_project -cne $qa.project -or $release.images.backend -cne $be -or $release.images.'mail-worker' -cne $be -or $release.images.'platform-worker' -cne $be){throw 'Synthetic backup requires the exact reviewed candidate/QA release manifest.'}
 $gate=& (Join-Path $PSScriptRoot 'app.ps1') release-gate -Environment isolated-qa -QaId $QaId -Component all -GatePhase isolated-qa -ReleaseManifestPath $ReleaseManifestPath
 if((($gate -join [Environment]::NewLine)|ConvertFrom-Json).status -cne 'passed'){throw 'Synthetic QA release gate failed before backup.'}
 foreach($name in @('access.openapi.json','local-access-policy.json')){if((Get-SyntheticBackupFileSha256 (Join-Path $qa.root ('contracts/'+$name))) -cne (Get-SyntheticBackupFileSha256 (Join-Path (Get-ProjectRoot) ('contracts/'+$name)))){throw 'QA contract snapshot is not current candidate contract.'}}
 foreach($role in @($roles)+@('postgres','redis')){
  $container=$qa.project+'-'+$role+'-1'
  $label=CheckedDocker @('inspect','--format','{{ index .Config.Labels "com.docker.compose.project" }}|{{ index .Config.Labels "com.docker.compose.service" }}',$container)
  if($label -cne ($qa.project+'|'+$role)){throw 'Backup target label mismatch'}
  if($role -in $roles){$image=CheckedDocker @('inspect','--format','{{.Image}}',$container);if($image -cne $be){throw 'Backup backend digest mismatch'}}
  $mounts=(CheckedDocker @('inspect','--format','{{json .Mounts}}',$container))-join "`n"|ConvertFrom-Json
  foreach($mount in $mounts){if($mount.Type -ne 'bind' -or -not ([IO.Path]::GetFullPath($mount.Source)).StartsWith($qa.root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Backup target mount escaped QA root'}}
 }
 $code="import os,json; os.environ.setdefault('DJANGO_SETTINGS_MODULE','config.settings'); import django; django.setup(); from operations.models import OperationJob; from notifications.models import NotificationOutbox; from access.models import MailDelivery,RecoveryRequest; counts={'jobs_active':OperationJob.objects.filter(status__in=['queued','running']).count(),'signals_active':NotificationOutbox.objects.filter(status__in=['pending','running']).count(),'mail_active':MailDelivery.objects.filter(status__in=['pending','retry','sending']).count(),'recovery_pending':RecoveryRequest.objects.filter(status='pending').count()}; from django.apps import apps; from django.db import connection; request_mail=next((model for model in apps.get_models() if model.__name__=='AccessRequestMail'),None); counts['verification_mail_active']=request_mail.objects.filter(status__in=['pending','retry','sending']).count() if request_mail and request_mail._meta.db_table in connection.introspection.table_names() else 0; print(json.dumps(counts)); assert not any(counts.values())"
 $counts=CheckedDocker @('exec',($qa.project+'-backend-1'),'python','-c',$code)
 $pgImage=CheckedDocker @('inspect','--format','{{.Config.Image}}',($qa.project+'-postgres-1'))
 if($pgImage -cnotmatch '^postgres:[^@]+@sha256:[0-9a-f]{64}$'){throw 'Exact PostgreSQL digest reference required'}
 $root=Join-Path $qa.root ('backup/restore-synthetic-'+[guid]::NewGuid().ToString('N'))
 $null=New-Item -ItemType Directory -Path $root
 foreach($folder in @('private','contracts')){$null=New-Item -ItemType Directory -Path (Join-Path $root $folder)}
 $pauseTime=[DateTimeOffset]::UtcNow.ToString('o')
 $paused=$true
 $null=CheckedDocker (@($compose)+@('stop')+$roles)
 foreach($role in $roles){$state=CheckedDocker @('inspect','--format','{{.State.Status}}',($qa.project+'-'+$role+'-1'));if($state -cne 'exited'){throw 'Writer did not stop'}}
 # Capture binary pg_dump through a byte stream; never through text encoding.
 $dump=Join-Path $root before.dump
 $start=[Diagnostics.ProcessStartInfo]::new('docker')
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 foreach($arg in @('exec',($qa.project+'-postgres-1'),'pg_dump','-U','tfm_local','-d','tfm_local','--format=custom','--no-owner','--no-acl')){$start.ArgumentList.Add($arg)}
 $process=[Diagnostics.Process]::Start($start)
 $errors=$process.StandardError.ReadToEndAsync()
 $stream=[IO.File]::Open($dump,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
 try{$process.StandardOutput.BaseStream.CopyTo($stream)}finally{$stream.Dispose()}
 $process.WaitForExit();$null=$errors.GetAwaiter().GetResult()
 if($process.ExitCode -ne 0 -or (Get-Item $dump).Length -eq 0){throw 'Binary QA dump failed'}
 $baseArgs=@('run','--rm','--pull','never','--network',($qa.project+'_local'),'--read-only','--tmpfs','/tmp','--cap-drop','ALL','--security-opt','no-new-privileges','--env','POSTGRES_PASSWORD','--env','DATABASE_HOST=postgres','--env','DATABASE_NAME=tfm_local','--env','DATABASE_USER=tfm_local','--env','DJANGO_SECRET_KEY=synthetic-qa-baseline-only-not-runtime-20261021','--env','ACCESS_MAIL_MODE=capture','--env','ACCESS_MAIL_WORKER=false','--env','ACCESS_GMAIL_SENDER=','--env','MAESTRAS_SOURCE_ROOT=','--env','OPENAPI_PATH=/contracts/access.openapi.json','--env','ACCESS_POLICY_PATH=/contracts/local-access-policy.json','--mount',('type=bind,source='+(Join-Path $qa.root contracts)+',target=/contracts,readonly'),'--entrypoint','python','-i',$be,'-')
 $baseline=Get-Content (Join-Path $PSScriptRoot 'backup_baseline.py') -Raw|docker @baseArgs
 if($LASTEXITCODE -ne 0){throw 'Read-only QA baseline failed'}
 $parsed=($baseline -join "`n")|ConvertFrom-Json
 if(-not $parsed.tables -or -not $parsed.migrations){throw 'Invalid QA baseline'}
 [IO.File]::WriteAllText((Join-Path $root baseline.json),($baseline -join "`n"),[Text.UTF8Encoding]::new($false))
 $source=Join-Path $qa.root maestras
 foreach($item in Get-ChildItem -LiteralPath $source -Recurse -Force){if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Private source contains link'}}
 $files=@(foreach($file in Get-ChildItem -LiteralPath $source -File -Recurse -Force){
  $relative=[IO.Path]::GetRelativePath($source,$file.FullName)
  $destination=Join-Path (Join-Path $root private) $relative
  $null=New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination)
  Copy-Item -LiteralPath $file.FullName -Destination $destination
  if((Get-SyntheticBackupFileSha256 $file.FullName) -cne (Get-SyntheticBackupFileSha256 $destination)){throw 'Private snapshot changed'}
  @{path=$relative;sha256=(Get-SyntheticBackupFileSha256 $destination)}
 })
 foreach($name in @('access.openapi.json','local-access-policy.json')){Copy-Item -LiteralPath (Join-Path $qa.root ('contracts/'+$name)) -Destination (Join-Path $root ('contracts/'+$name))}
 $coherence=Join-Path $root coherence.json
 @{project=$qa.project;mode='writers-paused';writers=$roles;all_writers_exited=$true;pre_pause_queues=(($counts -join "`n")|ConvertFrom-Json);pause_started_utc=$pauseTime;snapshot_finished_utc=[DateTimeOffset]::UtcNow.ToString('o');read_only_baseline=$true;synthetic_only=$true}|ConvertTo-Json -Depth 6|Set-Content $coherence
 $manifest=@{version=1;dataset_kind='synthetic';qa_id=$qa.id;runtime_project=$qa.project;coherence='writers-paused';coherence_evidence=$coherence;coherence_evidence_sha256=(Get-SyntheticBackupFileSha256 $coherence);dump=$dump;dump_sha256=(Get-SyntheticBackupFileSha256 $dump);database_baseline=(Join-Path $root baseline.json);database_baseline_sha256=(Get-SyntheticBackupFileSha256 (Join-Path $root baseline.json));private_root=(Join-Path $root private);private_files=$files;contracts_root=(Join-Path $root contracts);contract_sha256=(Get-SyntheticBackupFileSha256 (Join-Path $root contracts/access.openapi.json));policy_sha256=(Get-SyntheticBackupFileSha256 (Join-Path $root contracts/local-access-policy.json));backend_image=$be;postgres_image=$pgImage}
 $manifestPath=Join-Path $root manifest.json
 $manifest|ConvertTo-Json -Depth 10|Set-Content $manifestPath
 $plan=New-ProjectRestorePlan -ManifestPath $manifestPath
 $null=Assert-ProjectRestoreExecutionPlan -ManifestPath $manifestPath -Plan $plan
 $planPath=Join-Path $root resolved-plan.json
 $plan|ConvertTo-Json -Depth 10|Set-Content $planPath
 @{manifest=$manifestPath;plan=$planPath;workspace=$plan.workspace;project=$plan.project;tables=@($parsed.tables.PSObject.Properties).Count;private_files=$files.Count;dump_bytes=(Get-Item $dump).Length;manifest_sha256=(Get-SyntheticBackupFileSha256 $manifestPath);plan_sha256=(Get-SyntheticBackupFileSha256 $planPath);restore_executed=$false;review_required=$true}|ConvertTo-Json -Depth 5|Set-Content (Join-Path $qa.root evidence/restore-review-summary.json)
}finally{
 try{if($paused){$null=CheckedDocker (@($compose)+@('start','--wait','--wait-timeout','120')+$roles)}}
 finally{foreach($name in $saved.Keys){[Environment]::SetEnvironmentVariable($name,$saved[$name],'Process')}}
}
Write-Output 'Coherent QA backup and resolved plan prepared; writers resumed; restore not executed.'
