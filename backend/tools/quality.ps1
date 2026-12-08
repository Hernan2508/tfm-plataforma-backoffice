param(
    [switch]$Build,
    [switch]$Tests
)

$ErrorActionPreference = 'Stop'
$repoPath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$imageName = 'tfm-inc001-backend-quality:local'

Push-Location $repoPath
try {
    if ($Build) {
        docker build --target quality -t $imageName -f backend/Dockerfile backend
        if ($LASTEXITCODE -ne 0) {
            throw 'Construcción de calidad backend fallida'
        }
    }
    $contractsPath = Join-Path $repoPath 'contracts'
    $qualityArguments = @('python', 'tools/quality.py')
    if ($Tests) {
        $qualityArguments += '--tests'
    }

    docker run --rm --network tfm-inc001-local_local --env-file .env `
        -e ACCESS_POLICY_PATH=/app/contracts/local-access-policy.json `
        -e OPENAPI_PATH=/app/contracts/access.openapi.json `
        -e DATABASE_TEST_NAME=test_tfm_backend_refactor `
        -e RATE_LIMIT_NAMESPACE=tfm:backend-tests `
        --mount "type=bind,source=$contractsPath,target=/app/contracts,readonly" `
        $imageName @qualityArguments
    if ($LASTEXITCODE -ne 0) {
        throw 'Comprobación de calidad backend fallida'
    }
}
finally {
    Pop-Location
}
