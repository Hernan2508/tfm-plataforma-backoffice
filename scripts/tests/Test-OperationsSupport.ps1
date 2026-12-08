$ErrorActionPreference='Stop'
Import-Module (Join-Path (Split-Path -Parent $PSScriptRoot) 'Project.psm1') -Force
$checks=0
$global:OperationsTestDockerCalls=0
function global:docker {$global:OperationsTestDockerCalls++;throw 'Docker forbidden in dry-run tests'}
function MustReject([scriptblock]$Check) {
    $rejected=$false
    try {& $Check | Out-Null} catch {$rejected=$true}
    if(-not $rejected){throw 'Expected rejection did not occur'}
    $script:checks++
}
$hash='a'*64;$digest='sha256:'+('b'*64)

$state=@{contract_sha256=$hash;fingerprints=@{Frontend=@{scope='Frontend';algorithm='sha256-paths-ordinal-v2';sha256=$hash;file_count=3}}}
$qualityCommands=@('prettier-check','eslint-check','feature-boundaries','typescript-check','frontend-tests','frontend-build')
$manifest=@{version=1;contract_sha256=$hash;requirements=@(
    @{risk='frontend-quality';run_id='quality-run';scope='Frontend';environment='acceptance';command_ids=$qualityCommands},
    @{risk='frontend-image';run_id='image-run';scope='Frontend';environment='acceptance';command_ids=@('source-image-compare')}
);images=[pscustomobject]@{frontend=$digest}}
$entry=[pscustomobject]@{run_id='image-run';tested_scope=[pscustomobject]$state.fingerprints.Frontend;result='passed';environment='acceptance';runner_exit_code=0;source_stable=$true;contract_sha256=$hash;command_ids=@('source-image-compare');verified_images=[pscustomobject]@{frontend=$digest}}
$quality=$entry|ConvertTo-Json -Depth 10|ConvertFrom-Json
$quality.run_id='quality-run';$quality.command_ids=$qualityCommands;$quality.verified_images=$null
$r=Assert-ProjectEvidenceGate -Manifest $manifest -State $state -Evidence @($entry,$quality) -SelectedServices frontend
if($r.status -ne 'passed'){throw 'Valid FE-only evidence failed'};$checks++
foreach($case in @('failed','stale-source','stale-contract','missing-command','unverified-image','observed-only','ambiguous','no-risk','null-risk','wrong-environment','wrong-algorithm','arbitrary-risk','weakened-catalog','missing-quality','extra-image')) {
    $m=$manifest|ConvertTo-Json -Depth 10|ConvertFrom-Json
    $e=$entry|ConvertTo-Json -Depth 10|ConvertFrom-Json
    $entries=@($e,$quality)
    switch($case){
        failed {$e.result='failed'}
        stale-source {$e.tested_scope.sha256='c'*64}
        stale-contract {$e.contract_sha256='c'*64}
        missing-command {$e.command_ids=@('other')}
        unverified-image {$e.verified_images.frontend='sha256:'+('c'*64)}
        observed-only {$e.verified_images=$null;$e|Add-Member observed_service_images ([pscustomobject]@{frontend=$digest})}
        ambiguous {$entries=@($e,$e,$quality)}
        no-risk {$m.requirements=@()}
        null-risk {$m.requirements=$null}
        wrong-environment {$e.environment='development'}
        wrong-algorithm {$e.tested_scope.algorithm='historical-other'}
        arbitrary-risk {$m.requirements[0].risk='arbitrary-risk'}
        weakened-catalog {$m.requirements[0].command_ids=@('prettier-check')}
        missing-quality {$m.requirements=@($m.requirements[1])}
        extra-image {$m.images|Add-Member backend $digest}
    }
    MustReject {Assert-ProjectEvidenceGate -Manifest $m -State $state -Evidence $entries -SelectedServices frontend}
}
$r=Assert-ProjectEvidenceGate -Manifest $manifest -State $state -Evidence @($entry,$quality) -Phase build -SelectedServices frontend
if($r.phase -ne 'build'){throw 'Build gate failed'};$checks++
# An arbitrary single requirement can never authorize Backend; new domain gates
# deliberately remain blocked until the owner's actual runner IDs are known.
MustReject {Assert-ProjectEvidenceGate -Manifest $manifest -State $state -Evidence @($entry,$quality) -SelectedServices backend}
$catalog=Get-ProjectReleaseCatalog
foreach($risk in @('additive-migrations','authorization-isolation','concurrency-delivery')){
 if(-not $catalog[$risk].blocked){throw 'Unmapped Backend domain gate must fail closed'};$checks++
}
foreach($private in @($false,$true)){
 $services=@(Get-ProjectPromotionServices -Component frontend -PrivateAccess:$private)
 $want=if($private){'frontend-private'}else{'frontend'}
 if($services.Count -ne 1 -or $services[0].service -ne $want -or $services[0].image -ne 'frontend'){throw 'FE-only selection included a dependency'};$checks++
}

$backendManifest=$manifest|ConvertTo-Json -Depth 10|ConvertFrom-Json
$backendManifest.requirements=@(foreach($risk in @('backend-quality','contract-schema','contract-compatibility','additive-migrations','authorization-isolation','concurrency-delivery','backend-image')){
    @{risk=$risk;scope=$catalog[$risk].scope;run_id='pending';environment='acceptance';command_ids=@($catalog[$risk].commands)}
})
$backendManifest.images=[pscustomobject]@{backend=$digest}
MustReject {Assert-ProjectEvidenceGate -Manifest $backendManifest -State $state -Evidence @($entry,$quality) -SelectedServices backend}
$services=@(Get-ProjectPromotionServices -Component backend)
if($services.Count -ne 1 -or $services[0].service -ne 'backend'){throw 'BE-only selection included a worker'};$checks++
MustReject {Get-ProjectPromotionServices -Component mail-worker -PrivateAccess}
$root=Split-Path -Parent (Get-ProjectRoot)
$fixture=Join-Path $root ('.local-runtime/backups/operations-support-synthetic-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path (Join-Path $fixture private)
[IO.File]::WriteAllText((Join-Path $fixture 'synthetic.dump'),'SYNTHETIC ONLY - NOT A REAL PG DUMP')
[IO.File]::WriteAllText((Join-Path $fixture 'coherence.txt'),'synthetic writers paused')
[IO.File]::WriteAllText((Join-Path $fixture 'baseline.json'),'{"tables":{}}')
[IO.File]::WriteAllText((Join-Path $fixture 'private/fixture.txt'),'synthetic private fixture')
$restore=@{version=1;coherence='writers-paused';coherence_evidence=(Join-Path $fixture 'coherence.txt');dump=(Join-Path $fixture 'synthetic.dump');dump_sha256=(Get-FileHash (Join-Path $fixture 'synthetic.dump')).Hash.ToLowerInvariant();database_baseline=(Join-Path $fixture 'baseline.json');database_baseline_sha256=(Get-FileHash (Join-Path $fixture 'baseline.json')).Hash.ToLowerInvariant();private_root=(Join-Path $fixture 'private');private_files=@(@{path='fixture.txt';sha256=(Get-FileHash (Join-Path $fixture 'private/fixture.txt')).Hash.ToLowerInvariant()});backend_image=$digest;postgres_image=('postgres:17-test@sha256:'+('c'*64))}
$path=Join-Path $fixture manifest.json
function WriteManifest {param($Value);$Value|ConvertTo-Json -Depth 10|Set-Content -LiteralPath $path}
WriteManifest $restore
$plan=New-ProjectRestorePlan -ManifestPath $path
if($plan.execution_enabled -or $plan.ports.Count -or $plan.workers.Count -or $plan.smtp_enabled -or $plan.gmail_secret_mount -or -not $plan.network_internal){throw 'Restore isolation failed'};$checks++
foreach($case in @('traversal','missing-file','bad-hash','missing-baseline','incomplete-inventory','unconfirmed-coherence')){
    $m=$restore|ConvertTo-Json -Depth 10|ConvertFrom-Json
    switch($case){
        traversal {$m.private_files[0].path='../synthetic.dump'}
        missing-file {$m.private_files[0].path='absent.txt'}
        bad-hash {$m.dump_sha256='d'*64}
        missing-baseline {$m.database_baseline=(Join-Path $fixture absent.json)}
        incomplete-inventory {$m.private_files=@()}
        unconfirmed-coherence {$m.coherence='unknown'}
    }
    WriteManifest $m
    MustReject {New-ProjectRestorePlan -ManifestPath $path}
}
WriteManifest $restore
# Public CLI dry-run must not invoke any container or restore process.
$cli=& (Join-Path (Split-Path -Parent $PSScriptRoot) 'app.ps1') restore-plan -RestoreManifestPath $path
if(($cli|ConvertFrom-Json).mode -ne 'plan-only'){throw 'CLI dry-run failed'};$checks++
MustReject {& (Join-Path (Split-Path -Parent $PSScriptRoot) 'app.ps1') up -SkipBuild}
MustReject {& (Join-Path (Split-Path -Parent $PSScriptRoot) 'app.ps1') private-up}
$yamlCheck=@'
const fs=require('fs'),assert=require('assert'),yaml=require('./frontend/node_modules/js-yaml');try{const tags=['!override','!reset'].flatMap(tag=>['sequence','mapping','scalar'].map(kind=>new yaml.Type(tag,{kind,construct:x=>x})));const j=yaml.load(fs.readFileSync('compose.yaml','utf8'),{schema:yaml.DEFAULT_SCHEMA.extend(tags)});const r=j.services.redis,c=j.services['redis-cache'];assert(r.command.includes('noeviction'));assert(r.command.some(x=>x.includes('REDIS_LIMITS_MAXMEMORY')));assert.deepStrictEqual(c.profiles,['cache']);assert(c.command.includes('allkeys-lru'));assert.deepStrictEqual(c.networks,['local']);assert(!c.ports&&!c.volumes);assert.deepStrictEqual(c.tmpfs,['/data']);assert(!j.services.backend.depends_on['redis-cache']);}catch(e){process.stderr.write('Offline compose verification failed\n');process.exit(1)}
'@
Push-Location (Get-ProjectRoot)
try {node -e $yamlCheck;if($LASTEXITCODE -ne 0){throw 'Offline Compose check failed'};$checks++} finally {Pop-Location}
if($global:OperationsTestDockerCalls -ne 0){throw 'Dry-run attempted Docker'}
Remove-Item Function:/docker
[pscustomobject]@{checks=$checks;result='passed';docker_executed=$false;restore_executed=$false;synthetic_fixture=$fixture}|ConvertTo-Json
