import getpass
import os

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import Q

from access.errors import AccessError
from access.models import Area, AuditEvent, Grant, Master, Membership, Scope, User
from access.tokens import validate_new_password
from access.validation import account_email, display_name


class Command(BaseCommand):
    help = "Bootstrap sintético idempotente. --email .test; secreto por prompt o TFM_BOOTSTRAP_PASSWORD (nunca argumento). --scenarios crea cuentas pendientes sin contraseña compartida."

    def add_arguments(self, parser):
        parser.add_argument("--email", required=True)
        parser.add_argument("--scenarios", action="store_true")

    @transaction.atomic
    def handle(self, *args, **options):
        try:
            email = account_email(options["email"])
        except AccessError:
            raise CommandError("Solo correo sintético .test válido")
        scopes = [Scope.objects.get_or_create(name=n)[0] for n in settings.POLICY["scopes"]]
        list(Scope.objects.select_for_update().order_by("id"))
        masters = {
            scope.pk: Master.objects.get_or_create(
                scope=scope, name="Maestra sintética " + scope.name
            )[0]
            for scope in scopes
        }
        user = User.objects.filter(email=email).first()
        if user is None:
            areas = self.initial_areas(scopes)
            password = os.environ.get("TFM_BOOTSTRAP_PASSWORD") or getpass.getpass(
                "Contraseña inicial (oculta): "
            )
            candidate = User(
                email=email,
                display_name=display_name("Administrador bootstrap sintético"),
                scope=scopes[0],
            )
            try:
                validate_new_password(
                    candidate, {"new_password": password, "new_password_confirm": password}
                )
            except AccessError:
                raise CommandError("Contraseña inicial no válida")
            user = User.objects.create_user(
                email,
                password,
                display_name=candidate.display_name,
                scope=scopes[0],
                status="active",
            )
            for scope in scopes:
                membership = Membership.objects.create(
                    user=user, area=areas[scope.pk], role="administrator", created_by=user
                )
                for capability in settings.POLICY["capabilities"]:
                    Grant.objects.create(
                        user=user,
                        scope=scope,
                        resource=masters[scope.pk] if capability.startswith("masters.") else None,
                        capability=capability,
                        delegable=True,
                        granted_by=user,
                        reason="Bootstrap local explícito",
                    )
                AuditEvent.objects.create(
                    actor=user,
                    account=user,
                    scope=scope,
                    action="bootstrap.local",
                    outcome="success",
                    details={
                        "membership_id": str(membership.pk),
                        "area_id": str(membership.area_id),
                        "role": "administrator",
                    },
                )
        else:
            self.stdout.write(
                "Cuenta existente conservada: no se cambia contraseña, estado ni capacidades."
            )
        for scope in scopes:
            Master.objects.get_or_create(scope=scope, name="Maestra sintética " + scope.name)
        if options["scenarios"]:
            scenarios = {
                "admin-cuentas": [
                    "accounts.read",
                    "accounts.create",
                    "accounts.update",
                    "accounts.deactivate",
                    "accounts.reactivate",
                    "accounts.sessions.revoke",
                ],
                "autorizador": [
                    "capabilities.read",
                    "capabilities.grant",
                    "capabilities.revoke",
                    "masters.read",
                    "masters.edit",
                ],
                "lector": ["masters.read"],
                "editor": ["masters.read", "masters.edit"],
                "sin-facultades": [],
                "inactivo": [],
            }
            for prefix, capabilities in scenarios.items():
                account, created = User.objects.get_or_create(
                    email=prefix + "@tfm.test",
                    defaults={
                        "display_name": "Escenario " + prefix,
                        "scope": scopes[0],
                        "status": "inactive" if prefix == "inactivo" else "pending",
                    },
                )
                if created:
                    account.set_unusable_password()
                    account.save()
                    for capability in capabilities:
                        Grant.objects.create(
                            user=account,
                            scope=scopes[0],
                            resource=masters[scopes[0].pk]
                            if capability.startswith("masters.")
                            else None,
                            capability=capability,
                            delegable=prefix == "autorizador" and capability.startswith("masters."),
                            granted_by=user,
                            reason="Escenario sintético",
                        )
            self.stdout.write(
                "Escenarios pendientes creados. Reenviar invitación por API para fijar contraseña individual en Mailpit; inactivo requiere reactivación."
            )
        self.stdout.write(
            "Bootstrap terminado; IDs consultables por API. Ningún secreto se muestra."
        )

    def initial_areas(self, scopes):
        """Only the explicitly requested new local bootstrap account receives these roles."""
        if len(scopes) != 2 or scopes[0].pk == scopes[1].pk:
            raise CommandError("El bootstrap local requiere exactamente dos ámbitos distintos.")
        planned = []
        for code, scope in zip(("COM", "STC"), scopes, strict=True):
            matches = list(Area.objects.select_for_update().filter(Q(code=code) | Q(scope=scope)))
            if len(matches) > 1 or any(
                area.code != code or area.name != code or area.scope_id != scope.pk
                for area in matches
            ):
                raise CommandError(
                    "Enlace de área local incompatible; bootstrap revertido sin reasignar."
                )
            planned.append((code, scope, matches[0] if matches else None))
        return {
            scope.pk: area
            if area is not None
            else Area.objects.create(code=code, name=code, scope=scope)
            for code, scope, area in planned
        }
