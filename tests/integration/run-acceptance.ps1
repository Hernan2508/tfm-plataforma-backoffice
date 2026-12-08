[CmdletBinding()]
param([switch]$BrowserOnly, [string]$BrowserGrep = '', [ValidateSet('desktop', 'mobile')][string]$Project = 'desktop')
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$e2ePath = Join-Path $repoPath 'tests/e2e'
$fixtureSet = 'run-' + [guid]::NewGuid().ToString('N')
$names = @('INC001_BASE_URL','INC001_MAILPIT_URL','INC001_FIXTURES','INC001_INSPECT_ACCEPTANCE','PLAYWRIGHT_BROWSERS_PATH','INC001_REQUIRE_READY','INC001_E2E_OUTPUT')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
. (Join-Path $PSScriptRoot 'qa-lock.ps1')
$qaLock = Open-QARunLock
try {
    & (Join-Path $e2ePath 'node_modules/.bin/tsc.cmd') -p (Join-Path $e2ePath 'tsconfig.json')
    if ($LASTEXITCODE -ne 0) { throw 'Tipos de tests E2E inválidos; no se crearon fixtures ni se ejecutó la suite.' }
    & (Join-Path $PSScriptRoot 'prepare-browser.ps1') -BackendContainer 'tfm-inc001-acceptance-backend-1' -FixtureSet $fixtureSet
    $env:INC001_BASE_URL = 'http://127.0.0.1:15174'
    $env:INC001_MAILPIT_URL = 'http://127.0.0.1:18026'
    $env:INC001_FIXTURES = Join-Path $e2ePath ('.fixtures/' + $fixtureSet + '/accounts.json')
    $env:INC001_INSPECT_ACCEPTANCE = '1'
    $env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $e2ePath '.browsers'
    $env:INC001_REQUIRE_READY = 'true'
    $env:INC001_E2E_OUTPUT = Join-Path $e2ePath ('.artifacts/' + $fixtureSet + '-' + $Project)
    if (-not $BrowserOnly) {
        & (Join-Path $repoPath 'backend/.venv/Scripts/python.exe') -m unittest discover -s (Join-Path $repoPath 'tests/integration') -v
        if ($LASTEXITCODE -ne 0) { throw 'Verificación HTTP/aislamiento fallida.' }
    }
    Push-Location $e2ePath
    try {
        $playwrightArgs = @('test', '--project', $Project)
        if ($BrowserGrep) { $playwrightArgs += @('--grep', $BrowserGrep) }
        & (Join-Path $e2ePath 'node_modules/.bin/playwright.cmd') @playwrightArgs
        $testExit = $LASTEXITCODE
    } finally { Pop-Location }
} finally {
    try {
        foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
    } finally { Close-QARunLock $qaLock }
}
if ($null -eq $testExit) { throw 'No se obtuvo resultado de Playwright.' }
exit $testExit
