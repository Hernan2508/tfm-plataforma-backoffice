"""Valida respuestas de aceptación recibidas por stdin; nunca imprime valores."""

import base64
import binascii
import json
import sys
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

spec = json.loads(Path("/contracts/access.openapi.json").read_text())
responses = json.load(sys.stdin)
for item in responses:
    response = spec["paths"][item["path"]][item["method"]]["responses"].get(
        str(item["status"])
    )
    if response is None:
        raise SystemExit(
            f"Estado no contratado: {item['method']} {item['path']} {item['status']}"
        )
    content = response.get("content", {})
    media_type = item.get("content_type", "application/json").split(";", 1)[0].strip()
    if content and media_type not in content:
        raise SystemExit("Tipo de contenido no contratado")
    schema = content.get(media_type, {}).get("schema")
    if schema and schema.get("format") == "binary":
        if item.get("body_encoding") != "base64":
            raise SystemExit("Respuesta binaria requiere body_encoding base64")
        try:
            payload = base64.b64decode(item["body"], validate=True)
        except (ValueError, TypeError, binascii.Error):
            raise SystemExit("Respuesta binaria inválida")
        if media_type == "image/jpeg" and (
            len(payload) > 131072
            or not payload.startswith(b"\xff\xd8")
            or not payload.endswith(b"\xff\xd9")
        ):
            raise SystemExit("Respuesta JPEG inválida o supera el límite contratado")
        continue
    if schema:
        schema = dict(schema, components=spec["components"])
        if not Draft202012Validator(schema, format_checker=FormatChecker()).is_valid(
            item["body"]
        ):
            raise SystemExit(
                f"Respuesta inválida: {item['method']} {item['path']} {item['status']}"
            )
    elif item["body"] is not None:
        raise SystemExit("Respuesta sin contenido recibió un cuerpo")
print(f"Respuestas OpenAPI válidas: {len(responses)}; sin valores sensibles en salida.")
