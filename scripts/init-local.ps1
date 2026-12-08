[CmdletBinding()]
param([ValidateSet('development','acceptance')][string]$Environment = 'development')
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent $PSScriptRoot
$envName = if ($Environment -eq 'acceptance') { '.env.acceptance' } else { '.env' }
$envPath = Join-Path $repoPath $envName
if (Test-Path -LiteralPath $envPath) {
    Write-Output "Se conserva $envName existente; no se rotan secretos ni credenciales."
    exit 0
}
function New-LocalSecret {
    $bytes = New-Object byte[] 48
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return [Convert]::ToBase64String($bytes)
}
$content = [IO.File]::ReadAllText((Join-Path $repoPath '.env.example'))
$content = $content.Replace('POSTGRES_PASSWORD=', ('POSTGRES_PASSWORD=' + (New-LocalSecret)))
$content = $content.Replace('DJANGO_SECRET_KEY=', ('DJANGO_SECRET_KEY=' + (New-LocalSecret)))
if ($Environment -eq 'acceptance') {
    $content = $content.Replace(':15173', ':15174').Replace('RATE_LIMIT_NAMESPACE=tfm:demo', 'RATE_LIMIT_NAMESPACE=tfm:acceptance')
}
# CreateNew impide sobrescribir una configuración creada concurrentemente.
$stream = [IO.File]::Open($envPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
$writer = [IO.StreamWriter]::new($stream, [Text.UTF8Encoding]::new($false))
try { $writer.Write($content) } finally { $writer.Dispose() }
Write-Output "Configuración sintética creada en $envName ignorado. No compartir su contenido."
