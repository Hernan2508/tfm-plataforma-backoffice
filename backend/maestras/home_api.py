"""Authenticated Home summary HTTP adapter."""

from access.http_helpers import operation_context

from .home_queries import home_summary
from .read_api import filters


def summary(request, data, master_id):
    filters(request, ())
    return home_summary(operation_context(request)), 200
