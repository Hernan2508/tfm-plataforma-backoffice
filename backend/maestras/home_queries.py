"""Personal, bounded metadata summaries with fresh actor and grant checks."""

from django.db.models import F, Q
from django.db.models.functions import Coalesce

from access.context import resolve_actor
from access.errors import AccessError
from access.queries import authorized_master_ids, master_names, master_work_access_state

from .models import Draft, ImportPreview, Maestra, ResponsibilityDesignation, Version


def access_state(context):
    actor = resolve_actor(context)
    responsibilities = tuple(
        ResponsibilityDesignation.objects.filter(responsible=actor, ended_at__isnull=True)
        .order_by("pk")
        .values_list("pk", "master_id")
    )
    readable = tuple(
        Maestra.objects.filter(
            pk__in=authorized_master_ids(actor, "masters.read"), scope_id=F("resource__scope_id")
        )
        .order_by("pk")
        .values_list("pk", flat=True)
    )
    return actor, (master_work_access_state(actor), responsibilities, readable)


def compact(summary):
    return {key: summary[key] for key in ("row_count", "error_count", "warning_count", "is_valid")}


def collect(actor, state):
    readable = Maestra.objects.filter(pk__in=state[2])
    editable = authorized_master_ids(actor, "masters.edit")
    publishable = authorized_master_ids(actor, "masters.publish")
    responsible = [master_id for _, master_id in state[1]]
    drafts = Draft.objects.filter(status="draft", master_id__in=readable).filter(
        Q(created_by=actor, master_id__in=editable)
        | (
            Q(master_id__in=responsible)
            & (Q(master_id__in=editable) | Q(master_id__in=publishable))
        )
    )
    imports = ImportPreview.objects.filter(
        created_by=actor,
        status="preview",
        draft__status="draft",
        draft__master_id__in=readable,
    ).filter(draft__master_id__in=authorized_master_ids(actor, "masters.import"))
    versions = Version.objects.filter(master_id__in=readable, archived_at__isnull=True)
    result = {
        "readable_masters_total": readable.count(),
        "drafts": {"total": drafts.count(), "items": []},
        "imports": {"total": imports.count(), "items": []},
        "recent_versions": {"total": versions.count(), "items": []},
    }
    draft_page = list(
        drafts.annotate(activity=Coalesce("updated_at", "created_at"))
        .order_by("-activity", "-pk")
        .values(
            "id",
            "master_id",
            "period",
            "revision",
            "validated_revision",
            "validation_summary",
            "created_at",
            "updated_at",
            "created_by_id",
        )[:3]
    )
    import_page = list(
        imports.order_by("-created_at", "-pk").values(
            "id",
            "draft_id",
            "draft__master_id",
            "draft__period",
            "revision",
            "draft_revision",
            "draft__revision",
            "summary",
            "created_at",
        )[:3]
    )
    version_page = list(
        versions.order_by("-published_at", "-pk").values(
            "id", "master_id", "period", "version_number", "published_at"
        )[:3]
    )
    names = master_names(
        {item["master_id"] for item in draft_page + version_page}
        | {item["draft__master_id"] for item in import_page}
    )

    def base(item, kind, master_id, period):
        return {
            "id": str(item["id"]),
            "master_id": str(master_id),
            "master_name": names[master_id],
            "period": period,
            "target": {"kind": kind, "master_id": str(master_id), kind + "_id": str(item["id"])},
        }

    for item in draft_page:
        value = base(item, "draft", item["master_id"], item["period"])
        value.update(
            {
                key: item[key]
                for key in ("revision", "validated_revision", "created_at", "updated_at")
            }
        )
        value["validation_summary"] = compact(item["validation_summary"])
        value["relationship"] = "creator" if item["created_by_id"] == actor.pk else "responsible"
        result["drafts"]["items"].append(value)
    for item in import_page:
        value = base(item, "import", item["draft__master_id"], item["draft__period"])
        value.update({key: item[key] for key in ("revision", "draft_revision", "created_at")})
        value["draft_id"] = str(item["draft_id"])
        value["target"]["draft_id"] = str(item["draft_id"])
        value["is_stale"] = item["draft_revision"] != item["draft__revision"]
        value["validation_summary"] = compact(item["summary"])
        result["imports"]["items"].append(value)
    for item in version_page:
        value = base(item, "version", item["master_id"], item["period"])
        value.update({key: item[key] for key in ("version_number", "published_at")})
        result["recent_versions"]["items"].append(value)
    return result


def home_summary(context):
    # Recompute once on a concurrent revocation/designation change. Never return stale authority.
    for _ in range(2):
        actor, state = access_state(context)
        result = collect(actor, state)
        _, final_state = access_state(context)
        if state == final_state:
            return result
    raise AccessError("service_unavailable", 503, "Los permisos cambiaron; vuelve a consultar.")
