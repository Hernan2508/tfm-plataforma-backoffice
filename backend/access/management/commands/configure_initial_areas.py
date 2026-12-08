"""One initial COM/STC mapping, with explicit UUIDs and no permission provisioning."""

from uuid import uuid4

from django.core.management.base import BaseCommand, CommandError

from access.area_services import configure_areas
from access.context import OperationContext
from access.errors import AccessError
from access.models import User
from access.validation import identifier


class Command(BaseCommand):
    help = "Configura COM/STC y membresías role=null; lectura por defecto, sin cambiar Grants/Scope/identidad."

    def add_arguments(self, parser):
        parser.add_argument("--com-scope-id", required=True)
        parser.add_argument("--stc-scope-id", required=True)
        parser.add_argument("--actor-id", required=True)
        parser.add_argument(
            "--reason",
            required=True,
            help="Motivo o referencia de aprobación, sin secretos ni datos personales.",
        )
        mode = parser.add_mutually_exclusive_group()
        mode.add_argument("--apply", action="store_true")
        mode.add_argument(
            "--dry-run",
            action="store_true",
            help="Lectura explícita; también es el modo predeterminado.",
        )

    def handle(self, *args, **options):
        try:
            actor = (
                User.objects.filter(pk=identifier(options["actor_id"]), status="active")
                .only("id", "session_epoch")
                .first()
            )
            if actor is None:
                raise AccessError("permission_denied", 403)
            result = configure_areas(
                OperationContext(actor.pk, actor.session_epoch, uuid4()),
                com_scope_id=options["com_scope_id"],
                stc_scope_id=options["stc_scope_id"],
                reason=options["reason"],
                apply=options["apply"],
            )
        except AccessError as error:
            raise CommandError(f"{error.code}: {error.message}") from None
        except Exception as error:
            raise CommandError(
                f"Configuración revertida o no iniciada: {type(error).__name__}."
            ) from None
        self.stdout.write(str(result))
