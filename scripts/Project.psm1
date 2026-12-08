$script:ProjectRoot = Split-Path -Parent $PSScriptRoot

function Get-ProjectRoot {
    $script:ProjectRoot
}

function Assert-ProjectComposePrefix {
    param([string[]]$Arguments)
    if ($Arguments.Count -lt 1 -or $Arguments[0] -cne 'compose') {
        throw 'Only a compose option prefix is allowed.'
    }
    $options = @('--project-directory', '--project-name', '--env-file', '--file', '--profile')
    for ($index = 1; $index -lt $Arguments.Count; $index += 2) {
        if ($Arguments[$index] -cnotin $options -or $index + 1 -ge $Arguments.Count -or
            [string]::IsNullOrWhiteSpace($Arguments[$index + 1]) -or $Arguments[$index + 1].StartsWith('--')) {
            throw 'Compose prefix contains a subcommand, unsupported option or missing option value.'
        }
    }
    $true
}

function Set-ProjectHostEnvironment {
    # Session-only configuration; does not change global tool settings or move caches.
    $runtime = Join-Path (Split-Path -Parent $script:ProjectRoot) '.local-runtime/host'
    $locations = @{
        TEMP = Join-Path $runtime 'tmp'
        TMP = Join-Path $runtime 'tmp'
        npm_config_cache = Join-Path $runtime 'npm-cache'
        NODE_COMPILE_CACHE = Join-Path $runtime 'node-compile-cache'
        PIP_CACHE_DIR = Join-Path $runtime 'pip-cache'
        XDG_CACHE_HOME = Join-Path $runtime 'cache'
        BUILDX_CONFIG = Join-Path $runtime 'buildx'
        PLAYWRIGHT_BROWSERS_PATH = Join-Path $script:ProjectRoot 'tests/e2e/.browsers'
    }
    foreach ($name in $locations.Keys) {
        [IO.Directory]::CreateDirectory($locations[$name]) | Out-Null
        [Environment]::SetEnvironmentVariable($name, $locations[$name], 'Process')
    }
    [Environment]::SetEnvironmentVariable('PYTHONDONTWRITEBYTECODE', '1', 'Process')
    [pscustomobject]$locations
}

function Get-ProjectInventory {
    param(
        [ValidateSet('Application', 'Repository', 'Root', 'Backend', 'Frontend')]
        [string]$Scope = 'Application'
    )

    $roots = switch ($Scope) {
        'Application' { @('backend', 'frontend', 'contracts') }
        'Repository' { @('backend', 'frontend', 'contracts', 'scripts', 'tests') }
        'Root' { @('contracts', 'scripts') }
        'Backend' { @('backend', 'contracts') }
        'Frontend' { @('frontend', 'contracts') }
    }
    $exclusions = @(
        '!**/.git/**'
        '!**/.venv*/**'
        '!**/venv/**'
        '!**/node_modules/**'
        '!**/dist/**'
        '!**/build/**'
        '!**/__pycache__/**'
        '!**/*.pyc'
        '!**/.pytest_cache/**'
        '!**/.ruff_cache/**'
        '!**/.mypy_cache/**'
        '!**/test-results/**'
        '!**/playwright-report/**'
        '!**/.artifacts/**'
        '!**/.fixtures/**'
        '!**/.browsers/**'
        '!**/.audit-venv/**'
        '!**/.env'
        '!**/.env.*'
        '!**/logs/**'
        '!**/tmp/**'
        '!**/temp/**'
        '!**/*.log'
        '!**/*.cache'
        '!**/secrets/**'
        '!**/credentials/**'
        '!**/private/**'
        '!**/data/**'
        '!**/uploads/**'
    )
    $arguments = @('--files', '--hidden')
    foreach ($pattern in $exclusions) {
        $arguments += @('--glob', $pattern)
    }

    Push-Location $script:ProjectRoot
    try {
        $paths = @(
            & rg @arguments @roots |
                ForEach-Object { $_.Replace([char]92, [char]47) }
        )
        if ($LASTEXITCODE -ne 0) {
            throw 'No se pudo inventariar el alcance técnico.'
        }
        if ($Scope -in @('Root', 'Repository')) {
            $paths += @(
                'AGENTS.md'
                'README.md'
                '.editorconfig'
                '.gitattributes'
                '.gitignore'
                '.env.example'
                'compose.yaml'
                'compose.acceptance.yaml'
            ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }
        }
        $paths = @($paths | Select-Object -Unique)
        [Array]::Sort($paths, [StringComparer]::Ordinal)
        $paths
    }
    finally {
        Pop-Location
    }
}

function Get-ProjectFingerprint {
    param(
        [ValidateSet('Application', 'Repository', 'Root', 'Backend', 'Frontend')]
        [string]$Scope = 'Application'
    )

    $paths = @(Get-ProjectInventory -Scope $Scope)
    $lines = foreach ($path in $paths) {
        $file = Join-Path $script:ProjectRoot $path
        $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
        '{0}:{1}' -f $path, $hash
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($lines -join [char]10))
        $value = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '')
        [pscustomobject]@{
            scope = $Scope
            algorithm = 'sha256-paths-ordinal-v2'
            file_count = $paths.Count
            sha256 = $value.ToLowerInvariant()
        }
    }
    finally {
        $sha.Dispose()
    }
}


function Get-ProjectQaContext {
    param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{12}$')][string]$QaId)
    if($QaId -cne '63356fc05c24'){throw 'Only the technically reviewed isolated QA id is allowed.'}
    $root=[IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $script:ProjectRoot) ('.local-runtime/qa/'+$QaId)))
    $ancestor=$root
    while($ancestor){
        if((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'QA context cannot contain links/junctions.'}
        $ancestor=Split-Path -Parent $ancestor
    }
    [pscustomobject]@{id=$QaId;project=('tfm-platform-qa-'+$QaId);root=$root;env_file=(Join-Path $root 'qa.env');compose_file=(Join-Path $root 'compose.qa.yaml');marker=(Join-Path $root 'qa-ownership.json');base_url='http://127.0.0.1:15176'}
}

function Set-ProjectQaEnvironment {
    param([Parameter(Mandatory)]$Context)
    $marker=Get-Content -LiteralPath $Context.marker -Raw|ConvertFrom-Json
    if($marker.project -cne $Context.project -or $marker.root -cne $Context.root){throw 'QA ownership marker mismatch.'}
    $values=@{}
    foreach($line in Get-Content -LiteralPath $Context.env_file){
        if($line -match '^([A-Z_]+)=(.*)$'){$values[$matches[1]]=$matches[2]}else{throw 'Invalid private QA environment file.'}
    }
    $allowed=@('DJANGO_SECRET_KEY','POSTGRES_PASSWORD','DJANGO_DEBUG','DJANGO_ALLOWED_HOSTS','DJANGO_CSRF_TRUSTED_ORIGINS','PUBLIC_BASE_URL','RATE_LIMIT_NAMESPACE','POSTGRES_IMAGE','REDIS_IMAGE','MAILPIT_IMAGE','NOTIFICATIONS_SSE_ENABLED','METADATA_CACHE_ENABLED','REDIS_LIMITS_MAXMEMORY','OPS_WORKER_STALE_SECONDS','OPS_BACKLOG_SECONDS','OPS_RECENT_FAILURE_SECONDS','OPS_DISK_MIN_FREE_BYTES','OPS_MEMORY_MAX_PERCENT')
    $allowed+=@('ACCESS_REQUEST_TTL_SECONDS','ACCESS_REQUEST_WINDOW_SECONDS','ACCESS_REQUEST_COOLDOWN_SECONDS','ACCESS_REQUEST_EMAIL_LIMIT','ACCESS_REQUEST_EMAIL_WINDOW','ACCESS_REQUEST_ORIGIN_LIMIT','ACCESS_REQUEST_ORIGIN_WINDOW','ACCESS_REQUEST_GLOBAL_LIMIT','ACCESS_REQUEST_GLOBAL_WINDOW','ACCESS_REQUEST_UNVERIFIED_CAPACITY','ACCESS_REQUEST_MAIL_CAPACITY','ACCESS_REQUEST_CONFIRM_LIMIT','ACCESS_REQUEST_CONFIRM_WINDOW')
    if(@($values.Keys|Where-Object {$_ -notin $allowed}).Count -or
       $values.DJANGO_SECRET_KEY -cnotmatch '^synthetic-qa-[a-f0-9]{64}$' -or
       $values.POSTGRES_PASSWORD -cnotmatch '^qa-[a-f0-9]{64}$' -or
       $values.PUBLIC_BASE_URL -cne $Context.base_url -or
       $values.RATE_LIMIT_NAMESPACE -cne ('tfm:platform-qa:'+$Context.id)) {throw 'QA requires its own strictly synthetic configuration.'}
    $saved=@{}
    foreach($name in $values.Keys){$saved[$name]=[Environment]::GetEnvironmentVariable($name,'Process');[Environment]::SetEnvironmentVariable($name,$values[$name],'Process')}
    $saved
}

function Get-ProjectComposeArguments {
    param(
        [ValidateSet('development', 'acceptance','isolated-qa')]
        [string]$Environment = 'development',
        [switch]$PrivateAccess,
        [switch]$GmailMail,
        [string]$QaId = ''
    )

    if($Environment -eq 'isolated-qa'){
        if($PrivateAccess -or $GmailMail -or -not $QaId){throw 'Isolated QA forbids private/Gmail profiles and needs reviewed id.'}
        $qa=Get-ProjectQaContext -QaId $QaId
        if(-not(Test-Path -LiteralPath $qa.env_file) -or -not(Test-Path -LiteralPath $qa.compose_file)){throw 'Reviewed QA files must be prepared first.'}
        return @('compose','--project-name',$qa.project,'--env-file',$qa.env_file,'--file',(Join-Path $script:ProjectRoot 'compose.yaml'),'--file',$qa.compose_file,'--profile','application')
    }
    if($QaId){throw 'QA id cannot select an existing environment.'}
    if ($PrivateAccess -and $Environment -ne 'development') {
        throw 'El perfil privado solo corresponde a demo, nunca a aceptación.'
    }
    if ($GmailMail -and (-not $PrivateAccess -or $Environment -ne 'development')) {
        throw 'Gmail solo puede incorporarse al perfil privado de demo.'
    }

    $project = if ($Environment -eq 'acceptance') {
        'tfm-inc001-acceptance'
    }
    else {
        'tfm-inc001-local'
    }
    $envFile = if ($Environment -eq 'acceptance') { '.env.acceptance' } else { '.env' }
    $arguments = @(
        'compose', '--project-name', $project
        '--env-file', (Join-Path $script:ProjectRoot $envFile)
        '--file', (Join-Path $script:ProjectRoot 'compose.yaml')
    )
    if ($Environment -eq 'acceptance') {
        $arguments += @(
            '--file', (Join-Path $script:ProjectRoot 'compose.acceptance.yaml')
        )
    }
    if ($PrivateAccess) {
        $arguments += @('--file', (Join-Path $script:ProjectRoot 'compose.private.yaml'), '--profile', 'private')
    }
    if ($GmailMail) {
        $arguments += @('--file', (Join-Path $script:ProjectRoot 'compose.mail-private.yaml'))
    }
    $arguments += @('--profile', 'application')
    $arguments
}

function Get-ProjectMaestrasSourceMountArguments {
    [CmdletBinding()]
    param(
        [ValidateSet('development', 'acceptance')]
        [string]$Environment
    )
    if ($Environment -ne 'development') {
        throw 'Las fuentes reales solo se permiten en una tarea explícita de demo.'
    }
    $inputsRoot = Join-Path (Split-Path -Parent $script:ProjectRoot) 'inputs'
    foreach ($folder in @('01_Matriz_Unica', '02_Matriz_Back_Agrgupados')) {
        $source = Join-Path $inputsRoot $folder
        if (-not (Test-Path -LiteralPath $source -PathType Container)) {
            throw 'Directorio de fuentes autorizado no disponible.'
        }
        '--volume'
        '{0}:/maestras-sources/{1}:ro' -f $source, $folder
    }
    '--env'
    'MAESTRAS_SOURCE_ROOT=/maestras-sources'
}


function Get-ProjectReleaseState {
    $fingerprints = @{}
    foreach ($scope in @('Root','Backend','Frontend','Application')) {
        $fingerprints[$scope] = Get-ProjectFingerprint -Scope $scope
    }
    $contract=Get-Content -LiteralPath (Join-Path $script:ProjectRoot 'contracts/access.openapi.json') -Raw|ConvertFrom-Json
    $incrementOperations=@('listOwnOperationJobs','previewMasterConflicts','listMasterImportDiagnostics','createMasterImportDiagnosticsReportJob')
    $operationIds=@(foreach($path in $contract.paths.PSObject.Properties){foreach($method in $path.Value.PSObject.Properties){if($method.Value.operationId){$method.Value.operationId}}})
    $archiveOperations=@(@('archiveMasterSource','archiveMasterVersion') | Where-Object {$_ -in $operationIds})
    if($archiveOperations.Count -notin @(0,2)){throw 'Release contract must declare both archive operations together.'}
    $personalSchemas=@(@('Master','MasterDetail') | Where-Object {
        'personal' -cin @($contract.components.schemas.$_.properties.kind.enum)
    })
    if($personalSchemas.Count -notin @(0,2)){throw 'Release contract must declare Personal on both master schemas.'}
    $pretemporalOperations=@(@('listPretemporalLoads','uploadPretemporal','listPretemporalRows') | Where-Object {$_ -in $operationIds})
    if($pretemporalOperations.Count -notin @(0,3)){throw 'Release contract must declare all three Pretemporal operations.'}
    $workloadOperations=@(@('classifyPretemporalLoad','listWorkloadBatches','createWorkloadBatch','getWorkloadBatch','downloadWorkloadBatch') | Where-Object {$_ -in $operationIds})
    if($workloadOperations.Count -notin @(0,5) -or ($workloadOperations.Count -eq 5 -and $pretemporalOperations.Count -ne 3)){
        throw 'Workload generation requires all five operations and the preceding Pretemporal contract.'
    }
    [pscustomobject]@{
        fingerprints = $fingerprints
        frontend_source_file_count = @(Get-ProjectInventory Frontend|Where-Object {$_.StartsWith('frontend/')}).Count
        qa_case_verifier_sha256 = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'CaseEvidence.psm1')).Hash.ToLowerInvariant()
        contract_sha256 = (Get-FileHash -LiteralPath (Join-Path $script:ProjectRoot 'contracts/access.openapi.json')).Hash.ToLowerInvariant()
        features=@{increment110=@($incrementOperations|Where-Object {$_ -in $operationIds}).Count -gt 0;accessRequests119=@($operationIds|Where-Object {$_ -in @('submitAccessRequest','confirmAccessRequestEmail','approveAccessRequest','getAdministrativeAccessRequestOptions')}).Count -gt 0;mastersDocumentArchive=$archiveOperations.Count -eq 2;mastersPersonalDaily=$personalSchemas.Count -eq 2;workloadsPretemporal=$pretemporalOperations.Count -eq 3;workloadsGeneration=$workloadOperations.Count -eq 5}
        redis_continuity_verifier_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'RedisContinuity.psm1')).Hash.ToLowerInvariant()
        redis_adapter_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'RedisPlan.psm1')).Hash.ToLowerInvariant()
        redis_executor_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'redis-maintenance.ps1')).Hash.ToLowerInvariant()
        redis_qa_runner_sha256=(Get-FileHash -LiteralPath (Join-Path $script:ProjectRoot 'tests/integration/redis_persistence_scenarios.py')).Hash.ToLowerInvariant()
    }
}


function Assert-ProjectRestoreSchemaBinding {
    param([Parameter(Mandatory)]$State,[Parameter(Mandatory)]$Provenance,[switch]$RequireVerifiedRelationships)
    $archive=$State.features.mastersDocumentArchive
    $personal=$State.features.mastersPersonalDaily
    $pretemporal=$State.features.workloadsPretemporal
    $workloadGeneration=$State.features.workloadsGeneration
    if($personal -and -not $archive){throw 'Personal requires the preceding Maestras archive schema.'}
    if($workloadGeneration -and -not $pretemporal){throw 'Workload generation requires the preceding Pretemporal schema.'}
    if(-not $State.features.accessRequests119 -and -not $archive){return}
    $migrations=if($personal){45}elseif($archive){44}else{43}
    $tables=50
    $relationships=91
    if($pretemporal){$migrations++;$tables+=2;$relationships+=2}
    if($workloadGeneration){$migrations++;$tables++;$relationships++}
    if($Provenance.schema_tables -ne $tables -or $Provenance.schema_migrations -ne $migrations){
        throw "Restore requires exactly $tables tables and $migrations migrations for the reviewed contract."
    }
    if($pretemporal -and $Provenance.schema_pretemporal_migration -cne '0001_initial'){throw 'Pretemporal restore requires its initial migration.'}
    if(-not $pretemporal -and $Provenance.schema_pretemporal_migration){throw 'Pretemporal schema cannot attest a previous contract.'}
    if($workloadGeneration -and $Provenance.schema_workload_batch_migration -cne '0002_workloadbatch'){throw 'Workload generation requires its exact additive migration.'}
    if(-not $workloadGeneration -and $Provenance.schema_workload_batch_migration){throw 'A workload generation schema cannot attest a previous contract.'}
    if($archive){
        if($Provenance.schema_archive_migration -cne '0008_source_version_archival'){
            throw 'Archive restore is missing the exact Maestras schema migration.'
        }
        if($RequireVerifiedRelationships -and
           ($Provenance.schema_foreign_keys -ne $relationships -or $Provenance.result_sha256 -cnotmatch '^[a-f0-9]{64}$')){
            throw "Archive restore requires the verifier result for $relationships database relationships."
        }
    }elseif($Provenance.schema_archive_migration){
        throw 'An archive schema cannot attest the previous contract.'
    }
    if($personal){
        if($Provenance.schema_personal_migration -cne '0009_personal_daily_periods' -or
           ($RequireVerifiedRelationships -and $Provenance.schema_personal_period_columns -ne 5)){
            throw 'Personal restore requires the exact migration and five verified period column lengths.'
        }
    }elseif($Provenance.schema_personal_migration -or $Provenance.schema_personal_period_columns){
        throw 'A Personal schema cannot attest the preceding contract.'
    }
}

function Get-ProjectReleaseCatalog {
    # IDs below are emitted by existing app.ps1/Evidence checks. Unmapped new
    # domains fail closed until the owner's real runner is identified.
    @{
        'backend-quality' = @{scope='Backend';commands=@('source-encoding','dependency-boundaries','ruff-check','ruff-format-check','django-check','migration-drift','route-contract','boundary-tests');runner='app.ps1 quality -Component backend'}
        'contract-schema' = @{scope='Root';commands=@('openapi-validator');runner='app.ps1 contract-check'}
        'contract-compatibility' = @{scope='Root';commands=@('legacy-compatibility');runner='Existing evidenced contract checks; owner must retain compatibility projection'}
        'additive-migrations' = @{scope='Backend';commands=@('pg-platform-migration-preservation');runner='tests/integration/run-postgres.ps1 via QA release collection; ledger f63e1b17-27bc-48d2-9eba-15713379dbfe (corrected freeze)'}
        'authorization-isolation' = @{scope='Backend';commands=@('pg-platform-authorization');runner='tests/integration/run-postgres.ps1 via QA release collection; owner/CAS/fanout cases'}
        'concurrency-delivery' = @{scope='Backend';commands=@('pg-platform-concurrency');runner='tests/integration/run-postgres.ps1 via QA release collection; claim/replay/uncertain cases'}
        'file-export-safety' = @{scope='Backend';commands=@('csv-unicode-boundary');runner='QA seven release collection via run-postgres.ps1; tests.test_master_files.MasterFileTests.test_generated_csv_unicode_formula_prefixes_and_exact_xlsx_text'}
        'http-boundaries' = @{scope='Backend';commands=@('pagination-boundary','sse-http-boundary');runner='Actual QA11 PostgreSQL collection via run-postgres.ps1; pagination and routed SSE regressions'}
        'backend-image' = @{scope='Backend';commands=@('source-image-compare');runner='Existing source/image inventory checks through Evidence.psm1'}
        'increment110-api' = @{scope='Backend';commands=@('pg-increment-api');runner='app.ps1 increment-pg -IncrementCollection api -> run-postgres.ps1 -TestLabel tests.test_increment_api'}
        'access-request-public' = @{scope='Backend';commands=@('pg-access-request-flow','pg-access-request-races');runner='Existing run-postgres.ps1; actual flow18 and races4, one evidence entry per executed command'}
        'access-request-administration' = @{scope='Backend';commands=@('pg-access-request-flow','pg-access-request-races','pg-access-request-legacy-activation');runner='Existing PostgreSQL runner; all-area/subset/CAS/direct invitation plus legacy activation'}
        'access-request-mail' = @{scope='Backend';commands=@('pg-access-request-flow','pg-access-request-legacy-mail');runner='Existing PostgreSQL runner; request capture/CAS/typed notice and complete legacy mail lock/routing cohort15'}
        'access-request-migration' = @{scope='Backend';commands=@('pg-access-request-migration');runner='Existing PostgreSQL runner; actual historical45-table conservation and typed SQL guards, Root run30b50224'}
        'access-request-ui' = @{scope='Application';commands=@('qa-access-request-ui');runner='Existing Playwright desktop AR-B01/AR-B02/AR-B03 actual current-source passes, no retries, explicit Root window'}
        'increment110-internals' = @{scope='Backend';commands=@('pg-increment-internals');runner='app.ps1 increment-pg -IncrementCollection internals -> run-postgres.ps1 -TestLabel tests.test_internal_increment (scheduler, rules/history, resources, query baselines)'}
        'increment110-acceptance' = @{scope='Backend';commands=@('pg-increment-acceptance');runner='app.ps1 increment-pg -IncrementCollection acceptance -> run-postgres.ps1 -TestLabel increment_acceptance_scenarios; actual QA13'}
        'increment110-browser-api' = @{scope='Application';commands=@('qa-increment-contract');runner='Existing Playwright increment-contract.spec.ts --grep "Incremento110 conflicto API"; actual separate API case only after passing'}
        'increment110-ui' = @{scope='Application';commands=@('qa-increment-ui');runner='Existing Playwright increment-contract.spec.ts --grep-invert "Incremento110 conflicto API": four actual UI cases (own operations, preferences, conflict/mobile, diagnostics); emit only after passing'}
        'redis-persistent-aof' = @{scope='Root';commands=@('redis-aof-persistence','redis-restart-cap');runner='infra.ps1 redis-verify, actual QA after-phase, exact plan/AOF and reviewed restart; proof provenance required'}
        'root-maintenance-guards' = @{scope='Root';commands=@('redis-plan-guards','restore-plan-bindings');runner='app.ps1 root-check -IncludeTests -> existing root-check.ps1 -GuardTests; pure fake metadata/dump tests, zero Docker within tests'}
        'platform-http-pipeline' = @{scope='Application';commands=@('qa-platform-http-pipeline');runner='Existing QA runner: tests/e2e/specs/platform-boundaries.spec.ts; actual HTTP pipeline campaign ledger'}
        'platform-realtime' = @{scope='Application';commands=@('qa-platform-realtime');runner='Existing QA runner: tests/e2e/specs/platform-boundaries.spec.ts; actual SSE/revocation campaign ledger'}
        'platform-bounded-reads' = @{scope='Application';commands=@('qa-platform-bounded-reads');runner='Existing QA runner: tests/e2e/specs/platform-boundaries.spec.ts; actual bounded reads campaign ledger'}
        'synthetic-restore-rehearsal' = @{scope='Root';commands=@('synthetic-restore-rehearsal');runner='app.ps1 restore-run with reviewed exact synthetic manifest/plan and actual restore project provenance'}
        'frontend-quality' = @{scope='Frontend';commands=@('prettier-check','eslint-check','feature-boundaries','typescript-check');runner='app.ps1 quality -Component frontend -SourceOnly'}
        'frontend-image' = @{scope='Frontend';commands=@('source-image-compare','frontend-build');runner='Existing Frontend source/image inventory and actual build checks through Evidence.psm1'}
        'frontend-functional' = @{scope='Application';commands=@('frontend-tests');runner='Actual integrated browser campaign through QA Evidence runner; no inferred command IDs'}
    }
}

function Get-ProjectPromotionServices {
    param([ValidateSet('backend','frontend','mail-worker','platform-worker','all')][string]$Component,
          [switch]$PrivateAccess)
    if ($PrivateAccess) {
        switch ($Component) {
            backend {@{image='backend';service='backend-private'}}
            frontend {@{image='frontend';service='frontend-private'}}
            platform-worker {throw 'Platform worker has no private duplicate; select up -Component platform-worker explicitly.'}
            mail-worker {throw 'Worker has no private duplicate; select up -Component mail-worker explicitly.'}
            all {@{image='backend';service='backend-private'};@{image='frontend';service='frontend-private'}}
        }
    } else {
        $names=if($Component -eq 'all'){@('backend','frontend','mail-worker','platform-worker')}else{@($Component)}
        foreach($name in $names){@{image=$name;service=$name}}
    }
}

function Assert-ProjectFrontendBuildPair {
    # Pure validation of separate actual build, inventory and explicit binding.
    param($Requirement,$State,[object[]]$Evidence,[string]$ExpectedImage)
    if($ExpectedImage -cnotmatch '^sha256:[a-f0-9]{64}$' -or $Requirement.scope -cne 'Frontend' -or
       'source-image-compare' -notin $Requirement.command_ids -or 'frontend-build' -notin $Requirement.command_ids){throw 'Gate: frontend pair cannot omit build or inventory.'}
    $ids=@($Requirement.build_run_id,$Requirement.run_id,$Requirement.binding_run_id)
    if(@($ids|Where-Object { -not $_ }).Count -or @($ids|Select-Object -Unique).Count -ne 3){throw 'Gate: separate frontend proofs required.'}
    $records=@(foreach($id in $ids){
        $matches=@($Evidence|Where-Object run_id -ceq $id)
        if($matches.Count -ne 1){throw 'Gate: frontend pair proof missing or ambiguous.'}
        $e=$matches[0];$current=$State.fingerprints.Frontend
        if(-not $current -or $e.result -cne 'passed' -or $e.runner_exit_code -ne 0 -or -not $e.source_stable -or
           $e.environment -cne $Requirement.environment -or $e.tested_scope.scope -cne 'Frontend' -or
           $e.contract_sha256 -cne $State.contract_sha256 -or $e.tested_scope.sha256 -cne $current.sha256 -or
           $e.tested_scope.algorithm -cne $current.algorithm -or $e.tested_scope.file_count -ne $current.file_count){throw 'Gate: frontend pair failed, stale or from another scope.'}
        $e
    })
    $build=$records[0];$inventory=$records[1];$binding=$records[2];$p=$binding.frontend_build_provenance
    if('frontend-build' -notin $build.command_ids -or 'source-image-compare' -notin $inventory.command_ids -or
       $inventory.verified_images.frontend -cne $ExpectedImage -or $binding.verified_images.frontend -cne $ExpectedImage -or
       'frontend-build-artifact-binding' -notin $binding.command_ids -or 'source-image-compare' -notin $binding.command_ids -or
       $binding.suite -cne 'frontend-build-artifact-binding' -or -not $p -or $p.build_run_id -cne $build.run_id -or
       $p.image -cne $ExpectedImage -or $p.artifact_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
       $State.frontend_source_file_count -lt 1 -or $p.inventory_files -ne $State.frontend_source_file_count){throw 'Gate: frontend build/image binding missing or inconsistent.'}
    $recordHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($build|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant()
    if($p.build_record_sha256 -cne $recordHash){throw 'Gate: original frontend build record changed.'}
    if($build.verified_images.frontend -and $build.verified_images.frontend -cne $ExpectedImage){throw 'Gate: different frontend build image.'}
    $ExpectedImage
}

function Assert-ProjectEvidenceGate {
    # Pure verifier: no Docker, deployment, login or secret access.
    param([Parameter(Mandatory)]$Manifest, [Parameter(Mandatory)]$State,
          [Parameter(Mandatory)][object[]]$Evidence,
          [ValidateSet('build','acceptance','isolated-qa','promotion')][string]$Phase = 'promotion',
          [ValidateSet('development','acceptance','isolated-qa')][string]$TargetEnvironment = 'development',
          [ValidateSet('backend','frontend','mail-worker','platform-worker')][string[]]$SelectedServices = @('backend'),
          [string]$RuntimeProject = '')
    if ($Manifest.version -ne 1 -or $Manifest.contract_sha256 -cne $State.contract_sha256 -or
        -not $Manifest.requirements -or @($Manifest.requirements).Count -eq 0) { throw 'Gate: manifiesto/contrato/selección de riesgos inválidos.' }
    if($Phase -eq 'isolated-qa' -and ($TargetEnvironment -ne 'isolated-qa' -or $RuntimeProject -cne 'tfm-platform-qa-63356fc05c24' -or $Manifest.runtime_project -cne $RuntimeProject)){throw 'Isolated QA gate cannot authorize any other project.'}
    if($TargetEnvironment -eq 'isolated-qa' -and $Phase -notin @('build','isolated-qa')){throw 'Isolated QA needs its dedicated gate phase.'}
    if($Phase -eq 'acceptance' -and $TargetEnvironment -ne 'acceptance'){throw 'Acceptance gate cannot authorize demo/private deployment.'}
    if (-not $SelectedServices -or @($SelectedServices | Select-Object -Unique).Count -ne $SelectedServices.Count) { throw 'Gate: invalid/duplicate service selection.' }
    $catalog = Get-ProjectReleaseCatalog
    $mandatory = @()
    if (@($SelectedServices | Where-Object {$_ -in @('backend','mail-worker','platform-worker')}).Count) {
        $mandatory += @('backend-quality','contract-schema','contract-compatibility','additive-migrations','authorization-isolation','concurrency-delivery','file-export-safety','http-boundaries')
        if($Phase -ne 'build'){$mandatory += 'backend-image'}
        if($State.features.increment110){$mandatory+=@('increment110-api','increment110-internals','increment110-acceptance','root-maintenance-guards')}
        if($State.features.accessRequests119){$mandatory+=@('access-request-public','access-request-administration','access-request-mail','access-request-migration')}
        if($Phase -eq 'promotion'){$mandatory += @('platform-http-pipeline','platform-realtime','platform-bounded-reads','synthetic-restore-rehearsal')}
        if($State.features.increment110 -and $Phase -eq 'promotion'){$mandatory+=@('increment110-browser-api','redis-persistent-aof')}
    }
    if ('frontend' -in $SelectedServices) {
        $mandatory += 'frontend-quality'
        if($Phase -ne 'build'){$mandatory += 'frontend-image'}
        if($Phase -eq 'promotion'){$mandatory += 'frontend-functional'}
        if($State.features.increment110 -and $Phase -eq 'promotion'){$mandatory+=@('increment110-browser-api','increment110-ui')}
        if($State.features.accessRequests119 -and $Phase -eq 'promotion'){$mandatory+='access-request-ui'}
    }
    $declared = @($Manifest.requirements | ForEach-Object risk)
    foreach ($risk in $mandatory) {
        if ($risk -notin $declared) { throw "Gate: mandatory risk missing: $risk" }
    }
    foreach ($requirement in $Manifest.requirements) {
        if (-not $catalog.ContainsKey([string]$requirement.risk)) { throw 'Gate: arbitrary risk is not in the mandatory catalog.' }
        $rule=$catalog[[string]$requirement.risk]
        if ($rule.blocked) { throw ('Gate: '+$rule.blocked) }
        if ($requirement.scope -cne $rule.scope) { throw 'Gate: risk scope does not match its runner.' }
        $requiredCommands=if($requirement.static_dist_review){
            if($requirement.risk -cne 'frontend-image' -or $requirement.legacy_application_review -or $requirement.current_browser_case_review -or
               $requirement.legacy_component_review -or $requirement.case_coverage_review -or $requirement.focal_coverage_review -or $requirement.redis_continuity_review){throw 'Gate: static dist proof is restricted to frontend-image only.'}
            @('runtime-dist-compare')
        }elseif($requirement.current_browser_case_review){
            if($Phase -cne 'promotion' -or $requirement.risk -notin @('access-request-ui','frontend-functional') -or
               $requirement.legacy_application_review -or $requirement.legacy_component_review -or $requirement.case_coverage_review -or $requirement.focal_coverage_review -or $requirement.redis_continuity_review){throw 'Gate: actual current browser case review limited to119 UI/functional risks.'}
            @('legacy-application-review')
        }elseif($requirement.legacy_application_review){
            if($Phase -cne 'promotion' -or $requirement.risk -notin @('increment110-browser-api','increment110-ui','platform-http-pipeline','platform-bounded-reads') -or
               $requirement.legacy_component_review -or $requirement.case_coverage_review -or $requirement.focal_coverage_review -or $requirement.redis_continuity_review){throw 'Gate: application review limited to four unchanged inherited promotion risks.'}
            @('legacy-application-review')
        }elseif($requirement.legacy_component_review){
            if($Phase -notin @('build','isolated-qa','promotion') -or $requirement.risk -notin @('additive-migrations','authorization-isolation','increment110-api','increment110-acceptance','concurrency-delivery','file-export-safety','http-boundaries','increment110-internals') -or
               $requirement.case_coverage_review -or $requirement.focal_coverage_review -or $requirement.redis_continuity_review){throw 'Gate: component review restricted to the eight reviewed build risks.'}
            @('legacy-component-review')
        }elseif($requirement.redis_continuity_review){
            if($requirement.risk -cne 'redis-persistent-aof'){throw 'Gate: Redis continuity review cannot replace another risk.'}
            @('redis-persistence-continuity-review')
        }elseif($requirement.focal_coverage_review){
            if($requirement.risk -notin @('increment110-internals','concurrency-delivery','file-export-safety','http-boundaries')){throw 'Gate: focal case review cannot replace this risk runner.'}
            @('focal-case-coverage-review')
        }elseif($requirement.case_coverage_review){
            if($requirement.risk -notin @('additive-migrations','authorization-isolation','increment110-api','increment110-acceptance')){throw 'Gate: case review cannot replace this risk runner.'}
            @('qa-case-coverage-review')
        }elseif($Phase -eq 'build' -and $rule.build_commands){$rule.build_commands}elseif($Phase -in @('acceptance','isolated-qa') -and $rule.acceptance_commands){$rule.acceptance_commands}else{$rule.commands}
        foreach ($command in $requiredCommands) {
            if ($command -notin $requirement.command_ids) { throw 'Gate: manifest cannot weaken mandatory runner commands.' }
        }
    }
    $riskIds = [Collections.Generic.HashSet[string]]::new()
    $coveredImages = @{}
    $verifiedLegacyReview=$null
    $verifiedApplicationReview=$null
    if(@($Manifest.requirements|Where-Object {$_.legacy_application_review -or $_.current_browser_case_review}).Count){
        Import-Module (Join-Path $PSScriptRoot 'LegacyApplicationEvidence.psm1')
        $verifiedApplicationReview=Get-ProjectLegacyApplicationReview
    }
    if(@($Manifest.requirements|Where-Object legacy_component_review).Count){
        Import-Module (Join-Path $PSScriptRoot 'LegacyComponentEvidence.psm1')
        $verifiedLegacyReview=Get-ProjectLegacyComponentReview
    }
    foreach ($requirement in $Manifest.requirements) {
        if (-not $requirement.risk -or -not $riskIds.Add([string]$requirement.risk) -or
            -not $requirement.command_ids -or @($requirement.command_ids).Count -eq 0) { throw 'Gate: riesgos vacíos/duplicados o sin comprobaciones.' }
        if($requirement.risk -ceq 'frontend-image' -and $requirement.build_run_id){
            $digest=Assert-ProjectFrontendBuildPair -Requirement $requirement -State $State -Evidence $Evidence -ExpectedImage $Manifest.images.frontend
            $coveredImages['frontend']=$digest
            continue
        }
        $runIds=@($requirement.run_id)
        if($requirement.run_ids){
            if($requirement.risk -notin @('access-request-public','access-request-administration','access-request-mail')){throw 'Gate: multiple actual runs restricted to reviewed119 risks.'}
            $runIds=@($requirement.run_ids)
            if($requirement.run_id -or $runIds.Count -ne @($runIds|Select-Object -Unique).Count){throw 'Gate: ambiguous119 run binding.'}
        }
        $matches=@(foreach($actualRunId in $runIds){
            $actualMatches=@($Evidence|Where-Object run_id -ceq $actualRunId)
            if($actualMatches.Count -ne 1){throw 'Gate: evidencia ausente o ambigua.'}
            $actualMatches[0]
        })
        if($matches.Count -eq 0){throw 'Gate: no actual execution bound.'}
        foreach($actualEntry in $matches){
            $actualScope=[string]$actualEntry.tested_scope.scope
            $actualCurrent=$State.fingerprints[$actualScope]
            if(-not $actualCurrent -or $actualEntry.result -cne 'passed' -or $actualEntry.runner_exit_code -ne 0 -or
               -not $actualEntry.source_stable -or $actualEntry.contract_sha256 -cne $State.contract_sha256 -or
               $actualEntry.tested_scope.algorithm -cne $actualCurrent.algorithm -or $actualEntry.tested_scope.sha256 -cne $actualCurrent.sha256 -or
               $actualEntry.tested_scope.file_count -ne $actualCurrent.file_count -or $requirement.scope -cne $actualScope -or
               -not $requirement.environment -or $requirement.environment -cne $actualEntry.environment){throw 'Gate: individual actual run failed, stale or wrong scope.'}
        }
        $entry = $matches[0]
        $scope = [string]$entry.tested_scope.scope
        $current = $State.fingerprints[$scope]
        if (-not $current -or $entry.result -ne 'passed' -or $entry.runner_exit_code -ne 0 -or
            -not $entry.source_stable -or $entry.contract_sha256 -cne $State.contract_sha256 -or
            $entry.tested_scope.algorithm -cne $current.algorithm -or
            $entry.tested_scope.sha256 -cne $current.sha256 -or
            $entry.tested_scope.file_count -ne $current.file_count -or
            $requirement.scope -cne $scope -or -not $requirement.environment -or
            $requirement.environment -cne $entry.environment) { throw 'Gate: evidencia fallida, obsoleta o de otro alcance.' }
        foreach ($command in $requirement.command_ids) {
            if ($command -notin @($matches|ForEach-Object {$_.command_ids})) { throw 'Gate: comprobación requerida no acreditada.' }
        }
        if($requirement.static_dist_review){
            if($entry.suite -cne 'frontend-static-image' -or -not $entry.frontend_static_provenance -or $matches.Count -ne 1){throw 'Gate: actual static runtime proof required.'}
            Import-Module (Join-Path $PSScriptRoot 'StaticFrontend.psm1')
            $null=Assert-ProjectStaticFrontendProof -Proof $entry.frontend_static_provenance -Evidence $Evidence -FrontendFingerprint $State.fingerprints.Frontend -ContractSha256 $State.contract_sha256 -Image $Manifest.images.frontend
        }
        if($requirement.legacy_component_review){
            $p=$entry.legacy_component_provenance
            if($matches.Count -ne 1 -or $entry.suite -cne 'legacy-component-review' -or -not $p -or
               $p.kind -cne 'legacy-component-and-current-bridge-review-not-new-tests' -or $p.phase -cne 'build' -or
               $p.new_tests_executed -or $p.SSE_promotion_certified -or $p.backend_sha256 -cne $State.fingerprints.Backend.sha256 -or
               $p.contract_sha256 -cne $State.contract_sha256 -or $p.verifier_sha256 -cne $verifiedLegacyReview.verifier_sha256 -or
               $p.python_verifier_sha256 -cne $verifiedLegacyReview.python_verifier_sha256 -or
               $p.component_report_sha256 -cne $verifiedLegacyReview.component_report_sha256 -or
               (@($p.historical_reviews|Sort-Object run_id|ForEach-Object {$_.run_id+':'+$_.record_sha256}) -join '|') -cne
               (@($verifiedLegacyReview.historical_reviews|Sort-Object run_id|ForEach-Object {$_.run_id+':'+$_.record_sha256}) -join '|')){
                throw 'Gate: actual legacy component/current bridge review missing, changed or wrong phase.'
            }
        }
        if($requirement.legacy_application_review -or $requirement.current_browser_case_review){
            $p=$entry.legacy_application_provenance
            if($matches.Count -ne 1 -or $entry.suite -cne 'legacy-application-review' -or -not $p -or
               $p.kind -cne 'legacy-application-components-plus-current119-browser-review-not-new-tests' -or $p.new_tests_executed -or
               $p.application_sha256 -cne $State.fingerprints.Application.sha256 -or $p.contract_sha256 -cne $State.contract_sha256 -or
               $p.verifier_sha256 -cne $verifiedApplicationReview.verifier_sha256 -or
               $p.backend_component_report_sha256 -cne $verifiedApplicationReview.backend_component_report_sha256 -or
               $p.current_browser_coverage_sha256 -cne $verifiedApplicationReview.current_browser_coverage_sha256 -or
               (@($p.historical_runs|Sort-Object run_id|ForEach-Object {$_.run_id+':'+$_.record_sha256})-join '|') -cne
               (@($verifiedApplicationReview.historical_runs|Sort-Object run_id|ForEach-Object {$_.run_id+':'+$_.record_sha256})-join '|')){throw 'Gate: historical application/current119 bridge provenance absent or stale.'}
        }
        if($requirement.case_coverage_review){
            $p=$entry.qa_case_provenance
            if($entry.suite -cne 'increment110-qa-case-coverage-review' -or -not $p -or
               $p.kind -cne 'individual-case-coverage-review-not-new-tests' -or $p.case_count -ne 13 -or @($p.cases).Count -ne 13 -or
               @($p.cases.case_id|Select-Object -Unique).Count -ne 13 -or @($p.cases|Where-Object case_outcome -cne passed).Count -or
               $p.backend_sha256 -cne $State.fingerprints.Backend.sha256 -or $p.contract_sha256 -cne $State.contract_sha256 -or
               $p.verifier_sha256 -cne $State.qa_case_verifier_sha256 -or $p.map_sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Gate: actual individual QA case provenance missing or obsolete.'}
            foreach($case in $p.cases){
                $parents=@($Evidence|Where-Object run_id -ceq $case.run_id)
                if($parents.Count -ne 1 -or $parents[0].result -cne $case.parent_result_unchanged -or
                   -not $parents[0].source_stable -or $parents[0].tested_scope.sha256 -cne $State.fingerprints.Backend.sha256 -or
                   $parents[0].contract_sha256 -cne $State.contract_sha256){throw 'Gate: original QA parent history/source changed.'}
            }
        }
        if($requirement.focal_coverage_review){
            $p=$entry.focal_case_provenance
            if($entry.suite -cne 'increment110-focal-case-coverage-review' -or -not $p -or
               $p.kind -cne 'focal-individual-case-review-not-new-tests' -or $p.case_count -ne 13 -or @($p.cases).Count -ne 13 -or
               @($p.cases.case_id|Select-Object -Unique).Count -ne 13 -or @($p.cases|Where-Object case_outcome -cne passed).Count -or
               $p.backend_sha256 -cne $State.fingerprints.Backend.sha256 -or $p.contract_sha256 -cne $State.contract_sha256 -or
               $p.verifier_sha256 -cne $State.qa_case_verifier_sha256 -or $p.first_proof_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
               $p.last_proof_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $p.output_sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Gate: actual focal individual outcomes missing or obsolete.'}
            foreach($case in $p.cases){
                $parents=@($Evidence|Where-Object run_id -ceq $case.run_id)
                if($parents.Count -ne 1 -or $parents[0].result -cne $case.parent_result_unchanged -or -not $parents[0].source_stable -or
                   $parents[0].tested_scope.sha256 -cne $State.fingerprints.Backend.sha256 -or $parents[0].contract_sha256 -cne $State.contract_sha256){throw 'Gate: original focal parent history/source changed.'}
            }
        }
        if($requirement.risk -eq 'synthetic-restore-rehearsal'){
            $provenance=$entry.restore_provenance
            if($entry.environment -cne 'isolated-qa' -or $entry.runtime_project -cnotmatch '^tfm-restore-[a-f0-9]{32}$' -or
               -not $provenance -or $provenance.source_runtime_project -cne 'tfm-platform-qa-63356fc05c24' -or
               $entry.execution_image_id -cne $provenance.backend_image -or
               $provenance.plan_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $provenance.manifest_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
               $provenance.verifier_sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Gate: restore proof lacks actual isolated reviewed-plan provenance.'}
            Assert-ProjectRestoreSchemaBinding -State $State -Provenance $provenance -RequireVerifiedRelationships
            foreach($service in @($SelectedServices|Where-Object {$_ -in @('backend','mail-worker','platform-worker')})){
                if($Manifest.images.$service -cne $provenance.backend_image){throw 'Gate: restore proof image differs from selected Backend roles.'}
            }
        }
        if($requirement.risk -eq 'redis-persistent-aof' -and $requirement.redis_continuity_review){
            $p=$entry.redis_continuity_provenance
            if($entry.suite -cne 'redis-persistence-continuity-review' -or -not $p -or
               $p.kind -cne 'historical-persistence-plus-current-read-only-continuity-review' -or $p.new_counter_restart_test -or $p.runtime_mutations -or
               $p.historical_qa_run_id -cne '3cbf63e8-930d-4b3b-ae13-fc5d31e24cec' -or
               $p.historical_source_root -cne '51520085430f99e7dc1ab0f5f1d932e9535806c8b514a590feb92d8c08324f49' -or
               $p.historical_source_application -cne '7cc4989512742b48cd526b8f4ac969b4dd2eaedbdf0b053157ecb009862cd0d5' -or
               $p.historical_qa_proof_sha256 -cne '62c5140e600ec8447f49c3c167826b9ad25f3c2591f8edc4b2fb542fcce8761c' -or
               $p.application_sha256 -cne $State.fingerprints.Application.sha256 -or $p.contract_sha256 -cne $State.contract_sha256 -or
               $p.verifier_sha256 -cne $State.redis_continuity_verifier_sha256){throw 'Gate: explicit historical/current Redis review provenance missing or stale.'}
            $historical=@($Evidence|Where-Object run_id -ceq $p.historical_qa_run_id)
            if($historical.Count -ne 1 -or $historical[0].result -cne 'passed' -or -not $historical[0].source_stable -or
               $historical[0].tested_scope.sha256 -cne $p.historical_source_root -or $historical[0].application_context.sha256 -cne $p.historical_source_application -or
               $historical[0].redis_provenance.proof_sha256 -cne $p.historical_qa_proof_sha256){throw 'Gate: historical persistence execution changed.'}
            Import-Module (Join-Path $PSScriptRoot 'RedisContinuity.psm1')
            $null=Assert-ProjectRedisContinuitySnapshot -Anchors $p.anchors -Observations $p.observations
        }elseif($requirement.risk -eq 'redis-persistent-aof'){
            $redis=$entry.redis_provenance
            if($entry.environment -cne 'isolated-qa' -or $entry.runtime_project -cne 'tfm-platform-qa-63356fc05c24' -or -not $redis -or
               -not $redis.restart_proven -or -not $redis.counter_and_ttl_verified -or $redis.application_sha256 -cne $State.fingerprints.Application.sha256 -or
               $redis.adapter_sha256 -cne $State.redis_adapter_sha256 -or $redis.executor_sha256 -cne $State.redis_executor_sha256 -or
               $redis.qa_runner_sha256 -cne $State.redis_qa_runner_sha256 -or $redis.redis_image_id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
               $redis.plan_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $redis.proof_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
               $redis.actual_test_count -ne 1 -or $redis.actual_test_id -cne 'redis_persistence_scenarios.RedisPersistenceAcceptance.test_after_recreation_same_storage_counter_and_ttl_not_reset' -or
               $redis.actual_test_output_sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Gate: actual current isolated Redis persistent-restart/AOF/TTL proof missing.'}
        }
        if ($entry.verified_images) {
            foreach ($property in $entry.verified_images.PSObject.Properties) {
                $coveredImages[$property.Name] = [string]$property.Value
            }
        }
    }
    if ($Phase -ne 'build') {
        if (-not $Manifest.images -or @($Manifest.images.PSObject.Properties).Count -eq 0) {
            throw 'Gate: promoción sin imágenes exactas.'
        }
        if (@($Manifest.images.PSObject.Properties).Count -ne $SelectedServices.Count) { throw 'Gate: image set must match selected services exactly.' }
        foreach ($service in $SelectedServices) {if (-not $Manifest.images.$service) {throw 'Gate: selected service image missing.'}}
        foreach ($property in $Manifest.images.PSObject.Properties) {
            if ($property.Name -notin @('backend','frontend','mail-worker','platform-worker') -or
                $property.Value -cnotmatch '^sha256:[0-9a-f]{64}$' -or
                $coveredImages[$property.Name] -cne $property.Value) {
                throw 'Gate: imagen sin evidencia explícita de cotejo; observar runtime no demuestra validación.'
            }
        }
    }
    [pscustomobject]@{status='passed';phase=$Phase;contract_sha256=$State.contract_sha256;risks=@($riskIds);images=$Manifest.images}
}

function Get-ProjectRestoreRoots {
    param([Parameter(Mandatory)]$Manifest,[Parameter(Mandatory)][string]$ManifestPath)
    $runtime=Join-Path (Split-Path -Parent $script:ProjectRoot) '.local-runtime'
    if($Manifest.qa_id -or $Manifest.runtime_project){
        $qa=Get-ProjectQaContext -QaId ([string]$Manifest.qa_id)
        if($Manifest.runtime_project -cne $qa.project -or $Manifest.dataset_kind -cne 'synthetic'){throw 'Restore QA source must identify the exact reviewed synthetic project.'}
        $marker=Get-Content -LiteralPath $qa.marker -Raw|ConvertFrom-Json
        if($marker.project -cne $qa.project -or $marker.root -cne $qa.root){throw 'Restore QA ownership marker mismatch.'}
        $backup=[IO.Path]::GetFullPath((Join-Path $qa.root 'backup'))
        $manifestFile=[IO.Path]::GetFullPath($ManifestPath)
        if(-not $manifestFile.StartsWith($backup+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'QA restore manifest must remain inside its own backup root.'}
        $snapshot=[IO.Path]::GetFullPath((Split-Path -Parent $Manifest.dump))
        if((Split-Path -Leaf $snapshot) -cnotmatch '^restore-synthetic-[a-f0-9]{32}$' -or
           [IO.Path]::GetFullPath((Split-Path -Parent $snapshot)) -cne $backup){throw 'QA backup requires a fresh direct synthetic snapshot directory.'}
        foreach($value in @($manifestFile,$Manifest.dump,$Manifest.private_root,$Manifest.coherence_evidence,$Manifest.database_baseline,$Manifest.contracts_root)){
            $target=[IO.Path]::GetFullPath([string]$value)
            if(-not $target.StartsWith($snapshot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'QA backup inputs must share the exact isolated snapshot directory.'}
            $ancestor=$target
            while($ancestor -and $ancestor.Length -ge $backup.Length){
                if(-not(Test-Path -LiteralPath $ancestor) -or ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe QA backup input path.'}
                $ancestor=Split-Path -Parent $ancestor
            }
        }
        if((Get-FileHash -LiteralPath $Manifest.coherence_evidence).Hash.ToLowerInvariant() -cne $Manifest.coherence_evidence_sha256){throw 'QA backup coherence evidence hash mismatch.'}
        return @{backup=$backup;restore=(Join-Path $qa.root 'restore');runtime_project=$qa.project;qa_id=$qa.id}
    }
    @{backup=[IO.Path]::GetFullPath((Join-Path $runtime 'backups'));restore=(Join-Path $runtime 'restore');runtime_project='';qa_id=''}
}

function New-ProjectRestorePlan {
    # Plans only. Never executes Docker, restores files, or starts a worker.
    param([Parameter(Mandatory)][string]$ManifestPath)
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    if ($manifest.version -ne 1 -or $manifest.coherence -notin @('writers-paused','immutable-files-at-db-snapshot') -or
        -not $manifest.coherence_evidence -or $manifest.backend_image -cnotmatch '^sha256:[0-9a-f]{64}$' -or
        $manifest.postgres_image -cnotmatch '^postgres:[^@]+@sha256:[0-9a-f]{64}$') { throw 'Restore: manifiesto coherente e imágenes exactas requeridos.' }
    $restoreRoots=Get-ProjectRestoreRoots -Manifest $manifest -ManifestPath $ManifestPath
    $backupRoot=$restoreRoots.backup
    foreach ($name in @('dump','private_root','coherence_evidence','database_baseline')) {
        $target = [IO.Path]::GetFullPath([string]$manifest.$name)
        if (-not $target.StartsWith($backupRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or
            -not (Test-Path -LiteralPath $target)) { throw 'Restore: entrada fuera de backups privados o inexistente.' }
        $ancestor = $target
        while ($ancestor -and $ancestor.Length -ge $backupRoot.Length) {
            if ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Restore: enlaces/junctions no permitidos.' }
            $ancestor = Split-Path -Parent $ancestor
        }
    }
    if ((Get-FileHash -LiteralPath $manifest.dump).Hash.ToLowerInvariant() -cne $manifest.dump_sha256 -or
        -not $manifest.private_files -or @($manifest.private_files).Count -eq 0) { throw 'Restore: dump o inventario privado no verificados.' }
    if ((Get-FileHash -LiteralPath $manifest.database_baseline).Hash.ToLowerInvariant() -cne $manifest.database_baseline_sha256) { throw 'Restore: baseline de BD no verificada.' }
    $baseline=Get-Content -LiteralPath $manifest.database_baseline -Raw|ConvertFrom-Json
    if($baseline.mode -and $baseline.mode -cne 'full'){throw 'Restore requires a full coherent baseline, not an old-column comparison projection.'}
    $privateRoot = [IO.Path]::GetFullPath([string]$manifest.private_root)
    if (@(Get-ChildItem -LiteralPath $privateRoot -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw 'Restore: snapshot contiene enlaces.' }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($file in $manifest.private_files) {
        if (-not $file.path -or [IO.Path]::IsPathRooted($file.path) -or $file.path -match ':' -or @(([string]$file.path -split '[\\/]') | Where-Object {$_ -in @('.','..')}).Count -or -not $seen.Add([string]$file.path)) { throw 'Restore: ruta privada inválida/duplicada.' }
        $path = [IO.Path]::GetFullPath((Join-Path $privateRoot $file.path))
        if (-not $path.StartsWith($privateRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Restore: ruta fuera del snapshot privado.' }
        $ancestor = $path
        while ($ancestor.Length -ge $privateRoot.Length) {
            if (-not (Test-Path -LiteralPath $ancestor) -or ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Restore: archivo inexistente o enlace.' }
            $ancestor = Split-Path -Parent $ancestor
        }
        if ((Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() -cne $file.sha256) { throw 'Restore: hash de archivo privado distinto.' }
    }
    $actual = @(Get-ChildItem -LiteralPath $privateRoot -File -Recurse -Force)
    if ($actual.Count -ne $seen.Count) { throw 'Restore: inventario privado incompleto.' }
    $taskId = [guid]::NewGuid().ToString('N')
    [pscustomobject]@{
        version=1;mode='plan-only';execution_enabled=$false;project=('tfm-restore-'+$taskId)
        manifest_sha256=(Get-FileHash -LiteralPath $ManifestPath).Hash.ToLowerInvariant()
        verifier_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'restore_verifier.py')).Hash.ToLowerInvariant()
        adapter_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'Project.psm1')).Hash.ToLowerInvariant()
        evidence_adapter_sha256=(Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'Evidence.psm1')).Hash.ToLowerInvariant()
        postgres_container=('tfm-restore-'+$taskId+'-postgres')
        verifier_container=('tfm-restore-'+$taskId+'-verify')
        network=('tfm-restore-'+$taskId+'-net')
        workspace=(Join-Path $restoreRoots.restore $taskId)
        source_runtime_project=$restoreRoots.runtime_project;qa_id=$restoreRoots.qa_id
        postgres_image=$manifest.postgres_image;backend_image=$manifest.backend_image
        ports=@();network_internal=$true;workers=@();smtp_enabled=$false;gmail_secret_mount=$false
        mail_mode='capture';originals_read_only=$true;private_file_count=$seen.Count
        steps=@('Verify coherent backup manifest and hashes','Start isolated PostgreSQL only, no published ports',
          'Restore dump into isolated database','Mount snapshot private files read-only in verifier, never live paths',
          'Verify migrations, counts, relationships and file hashes against backup baseline',
          'Run authorized read verification with exact image and capture/no SMTP; emit counts/status only',
          'Preserve result and isolated data; cleanup requires separate explicit bounded action')
        limits=@('Plan only: no restore execution or success claim','RPO/RTO not certified',
          'Coherence evidence supplied by backup owner; not inferred from a readable dump')
    }
}


function Assert-ProjectRestoreExecutionPlan {
    param([Parameter(Mandatory)][string]$ManifestPath,[Parameter(Mandatory)]$Plan)
    $null = New-ProjectRestorePlan -ManifestPath $ManifestPath
    $manifest=Get-Content -LiteralPath $ManifestPath -Raw|ConvertFrom-Json
    $restoreRoots=Get-ProjectRestoreRoots -Manifest $manifest -ManifestPath $ManifestPath
    if($manifest.dataset_kind -cne 'synthetic' -or
       (Split-Path -Leaf (Split-Path -Parent $manifest.dump)) -cnotmatch '^restore-synthetic-[a-f0-9]{32}$') {
        throw 'Restore execution accepts an explicitly synthetic, separately prepared fixture only.'
    }
    if($Plan.version -ne 1 -or $Plan.mode -cne 'plan-only' -or $Plan.execution_enabled -or
       $Plan.project -cnotmatch '^tfm-restore-[a-f0-9]{32}$' -or
       $Plan.network -cne ($Plan.project+'-net') -or
       $Plan.postgres_container -cne ($Plan.project+'-postgres') -or
       $Plan.verifier_container -cne ($Plan.project+'-verify')){throw 'Restore plan has invalid isolated resource names.'}
    $id=$Plan.project.Substring('tfm-restore-'.Length)
    $expected=[IO.Path]::GetFullPath((Join-Path $restoreRoots.restore $id))
    if([string]$Plan.source_runtime_project -cne $restoreRoots.runtime_project -or [string]$Plan.qa_id -cne $restoreRoots.qa_id){throw 'Restore source context changed after review.'}
    if([IO.Path]::GetFullPath([string]$Plan.workspace) -cne $expected -or (Test-Path -LiteralPath $expected)) {throw 'Restore destination must be a new exclusive workspace.'}
    $ancestor=Split-Path -Parent $expected
    while($ancestor){
        if((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Restore target ancestor is a link.'}
        $ancestor=Split-Path -Parent $ancestor
    }
    if($Plan.manifest_sha256 -cne (Get-FileHash -LiteralPath $ManifestPath).Hash.ToLowerInvariant() -or
       $Plan.adapter_sha256 -cne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'Project.psm1')).Hash.ToLowerInvariant() -or
       $Plan.evidence_adapter_sha256 -cne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'Evidence.psm1')).Hash.ToLowerInvariant() -or
       $Plan.verifier_sha256 -cne (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'restore_verifier.py')).Hash.ToLowerInvariant() -or
       $Plan.postgres_image -cne $manifest.postgres_image -or $Plan.backend_image -cne $manifest.backend_image -or
       @($Plan.ports).Count -or @($Plan.workers).Count -or -not $Plan.network_internal -or
       $Plan.smtp_enabled -or $Plan.gmail_secret_mount -or $Plan.mail_mode -cne 'capture' -or -not $Plan.originals_read_only){throw 'Restore plan changed after review or enables unsafe services.'}
    $backupRoot=$restoreRoots.backup
    $contracts=[IO.Path]::GetFullPath([string]$manifest.contracts_root)
    if(-not $contracts.StartsWith($backupRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Restore requires a backup contract snapshot.'}
    foreach($name in @('access.openapi.json','local-access-policy.json')){
        $file=Join-Path $contracts $name
        $ancestor=$file
        while($ancestor.Length -ge $backupRoot.Length){
            if(-not(Test-Path -LiteralPath $ancestor) -or ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe contract snapshot path.'}
            $ancestor=Split-Path -Parent $ancestor
        }
        $hash=if($name -eq 'access.openapi.json'){$manifest.contract_sha256}else{$manifest.policy_sha256}
        if((Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() -cne $hash){throw 'Restore contract or policy snapshot mismatch.'}
    }
    [pscustomobject]@{plan=$Plan;manifest=$manifest;workspace=$expected;contracts_root=$contracts}
}

function Wait-ProjectRestorePostgresReady {
    param([Parameter(Mandatory)][string]$Container,
          [ValidateRange(1,30)][int]$MaxAttempts=30,
          [ValidateRange(1,30)][int]$TimeoutSeconds=30,
          [ValidateRange(0,1000)][int]$DelayMilliseconds=1000,
          [scriptblock]$Probe={param($name) & docker exec $name pg_isready -h 127.0.0.1 --timeout 1 -U postgres -d tfm_restore 2>&1 | Out-Null; $LASTEXITCODE})
    $timer=[Diagnostics.Stopwatch]::StartNew()
    for($attempt=0;$attempt -lt $MaxAttempts -and $timer.Elapsed.TotalSeconds -lt $TimeoutSeconds;$attempt++){
        try {$code=& $Probe $Container}
        catch [System.Management.Automation.NativeCommandExitException] {$code=$_.Exception.ExitCode}
        if($code -eq 0){return}
        if($code -notin @(1,2)){throw 'Restore PostgreSQL probe failed with a non-transient exit code.'}
        $remaining=[int][Math]::Max(0,($TimeoutSeconds*1000-$timer.Elapsed.TotalMilliseconds))
        if($remaining -gt 0 -and $DelayMilliseconds -gt 0){Start-Sleep -Milliseconds ([Math]::Min($DelayMilliseconds,$remaining))}
    }
    throw 'Isolated PostgreSQL readiness timed out; no restore performed.'
}

function Invoke-ProjectRestoreRehearsal {
    param([Parameter(Mandatory)][string]$ManifestPath,[Parameter(Mandatory)][string]$PlanPath)
    $plan=Get-Content -LiteralPath $PlanPath -Raw|ConvertFrom-Json
    $layout=Assert-ProjectRestoreExecutionPlan -ManifestPath $ManifestPath -Plan $plan
    $manifest=$layout.manifest
    $dockerLocation=(Get-Content -LiteralPath (Join-Path $env:APPDATA 'Docker/settings-store.json') -Raw|ConvertFrom-Json).CustomWslDistroDir
    if($dockerLocation -cne (Join-Path (Split-Path -Parent $script:ProjectRoot) '.local-runtime/docker/DockerDesktopWSL')){throw 'Restore requires the confirmed Docker data location in E:.'}
    function Invoke-RestoreDocker([string[]]$Arguments){
        $output=@(& docker @Arguments 2>&1)
        if($LASTEXITCODE -ne 0){throw 'Isolated restore Docker step failed; raw output withheld.'}
        $output
    }
    foreach($image in @($plan.postgres_image,$plan.backend_image)){
        $null=Invoke-RestoreDocker @('image','inspect','--format','{{.Id}}',$image)
    }
    foreach($name in @($plan.postgres_container,$plan.verifier_container)){
        $found=Invoke-RestoreDocker @('ps','--all','--quiet','--filter',('name=^/'+$name+'$'))
        if($found){throw 'Restore container name already exists; refusing reuse.'}
    }
    $found=Invoke-RestoreDocker @('network','ls','--quiet','--filter',('name=^'+$plan.network+'$'))
    if($found){throw 'Restore network already exists; refusing reuse.'}
    $work=$layout.workspace
    $null=New-Item -ItemType Directory -Path $work
    foreach($folder in @('data','verification','private','contracts')){$null=New-Item -ItemType Directory -Path (Join-Path $work $folder)}
    Copy-Item -LiteralPath $manifest.dump -Destination (Join-Path $work 'before.dump')
    Copy-Item -LiteralPath $manifest.database_baseline -Destination (Join-Path $work 'verification/baseline.json')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'restore_verifier.py') -Destination (Join-Path $work 'verification/restore_verifier.py')
    foreach($name in @('access.openapi.json','local-access-policy.json')){Copy-Item -LiteralPath (Join-Path $layout.contracts_root $name) -Destination (Join-Path $work ('contracts/'+$name))}
    foreach($file in $manifest.private_files){
        $destination=Join-Path (Join-Path $work 'private') $file.path
        $parent=Split-Path -Parent $destination
        if(-not(Test-Path -LiteralPath $parent)){$null=New-Item -ItemType Directory -Path $parent -Force}
        Copy-Item -LiteralPath (Join-Path $manifest.private_root $file.path) -Destination $destination
        if((Get-FileHash -LiteralPath $destination).Hash.ToLowerInvariant() -cne $file.sha256){throw 'Copied synthetic private file hash mismatch.'}
    }
    if((Get-FileHash -LiteralPath (Join-Path $work 'before.dump')).Hash.ToLowerInvariant() -cne $manifest.dump_sha256 -or
       (Get-FileHash -LiteralPath (Join-Path $work 'verification/baseline.json')).Hash.ToLowerInvariant() -cne $manifest.database_baseline_sha256){throw 'Copied restore inputs changed.'}
    if((Get-FileHash -LiteralPath (Join-Path $work 'verification/restore_verifier.py')).Hash.ToLowerInvariant() -cne $plan.verifier_sha256 -or
       (Get-FileHash -LiteralPath (Join-Path $work 'contracts/access.openapi.json')).Hash.ToLowerInvariant() -cne $manifest.contract_sha256 -or
       (Get-FileHash -LiteralPath (Join-Path $work 'contracts/local-access-policy.json')).Hash.ToLowerInvariant() -cne $manifest.policy_sha256){throw 'Copied verification code or contract changed.'}
    ConvertTo-Json -InputObject @($manifest.private_files) -Depth 6 | Set-Content -LiteralPath (Join-Path $work 'verification/private-files.json')
    $plan|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $work 'reviewed-plan.json')
    $savedPassword=[Environment]::GetEnvironmentVariable('POSTGRES_PASSWORD','Process')
    $savedPgPassword=[Environment]::GetEnvironmentVariable('PGPASSWORD','Process')
    $password=([guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N'))
    $createdPostgres=$false
    $result=@{status='failed';code='restore_not_completed';stage='resource-start';rpo_rto_certified=$false;isolated_project=$plan.project}
    try {
        $env:POSTGRES_PASSWORD=$password;$env:PGPASSWORD=$password
        $null=Invoke-RestoreDocker @('network','create','--internal','--label',('io.tfm.restore='+$plan.project),$plan.network)
        $null=Invoke-RestoreDocker @('run','--detach','--pull','never','--name',$plan.postgres_container,'--network',$plan.network,'--label',('io.tfm.restore='+$plan.project),
            '--env','POSTGRES_PASSWORD','--env','POSTGRES_DB=tfm_restore','--mount',('type=bind,source='+(Join-Path $work 'data')+',target=/var/lib/postgresql/data'),
            '--mount',('type=bind,source='+(Join-Path $work 'before.dump')+',target=/backup/before.dump,readonly'),$plan.postgres_image)
        $createdPostgres=$true
        $result.stage='postgres-readiness'
        Wait-ProjectRestorePostgresReady -Container $plan.postgres_container
        $result.stage='dump-list'
        $null=Invoke-RestoreDocker @('exec',$plan.postgres_container,'pg_restore','--list','/backup/before.dump')
        $result.stage='dump-restore'
        $null=Invoke-RestoreDocker @('exec','--env','PGOPTIONS=-c statement_timeout=120000 -c lock_timeout=5000',$plan.postgres_container,'pg_restore','--exit-on-error','--single-transaction','--no-owner','--no-acl','-U','postgres','-d','tfm_restore','/backup/before.dump')
        # Dedicated verifier role has SELECT only; even application setup cannot write.
        $sql="CREATE ROLE tfm_restore_verify LOGIN PASSWORD '$password'; GRANT CONNECT ON DATABASE tfm_restore TO tfm_restore_verify; GRANT USAGE ON SCHEMA public TO tfm_restore_verify; GRANT SELECT ON ALL TABLES IN SCHEMA public TO tfm_restore_verify; ALTER ROLE tfm_restore_verify SET default_transaction_read_only=on; ALTER ROLE tfm_restore_verify SET statement_timeout=120000; ALTER ROLE tfm_restore_verify SET lock_timeout=5000;"
        $result.stage='verifier-role'
        $null=Invoke-RestoreDocker @('exec',$plan.postgres_container,'psql','-X','-v','ON_ERROR_STOP=1','-U','postgres','-d','tfm_restore','-c',$sql)
        $arguments=@('run','--rm','--pull','never','--name',$plan.verifier_container,'--network',$plan.network,'--label',('io.tfm.restore='+$plan.project),
            '--read-only','--tmpfs','/tmp','--cap-drop','ALL','--security-opt','no-new-privileges',
            '--env','POSTGRES_PASSWORD','--env','PGPASSWORD','--env','PYTHONPATH=/app/backend','--env','DATABASE_USER=tfm_restore_verify','--env','DATABASE_NAME=tfm_restore','--env',('DATABASE_HOST='+$plan.postgres_container),
            '--env',('DJANGO_SECRET_KEY='+('restore-synthetic-'+$password)),'--env','ACCESS_MAIL_MODE=capture','--env','ACCESS_MAIL_WORKER=false','--env','ACCESS_GMAIL_SENDER=',
            '--env','ACCESS_PRIVATE_HTTPS_ORIGIN=','--env','PUBLIC_BASE_URL=http://localhost:15173','--env','EMAIL_HOST=mailpit','--env','EMAIL_PORT=1025',
            '--env','EMAIL_USE_TLS=false','--env','EMAIL_USE_SSL=false','--env','MAESTRAS_PRIVATE_ROOT=/private','--env','MAESTRAS_SOURCE_ROOT=',
            '--env','ACCESS_POLICY_PATH=/contracts/local-access-policy.json','--env','OPENAPI_PATH=/contracts/access.openapi.json',
            '--mount',('type=bind,source='+(Join-Path $work 'private')+',target=/private,readonly'),
            '--mount',('type=bind,source='+(Join-Path $work 'verification')+',target=/verification,readonly'),
            '--mount',('type=bind,source='+(Join-Path $work 'contracts')+',target=/contracts,readonly'),
            '--entrypoint','python',$plan.backend_image,'/verification/restore_verifier.py')
        $result.stage='verifier'
        $raw=Invoke-RestoreDocker $arguments
        $verified=($raw -join "`n")|ConvertFrom-Json
        if($verified.status -cne 'passed'){throw 'Restore verification not passed.'}
        $result=@{status='passed';verification=$verified;isolated_project=$plan.project;rpo_rto_certified=$false;limits=@('Synthetic rehearsal only','No SMTP or emitting workers','Read-only verifier role','No live services or backup originals changed')}
    } finally {
        [Environment]::SetEnvironmentVariable('POSTGRES_PASSWORD',$savedPassword,'Process')
        [Environment]::SetEnvironmentVariable('PGPASSWORD',$savedPgPassword,'Process')
        if($createdPostgres){
            $null=& docker stop $plan.postgres_container 2>&1
            if($LASTEXITCODE -ne 0){$result.status='failed';$result.code='isolated_postgres_stop_failed'}
        }
        $result|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $work 'result.json')
    }
    if($result.status -cne 'passed'){throw 'Isolated restore failed; evidence retained in its exclusive workspace.'}
    [pscustomobject]$result
}

Export-ModuleMember -Function @(
    'Assert-ProjectRestoreSchemaBinding'
    'Assert-ProjectRestoreExecutionPlan'
    'Invoke-ProjectRestoreRehearsal'
    'Get-ProjectQaContext'
    'Set-ProjectQaEnvironment'
    'Get-ProjectReleaseCatalog'
    'Get-ProjectPromotionServices'
    'Get-ProjectReleaseState'
    'Assert-ProjectEvidenceGate'
    'Assert-ProjectFrontendBuildPair'
    'New-ProjectRestorePlan'
    'Get-ProjectRoot'
    'Set-ProjectHostEnvironment'
    'Assert-ProjectComposePrefix'
    'Get-ProjectInventory'
    'Get-ProjectFingerprint'
    'Get-ProjectComposeArguments'
    'Get-ProjectMaestrasSourceMountArguments'
)
