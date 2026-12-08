"""Public catalog enrichment; access keeps ownership of scoped resources."""

from uuid import UUID

from django.db.models import F

from access.context import resolve_actor
from access.queries import authorized_notice_recipient_ids, readable_master_ids

from .models import Maestra, MasterEvent, ResponsibilityDesignation


def latest_workload_source(context):
    from .workload_reads import latest

    return latest(context)


def authorize_workload_source(context, reference, *, export=False, lock=False):
    from .workload_reads import authorize

    return authorize(context, reference, export=export, lock=lock)


def visible_workload_sources(context):
    from .workload_reads import visible_references

    return visible_references(context)


def publication_notice_contexts(context, references):
    """Minimal verified metadata for the caller's existing publication notices, in one batch."""
    actor = resolve_actor(context)
    events = MasterEvent.objects.filter(
        pk__in=references,
        audit__action="master.version.publish",
        version__published_by_id=F("audit__actor_id"),
        version__master_id=F("master_id"),
        master_id__in=readable_master_ids(actor),
        master__scope_id=F("master__resource__scope_id"),
    ).values("audit_id", "master_id", "version_id", "version__period", "master__resource__name")
    result = {}
    for row in events:
        resource_id, target_url = references[row["audit_id"]]
        target = f"/masters/{row['master_id']}/versions/{row['version_id']}"
        if resource_id != row["master_id"] or target_url != target:
            continue
        result[row["audit_id"]] = {
            "master_id": str(row["master_id"]),
            "master_name": row["master__resource__name"],
            "period": row["version__period"],
            "version_id": str(row["version_id"]),
        }
    actor = resolve_actor(context)
    visible = set(readable_master_ids(actor).values_list("id", flat=True))
    return {key: value for key, value in result.items() if UUID(value["master_id"]) in visible}


def own_work_responsibilities(actor_id, readable_ids):
    return list(
        ResponsibilityDesignation.objects.filter(
            responsible_id=actor_id,
            ended_at__isnull=True,
            master_id__in=readable_ids,
            master__scope_id=F("master__resource__scope_id"),
        )
        .order_by("master_id")
        .values(
            "master_id", master_name=F("master__resource__name"), scope_id=F("master__scope_id")
        )
    )


def batch_body_limit():
    """Public adapter limit so access never imports private batch rules."""
    from .batch_rules import MAX_BATCH_BYTES

    return MAX_BATCH_BYTES


def has_current_responsibility(user_id):
    """Public read boundary used before administrative organization changes."""
    return ResponsibilityDesignation.objects.filter(
        responsible_id=user_id, ended_at__isnull=True
    ).exists()


def enrich_catalog(entries, *, actor_id=None):
    from .representations import master_detail

    masters = {str(m.pk): m for m in Maestra.objects.filter(pk__in=[e["id"] for e in entries])}
    return [
        master_detail(masters[e["id"]], e, actor_id=actor_id) if e["id"] in masters else e
        for e in entries
        if e["id"] not in masters or "masters.read" in e["capabilities"]
    ]


def operational_permission_resources(scope_ids):
    """Registered operational resources only; Access applies read/delegation authority."""
    return list(
        Maestra.objects.filter(
            synthetic=False, scope_id__in=scope_ids, scope_id=F("resource__scope_id")
        )
        .order_by("resource_id")
        .values(
            id=F("resource_id"), scope=F("scope_id"), name=F("resource__name"), kind_name=F("kind")
        )
    )


def publication_notice_recipients(event_id, resource_id, version_id):
    event = (
        MasterEvent.objects.select_related("master", "version", "audit")
        .filter(
            pk=event_id,
            master_id=resource_id,
            version_id=version_id,
            audit__action="master.version.publish",
            version__master_id=F("master_id"),
            version__published_by_id=F("audit__actor_id"),
            master__scope_id=F("master__resource__scope_id"),
        )
        .first()
    )
    if event is None:
        return []
    candidates = set(
        ResponsibilityDesignation.objects.filter(
            master_id=resource_id, ended_at__isnull=True
        ).values_list("responsible_id", flat=True)
    )
    candidates.add(event.audit.actor_id)
    return authorized_notice_recipient_ids(event.master.scope_id, resource_id, candidates)


# Explicit operations boundary; private master ORM stays in Maestras.


def authorize_job(*args, **kwargs):
    from .job_operations import authorize

    return authorize(*args, **kwargs)


def snapshot_job(*args, **kwargs):
    from .job_operations import snapshot

    return snapshot(*args, **kwargs)


def compute_job(*args, **kwargs):
    from .job_operations import compute

    return compute(*args, **kwargs)


def commit_job(*args, **kwargs):
    from .job_operations import commit

    return commit(*args, **kwargs)


def store_job_file(*args, **kwargs):
    from .source_storage import store_original

    return store_original(*args, **kwargs)


def read_job_file(*args, **kwargs):
    from .source_storage import read_original

    return read_original(*args, **kwargs)


def job_storage_root(*, create=True):
    from .source_storage import private_root

    return private_root(create=create)


def job_storage_usage():
    from .source_storage import private_root

    total = count = 0
    for path in private_root().iterdir():
        count += 1
        if count > 10000:
            return 2**63
        if path.is_file():
            total += path.stat().st_size
    return total


def retention_counts():
    from .models import Draft, ImportPreview, RowBatchReceipt, SourceFile, Version

    return {
        name: model.objects.count()
        for name, model in {
            "drafts": Draft,
            "versions": Version,
            "source_originals": SourceFile,
            "import_originals": ImportPreview,
            "row_batch_receipts": RowBatchReceipt,
        }.items()
    }


def job_targets(*args, **kwargs):
    from .job_visibility import targets

    return targets(*args, **kwargs)


def job_master_metadata(*args, **kwargs):
    from .job_visibility import masters

    return masters(*args, **kwargs)


def publication_notice_period_expression():
    """Verified immutable period for SQL grouping; no historical rows rewritten."""
    from django.db.models import CharField, OuterRef, Subquery, TextField, Value
    from django.db.models.functions import Cast, Concat

    events = MasterEvent.objects.filter(
        pk=OuterRef("event_id"),
        master_id=OuterRef("resource_id"),
        audit__action="master.version.publish",
        version__published_by_id=F("audit__actor_id"),
        version__master_id=F("master_id"),
        master__scope_id=F("master__resource__scope_id"),
    )
    events = events.annotate(
        notice_target=Concat(
            Value("/masters/"),
            Cast("master_id", TextField()),
            Value("/versions/"),
            Cast("version_id", TextField()),
            output_field=TextField(),
        )
    ).filter(notice_target=OuterRef("target_url"))
    return Subquery(events.values("version__period")[:1], output_field=CharField())
