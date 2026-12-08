"""Authorized master reads, filtered pagination and period-specific exports."""

from collections import defaultdict
from urllib.parse import urlencode

from django.db.models import TextField
from django.db.models.functions import Cast
from django.http import HttpResponse

from access.errors import AccessError
from access.http_helpers import operation_context
from access.queries import audit_summaries, list_masters
from access.validation import page_number

from . import representations as dto
from .authorization import can_discard, draft_access, import_access, master_access, version_access
from .files import write_xlsx
from .models import Draft, MasterEvent, SourceFile, Version
from .row_filters import column_filters, filter_queryset
from .validation import period_value


def route(request, name):
    return request.resolver_match.kwargs[name]


def filters(request, allowed):
    if set(request.GET) - set(allowed):
        raise AccessError("validation_error")
    if any(len(values) != 1 for _, values in request.GET.lists()):
        raise AccessError("validation_error")
    return {key: request.GET[key] for key in request.GET}


def paginate(
    request,
    records,
    serialize,
    *,
    allowed=(),
    identity_metadata=False,
    row_fields=None,
    period_kind=None,
):
    values = filters(request, ("page", "page_size", *allowed))
    try:
        number, size = page_number(values.get("page", "1")), int(values.get("page_size", "50"))
    except ValueError:
        raise AccessError("validation_error") from None
    if number < 1 or not 1 <= size <= 100:
        raise AccessError("validation_error")
    if "period" in values:
        records = records.filter(period=period_value(values["period"], period_kind))
    if "q" in values:
        query = values["q"].strip()
        if len(query) > 150 or "\x00" in query:
            raise AccessError("validation_error")
        records = records.annotate(search_values=Cast("values", TextField())).filter(
            search_values__icontains=query
        )
    if "issue" in values:
        issue = values["issue"]
        if issue not in {"all", "error", "warning"}:
            raise AccessError("validation_error")
        if issue != "all":
            records = records.filter(diagnostics__contains=[{"severity": issue}])
    if row_fields is not None:
        records = filter_queryset(records, column_filters(values.get("column_filters"), row_fields))
    count = records.count()
    entries = list(records[(number - 1) * size : number * size])
    identities = dto.metadata_identities(entries) if identity_metadata else None

    def link(page):
        return request.path + "?" + urlencode({**values, "page": page, "page_size": size})

    return {
        "count": count,
        "next": link(number + 1) if number * size < count else None,
        "previous": link(number - 1) if number > 1 else None,
        "results": [
            serialize(r, identities=identities) if identity_metadata else serialize(r)
            for r in entries
        ],
    }


def get_master(request, data, master_id):
    actor, master = master_access(operation_context(request), master_id)
    catalog = next(e for e in list_masters(operation_context(request)) if e["id"] == str(master.pk))
    return {
        **dto.master_detail(master, catalog, actor_id=actor.pk),
        "can_discard_draft": can_discard(actor, master, "masters.edit"),
        "can_discard_import": can_discard(actor, master, "masters.import"),
        "can_archive_source": can_discard(actor, master, "masters.edit"),
        "can_archive_version": can_discard(actor, master, "masters.edit"),
    }, 200


def get_responsibility(request, data, master_id):
    _, master = master_access(operation_context(request), master_id)
    return dto.responsibility(master), 200


def list_drafts(request, data, master_id):
    _, master = master_access(operation_context(request), master_id)
    return paginate(
        request,
        Draft.objects.filter(master=master)
        .exclude(status="discarded")
        .order_by("-created_at", "id"),
        dto.draft,
        allowed=("period",),
        period_kind=master.kind,
        identity_metadata=True,
    ), 200


def get_draft(request, data, master_id):
    _, _, value = draft_access(operation_context(request), master_id, route(request, "draft_id"))
    return dto.draft(value, detail=True), 200


def draft_rows(request, data, master_id):
    _, _, value = draft_access(operation_context(request), master_id, route(request, "draft_id"))
    return paginate(
        request,
        value.rows.order_by("pk"),
        lambda r: dto.row(r, value.schema.fields),
        allowed=("q", "column_filters"),
        row_fields=value.schema.fields,
    ), 200


def get_import(request, data, master_id):
    *_, value = import_access(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
    )
    return dto.preview(value), 200


def import_rows(request, data, master_id):
    *_, value = import_access(
        operation_context(request),
        master_id,
        route(request, "draft_id"),
        route(request, "import_id"),
    )
    return paginate(
        request,
        value.rows.filter(retired=False).order_by("source_row"),
        lambda r: dto.import_row(r, value.schema.fields),
        allowed=("q", "issue", "column_filters"),
        row_fields=value.schema.fields,
    ), 200


def list_versions(request, data, master_id):
    _, master = master_access(operation_context(request), master_id)
    return paginate(
        request,
        Version.objects.filter(master=master, archived_at__isnull=True).order_by(
            "-period", "-version_number"
        ),
        dto.version,
        allowed=("period",),
        period_kind=master.kind,
        identity_metadata=True,
    ), 200


def get_version(request, data, master_id):
    *_, value = version_access(operation_context(request), master_id, route(request, "version_id"))
    return dto.version(value, detail=True), 200


def version_rows(request, data, master_id):
    *_, value = version_access(operation_context(request), master_id, route(request, "version_id"))
    return paginate(
        request,
        value.rows.order_by("pk"),
        lambda r: dto.row(r, value.schema.fields),
        allowed=("q", "column_filters"),
        row_fields=value.schema.fields,
    ), 200


def periods(request, data, master_id):
    _, master = master_access(operation_context(request), master_id)
    filters(request, ())
    grouped = defaultdict(
        lambda: defaultdict(lambda: {"drafts": [], "versions": [], "sources": []})
    )
    for model, key, serialize in (
        (Draft, "drafts", dto.draft),
        (Version, "versions", dto.version),
        (SourceFile, "sources", dto.source),
    ):
        records = model.objects.filter(master=master)
        if model is Draft:
            records = records.exclude(status="discarded")
        else:
            records = records.filter(archived_at__isnull=True)
        values = list(records.order_by("period", "pk"))
        identities = dto.metadata_identities(values)
        for value in values:
            grouped[int(value.period[:4])][value.period][key].append(
                serialize(value, identities=identities)
            )
    return {
        "results": [
            {
                "year": year,
                "periods": [
                    {"period": period, **items} for period, items in sorted(months.items())
                ],
            }
            for year, months in sorted(grouped.items())
        ]
    }, 200


def sources(request, data, master_id):
    _, master = master_access(operation_context(request), master_id)
    filters(request, ())
    grouped = defaultdict(lambda: defaultdict(list))
    values = list(
        SourceFile.objects.filter(master=master, archived_at__isnull=True).order_by(
            "period", "name"
        )
    )
    identities = dto.metadata_identities(values)
    for value in values:
        grouped[int(value.period[:4])][value.period].append(
            dto.source(value, identities=identities)
        )
    return {
        "results": [
            {
                "year": year,
                "periods": [
                    {"period": period, "sources": items} for period, items in sorted(months.items())
                ],
            }
            for year, months in sorted(grouped.items())
        ]
    }, 200


def events(request, data, master_id):
    actor, master = master_access(operation_context(request), master_id)
    from .authorization import can_view_activity

    if not can_view_activity(actor.pk, master.scope_id):
        from access.errors import AccessError

        raise AccessError("not_found", 404)
    entries = MasterEvent.objects.filter(master=master).order_by("-occurred_at", "-audit_id")
    result = paginate(request, entries, lambda value: value)
    audits = {a["id"]: a for a in audit_summaries([e.pk for e in result["results"]])}

    def serialize(value):
        audit = audits[value.pk]
        return {
            "id": str(value.pk),
            "master_id": str(master.pk),
            **{
                key: str(audit[key]) if audit[key] is not None else None
                for key in ("actor_id", "correlation_id")
            },
            "action": audit["action"],
            "outcome": audit["outcome"],
            "occurred_at": audit["occurred_at"].isoformat(),
            "draft_id": str(value.draft_id) if value.draft_id else None,
            "version_id": str(value.version_id) if value.version_id else None,
            "import_id": str(value.preview_id) if value.preview_id else None,
        }

    result["results"] = [serialize(value) for value in result["results"]]
    return result, 200


def export(request, data, master_id):
    template = request.path.endswith("/template")
    if "version_id" in request.resolver_match.kwargs:
        *_, value = version_access(
            operation_context(request), master_id, route(request, "version_id"), "masters.export"
        )
        revision = value.source_revision
    else:
        *_, value = draft_access(
            operation_context(request),
            master_id,
            route(request, "draft_id"),
            "masters.import" if template else "masters.export",
        )
        revision = value.revision
    filters(request, ())
    content = write_xlsx(
        value.schema.fields,
        () if template else value.rows.order_by("pk").values_list("values", flat=True).iterator(),
        {
            "master_id": master_id,
            "schema_id": value.schema_id,
            "revision": revision,
            "period": value.period,
        },
    )
    response = HttpResponse(
        content, content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    response["Content-Disposition"] = 'attachment; filename="maestra.xlsx"'
    response["Cache-Control"] = "private, no-store"
    return response, 200
