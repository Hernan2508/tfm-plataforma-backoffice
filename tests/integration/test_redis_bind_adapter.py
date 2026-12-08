"""Offline adapter checks only: no Docker, Redis, QA bind or operational data."""

import os
import stat
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from redis_persistence_scenarios import redis_storage_identity, validated_bind_source


class RedisBindAdapterTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="qa-redis-bind-adapter-")
        self.addCleanup(self.temporary.cleanup)
        self.approved = Path(self.temporary.name) / "redis"
        self.approved.mkdir()
        self.mount = {
            "Type": "bind",
            "Source": str(self.approved),
            "Destination": "/data",
            "RW": True,
        }

    def test_exact_bind_returns_only_storage_identity(self):
        self.assertEqual(
            redis_storage_identity([self.mount], self.approved),
            {
                "Type": "bind",
                "Source": os.path.normcase(str(self.approved.resolve())),
                "Destination": "/data",
            },
        )

    def test_other_directory_nested_and_parent_traversal_are_rejected(self):
        for source in (
            str(self.approved.parent),
            str(self.approved / "nested"),
            str(self.approved / ".." / "redis"),
            "relative/redis",
        ):
            with self.subTest(source=source), self.assertRaises(ValueError):
                redis_storage_identity(
                    [{**self.mount, "Source": source}], self.approved
                )

    def test_named_volume_readonly_wrong_destination_and_duplicate_fail_closed(self):
        cases = (
            [{**self.mount, "Type": "volume", "Name": "not-approved"}],
            [{**self.mount, "RW": False}],
            [{**self.mount, "Destination": "/other"}],
            [self.mount, dict(self.mount)],
        )
        for mounts in cases:
            with (
                self.subTest(shape=[item["Type"] for item in mounts]),
                self.assertRaises(ValueError),
            ):
                redis_storage_identity(mounts, self.approved)

    def test_missing_path_is_not_created(self):
        missing = self.approved / "missing"
        with self.assertRaises(FileNotFoundError):
            validated_bind_source(str(missing), missing)
        self.assertFalse(missing.exists())

    def test_ancestor_junction_is_rejected_before_resolve(self):
        original = Path.lstat

        def fake_lstat(path):
            if path == self.approved.parent:
                return SimpleNamespace(
                    st_mode=stat.S_IFDIR,
                    st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT,
                )
            return original(path)

        with (
            patch.object(Path, "lstat", fake_lstat),
            patch.object(
                Path,
                "resolve",
                side_effect=AssertionError("Must reject before resolving"),
            ),
            self.assertRaises(ValueError),
        ):
            validated_bind_source(str(self.approved), self.approved)

    def test_final_symlink_is_rejected_before_resolve(self):
        original = Path.lstat

        def fake_lstat(path):
            if path == self.approved:
                return SimpleNamespace(st_mode=stat.S_IFLNK, st_file_attributes=0)
            return original(path)

        with (
            patch.object(Path, "lstat", fake_lstat),
            patch.object(
                Path,
                "resolve",
                side_effect=AssertionError("Must reject before resolving"),
            ),
            self.assertRaises(ValueError),
        ):
            validated_bind_source(str(self.approved), self.approved)
