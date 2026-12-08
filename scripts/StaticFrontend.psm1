Import-Module (Join-Path $PSScriptRoot 'Project.psm1')

function Convert-StaticBuildTime($Value){
    if($Value -is [DateTimeOffset]){return $Value}
    if($Value -is [DateTime]){return [DateTimeOffset]::new($Value)}
    [DateTimeOffset]::Parse([string]$Value,[Globalization.CultureInfo]::InvariantCulture)
}

function Assert-ProjectStaticDistInventory {
    param($Manifest,[hashtable]$RuntimeHashes,[string]$SourceSha256)
    if($Manifest.version -ne 1 -or $Manifest.kind -cne 'compiled-dist-in-builder-not-runtime-source-copy' -or
       $Manifest.frontend_source_sha256 -cne $SourceSha256 -or $Manifest.build_command -cne 'npm run build' -or
       @($Manifest.files).Count -lt 1 -or @($Manifest.files.path|Select-Object -Unique).Count -ne @($Manifest.files).Count -or
       @($Manifest.files|Where-Object path -ceq 'index.html').Count -ne 1 -or $RuntimeHashes.Count -ne @($Manifest.files).Count){throw 'Static manifest/source/runtime file set differs.'}
    foreach($file in $Manifest.files){if($file.path -match '(^/|(^|/)\.\.(/|$)|[\r\n])' -or $RuntimeHashes[$file.path] -cne $file.sha256){throw 'Runtime dist differs from actual builder manifest.'}}
    $true
}

function Assert-ProjectStaticFrontendProof {
    param($Proof,[object[]]$Evidence,$FrontendFingerprint,[string]$ContractSha256,[string]$Image)
    $parents=@($Evidence|Where-Object run_id -ceq $Proof.build_run_id)
    if($parents.Count -ne 1){throw 'Static frontend requires one actual build record.'}
    $build=$parents[0]
    $owned=(Join-Path (Get-ProjectRoot) '.artifacts')+[IO.Path]::DirectorySeparatorChar
    $enginePath=[IO.Path]::GetFullPath([string]$Proof.build_engine_record_path)
    if(-not $enginePath.StartsWith($owned,[StringComparison]::OrdinalIgnoreCase) -or
       (Split-Path $enginePath -Leaf) -cnotmatch '^frontend-static-build-record-[a-f0-9]{32}\.json$' -or
       (Get-FileHash $enginePath).Hash.ToLowerInvariant() -cne $Proof.build_engine_record_sha256){throw 'Original engine build-output record missing/changed.'}
    $engine=Get-Content $enginePath -Raw|ConvertFrom-Json
    $started=Convert-StaticBuildTime $engine.StartedAt;$finished=Convert-StaticBuildTime $engine.CompletedAt
    $parentStart=Convert-StaticBuildTime $build.started_at_utc;$parentEnd=Convert-StaticBuildTime $build.finished_at_utc
    $outputs=@($engine.Attachments|Where-Object {$_.Digest -ceq $Image -and $_.Type -ceq 'application/vnd.oci.image.index.v1+json'})
    $labels=@($engine.Labels|Where-Object Name -ceq 'io.tfm.source-fingerprint')
    $buildArguments=@($engine.BuildArgs|Where-Object Name -ceq 'INC001_SOURCE_FINGERPRINT')
    if($Proof.build_binding_kind -cne 'actual-BuildKit-output-generated-during-parent-build-downloaded-later' -or
       $engine.Ref -cne $Proof.build_engine_record_ref -or $engine.Status -cne 'completed' -or $engine.Target -cne 'runtime' -or
       $engine.Dockerfile.Replace([char]92,[char]47) -cne 'frontend/Dockerfile' -or
       $started -lt $parentStart -or $finished -gt $parentEnd -or $finished -lt $started -or $outputs.Count -ne 1 -or
       $labels.Count -ne 1 -or $labels[0].Value -cne $FrontendFingerprint.sha256 -or $buildArguments.Count -ne 1 -or $buildArguments[0].Value -cne $FrontendFingerprint.sha256){
        throw 'Image is not the exact digest emitted by the actual current-source parent build.'
    }
    $recordHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($build|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant()
    if($Proof.kind -cne 'compiled-dist-runtime-verification-not-runtime-typescript' -or $Proof.image -cne $Image -or
       $Proof.source_sha256 -cne $FrontendFingerprint.sha256 -or $Proof.contract_sha256 -cne $ContractSha256 -or
       $Proof.verifier_sha256 -cne (Get-FileHash $PSCommandPath).Hash.ToLowerInvariant() -or
       $Proof.manifest_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $Proof.matched_files -lt 1 -or
       $Proof.runtime_has_node -ne $false -or $Proof.runtime_has_npm -ne $false -or -not $Proof.runtime_nonroot -or
       $Proof.build_command -cne 'npm run build' -or $Proof.build_record_sha256 -cne $recordHash -or
       $build.result -cne 'passed' -or $build.runner_exit_code -ne 0 -or -not $build.source_stable -or
       'frontend-build' -notin $build.command_ids -or $build.tested_scope.scope -cne 'Frontend' -or
       $build.tested_scope.sha256 -cne $FrontendFingerprint.sha256 -or $build.tested_scope.algorithm -cne $FrontendFingerprint.algorithm -or
       $build.tested_scope.file_count -ne $FrontendFingerprint.file_count -or $build.contract_sha256 -cne $ContractSha256){throw 'Static frontend source/build/dist proof missing, stale or inconsistent.'}
    $true
}

function New-ProjectStaticFrontendProof {
    param([ValidatePattern('^sha256:[a-f0-9]{64}$')][string]$Image,[string]$BuildRunId,[string]$OutputPath)
    $root=Get-ProjectRoot;$fingerprint=Get-ProjectFingerprint Frontend
    $contract=(Get-FileHash (Join-Path $root 'contracts/access.openapi.json')).Hash.ToLowerInvariant()
    $out=[IO.Path]::GetFullPath($OutputPath)
    if((Split-Path $out -Parent) -cne (Join-Path $root '.artifacts') -or (Split-Path $out -Leaf) -cnotmatch '^frontend-static-image-[a-f0-9]{32}\.json$' -or (Test-Path $out)){throw 'New owned static proof required.'}
    $ledger=@(Get-Content (Join-Path $root '.artifacts/executions.jsonl')|Where-Object {-not[string]::IsNullOrWhiteSpace($_)}|ForEach-Object {$_|ConvertFrom-Json})
    $build=@($ledger|Where-Object run_id -ceq $BuildRunId)
    if($build.Count -ne 1 -or $build[0].result -cne 'passed' -or -not $build[0].source_stable -or
       $build[0].tested_scope.scope -cne 'Frontend' -or $build[0].tested_scope.sha256 -cne $fingerprint.sha256 -or
       'frontend-build' -notin $build[0].command_ids){throw 'Actual current Frontend build required before runtime inspection.'}
    $history=@(& docker buildx history ls --format '{{json .}}')
    if($LASTEXITCODE -ne 0){throw 'Actual build-output history unavailable; never infer a candidate digest.'}
    $parentStart=Convert-StaticBuildTime $build[0].started_at_utc;$parentEnd=Convert-StaticBuildTime $build[0].finished_at_utc
    $candidates=@($history|ForEach-Object {$_|ConvertFrom-Json}|Where-Object {
        $_.name -ceq 'frontend (runtime)' -and $_.status -ceq 'Completed' -and
        (Convert-StaticBuildTime $_.created_at) -ge $parentStart -and (Convert-StaticBuildTime $_.completed_at) -le $parentEnd
    })
    if($candidates.Count -ne 1){throw 'Unique actual frontend build history in parent interval required.'}
    $ref=($candidates[0].ref -split '/')[-1]
    $engineLines=@(& docker buildx history inspect $ref --format json)
    if($LASTEXITCODE -ne 0){throw 'Exact original build-output record unavailable.'}
    $enginePath=Join-Path $root ('.artifacts/frontend-static-build-record-'+[guid]::NewGuid().ToString('N')+'.json')
    [IO.File]::WriteAllText($enginePath,($engineLines-join "`n"),[Text.UTF8Encoding]::new($false))
    $base=@('run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--entrypoint','sh',$Image,'-ec')
    $manifestLines=@(& docker @base 'test "$(id -u)" -ne 0; ! command -v node >/dev/null; ! command -v npm >/dev/null; test ! -d /app/src; test ! -d /app/node_modules; cat /opt/tfm-build/dist-manifest.json')
    if($LASTEXITCODE -ne 0){throw 'Static runtime manifest/nonroot/no-Node check failed.'}
    $raw=($manifestLines -join "`n")+"`n";$manifest=$raw|ConvertFrom-Json
    if($manifest.version -ne 1 -or $manifest.kind -cne 'compiled-dist-in-builder-not-runtime-source-copy' -or
       $manifest.frontend_source_sha256 -cne $fingerprint.sha256 -or $manifest.build_command -cne 'npm run build' -or
       @($manifest.files).Count -lt 1 -or @($manifest.files.path|Select-Object -Unique).Count -ne @($manifest.files).Count -or
       @($manifest.files|Where-Object path -ceq 'index.html').Count -ne 1){throw 'Builder manifest source/command/artifacts differ.'}
    $actual=@(& docker @base 'test -z "$(find /opt/tfm-public -type l -print -quit)"; find /opt/tfm-public -type f -exec sha256sum {} \;')
    if($LASTEXITCODE -ne 0){throw 'Runtime compiled file hash inventory failed.'}
    $hashes=@{}
    foreach($line in $actual){if($line -cnotmatch '^([a-f0-9]{64})  /opt/tfm-public/(.+)$' -or $hashes.ContainsKey($Matches[2])){throw 'Unexpected/duplicate runtime file.'};$hashes[$Matches[2]]=$Matches[1]}
    $null=Assert-ProjectStaticDistInventory -Manifest $manifest -RuntimeHashes $hashes -SourceSha256 $fingerprint.sha256
    $proof=[ordered]@{kind='compiled-dist-runtime-verification-not-runtime-typescript';image=$Image;source_sha256=$fingerprint.sha256;contract_sha256=$contract;
        build_binding_kind='actual-BuildKit-output-generated-during-parent-build-downloaded-later';build_engine_record_path=$enginePath;
        build_engine_record_sha256=(Get-FileHash $enginePath).Hash.ToLowerInvariant();build_engine_record_ref=$ref;
        verifier_sha256=(Get-FileHash $PSCommandPath).Hash.ToLowerInvariant();build_run_id=$BuildRunId;
        build_record_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($build[0]|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant();
        manifest_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($raw))).ToLowerInvariant();
        matched_files=$hashes.Count;runtime_has_node=$false;runtime_has_npm=$false;runtime_nonroot=$true;build_command='npm run build';network='none'}
    $null=Assert-ProjectStaticFrontendProof -Proof $proof -Evidence $ledger -FrontendFingerprint $fingerprint -ContractSha256 $contract -Image $Image
    $proof|ConvertTo-Json -Depth 12|Set-Content $out
    $proof
}
Export-ModuleMember -Function Assert-ProjectStaticFrontendProof,Assert-ProjectStaticDistInventory,New-ProjectStaticFrontendProof
