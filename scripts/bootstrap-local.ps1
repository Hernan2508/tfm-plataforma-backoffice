[CmdletBinding()]
param([ValidateSet('development','acceptance')][string]$Environment = 'development',
      [string]$Email = 'bootstrap@tfm.test')
$ErrorActionPreference = 'Stop'
if ($Email -notmatch '^[^\s@]+@[^\s@]+\.test$') { throw 'Solo correo sintético .test.' }
$repoPath = Split-Path -Parent $PSScriptRoot
$configName = if ($Environment -eq 'acceptance') { '.env.acceptance' } else { '.env' }
$credentialName = if ($Environment -eq 'acceptance') { '.env.bootstrap.acceptance' } else { '.env.bootstrap' }
$credentialPath = Join-Path $repoPath $credentialName
if (-not (Test-Path -LiteralPath $credentialPath)) {
    $bytes = New-Object byte[] 48
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $password = [Convert]::ToBase64String($bytes)
    $stream = [IO.File]::Open($credentialPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    $writer = [IO.StreamWriter]::new($stream, [Text.UTF8Encoding]::new($false))
    try { $writer.Write("BOOTSTRAP_EMAIL=$Email`nTFM_BOOTSTRAP_PASSWORD=$password`n") } finally { $writer.Dispose() }
}
$values = @{}
foreach($line in [IO.File]::ReadAllLines($credentialPath)) {
    $parts = $line.Split('=', 2)
    if($parts.Count -eq 2) { $values[$parts[0]] = $parts[1] }
}
if ($values['BOOTSTRAP_EMAIL'] -ne $Email) { throw 'El archivo de credenciales existente corresponde a otro bootstrap; se conserva.' }
if ($values['TFM_BOOTSTRAP_PASSWORD'].Length -lt 15) { throw 'Credencial local incompleta; se conserva para revisión.' }
$projectName = if ($Environment -eq 'acceptance') { 'tfm-inc001-acceptance' } else { 'tfm-inc001-local' }
$composeArgs = @('compose','--project-name',$projectName,'--env-file',(Join-Path $repoPath $configName),'--file',(Join-Path $repoPath 'compose.yaml'))
if ($Environment -eq 'acceptance') { $composeArgs += @('--file',(Join-Path $repoPath 'compose.acceptance.yaml')) }
$composeArgs += @('--profile','application')
$oldValue = [Environment]::GetEnvironmentVariable('TFM_BOOTSTRAP_PASSWORD', 'Process')
try {
    $env:TFM_BOOTSTRAP_PASSWORD = $values['TFM_BOOTSTRAP_PASSWORD']
    & docker @composeArgs exec -T --env TFM_BOOTSTRAP_PASSWORD backend python manage.py bootstrap_local --email $Email --scenarios
    if ($LASTEXITCODE -ne 0) { throw 'Bootstrap falló; configuración y datos se conservan.' }
} finally { [Environment]::SetEnvironmentVariable('TFM_BOOTSTRAP_PASSWORD', $oldValue, 'Process') }
Write-Output "Bootstrap sintético ejecutado. Credenciales individuales en $credentialName ignorado; no se imprimen ni se rotan."
