"""Read-only verification inside the isolated restore image; emit aggregates only."""

import hashlib
import json
import os
from pathlib import Path

ARCHIVE_OPERATIONS = {"archiveMasterSource", "archiveMasterVersion"}
ARCHIVE_MIGRATION = "0008_source_version_archival"
ARCHIVE_TABLES = {"maestras_sourcefile", "maestras_version"}
PERSONAL_MIGRATION = "0009_personal_daily_periods"
PRETEMPORAL_OPERATIONS = {
    "listPretemporalLoads",
    "uploadPretemporal",
    "listPretemporalRows",
}
WORKLOAD_OPERATIONS = {
    "classifyPretemporalLoad",
    "listWorkloadBatches",
    "createWorkloadBatch",
    "getWorkloadBatch",
    "downloadWorkloadBatch",
}
WORKLOAD_MIGRATION = "0002_workloadbatch"
PERSONAL_PERIOD_COLUMNS = {
    ("maestras_draft", "period", 10),
    ("maestras_version", "period", 10),
    ("maestras_sourcefile", "period", 10),
    ("maestras_sourcefile", "original_period", 8),
    ("maestras_sourcefile", "period_override", 10),
}


def main():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    import django

    django.setup()
    from django.apps import apps
    from django.conf import settings
    from django.db import connection

    if settings.ACCESS_MAIL_MODE != "capture" or settings.ACCESS_MAIL_WORKER:
        raise RuntimeError("invalid isolated role")
    if os.environ.get("GMAIL_APP_PASSWORD_FILE") or os.environ.get(
        "ACCESS_GMAIL_SENDER"
    ):
        raise RuntimeError("unexpected mail configuration")
    baseline = json.loads(
        Path("/verification/baseline.json").read_text(encoding="utf-8-sig")
    )
    contract = json.loads(Path(settings.OPENAPI_PATH).read_text(encoding="utf-8-sig"))
    operations = {
        operation["operationId"]
        for path in contract["paths"].values()
        for operation in path.values()
        if isinstance(operation, dict) and "operationId" in operation
    }
    archive_operations = ARCHIVE_OPERATIONS & operations
    if archive_operations and archive_operations != ARCHIVE_OPERATIONS:
        raise RuntimeError("incomplete archive contract")
    archive_expected = bool(archive_operations)
    schemas = contract["components"]["schemas"]
    personal_schemas = {
        name
        for name in ("Master", "MasterDetail")
        if "personal"
        in schemas.get(name, {}).get("properties", {}).get("kind", {}).get("enum", [])
    }
    if personal_schemas and (len(personal_schemas) != 2 or not archive_expected):
        raise RuntimeError("incomplete Personal contract")
    personal_expected = bool(personal_schemas)
    expected_migrations = 45 if personal_expected else (44 if archive_expected else 43)
    pretemporal_operations = PRETEMPORAL_OPERATIONS & operations
    if pretemporal_operations and pretemporal_operations != PRETEMPORAL_OPERATIONS:
        raise RuntimeError("incomplete Pretemporal contract")
    pretemporal_expected = bool(pretemporal_operations)
    workload_operations = WORKLOAD_OPERATIONS & operations
    if workload_operations and (
        workload_operations != WORKLOAD_OPERATIONS or not pretemporal_expected
    ):
        raise RuntimeError("incomplete workload generation contract")
    workload_expected = bool(workload_operations)
    expected_tables = 52 if pretemporal_expected else 50
    expected_relationships = 93 if pretemporal_expected else 91
    expected_migrations += int(pretemporal_expected)
    if workload_expected:
        expected_tables += 1
        expected_relationships += 1
        expected_migrations += 1
    files = json.loads(
        Path("/verification/private-files.json").read_text(encoding="utf-8-sig")
    )
    checked_files = 0
    for item in files:
        path = (Path("/private") / item["path"]).resolve()
        if not path.is_relative_to(Path("/private")) or path.is_symlink():
            raise RuntimeError("invalid private path")
        if hashlib.sha256(path.read_bytes()).hexdigest() != item["sha256"]:
            raise RuntimeError("private file mismatch")
        checked_files += 1
    actual_files = [p for p in Path("/private").rglob("*") if p.is_file()]
    if len(actual_files) != checked_files:
        raise RuntimeError("incomplete private inventory")
    connection.set_autocommit(False)
    checks = 0
    archive_relationships = set()
    workload_relationship = False
    workload_identity_unique = False
    with connection.cursor() as cursor:
        cursor.execute("SET TRANSACTION READ ONLY")
        names = set(connection.introspection.table_names(cursor))
        if names != set(baseline["tables"]):
            raise RuntimeError("table set mismatch")
        quote = connection.ops.quote_name
        for name in sorted(names):
            expected = baseline["tables"][name]
            cursor.execute("SELECT * FROM " + quote(name))
            columns = [c[0] for c in cursor.description]
            rows = cursor.fetchall()
            hashes = sorted(
                hashlib.sha256(
                    json.dumps(list(row), default=str, separators=(",", ":")).encode()
                ).hexdigest()
                for row in rows
            )
            if columns != expected["columns"] or len(rows) != expected["count"]:
                raise RuntimeError("schema or count mismatch")
            if hashes != sorted(expected["rows"]):
                raise RuntimeError("restored row mismatch")
            constraints = connection.introspection.get_constraints(cursor, name)
            if name == "workloads_workloadbatch":
                workload_identity_unique = any(
                    constraint.get("unique")
                    and constraint["columns"] == ["load_id", "identity"]
                    for constraint in constraints.values()
                )
            for constraint in constraints.values():
                foreign = constraint.get("foreign_key")
                if not foreign:
                    continue
                local = constraint["columns"]
                if len(local) != 1 or foreign[0] not in names:
                    raise RuntimeError("unsupported relationship verification")
                if name in ARCHIVE_TABLES and local == ["archived_by_id"]:
                    if tuple(foreign) != ("access_user", "id"):
                        raise RuntimeError("archive actor relationship mismatch")
                    archive_relationships.add(name)
                if name == "workloads_workloadbatch" and local == ["load_id"]:
                    if tuple(foreign) != ("workloads_pretemporalload", "id"):
                        raise RuntimeError("workload load relationship mismatch")
                    workload_relationship = True
                cursor.execute(
                    "SELECT COUNT(*) FROM "
                    + quote(name)
                    + " AS child WHERE child."
                    + quote(local[0])
                    + " IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "
                    + quote(foreign[0])
                    + " AS parent WHERE parent."
                    + quote(foreign[1])
                    + " = child."
                    + quote(local[0])
                    + ")"
                )
                if cursor.fetchone()[0]:
                    raise RuntimeError("broken relationship")
                checks += 1
        cursor.execute("SELECT app,name FROM django_migrations ORDER BY app,name")
        migrations = [list(row) for row in cursor.fetchall()]
        if migrations != baseline["migrations"]:
            raise RuntimeError("migration history mismatch")
        if "access_accessrequest" in names:
            if len(names) != expected_tables or len(migrations) != expected_migrations:
                raise RuntimeError("request119 restore schema mismatch")
            cursor.execute(
                "SELECT column_name,is_nullable FROM information_schema.columns "
                "WHERE table_schema='public' AND table_name='notifications_notificationoutbox' "
                "AND column_name='actor_id'"
            )
            if cursor.fetchall() != [("actor_id", "YES")]:
                raise RuntimeError("request119 actor column mismatch")
            cursor.execute(
                "SELECT c.conname,c.convalidated,pg_get_constraintdef(c.oid) "
                "FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid "
                "WHERE (t.relname,c.conname) IN "
                "(('notifications_notification','notice_access_request_typed'),"
                "('notifications_notificationoutbox','outbox_actor_kind_typed'))"
            )
            typed = cursor.fetchall()
            if len(typed) != 2 or not all(
                validated and "access_request.received" in definition
                for _, validated, definition in typed
            ):
                raise RuntimeError("request119 typed constraints missing")
        archive_migration = ["maestras", ARCHIVE_MIGRATION] in migrations
        if archive_migration != archive_expected:
            raise RuntimeError("archive migration does not match the contract")
        if archive_expected:
            if (
                len(names) != expected_tables
                or len(migrations) != expected_migrations
                or checks != expected_relationships
                or archive_relationships != ARCHIVE_TABLES
            ):
                raise RuntimeError("archive restore schema mismatch")
            cursor.execute(
                "SELECT table_name,column_name,is_nullable,column_default FROM information_schema.columns "
                "WHERE table_schema='public' AND table_name IN ('maestras_sourcefile','maestras_version') "
                "AND column_name IN ('archived_at','archived_by_id','archive_reason')"
            )
            expected_columns = {
                (table, column, nullable, default)
                for table in ARCHIVE_TABLES
                for column, nullable, default in (
                    ("archived_at", "YES", None),
                    ("archived_by_id", "YES", None),
                    ("archive_reason", "NO", "''::character varying"),
                )
            }
            if set(cursor.fetchall()) != expected_columns:
                raise RuntimeError(
                    "archive column nullability or database default mismatch"
                )
        personal_migration = ["maestras", PERSONAL_MIGRATION] in migrations
        if (["workloads", "0001_initial"] in migrations) != pretemporal_expected:
            raise RuntimeError("Pretemporal migration does not match the contract")
        if (["workloads", WORKLOAD_MIGRATION] in migrations) != workload_expected:
            raise RuntimeError("workload migration does not match the contract")
        if workload_expected and not (
            workload_relationship and workload_identity_unique
        ):
            raise RuntimeError("workload generation identity or relationship missing")
        if personal_migration != personal_expected:
            raise RuntimeError("Personal migration does not match the contract")
        if personal_expected:
            cursor.execute(
                "SELECT table_name,column_name,character_maximum_length "
                "FROM information_schema.columns WHERE table_schema='public' AND "
                "(table_name,column_name) IN (('maestras_draft','period'),"
                "('maestras_version','period'),('maestras_sourcefile','period'),"
                "('maestras_sourcefile','original_period'),('maestras_sourcefile','period_override'))"
            )
            if set(cursor.fetchall()) != PERSONAL_PERIOD_COLUMNS:
                raise RuntimeError("Personal period column lengths mismatch")
        for model in apps.get_models():
            if model._meta.managed:
                model.objects.exists()
    connection.rollback()
    print(
        json.dumps(
            {
                "status": "passed",
                "read_only": True,
                "tables": len(names),
                "private_files": checked_files,
                "foreign_keys": checks,
                "migrations": len(migrations),
                "archive_migration": ARCHIVE_MIGRATION if archive_expected else None,
                "personal_migration": PERSONAL_MIGRATION if personal_expected else None,
                "workload_batch_migration": WORKLOAD_MIGRATION
                if workload_expected
                else None,
                "personal_period_columns": len(PERSONAL_PERIOD_COLUMNS)
                if personal_expected
                else 0,
            }
        )
    )


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 - CLI boundary must suppress private diagnostics.
        # Never emit exception messages, SQL, rows, identities or private paths.
        print('{"status":"failed","code":"restore_verification_failed"}')
        raise SystemExit(1) from None
