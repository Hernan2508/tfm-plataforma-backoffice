"""Read-only source preview and safe spreadsheet export."""

from urllib.parse import urlencode
from uuid import uuid5

from django.http import HttpResponse

from access.errors import AccessError
from access.http_helpers import operation_context
from access.validation import page_number

from . import representations as dto
from .files import write_xlsx
from .read_api import filters, route
from .row_filters import MAX_FILTER_TEXT, column_filters, matches_source
from .source_queries import decode_source, source_record, source_table


def rows(request, data, master_id):
    values = filters(request, ("page", "page_size", "column_filters", "q"))
    try:
        number, size = page_number(values.get("page", "1")), int(values.get("page_size", "50"))
    except ValueError:
        raise AccessError("validation_error") from None
    if number < 1 or not 1 <= size <= 100:
        raise AccessError("validation_error")
    source = source_record(operation_context(request), master_id, route(request, "source_id"))
    columns = column_filters(values.get("column_filters"), source.schema.fields)
    query = values.get("q", "").strip()
    if len(query) > MAX_FILTER_TEXT or "\x00" in query:
        raise AccessError("validation_error")
    source, fields, records = decode_source(source)
    selected = [
        (index, row)
        for index, row in enumerate(records, start=2)
        if matches_source(row, fields, columns, query)
    ]
    count = len(selected)

    def link(page):
        return request.path + "?" + urlencode({**values, "page": page, "page_size": size})

    return {
        "source_id": str(source.pk),
        "schema": dto.schema(source.schema),
        "count": count,
        "next": link(number + 1) if number * size < count else None,
        "previous": link(number - 1) if number > 1 else None,
        "results": [
            {
                "id": str(uuid5(source.pk, str(index))),
                "source_row_number": index,
                "values": {field["id"]: value for field, value in zip(fields, row, strict=True)},
            }
            for index, row in selected[(number - 1) * size : number * size]
        ],
    }, 200


def export(request, data, master_id):
    filters(request, ())
    source, fields, records = source_table(
        operation_context(request), master_id, route(request, "source_id"), "masters.export"
    )
    content = write_xlsx(
        fields,
        ({field["id"]: value for field, value in zip(fields, row, strict=True)} for row in records),
        {
            "master_id": master_id,
            "schema_id": source.schema_id,
            "period": source.period,
            "source_id": source.pk,
            "sha256": source.sha256,
        },
    )
    response = HttpResponse(
        content, content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    response["Content-Disposition"] = 'attachment; filename="fuente.xlsx"'
    response["Cache-Control"] = "private, no-store"
    return response, 200
