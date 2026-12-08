"""Header-only CSV templates from the same schema used for an empty draft."""

from django.db import transaction

from access.audit import audited_operation
from access.authorization import require
from access.errors import AccessError

from .authorization import master_access
from .events import record_event
from .job_operations import safe_csv
from .validation import active_fields, fields_from_headers


@audited_operation("master.template.download")
@transaction.atomic
def csv_template(context, master_id):
    actor, master = master_access(context, master_id, "masters.edit", write=True)
    require(actor, "masters.import", master.scope_id, master.pk, hidden=True)
    schema = master.initial_schema
    if schema is None:
        raise AccessError("conflict", 409, "La maestra requiere un esquema inicial.")
    selected = active_fields(schema.fields)
    # Reuse the import schema bounds and required keys, then the safe CSV renderer.
    fields_from_headers(master.pk, master.kind, [field["source_name"] for field in selected])
    if any("\x00" in field["source_name"] for field in selected):
        raise AccessError("validation_error", 400, "Cabeceras incompatibles con la maestra.")
    content = safe_csv(selected, ())
    record_event(
        context,
        actor,
        master,
        "master.template.download",
        details={"schema_id": str(schema.pk), "format": "csv", "column_count": len(selected)},
    )
    return content
