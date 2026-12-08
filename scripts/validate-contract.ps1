[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent $PSScriptRoot
$image = 'tfm-inc001-contract-validator:0.7.2'
& docker build --quiet --file (Join-Path $PSScriptRoot 'Dockerfile.contract-validator') --tag $image $PSScriptRoot
if ($LASTEXITCODE -ne 0) { throw 'No se pudo preparar el validador OpenAPI.' }
& docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --mount "type=bind,source=$repoPath/contracts,target=/contracts,readonly" $image /contracts/access.openapi.json
if ($LASTEXITCODE -ne 0) { throw 'Contrato OpenAPI inválido.' }
