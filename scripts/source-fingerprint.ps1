[CmdletBinding()]
param([switch]$ListFiles,[ValidateSet('Application','Repository','Root','Backend','Frontend')][string]$Scope = 'Application')
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
if ($ListFiles) { Get-ProjectInventory -Scope $Scope } else { (Get-ProjectFingerprint -Scope $Scope).sha256 }
