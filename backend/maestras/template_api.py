"""Download a master-level CSV template without creating editable work."""

from django.http import HttpResponse

from access.http_helpers import operation_context

from .read_api import filters
from .template_services import csv_template


def download(request, data, master_id):
    filters(request, ())
    content = csv_template(operation_context(request), master_id)
    response = HttpResponse(content, content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="plantilla-maestra.csv"'
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response, 200
