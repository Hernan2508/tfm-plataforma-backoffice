"""Approved focal selector; executed only by the existing Django DiscoverRunner."""

import hashlib
from pathlib import Path

LABELS = [
    "tests.test_internal_increment.FairSchedulingTests.test_parallel_workers_claim_distinct_owners_and_tokens",
    "tests.test_internal_increment.FairSchedulingTests.test_busy_owner_round_robin_covers_every_waiting_owner",
    "tests.test_internal_increment.FairSchedulingTests.test_blocked_fifo_head_skips_owner_without_overtaking_its_rows",
    "tests.test_internal_increment.QualitySnapshotTests.test_snapshot_shared_with_import_and_publication_preserves_warning_semantics",
    "tests.test_internal_increment.QualitySnapshotTests.test_database_rejects_snapshot_mutation_and_unknown_rules_fail_closed",
    "tests.test_internal_increment.OperationalThresholdTests.test_configured_resource_pressure_is_local_not_api_readiness",
    "tests.test_internal_increment.QueryBaselineTests.test_authorized_accounts_versions_facets_baselines_and_claim_comparison",
    "tests.test_operations.HardeningTests.test_parallel_claims_and_outbox_deliver_once",
    "tests.test_operations.OperationTests.test_crash_before_atomic_finish_recovers_once_without_duplicate_effects",
    "tests.test_mail_routing.MailRoutingTests.test_ambiguous_and_stranded_sending_are_terminal_without_replay",
    "tests.test_master_files.MasterFileTests.test_generated_csv_unicode_formula_prefixes_and_exact_xlsx_text",
    "tests.test_operations.NotificationPageBoundaryTests.test_notification_and_group_pages_reject_oversized_before_query_and_preserve_normal",
    "tests.test_operations.StreamHttpBoundaryTests.test_real_http_sse_frames_and_response_close_preserve_json_and_download",
]


def source_hashes():
    root = Path(__file__).resolve().parents[1]
    paths = {Path(__file__).resolve()}
    for label in LABELS:
        module = ".".join(label.split(".")[:-2])
        paths.add(root / "backend" / (module.replace(".", "/") + ".py"))
    return {
        str(path): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(paths)
    }


def load_tests(loader, tests, pattern):
    return loader.loadTestsFromNames(LABELS)
