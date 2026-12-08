"""Host-only polling/probe behavior; no database, SMTP, sleeps or worker threads."""

import io
import json
import subprocess
import sys
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch

from django.core.management.base import CommandError
from django.test import SimpleTestCase, override_settings

from access.management.commands.mail_worker import Command as MailCommand
from operations.management.commands.platform_worker import Command as PlatformCommand
from operations.polling import IdleBackoff
from operations.worker_probe import main, snapshot


class IdleBackoffTests(SimpleTestCase):
    def test_empty_cadence_reaches_bound_and_activity_resets_it(self):
        polling = IdleBackoff()
        self.assertEqual([polling.idle() for _ in range(8)], [1, 2, 4, 5, 5, 5, 5, 5])
        polling.reset()
        self.assertEqual(polling.idle(), 1)

    def test_custom_base_floor_and_cap_are_finite(self):
        polling = IdleBackoff(0.01, 0.4)
        self.assertEqual([polling.idle() for _ in range(4)], [0.1, 0.2, 0.4, 0.4])
        polling = IdleBackoff(2, 5)
        self.assertEqual([polling.idle() for _ in range(4)], [2, 4, 5, 5])
        for base, maximum in (
            (0, 5),
            (-1, 5),
            (1, 0),
            (2, 1),
            (float("nan"), 5),
            (1, float("inf")),
            (1, 6),
            (0.01, 0.05),
        ):
            with self.subTest(base=base, maximum=maximum), self.assertRaises(ValueError):
                IdleBackoff(base, maximum)


@override_settings(ACCESS_MAIL_WORKER=False)
class WorkerLoopTests(SimpleTestCase):
    def options(self, *, once=False):
        return {"once": once, "poll_seconds": 1.0, "max_idle_seconds": 5.0}

    def test_mail_idle_sleep_bounded_reset_and_no_extra_processing_during_wait(self):
        prefix = "access.management.commands.mail_worker."
        with (
            patch(prefix + "Heartbeat") as heartbeat,
            patch(prefix + "close_old_connections") as close,
            patch(
                prefix + "process_mail_once",
                side_effect=[False, False, False, False, True, False, KeyboardInterrupt],
            ) as process,
            patch(prefix + "time.sleep") as sleep,
        ):
            MailCommand(stdout=io.StringIO()).handle(**self.options())
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [1, 2, 4, 5, 1])
        self.assertEqual(process.call_count, 7)
        self.assertEqual(close.call_count, 7)
        heartbeat.assert_called_once_with(["mail"])
        self.assertEqual(heartbeat.return_value.__enter__.return_value.beat.call_count, 7)
        heartbeat.return_value.__exit__.assert_called_once()

    def test_platform_backoff_resets_on_either_queue_and_keeps_progress_heartbeats(self):
        prefix = "operations.management.commands.platform_worker."
        for active in ("signals", "jobs"):
            values = [False, False, False, False, True, False, KeyboardInterrupt]
            signals = values if active == "signals" else [False] * 7
            jobs = values if active == "jobs" else [False] * 7
            with (
                self.subTest(active=active),
                patch(prefix + "Heartbeat") as heartbeat,
                patch(prefix + "close_old_connections"),
                patch(prefix + "distribute_once", side_effect=signals),
                patch(prefix + "process_once", side_effect=jobs),
                patch(prefix + "measured", side_effect=lambda _: nullcontext()),
                patch(prefix + "time.sleep") as sleep,
            ):
                PlatformCommand(stdout=io.StringIO()).handle(**self.options())
            self.assertEqual([call.args[0] for call in sleep.call_args_list], [1, 2, 4, 5, 1])
            heartbeat.assert_called_once_with(["signals", "jobs"])
            pulse = heartbeat.return_value.__enter__.return_value
            self.assertEqual(
                [call.kwargs for call in pulse.beat.call_args_list if call.kwargs],
                [{"progressed": {active}}],
            )
            heartbeat.return_value.__exit__.assert_called_once()

    def test_once_drains_until_first_empty_without_any_sleep(self):
        prefix = "access.management.commands.mail_worker."
        with (
            patch(prefix + "Heartbeat"),
            patch(prefix + "close_old_connections"),
            patch(prefix + "process_mail_once", side_effect=[True, True, False]) as process,
            patch(prefix + "time.sleep") as sleep,
        ):
            MailCommand().handle(**self.options(once=True))
        self.assertEqual(process.call_count, 3)
        sleep.assert_not_called()
        prefix = "operations.management.commands.platform_worker."
        with (
            patch(prefix + "Heartbeat"),
            patch(prefix + "close_old_connections"),
            patch(prefix + "distribute_once", return_value=False),
            patch(prefix + "process_once", side_effect=[True, True, False]) as process,
            patch(prefix + "measured", side_effect=lambda _: nullcontext()),
            patch(prefix + "time.sleep") as sleep,
        ):
            PlatformCommand().handle(**self.options(once=True))
        self.assertEqual(process.call_count, 3)
        sleep.assert_not_called()

    def test_invalid_polling_rejected_before_heartbeat_or_processing(self):
        for command in (MailCommand, PlatformCommand):
            with self.subTest(command=command), self.assertRaises(CommandError):
                command().handle(once=False, poll_seconds=float("nan"), max_idle_seconds=5)

    @override_settings(ACCESS_MAIL_WORKER=True)
    def test_platform_still_refuses_mail_worker_credentials_mode(self):
        with self.assertRaises(CommandError):
            PlatformCommand().handle(**self.options())


class LightweightWorkerProbeTests(SimpleTestCase):
    def connection(self, rows):
        connect = MagicMock()
        cursor = (
            connect.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
        )
        cursor.fetchall.return_value = rows
        return connect, cursor

    def test_single_select_same_freshness_boundary_counts_and_bounded_connection(self):
        connect, cursor = self.connection([("mail", 2, 1)])
        now = datetime(2026, 10, 22, 12, tzinfo=timezone.utc)
        env = {
            "DATABASE_NAME": "synthetic",
            "DATABASE_USER": "synthetic",
            "DATABASE_HOST": "synthetic.invalid",
            "POSTGRES_PASSWORD": "synthetic-never-runtime",
            "OPS_WORKER_STALE_SECONDS": "90",
        }
        state = snapshot("mail", environ=env, now=now, connect=connect)
        self.assertEqual(state, {"mail": {"alive": True, "instances": 2, "stale_instances": 1}})
        cursor.execute.assert_called_once()
        sql, params = cursor.execute.call_args.args
        self.assertIn("seen_at > %s", sql)
        self.assertIn("seen_at <= %s", sql)
        self.assertEqual(
            params, (now - timedelta(seconds=90), now - timedelta(seconds=90), ["mail"])
        )
        self.assertEqual(connect.call_args.kwargs["connect_timeout"], 2)
        self.assertEqual(
            connect.call_args.kwargs["options"], "-c statement_timeout=1000 -c lock_timeout=1000"
        )
        self.assertTrue(connect.call_args.kwargs["autocommit"])
        connect.return_value.__exit__.assert_called_once()

    def test_missing_and_stale_workers_never_report_alive(self):
        connect, _ = self.connection([("jobs", 0, 3)])
        state = snapshot(environ={}, connect=connect)
        self.assertEqual(state["mail"], {"alive": False, "instances": 0, "stale_instances": 0})
        self.assertEqual(state["jobs"], {"alive": False, "instances": 0, "stale_instances": 3})
        output = io.StringIO()
        self.assertEqual(main([], probe=lambda _: state, output=output), 1)
        self.assertEqual(json.loads(output.getvalue()), state)

    def test_cli_success_and_errors_are_sanitized_without_django_setup(self):
        output = io.StringIO()
        self.assertEqual(
            main(
                ["--role", "mail", "--json"],
                probe=lambda _: {"mail": {"alive": True, "instances": 1, "stale_instances": 0}},
                output=output,
            ),
            0,
        )
        output = io.StringIO()
        probe = Mock(side_effect=RuntimeError("password=private host=private"))
        self.assertEqual(main(["--role", "mail"], probe=probe, output=output), 1)
        self.assertEqual(output.getvalue(), '{"status":"unavailable"}\n')

    def test_future_dated_heartbeat_keeps_legacy_lower_bound_only_semantics(self):
        # Legacy alive is seen_at > cutoff, with no upper bound at now.
        connect, cursor = self.connection([("jobs", 1, 0)])
        now = datetime(2026, 10, 22, 12, tzinfo=timezone.utc)
        state = snapshot("jobs", environ={}, now=now, connect=connect)
        self.assertTrue(state["jobs"]["alive"])
        sql, params = cursor.execute.call_args.args
        self.assertIn("COUNT(*) FILTER (WHERE seen_at > %s)", sql)
        self.assertEqual(params[:2], (now - timedelta(seconds=60),) * 2)
        self.assertNotIn(now, params)

    def test_database_error_returns_unavailable_without_connection_details(self):
        import psycopg

        output = io.StringIO()
        with patch(
            "operations.worker_probe.psycopg.connect",
            side_effect=psycopg.OperationalError(
                "password=synthetic-private host=synthetic-private"
            ),
        ):
            self.assertEqual(main(["--role", "mail"], output=output), 1)
        self.assertEqual(json.loads(output.getvalue()), {"status": "unavailable"})
        with patch("sys.stderr", new=io.StringIO()), self.assertRaises(SystemExit) as error:
            main(["--role", "invalid"], output=io.StringIO())
        self.assertEqual(error.exception.code, 2)

    def test_probe_import_in_clean_process_does_not_load_django_or_mail_settings(self):
        root = Path(__file__).resolve().parents[1]
        completed = subprocess.run(
            [
                sys.executable,
                "-c",
                "import sys; import operations.worker_probe; assert not any(name == 'django' or name.startswith('django.') for name in sys.modules); assert 'config.settings' not in sys.modules; assert 'access.mail' not in sys.modules",
            ],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)

    def test_invalid_role_or_threshold_rejected_before_connect(self):
        for role, env in (
            ("unknown", {}),
            ("mail", {"OPS_WORKER_STALE_SECONDS": "0"}),
            ("mail", {"OPS_WORKER_STALE_SECONDS": "nan"}),
        ):
            connect = Mock()
            with self.subTest(role=role, env=env), self.assertRaises(ValueError):
                snapshot(role, environ=env, connect=connect)
            connect.assert_not_called()
