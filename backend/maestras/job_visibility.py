"""Public set-based job visibility primitives; no Operations ORM dependency."""

from django.db.models import F, TextField
from django.db.models.functions import Cast, Lower

from access.queries import authorized_master_ids

from .models import Draft, ImportPreview, Maestra, SourceFile, Version


def targets(actor, kind, capabilities):
    model = {"draft": Draft, "import": ImportPreview, "version": Version, "source": SourceFile}[
        kind
    ]
    prefix = "draft__master" if kind == "import" else "master"
    query = model.objects.filter(**{prefix + "__scope_id": F(prefix + "__resource__scope_id")})
    for cap in {"masters.read", *capabilities}:
        query = query.filter(**{prefix + "_id__in": authorized_master_ids(actor, cap)})
    return query.annotate(
        job_reference=Lower(Cast("pk", TextField())),
        job_master=F(prefix + "_id"),
        job_draft_reference=Lower(Cast("draft_id" if kind == "import" else "pk", TextField())),
        job_period=F("draft__period" if kind == "import" else "period"),
    )


def masters(actor):
    return Maestra.objects.filter(
        pk__in=authorized_master_ids(actor, "masters.read"), scope_id=F("resource__scope_id")
    ).annotate(job_name=F("resource__name"))
