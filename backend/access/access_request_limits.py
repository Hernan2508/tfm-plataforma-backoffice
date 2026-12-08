"""Independent Redis admission controls; email suppression never reveals existence."""

import redis
from django.conf import settings

from .access_request_rules import fingerprint
from .errors import AccessError
from .rate_limits import LIMIT_SCRIPT


def public_limits(request, *, email=None, confirm=False):
    dimensions = [
        (
            "confirm-origin" if confirm else "origin",
            request.META.get("REMOTE_ADDR", ""),
            settings.ACCESS_REQUEST_CONFIRM_LIMIT
            if confirm
            else settings.ACCESS_REQUEST_ORIGIN_LIMIT,
            settings.ACCESS_REQUEST_CONFIRM_WINDOW
            if confirm
            else settings.ACCESS_REQUEST_ORIGIN_WINDOW,
            False,
        )
    ]
    if not confirm:
        dimensions += [
            (
                "global",
                "admission",
                settings.ACCESS_REQUEST_GLOBAL_LIMIT,
                settings.ACCESS_REQUEST_GLOBAL_WINDOW,
                False,
            ),
            (
                "email",
                email,
                settings.ACCESS_REQUEST_EMAIL_LIMIT,
                settings.ACCESS_REQUEST_EMAIL_WINDOW,
                True,
            ),
        ]
    hidden = False
    retry = 0
    try:
        client = redis.Redis.from_url(
            settings.REDIS_URL, socket_connect_timeout=1, socket_timeout=1
        )
        try:
            for kind, value, maximum, window, suppress in dimensions:
                count, ttl = client.eval(
                    LIMIT_SCRIPT,
                    1,
                    f"{settings.RATE_LIMIT_NAMESPACE}:access-request:{kind}:{fingerprint(kind, value)}",
                    window,
                )
                if count > maximum:
                    if suppress:
                        hidden = True
                    else:
                        retry = max(retry, max(1, ttl))
        finally:
            client.close()
    except redis.RedisError:
        raise AccessError("service_unavailable", 503) from None
    if retry:
        raise AccessError("rate_limited", 429, retry=retry)
    return not hidden
