Import-Module (Join-Path $PSScriptRoot 'Project.psm1')

function Invoke-EvidencedCheck {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [ValidatePattern('^[a-z][a-z0-9-]{1,63}$')]
        [string]$Suite,

        [ValidateSet('development', 'acceptance','isolated-qa')]
        [string]$Environment = 'acceptance',

        [ValidateSet('Application', 'Repository', 'Root', 'Backend', 'Frontend')]
        [string]$Scope = 'Application',

        [Parameter(Mandatory)]
        [scriptblock]$Check,

        [ValidatePattern('^[a-z][a-z0-9-]{1,63}$')]
        [string[]]$CommandIds = @(),

        [ValidateSet('host', 'backend-quality', 'frontend-quality', 'backend',
            'frontend', 'platform-worker', 'live-acceptance', 'contract-validator')]
        [string]$ExecutionTarget = 'host',

        [hashtable]$VerifiedImages = @{},

        [string]$RuntimeProject = '',
        [string]$RestoreManifestPath = '',
        [string]$RestorePlanPath = '',
        [string]$RedisProofPath = '',
        [string]$FrontendBuildRunId = '',
        [string]$FrontendBuildProofPath = '',
        [string]$QACaseCoveragePath = '',
        [switch]$FocalCaseCoverage,
        [switch]$RedisContinuityReview,
        [switch]$LegacyComponentReview,
        [switch]$LegacyApplicationReview,
        [string]$StaticFrontendBuildRunId = '',
        [string]$StaticFrontendProofPath = ''
    )

    $ErrorActionPreference = 'Stop'
    $root = Get-ProjectRoot
    foreach ($service in $VerifiedImages.Keys) {
        if ($service -notin @('backend','frontend','mail-worker','platform-worker') -or
            $VerifiedImages[$service] -cnotmatch '^sha256:[0-9a-f]{64}$' -or
            ('source-image-compare' -notin $CommandIds -and -not ($StaticFrontendBuildRunId -and $StaticFrontendProofPath -and 'runtime-dist-compare' -in $CommandIds))) { throw 'Imágenes verificadas requieren cotejo explícito y digest exacto.' }
    }
    $contractBefore = (Get-FileHash -LiteralPath (Join-Path $root 'contracts/access.openapi.json')).Hash.ToLowerInvariant()
    $start = [DateTimeOffset]::UtcNow
    $before = Get-ProjectFingerprint -Scope $Scope
    $application = Get-ProjectFingerprint -Scope Application
    $repository = Get-ProjectFingerprint -Scope Repository
    $revision = & git -C $root rev-parse --verify HEAD 2>$null
    if ($revision -notmatch '^[0-9a-f]{40}$') {
        $revision = $null
    }

    $images = @{}
    $expectedProject=if($Environment -eq 'isolated-qa'){'tfm-platform-qa-63356fc05c24'}elseif($Environment -eq 'acceptance'){'tfm-inc001-acceptance'}else{'tfm-inc001-local'}
    $restoreProvenance=$null
    $redisProvenance=$null
    $frontendBuildProvenance=$null
    $qaCaseProvenance=$null
    $focalCaseProvenance=$null
    $redisContinuityProvenance=$null
    $legacyComponentProvenance=$null
    $legacyApplicationProvenance=$null
    $staticFrontendProvenance=$null
    if($StaticFrontendBuildRunId -or $StaticFrontendProofPath){
        if($Scope -cne 'Frontend' -or $Environment -cne 'acceptance' -or $ExecutionTarget -cne 'host' -or
           $Suite -cne 'frontend-static-image' -or $CommandIds.Count -ne 1 -or $CommandIds[0] -cne 'runtime-dist-compare' -or
           -not $StaticFrontendBuildRunId -or -not $StaticFrontendProofPath -or $VerifiedImages.Count -ne 1 -or -not $VerifiedImages.frontend -or
           $LegacyApplicationReview -or $LegacyComponentReview -or $RedisContinuityReview -or $RedisProofPath -or $RestoreManifestPath -or
           $FrontendBuildRunId -or $QACaseCoveragePath -or $FocalCaseCoverage){throw 'Static runtime verification requires its dedicated actual-build/dist mode.'}
        $staticPath=[IO.Path]::GetFullPath($StaticFrontendProofPath)
        if((Split-Path $staticPath -Parent) -cne (Join-Path $root '.artifacts') -or (Split-Path $staticPath -Leaf) -cnotmatch '^frontend-static-image-[a-f0-9]{32}\.json$' -or (Test-Path $staticPath)){throw 'Static proof must be a new owned artifact.'}
        Import-Module (Join-Path $PSScriptRoot 'StaticFrontend.psm1')
    }
    if($LegacyApplicationReview){
        if($Scope -cne 'Application' -or $Environment -cne 'acceptance' -or $ExecutionTarget -cne 'host' -or
           $Suite -cne 'legacy-application-review' -or $CommandIds.Count -ne 1 -or $CommandIds[0] -cne 'legacy-application-review' -or
           $LegacyComponentReview -or $RedisContinuityReview -or $RedisProofPath -or $QACaseCoveragePath -or $FocalCaseCoverage -or $RestoreManifestPath -or $FrontendBuildRunId){throw 'Legacy application review requires its explicit provenance mode.'}
        Import-Module (Join-Path $PSScriptRoot 'LegacyApplicationEvidence.psm1') -Force
    }
    if($LegacyComponentReview){
        if($Scope -cne 'Backend' -or $Environment -cne 'acceptance' -or $ExecutionTarget -cne 'host' -or
           $Suite -cne 'legacy-component-review' -or $CommandIds.Count -ne 1 -or $CommandIds[0] -cne 'legacy-component-review' -or
           $RedisContinuityReview -or $RedisProofPath -or $QACaseCoveragePath -or $FocalCaseCoverage -or $RestoreManifestPath -or $FrontendBuildRunId){throw 'Legacy component review requires its explicit source-review mode.'}
        Import-Module (Join-Path $PSScriptRoot 'LegacyComponentEvidence.psm1') -Force
    }
    if($RedisContinuityReview){
        if($Scope -cne 'Root' -or $Environment -cne 'acceptance' -or $ExecutionTarget -cne 'host' -or
           $Suite -cne 'redis-persistence-continuity-review' -or $CommandIds.Count -ne 1 -or
           $CommandIds[0] -cne 'redis-persistence-continuity-review' -or $RedisProofPath -or $QACaseCoveragePath -or
           $FocalCaseCoverage -or $FrontendBuildRunId -or $RestoreManifestPath){throw 'Redis continuity requires its explicit read-only review mode.'}
        Import-Module (Join-Path $PSScriptRoot 'RedisContinuity.psm1') -Force
    }
    if($FocalCaseCoverage){
        if($QACaseCoveragePath -or $Scope -cne 'Backend' -or $Environment -cne 'acceptance' -or $ExecutionTarget -cne 'host' -or
           $Suite -cne 'increment110-focal-case-coverage-review' -or $CommandIds.Count -ne 1 -or $CommandIds[0] -cne 'focal-case-coverage-review'){throw 'Focal coverage is an explicit individual-case review only.'}
        Import-Module (Join-Path $PSScriptRoot 'CaseEvidence.psm1') -Force
        $focalCaseProvenance=Assert-ProjectFocalResolvedCoverage -BackendFingerprint $before -ContractSha256 $contractBefore -RepositoryRoot $root
    }
    if($QACaseCoveragePath){
        if($Scope -cne 'Backend' -or $Environment -cne 'acceptance' -or $ExecutionTarget -cne 'host' -or
           $Suite -cne 'increment110-qa-case-coverage-review' -or $CommandIds.Count -ne 1 -or $CommandIds[0] -cne 'qa-case-coverage-review'){throw 'QA coverage requires an explicit review, not a test execution claim.'}
        Import-Module (Join-Path $PSScriptRoot 'CaseEvidence.psm1') -Force
        $qaCaseProvenance=Assert-ProjectResolvedCaseCoverage -Path $QACaseCoveragePath -BackendFingerprint $before -ContractSha256 $contractBefore -RepositoryRoot $root
    }
    if($FrontendBuildRunId -or $FrontendBuildProofPath){
        if($Suite -cne 'frontend-build-artifact-binding' -or $Scope -cne 'Frontend' -or
           $ExecutionTarget -cne 'host' -or $Environment -cne 'acceptance' -or
           'frontend-build-artifact-binding' -notin $CommandIds -or 'source-image-compare' -notin $CommandIds -or
           -not $FrontendBuildRunId -or -not $FrontendBuildProofPath -or $VerifiedImages.Count -ne 1 -or -not $VerifiedImages.frontend){throw 'Frontend build binding requires its dedicated actual check.'}
        $proofFile=Get-Item -LiteralPath $FrontendBuildProofPath
        if($proofFile.DirectoryName -cne (Join-Path $root '.artifacts') -or $proofFile.Name -cnotmatch '^increment110-frontend-image(?:-[a-f0-9]{64})?\.json$'){throw 'Unexpected frontend build artifact.'}
        $proof=Get-Content -LiteralPath $proofFile.FullName -Raw|ConvertFrom-Json
        $builds=@(Get-Content -LiteralPath (Join-Path $root '.artifacts/executions.jsonl')|ForEach-Object {$_|ConvertFrom-Json}|Where-Object run_id -ceq $FrontendBuildRunId)
        if($builds.Count -ne 1){throw 'Original build missing or ambiguous.'}
        $build=$builds[0]
        if($build.suite -cne 'increment110-frontend-image-build' -or $build.result -cne 'passed' -or $build.runner_exit_code -ne 0 -or
           -not $build.source_stable -or 'frontend-build' -notin $build.command_ids -or
           $build.tested_scope.sha256 -cne $before.sha256 -or $build.tested_scope.file_count -ne $before.file_count -or
           $build.tested_scope.algorithm -cne $before.algorithm -or $build.contract_sha256 -cne $contractBefore -or
           $proof.source -cne $before.sha256 -or $proof.contract -cne $contractBefore -or $proof.image -cne $VerifiedImages.frontend -or
           $proofFile.LastWriteTimeUtc -lt ([DateTimeOffset]$build.started_at_utc).UtcDateTime -or
           $proofFile.LastWriteTimeUtc -gt ([DateTimeOffset]$build.finished_at_utc).UtcDateTime){throw 'Original build artifact is not current or was not written within the actual build execution.'}
        $frontendBuildProvenance=@{build_run_id=$FrontendBuildRunId;image=$proof.image;inventory_files=@(Get-ProjectInventory Frontend|Where-Object {$_.StartsWith('frontend/')}).Count;artifact_sha256=(Get-FileHash -LiteralPath $proofFile.FullName).Hash.ToLowerInvariant();build_record_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($build|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant()}
    }
    if($RedisProofPath){
        if($RestoreManifestPath -or $RestorePlanPath -or $Environment -cne 'isolated-qa' -or
           $RuntimeProject -cne 'tfm-platform-qa-63356fc05c24' -or $Scope -cne 'Root' -or $ExecutionTarget -cne 'host' -or
           $Suite -cne 'redis-persistence-verify' -or 'redis-aof-persistence' -notin $CommandIds -or 'redis-restart-cap' -notin $CommandIds){throw 'Redis proof requires the dedicated actual isolated QA verification.'}
        $qa=Get-ProjectQaContext -QaId 63356fc05c24
        $redisProofFull=[IO.Path]::GetFullPath($RedisProofPath)
        if(-not $redisProofFull.StartsWith((Join-Path $qa.root 'evidence')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or
           -not $redisProofFull.EndsWith('.proof.json',[StringComparison]::Ordinal) -or (Test-Path -LiteralPath $redisProofFull)){throw 'Redis proof must be a new owned QA evidence file.'}
        $redisPlanFull=$redisProofFull.Substring(0,$redisProofFull.Length-'.proof.json'.Length)
        $redisPlanHash=(Get-FileHash -LiteralPath $redisPlanFull).Hash.ToLowerInvariant()
        $redisRunnerHash=(Get-FileHash -LiteralPath (Join-Path $root 'tests/integration/redis_persistence_scenarios.py')).Hash.ToLowerInvariant()
    }
    if($RestoreManifestPath -or $RestorePlanPath){
        if(-not $RestoreManifestPath -or -not $RestorePlanPath -or $Environment -ne 'isolated-qa' -or
           $Scope -ne 'Root' -or $ExecutionTarget -ne 'host' -or $VerifiedImages.Count -or
           'synthetic-restore-rehearsal' -notin $CommandIds){throw 'Restore evidence requires explicit plan-only validated context and dedicated command.'}
        $restorePlan=Get-Content -LiteralPath $RestorePlanPath -Raw|ConvertFrom-Json
        $layout=Assert-ProjectRestoreExecutionPlan -ManifestPath $RestoreManifestPath -Plan $restorePlan
        if($restorePlan.source_runtime_project -cne 'tfm-platform-qa-63356fc05c24' -or
           $RuntimeProject -cne $restorePlan.project -or $RuntimeProject -cnotmatch '^tfm-restore-[a-f0-9]{32}$'){throw 'Restore evidence runtime does not match reviewed synthetic QA plan.'}
        $expectedProject=$restorePlan.project
        $restoreProvenance=@{source_runtime_project=$restorePlan.source_runtime_project;plan_sha256=(Get-FileHash -LiteralPath $RestorePlanPath).Hash.ToLowerInvariant();manifest_sha256=$restorePlan.manifest_sha256;verifier_sha256=$restorePlan.verifier_sha256;backend_image=$restorePlan.backend_image;postgres_image=$restorePlan.postgres_image;workspace=$layout.workspace}
        $restoreManifest=Get-Content -LiteralPath $RestoreManifestPath -Raw|ConvertFrom-Json
        $restoreBaseline=Get-Content -LiteralPath $restoreManifest.database_baseline -Raw|ConvertFrom-Json
        $restoreProvenance.schema_tables=@($restoreBaseline.tables.PSObject.Properties).Count
        $restoreProvenance.schema_migrations=@($restoreBaseline.migrations).Count
        foreach($migration in $restoreBaseline.migrations){
            if($migration[0] -ceq 'maestras' -and $migration[1] -clike '0008_*'){$restoreProvenance.schema_archive_migration=$migration[1]}
            if($migration[0] -ceq 'maestras' -and $migration[1] -clike '0009_*'){$restoreProvenance.schema_personal_migration=$migration[1]}
            if($migration[0] -ceq 'workloads' -and $migration[1] -ceq '0001_initial'){$restoreProvenance.schema_pretemporal_migration=$migration[1]}
            if($migration[0] -ceq 'workloads' -and $migration[1] -ceq '0002_workloadbatch'){$restoreProvenance.schema_workload_batch_migration=$migration[1]}
        }
        $restoreState=Get-ProjectReleaseState
        if($restoreState.features.mastersDocumentArchive -and $restoreManifest.contract_sha256 -cne $contractBefore){
            throw 'Archive restore must bind the candidate contract bytes.'
        }
        Assert-ProjectRestoreSchemaBinding -State $restoreState -Provenance $restoreProvenance
    }
    if($RuntimeProject -and $RuntimeProject -cne $expectedProject){throw 'Evidence runtime project mismatch.'}
    if($Environment -eq 'isolated-qa' -and -not $RuntimeProject){throw 'Isolated evidence must name the actual project.'}
    $prefix=$expectedProject
    foreach ($service in @('backend', 'frontend', 'mail-worker', 'platform-worker')) {
        $value = & docker inspect --format '{{.Image}}' "$prefix-$service-1" 2>$null
        if ($LASTEXITCODE -eq 0 -and $value -match '^sha256:[0-9a-f]{64}$') {
            $images[$service] = $value
        }
    }
    $targetImages = @{
        'backend-quality' = 'tfm-inc001-backend-quality:local'
        'frontend-quality' = 'tfm-inc001-frontend-quality:local'
        'backend' = 'tfm-inc001-local-backend:local'
        'frontend' = 'tfm-inc001-local-frontend:local'
        'platform-worker' = 'tfm-inc001-local-backend:local'
        'contract-validator' = 'tfm-inc001-contract-validator:0.7.2'
    }
    $executionImage = $null
    if($restoreProvenance){$executionImage=$restoreProvenance.backend_image}
    $passed = $false
    $failureKind = $null
    $output = @()
    $previousNativePreference = $PSNativeCommandUseErrorActionPreference
    $previousGlobalNativePreference = $global:PSNativeCommandUseErrorActionPreference
    $previousGlobalExitCode = $global:LASTEXITCODE
    try {
        # Nonzero native exit codes must fail even if a supplied check forgets
        # its own LASTEXITCODE guard. Output stays private to this invocation.
        $PSNativeCommandUseErrorActionPreference = $true
        $global:PSNativeCommandUseErrorActionPreference = $true
        $global:LASTEXITCODE = 0
        if($RedisContinuityReview){$redisContinuityProvenance=Get-ProjectRedisContinuityReview}
        if($LegacyComponentReview){$legacyComponentProvenance=Get-ProjectLegacyComponentReview}
        if($LegacyApplicationReview){$legacyApplicationProvenance=Get-ProjectLegacyApplicationReview}
        $output = @(& $Check *>&1)
        # Scriptblocks may retain their caller's preference scope. The global
        # exit code covers native commands invoked directly by such a block.
        if ($global:LASTEXITCODE -ne 0) {
            throw 'El comando nativo devolvió un código distinto de cero.'
        }
        $passed = $true
    }
    catch {
        $kind=$_.Exception.GetType().Name
        $failureKind=if($kind -cmatch '^[A-Za-z][A-Za-z0-9]{0,95}$'){$kind}else{'check_failed'}
        $output += $_
    }
    finally {
        $PSNativeCommandUseErrorActionPreference = $previousNativePreference
        $global:PSNativeCommandUseErrorActionPreference = $previousGlobalNativePreference
        $global:LASTEXITCODE = $previousGlobalExitCode
    }

    if ($targetImages.ContainsKey($ExecutionTarget)) {
        $value = & docker image inspect --format '{{.Id}}' $targetImages[$ExecutionTarget] 2>$null
        if ($LASTEXITCODE -eq 0 -and $value -match '^sha256:[0-9a-f]{64}$') {
            $executionImage = $value
        }
    }
    $after = Get-ProjectFingerprint -Scope $Scope
    $afterImages = @{}
    foreach ($service in @('backend', 'frontend', 'mail-worker', 'platform-worker')) {
        $value = & docker inspect --format '{{.Image}}' "$prefix-$service-1" 2>$null
        if ($LASTEXITCODE -eq 0 -and $value -match '^sha256:[0-9a-f]{64}$') {
            $afterImages[$service] = $value
        }
    }
    $contractAfter = (Get-FileHash -LiteralPath (Join-Path $root 'contracts/access.openapi.json')).Hash.ToLowerInvariant()
    $stable = $before.sha256 -eq $after.sha256 -and $contractBefore -eq $contractAfter
    if($StaticFrontendProofPath -and $passed){
        try{
            $proofFile=Get-Item $staticPath
            if($proofFile.LastWriteTimeUtc -lt $start.UtcDateTime){throw 'Static proof predates actual verification.'}
            $staticFrontendProvenance=Get-Content $staticPath -Raw|ConvertFrom-Json
            if($staticFrontendProvenance.build_run_id -cne $StaticFrontendBuildRunId){throw 'Static proof bound to another build.'}
            $records=@(Get-Content (Join-Path $root '.artifacts/executions.jsonl')|Where-Object {-not[string]::IsNullOrWhiteSpace($_)}|ForEach-Object {$_|ConvertFrom-Json})
            $null=Assert-ProjectStaticFrontendProof -Proof $staticFrontendProvenance -Evidence $records -FrontendFingerprint $before -ContractSha256 $contractBefore -Image $VerifiedImages.frontend
        }catch{$passed=$false;$failureKind='StaticFrontendProofValidationFailed'}
    }
    if($RedisContinuityReview){
        $stable=$stable -and (Get-ProjectFingerprint Application).sha256 -ceq $application.sha256
        if($passed){
            try{
                $anchorsAfter=@(Get-ProjectRedisContinuityAnchors)
                if(($anchorsAfter|ConvertTo-Json -Depth 20 -Compress) -cne ($redisContinuityProvenance.anchors|ConvertTo-Json -Depth 20 -Compress)){throw 'Historical Redis anchors changed during review.'}
            }catch{$passed=$false;$failureKind='RedisContinuityValidationFailed'}
        }
    }
    if($RedisProofPath -and $passed){
        try{
            $proof=Get-Content -LiteralPath $redisProofFull -Raw|ConvertFrom-Json
            $adapter=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'RedisPlan.psm1')).Hash.ToLowerInvariant()
            $executor=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'redis-maintenance.ps1')).Hash.ToLowerInvariant()
            if($proof.status -cne 'passed' -or $proof.project -cne $prefix -or -not $proof.restart_proven -or -not $proof.counter_and_ttl_verified -or
               $proof.actual_test_count -ne 1 -or $proof.actual_test_id -cne 'redis_persistence_scenarios.RedisPersistenceAcceptance.test_after_recreation_same_storage_counter_and_ttl_not_reset' -or
               $proof.actual_test_output_sha256 -cne (Get-FileHash -LiteralPath ($redisPlanFull+'.after-phase.log')).Hash.ToLowerInvariant() -or
               $proof.plan_sha256 -cne $redisPlanHash -or $proof.adapter_sha256 -cne $adapter -or $proof.executor_sha256 -cne $executor -or
               $proof.qa_runner_sha256 -cne $redisRunnerHash -or $proof.contract_sha256 -cne $contractBefore -or
               $proof.application_sha256 -cne $application.sha256){throw 'Redis QA produced proof has wrong provenance.'}
            $stable=$stable -and (Get-ProjectFingerprint Application).sha256 -ceq $application.sha256 -and
                (Get-FileHash -LiteralPath $redisPlanFull).Hash.ToLowerInvariant() -ceq $redisPlanHash -and
                (Get-FileHash -LiteralPath (Join-Path $root 'tests/integration/redis_persistence_scenarios.py')).Hash.ToLowerInvariant() -ceq $redisRunnerHash
            $redisProvenance=@{plan_sha256=$redisPlanHash;proof_sha256=(Get-FileHash -LiteralPath $redisProofFull).Hash.ToLowerInvariant();adapter_sha256=$adapter;executor_sha256=$executor;qa_runner_sha256=$redisRunnerHash;redis_image_id=$proof.redis_image_id;storage=$proof.storage;restart_proven=$true;counter_and_ttl_verified=$true;application_sha256=$application.sha256}
            $redisProvenance.actual_test_count=$proof.actual_test_count;$redisProvenance.actual_test_id=$proof.actual_test_id;$redisProvenance.actual_test_output_sha256=$proof.actual_test_output_sha256
        }catch{$passed=$false;$failureKind='RedisProofValidationFailed'}
    }
    if($restoreProvenance){
        $stable=$stable -and $restoreProvenance.plan_sha256 -ceq (Get-FileHash -LiteralPath $RestorePlanPath).Hash.ToLowerInvariant() -and
            $restoreProvenance.manifest_sha256 -ceq (Get-FileHash -LiteralPath $RestoreManifestPath).Hash.ToLowerInvariant() -and
            $restoreProvenance.verifier_sha256 -ceq (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'restore_verifier.py')).Hash.ToLowerInvariant()
        if($passed -and $restoreState.features.mastersDocumentArchive){
            try{
                $resultPath=Join-Path $layout.workspace 'result.json'
                $restoreResult=Get-Content -LiteralPath $resultPath -Raw|ConvertFrom-Json
                if($restoreResult.status -cne 'passed' -or $restoreResult.isolated_project -cne $prefix -or
                   $restoreResult.verification.status -cne 'passed' -or -not $restoreResult.verification.read_only -or
                   $restoreResult.verification.tables -ne $restoreProvenance.schema_tables -or
                   $restoreResult.verification.migrations -ne $restoreProvenance.schema_migrations -or
                   $restoreResult.verification.archive_migration -cne $restoreProvenance.schema_archive_migration -or
                   $restoreResult.verification.personal_migration -cne $restoreProvenance.schema_personal_migration -or
                   $restoreResult.verification.workload_batch_migration -cne $restoreProvenance.schema_workload_batch_migration){
                    throw 'Archive verification result differs from the reviewed candidate backup.'
                }
                $restoreProvenance.schema_foreign_keys=$restoreResult.verification.foreign_keys
                if($restoreState.features.mastersPersonalDaily){$restoreProvenance.schema_personal_period_columns=$restoreResult.verification.personal_period_columns}
                $restoreProvenance.result_sha256=(Get-FileHash -LiteralPath $resultPath).Hash.ToLowerInvariant()
                Assert-ProjectRestoreSchemaBinding -State $restoreState -Provenance $restoreProvenance -RequireVerifiedRelationships
            }catch{$passed=$false;$failureKind='RestoreArchiveVerificationFailed'}
        }
    }
    if($frontendBuildProvenance){
        $stable=$stable -and $frontendBuildProvenance.artifact_sha256 -ceq (Get-FileHash -LiteralPath $FrontendBuildProofPath).Hash.ToLowerInvariant()
    }
    if($qaCaseProvenance){
        $qaAfter=Assert-ProjectResolvedCaseCoverage -Path $QACaseCoveragePath -BackendFingerprint $before -ContractSha256 $contractBefore -RepositoryRoot $root
        $stable=$stable -and (($qaCaseProvenance|ConvertTo-Json -Depth 16 -Compress) -ceq ($qaAfter|ConvertTo-Json -Depth 16 -Compress))
    }
    if($focalCaseProvenance){
        $focalAfter=Assert-ProjectFocalResolvedCoverage -BackendFingerprint $before -ContractSha256 $contractBefore -RepositoryRoot $root
        $stable=$stable -and (($focalCaseProvenance|ConvertTo-Json -Depth 16 -Compress) -ceq ($focalAfter|ConvertTo-Json -Depth 16 -Compress))
    }
    $result = if (-not $passed) {
        'failed'
    }
    elseif (-not $stable) {
        'unstable'
    }
    else {
        'passed'
    }
    $limits = @(
        'stdout_not_retained'
        'observed_images_are_not_proof_of_executed_runtime'
    )
    if (-not $revision) {
        $limits += 'no_git_commit'
    }
    if (-not $stable) {
        $limits += 'sources_changed_during_execution'
    }
    $entry = [ordered]@{
        schema_version = '1.1'
        contract_sha256 = $contractBefore
        verified_images = $(if ($passed -and $stable) {$VerifiedImages} else {@{}})
        run_id = [guid]::NewGuid().ToString()
        suite = $Suite
        environment = $Environment
        runtime_project = $prefix
        restore_provenance = $restoreProvenance
        redis_provenance = $redisProvenance
        redis_continuity_provenance = $(if($passed -and $stable){$redisContinuityProvenance}else{$null})
        legacy_component_provenance = $(if($passed -and $stable){$legacyComponentProvenance}else{$null})
        legacy_application_provenance = $(if($passed -and $stable){$legacyApplicationProvenance}else{$null})
        frontend_static_provenance = $(if($passed -and $stable){$staticFrontendProvenance}else{$null})
        frontend_build_provenance = $(if($passed -and $stable){$frontendBuildProvenance}else{$null})
        qa_case_provenance = $(if($passed -and $stable){$qaCaseProvenance}else{$null})
        focal_case_provenance = $(if($passed -and $stable){$focalCaseProvenance}else{$null})
        started_at_utc = $start.ToString('o')
        finished_at_utc = [DateTimeOffset]::UtcNow.ToString('o')
        display_timezone = 'America/Lima'
        result = $result
        failure_kind = $failureKind
        runner_exit_code = $(if ($result -eq 'passed') { 0 } else { 1 })
        git_commit = $revision
        tested_scope = $before
        application_context = $application
        repository_context = $repository
        source_stable = $stable
        pre_execution_service_images = $images
        observed_service_images = $afterImages
        execution_target = $ExecutionTarget
        execution_image_id = $executionImage
        command_ids = @($CommandIds)
        output_retained = $false
        limits = $limits
    }

    # Persist only selected fields: never raw output, environment arguments,
    # exception messages, HTTP bodies or fixtures.
    $json = $entry | ConvertTo-Json -Depth 8 -Compress
    $directory = Join-Path $root '.artifacts'
    $path = Join-Path $directory 'executions.jsonl'
    $mutex = [Threading.Mutex]::new($false, 'Local\TFMExecutionLedger')
    $locked = $false
    try {
        $locked = $mutex.WaitOne(30000)
        if (-not $locked) {
            throw 'Registro técnico ocupado.'
        }
        [IO.Directory]::CreateDirectory($directory) | Out-Null
        [IO.File]::AppendAllText($path, $json + [char]10, [Text.UTF8Encoding]::new($false))
    }
    finally {
        if ($locked) {
            $mutex.ReleaseMutex()
        }
        $mutex.Dispose()
    }

    Write-Output (
        '{0}: {1}; alcance={2}; archivos={3}; registro=.artifacts/executions.jsonl' -f
        $Suite, $result, $Scope, $before.file_count
    )
    if ($result -ne 'passed') {
        throw 'Verificación fallida o fuentes cambiantes; salida no guardada para evitar secretos. Consultar el runner propietario para diagnóstico.'
    }
}

Export-ModuleMember -Function Invoke-EvidencedCheck
