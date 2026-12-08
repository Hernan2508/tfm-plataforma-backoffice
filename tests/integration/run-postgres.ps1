[CmdletBinding()]
param([string]$TestLabel = 'django_scenarios')
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$testContainer = 'tfm-security-pg-' + [guid]::NewGuid().ToString('N')
$testRedis = 'tfm-security-redis-' + [guid]::NewGuid().ToString('N')
$testPython = Join-Path $repoPath 'backend/.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $testPython)) { throw 'Runtime backend todavía no preparado.' }
$names = @('POSTGRES_PASSWORD','DATABASE_HOST','DATABASE_PORT','DATABASE_NAME','DATABASE_USER','DJANGO_ALLOWED_HOSTS','REDIS_URL','RATE_LIMIT_NAMESPACE','INC001_TEST_LABEL')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
. (Join-Path $PSScriptRoot 'qa-lock.ps1')
$qaLock = Open-QARunLock
$postgresCreated = $false
$redisCreated = $false
$cleanupFailed = $false
try {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
    $env:POSTGRES_PASSWORD = [Convert]::ToBase64String($bytes)
    # Secreto por entorno del proceso, nunca en argumentos ni salida.
    & docker run --detach --rm --name $testContainer --env POSTGRES_PASSWORD --env POSTGRES_USER=security_test --env POSTGRES_DB=security_test --publish '127.0.0.1::5432' 'postgres:17.11-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear PostgreSQL exclusivo de aceptación.' }
    $postgresCreated = $true
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        & docker exec $testContainer pg_isready -U security_test -d security_test *> $null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'PostgreSQL de aceptación no disponible.' }
    $binding = & docker port $testContainer 5432/tcp
    if ($LASTEXITCODE -ne 0 -or $binding -notmatch '^127\.0\.0\.1:(\d+)$') { throw 'Puerto de pruebas no aislado en localhost.' }
    $env:DATABASE_HOST = '127.0.0.1'
    $env:DATABASE_PORT = $Matches[1]
    $env:DATABASE_NAME = 'security_test'
    $env:DATABASE_USER = 'security_test'
    $env:DJANGO_ALLOWED_HOSTS = 'testserver,localhost,127.0.0.1'
    & docker run --detach --rm --name $testRedis --publish '127.0.0.1::6379' 'redis:7.4-alpine@sha256:858f009f9709ce576febc734aa78b8f6d624b82571f9ddb6bda4377c833b3499' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear Redis exclusivo de aceptación.' }
    $redisCreated = $true
    $redisReady = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        & docker exec $testRedis redis-cli ping *> $null
        if ($LASTEXITCODE -eq 0) { $redisReady = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $redisReady) { throw 'Redis de aceptación no disponible.' }
    $redisBinding = & docker port $testRedis 6379/tcp
    if ($LASTEXITCODE -ne 0 -or $redisBinding -notmatch '^127\.0\.0\.1:(\d+)$') { throw 'Redis de pruebas no aislado en localhost.' }
    $env:REDIS_URL = 'redis://127.0.0.1:' + $Matches[1] + '/0'
    $env:RATE_LIMIT_NAMESPACE = $testRedis
    $env:INC001_TEST_LABEL = $TestLabel
    & $testPython (Join-Path $PSScriptRoot 'run_django.py')
    $testExit = $LASTEXITCODE
} finally {
    try {
        # Solo contenedores cuya creación confirmó esta ejecución; sin volúmenes compartidos.
        if ($postgresCreated) {
            & docker rm --force $testContainer *> $null
            if ($LASTEXITCODE -ne 0) { $cleanupFailed = $true }
        }
        if ($redisCreated) {
            & docker rm --force $testRedis *> $null
            if ($LASTEXITCODE -ne 0) { $cleanupFailed = $true }
        }
        foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
    } finally { Close-QARunLock $qaLock }
}
if ($cleanupFailed) { throw 'No se pudo retirar un contenedor efímero propio; revisar Docker antes de otra suite.' }
if ($null -eq $testExit) { throw 'Ejecución interrumpida antes de obtener resultado.' }
exit $testExit
