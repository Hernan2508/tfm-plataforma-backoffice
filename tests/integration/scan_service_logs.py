"""Scanner de aceptación. Nunca imprimir logs, respuestas ni valores buscados.

Python scan_service_logs.py --fixture archivo_ignorado.json
Lee solo DJANGO_SECRET_KEY/POSTGRES_PASSWORD necesarios dentro del scanner.
No altera ni elimina logs; SMTP error/Redis error se prueban en log_security.
"""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import secrets
import urllib.parse
import urllib.request
import re
import base64
import time
from test_anonymous_http import LocalClient

parser = argparse.ArgumentParser()
parser.add_argument("--fixture", required=True)
args = parser.parse_args()
fixture = json.loads(Path(args.fixture).read_text(encoding="utf-8"))
prefix = "tfm-inc001-acceptance-"


def docker(*arguments, source=None):
    result = subprocess.run(
        ["docker", *arguments], input=source, text=True, capture_output=True, timeout=20
    )
    if result.returncode:
        raise RuntimeError("No se pudo completar inspección acotada de aceptación")
    return result.stdout + result.stderr


needles = [(p["password"], "synthetic_password") for p in fixture["profiles"].values()]
environment = json.loads(
    docker(
        "exec",
        prefix + "backend-1",
        "python",
        "-c",
        "import os,json; print(json.dumps({k:os.environ.get(k,'') for k in ['DJANGO_SECRET_KEY','POSTGRES_PASSWORD']}))",
    )
)
needles.extend((value, "environment_secret") for value in environment.values() if value)
source = """import os,json,django
os.environ.setdefault('DJANGO_SETTINGS_MODULE','config.settings');django.setup()
from access.models import User
print(json.dumps(list(User.objects.filter(email__startswith=%s).values_list('password',flat=True))))
""" % repr("security-" + fixture["run_id"])
needles.extend(
    (value, "password_hash")
    for value in json.loads(
        docker("exec", "-i", prefix + "backend-1", "python", "-", source=source)
    )
    if value and not value.startswith("!")
)
client = LocalClient("http://127.0.0.1:15174")
client.call("GET", "/auth/csrf")
needles.extend((c.value, "csrf_cookie") for c in client.jar)
response_corpus = []
token = secrets.token_urlsafe(48)
wrong = secrets.token_urlsafe(32)
needles.extend([(token, "synthetic_token"), (wrong, "synthetic_password")])
for route, body, csrf in [
    (
        "/auth/login",
        {"email": fixture["profiles"]["empty"]["email"], "password": wrong},
        True,
    ),
    (
        "/auth/password-reset/request",
        {"email": fixture["profiles"]["empty"]["email"]},
        True,
    ),
    (
        "/auth/password-reset/confirm",
        {"token": token, "new_password": wrong, "new_password_confirm": wrong},
        True,
    ),
    (
        "/auth/login",
        {"email": fixture["profiles"]["empty"]["email"], "password": wrong},
        False,
    ),
]:
    status, payload, headers = client.call("POST", route, body, csrf=csrf)
    response_corpus.append((route, json.dumps(payload)))
status, payload, _ = client.call(
    "POST",
    "/auth/login",
    {
        "email": fixture["profiles"]["empty"]["email"],
        "password": fixture["profiles"]["empty"]["password"],
    },
    csrf=True,
)
if status != 200:
    raise RuntimeError(
        "Login propio no disponible para scanner; comprobar límites/entorno"
    )
needles.extend(
    (c.value, "session_cookie" if c.name == "tfm_sessionid" else "csrf_cookie")
    for c in client.jar
)
response_corpus.append(("/auth/me", json.dumps(client.call("GET", "/auth/me")[1])))
# Enlaces/tokens reales de mensajes propios, leídos solo dentro del scanner.
mail_url = "http://127.0.0.1:18026"
query = urllib.parse.urlencode({"query": "to:" + fixture["profiles"]["empty"]["email"]})
deadline = time.monotonic() + 20
while True:
    inbox = json.load(
        urllib.request.urlopen(mail_url + "/api/v1/search?" + query, timeout=10)
    )
    if inbox.get("messages") or time.monotonic() >= deadline:
        break
    time.sleep(0.25)  # Espera de capturador asíncrono; fuera del estudio de tiempos.
for message in inbox.get("messages", []):
    detail = json.load(
        urllib.request.urlopen(
            mail_url + "/api/v1/message/" + message["ID"], timeout=10
        )
    )
    for link in re.findall(r"https?://[^\s]+#token=[^\s]+", detail.get("Text", "")):
        needles.append((link, "delivered_link"))
        token_value = urllib.parse.parse_qs(urllib.parse.urlparse(link).fragment).get(
            "token", [""]
        )[0]
        if token_value:
            needles.append((token_value, "delivered_token"))
variants = []
for value, category in needles:
    variants.extend(
        (candidate, category)
        for candidate in {
            value,
            urllib.parse.quote(value, safe=""),
            json.dumps(value)[1:-1],
            base64.b64encode(value.encode()).decode(),
        }
        if candidate
    )
needles = variants
failures = []
for scenario, content in response_corpus:
    for value, category in needles:
        if value and value in content:
            failures.append({"source": "api", "scenario": scenario, "class": category})
services = ("backend", "mail-worker", "frontend", "postgres", "redis", "mailpit")
sizes = {}
for service in services:
    content = docker("logs", "--since", "60m", prefix + service + "-1")
    sizes[service] = len(content.encode())
    for value, category in needles:
        if value and value in content:
            failures.append({"service": service, "class": category})
    # Patrones de credenciales, no nombres genéricos de campos ni mensajes CSRF.
    for name, pattern in [
        ("authorization", r"Authorization\s*:\s*(?:Bearer|Basic)\s+\S+"),
        (
            "cookie_header",
            r"(?:Cookie|Set-Cookie)\s*:[^\r\n]*(?:tfm_sessionid|tfm_csrftoken)=",
        ),
        ("password_hash", r"pbkdf2_sha256\$\d+\$[^\s]+"),
        ("bearer_link", r"#token=[A-Za-z0-9_-]{20,}"),
    ]:
        if re.search(pattern, content, re.I):
            failures.append({"service": service, "class": name})
failures = [
    dict(items)
    for items in sorted({tuple(sorted(failure.items())) for failure in failures})
]
print(
    json.dumps(
        {
            "criterion": "SEG-ACC-004/CA-ACC-009",
            "services_scanned": sizes,
            "api_scenarios": len(response_corpus),
            "secret_classes": sorted(set(c for _, c in needles)),
            "own_delivered_messages": len(inbox.get("messages", [])),
            "failures": failures,
            "scope": "últimos 60 minutos; secretos propios y entorno necesario; sin volcado ni borrado",
        },
        ensure_ascii=True,
    )
)
sys.exit(bool(failures))
