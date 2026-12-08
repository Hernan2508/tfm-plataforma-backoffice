Import-Module (Join-Path $PSScriptRoot 'Project.psm1')
Import-Module (Join-Path $PSScriptRoot 'LegacyComponentEvidence.psm1')

function Get-ProjectLegacyApplicationReview {
    # Explicit review of four inherited risks, conditional on NEW UI119/SSE proofs.
    $root=Get-ProjectRoot;$current=Get-ProjectFingerprint Application
    $contract=(Get-FileHash (Join-Path $root 'contracts/access.openapi.json')).Hash.ToLowerInvariant()
    $files=@(Get-Content (Join-Path $root '.artifacts/access-request119-historical-frontend-files.json') -Raw|ConvertFrom-Json)
    if($files.Count -ne 390 -or @($files.path|Select-Object -Unique).Count -ne 390){throw 'Exact historical390 Frontend files required.'}
    $all=@($files)+@(
        @{path='contracts/access.openapi.json';sha256='a71c3306ede32385a70bb2ab5dce219a046092f355d532daa1c85cc664c678e7'},
        @{path='contracts/local-access-policy.json';sha256='bbfebb6ad24ace74c0b07d2ad53c068aee1f643ea74464c3b900d8689a569743'}
    )
    # Reproduce historical Projectv2 manifest ordering, without changing that algorithm.
    $lines=@($all|Sort-Object path|ForEach-Object {$_.path+':'+$_.sha256})
    $historicalHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($lines-join [char]10)))).ToLowerInvariant()
    if($historicalHash -cne '48c6fc0736e8a5bf1fcb5030a84ac332e4d88be326befdbf79f2055c65284a1d'){throw 'Historical FE file hashes do not reconstruct exact attested source.'}
    $allowed=@('frontend/src/app/routes/auth/routes.tsx','frontend/src/app/routes/workspace/configuration/UsersWorkspaceRoute.tsx','frontend/src/contract.d.ts','frontend/src/features/auth/AccessLayout.tsx','frontend/src/features/auth/CreateAccessPage.tsx','frontend/src/features/auth/LoginPage.tsx','frontend/src/features/auth/SessionProvider.tsx','frontend/src/features/auth/linkToken.ts','frontend/src/features/notifications/NotificationBell.tsx','frontend/src/features/notifications/notificationTarget.test.ts','frontend/src/features/notifications/notificationTarget.ts','frontend/src/ui.test.tsx','frontend/src/usersWorkspace.test.tsx')
    $changed=@();$unchanged=@()
    foreach($file in $files){
        if($file.path -cnotmatch '^frontend/[A-Za-z0-9_./-]+$' -or $file.path.Contains('..')){throw 'Historical source path escaped Frontend.'}
        $hash=(Get-FileHash (Join-Path $root $file.path)).Hash.ToLowerInvariant()
        if($hash -ceq $file.sha256){$unchanged+=@{path=$file.path;sha256=$hash}}
        else{if($file.path -notin $allowed){throw 'Unreviewed legacy Frontend component changed.'};$changed+=@{path=$file.path;before=$file.sha256;after=$hash}}
    }
    if($changed.Count -ne 13 -or (($changed.path|Sort-Object)-join '|') -cne (($allowed|Sort-Object)-join '|')){throw 'Frozen thirteen119 UI bridges differ.'}
    $backendReview=Get-ProjectLegacyComponentReview
    $ledger=@(Get-Content (Join-Path $root '.artifacts/executions.jsonl')|Where-Object {-not[string]::IsNullOrWhiteSpace($_)}|ForEach-Object {$_|ConvertFrom-Json})
    $oldRuns=@(foreach($id in @('37372a31-8262-4991-ae7b-0f9ff45820fc','04c1304a-34ff-4f79-8691-bb887c071caf','ebc00e5e-5ba5-4e60-881c-29b86e79bf7f','7d354650-f66d-4b73-90a3-1cbbf4f2d054')){
        $entry=@($ledger|Where-Object run_id -ceq $id)
        if($entry.Count -ne 1 -or $entry[0].result -cne 'passed' -or -not $entry[0].source_stable -or
           $entry[0].tested_scope.sha256 -cne '7cc4989512742b48cd526b8f4ac969b4dd2eaedbdf0b053157ecb009862cd0d5' -or
           $entry[0].contract_sha256 -cne 'a71c3306ede32385a70bb2ab5dce219a046092f355d532daa1c85cc664c678e7'){throw 'Original application risk evidence changed.'}
        @{run_id=$id;record_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($entry[0]|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant()}
    })
    $uiReview=Join-Path (Split-Path $root -Parent) '.local-runtime/host/tmp/increment110-ui-coverage/current-ui-coverage-review-2137ac7e15774015bc7bbfbf7cad1b59.json'
    if((Get-FileHash $uiReview).Hash.ToLowerInvariant() -cne '25271e7da1e037c9830ea2bcfea882a3f0d3f577f165625fdce75e2bef9ebb8e'){throw 'Original individual UI coverage review changed.'}
    $historical=Get-Content $uiReview -Raw|ConvertFrom-Json
    foreach($proof in $historical.proofs){foreach($file in $proof.output_hashes.PSObject.Properties){if((Get-FileHash $file.Name).Hash.ToLowerInvariant() -cne $file.Value){throw 'Original UI output changed.'}}}
    $coveragePath=Join-Path $root '.artifacts/access-request119-current-browser-coverage.json'
    $coverage=Get-Content $coveragePath -Raw|ConvertFrom-Json
    $expected=@('AR-B01 entrada publica 320 oscuro teclado y confirmacion explicita sin alta','AR-B02 aprobar invitar activar con correo Mailpit y sesion admin normal','AR-B03 rechazar conserva historia sin cuenta invitacion ni correo adicional','Plataforma efimera SSE real fallback changes y revocacion')
    if(@($coverage.cases).Count -ne 4 -or (($coverage.cases.title|Sort-Object)-join '|') -cne (($expected|Sort-Object)-join '|')){throw 'Exactly three NEW119 UI cases plus current SSE required.'}
    function Specs($suites){foreach($suite in $suites){foreach($spec in $suite.specs){$spec};if($suite.suites){Specs $suite.suites}}}
    $qaResults=[IO.Path]::GetFullPath((Join-Path (Get-ProjectQaContext 63356fc05c24).root 'results'))+[IO.Path]::DirectorySeparatorChar
    foreach($case in $coverage.cases){
        $parent=@($ledger|Where-Object run_id -ceq $case.run_id)
        if($parent.Count -ne 1 -or -not $parent[0].source_stable -or $parent[0].tested_scope.scope -cne 'Application' -or
           $parent[0].tested_scope.sha256 -cne $current.sha256 -or $parent[0].contract_sha256 -cne $contract){throw 'Current browser case source provenance missing.'}
        $path=[IO.Path]::GetFullPath($case.report_path)
        if(-not $path.StartsWith($qaResults,[StringComparison]::OrdinalIgnoreCase) -or (Get-FileHash $path).Hash.ToLowerInvariant() -cne $case.report_sha256){throw 'Current browser output missing or outside QA results.'}
        $report=Get-Content $path -Raw|ConvertFrom-Json
        $spec=@(Specs $report.suites|Where-Object title -ceq $case.title)
        if($spec.Count -ne 1){throw 'Current browser case absent/ambiguous.'}
        $test=@($spec[0].tests|Where-Object projectName -ceq desktop)
        if($test.Count -ne 1 -or $test[0].expectedStatus -cne 'passed' -or @($test[0].results).Count -ne 1 -or
           $test[0].results[0].status -cne 'passed' -or $test[0].results[0].retry -ne 0){throw 'Current browser case not an actual unskipped first-attempt pass.'}
    }
    [ordered]@{kind='legacy-application-components-plus-current119-browser-review-not-new-tests';application_sha256=$current.sha256;contract_sha256=$contract;
        verifier_sha256=(Get-FileHash $PSCommandPath).Hash.ToLowerInvariant();historical_frontend_sha256=$historicalHash;unchanged=$unchanged;changed_bridges=$changed;
        backend_component_report_sha256=$backendReview.component_report_sha256;historical_runs=$oldRuns;current_browser_coverage_sha256=(Get-FileHash $coveragePath).Hash.ToLowerInvariant();current_browser_cases=$coverage.cases;new_tests_executed=$false}
}
Export-ModuleMember -Function Get-ProjectLegacyApplicationReview
