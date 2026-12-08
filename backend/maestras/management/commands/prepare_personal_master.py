"""Explicit local catalogue setup with an optional reviewed resource-only grant plan."""

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from access.errors import AccessError
from access.resource_services import plan_local_personal_access, provision_local_personal_access
from access.validation import identifier
from maestras.models import Maestra
from maestras.source_services import prepare_catalog


class Command(BaseCommand):
    help = "Prepara Personal vacío; las concesiones requieren un plan local explícito."

    def add_arguments(self, parser):
        for name in ("scope-id", "responsible-id", "actor-id"):
            parser.add_argument("--" + name, required=True)
        parser.add_argument("--register", action="store_true")
        parser.add_argument("--matrix-id")
        parser.add_argument("--grant-plan-sha256")

    def handle(self, *args, **options):
        matrix_id, approved = options["matrix_id"], options["grant_plan_sha256"]
        if approved and not matrix_id or options["register"] and matrix_id and not approved:
            raise CommandError("El registro con permisos requiere matriz y huella del plan.")
        try:
            with transaction.atomic():
                if matrix_id:
                    if identifier(options["actor_id"]) != identifier(options["responsible_id"]):
                        raise AccessError("permission_denied", 403)
                    # Scope and actor locks precede catalogue locks, including on replay.
                    plan = plan_local_personal_access(
                        options["scope_id"],
                        options["responsible_id"],
                        matrix_id,
                        lock=options["register"],
                    )
                    if not Maestra.objects.filter(
                        pk=matrix_id,
                        scope_id=options["scope_id"],
                        kind="matriz_unica",
                        responsibility_designations__responsible_id=options["responsible_id"],
                        responsibility_designations__ended_at__isnull=True,
                    ).exists():
                        raise AccessError("not_found", 404)
                    if options["register"] and approved != plan["plan_hash"]:
                        raise AccessError("conflict", 409)
                    if not options["register"]:
                        self.stdout.write(f"Plan Personal: {plan['plan_hash']}; sin cambios.")
                        return
                elif not options["register"]:
                    self.stdout.write("Plan: catálogo Personal diario de 39 columnas; sin cambios.")
                    return
                catalog_created = not Maestra.objects.filter(
                    scope_id=options["scope_id"],
                    kind="personal",
                    synthetic=False,
                ).exists()
                master = prepare_catalog(
                    options["scope_id"],
                    options["responsible_id"],
                    kind="personal",
                    name="Maestra Personal",
                    actor_id=options["actor_id"],
                )
                changes = 0
                if matrix_id:
                    changes = provision_local_personal_access(
                        options["scope_id"],
                        options["responsible_id"],
                        matrix_id,
                        master.pk,
                        expected_plan_hash=approved,
                        catalog_created=catalog_created,
                    )
        except AccessError:
            raise CommandError("No se pudo preparar Personal; revisa responsable y área.") from None
        self.stdout.write(
            f"Catálogo Personal preparado: {master.pk}; sin datos; {changes} concesiones nuevas."
        )
