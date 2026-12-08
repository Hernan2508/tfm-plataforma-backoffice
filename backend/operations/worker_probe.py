"""Read-only heartbeat probe without Django application startup or mail configuration.

Optional integration entrypoint: python -m operations.worker_probe --role mail --json
Reads the same persisted heartbeat and freshness threshold as worker_heartbeat.
"""

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone

import psycopg

ROLES = ("mail", "signals", "jobs")


def snapshot(role=None, *, environ=None, now=None, connect=None):
    if role is not None and role not in ROLES:
        raise ValueError("Invalid worker role")
    env = os.environ if environ is None else environ
    stale = int(env.get("OPS_WORKER_STALE_SECONDS", "60"))
    if not 30 <= stale <= 3600:
        raise ValueError("Invalid worker freshness threshold")
    selected = (role,) if role else ROLES
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(seconds=stale)
    result = {key: {"alive": False, "instances": 0, "stale_instances": 0} for key in selected}
    connector = connect or psycopg.connect
    with connector(
        dbname=env.get("DATABASE_NAME", "tfm_local"),
        user=env.get("DATABASE_USER", "tfm_local"),
        password=env.get("POSTGRES_PASSWORD", ""),
        host=env.get("DATABASE_HOST", "postgres"),
        port=env.get("DATABASE_PORT", "5432"),
        connect_timeout=2,
        options="-c statement_timeout=1000 -c lock_timeout=1000",
        application_name="tfm-worker-probe",
        autocommit=True,
    ) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT role, COUNT(*) FILTER (WHERE seen_at > %s), "
                "COUNT(*) FILTER (WHERE seen_at <= %s) "
                "FROM operations_workerheartbeat WHERE role = ANY(%s) GROUP BY role",
                (cutoff, cutoff, list(selected)),
            )
            for key, alive, old in cursor.fetchall():
                if key in result:
                    result[key] = {"alive": alive > 0, "instances": alive, "stale_instances": old}
    return result


def main(argv=None, *, probe=None, output=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--role", choices=ROLES)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    output = sys.stdout if output is None else output
    try:
        state = (probe or snapshot)(args.role)
    except Exception:
        # Never expose connection strings, environment, paths or exception details.
        output.write('{"status":"unavailable"}\n')
        return 1
    output.write(json.dumps(state, sort_keys=True) + "\n")
    return 0 if all(value["alive"] for value in state.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
