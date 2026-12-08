"""CSV registration adapts the source-only result, preserving legacy preparation."""

from access.http_helpers import operation_context

from . import representations as dto
from .csv_source_services import register_csv


def register(request, data, master_id):
    content = data.pop("_content")
    name = data.pop("_name")
    result = register_csv(operation_context(request), master_id, data, content=content, name=name)
    if result["status"] != "registered":
        return result, 200
    return {**result, "source": dto.source(result["source"])}, 201
