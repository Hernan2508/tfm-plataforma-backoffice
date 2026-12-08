"""Eleven existing owner checks selected only for final-source release evidence.

No new runner or additional coverage: run with existing run-postgres.ps1.
"""

import unittest

SELECTED_TESTS = (
    "tests.test_operations.HardeningTests.test_notification_migration_preserves_existing_rows_without_backfill",
    "tests.test_operations.OperationTests.test_revocation_cas_and_owner_fail_closed",
    "tests.test_operations.OperationTests.test_fanout_authorized_current_responsible_and_verified_context",
    "tests.test_operations.HardeningTests.test_parallel_claims_and_outbox_deliver_once",
    "tests.test_operations.ReceiptTests.test_create_user_header_replay_auth_changed_payload_and_single_side_effect",
    "tests.test_mail_worker_locks.MailWorkerLockTests.test_capture_crash_keeps_committed_sending_and_becomes_uncertain_without_replay",
    "tests.test_master_files.MasterFileTests.test_generated_csv_unicode_formula_prefixes_and_exact_xlsx_text",
    "tests.test_operations.NotificationPageBoundaryTests.test_notification_and_group_pages_reject_oversized_before_query_and_preserve_normal",
    "tests.test_operations.NotificationPageBoundaryTests.test_normal_pages_keep_20_notices_and_group_counts",
    "tests.test_operations.PageParsingTests.test_decimal_bound_before_int_and_normal_shared_pagination",
    "tests.test_operations.StreamHttpBoundaryTests.test_real_http_sse_frames_and_response_close_preserve_json_and_download",
)


def load_tests(loader, standard_tests, pattern):
    return unittest.TestSuite(loader.loadTestsFromName(name) for name in SELECTED_TESTS)
