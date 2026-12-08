"""Period boundaries are explicit, zoned and independent of browser date parsing."""

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from django.test import SimpleTestCase

from access.activity_queries import activity_period
from access.errors import AccessError


class ActivityPeriodTests(SimpleTestCase):
    def test_list_without_dates_keeps_unbounded_historical_behavior(self):
        self.assertEqual(activity_period(), (None, None))

    def test_default_summary_uses_seven_days_and_injected_clock(self):
        now = datetime(2026, 10, 14, 1, 0, tzinfo=timezone.utc)
        with patch("access.clock.now", return_value=now):
            self.assertEqual(activity_period(default=True), (now - timedelta(days=7), now))

    def test_equivalent_zones_and_exact_maximum_period(self):
        since, until = activity_period("2026-10-01T00:00:00-05:00", "2026-11-01T05:00:00Z")
        self.assertEqual(until - since, timedelta(days=31))

    def test_invalid_or_unzoned_or_reversed_periods_are_controlled(self):
        for pair in (
            ("bad", "bad"),
            (None, "2026-10-14T00:00:00Z"),
            ("2026-10-13T00:00:00Z", None),
            ("2026-02-30T00:00:00Z", "2026-03-01T00:00:00Z"),
            ("2026-10-13T00:00:00+99:00", "2026-10-14T00:00:00Z"),
            ("2026-10-13T00:00:00", "2026-10-14T00:00:00"),
            ("2026-10-13T00:00:00Z", "2026-10-13T00:00:00Z"),
            ("2026-10-01T00:00:00Z", "2026-11-01T00:00:01Z"),
        ):
            with self.subTest(pair=pair), self.assertRaises(AccessError):
                activity_period(*pair)
