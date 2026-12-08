"""Root-authorized incremental selection: 12 API cases plus legacy migration.

The already owner-reviewed >100000-observation case is deliberately excluded.
Existing run-postgres.ps1 provides isolation, database lifecycle and QA lock.
"""

import unittest

from increment_acceptance_scenarios import (
    ConflictPreviewIncrementAcceptance,
    ImportObservationsIncrementAcceptance,
    IncrementLegacyMigrationAcceptance,
    NotificationPeriodIncrementAcceptance,
    OwnOperationsIncrementAcceptance,
)


def load_tests(loader, standard_tests, pattern):
    suite = unittest.TestSuite()
    for cls in (
        OwnOperationsIncrementAcceptance,
        NotificationPeriodIncrementAcceptance,
        ConflictPreviewIncrementAcceptance,
        ImportObservationsIncrementAcceptance,
        IncrementLegacyMigrationAcceptance,
    ):
        for name in loader.getTestCaseNames(cls):
            if (
                name
                != "test_report_over_observation_limit_fails_without_partial_artifact"
            ):
                suite.addTest(cls(name))
    return suite


def increment_failed_checks():
    """Only the ten failed/pending cases from ledger23afe51b; no heavy boundary."""
    loader = unittest.TestLoader()
    passed = {
        "test_owner_epoch_authority_filter_before_count_and_pagination_without_writes",
        "test_current_snapshot_and_client_reference_never_write_or_merge",
        "test_deleted_new_collision_missing_and_protected_are_read_only",
    }
    complete = load_tests(loader, None, None)
    return unittest.TestSuite(
        case for case in complete if case._testMethodName not in passed
    )


def increment_remaining_checks():
    """Only six remaining fixture/audit-precondition failures from ledger2515a3d4."""
    passed = {
        "test_complete_pages_beyond_legacy_sample_preserve_staging_and_original",
        "test_report_worker_xlsx_contains_all_observations_and_keeps_staging",
        "test_retired_rows_leave_originals_but_not_diagnostic_count",
        "test_zero_observations_produces_header_report_without_cell_values",
    }
    return unittest.TestSuite(
        case for case in increment_failed_checks() if case._testMethodName not in passed
    )
