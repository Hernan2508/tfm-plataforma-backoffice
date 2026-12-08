"""Link domain events to the common transactional audit trail."""

from access.audit import event

from .models import MasterEvent


def record_event(
    context, actor, master, action, *, draft=None, version=None, preview=None, details=None
):
    audit = event(context.audit(actor), action, scope_id=master.scope_id, details=details)
    return MasterEvent.objects.create(
        audit_id=audit.pk, master=master, draft=draft, version=version, preview=preview
    )
