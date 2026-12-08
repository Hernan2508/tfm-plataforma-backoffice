"""Register validated immutable CSV sources without editable staging or publication."""

from hashlib import sha256
from unicodedata import category
from uuid import uuid4, uuid5

from django.db import transaction

from access import clock
from access.audit import audited_operation, event
from access.authorization import require
from access.errors import AccessError
from access.validation import identifier
from operations.public import previous_receipt, record_receipt

from .authorization import master_access
from .csv_preparation_rules import inspect_csv, rejection
from .events import record_event
from .models import SourceFile
from .observation_summary import present_observation_summary, validation_counts
from .source_storage import discard_new_original, read_original, store_original
from .validation import expected_revision, fingerprint, period_value

OPERATION = "registerMasterCsvSource"


def safe_name(value):
    if not isinstance(value, str):
        raise AccessError("validation_error")
    name = value.replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(character for character in name if not category(character).startswith("C"))
    if not name.lower().endswith(".csv"):
        raise AccessError("validation_error", 400, "Selecciona un archivo CSV.")
    return (name[:-4].strip(" .") or "fuente")[:251] + ".csv"


def authorized_target(context, master_id):
    actor, master = master_access(context, master_id, "masters.import", write=True)
    require(actor, "masters.edit", master.scope_id, master.pk, hidden=True)
    if master.initial_schema_id is None:
        raise AccessError("conflict", 409, "La maestra requiere un esquema inicial.")
    return actor, master


def replay(actor, master, data, payload):
    receipt = previous_receipt(actor.pk, OPERATION, data["request_id"], payload)
    if receipt is None:
        return None
    source = SourceFile.objects.filter(
        pk=receipt["source_id"], master=master, registered_by=actor
    ).first()
    if source is None:
        raise AccessError("not_found", 404)
    if source.archived_at is not None or source.status != "available":
        raise AccessError("conflict", 409, "La fuente registrada ya no está disponible.")
    # A successful receipt must still refer to the same readable immutable original.
    read_original(source)
    return {
        "status": "registered",
        "source": source,
        "master_revision": master.revision,
        "summary": receipt["summary"],
        "observation_summary": receipt["observation_summary"],
    }


def check_duplicate(master, period, digest):
    if SourceFile.objects.filter(master=master, period=period, sha256=digest).exists():
        raise AccessError(
            "conflict", 409, "Este archivo ya está registrado o retirado para el periodo elegido."
        )


@audited_operation("master.source.register")
def register_csv(context, master_id, data, *, content, name):
    data = {
        **data,
        "period": period_value(data["period"]),
        "request_id": str(identifier(data["request_id"])),
        "acknowledge_warnings": data.get("acknowledge_warnings", False),
    }
    if type(data["acknowledge_warnings"]) is not bool or not isinstance(content, bytes):
        raise AccessError("validation_error")
    name = safe_name(name)
    digest = sha256(content).hexdigest()
    payload = {**data, "master_id": str(master_id), "name": name, "content_sha256": digest}
    with transaction.atomic():
        actor, master = authorized_target(context, master_id)
        period_value(data["period"], master.kind)
        if previous := replay(actor, master, data, payload):
            return previous
        expected_revision(master.revision, data["expected_revision"])
        check_duplicate(master, data["period"], digest)
        schema = master.initial_schema
        schema_hash = fingerprint(schema.fields)
    # Invalid files and unacknowledged warnings never write models or private binaries.
    rows, summary, diagnostics = inspect_csv(content, schema.fields, data["period"])
    original_path = None
    try:
        with transaction.atomic():
            actor, master = authorized_target(context, master_id)
            period_value(data["period"], master.kind)
            if previous := replay(actor, master, data, payload):
                return previous
            expected_revision(master.revision, data["expected_revision"])
            check_duplicate(master, data["period"], digest)
            if (
                master.initial_schema_id != schema.pk
                or fingerprint(master.initial_schema.fields) != schema_hash
            ):
                raise AccessError(
                    "conflict", 409, "La plantilla cambió; descarga la versión actual."
                )
            if not summary["is_valid"] or (
                summary["warning_count"] and not data["acknowledge_warnings"]
            ):
                result = rejection(summary, diagnostics, rows, schema.fields)
                if summary["is_valid"]:
                    result["status"] = "review_required"
                else:
                    event(
                        context.audit(actor),
                        "master.source.register",
                        outcome="validation_error",
                        scope_id=master.scope_id,
                    )
                return result
            source_id = uuid4()
            row_ids = {str(row.row_id): str(uuid5(source_id, str(row.source_row))) for row in rows}
            stable_diagnostics = [
                {**item, "row_ids": [row_ids[row] for row in item["row_ids"]]}
                for item in diagnostics
            ]
            original_path, stored_digest = store_original(content, "csv")
            source = SourceFile.objects.create(
                id=source_id,
                master=master,
                name=name,
                period=data["period"],
                original_period=data["period"].replace("-", ""),
                sha256=stored_digest,
                format="csv",
                original_path=original_path,
                schema=schema,
                status="available",
                row_count=len(rows),
                diagnostics=stable_diagnostics,
                registered_by=actor,
                registered_at=clock.now(),
            )
            master.revision += 1
            master.save(update_fields=["revision"])
            record_event(
                context,
                actor,
                master,
                "master.source.register",
                details={"resource_id": str(source.pk)},
            )
            result = {
                "source_id": str(source.pk),
                "summary": validation_counts(summary),
                "observation_summary": present_observation_summary(summary),
            }
            record_receipt(actor.pk, OPERATION, data["request_id"], payload, result)
        return {
            "status": "registered",
            "source": source,
            "master_revision": master.revision,
            "summary": result["summary"],
            "observation_summary": result["observation_summary"],
        }
    except Exception:
        if original_path is not None:
            discard_new_original(original_path)
        raise
