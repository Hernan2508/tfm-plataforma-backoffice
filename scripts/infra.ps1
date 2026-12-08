[CmdletBinding()]
param([ValidateSet('validate','up','stop','start','down','status','check','redis-plan','redis-recreate','redis-verify')][string]$Action = 'status',
      [ValidateSet('development','acceptance','isolated-qa')][string]$Environment = 'development',
      [string]$QaId = '',
      [ValidateSet('redis','platform-worker')][string]$QaService = '',
      [string]$RedisPlanPath='', [string]$ReviewedPlanSha256='', [string]$RedisQaProofPath='', [switch]$RestartForProof)
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
$null=Set-ProjectHostEnvironment
$qaSaved=@{}
try {
if($Environment -eq 'isolated-qa'){
    if($Action -eq 'down'){throw 'Isolated QA resources are retained until explicit bounded cleanup review.'}
    $qaContext=Get-ProjectQaContext -QaId $QaId
    $qaSaved=Set-ProjectQaEnvironment -Context $qaContext
    $composeArgs=@(Get-ProjectComposeArguments -Environment isolated-qa -QaId $QaId)
}elseif($QaId){throw 'QA id cannot target an existing environment.'}
elseif($Environment -eq 'acceptance'){$composeArgs=@(Get-ProjectComposeArguments -Environment acceptance)}
else{
    $envPath=Join-Path $repoPath '.env'
    if(-not(Test-Path -LiteralPath $envPath)){throw 'Ejecutar primero scripts/init-local.ps1.'}
    $composeArgs=@('compose','--project-name','tfm-inc001-local','--env-file',$envPath,'--file',(Join-Path $repoPath 'compose.yaml'))
}
function Invoke-Compose([string[]]$Arguments) {
    & docker @composeArgs @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose falló (código $LASTEXITCODE)." }
}
if($Action -in @('redis-plan','redis-recreate','redis-verify')){
    if($QaService -or -not $RedisPlanPath){throw 'Redis maintenance requires its exact reviewed plan, not a generic service control.'}
    & (Join-Path $PSScriptRoot 'redis-maintenance.ps1') -Action $Action -Environment $Environment -QaId $QaId -RedisPlanPath $RedisPlanPath -ReviewedPlanSha256 $ReviewedPlanSha256 -RedisQaProofPath $RedisQaProofPath -RestartForProof:$RestartForProof
    return
}
if($RedisPlanPath -or $ReviewedPlanSha256 -or $RedisQaProofPath -or $RestartForProof){throw 'Redis plan arguments apply only to dedicated Redis maintenance actions.'}
if($QaService){
    if($Environment -ne 'isolated-qa' -or $Action -notin @('status','stop','start')){throw 'Bounded QA service control requires isolated QA and status/stop/start.'}
    $container=$qaContext.project+'-'+$QaService+'-1'
    $actualProject=& docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' $container
    if($LASTEXITCODE -ne 0 -or $actualProject -cne $qaContext.project){throw 'QA control project label mismatch.'}
    $actualService=& docker inspect --format '{{ index .Config.Labels "com.docker.compose.service" }}' $container
    if($LASTEXITCODE -ne 0 -or $actualService -cne $QaService){throw 'QA control service label mismatch.'}
    $mounts=@(& docker inspect --format '{{json .Mounts}}' $container)
    if($LASTEXITCODE -ne 0){throw 'QA control mount verification unavailable.'}
    foreach($mount in (($mounts -join "`n")|ConvertFrom-Json)){
        $source=[IO.Path]::GetFullPath([string]$mount.Source)
        if($mount.Type -ne 'bind' -or -not $source.StartsWith($qaContext.root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'QA control found a mount outside its own root.'}
    }
    if($Action -eq 'status'){
        & docker inspect --format '{{.Name}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' $container
    }else{
        & docker $Action $container
    }
    if($LASTEXITCODE -ne 0){throw 'Bounded QA control failed; no automatic retry.'}
    return
}
switch ($Action) {
    'validate' { Invoke-Compose @('config','--quiet') }
    'up' { Invoke-Compose @('up','--detach','--no-build','--pull','never','--wait','--wait-timeout','120','postgres','redis','mailpit') }
    'stop' { Invoke-Compose @('stop','postgres','redis','mailpit') }
    'start' { Invoke-Compose @('start','--wait','postgres','redis','mailpit') }
    'down' { Invoke-Compose @('down') } # Conserva volúmenes; sin -v ni prune.
    'status' { Invoke-Compose @('ps') }
    'check' {
        Invoke-Compose @('exec','-T','postgres','pg_isready','-U','tfm_local','-d','tfm_local')
        Invoke-Compose @('exec','-T','redis','redis-cli','ping')
        Invoke-Compose @('exec','-T','mailpit','/mailpit','readyz')
        if($Environment -eq 'isolated-qa'){Write-Output 'New isolated infrastructure responds internally; no Mailpit host port.';break}
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:18025/readyz' -UseBasicParsing
        if ($response.StatusCode -ne 200) { throw 'Mailpit no está listo.' }
        Write-Output 'Infraestructura disponible. No acredita acceso ni aplicación implementada.'
    }
}

} finally {foreach($name in $qaSaved.Keys){[Environment]::SetEnvironmentVariable($name,$qaSaved[$name],'Process')}}
