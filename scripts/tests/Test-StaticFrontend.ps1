$ErrorActionPreference='Stop'
$repo=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Import-Module (Join-Path $repo scripts/Project.psm1) -Force
Import-Module (Join-Path $repo scripts/StaticFrontend.psm1) -Force
$checks=0
function Reject-Static([scriptblock]$Check){$failed=$false;try{& $Check|Out-Null}catch{$failed=$true};if(-not $failed){throw 'Expected static guard rejection'};$script:checks++}
function Copy-Static($Value){$Value|ConvertTo-Json -Depth 20|ConvertFrom-Json}
$fp=@{scope='Frontend';algorithm='sha256-paths-ordinal-v2';file_count=2;sha256=('a'*64)}
$image='sha256:'+('b'*64);$contract='c'*64
$parent=[ordered]@{run_id='fixture-not-real-build';result='passed';runner_exit_code=0;source_stable=$true;command_ids=@('frontend-build');tested_scope=$fp;contract_sha256=$contract;started_at_utc='2026-10-22T10:00:00Z';finished_at_utc='2026-10-22T10:01:00Z'}
$engine=[ordered]@{Ref='fixture';Status='completed';Target='runtime';Dockerfile='frontend/Dockerfile';StartedAt='2026-10-22T10:00:01Z';CompletedAt='2026-10-22T10:00:59Z';Labels=@(@{Name='io.tfm.source-fingerprint';Value=$fp.sha256});BuildArgs=@(@{Name='INC001_SOURCE_FINGERPRINT';Value=$fp.sha256});Attachments=@(@{Digest=$image;Type='application/vnd.oci.image.index.v1+json'})}
$path=Join-Path $repo ('.artifacts/frontend-static-build-record-'+[guid]::NewGuid().ToString('N')+'.json')
$engine|ConvertTo-Json -Depth 15|Set-Content $path
$p=@{kind='compiled-dist-runtime-verification-not-runtime-typescript';image=$image;source_sha256=$fp.sha256;contract_sha256=$contract;verifier_sha256=(Get-FileHash (Join-Path $repo scripts/StaticFrontend.psm1)).Hash.ToLowerInvariant();manifest_sha256=('d'*64);matched_files=2;runtime_has_node=$false;runtime_has_npm=$false;runtime_nonroot=$true;build_command='npm run build';build_run_id=$parent.run_id;build_binding_kind='actual-BuildKit-output-generated-during-parent-build-downloaded-later';build_engine_record_path=$path;build_engine_record_sha256=(Get-FileHash $path).Hash.ToLowerInvariant();build_engine_record_ref='fixture';build_record_sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($parent|ConvertTo-Json -Depth 30 -Compress)))).ToLowerInvariant()}
$null=Assert-ProjectStaticFrontendProof -Proof $p -Evidence @($parent) -FrontendFingerprint $fp -ContractSha256 $contract -Image $image;$checks++
foreach($field in @('image','source_sha256','build_record_sha256','build_engine_record_sha256','verifier_sha256')){
 $bad=Copy-Static $p;$bad.$field='e'*64
 Reject-Static {Assert-ProjectStaticFrontendProof -Proof $bad -Evidence @($parent) -FrontendFingerprint $fp -ContractSha256 $contract -Image $image}
}
$bad=Copy-Static $p;$bad.runtime_has_node=$true
Reject-Static {Assert-ProjectStaticFrontendProof -Proof $bad -Evidence @($parent) -FrontendFingerprint $fp -ContractSha256 $contract -Image $image}
$badParent=Copy-Static $parent;$badParent.finished_at_utc='2026-10-22T10:00:30Z'
Reject-Static {Assert-ProjectStaticFrontendProof -Proof $p -Evidence @($badParent) -FrontendFingerprint $fp -ContractSha256 $contract -Image $image}
$m=@{version=1;kind='compiled-dist-in-builder-not-runtime-source-copy';frontend_source_sha256=$fp.sha256;build_command='npm run build';files=@(@{path='index.html';sha256=('1'*64)},@{path='assets/app.js';sha256=('2'*64)})}
$hashes=@{'index.html'=('1'*64);'assets/app.js'=('2'*64)}
$null=Assert-ProjectStaticDistInventory -Manifest $m -RuntimeHashes $hashes -SourceSha256 $fp.sha256;$checks++
$badHashes=$hashes.Clone();$badHashes['assets/app.js']='3'*64
Reject-Static {Assert-ProjectStaticDistInventory -Manifest $m -RuntimeHashes $badHashes -SourceSha256 $fp.sha256}
Reject-Static {Assert-ProjectStaticDistInventory -Manifest $m -RuntimeHashes $hashes -SourceSha256 ('9'*64)}
$badHashes=$hashes.Clone();$badHashes['unexpected.js']='4'*64
Reject-Static {Assert-ProjectStaticDistInventory -Manifest $m -RuntimeHashes $badHashes -SourceSha256 $fp.sha256}
@{status='passed';checks=$checks;kind='pure-fixture-source-build-engine-digest-dist-guards';docker_calls=0;builds=0;actual_ledger_entries_created=0}|ConvertTo-Json
