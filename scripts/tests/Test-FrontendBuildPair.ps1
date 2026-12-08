$ErrorActionPreference='Stop'
Import-Module (Join-Path (Split-Path -Parent $PSScriptRoot) 'Project.psm1') -Force
$hash='a'*64;$digest='sha256:'+('b'*64)
$state=@{contract_sha256=$hash;frontend_source_file_count=389;fingerprints=@{Frontend=@{scope='Frontend';algorithm='sha256-paths-ordinal-v2';sha256=$hash;file_count=391}}}
$base=@{tested_scope=$state.fingerprints.Frontend;result='passed';runner_exit_code=0;source_stable=$true;contract_sha256=$hash;environment='acceptance'}
$build=$base|ConvertTo-Json -Depth 10|ConvertFrom-Json
$build|Add-Member run_id 'actual-build';$build|Add-Member command_ids @('frontend-build')
$inventory=$base|ConvertTo-Json -Depth 10|ConvertFrom-Json
$inventory|Add-Member run_id 'actual-inventory';$inventory|Add-Member command_ids @('source-image-compare');$inventory|Add-Member verified_images ([pscustomobject]@{frontend=$digest})
$binding=$base|ConvertTo-Json -Depth 10|ConvertFrom-Json
$binding|Add-Member run_id 'actual-binding';$binding|Add-Member suite 'frontend-build-artifact-binding'
$binding|Add-Member command_ids @('source-image-compare','frontend-build-artifact-binding');$binding|Add-Member verified_images ([pscustomobject]@{frontend=$digest})
$recordHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($build|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant()
$binding|Add-Member frontend_build_provenance ([pscustomobject]@{build_run_id=$build.run_id;image=$digest;artifact_sha256=$hash;build_record_sha256=$recordHash;inventory_files=389})
$requirement=@{risk='frontend-image';scope='Frontend';environment='acceptance';command_ids=@('frontend-build','source-image-compare');run_id=$inventory.run_id;build_run_id=$build.run_id;binding_run_id=$binding.run_id}
$proofs=@($build,$inventory,$binding)
$actual=Assert-ProjectFrontendBuildPair -Requirement $requirement -State $state -Evidence $proofs -ExpectedImage $digest
if($actual -cne $digest){throw 'Valid actual frontend pair rejected'}
$checks=1
foreach($case in @('different-image','different-source','wrong-contract','failed-build','missing-build','missing-inventory','missing-binding','unstable','old-file-count','incomplete-inventory','changed-build-record','binding-other-build','missing-build-command','ambiguous-proof')){
    $records=@($proofs|ConvertTo-Json -Depth 20|ConvertFrom-Json)
    switch($case){
        different-image {$records[1].verified_images.frontend='sha256:'+('c'*64)}
        different-source {$records[0].tested_scope.sha256='c'*64}
        wrong-contract {$records[2].contract_sha256='c'*64}
        failed-build {$records[0].result='failed'}
        missing-build {$records=@($records[1],$records[2])}
        missing-inventory {$records=@($records[0],$records[2])}
        missing-binding {$records=@($records[0],$records[1])}
        unstable {$records[0].source_stable=$false}
        old-file-count {$records[1].tested_scope.file_count=390}
        incomplete-inventory {$records[2].frontend_build_provenance.inventory_files=388}
        changed-build-record {$records[0]|Add-Member suite 'changed-after-execution'}
        binding-other-build {$records[2].frontend_build_provenance.build_run_id='other'}
        missing-build-command {$records[0].command_ids=@()}
        ambiguous-proof {$records+=@($records[1])}
    }
    $rejected=$false
    try {Assert-ProjectFrontendBuildPair -Requirement $requirement -State $state -Evidence $records -ExpectedImage $digest|Out-Null}catch{$rejected=$true}
    if(-not $rejected){throw "Frontend pair accepted invalid case: $case"}
    $checks++
}
[pscustomobject]@{checks=$checks;status='passed';pure=$true;builds_executed=0}|ConvertTo-Json
