"""Escaneo acotado de logs propios; no imprime secretos ni líneas completas."""

import json
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
secrets = set()
for name in (
    ".env",
    ".env.acceptance",
    ".env.bootstrap",
    ".env.bootstrap.acceptance",
    ".env.persistence",
):
    path = root / name
    if path.exists():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            key, _, value = line.partition("=")
            is_secret = key in (
                "POSTGRES_PASSWORD",
                "DJANGO_SECRET_KEY",
                "TFM_BOOTSTRAP_PASSWORD",
                "CHECK_PERSISTENCE_PASSWORD",
            ) or (key.startswith("CHECK_PERSISTENCE_") and key.endswith("_PASSWORD"))
            if is_secret and len(value) >= 15:
                secrets.add(value)


def collect_passwords(item):
    if isinstance(item, dict):
        for key, value in item.items():
            if key == "password" and isinstance(value, str) and len(value) >= 15:
                secrets.add(value)
            else:
                collect_passwords(value)
    elif isinstance(item, list):
        for value in item:
            collect_passwords(value)


for base in (root / ".fixtures", root / "tests/e2e/.fixtures"):
    if base.exists():
        for path in base.rglob("*.json"):
            collect_passwords(json.loads(path.read_text(encoding="utf-8-sig")))
checked = 0
for project in ("tfm-inc001-local", "tfm-inc001-acceptance"):
    for service in (
        "backend",
        "mail-worker",
        "frontend",
        "postgres",
        "redis",
        "mailpit",
    ):
        result = subprocess.run(
            ["docker", "logs", project + "-" + service + "-1"],
            capture_output=True,
            text=True,
            timeout=20,
        )
        if result.returncode:
            raise SystemExit(
                "No se pudo leer uno de los logs propios; revisión incompleta."
            )
        content = result.stdout + result.stderr
        if any(value in content for value in secrets):
            raise SystemExit(
                "Se detectó un secreto conocido en logs propios; no se imprimen sus valores."
            )
        checked += 1
print(
    f"Logs actuales de {checked} contenedores propios: sin coincidencias con {len(secrets)} secretos conocidos de configuración/fixtures. No acredita todos los errores futuros ni tokens no incluidos en la muestra."
)
