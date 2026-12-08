"""Five remaining HTTP/capacity/quota deltas; existing collection, not a runner.

Owner contract/flow/race evidence is linked separately. In particular P03's
four origin attempts and QA's prepared race copies are NOT selected here.
"""

import unittest

from access_request_boundary_scenarios import PublicOptionsUnavailable
from access_request_regression_scenarios import AccessRequestRealQuota
from access_request_scenarios import AccessRequestCapacity, PublicAccessRequestHTTP


def load_tests(loader, standard_tests, pattern):
    return unittest.TestSuite(
        [
            PublicOptionsUnavailable("test_no_configured_areas_fails_closed_503"),
            PublicAccessRequestHTTP(
                "test_all_public_posts_reject_missing_csrf_without_account_effect"
            ),
            PublicAccessRequestHTTP(
                "test_administrative_reads_require_session_without_pii"
            ),
            AccessRequestCapacity(
                "test_full_capacity_precedes_existing_account_duplicate_and_resend"
            ),
            AccessRequestRealQuota(
                "test_real_redis_uniform_email_suppression_origin_429_and_separate_confirmation"
            ),
        ]
    )
