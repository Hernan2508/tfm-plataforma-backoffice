[CmdletBinding()]
param([switch]$Execute,[switch]$PendingTwo)
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $PSScriptRoot 'Project.psm1') -Force
$null=Set-ProjectHostEnvironment
if(-not $Execute){Write-Output 'Prepared approved13 selection only. No PostgreSQL executed. Use -Execute only after Root opens the released QA window.';return}
Import-Module (Join-Path $PSScriptRoot 'Evidence.psm1') -Force
$task=Join-Path $env:TEMP ('increment110-focal-'+[guid]::NewGuid().ToString('N'))
$null=[IO.Directory]::CreateDirectory($task)
$proof=Join-Path $task 'actual-selection.json'
$shim=Join-Path $task 'increment110_selected.py'
$selectLine=if($PendingTwo){'import increment_focal_collection as c; c.LABELS=[c.LABELS[6],c.LABELS[8]]; load_tests=c.load_tests'}else{'from increment_focal_collection import load_tests'}
[IO.File]::WriteAllText($shim,$selectLine+[char]10,[Text.UTF8Encoding]::new($false))
$selectedCount=if($PendingTwo){2}else{13}
$suite=if($PendingTwo){'increment110-pending-two-pg'}else{'increment110-focal-pg'}
$commandIds=if($PendingTwo){@('focal-query-baseline','focal-crash-recovery')}else{@('pg-increment-internals','pg-platform-concurrency','csv-unicode-boundary','pagination-boundary','sse-http-boundary')}
$savedPath=$env:PYTHONPATH;$savedProof=$env:INC001_INCREMENT_PROOF_PATH
try{
    $env:PYTHONPATH=$task+[IO.Path]::PathSeparator+$PSScriptRoot+$(if($savedPath){[IO.Path]::PathSeparator+$savedPath}else{''})
    $env:INC001_INCREMENT_PROOF_PATH=$proof
    $shimHash=(Get-FileHash $shim).Hash.ToLowerInvariant()
    $selectionCode='import json,increment_focal_collection as c; print(json.dumps({"labels":c.LABELS,"sources":c.source_hashes()},sort_keys=True))'
    if($PendingTwo){$selectionCode=$selectionCode.Replace('; print(', '; c.LABELS=[c.LABELS[6],c.LABELS[8]]; print(')}
    $selectionBefore=(& (Join-Path $repo 'backend/.venv/Scripts/python.exe') -c $selectionCode)|ConvertFrom-Json
    if($LASTEXITCODE -ne 0 -or @($selectionBefore.labels).Count -ne $selectedCount){throw 'Invalid selector preflight'}
    Invoke-EvidencedCheck -Suite $suite -Scope Backend -Environment acceptance -ExecutionTarget host -CommandIds $commandIds -Check {
        & (Join-Path $PSHOME 'pwsh.exe') -NoProfile -File (Join-Path $repo 'tests/integration/run-postgres.ps1') -TestLabel increment110_selected *> (Join-Path $task 'runner-output.txt')
        if($LASTEXITCODE -ne 0){throw 'Actual selected PG tests failed'}
        $lines=@(Get-Content -LiteralPath (Join-Path $task 'runner-output.txt'))
        $selectionAfter=(& (Join-Path $repo 'backend/.venv/Scripts/python.exe') -c $selectionCode)|ConvertFrom-Json
        if($LASTEXITCODE -ne 0){throw 'Selector postflight failed'}
        $text=($lines|ForEach-Object {$_.ToString()}) -join [char]10
        $pending=$null
        $outcomes=@(foreach($line in $lines){
            $value=$line.ToString()
            if($value -match '^test_\w+ \((?<id>[A-Za-z0-9_.]+)\) \.\.\. (?<tail>.*)$'){
                $pending=$Matches.id
                if($Matches.tail -ceq 'ok'){$pending;$pending=$null}
            }elseif($value -ceq 'ok' -and $pending){$pending;$pending=$null}
            elseif($value -match '^(FAIL|ERROR|skipped|[-]{5})'){$pending=$null}
        })
        $expected=@($selectionBefore.labels|Sort-Object);$observed=@($outcomes|Sort-Object)
        $sourceStable=($selectionBefore|ConvertTo-Json -Depth 8 -Compress) -ceq ($selectionAfter|ConvertTo-Json -Depth 8 -Compress)
        $passed=$sourceStable -and $text -match ('(?m)^Ran '+$selectedCount+' tests in ') -and $text -match '(?m)^OK\s*$' -and
          ($expected -join '|') -ceq ($observed -join '|') -and (Get-FileHash $shim).Hash.ToLowerInvariant() -ceq $shimHash
        @{labels=$selectionBefore.labels;selected=$selectedCount;executed=$outcomes.Count;passed=$passed;source_stable=$sourceStable;source_before=$selectionBefore.sources;source_after=$selectionAfter.sources;passed_case_ids=$outcomes;output_path=(Join-Path $task 'runner-output.txt');output_sha256=(Get-FileHash (Join-Path $task 'runner-output.txt')).Hash.ToLowerInvariant();runner='existing run-postgres.ps1 / run_django.py / DiscoverRunner'}|ConvertTo-Json -Depth 10|Set-Content $proof
        if(-not $passed){throw 'Actual collection count/source proof failed'}
    }
}finally{
    if(Test-Path -LiteralPath $proof){
        $artifact=@{selector_shim_sha256=$shimHash;temporary_selection=$task;actual=(Get-Content $proof -Raw|ConvertFrom-Json)}
        $artifactName=if($PendingTwo){'.artifacts/increment110-pending-two-actual.json'}else{'.artifacts/increment110-focal-pg-actual.json'}
        $artifact|ConvertTo-Json -Depth 12|Set-Content (Join-Path $repo $artifactName)
    }
    $env:PYTHONPATH=$savedPath;$env:INC001_INCREMENT_PROOF_PATH=$savedProof
}
