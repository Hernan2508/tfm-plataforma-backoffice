"""Offline Redis INFO wire-format checks; every Docker call is mocked."""

import unittest
from unittest.mock import patch

import redis_persistence_scenarios as adapter


class RedisInfoAdapterTests(unittest.TestCase):
    def setUp(self):
        self.subject = adapter.RedisPersistenceAcceptance(
            "test_prepare_fresh_counter_aof_memory_and_ttl"
        )

    def test_info_verbatim_text_uses_raw_and_preserves_status(self):
        raw = "# Persistence\r\naof_enabled:1\r\naof_last_write_status:ok\r\naof_pending_bio_fsync:0\r\n\r\n"
        with (
            patch.object(self.subject, "docker", return_value=raw) as command,
            patch.object(
                self.subject,
                "redis",
                side_effect=AssertionError("INFO must not use JSON helper"),
            ),
        ):
            self.assertEqual(
                self.subject.info("persistence"),
                {
                    "aof_enabled": "1",
                    "aof_last_write_status": "ok",
                    "aof_pending_bio_fsync": "0",
                },
            )
            command.assert_called_once_with(
                "exec", adapter.CONTAINER, "redis-cli", "--raw", "INFO", "persistence"
            )

    def test_info_memory_fields_and_unhealthy_values_remain_exact(self):
        for section, raw, expected in (
            (
                "memory",
                "# Memory\nused_memory:1000\nmaxmemory:2000\n",
                {"used_memory": "1000", "maxmemory": "2000"},
            ),
            (
                "persistence",
                "# Persistence\naof_enabled:0\naof_last_write_status:err\naof_pending_bio_fsync:1\n",
                {
                    "aof_enabled": "0",
                    "aof_last_write_status": "err",
                    "aof_pending_bio_fsync": "1",
                },
            ),
        ):
            with (
                self.subTest(section=section),
                patch.object(self.subject, "docker", return_value=raw),
            ):
                self.assertEqual(self.subject.info(section), expected)

    def test_config_and_key_commands_still_use_json(self):
        for args, response, expected in (
            (
                ("CONFIG", "GET", "appendonly"),
                '["appendonly","yes"]',
                ["appendonly", "yes"],
            ),
            (("GET", "synthetic-unit-key"), '"1"', "1"),
            (("PTTL", "synthetic-unit-key"), "12345", 12345),
        ):
            with (
                self.subTest(command=args[0]),
                patch.object(self.subject, "docker", return_value=response) as command,
            ):
                self.assertEqual(self.subject.redis(*args), expected)
                command.assert_called_once_with(
                    "exec", adapter.CONTAINER, "redis-cli", "--json", *args
                )

    def test_info_command_failure_is_not_hidden(self):
        with (
            patch.object(
                self.subject,
                "docker",
                side_effect=RuntimeError("synthetic command failure"),
            ),
            self.assertRaises(RuntimeError),
        ):
            self.subject.info("persistence")
