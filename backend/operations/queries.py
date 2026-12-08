"""Owner/epoch list, set-filtered before counts and pages; no per-row authorization calls."""

from uuid import UUID

from django.db import transaction
from django.db.models import Case, CharField, Exists, OuterRef, Q, Subquery, When
from django.db.models.fields.json import KeyTextTransform, KeyTransform
from django.db.models.functions import Lower

from access.context import resolve_actor
from maestras.public import job_master_metadata, job_targets

from .models import OperationJob
from .services import dto


@transaction.atomic
def listing(context, number, kind=None, status=None):
    actor = resolve_actor(context, for_update=True)
    query = OperationJob.objects.filter(owner_id=actor.pk, actor_epoch=context.session_epoch)
    if kind:
        query = query.filter(kind=kind)
    if status:
        query = query.filter(status=status)
    query = query.alias(
        result_import_ref=Lower(KeyTextTransform("import_id", "result")),
        draft_ref=Lower(KeyTextTransform("draft_id", "context")),
        import_ref=Lower(KeyTextTransform("import_id", "context")),
        source_ref=Lower(KeyTextTransform("source_id", "context")),
        export_draft_ref=Lower(KeyTextTransform("draft_id", KeyTransform("context", "context"))),
        export_import_ref=Lower(KeyTextTransform("import_id", KeyTransform("context", "context"))),
        export_source_ref=Lower(KeyTextTransform("source_id", KeyTransform("context", "context"))),
        export_version_ref=Lower(
            KeyTextTransform("version_id", KeyTransform("context", "context"))
        ),
    )

    def target(kind, caps, ref):
        return job_targets(actor, kind, caps).filter(
            job_master=OuterRef("master_id"), job_reference=OuterRef(ref)
        )

    imports = target("draft", ["masters.import"], "draft_ref")
    previews = target("import", ["masters.import"], "import_ref").filter(
        job_draft_reference=OuterRef("draft_ref")
    )
    result_preview = target("import", ["masters.import"], "result_import_ref").filter(
        job_draft_reference=OuterRef("draft_ref")
    )
    edraft = target("draft", ["masters.export"], "export_draft_ref")
    epreview = target("import", ["masters.export", "masters.import"], "export_import_ref").filter(
        job_draft_reference=OuterRef("export_draft_ref")
    )
    esource = target("source", ["masters.export"], "export_source_ref")
    eversion = target("version", ["masters.export"], "export_version_ref")
    source = target("source", ["masters.import"], "source_ref")
    query = query.alias(
        source_period=Subquery(source.values("job_period")[:1]), source_ok=Exists(source)
    )
    import_with_source = imports.filter(job_period=OuterRef("source_period"))
    query = query.alias(
        import_ok=Exists(imports),
        import_source_ok=Exists(import_with_source),
        preview_ok=Exists(previews),
        edraft_ok=Exists(edraft),
        epreview_ok=Exists(epreview),
        esource_ok=Exists(esource),
        eversion_ok=Exists(eversion),
    )
    visible = (
        Q(kind="import", import_ok=True)
        & (Q(context__source_id__isnull=True) | Q(source_ok=True, import_source_ok=True))
    ) | Q(kind="validate", preview_ok=True)
    for name, flag in [
        ("draft", "edraft_ok"),
        ("import", "epreview_ok"),
        ("source", "esource_ok"),
        ("version", "eversion_ok"),
    ]:
        visible |= Q(kind="export", context__context__kind=name, **{flag: True})
    query = query.filter(visible).annotate(
        result_available=Exists(result_preview),
        master_name=Subquery(
            job_master_metadata(actor).filter(pk=OuterRef("master_id")).values("job_name")[:1]
        ),
        period_value=Case(
            When(kind="import", then=Subquery(imports.values("job_period")[:1])),
            When(kind="validate", then=Subquery(previews.values("job_period")[:1])),
            When(context__context__kind="draft", then=Subquery(edraft.values("job_period")[:1])),
            When(context__context__kind="import", then=Subquery(epreview.values("job_period")[:1])),
            When(context__context__kind="source", then=Subquery(esource.values("job_period")[:1])),
            default=Subquery(eversion.values("job_period")[:1]),
            output_field=CharField(),
        ),
    )
    count = query.count()
    start = (number - 1) * 20
    items = []
    for job in query.order_by("-created_at", "-id")[start : start + 20] if start < count else []:
        body = job.context
        if job.kind == "import":
            ref = {
                "kind": "draft",
                "draft_id": body["draft_id"],
                "expected_revision": body.get("expected_revision"),
            }
            if job.status == "succeeded" and job.result_available:
                ref = {
                    "kind": "import",
                    "draft_id": body["draft_id"],
                    "import_id": job.result["import_id"],
                    "expected_revision": None,
                    "expected_draft_revision": body.get("expected_revision"),
                }
        elif job.kind == "validate":
            ref = {
                "kind": "import",
                "draft_id": body["draft_id"],
                "import_id": body["import_id"],
                "expected_revision": body.get("expected_revision"),
                "expected_draft_revision": body.get("expected_draft_revision"),
            }
        else:
            ref = body["context"]
        if ref["kind"] in ("draft", "import"):
            ref = {**ref, "expected_revision": ref.get("expected_revision")}
            if ref["kind"] == "import":
                ref["expected_draft_revision"] = ref.get("expected_draft_revision")
        ref = {
            key: (str(UUID(value)) if key.endswith("_id") else value) for key, value in ref.items()
        }
        suffix = {
            "draft": f"drafts/{ref.get('draft_id')}",
            "import": f"drafts/{ref.get('draft_id')}/imports/{ref.get('import_id')}",
            "source": f"sources/{ref.get('source_id')}",
            "version": f"versions/{ref.get('version_id')}",
        }[ref["kind"]]
        items.append(
            {
                "job": dto(job),
                "master": {"id": str(job.master_id), "name": job.master_name},
                "period": job.period_value,
                "target_url": f"/masters/{job.master_id}/{suffix}",
                "context": ref,
                "purpose": body.get("purpose", "data"),
            }
        )
    return count, items
