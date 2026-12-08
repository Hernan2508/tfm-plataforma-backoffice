[CmdletBinding()]
param([switch]$Formatting,[switch]$GuardTests)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
$root = Get-ProjectRoot
foreach ($file in Get-ChildItem -LiteralPath $PSScriptRoot -File | Where-Object Extension -in @('.ps1','.psm1')) {
    $parseErrors = $null
    $tokens = $null
    $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName,[ref]$tokens,[ref]$parseErrors)
    if ($parseErrors.Count) { throw "Sintaxis PowerShell inválida: $($file.Name)" }
}
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $root 'contracts') -Filter '*.json') {
    $null = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json
}
$paths = @(Get-ProjectInventory -Scope Repository)
if (@($paths | Where-Object { $_.Contains([char]92) -or $_ -match '/(\.venv[^/]*|node_modules|__pycache__|\.fixtures|\.artifacts)/' }).Count) {
    throw 'Inventario incluye separadores/artefactos no admitidos.'
}
$first = Get-ProjectFingerprint -Scope Root
if($GuardTests){
    & (Join-Path $PSScriptRoot 'tests/Test-RedisPlan.ps1')
    & (Join-Path $PSScriptRoot 'tests/Test-FrontendBuildPair.ps1')
    & (Join-Path $PSScriptRoot 'tests/Test-StaticFrontend.ps1')
    & (Join-Path $PSScriptRoot 'tests/Test-DailyRuntime.ps1')
    & (Join-Path $PSScriptRoot 'tests/Test-RestoreAdapter.ps1')
}
$second = Get-ProjectFingerprint -Scope Root
if ($first.sha256 -ne $second.sha256) { throw 'El alcance raíz cambió durante la comprobación.' }
if ($Formatting) {
    $ruff = Join-Path $root 'backend/.venv/Scripts/ruff.exe'
    $prettier = Join-Path $root 'frontend/node_modules/.bin/prettier.cmd'
    if (-not (Test-Path -LiteralPath $ruff) -or -not (Test-Path -LiteralPath $prettier)) {
        throw 'Preparar las dependencias de desarrollo de propietarios antes del formato raíz.'
    }
    & $ruff check --isolated --no-cache --select E4,E7,E9,F,I (Join-Path $root 'scripts')
    if ($LASTEXITCODE -ne 0) { throw 'Lint Python raíz fallido.' }
    & $ruff format --isolated --check (Join-Path $root 'scripts')
    if ($LASTEXITCODE -ne 0) { throw 'Formato Python raíz fallido.' }
    Push-Location $root
    try {
        & $prettier --check 'scripts/*.mjs' 'contracts/*.json' 'compose*.yaml'
        if ($LASTEXITCODE -ne 0) { throw 'Formato JS/JSON/YAML raíz fallido.' }
    }
    finally {
        Pop-Location
    }
}
Write-Output 'Raíz: sintaxis PowerShell, JSON e inventario correctos. No prueba aplicación ni servicios.'
