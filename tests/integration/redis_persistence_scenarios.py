"""Two signal-driven Redis persistence checks; PREPARED, not authorized to run yet.

Select one unittest method per Integration/root phase. Docker calls only inspect
metadata or invoke redis-cli inside the exact QA Redis. No stop/start/config SET,
FLUSH, DEL, existing limiter-key access or shared-runtime operation is included.
A fresh synthetic key is created once with NX and expires naturally.
"""

import json
import os
import stat
import subprocess
import time
import unittest
import uuid
from pathlib import Path

QA_ROOT = Path(r"E:\Maestria\TFM\.local-runtime\qa\63356fc05c24")
CONTAINER = "tfm-platform-qa-63356fc05c24-redis-1"
PROJECT = "tfm-platform-qa-63356fc05c24"
CHECKPOINT = QA_ROOT / "faults" / "redis-persistence-checkpoint.json"


def validated_bind_source(source, approved):
    """Validate host ancestors before resolving; never follow a reparse point."""
    candidate = Path(source)
    expected = Path(approved)
    if not candidate.is_absolute() or ".." in candidate.parts:
        raise ValueError("Redis bind must be an absolute approved host path")
    if os.path.normcase(str(candidate.absolute())) != os.path.normcase(
        str(expected.absolute())
    ):
        raise ValueError("Redis bind does not match the approved QA directory")
    for ancestor in reversed((candidate, *candidate.parents)):
        details = ancestor.lstat()
        if (
            stat.S_ISLNK(details.st_mode)
            or getattr(details, "st_file_attributes", 0)
            & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise ValueError("Redis bind ancestor is a link or reparse point")
    resolved = candidate.resolve(strict=True)
    if not resolved.is_dir() or os.path.normcase(str(resolved)) != os.path.normcase(
        str(expected.absolute())
    ):
        raise ValueError("Redis bind resolved outside the approved directory")
    return os.path.normcase(str(resolved))


def redis_storage_identity(mounts, approved=QA_ROOT / "redis"):
    data = [item for item in mounts if item.get("Destination") == "/data"]
    if len(data) != 1 or data[0].get("Type") != "bind" or data[0].get("RW") is not True:
        raise ValueError("QA Redis requires exactly its approved writable bind")
    source = validated_bind_source(data[0].get("Source", ""), approved)
    return {"Type": "bind", "Source": source, "Destination": "/data"}


class RedisPersistenceAcceptance(unittest.TestCase):
    def docker(self, *arguments):
        result = subprocess.run(
            ["docker", *arguments],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if result.returncode:
            raise RuntimeError("QA Redis read/command failed; raw output withheld")
        return result.stdout.strip()

    def redis(self, *arguments):
        return json.loads(
            self.docker("exec", CONTAINER, "redis-cli", "--json", *arguments)
        )

    def guard(self, phase):
        self.assertEqual(os.environ.get("INC001_REDIS_PERSISTENCE_PHASE"), phase)
        metadata = json.loads(
            self.docker("inspect", "--format", "{{json .Config.Labels}}", CONTAINER)
        )
        self.assertEqual(metadata.get("com.docker.compose.project"), PROJECT)
        self.assertEqual(metadata.get("com.docker.compose.service"), "redis")
        mounts = json.loads(
            self.docker("inspect", "--format", "{{json .Mounts}}", CONTAINER)
        )
        storage = redis_storage_identity(mounts)
        expected_memory = int(os.environ["INC001_REDIS_EXPECTED_MAXMEMORY"])
        self.assertGreater(expected_memory, 0)
        expected_fsync = os.environ["INC001_REDIS_EXPECTED_APPENDFSYNC"]
        self.assertIn(expected_fsync, ("always", "everysec"))
        configuration = self.redis(
            "CONFIG",
            "GET",
            "appendonly",
            "appendfsync",
            "maxmemory",
            "maxmemory-policy",
        )
        # RESP2/RESP3 redis-cli versions can render the flat array or object.
        if isinstance(configuration, list):
            configuration = dict(
                zip(configuration[::2], configuration[1::2], strict=True)
            )
        self.assertEqual(configuration["appendonly"], "yes")
        self.assertEqual(configuration["appendfsync"], expected_fsync)
        self.assertEqual(int(configuration["maxmemory"]), expected_memory)
        self.assertEqual(configuration["maxmemory-policy"], "noeviction")
        return storage

    def info(self, section):
        # INFO is a verbatim text response in Redis7.4, even with --json.
        # GET/PTTL/CONFIG retain the JSON path; no checks are normalized away.
        raw = self.docker("exec", CONTAINER, "redis-cli", "--raw", "INFO", section)
        return {
            line.split(":", 1)[0]: line.split(":", 1)[1]
            for line in raw.splitlines()
            if ":" in line and not line.startswith("#")
        }

    def test_prepare_fresh_counter_aof_memory_and_ttl(self):
        storage = self.guard("before-recreation")
        self.assertFalse(
            CHECKPOINT.exists(),
            "Preserve earlier checkpoint; never overwrite a counter",
        )
        persistence = self.info("persistence")
        self.assertEqual(persistence["aof_enabled"], "1")
        self.assertEqual(persistence["aof_last_write_status"], "ok")
        memory = self.info("memory")
        self.assertGreater(
            int(memory["maxmemory"]) - int(memory["used_memory"]), 1024 * 1024
        )
        key = "tfm:qa:persistence:" + uuid.uuid4().hex
        self.assertEqual(self.redis("SET", key, "1", "NX", "EX", "600"), "OK")
        self.assertEqual(str(self.redis("GET", key)), "1")
        ttl = self.redis("PTTL", key)
        self.assertGreater(ttl, 0)
        self.assertLessEqual(ttl, 600000)
        # Observe the configured fsync cycle without forcing save/rewrite/config.
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            persistence = self.info("persistence")
            if persistence.get("aof_pending_bio_fsync") == "0":
                break
            time.sleep(0.1)
        self.assertEqual(persistence.get("aof_pending_bio_fsync"), "0")
        CHECKPOINT.parent.mkdir(parents=True, exist_ok=True)
        with CHECKPOINT.open("x", encoding="utf-8") as output:
            json.dump(
                {
                    "project": PROJECT,
                    "storage": storage,
                    "key": key,
                    "expected_counter": "1",
                    "ttl_ms": ttl,
                    "observed_at": time.time(),
                },
                output,
            )

    def test_after_recreation_same_storage_counter_and_ttl_not_reset(self):
        storage = self.guard("after-recreation")
        with CHECKPOINT.open(encoding="utf-8") as source:
            state = json.load(source)
        self.assertEqual(state["project"], PROJECT)
        self.assertEqual(storage, state["storage"])
        self.assertTrue(state["key"].startswith("tfm:qa:persistence:"))
        self.assertGreaterEqual(time.time(), state["observed_at"])
        self.assertEqual(
            str(self.redis("GET", state["key"])), state["expected_counter"]
        )
        ttl = self.redis("PTTL", state["key"])
        self.assertGreater(
            ttl, 0, "Run recovery before synthetic key naturally expires"
        )
        self.assertLessEqual(ttl, state["ttl_ms"])
        remaining = state["ttl_ms"] - (time.time() - state["observed_at"]) * 1000
        self.assertLessEqual(abs(ttl - remaining), 3000)
        persistence = self.info("persistence")
        self.assertEqual(persistence["aof_enabled"], "1")
        self.assertEqual(persistence["aof_last_write_status"], "ok")
