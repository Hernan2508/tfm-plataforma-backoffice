"""Prepared, narrowly bound local transition; default invocation is read-only."""

from uuid import UUID, uuid4

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from access import clock
from access.audit import event
from access.authorization import ADMIN_CAPABILITIES, grants, lock_scopes
from access.context import audit_context
from access.models import Area, Membership, User
from access.session_services import revoke_sessions
from access.tokens import invalidate_links

ACCOUNT_ID = UUID("3915b3ca-6027-4625-9fc4-992fcbf4ccd1")
EXPECTED_SCOPES = {
    "COM": UUID("d3e5673d-7840-4c8e-bbe5-447069b1793b"),
    "STC": UUID("1465c39b-2c91-42a8-ae17-850acfea836c"),
}


class Command(BaseCommand):
    help = "Inspect the explicitly authorized COM/STC admin transition; --apply requires the coordinated backup window."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true")

    def handle(self, *args, **options):
        with transaction.atomic():
            if options["apply"]:
                lock_scopes([])
            users = User.objects.select_for_update() if options["apply"] else User.objects
            user = users.filter(
                pk=ACCOUNT_ID, email="bootstrap@tfm.test", status="active", archived_at__isnull=True
            ).first()
            if user is None:
                raise CommandError(
                    "La identidad/estado autorizado no coincide; revisar sin aplicar."
                )
            if user.scope_id not in EXPECTED_SCOPES.values():
                raise CommandError("Ámbito principal inesperado; revisar sin aplicar.")
            changes = []
            for code, scope_id in EXPECTED_SCOPES.items():
                area = Area.objects.filter(code=code, scope_id=scope_id).first()
                if area is None:
                    raise CommandError("Enlace área/ámbito inesperado; revisar sin aplicar.")
                capabilities = set(
                    grants(user)
                    .filter(scope_id=scope_id, resource__isnull=True, delegable=True)
                    .values_list("capability", flat=True)
                )
                if not ADMIN_CAPABILITIES <= capabilities:
                    raise CommandError(
                        "No se conserva la autoridad delegable prevista; revisar sin aplicar."
                    )
                member = Membership.objects.filter(
                    user=user, area=area, ended_at__isnull=True
                ).first()
                if member and member.role not in (None, "administrator"):
                    raise CommandError("Rol activo inesperado; revisar sin aplicar.")
                if member is None or member.role is None:
                    changes.append((area, member))
            self.stdout.write(
                f"Áreas comprobadas: 2; transiciones pendientes: {len(changes)}; modo: {'apply' if options['apply'] else 'read-only'}"
            )
            if not options["apply"] or not changes:
                return
            context = audit_context(user, uuid4())
            for area, member in changes:
                if member:
                    member.ended_at = member.updated_at = clock.now()
                    member.save(update_fields=["ended_at", "updated_at"])
                new = Membership.objects.create(
                    user=user, area=area, role="administrator", created_by=user
                )
                event(
                    context,
                    "membership.authorized.transition",
                    user,
                    scope_id=area.scope_id,
                    details={
                        "membership_id": str(new.pk),
                        "area_id": str(area.pk),
                        "role": "administrator",
                    },
                )
            user.access_revision += 1
            user.save(update_fields=["access_revision"])
            revoke_sessions(user)
            invalidate_links(user)
