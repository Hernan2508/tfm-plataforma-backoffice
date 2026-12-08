[CmdletBinding()]
param(
    [ValidatePattern('^(tfm-inc001-(local|acceptance)|tfm-platform-qa-63356fc05c24|tfm-browser-qa-[a-f0-9]{12})-backend-1$')]
    [string]$BackendContainer = 'tfm-inc001-acceptance-backend-1',
    [ValidatePattern('^[a-z0-9-]+$')]
    [string]$FixtureSet = 'acceptance',
    [string]$FixtureOutputRoot,
    [string]$BrowserContextPath
)
$ErrorActionPreference = 'Stop'
if($BrowserContextPath -and $BackendContainer -cnotmatch '^tfm-browser-qa-[a-f0-9]{12}-backend-1$'){
    throw 'Browser candidate context cannot target previous environments.'
}
$testRoot = Split-Path -Parent $PSScriptRoot
$fixtureDirectory = Join-Path $testRoot ('e2e/.fixtures/' + $FixtureSet)
if ($BackendContainer -cmatch '^tfm-browser-qa-([a-f0-9]{12})-backend-1$') {
    $qaId=$Matches[1]
    $expectedRoot=[IO.Path]::GetFullPath('E:\Maestria\TFM\.local-runtime\qa\'+$qaId)
    if($qaId -ceq '63356fc05c24' -or -not $BrowserContextPath -or
       [IO.Path]::GetFullPath($BrowserContextPath) -cne (Join-Path $expectedRoot 'browser-context.json') -or
       -not $FixtureOutputRoot -or [IO.Path]::GetFullPath($FixtureOutputRoot).TrimEnd('\') -cne $expectedRoot){throw 'New browser QA requires exact owned context and fixture root.'}
    $context=Get-Content -LiteralPath $BrowserContextPath -Raw|ConvertFrom-Json
    if($context.id -cne $qaId -or $context.project -cne ('tfm-browser-qa-'+$qaId) -or
       $context.workspace -cne $expectedRoot -or $context.base_url -cne 'http://127.0.0.1:15178' -or
       $context.backend_image -cnotmatch '^sha256:[a-f0-9]{64}$'){throw 'Invalid browser candidate context.'}
    $ancestor=Get-Item -LiteralPath $expectedRoot
    while($ancestor){
        if($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Candidate fixture root cannot use junctions.'}
        $ancestor=$ancestor.Parent
    }
    $identity=& docker inspect --format '{{.Image}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}' $BackendContainer
    if($LASTEXITCODE -ne 0 -or $identity -cne ($context.backend_image+'|'+$context.project+'|backend')){throw 'Fixture target differs from exact new candidate.'}
    $contract=(Get-FileHash -LiteralPath (Join-Path $expectedRoot 'contracts/access.openapi.json')).Hash.ToLowerInvariant()
    if($contract -cne $context.contract_sha256){throw 'Candidate contract changed.'}
    $fixtureDirectory=Join-Path $expectedRoot ('fixtures/'+$FixtureSet)
} elseif ($BackendContainer -eq 'tfm-platform-qa-63356fc05c24-backend-1') {
    $expectedRoot = [IO.Path]::GetFullPath('E:\Maestria\TFM\.local-runtime\qa\63356fc05c24')
    if (-not $FixtureOutputRoot -or [IO.Path]::GetFullPath($FixtureOutputRoot).TrimEnd('\') -ne $expectedRoot) {
        throw 'El proyecto efímero exige su raíz privada exacta de fixtures.'
    }
    $project = & docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' $BackendContainer
    if ($LASTEXITCODE -ne 0 -or $project -cne 'tfm-platform-qa-63356fc05c24') {
        throw 'El contenedor no pertenece al proyecto efímero aprobado.'
    }
    $service = & docker inspect --format '{{ index .Config.Labels "com.docker.compose.service" }}' $BackendContainer
    if ($LASTEXITCODE -ne 0 -or $service -cne 'backend') { throw 'Servicio de fixtures incorrecto.' }
    $fixtureDirectory = Join-Path $expectedRoot ('fixtures/' + $FixtureSet)
} elseif ($FixtureOutputRoot) {
    throw 'La salida privada alternativa sólo está permitida para el proyecto efímero aprobado.'
}
$fixturePath = Join-Path $fixtureDirectory 'accounts.json'
if (Test-Path -LiteralPath $fixturePath) { throw 'Fixtures existentes conservados; usar otro directorio para una nueva ejecución.' }
New-Item -ItemType Directory -Force -Path $fixtureDirectory | Out-Null
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'create_browser_fixtures.py') -Raw
$fixtureJson = $source | docker exec --interactive --workdir /app/backend $BackendContainer python -
if ($LASTEXITCODE -ne 0) { throw 'No se crearon fixtures browser.' }
# No imprimir ni incluir estos secretos sintéticos en respuestas/logs.
$parsed = $fixtureJson | ConvertFrom-Json
if (-not $parsed.run_id -or -not $parsed.profiles) { throw 'Salida de fixtures inválida.' }
[IO.File]::WriteAllText($fixturePath, ($fixtureJson -join "`n"), (New-Object Text.UTF8Encoding($false)))
if($BrowserContextPath){
    $publicAreaSource=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'create_candidate_public_areas.py') -Raw
    @{actor_id=$parsed.team_profiles.admin.id;issuer_id=$parsed.profiles.admin.id}|ConvertTo-Json -Compress|
        docker exec --interactive --workdir /app/backend $BackendContainer python -c $publicAreaSource
    if($LASTEXITCODE -ne 0){throw 'New candidate public-area preparation failed.'}
}
Write-Output 'Fixtures sintéticos exclusivos preparados en archivo ignorado; secretos no mostrados.'
