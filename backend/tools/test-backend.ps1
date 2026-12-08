param([switch]$Build)
$ErrorActionPreference = 'Stop'
# Stable entrypoint; the quality runner owns backend checks and isolated test DB.
& (Join-Path $PSScriptRoot 'quality.ps1') -Build:$Build -Tests
