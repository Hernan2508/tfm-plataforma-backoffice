"""POST read adapters: bounded bodies, existing CSRF/auth, no domain mutation events."""

from access.errors import AccessError
from access.http_helpers import operation_context

from .read_query_services import execute_read


def handler(kind, *, facets=False):
    def query(request, data, master_id):
        if request.GET:
            raise AccessError("validation_error")
        return execute_read(
            operation_context(request),
            master_id,
            kind,
            request.resolver_match.kwargs,
            data,
            facets=facets,
        ), 200

    return query


HANDLERS = {
    f"queryMaster{kind.title()}{suffix}": handler(kind, facets=suffix == "ColumnValues")
    for kind in ("draft", "version", "import", "source")
    for suffix in ("Rows", "ColumnValues")
}
