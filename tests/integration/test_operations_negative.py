"""Offline negatives for existing gate/restore functions and deployment decisions.

No Docker invocation or restore is allowed. These are unittest cases, not a
replacement runner. Prepare now; run only after the operations contract freezes.
The mandatory catalog and FE-only selection remain strict regression checks;
the current implementation is inspected before execution.
"""

import copy
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
POWERSHELL = shutil.which("pwsh") or shutil.which("powershell")

PS_PROGRAM = r"""
$ErrorActionPreference = 'Stop'
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
$script:dockerCalls = 0
function global:docker { $script:dockerCalls++; throw 'Docker forbidden in offline QA' }
Import-Module (Join-Path $payload.repo 'scripts/Project.psm1') -Force
if ($payload.action -eq 'frontend-trace') {
    # Execute only the selected promotion body, never the app entrypoint or ledger.
    # The Docker name resolves only to this in-process argument recorder.
    $script:composeCalls = [Collections.Generic.List[object]]::new()
    function global:docker { $script:composeCalls.Add([string[]]$args); $global:LASTEXITCODE = 0 }
    function Get-DemoGmailStartupOrigin { if ($payload.gmail) { 'https://qa.tailqa.ts.net' } else { $null } }
    function Get-ProjectComposeArguments { @('offline-spy') }
    $tokens = $null; $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile(
        (Join-Path $payload.repo 'scripts/app.ps1'), [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw 'Cannot inspect deployment source' }
    $selected = $null
    foreach ($conditional in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.IfStatementAst] }, $true)) {
        foreach ($clause in $conditional.Clauses) {
            if ($clause.Item2.Extent.Text.Contains('$promotionArgs=@(')) { $selected = $clause.Item2 }
        }
    }
    if (-not $selected) { throw 'Selected promotion body not found' }
    $allowed = @('Get-ProjectPromotionServices','Get-DemoGmailStartupOrigin','Get-ProjectComposeArguments','ForEach-Object','docker')
    foreach ($command in $selected.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true)) {
        if ($command.GetCommandName() -notin $allowed) { throw 'Unstubbed dependency in deployment body' }
    }
    $Environment = 'development'; $Component = 'frontend'; $SkipBuild = $true
    $Action = if ($payload.private) { 'private-up' } else { 'up' }
    $PrivateHttpsOrigin = 'https://qa.tailqa.ts.net'
    $body = $selected.Extent.Text
    & ([scriptblock]::Create($body.Substring(1, $body.Length - 2)))
    @{ calls=@($script:composeCalls.ToArray()); docker_calls=$script:dockerCalls } | ConvertTo-Json -Depth 10 -Compress
    exit 0
}
if ($payload.action -eq 'gate') {
    $fingerprints = @{}
    foreach ($property in $payload.state.fingerprints.PSObject.Properties) { $fingerprints[$property.Name] = $property.Value }
    $state = @{contract_sha256=$payload.state.contract_sha256;fingerprints=$fingerprints}
    $accepted = $false
    try { $null = Assert-ProjectEvidenceGate -Manifest $payload.manifest -State $state -Evidence @($payload.evidence) -Phase promotion -SelectedServices @('backend','mail-worker'); $accepted = $true } catch { $reason = $_.Exception.Message }
    @{ accepted=$accepted; reason=$reason; docker_calls=$script:dockerCalls } | ConvertTo-Json -Compress
} elseif ($payload.action -eq 'restore') {
    $accepted = $false; $plan = $null
    try { $plan = New-ProjectRestorePlan -ManifestPath $payload.manifest_path; $accepted = $true } catch { }
    @{ accepted=$accepted; plan=$plan; docker_calls=$script:dockerCalls } | ConvertTo-Json -Depth 10 -Compress
} else { throw 'Unknown offline QA action' }
"""


@unittest.skipUnless(POWERSHELL, "PowerShell is required for offline operations checks")
class OperationsNegativeTests(unittest.TestCase):
    def invoke(self, action, **payload):
        completed = subprocess.run(
            [
                POWERSHELL,
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                PS_PROGRAM,
            ],
            input=json.dumps({"repo": str(ROOT), "action": action, **payload}),
            text=True,
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(
            completed.returncode, 0, "Offline adapter failed; no runtime call permitted"
        )
        result = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertEqual(result["docker_calls"], 0)
        return result

    def test_backend_promotion_rejects_irrelevant_passed_evidence_without_minimum_catalog(
        self,
    ):
        digest = "sha256:" + "b" * 64
        scope = {
            "scope": "Backend",
            "algorithm": "sha256-paths-ordinal-v2",
            "sha256": "a" * 64,
            "file_count": 3,
        }
        state = {"contract_sha256": "c" * 64, "fingerprints": {"Backend": scope}}
        images = {"backend": digest, "mail-worker": digest}
        # Internally coherent and passed, but deliberately unrelated to mandatory safety coverage.
        requirement = {
            "risk": "irrelevant-passed-check",
            "run_id": "synthetic-irrelevant",
            "scope": "Backend",
            "environment": "acceptance",
            "command_ids": ["source-image-compare"],
        }
        manifest = {
            "version": 1,
            "contract_sha256": state["contract_sha256"],
            "requirements": [requirement],
            "images": images,
        }
        evidence = [
            {
                "run_id": requirement["run_id"],
                "tested_scope": scope,
                "result": "passed",
                "environment": "acceptance",
                "runner_exit_code": 0,
                "source_stable": True,
                "contract_sha256": state["contract_sha256"],
                "command_ids": ["source-image-compare"],
                "verified_images": images,
            }
        ]
        result = self.invoke("gate", manifest=manifest, state=state, evidence=evidence)
        self.assertRegex(result["reason"], "mandatory|catalog|risk")
        self.assertFalse(
            result["accepted"],
            "Missing mandatory Backend catalog must reject promotion",
        )

    def test_frontend_only_promotion_never_targets_backend_worker_or_migrations(self):
        protected = {"backend", "backend-private", "mail-worker"}
        for gmail, private in (
            (False, False),
            (False, True),
            (True, False),
            (True, True),
        ):
            with self.subTest(gmail=gmail, private=private):
                result = self.invoke("frontend-trace", gmail=gmail, private=private)
                calls = result["calls"]
                self.assertTrue(
                    calls, "The offline trace must exercise the actual deployment arm"
                )
                expected = "frontend-private" if private else "frontend"
                self.assertTrue(any(expected in call for call in calls))
                self.assertFalse(
                    any(protected.intersection(call) for call in calls),
                    "FE-only promotion targeted a protected service",
                )
                self.assertFalse(
                    any("migrate" in call or "build" in call for call in calls)
                )

    def test_restore_plan_rejects_untrusted_inputs_and_never_enables_execution(self):
        backup_root = (ROOT.parent / ".local-runtime" / "backups").resolve()
        self.assertTrue(backup_root.is_relative_to(ROOT.parent.resolve()))
        backup_root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(
            prefix="qa-restore-negative-", dir=backup_root
        ) as name:
            directory = Path(name).resolve()
            self.assertTrue(directory.is_relative_to(backup_root))
            private = directory / "private"
            private.mkdir()
            content = {
                "synthetic.dump": b"SYNTHETIC: not a PostgreSQL dump",
                "baseline.json": b'{"tables":{}}',
                "coherence.txt": b"Synthetic coherence evidence; no real snapshot",
                "private/fixture.txt": b"Synthetic private bytes only",
            }
            for relative, data in content.items():
                (directory / relative).write_bytes(data)

            def sha(relative):
                return hashlib.sha256(content[relative]).hexdigest()

            manifest = {
                "version": 1,
                "coherence": "writers-paused",
                "coherence_evidence": str(directory / "coherence.txt"),
                "dump": str(directory / "synthetic.dump"),
                "dump_sha256": sha("synthetic.dump"),
                "database_baseline": str(directory / "baseline.json"),
                "database_baseline_sha256": sha("baseline.json"),
                "private_root": str(private),
                "private_files": [
                    {"path": "fixture.txt", "sha256": sha("private/fixture.txt")}
                ],
                "backend_image": "sha256:" + "a" * 64,
                "postgres_image": "postgres:17-qa@sha256:" + "b" * 64,
            }
            manifest_path = directory / "manifest.json"

            def examine(value):
                manifest_path.write_text(json.dumps(value), encoding="utf-8")
                return self.invoke("restore", manifest_path=str(manifest_path))

            positive = examine(manifest)
            self.assertTrue(positive["accepted"])
            plan = positive["plan"]
            for flag in ("execution_enabled", "smtp_enabled", "gmail_secret_mount"):
                self.assertFalse(plan[flag])
            self.assertEqual((plan["ports"], plan["workers"]), ([], []))
            self.assertTrue(plan["network_internal"] and plan["originals_read_only"])
            mutations = {
                "dump-hash": lambda m: m.update(dump_sha256="f" * 64),
                "baseline-hash": lambda m: m.update(database_baseline_sha256="f" * 64),
                "unknown-coherence": lambda m: m.update(coherence="unknown"),
                "unlisted-file": lambda m: m.update(private_files=[]),
                "traversal": lambda m: m["private_files"][0].update(
                    path="../synthetic.dump"
                ),
                "absolute-path": lambda m: m["private_files"][0].update(
                    path=str(directory / "synthetic.dump")
                ),
                "duplicate-path": lambda m: m["private_files"].append(
                    dict(m["private_files"][0])
                ),
                "private-hash": lambda m: m["private_files"][0].update(sha256="f" * 64),
                "missing-private-file": lambda m: m["private_files"][0].update(
                    path="absent.txt"
                ),
            }
            for label, mutate in mutations.items():
                with self.subTest(case=label):
                    modified = copy.deepcopy(manifest)
                    mutate(modified)
                    self.assertFalse(examine(modified)["accepted"])
            self.assertEqual(
                (private / "fixture.txt").read_bytes(), content["private/fixture.txt"]
            )
            self.assertEqual(
                (directory / "synthetic.dump").read_bytes(), content["synthetic.dump"]
            )
