"""Ejecutar con dependencias backend instaladas y PostgreSQL de pruebas.

Python tests/integration/run_django.py
Requiere mismas variables de configuración que backend (sin imprimirlas).
No sustituye PostgreSQL por SQLite ni permite --keepdb sobre la base operativa.
"""

import os
from pathlib import Path
import secrets
import sys

if (
    os.environ.get("DATABASE_HOST") not in ("127.0.0.1", "localhost")
    or os.environ.get("DATABASE_NAME") != "security_test"
):
    raise RuntimeError("Usar run-postgres.ps1: requiere base y servicios propios de QA")

root = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(root / "backend"), str(Path(__file__).parent)]
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
# Secreto efímero propio de este proceso de tests, sin credenciales predeterminadas.
os.environ["DJANGO_SECRET_KEY"] = secrets.token_urlsafe(48)
import django

django.setup()
from django.conf import settings
from django.test.runner import DiscoverRunner
from django.core.management import call_command

if settings.DATABASES["default"]["ENGINE"] != "django.db.backends.postgresql":
    raise RuntimeError("Aceptación requiere PostgreSQL real")
settings.ALLOWED_HOSTS = [*settings.ALLOWED_HOSTS, "testserver"]
settings.DATABASES["default"]["TEST"]["NAME"] = (
    "test_inc001_security_" + secrets.token_hex(6)
)
# El refactor debe conservar el esquema, no generar una migración por orden/estilo.
call_command("makemigrations", check=True, dry_run=True, verbosity=1)
sys.exit(
    bool(
        DiscoverRunner(verbosity=2, interactive=False).run_tests(
            [os.environ.get("INC001_TEST_LABEL", "django_scenarios")]
        )
    )
)
