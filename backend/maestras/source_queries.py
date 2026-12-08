"""Bounded read-only source decoding; originals never become import staging."""

from access.errors import AccessError

from .authorization import master_access
from .files import read_table
from .models import SourceFile
from .source_storage import read_original
from .validation import active_fields


def source_record(context, master_id, source_id, capability="masters.read"):
    _, master = master_access(context, master_id, capability)
    source = SourceFile.objects.select_related("schema").filter(master=master, pk=source_id).first()
    if source is None:
        raise AccessError("not_found", 404)
    return source


def decode_source(source):
    headers, rows = read_table(read_original(source), source.format)
    fields = active_fields(source.schema.fields)
    if headers != [field["source_name"] for field in fields]:
        raise AccessError(
            "conflict", 409, "La estructura del original no coincide con el registro."
        )
    return source, fields, rows


def source_table(context, master_id, source_id, capability="masters.read"):
    return decode_source(source_record(context, master_id, source_id, capability))
