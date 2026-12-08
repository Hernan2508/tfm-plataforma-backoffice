"""Read-only hashes for a coherent backup or old-column migration comparison."""

import hashlib
import json
import os
from pathlib import Path


def collect():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    import django

    django.setup()
    from django.db import connection

    projection_path = os.environ.get("BASELINE_PROJECTION_PATH")
    projection = (
        json.loads(Path(projection_path).read_text(encoding="utf-8-sig"))
        if projection_path
        else None
    )
    connection.set_autocommit(False)
    result = {
        "mode": "projected-old-columns" if projection else "full",
        "tables": {},
        "migrations": [],
    }
    try:
        with connection.cursor() as cursor:
            cursor.execute("SET TRANSACTION READ ONLY")
            names = set(connection.introspection.table_names(cursor))
            selected = set(projection["tables"]) if projection else names
            if not selected.issubset(names):
                raise ValueError("missing old table")
            for name in sorted(selected):
                quote = connection.ops.quote_name
                cursor.execute("SELECT * FROM " + quote(name) + " LIMIT 0")
                actual_columns = [column[0] for column in cursor.description]
                columns = (
                    projection["tables"][name]["columns"]
                    if projection
                    else actual_columns
                )
                if (
                    not isinstance(columns, list)
                    or not columns
                    or len(set(columns)) != len(columns)
                    or not all(
                        isinstance(c, str) and c in actual_columns for c in columns
                    )
                ):
                    raise ValueError("invalid old column projection")
                cursor.execute(
                    "SELECT "
                    + ",".join(quote(c) for c in columns)
                    + " FROM "
                    + quote(name)
                )
                rows = cursor.fetchall()
                hashes = sorted(
                    hashlib.sha256(
                        json.dumps(
                            list(row), default=str, separators=(",", ":")
                        ).encode()
                    ).hexdigest()
                    for row in rows
                )
                result["tables"][name] = {
                    "columns": columns,
                    "count": len(rows),
                    "rows": hashes,
                }
            cursor.execute("SELECT app,name FROM django_migrations ORDER BY app,name")
            result["migrations"] = [list(row) for row in cursor.fetchall()]
    finally:
        connection.rollback()
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(collect(), separators=(",", ":")))
    except Exception:
        print('{"status":"failed","code":"backup_baseline_failed"}')
        raise SystemExit(1) from None
