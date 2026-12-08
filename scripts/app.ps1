[CmdletBinding()]
param([ValidateSet('backup-status','backup-run','ops-observe','build','backend-build','frontend-build','frontend-static-check','daily-plan','daily-status','daily-start','up','migrate','check','status','stop','private-up','private-status','private-stop','mail-secret-init','mail-private-enable','mail-private-disable','bootstrap','backend-test','frontend-check','quality','root-check','contract-check','smoke','release-gate','restore-plan','restore-run','increment-pg','redis-continuity-review','legacy-application-review')][string]$Action = 'status',
      [ValidateRange(1,12)][int]$Samples = 3,
      [ValidateRange(2,60)][int]$IntervalSeconds = 5,
      [string]$BootstrapEmail = 'bootstrap@tfm.test',
      [ValidateSet('development','acceptance','isolated-qa')][string]$Environment = 'development',
      [switch]$SkipBuild,
      [ValidateSet('root','backend','frontend','mail-worker','platform-worker','all')][string]$Component = 'all',
      [switch]$IncludeTests,
      [switch]$SourceOnly,
      [string]$PrivateHttpsOrigin = '',
      [string]$QaId = '',
      [string]$ReleaseManifestPath = '',
      [string]$RestoreManifestPath = '',
      [string]$RestorePlanPath = '',
      [ValidatePattern('^(|sha256:[a-f0-9]{64})$')][string]$FrontendImage = '',
      [string]$FrontendBuildRunId = '',
      [string]$DailyInventoryPath = '',
      [ValidateSet('api','internals','acceptance','access-requests','access-request-flow','access-request-races','access-request-legacy-mail','access-request-legacy-activation')][string]$IncrementCollection = '',
      [ValidateSet('build','acceptance','isolated-qa','promotion')][string]$GatePhase = 'promotion')
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
$null = Set-ProjectHostEnvironment
Import-Module (Join-Path $PSScriptRoot 'Evidence.psm1') -Force
if ($Action -in @('backup-status','backup-run')) {
    if ($Environment -ne 'development') { throw 'Los respaldos diarios corresponden a la demo.' }
    Import-Module (Join-Path $PSScriptRoot 'DailyBackup.psm1') -Force
    if ($Action -eq 'backup-status') { Get-ProjectBackupStatus | ConvertTo-Json -Depth 6; return }
    Import-Module (Join-Path $PSScriptRoot 'DailyRuntime.psm1') -Force
    $inventory=Get-ProjectDailyInventory -Path $DailyInventoryPath
    Invoke-ProjectDailyBackup -Inventory $inventory | ConvertTo-Json -Depth 6
    return
}
if ($Action -eq 'ops-observe') {
    if ($Environment -ne 'development') { throw 'La observación corresponde sólo a la demo diaria.' }
    Import-Module (Join-Path $PSScriptRoot 'OperationalReview.psm1') -Force
    Get-ProjectOperationalObservation -Samples $Samples -IntervalSeconds $IntervalSeconds | ConvertTo-Json -Depth 10
    return
}
$qaSaved=@{}
try {
if($Environment -eq 'isolated-qa'){
    if($Action -notin @('release-gate','migrate','up','check','status','stop','restore-plan','restore-run')){throw 'Isolated QA uses frozen images; builds/bootstrap/private actions forbidden.'}
    $qaContext=Get-ProjectQaContext -QaId $QaId
    $qaSaved=Set-ProjectQaEnvironment -Context $qaContext
}elseif($QaId){throw 'QA id cannot target an existing environment.'}
function Test-ReleaseManifest {
    if (-not $ReleaseManifestPath) { throw 'Se requiere -ReleaseManifestPath con evidencias vigentes antes de desplegar.' }
    $manifest = Get-Content -LiteralPath $ReleaseManifestPath -Raw | ConvertFrom-Json
    $ledger = @(Get-Content -LiteralPath (Join-Path $repoPath '.artifacts/executions.jsonl') | Where-Object {-not [string]::IsNullOrWhiteSpace($_)} | ForEach-Object {
        $entry=$_ | ConvertFrom-Json
        if($null -eq $entry -or -not $entry.run_id){throw 'Gate: malformed ledger entry; no deployment.'}
        $entry
    })
    $state = Get-ProjectReleaseState
    $selected = @(Get-ProjectPromotionServices -Component $Component -PrivateAccess:($Action -eq 'private-up'))
    $selectedImages = @($selected | ForEach-Object {$_.image})
    $result = Assert-ProjectEvidenceGate -Manifest $manifest -State $state -Evidence $ledger -Phase $GatePhase -TargetEnvironment $Environment -SelectedServices $selectedImages -RuntimeProject $(if($Environment -eq 'isolated-qa'){$qaContext.project}else{''})
    if ($GatePhase -ne 'build') {
        foreach ($property in $manifest.images.PSObject.Properties) {
            $imageName = if($Environment -eq 'isolated-qa'){[string]$property.Value}elseif ($property.Name -eq 'frontend') {'tfm-inc001-local-frontend:local'} else {'tfm-inc001-local-backend:local'}
            $actual = & docker image inspect --format '{{.Id}}' $imageName
            if ($LASTEXITCODE -ne 0 -or $actual -cne $property.Value) { throw 'Gate: tag de despliegue difiere de imagen acreditada.' }
        }
    }
    $result
}
if ($Action -in @('up','private-up')) {
    if ($GatePhase -eq 'build' -or ($Action -eq 'private-up' -and $GatePhase -ne 'promotion') -or ($Action -eq 'up' -and -not $SkipBuild)) {
        throw 'Despliegue requiere gate promotion e imágenes ya construidas (-SkipBuild para up).'
    }
    if (-not $ReleaseManifestPath) { throw 'Despliegue requiere -ReleaseManifestPath; no se cambiará runtime.' }
    $null = Test-ReleaseManifest
}
if($Action -in @('daily-plan','daily-status','daily-start')){
    if($Environment -cne 'development' -or $QaId){throw 'Daily actions never target QA/acceptance.'}
    Import-Module (Join-Path $PSScriptRoot 'DailyRuntime.psm1') -Force
    $daily=Get-ProjectDailyInventory -Path $DailyInventoryPath
    if($Action -ceq 'daily-plan'){$daily|ConvertTo-Json -Depth 20;return}
    if($Action -ceq 'daily-status'){Get-ProjectDailyMetadata -Inventory $daily|ConvertTo-Json -Depth 20;return}
    Start-ProjectDailyExisting -Path $DailyInventoryPath|ConvertTo-Json -Depth 20
    return
}
if($DailyInventoryPath){throw 'Daily inventory belongs only to daily actions.'}
if($Action -eq 'frontend-static-check'){
    if($Environment -cne 'acceptance' -or $Component -cne 'frontend' -or -not $FrontendImage -or -not $FrontendBuildRunId){throw 'Static check requires exact image, actual build id and Frontend/acceptance metadata.'}
    Import-Module (Join-Path $PSScriptRoot 'StaticFrontend.psm1') -Force
    $proofPath=Join-Path $repoPath ('.artifacts/frontend-static-image-'+[guid]::NewGuid().ToString('N')+'.json')
    Invoke-EvidencedCheck -Suite frontend-static-image -Scope Frontend -Environment acceptance -ExecutionTarget host -CommandIds runtime-dist-compare -VerifiedImages @{frontend=$FrontendImage} -StaticFrontendBuildRunId $FrontendBuildRunId -StaticFrontendProofPath $proofPath -Check {
        $null=New-ProjectStaticFrontendProof -Image $FrontendImage -BuildRunId $FrontendBuildRunId -OutputPath $proofPath
    }
    Write-Output ('Static runtime proof: '+$proofPath)
    return
}
if($Action -eq 'legacy-application-review'){
    if($Environment -cne 'acceptance' -or $Component -cne 'root'){throw 'Explicit application provenance review requires acceptance metadata/root entry.'}
    Invoke-EvidencedCheck -Suite legacy-application-review -Scope Application -Environment acceptance -ExecutionTarget host -CommandIds legacy-application-review -LegacyApplicationReview -Check { }
    return
}
if($Action -eq 'redis-continuity-review'){
    if($Environment -cne 'acceptance' -or $Component -cne 'root'){throw 'Read-only Redis continuity requires acceptance metadata and root scope.'}
    Invoke-EvidencedCheck -Suite redis-persistence-continuity-review -Scope Root -Environment acceptance -ExecutionTarget host -CommandIds redis-persistence-continuity-review -RedisContinuityReview -Check { }
    return
}
if ($Action -eq 'release-gate') { Test-ReleaseManifest | ConvertTo-Json -Depth 8; return }
if($Action -eq 'increment-pg') {
    if($Environment -ne 'acceptance' -or $Component -ne 'backend' -or -not $IncrementCollection){throw 'Increment PG collection requires acceptance metadata, backend and an explicit reviewed collection.'}
    if($IncrementCollection -like 'access-request*'){
        $blocks=@{
            'access-request-flow'=@{id='pg-access-request-flow';label='tests.test_access_requests.access_request_checks'}
            'access-request-races'=@{id='pg-access-request-races';label='tests.test_access_requests.access_request_race_checks'}
            'access-request-legacy-mail'=@{id='pg-access-request-legacy-mail';label='tests.test_mail_worker_locks.mail_lock_checks'}
            'access-request-legacy-activation'=@{id='pg-access-request-legacy-activation';label='tests.test_access.AccessTests.test_invitation_reactivation_retains_id'}
        }
        if(-not $blocks.ContainsKey($IncrementCollection)){throw 'Select one actual119 block; migration conservation remains blocked.'}
        $block=$blocks[$IncrementCollection]
        Invoke-EvidencedCheck -Suite $IncrementCollection -Scope Backend -Environment acceptance -ExecutionTarget host -CommandIds @($block.id) -Check {
            & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -File (Join-Path $repoPath 'tests/integration/run-postgres.ps1') -TestLabel $block.label
            if($LASTEXITCODE -ne 0){throw 'Actual reviewed119 owner collection failed.'}
        }
        return
    }
    $labels=@{api='tests.test_increment_api';internals='tests.test_internal_increment';acceptance='increment_acceptance_scenarios'}
    $commands=@{api='pg-increment-api';internals='pg-increment-internals';acceptance='pg-increment-acceptance'}
    $runner=Join-Path $repoPath 'tests/integration/run-postgres.ps1'
    $shell=Join-Path $PSHOME 'pwsh.exe'
    Invoke-EvidencedCheck -Suite ('increment110-pg-'+$IncrementCollection) -Scope Backend -Environment acceptance -ExecutionTarget host -CommandIds @($commands[$IncrementCollection]) -Check {
        # Existing runner owns temporary PG/Redis and QA lock. Child shell keeps
        # its explicit native exit handling independent of Evidence preferences.
        & $shell -NoProfile -File $runner -TestLabel $labels[$IncrementCollection]
        if($LASTEXITCODE -ne 0){throw 'Actual increment PG collection failed.'}
    }
    return
}
if($IncrementCollection){throw 'IncrementCollection belongs only to increment-pg.'}
if ($Action -eq 'restore-plan') {
    if (-not $RestoreManifestPath) { throw 'Se requiere -RestoreManifestPath; sólo genera plan, no restaura.' }
    $plan=New-ProjectRestorePlan -ManifestPath $RestoreManifestPath
    if($RestorePlanPath){
        $stream=[IO.File]::Open($RestorePlanPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
        try {$bytes=[Text.Encoding]::UTF8.GetBytes(($plan|ConvertTo-Json -Depth 8));$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
    }
    $plan | ConvertTo-Json -Depth 8
    return
}
if($Action -eq 'restore-run') {
    if(-not $RestoreManifestPath -or -not $RestorePlanPath){throw 'Restore-run requires explicit manifest and previously reviewed resolved plan.'}
    $restorePlan=Get-Content -LiteralPath $RestorePlanPath -Raw|ConvertFrom-Json
    Invoke-EvidencedCheck -Suite synthetic-restore-rehearsal -Scope Root -Environment isolated-qa -RuntimeProject $restorePlan.project -ExecutionTarget host -CommandIds synthetic-restore-rehearsal -RestoreManifestPath $RestoreManifestPath -RestorePlanPath $RestorePlanPath -Check {
        Invoke-ProjectRestoreRehearsal -ManifestPath $RestoreManifestPath -PlanPath $RestorePlanPath | ConvertTo-Json -Depth 8
    }
    return
}
$projectName = if($Environment -eq 'isolated-qa'){$qaContext.project}elseif ($Environment -eq 'acceptance') { 'tfm-inc001-acceptance' } else { 'tfm-inc001-local' }
$envName = if ($Environment -eq 'acceptance') { '.env.acceptance' } else { '.env' }
$baseUrl = if($Environment -eq 'isolated-qa'){$qaContext.base_url}elseif ($Environment -eq 'acceptance') { 'http://localhost:15174' } else { 'http://localhost:15173' }
$composeArgs = @(Get-ProjectComposeArguments -Environment $Environment -QaId $QaId)
function Invoke-Compose([string[]]$Arguments) {
    & docker @composeArgs @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose falló (código $LASTEXITCODE)." }
}
function Get-DemoGmailStartupOrigin {
    # Solo metadatos seleccionados; nunca leer Config.Env completo ni credenciales.
    $knownOrigin = 'https://demo.tail000000.ts.net'
    $gmailCount = 0
    $presentCount = 0
    foreach ($service in @('backend','backend-private','mail-worker')) {
        $containerId = & docker ps --all --quiet --filter 'label=com.docker.compose.project=tfm-inc001-local' --filter "label=com.docker.compose.service=$service"
        if ($LASTEXITCODE -ne 0) { throw 'No se pudo comprobar el modo Gmail antes de arrancar.' }
        if (-not $containerId) { continue }
        if (@($containerId).Count -ne 1) { throw 'Servicio demo duplicado; no se modificará el runtime.' }
        $presentCount++
        $mode = & docker inspect --format '{{range .Config.Env}}{{if eq . "ACCESS_MAIL_MODE=gmail"}}gmail{{end}}{{if eq . "ACCESS_MAIL_MODE=capture"}}capture{{end}}{{end}}' $containerId
        if ($LASTEXITCODE -ne 0 -or $mode -notin @('capture','gmail')) { throw 'Modo de correo no reconocido; no se modificará el runtime.' }
        if ($mode -eq 'gmail') {
            $origin = & docker inspect --format '{{range .Config.Env}}{{if eq . "ACCESS_MAIL_LINK_ORIGIN=https://demo.tail000000.ts.net"}}https://demo.tail000000.ts.net{{end}}{{end}}' $containerId
            if ($LASTEXITCODE -ne 0 -or $origin -cne $knownOrigin) { throw 'No se puede preservar el origen Gmail privado acordado; arranque cancelado.' }
            if ($service -eq 'backend-private') {
                $privateOrigin = & docker inspect --format '{{range .Config.Env}}{{if eq . "ACCESS_PRIVATE_HTTPS_ORIGIN=https://demo.tail000000.ts.net"}}https://demo.tail000000.ts.net{{end}}{{end}}' $containerId
                if ($LASTEXITCODE -ne 0 -or $privateOrigin -cne $knownOrigin) { throw 'Origen privado y correo incoherentes; arranque cancelado.' }
            }
            $gmailCount++
        }
    }
    if ($gmailCount -and ($gmailCount -ne 3 -or $presentCount -ne 3)) { throw 'Opt-in Gmail incompleto; revisar con mail-private-enable/disable antes de arrancar.' }
    if ($gmailCount -eq 3) { $knownOrigin }
}
function Save-RestrictedMailSecret {
    param([string]$SecretDirectory,[Security.SecureString]$Secret)
    $secretPath = Join-Path $SecretDirectory 'app_password'
    # No seguir enlaces/junctions ni leer o sobrescribir credenciales anteriores.
    $ancestor = $secretDirectory
    while ($ancestor) {
        if ((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'La ubicación de secretos no puede contener enlaces ni junctions.'
        }
        $ancestor = Split-Path -Parent $ancestor
    }
    if (Test-Path -LiteralPath $secretPath) { throw 'Ya existe el archivo de credencial; no se leerá ni sobrescribirá. Coordinar su rotación.' }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    $null = New-Item -ItemType Directory -Path $secretDirectory -Force
    $directoryAcl = [Security.AccessControl.DirectorySecurity]::new()
    $directoryAcl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @($identity,$systemSid)) {
        $directoryAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    $directoryInfo = [IO.DirectoryInfo]::new($secretDirectory)
    if ($PSVersionTable.PSEdition -eq 'Desktop') { $directoryInfo.SetAccessControl($directoryAcl) }
    else { [IO.FileSystemAclExtensions]::SetAccessControl($directoryInfo,$directoryAcl) }
    $bstr = [IntPtr]::Zero
    $plain = $null
    $temporaryPath = $null
    try {
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secret)
        $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Replace(' ','')
        if ($plain -cnotmatch '^[A-Za-z0-9]{16}$') { throw 'Formato no válido: se esperan los 16 caracteres de una contraseña de aplicación de Google.' }
        # El archivo final solo aparece después de escribir y cerrar el temporal privado.
        $temporaryPath = Join-Path $SecretDirectory ('.app_password-'+[guid]::NewGuid().ToString('N')+'.tmp')
        $emptyFile = [IO.File]::Open($temporaryPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        $emptyFile.Dispose()
        $fileAcl = [Security.AccessControl.FileSecurity]::new()
        $fileAcl.SetAccessRuleProtection($true,$false)
        foreach ($sid in @($identity,$systemSid)) {
            $fileAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
        }
        $fileInfo = [IO.FileInfo]::new($temporaryPath)
        if ($PSVersionTable.PSEdition -eq 'Desktop') { $fileInfo.SetAccessControl($fileAcl) }
        else { [IO.FileSystemAclExtensions]::SetAccessControl($fileInfo,$fileAcl) }
        $stream = [IO.File]::Open($temporaryPath,[IO.FileMode]::Open,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($plain)
            try { $stream.Write($bytes,0,$bytes.Length);$stream.Flush($true) }
            finally { [Array]::Clear($bytes,0,$bytes.Length) }
        } finally { $stream.Dispose() }
        [IO.File]::Move($temporaryPath,$secretPath)
    } finally {
        $plain = $null
        if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
        if ($temporaryPath -and [IO.File]::Exists($temporaryPath)) { [IO.File]::Delete($temporaryPath) }
    }
}
function Initialize-MailSecret {
    if ($Environment -ne 'development') { throw 'La credencial Gmail solo corresponde a demo.' }
    $secretDirectory = 'E:\Maestria\TFM\.local-runtime\secrets\gmail'
    if (Test-Path -LiteralPath (Join-Path $secretDirectory 'app_password')) { throw 'Ya existe la credencial; no se leerá ni sobrescribirá. Coordinar su rotación.' }
    $secret = Read-Host 'Contraseña de aplicación NUEVA de Gmail (entrada oculta)' -AsSecureString
    try {
        Save-RestrictedMailSecret -SecretDirectory $secretDirectory -Secret $secret
        Write-Output 'Credencial guardada con ACL restringida. No se ha activado Gmail ni enviado correo.'
    } finally { if ($null -ne $secret) { $secret.Dispose() } }
}
function Invoke-PrivateApplication {
    if ($Environment -ne 'development') { throw 'Acceso privado reservado a demo.' }
    $privateHost = ''
    if ($Action -in @('private-up','mail-private-enable','mail-private-disable')) {
        if ($PrivateHttpsOrigin -cnotmatch '^https://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ts\.net$') {
            throw 'Indicar -PrivateHttpsOrigin con el origen HTTPS Tailscale canónico, sin puerto ni ruta.'
        }
        $privateHost = ([uri]$PrivateHttpsOrigin).DnsSafeHost
        # Reutilizar exactamente las imágenes que ya sirven demo, tras su QA/promoción.
        foreach ($service in @('backend','mail-worker','frontend','postgres','redis','mailpit')) {
            $containerId = & docker @composeArgs ps --status running --quiet $service
            if ($LASTEXITCODE -ne 0 -or @($containerId).Count -ne 1 -or -not $containerId) {
                throw "Debe estar activo el servicio demo $service. No se iniciará infraestructura."
            }
            $ready = & docker inspect --format '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' $containerId
            if ($LASTEXITCODE -ne 0 -or $ready -notmatch '^true(?: healthy| )?$') {
                throw "Servicio demo no preparado: $service."
            }
            if ($service -in @('backend','mail-worker','frontend')) {
                $imageService = if ($service -eq 'mail-worker') { 'backend' } else { $service }
                $runningImage = & docker inspect --format '{{.Image}}' $containerId
                if ($LASTEXITCODE -ne 0) { throw "No se pudo comprobar la imagen de $service." }
                $tagImage = & docker image inspect --format '{{.Id}}' "tfm-inc001-local-${imageService}:local"
                if ($LASTEXITCODE -ne 0 -or $runningImage -ne $tagImage) {
                    throw "La etiqueta de $imageService no coincide con demo. Completar primero QA/promoción."
                }
            }
        }
    }
    $gmailEnabled = $Action -eq 'mail-private-enable'
    if ($Action -eq 'private-up') {
        # Conservar el modo ya activo; inspeccionar solo esta opción no secreta.
        $existing = & docker ps --all --quiet --filter "label=com.docker.compose.project=$projectName" --filter 'label=com.docker.compose.service=backend-private'
        if ($LASTEXITCODE -ne 0) { throw 'No se pudo comprobar el modo de correo privado.' }
        if ($existing) {
            if (@($existing).Count -ne 1) { throw 'Más de un backend privado; revisar antes de actualizar.' }
            $mailMode = & docker inspect --format '{{range .Config.Env}}{{if eq . "ACCESS_MAIL_MODE=gmail"}}gmail{{end}}{{end}}' $existing
            if ($LASTEXITCODE -ne 0) { throw 'No se pudo comprobar el modo de correo privado.' }
            $gmailEnabled = $mailMode -eq 'gmail'
        }
    }
    if ($gmailEnabled) {
        $secretPath = 'E:\Maestria\TFM\.local-runtime\secrets\gmail\app_password'
        if (-not (Test-Path -LiteralPath $secretPath -PathType Leaf)) { throw 'Guardar primero la contraseña nueva mediante mail-secret-init.' }
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        foreach ($protectedPath in @((Split-Path -Parent $secretPath),$secretPath)) {
            if ((Get-Item -LiteralPath $protectedPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'No se admiten enlaces para el secreto Gmail.' }
            $acl = Get-Acl -LiteralPath $protectedPath
            $rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
            if (@($rules | Where-Object {$_.IdentityReference.Value -notin @($identity,'S-1-5-18') -or $_.AccessControlType -ne 'Allow'}).Count -or -not @($rules | Where-Object {$_.IdentityReference.Value -eq $identity}).Count) {
                throw 'ACL del secreto no restringida al usuario actual y SYSTEM.'
            }
        }
    }
    $previousOrigin = [Environment]::GetEnvironmentVariable('ACCESS_PRIVATE_HTTPS_ORIGIN','Process')
    $previousHost = [Environment]::GetEnvironmentVariable('TFM_PRIVATE_HOST','Process')
    try {
        $env:ACCESS_PRIVATE_HTTPS_ORIGIN = $PrivateHttpsOrigin
        $env:TFM_PRIVATE_HOST = $privateHost
        $privateArgs = @(Get-ProjectComposeArguments -Environment development -PrivateAccess -GmailMail:$gmailEnabled)
        $arguments = switch ($Action) {
            'private-up' {
                @('up','--detach','--no-build','--no-deps','--wait','--wait-timeout','150','backend-private','frontend-private')
                if ($gmailEnabled) { 'backend'; 'mail-worker' }
            }
            'mail-private-enable' { @('up','--detach','--no-build','--no-deps','--wait','--wait-timeout','150','backend','backend-private','mail-worker') }
            'mail-private-disable' { @('up','--detach','--no-build','--no-deps','--wait','--wait-timeout','150','backend','backend-private','mail-worker') }
            'private-stop' { @('stop','frontend-private','backend-private') }
            'private-status' { @('ps','--all','backend-private','frontend-private') }
        }
        & docker @privateArgs @arguments
        if ($LASTEXITCODE -ne 0) { throw 'Operación del perfil privado fallida.' }
    } finally {
        [Environment]::SetEnvironmentVariable('ACCESS_PRIVATE_HTTPS_ORIGIN',$previousOrigin,'Process')
        [Environment]::SetEnvironmentVariable('TFM_PRIVATE_HOST',$previousHost,'Process')
    }
}
function Build-Applications {
    param([string[]]$Services = @('backend','frontend'))
    $dockerLocation=(Get-Content -LiteralPath (Join-Path $env:APPDATA 'Docker/settings-store.json') -Raw|ConvertFrom-Json).CustomWslDistroDir
    if($dockerLocation -cne 'E:\Maestria\TFM\.local-runtime\docker\DockerDesktopWSL'){throw 'Build requires the confirmed Docker data location in E:.'}
    $previous = [Environment]::GetEnvironmentVariable('INC001_SOURCE_FINGERPRINT','Process')
    try {
        # A standalone FE build must not bind itself to changing BE source.
        $sourceScope=if($Services.Count -eq 1 -and $Services[0] -eq 'frontend'){'Frontend'}else{'Application'}
        $env:INC001_SOURCE_FINGERPRINT = (Get-ProjectFingerprint -Scope $sourceScope).sha256
        Invoke-Compose (@('build') + $Services)
        Write-Output "Huella Projectv2 alcance ${sourceScope}: $env:INC001_SOURCE_FINGERPRINT"
    } finally { [Environment]::SetEnvironmentVariable('INC001_SOURCE_FINGERPRINT',$previous,'Process') }
}


function Invoke-BackendSourceQuality {
    # Same installed entrypoint over a byte-verified source snapshot, without
    # .venv under its rglob tree. No operational files or dependencies copied.
    $sourceFingerprint=Get-ProjectFingerprint -Scope Backend
    $snapshot=Join-Path (Split-Path -Parent $repoPath) ('.local-runtime/host/tmp/quality-source-'+[guid]::NewGuid().ToString('N'))
    $null=New-Item -ItemType Directory -Path $snapshot
    $files=@(Get-ProjectInventory -Scope Backend)
    $copyManifest=@()
    foreach($relative in $files){
        if($relative -notmatch '^(backend|contracts)/'){throw 'Invalid quality snapshot source'}
        $source=Join-Path $repoPath $relative;$target=Join-Path $snapshot $relative
        $parent=Split-Path -Parent $target
        if(-not(Test-Path -LiteralPath $parent)){$null=New-Item -ItemType Directory -Path $parent -Force}
        Copy-Item -LiteralPath $source -Destination $target
        $hash=(Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant()
        if((Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant() -cne $hash){throw 'Quality source copy differs'}
        $copyManifest+=@{path=$relative;sha256=$hash}
    }
    if((Get-ProjectFingerprint Backend).sha256 -cne $sourceFingerprint.sha256){throw 'Source changed during verified copy'}
    @{source=$sourceFingerprint;snapshot=$snapshot;files=$copyManifest;method='byte-for-byte source-only; installed external Python; no venv copied'}|ConvertTo-Json -Depth 7|Set-Content (Join-Path $snapshot source-manifest.json)
    $names=@('DJANGO_SECRET_KEY','DATABASE_HOST','DATABASE_PORT','DATABASE_NAME','DATABASE_USER','POSTGRES_PASSWORD','ACCESS_MAIL_MODE','ACCESS_MAIL_WORKER','ACCESS_PRIVATE_HTTPS_ORIGIN','ACCESS_GMAIL_SENDER','GMAIL_APP_PASSWORD_FILE','ACCESS_POLICY_PATH','OPENAPI_PATH','MAESTRAS_PRIVATE_ROOT','PYTHONPATH','PGCONNECT_TIMEOUT')
    $saved=@{};foreach($name in $names){$saved[$name]=[Environment]::GetEnvironmentVariable($name,'Process')}
    try {
        $env:DJANGO_SECRET_KEY='synthetic-source-quality-only-not-runtime'
        $env:DATABASE_HOST='127.0.0.1';$env:DATABASE_PORT='1';$env:DATABASE_NAME='tfm_offline_quality';$env:DATABASE_USER='tfm_offline_quality';$env:POSTGRES_PASSWORD='synthetic-only';$env:PGCONNECT_TIMEOUT='2'
        $env:ACCESS_MAIL_MODE='capture';$env:ACCESS_MAIL_WORKER='false';$env:ACCESS_PRIVATE_HTTPS_ORIGIN='';$env:ACCESS_GMAIL_SENDER='';$env:GMAIL_APP_PASSWORD_FILE='';$env:PYTHONPATH=''
        $env:ACCESS_POLICY_PATH=Join-Path $snapshot 'contracts/local-access-policy.json'
        $env:OPENAPI_PATH=Join-Path $snapshot 'contracts/access.openapi.json'
        $env:MAESTRAS_PRIVATE_ROOT=Join-Path $snapshot 'private-unused'
        Invoke-EvidencedCheck -Suite backend-source-quality -Scope Backend -Environment $Environment -RuntimeProject $projectName -ExecutionTarget host -CommandIds source-encoding,dependency-boundaries,ruff-check,ruff-format-check,django-check,migration-drift,route-contract,boundary-tests,verified-source-copy -Check {
            & (Join-Path $repoPath 'backend/.venv/Scripts/python.exe') (Join-Path $snapshot 'backend/tools/quality.py')
            if($LASTEXITCODE -ne 0){throw 'Backend source quality failed'}
            foreach($item in $copyManifest){
                if((Get-FileHash -LiteralPath (Join-Path $repoPath $item.path)).Hash.ToLowerInvariant() -cne $item.sha256 -or
                   (Get-FileHash -LiteralPath (Join-Path $snapshot $item.path)).Hash.ToLowerInvariant() -cne $item.sha256){throw 'Quality source or snapshot changed during execution'}
            }
        }
        $entry=Get-Content (Join-Path $repoPath '.artifacts/executions.jsonl')|Where-Object {-not [string]::IsNullOrWhiteSpace($_)}|ForEach-Object {$_|ConvertFrom-Json}|Where-Object {$_.suite -eq 'backend-source-quality' -and $_.tested_scope.sha256 -eq $sourceFingerprint.sha256}|Select-Object -Last 1
        @{run_id=$entry.run_id;source=$sourceFingerprint;snapshot=$snapshot;manifest_sha256=(Get-FileHash (Join-Path $snapshot source-manifest.json)).Hash.ToLowerInvariant();method='same quality.py in verified source copy'}|ConvertTo-Json -Depth 5|Set-Content (Join-Path $repoPath '.artifacts/backend-source-quality-snapshot.json')
    } finally {foreach($name in $names){[Environment]::SetEnvironmentVariable($name,$saved[$name],'Process')}}
}

function Invoke-FrontendQuality {
    if($SourceOnly){
        Invoke-EvidencedCheck -Suite frontend-source-quality -Scope Frontend -Environment $Environment -RuntimeProject $projectName -ExecutionTarget host -CommandIds prettier-check,eslint-check,feature-boundaries,typescript-check -Check {
            & npm.cmd --prefix (Join-Path $repoPath 'frontend') run format:check
            if($LASTEXITCODE -ne 0){throw 'Frontend formatting failed'}
            & npm.cmd --prefix (Join-Path $repoPath 'frontend') run lint
            if($LASTEXITCODE -ne 0){throw 'Frontend lint/boundaries failed'}
            & npm.cmd --prefix (Join-Path $repoPath 'frontend') run typecheck
            if($LASTEXITCODE -ne 0){throw 'Frontend typecheck failed'}
        }
        return
    }
    Invoke-EvidencedCheck -Suite frontend-quality -Scope Frontend -Environment $Environment -RuntimeProject $projectName -ExecutionTarget frontend-quality -CommandIds prettier-check,eslint-check,feature-boundaries,frontend-tests,frontend-build -Check {
        if (-not $SkipBuild) {
            Invoke-Compose @('build','frontend-quality')
        }
        Invoke-Compose @('run','--rm','--no-deps','frontend-quality','npm','run','quality')
    }
}
if ($Action -in @('build','backend-build','frontend-build','up')) {
    foreach($relativePath in @('backend/Dockerfile','backend/requirements.lock','frontend/Dockerfile','frontend/package-lock.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $repoPath $relativePath))) { throw "Entrega especialista pendiente: $relativePath" }
    }
}

# Mandatory gate ran above. Only explicitly selected services change; no builds,
# migrations, infra startup or implicit dependency/worker refresh.
if ($Action -in @('up','private-up')) {
    $selected = @(Get-ProjectPromotionServices -Component $Component -PrivateAccess:($Action -eq 'private-up'))
    $previousOrigin=[Environment]::GetEnvironmentVariable('ACCESS_PRIVATE_HTTPS_ORIGIN','Process')
    $previousHost=[Environment]::GetEnvironmentVariable('TFM_PRIVATE_HOST','Process')
    try {
        $gmailOrigin = if($Environment -eq 'development'){Get-DemoGmailStartupOrigin}else{$null}
        $private = $Action -eq 'private-up'
        if($private){
            if($Environment -ne 'development' -or $PrivateHttpsOrigin -cnotmatch '^https://[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$'){throw 'Private promotion requires canonical HTTPS origin.'}
            if($gmailOrigin -and $gmailOrigin -cne $PrivateHttpsOrigin){throw 'Gmail origin cannot change during promotion.'}
            $env:ACCESS_PRIVATE_HTTPS_ORIGIN=$PrivateHttpsOrigin
            $env:TFM_PRIVATE_HOST=([uri]$PrivateHttpsOrigin).DnsSafeHost
        } elseif($gmailOrigin){
            $env:ACCESS_PRIVATE_HTTPS_ORIGIN=$gmailOrigin
            $env:TFM_PRIVATE_HOST=([uri]$gmailOrigin).DnsSafeHost
        }
        $promotionArgs=@(Get-ProjectComposeArguments -Environment $Environment -PrivateAccess:($private -or [bool]$gmailOrigin) -GmailMail:([bool]$gmailOrigin) -QaId $QaId)
        $services=@($selected|ForEach-Object {$_.service})
        & docker @promotionArgs up --detach --no-deps --no-build --pull never --wait --wait-timeout 150 @services
        if($LASTEXITCODE -ne 0){throw 'Selected promotion failed; no automatic reset, retry or rollback.'}
    } finally {
        [Environment]::SetEnvironmentVariable('ACCESS_PRIVATE_HTTPS_ORIGIN',$previousOrigin,'Process')
        [Environment]::SetEnvironmentVariable('TFM_PRIVATE_HOST',$previousHost,'Process')
    }
    return
}
if($SourceOnly -and ($Action -ne 'quality' -or $Component -notin @('frontend','backend'))){throw '-SourceOnly requires quality -Component frontend|backend.'}
if($Action -eq 'quality' -and $Component -in @('mail-worker','platform-worker')){throw 'Use backend quality and explicit worker evidence; no implicit empty quality run.'}

switch($Action) {
    'mail-secret-init' { Initialize-MailSecret }
    'mail-private-enable' { Invoke-PrivateApplication }
    'mail-private-disable' { Invoke-PrivateApplication }
    'private-status' { Invoke-PrivateApplication }
    'private-stop' { Invoke-PrivateApplication }
    'root-check' {
        $rootCommands=@('root-check');if($IncludeTests){$rootCommands+=@('redis-plan-guards','restore-plan-bindings')};Invoke-EvidencedCheck -Suite root-check -Scope Root -Environment $Environment -RuntimeProject $projectName -CommandIds $rootCommands -Check { & (Join-Path $PSScriptRoot 'root-check.ps1') -GuardTests:$IncludeTests }
    }
    'contract-check' {
        Invoke-EvidencedCheck -Suite contract-check -Scope Root -Environment $Environment -RuntimeProject $projectName -ExecutionTarget contract-validator -CommandIds openapi-validator -Check { & (Join-Path $PSScriptRoot 'validate-contract.ps1') }
    }
    'smoke' {
        if ($Environment -ne 'acceptance') {
            throw 'El smoke común usa únicamente el entorno de aceptación.'
        }
        $previousBrowserPath = $env:PLAYWRIGHT_BROWSERS_PATH
        try {
            $env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $repoPath 'tests/e2e/.browsers'
            Invoke-EvidencedCheck -Suite access-smoke -Scope Application -Environment acceptance -ExecutionTarget live-acceptance -CommandIds browser-smoke,response-contract -Check {
                & node (Join-Path $PSScriptRoot 'smoke-access.mjs')
                if ($LASTEXITCODE -ne 0) {
                    throw 'Smoke común fallido.'
                }
            }
        }
        finally {
            $env:PLAYWRIGHT_BROWSERS_PATH = $previousBrowserPath
        }
    }
    'quality' {
        if($SourceOnly -and $Component -eq 'backend'){Invoke-BackendSourceQuality;break}
        if($Component -in @('root','all')) {
            Invoke-EvidencedCheck -Suite root-quality -Scope Root -Environment $Environment -RuntimeProject $projectName -CommandIds root-check,ruff-check,ruff-format-check,prettier-check -Check { & (Join-Path $PSScriptRoot 'root-check.ps1') -Formatting }
        }
        if($Component -in @('backend','all')) {
            $commandIds=@('source-encoding','dependency-boundaries','ruff-check','ruff-format-check','django-check','migration-drift','route-contract','boundary-tests')
            if($IncludeTests){$commandIds+='backend-tests'}
            Invoke-EvidencedCheck -Suite backend-quality -Scope Backend -Environment $Environment -RuntimeProject $projectName -ExecutionTarget backend-quality -CommandIds $commandIds -Check {
                if(-not $SkipBuild){Invoke-Compose @('build','backend-quality')}
                $arguments=@('run','--rm','--no-deps','backend-quality','python','tools/quality.py')
                if($IncludeTests){$arguments+='--tests'}
                Invoke-Compose $arguments
            }
        }
        if($Component -in @('frontend','all')) {
            Invoke-FrontendQuality
        }
    }
    'build' { Build-Applications }
    'backend-build' { Build-Applications -Services @('backend') }
    'frontend-build' { Build-Applications -Services @('frontend') }
    'migrate' { Invoke-Compose @('run','--rm','--no-deps','backend','python','manage.py','migrate','--noinput') }
    'check' {
        Invoke-Compose @('exec','-T','backend','python','manage.py','check','--database','default')
        $csrf = Invoke-RestMethod "$baseUrl/api/v1/auth/csrf"
        if (-not $csrf.csrf_token) { throw 'El proxy frontend/API no entregó CSRF.' }
        Write-Output 'Frontend, proxy, backend y base disponibles. No acredita aceptación funcional.'
    }
    'status' { Invoke-Compose @('ps') }
    'stop' {
        if ($Environment -eq 'development') {
            $privateIds = @(foreach ($privateService in @('frontend-private','backend-private')) {
                $found = & docker ps --all --quiet --filter "label=com.docker.compose.project=$projectName" --filter "label=com.docker.compose.service=$privateService"
                if ($LASTEXITCODE -ne 0) { throw 'No se pudo consultar el perfil privado antes del apagado.' }
                foreach ($containerId in $found) {
                    if ($containerId -notmatch '^[a-f0-9]{12,64}$') { throw 'Identificador de contenedor inesperado.' }
                    $containerId
                }
            })
            if ($privateIds.Count) {
                & docker stop @privateIds
                if ($LASTEXITCODE -ne 0) { throw 'No se pudo detener el perfil privado.' }
            }
        }
        Invoke-Compose @('stop','frontend','platform-worker','mail-worker','backend')
    }
    'bootstrap' {
        if ($BootstrapEmail -notmatch '^[^\s@]+@[^\s@]+\.test$') { throw 'Bootstrap exclusivamente con correo sintético .test.' }
        # El comando solicita contraseña oculta en terminal; nunca se pasa como argumento.
        Invoke-Compose @('exec','backend','python','manage.py','bootstrap_local','--email',$BootstrapEmail,'--scenarios')
    }
    'backend-test' {
        Invoke-EvidencedCheck -Suite backend-runtime-tests -Scope Backend -Environment $Environment -RuntimeProject $projectName -ExecutionTarget backend -CommandIds backend-tests -Check {
            Invoke-Compose @('run','--rm','--no-deps','--env','DATABASE_TEST_NAME=test_tfm_integration_backend','--env','RATE_LIMIT_NAMESPACE=tfm:integration-backend-test','backend','python','manage.py','test','tests','--noinput')
        }
    }
    'frontend-check' {
        # Compatibilidad con comandos anteriores, sin otro pipeline equivalente.
        Invoke-FrontendQuality
    }
}

} finally {foreach($name in $qaSaved.Keys){[Environment]::SetEnvironmentVariable($name,$qaSaved[$name],'Process')}}
