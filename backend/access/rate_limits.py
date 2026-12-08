"""Redis-backed attempt limits with pseudonymized keys and fail-closed errors."""

import hashlib
import hmac

import redis
from django.conf import settings

from .errors import AccessError

LIMIT_SCRIPT = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('TTL', KEYS[1])}
"""

LOGIN_FAILURE_SCRIPT = """
local blocked = redis.call('TTL', KEYS[2])
if blocked >= 0 then return math.max(1, blocked) end
if ARGV[1] == 'success' then redis.call('DEL', KEYS[1]) end
if ARGV[1] ~= 'failure' then return 0 end
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
if count < tonumber(ARGV[3]) then return 0 end
redis.call('SET', KEYS[2], '1', 'EX', ARGV[2])
redis.call('DEL', KEYS[1])
return tonumber(ARGV[2])
"""


def login_attempt(email, outcome="check"):
    digest = hmac.new(settings.SECRET_KEY.encode(), email.encode(), hashlib.sha256).hexdigest()
    key = f"{settings.RATE_LIMIT_NAMESPACE}:login-failure:{{{digest}}}"
    maximum = 3
    try:
        client = redis.Redis.from_url(
            settings.REDIS_URL, socket_connect_timeout=2, socket_timeout=2
        )
        retry = client.eval(LOGIN_FAILURE_SCRIPT, 2, key, f"{key}:blocked", outcome, 86400, maximum)
    except redis.RedisError:
        raise AccessError("service_unavailable", 503, "El control de intentos no está disponible.")
    if retry:
        raise AccessError("rate_limited", 429, "Inicio de sesión limitado temporalmente.", retry)


def limit(request, kind, account=None):
    policy = settings.POLICY["rate_limits"][kind]
    dimensions = [("origin", request.META.get("REMOTE_ADDR", ""), policy["origin_attempts"])]
    if account is not None and "account_attempts" in policy:
        dimensions.append(("account", account.strip().lower(), policy["account_attempts"]))
    try:
        client = redis.Redis.from_url(
            settings.REDIS_URL, socket_connect_timeout=2, socket_timeout=2
        )
        exceeded = 0
        for dimension, value, maximum in dimensions:
            digest = hmac.new(
                settings.SECRET_KEY.encode(), value.encode(), hashlib.sha256
            ).hexdigest()
            count, ttl = client.eval(
                LIMIT_SCRIPT,
                1,
                f"{settings.RATE_LIMIT_NAMESPACE}:{kind}:{dimension}:{digest}",
                policy["window_seconds"],
            )
            if count > maximum:
                exceeded = max(exceeded, max(1, ttl))
        if exceeded:
            raise AccessError(
                "rate_limited",
                429,
                "Límite temporal alcanzado. Vuelve a intentarlo más tarde.",
                exceeded,
            )
    except redis.RedisError:
        raise AccessError("service_unavailable", 503, "El control de intentos no está disponible.")
