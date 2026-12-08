"""Explicit private HTTPS opt-in for a separate instance; no proxy-header trust."""

import re

from django.core.exceptions import ImproperlyConfigured

LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
PRIVATE_ORIGIN = re.compile(rf"https://(?P<host>{LABEL}\.{LABEL}\.ts\.net)")


def private_origin_host(origin, public_base_url, *, debug, direct_ip, allowed_hosts, csrf_origins):
    if origin == "":
        return None
    match = PRIVATE_ORIGIN.fullmatch(origin) if isinstance(origin, str) else None
    if match is None:
        raise ImproperlyConfigured(
            "ACCESS_PRIVATE_HTTPS_ORIGIN requiere un origen HTTPS canónico machine.tailnet.ts.net sin puerto ni ruta"
        )
    host = match.group("host")
    if public_base_url != origin:
        raise ImproperlyConfigured(
            "PUBLIC_BASE_URL debe coincidir exactamente con ACCESS_PRIVATE_HTTPS_ORIGIN"
        )
    if debug is not False or direct_ip is not False:
        raise ImproperlyConfigured(
            "El perfil privado requiere DEBUG=false y ACCESS_SESSION_DIRECT_IP=false"
        )
    if (
        not isinstance(allowed_hosts, (list, tuple))
        or len(allowed_hosts) != 3
        or not all(isinstance(value, str) for value in allowed_hosts)
        or set(allowed_hosts) != {host, "localhost", "127.0.0.1"}
    ):
        raise ImproperlyConfigured(
            "El perfil privado requiere exclusivamente su host exacto, localhost y 127.0.0.1"
        )
    if not isinstance(csrf_origins, (list, tuple)) or list(csrf_origins) != [origin]:
        raise ImproperlyConfigured(
            "El perfil privado requiere exclusivamente su origen HTTPS exacto en CSRF_TRUSTED_ORIGINS"
        )
    return host
