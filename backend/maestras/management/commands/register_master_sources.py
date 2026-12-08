"""Register an explicitly requested local source catalog, without grants or publication."""

from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from access.errors import AccessError
from maestras.source_services import prepare_catalog, register_source, source_period


class Command(BaseCommand):
    help = "Registro local explícito e idempotente de originales privados; no carga borradores ni concede permisos."

    def add_arguments(self, parser):
        parser.add_argument("--scope-id", required=True)
        parser.add_argument("--responsible-id", required=True)
        parser.add_argument("--actor-id", required=True)
        parser.add_argument("--source-root", required=True)
        parser.add_argument(
            "--register",
            action="store_true",
            help="Escribe el catálogo; sin este flag sólo comprueba nombres y tamaños.",
        )

    def handle(self, *args, **options):
        root = Path(options["source_root"]).resolve()
        if not root.is_dir():
            raise CommandError("Directorio local de fuentes no disponible.")
        folders = (
            ("01_Matriz_Unica", "matriz_unica", "Matriz Única"),
            ("02_Matriz_Back_Agrgupados", "backs_agrupados", "Backs Agrupados"),
        )
        plans = []
        try:
            for folder, kind, name in folders:
                directory = (root / folder).resolve()
                if not directory.is_relative_to(root) or not directory.is_dir():
                    raise CommandError("Falta una carpeta de fuentes requerida.")
                paths = sorted(directory.rglob("*.csv"))
                if not paths:
                    raise CommandError("No hay fuentes CSV reconocidas.")
                for path in paths:
                    if not path.resolve().is_relative_to(directory):
                        raise CommandError("Fuente fuera del directorio permitido.")
                    if path.stat().st_size > 16 * 1024 * 1024:
                        raise CommandError("Una fuente excede el límite de tamaño.")
                    plans.append((kind, name, path, source_period(path)))
            if not options["register"]:
                self.stdout.write(
                    f"Plan comprobado: {len(plans)} archivos; sin cambios ni concesiones."
                )
                return
            masters = {}
            for kind, name, path, period in plans:
                if kind not in masters:
                    masters[kind] = prepare_catalog(
                        options["scope_id"],
                        options["responsible_id"],
                        kind=kind,
                        name=name,
                        actor_id=options["actor_id"],
                    )
                register_source(masters[kind].pk, path, period, actor_id=options["actor_id"])
            self.stdout.write(
                f"Registro completado: {len(plans)} originales; sin concesiones, borradores ni publicaciones."
            )
        except AccessError:
            raise CommandError(
                "No se pudo registrar la fuente; revisa estructura, ámbito y configuración privada."
            ) from None
