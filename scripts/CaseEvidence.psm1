function Assert-ProjectResolvedCaseCoverage {
    param([string]$Path,$BackendFingerprint,[string]$ContractSha256,[string]$RepositoryRoot)
    $expected=@(
        'ConflictPreviewIncrementAcceptance.test_current_snapshot_and_client_reference_never_write_or_merge',
        'ConflictPreviewIncrementAcceptance.test_deleted_new_collision_missing_and_protected_are_read_only',
        'ConflictPreviewIncrementAcceptance.test_rows_bytes_duplicates_csrf_and_revocation_have_no_effects',
        'ImportObservationsIncrementAcceptance.test_complete_pages_beyond_legacy_sample_preserve_staging_and_original',
        'ImportObservationsIncrementAcceptance.test_exact_both_revisions_filters_owner_and_no_writes',
        'ImportObservationsIncrementAcceptance.test_report_permission_and_replay_reauthorize_without_extra_job',
        'ImportObservationsIncrementAcceptance.test_report_worker_xlsx_contains_all_observations_and_keeps_staging',
        'ImportObservationsIncrementAcceptance.test_retired_rows_leave_originals_but_not_diagnostic_count',
        'ImportObservationsIncrementAcceptance.test_zero_observations_produces_header_report_without_cell_values',
        'IncrementLegacyMigrationAcceptance.test_0007_and_0002_keep_all_legacy_tables_unknown_provenance_and_trigger',
        'NotificationPeriodIncrementAcceptance.test_groups_separate_periods_and_preferences_restore_unchanged_history',
        'OwnOperationsIncrementAcceptance.test_bad_filters_duplicate_queries_and_extreme_page_leave_domain_unchanged',
        'OwnOperationsIncrementAcceptance.test_owner_epoch_authority_filter_before_count_and_pagination_without_writes'
    )|ForEach-Object {'increment_acceptance_scenarios.'+$_}
    $mapPath=Join-Path $RepositoryRoot 'tests/integration/.artifacts/increment110-resolved-case-coverage.json'
    if([IO.Path]::GetFullPath($Path) -cne [IO.Path]::GetFullPath($mapPath)){throw 'Unexpected QA coverage map.'}
    $map=Get-Content -LiteralPath $Path -Raw|ConvertFrom-Json
    $cases=@($map.resolved_cases)
    if($map.new_execution -ne $false -or $map.unique_case_count -ne 13 -or $cases.Count -ne 13 -or
       (($cases.case_id|Sort-Object) -join '|') -cne (($expected|Sort-Object) -join '|') -or
       $map.contract_sha256 -cne $ContractSha256 -or $map.backend_fingerprint.sha256 -cne $BackendFingerprint.sha256 -or
       $map.backend_fingerprint.algorithm -cne $BackendFingerprint.algorithm -or $map.backend_fingerprint.file_count -ne $BackendFingerprint.file_count){throw 'QA case set, backend or contract mismatch.'}
    $ledger=@(Get-Content -LiteralPath (Join-Path $RepositoryRoot '.artifacts/executions.jsonl')|ForEach-Object {$_|ConvertFrom-Json})
    $resolved=@(foreach($case in $cases){
        $parents=@($ledger|Where-Object run_id -ceq $case.resolved_by_run_id)
        $attempts=@($case.attempts|Where-Object run_id -ceq $case.resolved_by_run_id)
        if($parents.Count -ne 1 -or $attempts.Count -ne 1 -or $case.resolved_case_outcome -cne 'passed'){throw 'Missing actual passing case.'}
        $parent=$parents[0];$attempt=$attempts[0]
        if($parent.result -cne $attempt.parent_run_result -or $parent.result -cne $case.resolved_parent_run_result_unchanged -or
           -not $parent.source_stable -or $parent.tested_scope.scope -cne 'Backend' -or
           $parent.tested_scope.sha256 -cne $BackendFingerprint.sha256 -or $parent.tested_scope.algorithm -cne $BackendFingerprint.algorithm -or
           $parent.tested_scope.file_count -ne $BackendFingerprint.file_count -or $parent.contract_sha256 -cne $ContractSha256 -or
           $attempt.case_outcome -cne 'passed' -or $attempt.contract_sha256 -cne $ContractSha256 -or
           $attempt.backend_fingerprint.sha256 -cne $BackendFingerprint.sha256){throw 'Case parent/source provenance mismatch.'}
        $output=[IO.Path]::GetFullPath($attempt.output_path)
        $ownedRoot=[IO.Path]::GetFullPath((Join-Path $RepositoryRoot 'tests/integration/.artifacts'))+[IO.Path]::DirectorySeparatorChar
        if(-not $output.StartsWith($ownedRoot,[StringComparison]::OrdinalIgnoreCase) -or
           [IO.Path]::GetFileName($output) -cne 'output.txt' -or (Get-FileHash -LiteralPath $output).Hash.ToLowerInvariant() -cne $attempt.output_sha256){throw 'Actual QA output missing or modified.'}
        $lines=@(Get-Content -LiteralPath $output)
        $index=[int]$attempt.result_header_line-1
        $method=($case.case_id -split '\.')[-1]
        $wanted=$method+' ('+$case.case_id+') ... ok'
        $header=$method+' ('+$case.case_id+') ... '
        if($index -lt 0 -or $index -ge $lines.Count -or -not $lines[$index].StartsWith($header,[StringComparison]::Ordinal)){throw 'Case output header missing.'}
        $tail=$lines[$index].Substring($header.Length)
        $casePassed=$tail -ceq 'ok'
        if(-not $casePassed){
            # Structured job logs may split unittest's header and final outcome.
            for($i=$index+1;$i -lt $lines.Count;$i++){
                if($lines[$i] -match '^test_\w+ \(' -or $lines[$i] -match '^(FAIL|ERROR|skipped|[-]{5})'){break}
                if($lines[$i] -ceq 'ok'){$casePassed=$true;break}
            }
        }
        if(-not $casePassed){throw 'Case does not have an exact actual passing outcome.'}
        $snapshot=Get-Content -LiteralPath (Join-Path ([IO.Path]::GetDirectoryName($output)) 'selection-hashes.json') -Raw|ConvertFrom-Json
        foreach($prop in $attempt.selection_and_harness_sha256_at_execution.PSObject.Properties){
            $file=[IO.Path]::GetFullPath((Join-Path $RepositoryRoot $prop.Name))
            $snap=@($snapshot|Where-Object Path -ceq $file)
            if($snap.Count -ne 1 -or $snap[0].Hash.ToLowerInvariant() -cne $prop.Value){throw 'Historical QA harness hash mismatch.'}
        }
        if($attempt.case_module_sha256_at_execution -cne $attempt.selection_and_harness_sha256_at_execution.'tests/integration/increment_acceptance_scenarios.py'){throw 'Historical case module hash mismatch.'}
        @{case_id=$case.case_id;run_id=$parent.run_id;parent_result_unchanged=$parent.result;case_outcome='passed';output_sha256=$attempt.output_sha256;case_module_sha256_at_execution=$attempt.case_module_sha256_at_execution;historical_harness_hashes=$attempt.selection_and_harness_sha256_at_execution}
    })
    @{kind='individual-case-coverage-review-not-new-tests';case_count=13;verifier_sha256=(Get-FileHash -LiteralPath $PSCommandPath).Hash.ToLowerInvariant();map_sha256=(Get-FileHash -LiteralPath $Path).Hash.ToLowerInvariant();backend_sha256=$BackendFingerprint.sha256;contract_sha256=$ContractSha256;cases=$resolved}
}
function Assert-ProjectFocalResolvedCoverage {
    param($BackendFingerprint,[string]$ContractSha256,[string]$RepositoryRoot)
    $firstPath=Join-Path $RepositoryRoot '.artifacts/increment110-focal-pg-actual.json'
    $lastPath=Join-Path $RepositoryRoot '.artifacts/increment110-pending-two-actual.json'
    $first=Get-Content $firstPath -Raw|ConvertFrom-Json
    $last=Get-Content $lastPath -Raw|ConvertFrom-Json
    $ledger=@(Get-Content (Join-Path $RepositoryRoot '.artifacts/executions.jsonl')|ForEach-Object {$_|ConvertFrom-Json})
    $old=@($ledger|Where-Object run_id -ceq '19bd5da1-aa41-4d72-bbaa-06c349a18a1b')
    $new=@($ledger|Where-Object {$_.suite -ceq 'increment110-pending-two-pg' -and $_.result -ceq 'passed'})|Select-Object -Last 1
    if($old.Count -ne 1 -or -not $new -or $old[0].result -cne 'failed'){throw 'Original focal parents missing or history changed.'}
    foreach($parent in @($old[0],$new)){
        if(-not $parent.source_stable -or $parent.tested_scope.sha256 -cne $BackendFingerprint.sha256 -or
           $parent.tested_scope.algorithm -cne $BackendFingerprint.algorithm -or $parent.tested_scope.file_count -ne $BackendFingerprint.file_count -or
           $parent.contract_sha256 -cne $ContractSha256){throw 'Focal parent source/contract mismatch.'}
    }
    $two=@('tests.test_internal_increment.QueryBaselineTests.test_authorized_accounts_versions_facets_baselines_and_claim_comparison','tests.test_operations.OperationTests.test_crash_before_atomic_finish_recovers_once_without_duplicate_effects')
    $all=@($first.actual.labels)
    if($all.Count -ne 13 -or @($all|Select-Object -Unique).Count -ne 13 -or
       (($last.actual.passed_case_ids|Sort-Object) -join '|') -cne (($two|Sort-Object) -join '|') -or
       (($first.actual.passed_case_ids|Sort-Object) -join '|') -cne (($all|Where-Object {$_ -notin $two}|Sort-Object) -join '|') -or
       -not $last.actual.passed -or -not $last.actual.source_stable -or -not $first.actual.source_stable -or
       $first.actual.executed -ne 11 -or $last.actual.executed -ne 2){throw 'Focal individual case set incomplete.'}
    foreach($proof in @($first.actual,$last.actual)){
        foreach($file in $proof.source_before.PSObject.Properties){
            if($proof.source_after.($file.Name) -cne $file.Value -or (Get-FileHash -LiteralPath $file.Name).Hash.ToLowerInvariant() -cne $file.Value){throw 'Focal source bytes changed.'}
        }
    }
    $output=[IO.Path]::GetFullPath($last.actual.output_path)
    $allowed=[IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $RepositoryRoot) '.local-runtime/host/tmp'))+[IO.Path]::DirectorySeparatorChar
    if(-not $output.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase) -or
       (Get-FileHash -LiteralPath $output).Hash.ToLowerInvariant() -cne $last.actual.output_sha256){throw 'Pending-two actual output missing or modified.'}
    $text=Get-Content $output -Raw
    if($text -notmatch '(?m)^Ran 2 tests in ' -or $text -notmatch '(?m)^OK\s*$'){throw 'Pending-two runner did not pass exactly two tests.'}
    $cases=@(foreach($id in $all){@{case_id=$id;case_outcome='passed';run_id=$(if($id -in $two){$new.run_id}else{$old[0].run_id});parent_result_unchanged=$(if($id -in $two){'passed'}else{'failed'});evidence_kind=$(if($id -in $two){'actual durable runner output'}else{'previous retained individual outcome and stable selected source; parent remains failed'})}})
    @{kind='focal-individual-case-review-not-new-tests';case_count=13;backend_sha256=$BackendFingerprint.sha256;contract_sha256=$ContractSha256;verifier_sha256=(Get-FileHash $PSCommandPath).Hash.ToLowerInvariant();first_proof_sha256=(Get-FileHash $firstPath).Hash.ToLowerInvariant();last_proof_sha256=(Get-FileHash $lastPath).Hash.ToLowerInvariant();output_sha256=$last.actual.output_sha256;cases=$cases}
}
Export-ModuleMember -Function Assert-ProjectResolvedCaseCoverage,Assert-ProjectFocalResolvedCoverage
