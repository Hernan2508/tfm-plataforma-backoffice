Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
Import-Module (Join-Path $PSScriptRoot 'CaseEvidence.psm1')

function Get-ProjectLegacyComponentReview {
    # Pure source/provenance review, no tests, Docker or runtime modifications.
    $root=Get-ProjectRoot
    $backend=Get-ProjectFingerprint Backend
    $contract=(Get-FileHash (Join-Path $root 'contracts/access.openapi.json')).Hash.ToLowerInvariant()
    $old=@{scope='Backend';algorithm='sha256-paths-ordinal-v2';file_count=243;sha256='8d34df7dbf3c6fab2d2b88bcb2045d6797120be97b55d82f7e2d29aaa5a9ff2f'}
    $oldContract='a71c3306ede32385a70bb2ab5dce219a046092f355d532daa1c85cc664c678e7'
    $pythonFile=Join-Path $PSScriptRoot 'tests/review_legacy_components.py'
    $raw=@(& (Join-Path $root 'backend/.venv/Scripts/python.exe') $pythonFile)
    if($LASTEXITCODE -ne 0){throw 'Legacy component source comparison failed.'}
    $report=($raw -join "`n")|ConvertFrom-Json
    if($report.kind -cne 'legacy-component-byte-and-definition-review-not-new-tests' -or
       $report.new_tests_executed -or -not $report.legacy110_paths_identical){throw 'Unexpected source review result.'}
    $null=Assert-ProjectResolvedCaseCoverage -Path (Join-Path $root 'tests/integration/.artifacts/increment110-resolved-case-coverage.json') -BackendFingerprint $old -ContractSha256 $oldContract -RepositoryRoot $root
    $null=Assert-ProjectFocalResolvedCoverage -BackendFingerprint $old -ContractSha256 $oldContract -RepositoryRoot $root
    $ledger=@(Get-Content (Join-Path $root '.artifacts/executions.jsonl')|Where-Object {-not[string]::IsNullOrWhiteSpace($_)}|ForEach-Object {$_|ConvertFrom-Json})
    $historical=@(foreach($id in @('e6686796-4c64-49bd-b747-ece87ba1b457','244b4319-6d51-4cf9-b8e0-943c7de08f08')){
        $entries=@($ledger|Where-Object run_id -ceq $id)
        if($entries.Count -ne 1 -or $entries[0].result -cne 'passed' -or -not $entries[0].source_stable -or
           $entries[0].tested_scope.sha256 -cne $old.sha256 -or $entries[0].contract_sha256 -cne $oldContract){throw 'Original historical case review changed.'}
        @{run_id=$id;record_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($entries[0]|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant()}
    })
    $current=@(foreach($pair in @(
        @('1bb42430-e87e-4e9b-b6cf-931736a27b67','pg-access-request-flow'),
        @('6469e739-4b1f-4a5f-942d-387696f12f04','pg-access-request-races'),
        @('e3f20e01-e210-4b57-84ea-175e9b77fedc','pg-access-request-legacy-mail'),
        @('577aa7da-f061-480d-8454-83563df37c7b','pg-access-request-legacy-activation'),
        @('30b50224-f829-4fb0-ad01-fcbd8b3a97d0','pg-access-request-migration')
    )){
        $entries=@($ledger|Where-Object run_id -ceq $pair[0])
        if($entries.Count -ne 1 -or $entries[0].result -cne 'passed' -or $entries[0].runner_exit_code -ne 0 -or
           -not $entries[0].source_stable -or $entries[0].tested_scope.sha256 -cne $backend.sha256 -or
           $entries[0].contract_sha256 -cne $contract -or $pair[1] -notin $entries[0].command_ids){throw 'Affected bridge current PG evidence missing/stale.'}
        @{run_id=$pair[0];command_id=$pair[1]}
    })
    [ordered]@{
        kind='legacy-component-and-current-bridge-review-not-new-tests'
        phase='build';backend_sha256=$backend.sha256;contract_sha256=$contract
        verifier_sha256=(Get-FileHash $PSCommandPath).Hash.ToLowerInvariant()
        python_verifier_sha256=(Get-FileHash $pythonFile).Hash.ToLowerInvariant()
        component_report_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($raw -join "`n")))).ToLowerInvariant()
        component_report=$report;historical_reviews=$historical;current_bridge_runs=$current
        new_tests_executed=$false;SSE_promotion_certified=$false
    }
}
Export-ModuleMember -Function Get-ProjectLegacyComponentReview
