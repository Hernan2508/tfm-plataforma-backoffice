"""Muestra complementaria HTTP legítima, 2 por categoría y flujo.

No vacía Redis ni cambia umbrales. 429/503 interrumpen con resumen de bloqueo.
"""

import argparse
import json
from pathlib import Path
from time import perf_counter
import statistics
import secrets
import random
from test_anonymous_http import LocalClient

p = argparse.ArgumentParser()
p.add_argument("--fixture", required=True)
args = p.parse_args()
profiles = json.loads(Path(args.fixture).read_text(encoding="utf-8"))["profiles"]
accounts = {
    "active": profiles["reader"]["email"],
    "inactive": profiles["inactive"]["email"],
    "pending": profiles["pending"]["email"],
    "missing": "timing-http-" + secrets.token_hex(8) + "@acceptance.test",
}
summary = {
    "method": "HTTP/SPA/PG/Redis reales; 2 muestras intercaladas por categoría; sin calentamiento excluido; sin alterar límites; semilla731",
    "limitations": "Muestra pequeña, latencia local y concurrencia no controladas; 8 solicitudes por flujo, inferior a30 login/10 reset por origen salvo consumo previo",
    "results": {},
}
for route in ("login", "password-reset/request"):
    values = {label: [] for label in accounts}
    responses = []
    order = list(accounts) * 2
    random.Random(731).shuffle(order)
    for label in order:
        client = LocalClient("http://127.0.0.1:15174")
        client.call("GET", "/auth/csrf")
        body = {"email": accounts[label]}
        if route == "login":
            body["password"] = secrets.token_urlsafe(32)
        start = perf_counter()
        status, data, _ = client.call("POST", "/auth/" + route, body, csrf=True)
        elapsed = (perf_counter() - start) * 1000
        if status in (429, 503):
            print(
                json.dumps(
                    {
                        "blocked": status,
                        "flow": route,
                        "samples_completed": sum(len(v) for v in values.values()),
                    }
                )
            )
            raise SystemExit(2)
        if status != (403 if route == "login" else 202):
            raise RuntimeError("Respuesta inesperada; contenido omitido")
        data.pop("correlation_id", None)
        responses.append(data)
        values[label].append(elapsed)
    summary["results"][route] = {
        label: {
            "n": len(v),
            "median_ms": round(statistics.median(v), 3),
            "min_ms": round(min(v), 3),
            "max_ms": round(max(v), 3),
        }
        for label, v in values.items()
    }
    summary["results"][route]["responses_uniform"] = all(
        r == responses[0] for r in responses
    )
print(json.dumps(summary, ensure_ascii=True))
