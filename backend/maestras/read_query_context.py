"""Read snapshots locked in the same actor/master/draft/import order as writers."""

from dataclasses import dataclass

from access.errors import AccessError

from .authorization import master_access
from .models import Draft, ImportPreview, SourceFile, Version
from .source_queries import decode_source
from .validation import expected_revision, fingerprint


@dataclass
class ReadContext:
    actor: object
    master: object
    owner: object
    kind: str
    records: object

    @property
    def descriptor(self):
        return {
            "kind": self.kind,
            "id": str(self.owner.pk),
            "schema_id": str(self.owner.schema_id),
            "revision": self.owner.revision if self.kind in {"draft", "import"} else None,
        }

    @property
    def snapshot(self):
        return fingerprint(
            {
                "context": self.descriptor,
                "fields": self.owner.schema.fields,
                "source_sha256": self.owner.sha256 if self.kind == "source" else None,
            }
        )


def load_context(context, master_id, kind, ids, data):
    capability = "masters.import" if kind == "import" else "masters.read"
    actor, master = master_access(context, master_id, capability, write=True)
    if kind in {"draft", "import"}:
        draft = (
            Draft.objects.select_related("schema")
            .exclude(status="discarded")
            .select_for_update(of=("self",))
            .filter(master=master, pk=ids["draft_id"])
            .first()
        )
        if draft is None:
            raise AccessError("not_found", 404)
        owner = draft
        if kind == "import":
            owner = (
                ImportPreview.objects.select_related("schema")
                .exclude(status="discarded")
                .select_for_update(of=("self",))
                .filter(draft=draft, pk=ids["import_id"])
                .first()
            )
            if owner is None:
                raise AccessError("not_found", 404)
        expected_revision(owner.revision, data.get("expected_revision"))
        records = owner.rows.all()
        if kind == "import":
            records = records.filter(retired=False)
    elif kind == "version":
        owner = (
            Version.objects.select_related("schema")
            .filter(master=master, pk=ids["version_id"])
            .first()
        )
        if owner is None:
            raise AccessError("not_found", 404)
        records = owner.rows.all()
    else:
        owner = (
            SourceFile.objects.select_related("schema")
            .filter(master=master, pk=ids["source_id"])
            .first()
        )
        if owner is None:
            raise AccessError("not_found", 404)
        records = None
    return ReadContext(actor, master, owner, kind, records)


def revalidate(context, snapshot):
    master_access(
        context,
        snapshot.master.pk,
        "masters.import" if snapshot.kind == "import" else "masters.read",
    )


def decode_original(snapshot):
    _, fields, rows = decode_source(snapshot.owner)
    snapshot.records = [
        (index, {field["id"]: value for field, value in zip(fields, row, strict=True)})
        for index, row in enumerate(rows, start=2)
    ]
