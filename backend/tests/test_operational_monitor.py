import json
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from operations.observability import OperationalMonitor


@override_settings(OPS_OBSERVE_INTERVAL_SECONDS=300)
class OperationalMonitorTests(SimpleTestCase):
    def test_cadence_and_alert_transitions_without_repeated_queries(self):
        state = {"ready": True, "alerts": [], "queues": {"jobs_queued": 0}, "resources": {}}
        with (
            patch("operations.observability.time.monotonic", side_effect=[0, 299, 300, 301, 600]),
            patch("operations.health.operational_snapshot", return_value=state) as snapshot,
            patch("operations.observability.logging.getLogger") as logger,
        ):
            monitor = OperationalMonitor()
            monitor.tick()
            snapshot.assert_not_called()
            monitor.tick()
            monitor.tick()
            self.assertEqual(snapshot.call_count, 1)
            monitor.tick()
            messages = [
                json.loads(call.args[0]) for call in logger.return_value.info.call_args_list
            ]
            self.assertEqual([value["changed"] for value in messages], [True, False])

    def test_probe_failure_is_sanitized_and_does_not_stop_processing(self):
        with (
            patch("operations.observability.time.monotonic", side_effect=[0, 300]),
            patch("operations.health.operational_snapshot", side_effect=RuntimeError("SECRET-SQL")),
            patch("operations.observability.logging.getLogger") as logger,
        ):
            OperationalMonitor().tick()
            output = logger.return_value.warning.call_args.args[0]
            self.assertNotIn("SECRET", output)
            self.assertEqual(json.loads(output)["alerts"], ["observation_failed"])
