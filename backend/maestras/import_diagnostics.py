"""Complete staging observations, no business values or guessed source coordinates."""

from django.db import connection, transaction

from access.errors import AccessError

from .authorization import import_access
from .validation import expected_revision

CODES = {
    "duplicate_dni": ("warning", "DNI repetido; todos los registros se conservan."),
    "duplicate_row": ("warning", "Fila idéntica repetida; todos los registros se conservan."),
    "duplicate_key": ("error", "Clave de negocio repetida."),
    "period_mismatch": ("error", "El periodo no coincide con el borrador."),
    "blank_value": ("warning", "Valor vacío; revisión recomendada."),
    "required_key_blank": ("error", "Campo obligatorio de la clave temática vacío."),
    "required_field_blank": ("error", "Campo obligatorio de Backs Agrupados vacío."),
}


def observations(fields, rows, severity="all"):
    columns = {f["id"]: i for i, f in enumerate(fields, 1)}
    for position, row in enumerate(rows, 1):
        unique = {}
        for issue in row["diagnostics"]:
            code = issue.get("code")
            if code not in CODES:
                raise AccessError("service_unavailable", 503)
            level = CODES[code][0]
            if severity != "all" and severity != level:
                continue
            for field in issue.get("field_ids") or [None]:
                if field is not None and field not in columns:
                    raise AccessError("service_unavailable", 503)
                unique[(code, field)] = {
                    "code": code,
                    "severity": level,
                    "row_id": str(row["row_id"]),
                    "row_position": position,
                    "source_row_number": None if row["locally_created"] else row["source_row"],
                    "field_id": field,
                    "column_number": columns.get(field),
                }
        yield from sorted(
            unique.values(), key=lambda v: (v["column_number"] or 0, v["code"], v["field_id"] or "")
        )


def rows_snapshot(preview):
    return (
        preview.rows.filter(retired=False)
        .order_by("source_row", "id")
        .values("id", "row_id", "source_row", "locally_created", "diagnostics")
    )


def page(context, master_id, draft_id, import_id, revision, draft_revision, number, severity):
    # Snapshot reads do not lock actor/master/staging while aggregating a large import.
    # A short fresh authorization/CAS after commit prevents stale or revoked data leaving.
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            cursor.execute("SET LOCAL statement_timeout = '10000ms'")
        actor, master, draft, preview = import_access(context, master_id, draft_id, import_id)
        expected_revision(preview.revision, revision)
        expected_revision(draft.revision, draft_revision)
        fields = preview.schema.fields
        field_ids = [f["id"] for f in fields]
        codes = [c for c, (level, _) in CODES.items() if severity == "all" or level == severity]
        from .models import ImportRow

        table = connection.ops.quote_name(ImportRow._meta.db_table)
        # Repeated blank/key patterns are common in large imports. Strip only per-row
        # examples/counts, then aggregate each exact JSON pattern once, without hashes.
        sql = f"""WITH active AS MATERIALIZED (
                SELECT r.id,r.source_row,COALESCE((SELECT jsonb_agg(
                    jsonb_build_object('code',d.value->'code','field_ids',d.value->'field_ids')
                    ORDER BY d.value->>'code') FROM jsonb_array_elements(r.diagnostics) d),'[]'::jsonb) AS pattern
                FROM {table} r WHERE r.preview_id=%s AND NOT r.retired),
            patterns AS MATERIALIZED (SELECT DISTINCT pattern FROM active),
            counts AS MATERIALIZED (SELECT p.pattern,c.n,c.bad FROM patterns p
                CROSS JOIN LATERAL (
                    SELECT COUNT(DISTINCT (d.value->>'code',f.value))
                        FILTER(WHERE d.value->>'code'=ANY(%s::text[])) AS n,
                        COALESCE(bool_or(COALESCE(NOT(d.value->>'code'=ANY(%s::text[])),TRUE)
                        OR (f.value IS NOT NULL AND NOT(f.value=ANY(%s::text[])))),FALSE) AS bad
                    FROM jsonb_array_elements(p.pattern) d
                    CROSS JOIN LATERAL jsonb_array_elements_text(CASE
                        WHEN jsonb_typeof(d.value->'field_ids')='array' AND d.value->'field_ids'<>'[]'::jsonb
                        THEN d.value->'field_ids' ELSE '[null]'::jsonb END) f
                ) c)
            SELECT a.id,c.n,c.bad FROM active a JOIN counts c ON a.pattern=c.pattern
            ORDER BY a.source_row,a.id"""
        count = 0
        position = 0
        first_id = None
        selected_ids = {}
        start = (number - 1) * 50
        with connection.cursor() as cursor:
            cursor.execute(sql, [preview.pk, codes, list(CODES), field_ids])
            while batch := cursor.fetchmany(500):
                for row_id, n, bad in batch:
                    position += 1
                    if bad:
                        raise AccessError("service_unavailable", 503)
                    if n and first_id is None:
                        first_id = row_id
                        selected_ids[row_id] = (position, count)
                    if n and count < start + 50 and count + n > start:
                        selected_ids[row_id] = (position, count)
                    count += n
        selected = []
        first = None
        for row in rows_snapshot(preview).filter(pk__in=selected_ids):
            position, offset = selected_ids[row["id"]]
            for index, item in enumerate(observations(fields, [row], severity)):
                item["row_position"] = position
                if row["id"] == first_id and index == 0:
                    first = item
                if start <= offset + index < start + 50:
                    selected.append(item)
        result = {
            "revision": preview.revision,
            "draft_revision": draft.revision,
            "schema_id": str(preview.schema_id),
            "count": count,
            "first_issue": first,
            "results": selected,
        }
    from .authorization import master_access
    from .models import Draft, ImportPreview

    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL lock_timeout = '1000ms'")
            cursor.execute("SET LOCAL statement_timeout = '2000ms'")
        master_access(context, master_id, "masters.import", write=True)
        current_draft = (
            Draft.objects.select_for_update()
            .exclude(status="discarded")
            .filter(pk=draft_id, master_id=master_id)
            .first()
        )
        current = (
            ImportPreview.objects.select_for_update()
            .exclude(status="discarded")
            .filter(pk=import_id, draft_id=draft_id)
            .first()
        )
        if current_draft is None or current is None:
            raise AccessError("not_found", 404)
        expected_revision(current.revision, revision)
        expected_revision(current_draft.revision, draft_revision)
        if str(current.schema_id) != result["schema_id"]:
            raise AccessError("conflict", 409)
    return result


def report(fields, rows, progress, *, known_total=None):
    from .files import MAX_FILE_BYTES, write_xlsx

    items = []
    for item in observations(fields, rows):
        if len(items) >= 100000:
            raise AccessError("service_unavailable", 503)
        items.append({**item, "explanation": CODES[item["code"]][1]})
        if len(items) % 500 == 0:
            progress(len(items), known_total)
    names = [
        "code",
        "severity",
        "explanation",
        "row_id",
        "row_position",
        "source_row_number",
        "field_id",
        "column_number",
    ]
    columns = [{"id": n, "source_name": n, "retired": False} for n in names]
    progress(len(items), len(items))
    content = write_xlsx(
        columns,
        items,
        {"observation_count": len(items)},
        checkpoint=lambda _: progress(len(items), len(items)),
    )
    if len(content) > MAX_FILE_BYTES:
        raise AccessError("service_unavailable", 503)
    progress(len(items), len(items))
    return {"content": content}
